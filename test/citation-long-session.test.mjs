import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readCitationShadow, updateCitationShadow, writeFoldProjection } from '../src/citation/store.mjs';
import { parseTopicFacts, normalizeUnnumberedFacts, generateTopicCitationSummary } from '../src/citation/topic-steps.mjs';
import { createFullseedLlmProvider } from '../src/fullseed/llm-adapter.mjs';
import { readCitationSession } from '../src/fullseed/host-rebuild.mjs';
import { createReadSeqRangeTool } from '../src/turn-ping/read-tool.mjs';
import { createMemoryRecallTool } from '../src/turn-ping/memory-recall-tool.mjs';
import { createSessionLogTool } from '../src/session-log-tool.mjs';

const embedding = { model: 'test', dimensions: 2 };
const projection = {
  summarySha256: 'a'.repeat(64), rawSha256: 'b'.repeat(64), errors: [], units: [{
    unitId: 'test-unit', schemaVersion: 'citation-unit/v3', vector: [1, 0],
    text: '苹果。', embeddingText: '苹果。', references: [{ seqStart: 1, seqEnd: 2 }],
  }],
};
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'citation-cache-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = { sessionId: 's1', foldId: 'fold', checkpoint: 3, embedding, projection };
  writeFoldProjection(root, input);
  return { root, input, file: path.join(root, 'state.json') };
}

test('verified snapshot hits recheck identity and nested data cannot leak between callers or failed writes', async t => {
  const { root, input } = fixture(t);
  const original = readCitationShadow(root);
  assert.equal(readCitationShadow(root, { expectedEmbedding: embedding }), original);
  assert.throws(() => readCitationShadow(root, { expectedSessionId: 'other' }), /session mismatch/);
  assert.throws(() => readCitationShadow(root, { expectedEmbedding: { model: 'other' } }), /identity mismatch/);
  assert.throws(() => { original.folds[0].units[0].vector[0] = 0; }, TypeError);
  assert.throws(() => writeFoldProjection(root, { ...input, foldId: 'duplicate-unit', checkpoint: 9 }), /duplicate/);
  assert.equal(readCitationShadow(root).checkpoint, 3);
  assert.equal(readCitationShadow(root).folds.length, 1);
  const next = writeFoldProjection(root, { ...input, checkpoint: 4 });
  assert.equal(original.checkpoint, 3);
  assert.equal(next.checkpoint, 4);
  const updated = await updateCitationShadow(root, { expectedSessionId: 's1', update: draft => {
    draft.folds[0].units[0].vector[0] = 0.5;
    return draft;
  } });
  assert.equal(next.folds[0].units[0].vector[0], 1);
  assert.equal(updated.folds[0].units[0].vector[0], 0.5);
  assert.equal(readCitationShadow(root), updated);
});

test('a same-length external replacement with preserved mtime must still pass hash verification', t => {
  const { root, file } = fixture(t);
  const stamp = new Date(1600000000000);
  fs.utimesSync(file, stamp, stamp);
  readCitationShadow(root);
  const data = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file + '.tmp', data.replace('苹果', '香蕉'));
  fs.utimesSync(file + '.tmp', stamp, stamp);
  fs.renameSync(file + '.tmp', file);
  assert.throws(() => readCitationShadow(root), /hash mismatch/);
  fs.writeFileSync(file, data);
  assert.equal(readCitationShadow(root).checkpoint, 3);
  fs.unlinkSync(file);
  assert.throws(() => readCitationShadow(root), /ENOENT/);
});

test('Facts headers delimit both strict and reviewed rows. Ambiguous or malformed input stays rejected', () => {
  for (const header of ['Facts', '[Facts]']) {
    assert.deepEqual(parseTopicFacts(header + '\n- 甲。\n- 乙。\n[Notes]\n- 备注。').map(f => f.text), ['甲。', '乙。']);
    const recovered = normalizeUnnumberedFacts(header + '\n---\n甲。\n\n乙。\n[Topic 1]\n- 其他');
    assert.deepEqual(recovered.facts, [{ id: 1, text: '甲。' }, { id: 2, text: '乙。' }]);
    for (const bad of ['1. 甲。\n1. 乙。', '[Fact 1]', '---', '~~~js\n代码。', 'Next：完成。',
      '(none after forgotten exclusions)', '可能换行\n继续。', '备注：无。']) {
      assert.equal(normalizeUnnumberedFacts(header + '\n' + bad), null, bad);
    }
  }
  assert.equal(normalizeUnnumberedFacts('Facts:\n我不是显式标题。'), null);
});

test('the actual adapter changes temperature only on structural Facts retries and records review evidence', async () => {
  const text = '苹果方案已经确定采用。';
  for (const maxAttempts of [1, 3]) {
    const temps = [];
    const provider = createFullseedLlmProvider({ model: 'test', provider: 'test', llm: {
      async *stream({ system, temperature }) {
        temps.push(temperature);
        const value = system.startsWith('任务：将 Current Facts')
          ? '[Topic 1]\nName: 方案\nExtends: new\nFacts: Fact 1'
          : system.startsWith('任务：根据本折全文')
            ? '[Topic 1]\nActivity: 记录方案。\nCurrent: 采用苹果。\nNext: 继续执行。'
            : 'Facts\n' + text;
        yield { type: 'text-delta', text: value };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    } });
    const result = await generateTopicCitationSummary({
      sessionId: 's1', foldId: 'f', maxAttempts, provider, embedder: async () => [1, 0],
      sourceView: text, turnDocs: [{ turnId: 'turn-000001', seqStart: 1, seqEnd: 2, text }],
    });
    assert.deepEqual(temps, maxAttempts === 1 ? [0, 0, 0] : [0, 0.2, 0, 0]);
    assert.equal(result.projection.units[0].text, text);
    assert.ok(result.review.reasons.includes('fact-prefix-normalized'));
    assert.equal(result.attempts.find(a => a.recovered).responseText, 'Facts\n' + text);
  }
});

test('observation uses a bounded read, disposes on every path and never retries a broken read with a full clone', async () => {
  let disposed = 0;
  let legacy = 0;
  const query = {
    async observeSession(id, options) {
      assert.equal(options.projectionMode, 'none');
      return {
        header: { id }, inheritedEventCount: 0, cursor: 1,
        data: { readEvents(start, end) {
          assert.deepEqual([start, end], [0, 2]);
          if (id === 'broken') throw new Error('unavailable');
          if (id === 'short') return [];
          return [{ seq: 0 }, { seq: 1 }, { seq: 2 }].slice(start, end);
        } },
        [Symbol.dispose]() { disposed++; },
      };
    },
    readSession() { legacy++; return { events: [] }; },
  };
  assert.equal((await readCitationSession(query, 'live')).events.length, 2);
  await assert.rejects(readCitationSession(query, 'short'), /incomplete/);
  await assert.rejects(readCitationSession(query, 'broken'), /unavailable/);
  await assert.rejects(readCitationSession(query, 'aborted', { signal: AbortSignal.abort() }), /abort/i);
  assert.equal(disposed, 3);
  assert.equal(legacy, 0);
  delete query.observeSession;
  await readCitationSession(query, 'older');
  assert.equal(legacy, 1);
});

test('live tools keep the same cutoff, exact range hashes, and session boundaries without detached clones', async () => {
  const events = Object.freeze(['first', 'second', 'third'].map((text, seq) => ({
    type: 'user/message', seq, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] },
  })));
  const reads = [];
  const live = { id: 's1', seq: 3, async readEvents(start, end) {
    reads.push([start, end]);
    return Object.freeze(events.slice(start, end));
  } };
  const exec = { agent: { id: live.id, session: live } };
  const sessionQuery = { readSession(id) {
    assert.equal(id, 's2');
    return { events: [events[0]] };
  } };
  const recall = createMemoryRecallTool({ resolveSessionQuery: () => sessionQuery, citation: async ({ cutoff }) => {
    assert.equal(cutoff, 2);
    return { text: 'ok' };
  } });
  assert.equal(await recall.execute({ query: 'hello' }, exec), 'ok');
  assert.deepEqual(reads, []);
  const args = { fromSeq: 1, toSeq: 9 };
  const fast = await createReadSeqRangeTool({ sessionQuery }).execute(args, exec);
  const slow = await createReadSeqRangeTool({ sessionQuery: { readSession: () => ({ events }) } })
    .execute(args, { agent: { session: { id: 's1' } } });
  assert.equal(fast, slow);
  assert.deepEqual(JSON.parse(fast).seqs, [1, 2]);
  assert.deepEqual(reads, [[1, 3]]);
  const log = createSessionLogTool({ sessionQuery });
  assert.match(await log.execute({ action: 'grep', query: 'third' }, exec), /third/);
  assert.match(await log.execute({ action: 'stats', scope: 'raw' }, exec), /events=3/);
  assert.match(await log.execute({ action: 'stats', scope: 'raw', session: 's2' }, exec), /events=1/);
  assert.equal(reads.length, 3);
});
