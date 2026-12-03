import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_CITATION_THRESHOLDS,
  applyCitationThresholds,
  applyCitationThresholdsLive,
  citationThresholds,
  configThresholds,
  updateCitationThresholdsFile,
  validateCitationThresholdPatch,
} from '../src/citation/settings.mjs';
import { createCitationSettingsHandler } from '../src/citation/settings-route.mjs';
import { createCitationShadowRuntime, citationRootFor } from '../src/citation/runtime.mjs';
import { parseCitationSummary } from '../src/citation/parse.mjs';
import { writeFoldProjection } from '../src/citation/store.mjs';
import { readRuleCueConfig, scoreRuleBlocks } from '../src/rule-cue.mjs';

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

test('threshold defaults and validation accept only six finite unit-interval numbers (Cue δ left in 5.1.20)', () => {
  assert.deepEqual(citationThresholds(), DEFAULT_CITATION_THRESHOLDS);
  // 5.1.20: Cue τ 0.66 and Cue weight 0.78 by decision of the Owner (0.68 / 0.8 until 5.1.19); Cue δ is no longer a value.
  assert.equal(DEFAULT_CITATION_THRESHOLDS.cueTau, 0.66);
  assert.equal(DEFAULT_CITATION_THRESHOLDS.cueHybridWeight, 0.78);
  assert.equal('cueDelta' in DEFAULT_CITATION_THRESHOLDS, false);
  assert.deepEqual(Object.keys(citationThresholds()).sort(), ['cueHybridWeight', 'cueTau', 'hybridWeight', 'recallTau', 'ruleCueDelta', 'ruleCueTau']);
  assert.deepEqual(validateCitationThresholdPatch({ recallTau: 0.56 }), { recallTau: 0.56 });
  assert.deepEqual(validateCitationThresholdPatch({ cueTau: 0, ruleCueDelta: 0.06 }), { cueTau: 0, ruleCueDelta: 0.06 });
  assert.deepEqual(validateCitationThresholdPatch({ hybridWeight: 0.6, cueHybridWeight: 0.8 }), { hybridWeight: 0.6, cueHybridWeight: 0.8 });
  assert.deepEqual(validateCitationThresholdPatch({ ruleCueTau: 0.62, ruleCueDelta: 0.03 }), { ruleCueTau: 0.62, ruleCueDelta: 0.03 });
  const invalid = [
    null, [], {},
    { unknown: 0.5 },
    { recallTau: -0.01 }, { recallTau: 1.01 },
    { cueTau: '0.64' }, { cueTau: null }, { ruleCueDelta: Number.NaN }, { ruleCueDelta: Infinity },
    // The panel no longer sends it, and the route no longer accepts it: a stale panel gets a clear error, not a silent write.
    { cueDelta: 0.03 },
    { hybridWeight: 1.2 }, { cueHybridWeight: -0.1 }, { cueHybridWeight: '0.8' },
    { ruleCueTau: 1.5 }, { ruleCueDelta: '0.06' },
  ];
  for (const body of invalid) assert.throws(() => validateCitationThresholdPatch(body));
  const merged = applyCitationThresholds({
    enabled: true,
    rankBy: 'cosine',
    calibration: { status: 'ready', tau: 0.64, delta: 0.02, extra: 'preserved' },
  }, { recallTau: 0.57, cueTau: 0.63 });
  assert.equal(merged.enabled, true);
  assert.equal(merged.rankBy, 'cosine');
  assert.equal(merged.hybridWeight, undefined);
  assert.equal(merged.cueHybridWeight, undefined);
  assert.equal(merged.recallTau, 0.57);
  // A stored δ is carried along untouched; a save never writes one and never creates the key.
  assert.deepEqual(merged.calibration, { status: 'ready', tau: 0.63, delta: 0.02, extra: 'preserved' });
  assert.deepEqual(applyCitationThresholds({ calibration: { status: 'ready' } }, { cueTau: 0.6 }).calibration, { status: 'ready', tau: 0.6 });
  assert.equal(applyCitationThresholds({}, { cueTau: 0.6 }).calibration.delta, undefined);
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
  const result = updateCitationThresholdsFile(file, { recallTau: 0.58, cueTau: 0.63 });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved, result.config);
  assert.equal(saved.enabled, true);
  assert.deepEqual(saved.sessionIds, ['s1']);
  assert.deepEqual(saved.boundaries, { allowLiveInjection: true });
  assert.equal(saved.citationShadow.cueRankBy, 'hybrid');
  assert.equal(saved.citationShadow.cueHybridWeight, 0.9);
  assert.equal(saved.citationShadow.recallTau, 0.58);
  assert.deepEqual(saved.citationShadow.calibration, { status: 'ready', tau: 0.63, delta: 0.02 });
  assert.deepEqual(fs.readdirSync(directory), ['memory-resonance.json']);

  const turnPing = structuredClone(original);
  const identity = turnPing.citationShadow;
  assert.equal(applyCitationThresholdsLive(turnPing, result.values), true);
  assert.equal(turnPing.citationShadow, identity);
  assert.equal(turnPing.citationShadow.recallTau, 0.58);
  assert.equal(turnPing.citationShadow.calibration.tau, 0.63);
  assert.equal(turnPing.citationShadow.calibration.delta, 0.02);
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
  assert.deepEqual(JSON.parse(get.body).values, {
    recallTau: 0.55, cueTau: 0.64, hybridWeight: 0.65, cueHybridWeight: 0.78,
    ruleCueTau: 0.66, ruleCueDelta: 0.02,
  });

  const post = mockResponse();
  await handler(mockRequest('POST', { recallTau: 0.55, cueTau: 0.64 }), post);
  const payload = JSON.parse(post.body);
  assert.equal(post.status, 200);
  assert.equal(payload.liveApplied, true);
  assert.equal(payload.calibrationStatus, 'ready');
  assert.equal(turnPing.citationShadow.recallTau, 0.55);
  // No Rule Cue value in the patch: the overlay must not grow a ruleCue object.
  assert.equal('ruleCue' in JSON.parse(fs.readFileSync(file, 'utf8')), false);
  const beforeInvalid = fs.readFileSync(file, 'utf8');

  for (const body of [{ cueTau: 0.59, unknown: true }, { cueDelta: 1.1 }, { cueDelta: 0.02 }, { recallTau: '0.55' }, { ruleCueTau: 1.2 }]) {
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

  assert.equal(applyCitationThresholdsLive(turnPing, { recallTau: 0.99, cueTau: 0.5 }), true);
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

test('hybrid weights save independently, apply live, and a τ-only save touches neither', async () => {
  const directory = clean('hybrid-weights');
  const file = path.join(directory, 'memory-resonance.json');
  const initial = {
    enabled: true,
    citationShadow: { enabled: true, rankBy: 'hybrid', cueRankBy: 'hybrid', hybridWeight: 0.5, cueHybridWeight: 0.5, calibration: { status: 'ready', tau: 0.64, delta: 0.02 } },
  };
  fs.writeFileSync(file, JSON.stringify(initial, null, 2));
  const turnPing = structuredClone(initial);
  const handler = createCitationSettingsHandler({ file, getLiveConfig: () => turnPing });
  const identity = turnPing.citationShadow;

  const tauOnly = mockResponse();
  await handler(mockRequest('POST', { recallTau: 0.56 }), tauOnly);
  assert.equal(tauOnly.status, 200);
  assert.equal(turnPing.citationShadow, identity);
  assert.equal(turnPing.citationShadow.hybridWeight, 0.5);
  assert.equal(turnPing.citationShadow.cueHybridWeight, 0.5);

  const cueOnly = mockResponse();
  await handler(mockRequest('POST', { cueHybridWeight: 0.8 }), cueOnly);
  assert.equal(JSON.parse(cueOnly.body).liveApplied, true);
  assert.equal(turnPing.citationShadow.cueHybridWeight, 0.8);
  assert.equal(turnPing.citationShadow.hybridWeight, 0.5);
  assert.equal(turnPing.citationShadow.rankBy, 'hybrid');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).citationShadow;
  assert.equal(saved.cueHybridWeight, 0.8);
  assert.equal(saved.hybridWeight, 0.5);
  assert.equal(saved.recallTau, 0.56);
  assert.deepEqual(saved.calibration, { status: 'ready', tau: 0.64, delta: 0.02 });

  const recallOnly = mockResponse();
  await handler(mockRequest('POST', { hybridWeight: 0.3 }), recallOnly);
  assert.equal(turnPing.citationShadow.hybridWeight, 0.3);
  assert.equal(turnPing.citationShadow.cueHybridWeight, 0.8);

  const beforeInvalid = fs.readFileSync(file, 'utf8');
  for (const body of [{ hybridWeight: 1.2 }, { cueHybridWeight: '0.8' }, { hybridWeight: Number.NaN }]) {
    const rejected = mockResponse();
    await handler(mockRequest('POST', body), rejected);
    assert.equal(rejected.status, 400);
    assert.equal(fs.readFileSync(file, 'utf8'), beforeInvalid);
  }
});

test('hybrid weights apply live to each path and the cue falls back to 0.78 when unset', async () => {
  // Neither weight configured: recall 0.65, cue 0.78 (5.1.20; 0.8 until 5.1.19). The sole candidate has cosine 0.6 and BM25 1.0.
  const plain = prepareRuntime(clean('runtime-weights-default'), {
    enabled: true, rankBy: 'hybrid', cueRankBy: 'hybrid', calibration: { status: 'ready', tau: 0.64, delta: 0.02 },
  });
  const defaultRecall = await plain.runtime.recall({ sessionId: 's1', query: '阈值', cutoff: 3 });
  const defaultCue = await plain.runtime.recordCue({ sessionId: 's1', query: '阈值', cutoff: 3 });
  assert.match(defaultRecall.text, /阈值隔离测试结论/);
  assert.equal(defaultRecall.result.hybridWeight, 0.65);
  assert.equal(defaultCue.candidate.score, 0.78 * 0.6 + (1 - 0.78) * 1.0);
  assert.equal(defaultCue.wouldInject, true);

  // Both at 0.5 (an overlay written by 5.1.8–5.1.11): cue score 0.8, recall displayed.
  const { turnPing, runtime } = prepareRuntime(clean('runtime-weights-live'), {
    enabled: true, rankBy: 'hybrid', cueRankBy: 'hybrid', hybridWeight: 0.5, cueHybridWeight: 0.5,
    calibration: { status: 'ready', tau: 0.64, delta: 0.02 },
  });
  const identity = turnPing.citationShadow;
  assert.equal((await runtime.recordCue({ sessionId: 's1', query: '阈值', cutoff: 3 })).candidate.score, 0.8);
  assert.match((await runtime.recall({ sessionId: 's1', query: '阈值', cutoff: 3 })).text, /阈值隔离测试结论/);

  // Raising only the Cue weight to 1.0 drops the cue score to 0.6 (below τ 0.64) while recall is untouched.
  assert.equal(applyCitationThresholdsLive(turnPing, { cueHybridWeight: 1 }), true);
  assert.equal(turnPing.citationShadow, identity);
  const cueAfter = await runtime.recordCue({ sessionId: 's1', query: '阈值', cutoff: 3 });
  assert.equal(cueAfter.candidate.score, 0.6);
  assert.equal(cueAfter.wouldInject, false);
  assert.ok(cueAfter.reasons.includes('below-tau'));
  assert.match((await runtime.recall({ sessionId: 's1', query: '阈值', cutoff: 3 })).text, /阈值隔离测试结论/);

  // Lowering only the Recall weight to 0.3 raises the recall score; a higher Recall τ then gates it.
  assert.equal(applyCitationThresholdsLive(turnPing, { hybridWeight: 0.3, recallTau: 0.9 }), true);
  assert.match((await runtime.recall({ sessionId: 's1', query: '阈值', cutoff: 3 })).text, /\[citation-shadow\] no-selection/);
  assert.equal(turnPing.citationShadow.cueHybridWeight, 1);
});

test('Rule Cue gates save to the top-level ruleCue object, apply live, and drive the cosine band', async () => {
  const directory = clean('rule-cue-gates');
  const file = path.join(directory, 'memory-resonance.json');
  // A live overlay as 5.1.13 leaves it: Rule Cue is live for one session and has no τ/δ of its own.
  const initial = {
    enabled: true,
    sessionIds: ['continuity'],
    boundaries: { allowLiveInjection: true },
    citationShadow: { enabled: true, calibration: { status: 'ready', tau: 0.7, delta: 0.03 } },
    ruleCue: { mode: 'live', liveSessionIds: ['continuity'] },
  };
  fs.writeFileSync(file, JSON.stringify(initial, null, 2));
  const turnPing = structuredClone(initial);
  const ruleCueIdentity = turnPing.ruleCue;
  const handler = createCitationSettingsHandler({ file, getLiveConfig: () => turnPing });

  const get = mockResponse();
  await handler(mockRequest('GET'), get);
  const shown = JSON.parse(get.body);
  // 5.1.17: the Rule Cue τ default is 0.66 (0.56 before), the counterpart of removing the repeat window.
  assert.equal(shown.values.ruleCueTau, 0.66);
  // 5.1.15: the band width default moved from 0.06 to 0.02.
  assert.equal(shown.values.ruleCueDelta, 0.02);
  assert.equal(shown.savedValues.ruleCueTau, 0.66);
  assert.deepEqual(configThresholds(initial).ruleCueDelta, 0.02);

  // Cosines against the query: 1.0, 0.95, 0.70. The default band is max(0.66, 1 - 0.02) = 0.98,
  // so only the best rule rides along; an overlay that names a wider delta keeps it.
  const blocks = [
    { id: 'R1.1', vector: [1, 0] },
    { id: 'R1.2', vector: [0.95, Math.sqrt(1 - 0.95 * 0.95)] },
    { id: 'R2.1', vector: [0.7, Math.sqrt(1 - 0.7 * 0.7)] },
  ];
  const ids = config => scoreRuleBlocks(blocks, [1, 0], config).candidates.map(row => row.id);
  assert.deepEqual(ids(readRuleCueConfig(turnPing)), ['R1.1']);
  assert.deepEqual(ids(readRuleCueConfig({ ruleCue: { delta: 0.06 } })), ['R1.1', 'R1.2']);

  const post = mockResponse();
  await handler(mockRequest('POST', { ruleCueTau: 0.6, ruleCueDelta: 0.35 }), post);
  assert.equal(post.status, 200);
  assert.equal(JSON.parse(post.body).liveApplied, true);
  assert.deepEqual(JSON.parse(post.body).values.ruleCueTau, 0.6);
  // Same object, so every holder of the resolved config sees the new gates.
  assert.equal(turnPing.ruleCue, ruleCueIdentity);
  assert.equal(readRuleCueConfig(turnPing).tau, 0.6);
  assert.equal(readRuleCueConfig(turnPing).delta, 0.35);
  assert.equal(readRuleCueConfig(turnPing).mode, 'live');
  assert.deepEqual(readRuleCueConfig(turnPing).liveSessionIds, ['continuity']);
  // Band = max(0.6, 1 - 0.35) = 0.65: the third rule now rides along.
  assert.deepEqual(ids(readRuleCueConfig(turnPing)), ['R1.1', 'R1.2', 'R2.1']);

  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.ruleCue, { mode: 'live', liveSessionIds: ['continuity'], tau: 0.6, delta: 0.35 });
  assert.deepEqual(saved.sessionIds, ['continuity']);
  assert.deepEqual(saved.boundaries, { allowLiveInjection: true });
  assert.deepEqual(saved.citationShadow.calibration, { status: 'ready', tau: 0.7, delta: 0.03 });
  assert.deepEqual(fs.readdirSync(directory), ['memory-resonance.json']);

  // A τ-only save leaves δ alone, in the file and in the live object.
  const tauOnly = mockResponse();
  await handler(mockRequest('POST', { ruleCueTau: 0.62 }), tauOnly);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).ruleCue.delta, 0.35);
  assert.equal(readRuleCueConfig(turnPing).delta, 0.35);
  assert.equal(readRuleCueConfig(turnPing).tau, 0.62);

  // An overlay without a ruleCue object gains one; nothing else is added to it.
  const bare = path.join(directory, 'bare.json');
  fs.writeFileSync(bare, JSON.stringify({ enabled: true }, null, 2));
  const bareHandler = createCitationSettingsHandler({ file: bare, getLiveConfig: () => null });
  const barePost = mockResponse();
  await bareHandler(mockRequest('POST', { ruleCueDelta: 0.03 }), barePost);
  assert.equal(barePost.status, 200);
  assert.equal(JSON.parse(barePost.body).liveApplied, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(bare, 'utf8')).ruleCue, { delta: 0.03 });
  assert.deepEqual(JSON.parse(barePost.body).values, { ...DEFAULT_CITATION_THRESHOLDS, ruleCueDelta: 0.03 });

  for (const body of [{ ruleCueTau: '0.6' }, { ruleCueDelta: -0.01 }, { ruleCueWeight: 0.5 }]) {
    const rejected = mockResponse();
    await handler(mockRequest('POST', body), rejected);
    assert.equal(rejected.status, 400);
  }
  fs.writeFileSync(file, JSON.stringify({ enabled: true, ruleCue: 'off' }, null, 2));
  const malformed = createCitationSettingsHandler({ file, getLiveConfig: () => null });
  const refused = mockResponse();
  await malformed(mockRequest('POST', { ruleCueTau: 0.6 }), refused);
  assert.equal(refused.status, 400);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).ruleCue, 'off');
});

test('panel exposes stable controls for all six memory values (no Cue δ since 5.1.20) and the restricted save route', () => {
  const client = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  const host = fs.readFileSync(new URL('../src/index.mjs', import.meta.url), 'utf8');
  for (const id of ['memory-recall-tau', 'memory-cue-tau', 'memory-hybrid-weight', 'memory-cue-hybrid-weight', 'memory-rule-cue-tau', 'memory-rule-cue-delta']) {
    assert.ok(client.includes(id), `missing generated control id fragment: ${id}`);
  }
  assert.ok(client.includes("const SETTINGS_URL = '/dsh-continuity/memory-settings.json'"));
  assert.ok(client.includes("type: 'range'"));
  assert.ok(client.includes("type: 'number'"));
  assert.ok(client.includes("method: 'POST'"));
  // 5.1.20: the Cue δ slider is gone with the value (the automatic cue does not read δ).
  for (const gone of ['memory-cue-delta', "'settings.cueDelta'", "'settings.cueDeltaHint'", 'cueDelta: {']) {
    assert.equal(client.includes(gone), false, `the panel still carries ${gone}`);
  }
  assert.ok(client.includes("const THRESHOLD_FIELDS = ['recallTau', 'cueTau', 'hybridWeight', 'cueHybridWeight', 'ruleCueTau', 'ruleCueDelta']"));
  assert.ok(client.includes('hybridWeight: { min: 0, max: 1, step: 0.05 }'), 'Recall weight track');
  assert.ok(client.includes('cueHybridWeight: { min: 0, max: 1, step: 0.05 }'), 'Cue weight track');
  assert.ok(client.includes('ruleCueDelta: { min: 0, max: 0.2, step: 0.005, inputMax: 1 }'), 'Rule cue δ track is 0–0.2');
  // Rule Cue has no BM25 half, so it gets no weight row.
  assert.equal(client.includes("'settings.ruleCueHybridWeight'"), false);
  assert.ok(client.includes("'settings.invalid': 'Enter six finite numbers from 0 to 1.'"));
  assert.ok(client.includes("'settings.invalid': '请输入六个 0 到 1 之间的有限数值。'"));
  assert.ok(client.includes("'settings.hint': 'Six independent values. Saving writes only the values you changed.'"));
  assert.ok(client.includes('0.78 is the starting point'));
  assert.equal(/0\.8 is the starting point|起始值 0\.8。/.test(client), false);
  assert.ok(client.includes('.filter(key => Number(values[key]) !== Number(savedValues[key]))'), 'save posts only changed values');
  assert.ok(host.includes('scoped.webServer.register(memorySettingsRoute)'));
  assert.ok(host.includes('turnPingLocalConfig: resolvedTurnPing?.localConfig ?? config.turnPing?.localConfig'));
  assert.ok(host.includes('unifiedFoldLocalConfig: continuityState.engineInstance?.unifiedFold?.localConfig ?? config.unifiedFold?.localConfig'));
});
