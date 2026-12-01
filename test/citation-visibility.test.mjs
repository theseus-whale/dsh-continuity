import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createCitationRebuildService } from '../src/citation/rebuild.mjs';
import { recallCitationShadow } from '../src/citation/query.mjs';
import { readCitationShadow } from '../src/citation/store.mjs';

const embedding = { model: 'test-bge', dimensions: 2, revision: '1' };
const message = (seq, role, text) => ({
  seq,
  type: role === 'user' ? 'user/message' : 'assistant/message',
  data: { message: { role, source: role === 'user' ? { kind: 'user' } : undefined, content: [{ type: 'text', text }] } },
});

test('a completed rebuild is visible at the real history cutoff while retaining its global checkpoint', async () => {
  const root = path.resolve('.test-temp', 'citation-visibility');
  fs.rmSync(root, { recursive: true, force: true });
  const events = [
    message(1, 'user', '请确定方案'), message(2, 'assistant', '决定采用引用'),
    message(3, 'user', '验收如何'), message(4, 'assistant', '测试通过'),
    {
      seq: 5, type: 'compaction/summary',
      data: { compactionId: 'fold-1', shadowedRange: { start: 1, end: 4 }, summary: [{ type: 'text', text: '旧摘要' }] },
    },
    message(6, 'user', '未折叠轮尾'), message(7, 'assistant', '继续保留 raw'),
  ];
  const host = ['[Background 1]', 'Activity: 引用管道。', 'Current: 方案与验收都有结论。', '', '[Facts]',
    '[Background 1]决定采用引用。', '[Background 1]测试已经通过。'].join('\n');
  const service = createCitationRebuildService({
    home: root,
    sessionQuery: { readSession: async () => ({ events }) },
    provider: async () => ({ text: host }),
    embedder: async text => text.includes('决定') ? [1, 0] : [0, 1],
    embedding,
  });
  const started = await service.start('s1');
  const complete = await service.wait(started.jobId);
  assert.equal(complete.status, 'complete');
  assert.equal(complete.latestCheckpoint, 8);
  const shadowRoot = complete.shadowRoot;
  const state = readCitationShadow(shadowRoot, { expectedSessionId: 's1', expectedEmbedding: embedding });
  assert.equal(state.checkpoint, 8);
  assert.equal(state.folds[0].availableCutoff, 5);
  const recalled = await recallCitationShadow({
    root: shadowRoot, sessionId: 's1', query: '决定', cutoff: 7,
    embedder: async () => [1, 0],
  });
  assert.equal(recalled.status, 'ok');
  assert.equal(recalled.selected[0].text, '决定采用引用。');
  fs.rmSync(root, { recursive: true, force: true });
});
