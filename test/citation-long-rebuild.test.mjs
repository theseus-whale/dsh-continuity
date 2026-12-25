import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  buildCitationFoldPlans, buildCitationRangePlan, listCitationFoldMarkers,
  prepareCitationFoldPlans, materializeCitationPlan, summaryRange, TOPIC_CITATION_PROMPT_VERSION,
} from '../src/citation/fold.mjs';
import { generateTopicCitationSummary } from '../src/citation/topic-steps.mjs';
import { createCitationRebuildService } from '../src/citation/rebuild.mjs';
import { readCitationShadow } from '../src/citation/store.mjs';
import { createHostRebuildService } from '../src/fullseed/host-rebuild.mjs';
import { groupTurnEvents } from '../src/turn-ping/turn-groups.mjs';

const user = (seq, content, kind = 'user') => ({
  seq, type: 'user/message', data: { source: { kind }, content },
});
const marker = (seq, from, to) => ({
  seq, type: 'compaction/summary', data: { compactionId: 'fold-' + seq, from, to },
});
function splitHistory() {
  return [
    { seq: 1, type: 'turn/start' },
    user(2, '请测试分块。'),
    { seq: 3, type: 'tool/result', data: { content: [{ text: '测'.repeat(33500) }, { text: '结果。' }] } },
    user(4, '隐藏', 'system'),
    { seq: 6, type: 'turn/end' },
    { seq: 7, type: 'compaction/summary', data: { from: 2, to: 4, shadowedSeqs: [3, 4, 9, 3] } },
    { seq: 8, type: 'turn/start' }, user(9, '第二段', 'peer'),
    { seq: 10, type: 'turn/start' }, user(11, '第三段'),
    marker(12, 9, 11), marker(13, 6, 6), { seq: 14, type: 'compaction/summary' },
  ].reverse();
}

test('long fold plans match 5.1.23 split-chunk bytes and retain Host turn boundaries', async () => {
  const events = Object.freeze(splitHistory().map(Object.freeze));
  const args = { sessionId: 'long', events };
  const result = buildCitationFoldPlans(args);
  // Computed with the archived 5.1.23 package on precisely this fixture.
  assert.equal(createHash('sha256').update(JSON.stringify(result)).digest('hex'),
    '60ed7d3f1fcaa57377a813236c6125aed49fdac510ec30a8505cb6a9703bc4d8');
  const prepared = await prepareCitationFoldPlans(args);
  assert.equal(prepared.chunks, null);
  assert.deepEqual(prepared.plans.map(materializeCitationPlan), result.plans);
  const rows = listCitationFoldMarkers(args);
  assert.deepEqual(rows.map(row => row.plan), [...result.plans, null, null]);
  assert.deepEqual(listCitationFoldMarkers({ ...args, presenceOnly: true }).map(row => row.plan), [true, true, null, null]);
  assert.deepEqual(groupTurnEvents(events).map(group => [group.start, group.closed, group.turnEndSeq]),
    [[2, true, 6], [9, true, 9], [11, false, null]]);
  assert.deepEqual(buildCitationRangePlan({
    ...args, chunks: result.chunks, ...rows[0].range, foldId: rows[0].foldId, compactionSeq: 7,
  }), result.plans[0]);
});

test('planning a large history yields before hashing all turns, honors abort and preserves synchronous chunk IDs', async () => {
  const events = Array.from({ length: 99 }, (_, i) => user(i, '用户测试' + i));
  const args = { sessionId: 'batch', events: [...events, marker(99, 0, 98)], includeChunks: true };
  const controller = new AbortController();
  setImmediate(() => controller.abort(new Error('stop while planning')));
  await assert.rejects(prepareCitationFoldPlans({ ...args, signal: controller.signal }), /stop while planning/);
  const result = await prepareCitationFoldPlans(args);
  const expected = buildCitationFoldPlans(args);
  assert.deepEqual(result.chunks, expected.chunks);
  assert.deepEqual(result.plans.map(materializeCitationPlan), expected.plans);
});

test('explicit seq lists can exceed V8 argument limits and direct custom chunks retain their order', () => {
  const seqs = Array.from({ length: 186867 }, (_, i) => i + 1);
  const range = summaryRange({ sourceEventSeqs: seqs });
  assert.equal(range.from, 1);
  assert.equal(range.to, seqs.length);
  const events = [user(1, 'first'), user(1, 'second'), user(4, 'last')];
  const chunks = [4, 1].map(seq => ({ turnId: 'turn-' + seq, eventOffsets: [{ seq, start: 0, end: 20 }] }));
  const plan = buildCitationRangePlan({
    sessionId: 'long', foldId: 'custom', events, chunks, from: 1, to: 1, shadowedSeqs: [1, 4],
  });
  assert.deepEqual(plan.turnIds, ['turn-4', 'turn-1']);
  assert.deepEqual(plan.turnDocs.map(turn => turn.text), ['first', 'last']);
});

test('historical planning does not rescan every event for every turn, marker or offset', () => {
  let reads = 0;
  const events = [];
  for (let i = 0; i < 256; i++) {
    const from = events.length + 1;
    events.push(user(from, 'test'), { seq: from + 1, type: 'assistant/message', data: { content: 'ok' } });
    if (i % 4 === 3) events.push(marker(from + 2, from - 6, from + 1));
  }
  for (const event of events) {
    const seq = event.seq;
    Object.defineProperty(event, 'seq', { get() { reads++; return seq; } });
  }
  const { plans } = buildCitationFoldPlans({ sessionId: 'count', events });
  assert.equal(plans.length, 64);
  assert.ok(reads < events.length * 50, 'unexpected repeated seq reads: ' + reads);
});

function fixture(t, readSession, generated = []) {
  const root = path.resolve('.test-temp');
  fs.mkdirSync(root, { recursive: true });
  const home = fs.mkdtempSync(path.join(root, 'citation-long-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  return createCitationRebuildService({
    home, sessionQuery: { readSession },
    embedding: { model: 'test', revision: '1', dimensions: 2 },
    embedder: async () => [1, 0],
    provider: async ({ prompt }) => {
      if (prompt.startsWith('任务：将 Current Facts')) {
        return { text: '[Topic 1]\nName: 验证\nExtends: new\nFacts: Fact 1' };
      }
      if (prompt.startsWith('任务：根据本折全文')) {
        return { text: '[Topic 1]\nActivity: 验证方案。\nCurrent: 验证完成。\nNext: 无。' };
      }
      return { text: '[Facts]\n[Fact 1]验证完成。' };
    },
    generator(args) {
      assert.ok(!('events' in args || 'chunks' in args));
      generated.push(args.foldId);
      return generateTopicCitationSummary(args);
    },
    promptVersion: TOPIC_CITATION_PROMPT_VERSION,
  });
}

test('all-staged resume after a failed tail read processes just the new fold and leaves Host arrays intact', async t => {
  const original = Object.freeze([user(1, '验证完成。'), marker(2, 1, 1)].map(Object.freeze));
  const extended = Object.freeze([...original, user(3, '验证完成。'), marker(4, 3, 3)].map(Object.freeze));
  const generated = [];
  const catchupRead = Promise.withResolvers();
  let reads = 0;
  const service = fixture(t, async () => {
    if (++reads === 2) throw new Error('simulated tail read failure');
    if (reads === 5) return catchupRead.promise;
    return Object.freeze({ events: reads === 1 ? original : extended });
  }, generated);
  const id = 'tail';
  const started = await service.start(id);
  const failed = await service.wait(started.jobId);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /tail read failure/);
  const resumed = await service.start(id, { resume: true, jobId: started.jobId });
  assert.equal(resumed.completedFolds, 1);
  assert.equal(resumed.acceptedUnits, 1);
  const done = await service.wait(resumed.jobId);
  assert.match(done.status, /^complete/);
  assert.equal(done.completedFolds, 2);
  assert.equal(done.latestCheckpoint, 5);
  assert.deepEqual(generated, ['fold-2', 'fold-4']);
  assert.deepEqual(readCitationShadow(done.shadowRoot, { expectedSessionId: id }).folds.map(f => f.foldId), generated);
  assert.equal(reads, 4);
  const catchingUp = service.catchup(id);
  assert.equal((await service.start(id)).code, 'catchup-in-progress');
  assert.equal((await service.probe(id)).code, 'catchup-in-progress');
  assert.equal((await service.catchup(id)).error, 'catchup-in-progress');
  catchupRead.resolve({ events: extended });
  assert.equal((await catchingUp).status, 'nothing-to-do');
  assert.equal(reads, 5);
});

test('pending starts share one read, exclude probes and release the slot on read failure', async t => {
  const first = Promise.withResolvers();
  const probe = Promise.withResolvers();
  const started = Promise.withResolvers();
  let reads = 0;
  const service = fixture(t, async (id, { signal } = {}) => {
    if (++reads === 1) return first.promise;
    if (reads === 2) {
      started.resolve(signal);
      return probe.promise;
    }
    return { events: [user(1, 'no folds')] };
  });
  const id = 'pending';
  const a = service.start(id), b = service.start(id);
  assert.equal((await service.probe(id)).code, 'rebuild-in-progress');
  assert.equal((await service.catchup(id)).error, 'rebuild-in-progress');
  assert.equal(reads, 1);
  first.reject(new Error('synthetic read failure'));
  await Promise.all([assert.rejects(a, /synthetic/), assert.rejects(b, /synthetic/)]);
  const caller = new AbortController();
  const running = service.probe(id, { signal: caller.signal });
  const hostSignal = await started.promise;
  assert.equal((await service.start(id)).code, 'probe-in-progress');
  assert.equal((await service.catchup(id)).error, 'probe-in-progress');
  assert.equal(reads, 2);
  caller.abort();
  assert.equal(hostSignal.aborted, true);
  probe.resolve({ events: [user(1, 'unused')] });
  assert.equal((await running).aborted, true);
  assert.equal((await service.start(id)).error, 'no-completed-folds');
  assert.equal(reads, 3);
});

test('probe cancellation reaches the rc4 observation and releases it before generation', async () => {
  const caller = new AbortController();
  let disposed = 0;
  let observationSignal;
  const service = createHostRebuildService({
    home: path.resolve('.test-temp', 'probe-observation'), citationShadow: { enabled: true },
    provider: assert.fail, embedder: assert.fail,
    sessionQuery: {
      readSession: assert.fail,
      async observeSession(id, { signal }) {
        observationSignal = signal;
        return {
          header: { id }, cursor: 0,
          data: {
            readEvents(from, end) {
              assert.deepEqual([from, end], [0, 1]);
              caller.abort();
              return [user(0, 'unused')];
            },
          },
          [Symbol.dispose]() { disposed++; },
        };
      },
    },
  });
  const result = await service.probe('observed', { signal: caller.signal });
  assert.equal(observationSignal.aborted, true);
  assert.equal(result.aborted, true);
  assert.equal(result.timeout, false);
  assert.equal(disposed, 1);
});
