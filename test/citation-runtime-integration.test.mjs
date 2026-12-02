import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseCitationSummary } from '../src/citation/parse.mjs';
import { writeFoldProjection } from '../src/citation/store.mjs';
import { createCitationShadowRuntime, citationRootFor } from '../src/citation/runtime.mjs';
import { setCitationShadowRuntime } from '../src/citation/registry.mjs';
import { createMemoryRecallTool } from '../src/turn-ping/memory-recall-tool.mjs';
import { installTurnPingPreStep } from '../src/turn-ping/pre-step.mjs';

const embedding = { model: 'test', dimensions: 2, revision: '1' };
const embedder = async () => [1, 0];
const events = [{ seq: 1, type: 'assistant/message', data: {} }, { seq: 2, type: 'assistant/message', data: {} }];
const chunks = [{ chunkId: 'a'.repeat(64), chunkIndex: 0, turnId: 'turn-000001', seqStart: 1, seqEnd: 2 }];

function prepare(root) {
  const projection = parseCitationSummary({ sessionId: 's1', foldId: 'f1', events, chunks, summary: '- 苹果结论。 [seq 1-2｜turn-000001]' });
  projection.units[0].vector = [1, 0];
  writeFoldProjection(citationRootFor(root, 's1'), { sessionId: 's1', foldId: 'f1', from: 1, to: 2, checkpoint: 3, embedding, projection });
}

test('runtime serves recall and records cue history without an injection path', async () => {
  const home = path.resolve('.test-temp', 'citation-runtime');
  fs.rmSync(home, { recursive: true, force: true });
  prepare(home);
  const runtime = createCitationShadowRuntime({
    home, embedder,
    config: { citationShadow: { enabled: true, calibration: { status: 'ready', tau: 0.2, delta: 0.1 } } },
  });
  const recalled = await runtime.recall({ sessionId: 's1', query: '苹果', cutoff: 3 });
  assert.match(recalled.text, /苹果结论/);
  assert.ok(Number.isFinite(recalled.elapsedMs) && recalled.elapsedMs >= 0);
  assert.match(recalled.text, /^以下是自动回忆.*（回忆了 \d+\.\d{2} 秒）：/);
  assert.match(recalled.text, /action="help"/);
  const first = await runtime.recordCue({ sessionId: 's1', query: '苹果', cutoff: 3 });
  const second = await runtime.recordCue({ sessionId: 's1', query: '苹果', cutoff: 3 });
  assert.equal(first.wouldInject, true);
  assert.equal(first.injected, false);
  // Record-only never puts a cue in the context, so nothing is withheld; no time window exists.
  assert.equal(second.wouldInject, true);
  assert.equal(second.injected, false);
  assert.deepEqual(second.reasons, []);
  const rows = fs.readFileSync(path.join(citationRootFor(home, 's1'), 'cue-decisions.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.injected === false));
  assert.ok(rows.every(row => Number.isFinite(row.elapsedMs) && row.elapsedMs >= 0));
  fs.rmSync(home, { recursive: true, force: true });
});

test('runtime serves raw-turn related retrieval through the injected session reader', async () => {
  const home = path.resolve('.test-temp', 'citation-runtime-related');
  fs.rmSync(home, { recursive: true, force: true });
  prepare(home);
  const rawEvents = [
    { seq: 1, type: 'user/message', data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: '苹果方案' }] } } },
    { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已记录苹果方案' }] } } },
    { seq: 3, type: 'user/message', data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: '继续苹果方案' }] } } },
    { seq: 4, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '继续核对苹果方案' }] } } },
  ];
  const runtime = createCitationShadowRuntime({
    home,
    embedder,
    readSession: async () => ({ events: rawEvents, surface: { nodes: [4] } }),
    config: { citationShadow: { enabled: true } },
  });
  const result = await runtime.related({ sessionId: 's1', turnId: 'turn-000001', before: 0, after: 1 });
  assert.equal(result.mode, 'citation-raw-turn-rrf');
  assert.equal(result.selected.turnId, 'turn-000003');
  assert.equal(result.selected.kind, 'raw-turn');
  assert.match(result.selected.text, /继续苹果方案/);
  assert.equal(result.conclusionQuery.unitCount, 1);
  await assert.rejects(runtime.related({ sessionId: 's1', turnId: 'turn-000001', window: 1 }), /before\/after/);
  fs.rmSync(home, { recursive: true, force: true });
});

test('memory_recall uses citation only whenever citation is available', async () => {
  let received = null;
  let legacyCalls = 0;
  const tool = createMemoryRecallTool({
    resolveSessionQuery: () => ({ readSession: async () => ({ events: [{ seq: 8 }], surface: { nodes: [8] } }) }),
    beforeAnswer: async () => { legacyCalls += 1; return { enabled: true, ping: { text: 'legacy 不得出现' }, H: 1 }; },
    citation: async args => { received = args; return { text: '[citation-shadow] SELECT 苹果结论' }; },
  });
  const output = await tool.execute({ query: '苹果', citationExpand: 3 }, { agent: { session: { id: 's1' } } });
  assert.equal(output, '[citation-shadow] SELECT 苹果结论');
  assert.doesNotMatch(output, /legacy/);
  assert.equal(legacyCalls, 0);
  assert.equal(received.expand, 3);
});

test('pre-step records citation cue before live early-return and does not append a message', async () => {
  let handler = null;
  const calls = [];
  setCitationShadowRuntime({
    recall: async () => null,
    recordCue: async args => { calls.push(args); return { wouldInject: true, injected: false }; },
  });
  try {
    installTurnPingPreStep({
      ctx: { on: (name, fn) => { if (name === 'agent/pre-step') handler = fn; } },
      config: { mode: 'opt-in', boundaries: { allowLiveInjection: false }, diagnostics: { enabled: false } },
      beforeAnswer: async () => { throw new Error('live path must not be reached in this early-return fixture'); },
      log: {},
    });
    const message = { role: 'user', content: [{ type: 'text', text: '请回忆苹果' }], source: { kind: 'user' } };
    const session = { id: 's1', surface: { nodes: [1] }, eventAt: () => ({ type: 'user/message', data: { message } }) };
    const decision = { messages: [message] };
    const returned = await handler({ agent: { session }, step: 0 }, async () => decision);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].query, '请回忆苹果');
    assert.equal(returned.messages.length, 1);
    assert.equal(returned.messages[0], message);
  } finally { setCitationShadowRuntime(null); }
});


test('cue ranking overrides do not change manual recall ranking', async () => {
  const home = path.resolve('.test-temp', 'citation-cue-ranking-override');
  fs.rmSync(home, { recursive: true, force: true });
  const twoEvents = [
    { seq: 1, type: 'assistant/message', data: {} },
    { seq: 2, type: 'assistant/message', data: {} },
    { seq: 3, type: 'assistant/message', data: {} },
    { seq: 4, type: 'assistant/message', data: {} },
  ];
  const twoChunks = [
    { chunkId: 'a'.repeat(64), chunkIndex: 0, turnId: 'turn-000001', seqStart: 1, seqEnd: 2 },
    { chunkId: 'b'.repeat(64), chunkIndex: 0, turnId: 'turn-000003', seqStart: 3, seqEnd: 4 },
  ];
  const projection = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events: twoEvents, chunks: twoChunks,
    summary: '- 苹果结论。 [seq 1-2｜turn-000001]\n- 香蕉结论。 [seq 3-4｜turn-000003]',
  });
  assert.equal(projection.units.length, 2);
  projection.units[0].vector = [1, 0];
  projection.units[1].vector = [0, 1];
  writeFoldProjection(citationRootFor(home, 's1'), {
    sessionId: 's1', foldId: 'f1', from: 1, to: 4, checkpoint: 5, embedding, projection,
  });
  const runtime = createCitationShadowRuntime({
    home, embedder,
    config: { citationShadow: {
      enabled: true, rankBy: 'cosine', hybridWeight: 1,
      cueRankBy: 'hybrid', cueHybridWeight: 0,
      calibration: { status: 'ready', tau: 0.2, delta: 0.1 },
    } },
  });
  const recalled = await runtime.recall({ sessionId: 's1', query: '香蕉', cutoff: 5 });
  assert.equal(recalled.result.rankBy, 'cosine');
  assert.match(recalled.text, /苹果结论/);
  const cue = await runtime.recordCue({ sessionId: 's1', query: '香蕉', cutoff: 5 });
  assert.equal(cue.wouldInject, true);
  assert.match(cue.candidate.text, /香蕉结论/);
  assert.doesNotMatch(cue.candidate.text, /苹果结论/);
  fs.rmSync(home, { recursive: true, force: true });
});
