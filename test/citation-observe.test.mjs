import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { observeCitationFoldSummary } from '../src/citation/observe.mjs';
import { readCitationShadow } from '../src/citation/store.mjs';
import { ContinuityEngine } from '../src/engine.mjs';
import { overlayProviderId } from '../src/fold/unified-config.mjs';

const embedding = { model: 'test', dimensions: 2 };
const events = [{ seq: 1, type: 'user/message', data: { message: { role: 'user', source: { kind: 'user' }, content: '问' } } }, { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: '答' } } }];

test('fold observer reuses existing summary with zero provider interface and no live activation', async () => {
  const root = path.resolve('.test-temp', 'citation-observe');
  fs.rmSync(root, { recursive: true, force: true });
  const result = await observeCitationFoldSummary({
    root, sessionId: 's1', foldId: 'f1', events, from: 1, to: 2, checkpoint: 3,
    summaryBlocks: [{ type: 'text', text: '- 已有摘要结论。 [seq 1-2｜turn-000001]' }],
    embedder: async () => [1, 0], embedding,
  });
  assert.equal(result.providerCalls, 0);
  assert.equal(result.acceptedUnits, 1);
  assert.equal(readCitationShadow(root).folds.length, 1);
  assert.equal(fs.existsSync(path.join(path.dirname(root), 'fullseed', 'active.json')), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('existing summary without citations is recorded as uncovered, not regenerated', async () => {
  const root = path.resolve('.test-temp', 'citation-observe-empty');
  fs.rmSync(root, { recursive: true, force: true });
  const result = await observeCitationFoldSummary({
    root, sessionId: 's1', foldId: 'f1', events, from: 1, to: 2, checkpoint: 3,
    summaryBlocks: [{ type: 'text', text: '5.0.10 普通逐轮摘要，没有引用。' }],
    embedder: async () => { throw new Error('must not embed absent units'); }, embedding,
  });
  assert.equal(result.status, 'no-citation-units');
  assert.equal(result.providerCalls, 0);
  assert.equal(readCitationShadow(root).folds[0].units.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a fold whose checkpoint is below the state checkpoint is written; the state checkpoint stays', async () => {
  // 5.1.17, the missed-fold report: a rebuild leaves the state checkpoint at the session end of its
  // run, so the first compaction inside the then-uncompacted tail carries a lower checkpoint. The
  // observer used to refuse it ("checkpoint cannot move backwards") and the summary was lost.
  const root = path.resolve('.test-temp', 'citation-observe-after-rebuild');
  fs.rmSync(root, { recursive: true, force: true });
  const summary = (text, ref) => [{ type: 'text', text: `- ${text}。 [seq ${ref}]` }];
  const two = [...events, ...events.map(event => ({ ...event, seq: event.seq + 4 }))];
  await observeCitationFoldSummary({
    root, sessionId: 's1', foldId: 'f0', events, from: 1, to: 2, checkpoint: 60, availableCutoff: 2,
    summaryBlocks: summary('重建时的折', '1-2｜turn-000001'), embedder: async () => [1, 0], embedding,
  });
  assert.equal(readCitationShadow(root).checkpoint, 60);
  const result = await observeCitationFoldSummary({
    root, sessionId: 's1', foldId: 'f1', events: two, from: 5, to: 6, checkpoint: 7, availableCutoff: 6,
    summaryBlocks: summary('重建后漏掉的折', '5-6｜turn-000005'), embedder: async () => [1, 0], embedding,
  });
  assert.equal(result.status, 'projected');
  assert.equal(result.checkpoint, 60);
  const state = readCitationShadow(root);
  assert.equal(state.checkpoint, 60);
  assert.deepEqual(state.folds.map(fold => [fold.foldId, fold.checkpoint, fold.availableCutoff]), [['f0', 60, 2], ['f1', 7, 6]]);
  // A forward checkpoint still moves the state forward.
  await observeCitationFoldSummary({
    root, sessionId: 's1', foldId: 'f2', events: two, from: 1, to: 2, checkpoint: 80,
    summaryBlocks: summary('更晚的折', '1-2｜turn-000001'), embedder: async () => [1, 0], embedding,
  });
  assert.equal(readCitationShadow(root).checkpoint, 80);
  fs.rmSync(root, { recursive: true, force: true });
});

test('the engine fold observer records every outcome and names the fold it did not write', async () => {
  const home = path.resolve('.test-temp', 'citation-observe-engine');
  fs.rmSync(home, { recursive: true, force: true });
  const logs = [];
  const make = (overrides = {}) => ({
    citationFoldShadow: { enabled: true, sessionIds: ['s1'], embedding }, unifiedFold: null,
    citationFoldHome: home, citationFoldEmbedder: async () => [1, 0], citationFoldProjections: new Map(),
    ctx: { logger: {
      warn: (...args) => logs.push(['warn', args.join(' ')]),
      info: (...args) => logs.push(['info', args.join(' ')]),
    } },
    ...overrides,
  });
  const observe = ContinuityEngine.prototype.observeCitationFold;
  const agent = { session: { id: 's1' } };
  const result = { compactionId: 'fold-a', summary: [{ type: 'text', text: '- 已有摘要结论。 [seq 1-2｜turn-000001]' }] };
  const root = path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow');
  const rows = () => fs.readFileSync(path.join(root, 'fold-observations.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));

  const written = await observe.call(make(), result, agent, events, 1, 2);
  assert.equal(written.status, 'projected');
  const { at, ...row } = rows().at(-1);
  assert.deepEqual(row, { sessionId: 's1', foldId: 'fold-a', from: 1, to: 2, status: 'projected', units: 1, invalidReferences: 0 });

  // An observer failure: the row carries the message and the warn line names session, fold and range.
  const failed = await observe.call(make({ citationFoldEmbedder: async () => { throw new Error('embedder down'); } }), result, agent, events, 1, 2);
  assert.equal(failed.status, 'error');
  assert.equal(rows().at(-1).status, 'error');
  assert.equal(rows().at(-1).error, 'embedder down');
  assert.equal(logs.at(-1)[0], 'warn');
  assert.match(logs.at(-1)[1], /embedder down \(session s1, fold fold-a, seq 1-2\)/);

  // Allowed for the session but not equipped, or nothing to observe: recorded and warned, no longer silent.
  assert.equal(await observe.call(make({ citationFoldEmbedder: null }), result, agent, events, 1, 2), null);
  assert.equal(rows().at(-1).reason, 'no-embedder');
  assert.equal(await observe.call(make(), null, agent, events, 1, 2), null);
  assert.equal(rows().at(-1).reason, 'no-compaction-result');
  assert.equal(logs.at(-1)[0], 'warn');
  assert.match(logs.at(-1)[1], /no-compaction-result \(session s1, fold 1-2, seq 1-2\)/);

  // A session the fold is not allowed for: one info line and no file, because nothing was expected of it.
  assert.equal(await observe.call(make(), result, { session: { id: 's2' } }, events, 1, 2), null);
  assert.equal(logs.at(-1)[0], 'info');
  assert.match(logs.at(-1)[1], /session-not-allowed \(session s2, fold fold-a, seq 1-2\)/);
  assert.equal(fs.existsSync(path.join(home, 'sessions', 's2')), false);

  // Shadow off: no log line at all.
  const count = logs.length;
  assert.equal(await observe.call(make({ citationFoldShadow: { enabled: false } }), result, agent, events, 1, 2), null);
  assert.equal(logs.length, count);
  assert.equal(rows().length, 4);
  fs.rmSync(home, { recursive: true, force: true });
});

test('a provider route spelled `provider` on an overlay is read; the injected-function slot is not', () => {
  // The memory-resonance overlay names the route `provider`; a unified-fold or citationShadow overlay
  // written that way used to fall to the default route without a word.
  assert.equal(overlayProviderId({ providerId: 'router' }), 'router');
  assert.equal(overlayProviderId({ provider: 'router' }), 'router');
  assert.equal(overlayProviderId({ providerId: 'a', provider: 'router' }), 'a');
  assert.equal(overlayProviderId({ provider: () => {} }), 'deepseek-official');
  assert.equal(overlayProviderId({ provider: '' }), 'deepseek-official');
  assert.equal(overlayProviderId({ providerId: 7, provider: 9 }), 'deepseek-official');
  assert.equal(overlayProviderId(null), 'deepseek-official');
  assert.equal(overlayProviderId(null, 'router'), 'router');
  assert.equal(overlayProviderId({ provider: 'router' }, 'deepseek-official'), 'router');
});
