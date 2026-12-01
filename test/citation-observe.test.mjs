import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { observeCitationFoldSummary } from '../src/citation/observe.mjs';
import { readCitationShadow } from '../src/citation/store.mjs';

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
