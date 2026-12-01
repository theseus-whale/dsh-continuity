import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseCitationSummary } from '../src/citation/parse.mjs';
import { writeFoldProjection } from '../src/citation/store.mjs';
import { createCitationShadowRuntime, citationRootFor } from '../src/citation/runtime.mjs';
import { decideCitationCue, finalizeCitationCueDecision, appendCitationCueDecision } from '../src/citation/cue.mjs';
import { setCitationShadowRuntime } from '../src/citation/registry.mjs';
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

function userMessage(text = '0.4.4 的 save 边界现在怎么验收？') {
  return { role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } };
}

async function runPreStep({ sessionId = 's1', recordCue, beforeAnswer, initialMessages = null, sessionExtra = {} }) {
  let handler = null;
  setCitationShadowRuntime({ recordCue });
  try {
    installTurnPingPreStep({
      ctx: { on: (name, fn) => { if (name === 'agent/pre-step') handler = fn; } },
      config: {
        mode: 'opt-in', boundaries: { allowLiveInjection: true },
        citationShadow: { enabled: true, cueMode: 'live', liveSessionIds: ['s1'] },
        ruleCue: { mode: 'off' }, autoRecall: { mode: 'off' }, diagnostics: { enabled: false },
      },
      beforeAnswer: beforeAnswer ?? (async () => { throw new Error('legacy automatic recall must not run'); }),
      log: {},
    });
    const message = userMessage();
    const session = {
      id: sessionId, surface: { nodes: [1] },
      eventAt: () => ({ type: 'user/message', data: { message } }),
      append: () => { throw new Error('no old cue should be retired'); },
      ...sessionExtra,
    };
    const decision = { messages: initialMessages ?? [message] };
    return await handler({ agent: { session }, step: 0 }, async () => decision);
  } finally { setCitationShadowRuntime(null); }
}

test('background cue uses background score and margin and can be finalized as live', () => {
  const root = path.resolve('.test-temp', 'citation-live-background');
  fs.rmSync(root, { recursive: true, force: true });
  const recall = {
    status: 'ok', matchKind: 'topic',
    selected: [{ unitId: 'u1', text: '苹果结论。', displayText: '苹果结论。 [seq 1-2｜turn-000001]', references: [{ seqStart: 1, seqEnd: 2, turnId: 'turn-000001' }] }],
    candidates: [{ unitId: 'wrong-unit-score', score: 0.01 }],
    topicCandidates: [{ topicKey: 'b1', score: 0.8 }, { topicKey: 'b2', score: 0.7 }],
  };
  const hypothetical = decideCitationCue({ recall, query: '苹果', calibration: { status: 'ready', tau: 0.5, delta: 0.05 } });
  assert.equal(hypothetical.wouldInject, true);
  assert.equal(hypothetical.candidate.score, 0.8);
  assert.ok(Math.abs(hypothetical.candidate.margin - 0.1) < 1e-12);
  assert.equal(hypothetical.alternatives[0].topicKey, 'b1');
  const live = finalizeCitationCueDecision({ ...hypothetical, elapsedMs: 420 }, { live: true });
  assert.equal(live.injected, true);
  assert.equal(live.injectionMode, 'live');
  assert.match(live.injectionText, /^以下是自动回忆，可能和当前问题有关；核对后再用（回忆了 0\.42 秒）：/);
  assert.match(live.injectionText, /\[Topic Match\]/);
  assert.match(live.injectionText, /苹果结论。/);
  assert.match(live.injectionText, /- Evidence: \[seq 1-2｜turn-000001\]/);
  assert.match(live.injectionText, /Tools: memory_rebuild, memory_recall, memory_related, read_seq_range, memory_correction, memory_forget, memory_restore/);
  assert.match(live.injectionText, /action="help"/);
  assert.doesNotMatch(live.injectionText, /memory_recall=semantic|memory_correction=wrong-hit repair|triggering user\/recall query/);
  assert.doesNotMatch(live.injectionText, /【|】|系统根据当前输入自动检索到以下历史结论/);
  const file = appendCitationCueDecision(root, live);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8').trim()).injected, true);
  assert.throws(() => appendCitationCueDecision(root, { ...hypothetical, injected: true }), /record-only/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('runtime delivers only with explicit liveInjection and suppresses an injected duplicate', async () => {
  const home = path.resolve('.test-temp', 'citation-live-runtime');
  fs.rmSync(home, { recursive: true, force: true });
  prepare(home);
  const runtime = createCitationShadowRuntime({
    home, embedder,
    config: { citationShadow: { enabled: true, calibration: { status: 'ready', tau: 0.2, delta: 0.1 } } },
  });
  const first = await runtime.recordCue({ sessionId: 's1', query: '苹果', cutoff: 3, liveInjection: true });
  const second = await runtime.recordCue({ sessionId: 's1', query: '苹果', cutoff: 3, liveInjection: true });
  assert.equal(first.injected, true);
  assert.equal(first.injectionMode, 'live');
  assert.match(first.injectionText, /苹果结论/);
  assert.ok(Number.isFinite(first.elapsedMs) && first.elapsedMs >= 0);
  assert.match(first.injectionText, /（回忆了 \d+\.\d{2} 秒）/);
  assert.match(first.injectionText, /action="help"/);
  assert.equal(second.injected, false);
  assert.equal(second.injectionMode, 'live');
  assert.ok(second.reasons.includes('recent-duplicate'));
  const rows = fs.readFileSync(path.join(citationRootFor(home, 's1'), 'cue-decisions.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(row => row.injected), [true, false]);
  fs.rmSync(home, { recursive: true, force: true });
});

test('pre-step automatically appends memory-cue for a whitelisted ordinary query', async () => {
  let received = null;
  const returned = await runPreStep({
    recordCue: async args => {
      received = args;
      return { wouldInject: true, injected: args.liveInjection === true, injectionMode: 'live', injectionText: '以下是自动回忆，可能和当前问题有关；核对后再用：\n\n[Candidate 1]\n历史结论' };
    },
  });
  assert.equal(received.liveInjection, true);
  assert.equal(received.query, '0.4.4 的 save 边界现在怎么验收？');
  assert.equal(returned.messages.length, 2);
  assert.equal(returned.messages[1].source.kind, 'memory-cue');
  assert.match(returned.messages[1].content[0].text, /历史结论/);
});

test('pre-step does not inject for a non-whitelisted session', async () => {
  let received = null;
  const returned = await runPreStep({
    sessionId: 'other',
    recordCue: async args => {
      received = args;
      return { wouldInject: true, injected: false, injectionMode: 'record-only' };
    },
    beforeAnswer: async () => ({ enabled: false }),
  });
  assert.equal(received.liveInjection, false);
  assert.equal(returned.messages.length, 1);
  assert.equal(returned.messages[0].source.kind, 'user');
});

test('citation-live miss retires the old cue and never falls through to legacy recall', async () => {
  const oldCue = { role: 'user', content: [{ type: 'text', text: '旧记忆' }], source: { kind: 'memory-cue' } };
  const current = userMessage();
  const appended = [];
  const returned = await runPreStep({
    initialMessages: [oldCue, current],
    recordCue: async () => ({ wouldInject: false, injected: false, injectionMode: 'live', reasons: ['below-tau'] }),
    sessionExtra: {
      surface: { nodes: [1, 2] },
      eventAt: seq => seq === 1
        ? { type: 'user/message', data: { message: oldCue } }
        : { type: 'user/message', data: { message: current } },
      append: (...args) => appended.push(args),
    },
  });
  assert.equal(returned.messages.length, 1);
  assert.equal(returned.messages[0], current);
  assert.equal(appended.length, 1);
  assert.equal(appended[0][1].source.kind, 'memory-cue-retired');
});
