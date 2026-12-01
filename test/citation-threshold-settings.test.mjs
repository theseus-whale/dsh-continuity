import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_CITATION_THRESHOLDS,
  applyCitationThresholds,
  applyCitationThresholdsLive,
  citationThresholds,
  updateCitationThresholdsFile,
  validateCitationThresholdPatch,
} from '../src/citation/settings.mjs';
import { createCitationSettingsHandler } from '../src/citation/settings-route.mjs';
import { createCitationShadowRuntime, citationRootFor } from '../src/citation/runtime.mjs';
import { parseCitationSummary } from '../src/citation/parse.mjs';
import { writeFoldProjection } from '../src/citation/store.mjs';

const root = path.resolve('.test-temp', 'citation-threshold-settings');
const clean = name => {
  const directory = path.join(root, name);
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  return directory;
};

function mockResponse() {
  return {
    status: null,
    headers: null,
    body: '',
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(text = '') { this.body += text; },
  };
}

function mockRequest(method, body) {
  return {
    method,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield JSON.stringify(body);
    },
  };
}

const embedding = { model: 'threshold-test', dimensions: 2, revision: '1' };
const embedder = async () => [0.6, 0.8];

function prepareRuntime(home, citationShadow) {
  const events = [{ seq: 1, type: 'assistant/message', data: {} }, { seq: 2, type: 'assistant/message', data: {} }];
  const chunks = [{ chunkId: 'a'.repeat(64), chunkIndex: 0, turnId: 'turn-000001', seqStart: 1, seqEnd: 2 }];
  const projection = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '- 阈值隔离测试结论。 [seq 1-2｜turn-000001]',
  });
  projection.units[0].vector = [1, 0];
  writeFoldProjection(citationRootFor(home, 's1'), {
    sessionId: 's1', foldId: 'f1', from: 1, to: 2, checkpoint: 3, embedding, projection,
  });
  const turnPing = { citationShadow };
  return {
    turnPing,
    runtime: createCitationShadowRuntime({ home, embedder, config: turnPing }),
  };
}

test('threshold defaults and validation accept only three finite unit-interval numbers', () => {
  assert.deepEqual(citationThresholds(), DEFAULT_CITATION_THRESHOLDS);
  assert.deepEqual(validateCitationThresholdPatch({ recallTau: 0.56 }), { recallTau: 0.56 });
  assert.deepEqual(validateCitationThresholdPatch({ cueTau: 0, cueDelta: 1 }), { cueTau: 0, cueDelta: 1 });
  const invalid = [
    null, [], {},
    { unknown: 0.5 },
    { recallTau: -0.01 }, { recallTau: 1.01 },
    { cueTau: '0.64' }, { cueTau: null }, { cueDelta: Number.NaN }, { cueDelta: Infinity },
  ];
  for (const body of invalid) assert.throws(() => validateCitationThresholdPatch(body));
  const merged = applyCitationThresholds({
    enabled: true,
    rankBy: 'cosine',
    calibration: { status: 'ready', tau: 0.64, delta: 0.02, extra: 'preserved' },
  }, { recallTau: 0.57, cueTau: 0.63 });
  assert.equal(merged.enabled, true);
  assert.equal(merged.rankBy, 'cosine');
  assert.equal(merged.recallTau, 0.57);
  assert.deepEqual(merged.calibration, { status: 'ready', tau: 0.63, delta: 0.02, extra: 'preserved' });
});

test('atomic file update preserves unrelated config and live update keeps object identity', () => {
  const directory = clean('file-and-live');
  const file = path.join(directory, 'memory-resonance.json');
  const original = {
    enabled: true,
    sessionIds: ['s1'],
    boundaries: { allowLiveInjection: true },
    citationShadow: {
      enabled: true,
      rankBy: 'cosine',
      cueRankBy: 'hybrid',
      cueHybridWeight: 0.9,
      calibration: { status: 'ready', tau: 0.64, delta: 0.02 },
    },
  };
  fs.writeFileSync(file, JSON.stringify(original, null, 2));
  const result = updateCitationThresholdsFile(file, { recallTau: 0.58, cueTau: 0.63, cueDelta: 0.03 });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved, result.config);
  assert.equal(saved.enabled, true);
  assert.deepEqual(saved.sessionIds, ['s1']);
  assert.deepEqual(saved.boundaries, { allowLiveInjection: true });
  assert.equal(saved.citationShadow.cueRankBy, 'hybrid');
  assert.equal(saved.citationShadow.cueHybridWeight, 0.9);
  assert.equal(saved.citationShadow.recallTau, 0.58);
  assert.deepEqual(saved.citationShadow.calibration, { status: 'ready', tau: 0.63, delta: 0.03 });
  assert.deepEqual(fs.readdirSync(directory), ['memory-resonance.json']);

  const turnPing = structuredClone(original);
  const identity = turnPing.citationShadow;
  assert.equal(applyCitationThresholdsLive(turnPing, result.values), true);
  assert.equal(turnPing.citationShadow, identity);
  assert.equal(turnPing.citationShadow.recallTau, 0.58);
  assert.equal(turnPing.citationShadow.calibration.tau, 0.63);
  assert.equal(turnPing.citationShadow.calibration.delta, 0.03);
  assert.equal(turnPing.citationShadow.calibration.status, 'ready');
  assert.equal(applyCitationThresholdsLive({}, result.values), false);
});

test('settings route saves, applies live, and rejects invalid writes without touching the file', async () => {
  const directory = clean('route');
  const file = path.join(directory, 'memory-resonance.json');
  const initial = {
    enabled: true,
    citationShadow: { enabled: true, calibration: { status: 'ready', tau: 0.64, delta: 0.02 } },
  };
  fs.writeFileSync(file, JSON.stringify(initial, null, 2));
  const turnPing = structuredClone(initial);
  const handler = createCitationSettingsHandler({ file, getLiveConfig: () => turnPing });

  const get = mockResponse();
  await handler(mockRequest('GET'), get);
  assert.equal(get.status, 200);
  assert.deepEqual(JSON.parse(get.body).values, { recallTau: 0.55, cueTau: 0.64, cueDelta: 0.02 });

  const post = mockResponse();
  await handler(mockRequest('POST', { recallTau: 0.55, cueTau: 0.64, cueDelta: 0.02 }), post);
  const payload = JSON.parse(post.body);
  assert.equal(post.status, 200);
  assert.equal(payload.liveApplied, true);
  assert.equal(payload.calibrationStatus, 'ready');
  assert.equal(turnPing.citationShadow.recallTau, 0.55);
  const beforeInvalid = fs.readFileSync(file, 'utf8');

  for (const body of [{ cueTau: 0.59, unknown: true }, { cueDelta: 1.1 }, { recallTau: '0.55' }]) {
    const rejected = mockResponse();
    await handler(mockRequest('POST', body), rejected);
    assert.equal(rejected.status, 400);
    assert.equal(JSON.parse(rejected.body).ok, false);
    assert.equal(fs.readFileSync(file, 'utf8'), beforeInvalid);
  }

  const head = mockResponse();
  await handler(mockRequest('HEAD'), head);
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
});

test('live threshold save immediately separates manual Recall from Cue with fixed 0.55 prefilter', async () => {
  const home = clean('runtime-isolation');
  const { turnPing, runtime } = prepareRuntime(home, {
    enabled: true,
    rankBy: 'cosine',
    cueRankBy: 'hybrid',
    cueHybridWeight: 1,
    calibration: { status: 'ready', tau: 0.64, delta: 0.02 },
  });
  // The sole candidate has cosine = 0.6. Cue's hybrid weight 1 makes its score identical.
  const initialRecall = await runtime.recall({ sessionId: 's1', query: '阈值', cutoff: 3 });
  const initialCue = await runtime.recordCue({ sessionId: 's1', query: '阈值', cutoff: 3 });
  assert.match(initialRecall.text, /阈值隔离测试结论/);
  assert.equal(initialCue.candidate.score, 0.6);
  assert.ok(initialCue.reasons.includes('below-tau'));

  assert.equal(applyCitationThresholdsLive(turnPing, { recallTau: 0.99, cueTau: 0.5, cueDelta: 0.02 }), true);
  const changedRecall = await runtime.recall({ sessionId: 's1', query: '阈值', cutoff: 3 });
  const changedCue = await runtime.recordCue({ sessionId: 's1', query: '阈值', cutoff: 3 });
  assert.match(changedRecall.text, /\[citation-shadow\] no-selection/);
  assert.match(changedRecall.text, /（回忆了 \d+\.\d{2} 秒）/);
  assert.match(changedRecall.text, /action="help"/);
  // Recall τ = 0.99 must not become Cue's prefilter: score 0.6 still reaches Cue.
  assert.equal(changedCue.wouldInject, true);
  assert.equal(changedCue.calibration.tau, 0.5);
  assert.equal(changedCue.calibration.delta, 0.02);
});

test('panel exposes stable controls for all three thresholds and the restricted save route', () => {
  const client = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  const host = fs.readFileSync(new URL('../src/index.mjs', import.meta.url), 'utf8');
  for (const id of ['memory-recall-tau', 'memory-cue-tau', 'memory-cue-delta']) {
    assert.ok(client.includes(id), `missing generated control id fragment: ${id}`);
  }
  assert.ok(client.includes("const SETTINGS_URL = '/dsh-continuity/memory-settings.json'"));
  assert.ok(client.includes("type: 'range'"));
  assert.ok(client.includes("type: 'number'"));
  assert.ok(client.includes("method: 'POST'"));
  assert.ok(host.includes('scoped.webServer.register(memorySettingsRoute)'));
  assert.ok(host.includes('turnPingLocalConfig: resolvedTurnPing?.localConfig ?? config.turnPing?.localConfig'));
  assert.ok(host.includes('unifiedFoldLocalConfig: continuityState.engineInstance?.unifiedFold?.localConfig ?? config.unifiedFold?.localConfig'));
});
