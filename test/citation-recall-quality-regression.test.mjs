import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tokenize } from '../src/memory/tokenize.mjs';
import { selectTemporalHits } from '../src/citation/presentation.mjs';
import { writeFoldProjection } from '../src/citation/store.mjs';
import { recallCitationShadow } from '../src/citation/query.mjs';

test('Chinese tokenizer preserves boundaries and aligns concrete with unknown quantities', () => {
  const tokens = tokenize('记忆 重建。第 40 层');
  assert.ok(tokens.includes('记忆'));
  assert.ok(tokens.includes('重建'));
  assert.ok(tokens.includes('第#层'));
  assert.ok(tokens.includes('#层'));
  assert.equal(tokens.includes('忆重'), false);
  assert.equal(tokens.includes('第层'), false);
  assert.deepEqual(tokenize('第几层').filter(token => token.includes('#')), ['第#层', '#层']);
  assert.ok(tokenize('层').includes('层'));
});

test('four-slot gate keeps second and band hits below tau after a usable best', () => {
  const fact = (unitId, score, seq) => ({ unitId, score, references: [{ seqStart: seq, seqEnd: seq }] });
  const rows = [fact('best', 0.56, 100), fact('second', 0.54, 50), fact('early', 0.53, 1), fact('late', 0.52, 200), fact('outside', 0.40, 300)];
  assert.deepEqual(selectTemporalHits(rows).map(row => row.unitId), ['best', 'second', 'early', 'late']);
  assert.deepEqual(selectTemporalHits(rows, { tau: 0.57 }), []);
});

test('v3 Fact lexical ranking resolves Topic text through topicKey', async () => {
  const root = path.resolve('.test-temp', 'citation-v3-topic-lexical');
  fs.rmSync(root, { recursive: true, force: true });
  const targetTopic = 'a'.repeat(64);
  const otherTopic = 'b'.repeat(64);
  const reference = seq => ({ seqStart: seq, seqEnd: seq, turnId: `turn-${String(seq).padStart(6, '0')}` });
  const unit = (unitId, text, topicKey, topicSlot, seq) => ({
    schemaVersion: 'citation-unit/v3', unitId, text, displayText: text, embeddingText: text,
    references: [reference(seq)], topicKey, topicSlot, vector: [1, 0], forgotten: false,
  });
  const topic = (slot, topicKey, text) => ({ slot, topicKey, text, memberCount: 1, vector: [1, 0], forgotten: false });
  writeFoldProjection(root, {
    sessionId: 's1', foldId: 'fold-v3', from: 1, to: 2, checkpoint: 3,
    embedding: { model: 'test-bge', dimensions: 2, revision: '1' },
    projection: {
      summarySha256: 'c'.repeat(64), rawSha256: 'd'.repeat(64), contextHash: 'e'.repeat(64), errors: [],
      units: [unit('target', '第 40 层角色死亡。', targetTopic, 1, 1), unit('other', '完全无关。', otherTopic, 2, 2)],
      backgrounds: [topic(1, targetTopic, 'Activity: 爬塔对局进程。'), topic(2, otherTopic, 'Activity: 无关事项。')],
    },
  });
  const result = await recallCitationShadow({ root, sessionId: 's1', query: '爬塔 第几层', rankBy: 'bm25', embedder: async () => [1, 0] });
  const target = result.rankedCandidates.find(row => row.unitId === 'target');
  const other = result.rankedCandidates.find(row => row.unitId === 'other');
  assert.equal(target.topicText, 'Activity: 爬塔对局进程。');
  assert.ok(target.bm25 > 0);
  assert.ok(target.topicBm25 > 0);
  assert.equal(other.bm25, 0);
  assert.equal(result.rankedCandidates[0].unitId, 'target');
  fs.rmSync(root, { recursive: true, force: true });
});
