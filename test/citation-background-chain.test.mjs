import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createCitationRebuildService } from '../src/citation/rebuild.mjs';
import { citationContextHash } from '../src/citation/alignment-v2.mjs';
import { readCitationShadow } from '../src/citation/store.mjs';
import { recallCitationShadow, formatCitationRecall } from '../src/citation/query.mjs';

const embedding = { model: 'test-bge', dimensions: 4, revision: '1' };
const embedder = async text => {
  const source = String(text);
  return [
    source.includes('方案') ? 1 : 0,
    source.includes('测试') ? 1 : 0,
    source.includes('跑团') ? 1 : 0,
    source.includes('纸条') ? 1 : 0,
  ];
};
const message = (seq, role, text) => ({
  seq,
  type: role === 'user' ? 'user/message' : 'assistant/message',
  data: { message: { role, source: role === 'user' ? { kind: 'user' } : undefined, content: [{ type: 'text', text }] } },
});
const fold = (seq, compactionId, start, end) => ({
  seq, type: 'compaction/summary',
  data: { compactionId, shadowedRange: { start, end }, summary: [{ type: 'text', text: '历史旧摘要不得继承' }] },
});
const events = [
  message(1, 'user', '请确定方案'), message(2, 'assistant', '决定采用引用方案'),
  message(3, 'user', '验收如何'), message(4, 'assistant', '测试已经通过'),
  fold(5, 'fold-1', 1, 4),
  message(6, 'user', '跑团继续'), message(7, 'assistant', '纸条已经收好'),
  message(8, 'user', '跑团调查'), message(9, 'assistant', '纸条指向水声'),
  fold(10, 'fold-2', 6, 9),
];
const firstSummary = [
  '[Background 1]', 'Activity: 连续性工程。', 'Current: 方案与测试已经完成。', '',
  '[Facts]', '[Background 1]决定采用引用方案。', '[Background 1]测试已经通过。',
].join('\n');
const secondSummary = [
  '[Background 1]', 'Activity: 连续性工程。', 'Current: 方案与测试已经完成；本折仅继承，无新增结论。', 'Next: 无。', '',
  '[Background 2]', 'Activity: 跑团，当前是数箍事件。', 'Current: 纸条已经收好。', '',
  '[Facts]', '[Background 2]纸条已经收好。', '[Background 2]纸条指向水声。',
].join('\n');

test('C0 rebuild drops a copied prior background while retaining current-fold conclusions', async () => {
  const root = path.resolve('.test-temp', 'citation-background-chain');
  fs.rmSync(root, { recursive: true, force: true });
  const requests = [];
  const service = createCitationRebuildService({
    home: root,
    sessionQuery: { readSession: async () => ({ events }) },
    provider: async request => {
      requests.push(request);
      return { text: request.chunkId === 'fold-1' ? firstSummary : secondSummary, finishReason: { kind: 'stop' } };
    },
    embedder,
    embedding,
  });
  const started = await service.start('s1');
  const complete = await service.wait(started.jobId);
  assert.equal(complete.status, 'complete-with-review');
  assert.equal(complete.review.reasons.includes('background-membership-review'), true);
  assert.equal(requests.length, 2);
  assert.doesNotMatch(requests[0].chunk, /Previous Backgrounds/);
  assert.match(requests[1].chunk, /Previous Backgrounds/);
  assert.match(requests[1].chunk, /Activity: 连续性工程/);
  assert.match(requests[1].chunk, /Current Raw Turns/);
  assert.match(requests[1].chunk, /跑团继续/);
  assert.doesNotMatch(requests[1].chunk, /历史旧摘要不得继承/);
  assert.doesNotMatch(requests[1].chunk, /决定采用引用方案。\s*\[seq/);

  const state = readCitationShadow(complete.shadowRoot, { expectedSessionId: 's1', expectedEmbedding: embedding });
  assert.equal(state.folds.length, 2);
  assert.equal(state.folds[0].previousContextHash, citationContextHash([]));
  assert.equal(state.folds[1].previousContextHash, state.folds[0].contextHash);
  assert.equal(state.folds[1].contextHash, citationContextHash(state.folds[1].topics));
  assert.match(state.folds[0].topics[0].text, /连续性工程/);
  assert.equal(state.folds[0].topics[0].vector.length, 4);
  assert.equal(state.folds[1].topics.length, 1);
  assert.deepEqual(state.folds[1].topics.map(background => background.memberCount), [2]);
  assert.match(state.folds[1].topics[0].text, /数箍事件/);
  assert.doesNotMatch(state.folds[1].topics[0].text, /本折仅继承/);
  assert.equal(state.folds[1].units.every(unit => unit.topicKey === state.folds[1].topics[0].topicKey), true);

  const recalled = await recallCitationShadow({
    root: complete.shadowRoot, sessionId: 's1', query: '上次跑团', rankBy: 'hybrid', embedder,
  });
  assert.equal(recalled.status, 'ok');
  assert.equal(recalled.matchKind, 'topic');
  assert.equal(recalled.topic.foldId, 'fold-2');
  assert.match(recalled.topic.text, /数箍事件/);
  assert.equal(recalled.selected.length, 2);
  assert.equal(recalled.selected.every(unit => unit.topicKey === recalled.topic.topicKey), true);
  assert.equal(recalled.selected.some(unit => unit.text.includes('引用方案')), false);
  const formatted = formatCitationRecall(recalled);
  assert.match(formatted, /\[Topic Match\]/);
  assert.match(formatted, /纸条已经收好。 \[seq 6-7｜turn-000006\]/);
  assert.doesNotMatch(formatted.split('[Facts]')[0], /\[seq/);

  const droppedBackground = await recallCitationShadow({
    root: complete.shadowRoot, sessionId: 's1', query: '本折仅继承', rankBy: 'bm25', embedder,
  });
  assert.equal((droppedBackground.backgroundCandidates ?? [])
    .every(candidate => !candidate.text.includes('本折仅继承')), true);
  assert.equal(droppedBackground.selected.every(unit => !unit.text.includes('本折仅继承')), true);
  fs.rmSync(root, { recursive: true, force: true });
});
