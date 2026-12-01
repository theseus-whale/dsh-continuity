import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createCitationRebuildService } from '../src/citation/rebuild.mjs';

const message = (seq, role, text) => ({
  seq,
  type: role === 'user' ? 'user/message' : 'assistant/message',
  data: { message: { role, source: role === 'user' ? { kind: 'user' } : undefined, content: [{ type: 'text', text }] } },
});

const events = [
  message(1, 'user', '请确定方案'),
  message(2, 'assistant', '方案已经确定'),
  {
    seq: 3,
    type: 'compaction/summary',
    data: { compactionId: 'fold-budget', shadowedRange: { start: 1, end: 2 }, summary: [] },
  },
];
const summary = [
  ...Array.from({ length: 7 }, (_, index) => [`[Background ${index + 1}]`, `Activity ${index + 1}: 连续性工程。`, '']).flat(),
  '[Facts]',
  ...Array.from({ length: 7 }, (_, index) => `[Background ${index + 1}]方案事实 ${index + 1} 已记录。`),
].join('\n');

test('probe attempts and terminal job aggregate non-fatal warning evidence', async () => {
  const root = path.resolve('.test-temp', 'citation-review-aggregation');
  fs.rmSync(root, { recursive: true, force: true });
  const service = createCitationRebuildService({
    home: root,
    sessionQuery: { readSession: async () => ({ events }) },
    provider: async () => ({ text: summary, finishReason: { kind: 'stop' } }),
    embedder: async () => [1, 0, 0, 0],
    embedding: { model: 'test-bge', dimensions: 4, revision: '1' },
  });
  const probe = await service.probe('s1');
  assert.equal(probe.status, 'complete-with-review');
  assert.equal(probe.warningCount, 1);
  assert.equal(probe.warnings[0].code, 'too-many-backgrounds');
  const started = await service.start('s1');
  const complete = await service.wait(started.jobId);
  assert.equal(complete.status, 'complete-with-review');
  assert.equal(complete.review.warningCount, 1);
  assert.equal(complete.review.reasons.includes('background-budget-review'), true);
  const jobFile = path.join(root, 'sessions', 's1', 'turn-ping', 'citation-shadow', 'citation-rebuild-jobs', started.jobId, 'job.json');
  const saved = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
  assert.equal(saved.review.warningCount, 1);
  const attemptsDir = path.join(path.dirname(jobFile), 'attempts');
  const attempt = JSON.parse(fs.readFileSync(path.join(attemptsDir, fs.readdirSync(attemptsDir)[0]), 'utf8'));
  assert.equal(attempt.warningCount, 1);
  assert.equal(attempt.warnings[0].code, 'too-many-backgrounds');
  fs.rmSync(root, { recursive: true, force: true });
});
