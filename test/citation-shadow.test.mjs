import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseCitationSummary } from '../src/citation/parse.mjs';
import { readCitationShadow, writeFoldProjection, replaceCitationFoldProjections, CITATION_SHADOW_FORMAT } from '../src/citation/store.mjs';

const embedding = { model: 'Xenova/bge-small-zh-v1.5', dimensions: 2, revision: 'test' };
const events = Array.from({ length: 12 }, (_, index) => ({
  seq: index + 1,
  type: 'assistant/message',
  data: { message: { role: 'assistant', content: [{ type: 'text', text: `事实 ${index + 1}` }] } },
}));
const chunks = [
  { chunkId: 'a'.repeat(64), chunkIndex: 0, turnId: 'turn-000001', seqStart: 1, seqEnd: 4 },
  { chunkId: 'b'.repeat(64), chunkIndex: 1, turnId: 'turn-000001', seqStart: 1, seqEnd: 4 },
  { chunkId: 'c'.repeat(64), chunkIndex: 0, turnId: 'turn-000005', seqStart: 5, seqEnd: 8 },
];

test('extracts atomic units, strips labels/references from embeddings, and merges sources', () => {
  const result = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '# Fold\n\n- **1-u01 · L**：根因已经修复，并完成回归。 [seq 1-2｜turn-000001] [seq 5-6｜turn-000005]\n- 没有引用的句子。',
  });
  assert.equal(result.errors.length, 0);
  assert.equal(result.units.length, 1);
  assert.equal(result.units[0].text, '根因已经修复，并完成回归。');
  assert.equal(result.units[0].embeddingText, result.units[0].text);
  assert.equal(result.units[0].references.length, 2);
  assert.equal(result.units[0].references[0].chunks.length, 2);
  assert.equal(result.stats.unreferencedBlocks, 1);
  assert.equal(result.stats.references, 2);
});

test('raw tail and inherited references outside this fold remain valid', () => {
  const result = parseCitationSummary({
    sessionId: 's1', foldId: 'new-fold', events, chunks: [],
    summary: '- 轮尾事实。 [seq 10-12｜raw]\n- 连续折叠继承的旧事实。 [seq 1-2｜raw]',
  });
  assert.equal(result.units.length, 2);
  assert.deepEqual(result.units.map(unit => unit.references[0].sourceKind), ['raw', 'raw']);
});

test('rejects malformed, missing, out-of-order, unknown-turn and unknown-chunk references', () => {
  const cases = [
    ['坏语法。 [seq 1-2|raw]', 'invalid-reference-syntax'],
    ['缺坐标。 [seq 1-20｜raw]', 'missing-seq'],
    ['倒序。 [seq 3-2｜raw]', 'invalid-seq-range'],
    ['错轮。 [seq 1-2｜turn-999999]', 'unknown-turn'],
    ['错块。 [seq 1-2｜turn-000001｜chunkIndex=9]', 'unknown-chunk'],
  ];
  for (const [line, code] of cases) {
    const result = parseCitationSummary({ sessionId: 's1', foldId: 'f1', events, chunks, summary: line });
    assert.equal(result.units.length, 0, line);
    assert.equal(result.errors[0].code, code, line);
  }
});

test('an invalid second citation rejects the whole unit instead of retaining a false address', () => {
  const result = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '- 部分坐标错误。 [seq 1-2｜turn-000001] [seq 8-20｜raw]',
  });
  assert.equal(result.units.length, 0);
  assert.equal(result.errors.some(error => error.code === 'missing-seq'), true);
});

test('an unclosed citation is diagnosed and rejects its unit instead of looking like valid zero-error output', () => {
  const result = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '- 完整结论。 [seq 1-2｜turn-000001]\n- 截断结论。 [seq 5-6｜turn-000005] [seq 7',
  });
  assert.equal(result.units.length, 1);
  assert.equal(result.stats.incompleteReferences, 1);
  assert.equal(result.errors.some(error => error.code === 'incomplete-reference' && error.line === 2), true);
});

test('split-chunk selector is preserved and duplicate citations do not duplicate units', () => {
  const result = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '- 精确块。 [seq 1-2｜turn-000001｜chunkIndex=1] [seq 1-2｜turn-000001｜chunkIndex=1]',
  });
  assert.equal(result.units.length, 1);
  assert.equal(result.units[0].references.length, 1);
  assert.deepEqual(result.units[0].references[0].chunks, [{ chunkId: 'b'.repeat(64), chunkIndex: 1 }]);
  assert.equal(result.stats.duplicateReferences, 1);
});

test('accepts singleton seq and the source-view pair of chunkIndex and chunk selectors', () => {
  const result = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: `- 单点且精确到分块。 [seq 2｜turn-000001｜chunkIndex=1｜chunk=${'b'.repeat(64)}]\n- 选择器换序仍指向同一块。 [seq 2｜turn-000001｜chunk=${'b'.repeat(64)}｜chunkIndex=1]`,
  });
  assert.equal(result.errors.length, 0);
  assert.equal(result.units.length, 2);
  assert.equal(result.units[0].references[0].seqStart, 2);
  assert.equal(result.units[0].references[0].seqEnd, 2);
  assert.equal(result.units[0].references[0].chunkIndex, 1);
  assert.equal(result.units[0].references[0].chunkId, 'b'.repeat(64));
  const duplicate = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '- 重复选择器不合法。 [seq 2｜turn-000001｜chunkIndex=1｜chunkIndex=1]',
  });
  assert.equal(duplicate.units.length, 0);
  assert.equal(duplicate.errors[0].code, 'invalid-reference-syntax');
});

test('shadow store is atomic, verified, versioned, source-bound, and replaces only its own fold', () => {
  const root = path.resolve('.test-temp', 'citation-store');
  fs.rmSync(root, { recursive: true, force: true });
  const one = parseCitationSummary({ sessionId: 's1', foldId: 'f1', events, chunks, summary: '- 一。 [seq 1-2｜turn-000001]' });
  const two = parseCitationSummary({ sessionId: 's1', foldId: 'f2', events, chunks, summary: '- 二。 [seq 5-6｜turn-000005]' });
  const vector = [0.6, 0.8];
  one.units[0].vector = vector;
  two.units[0].vector = vector;
  writeFoldProjection(root, { sessionId: 's1', foldId: 'f1', from: 1, to: 4, checkpoint: 5, embedding, projection: one });
  const state = writeFoldProjection(root, { sessionId: 's1', foldId: 'f2', from: 5, to: 8, checkpoint: 9, embedding, projection: two });
  assert.equal(state.formatVersion, CITATION_SHADOW_FORMAT);
  assert.equal(state.folds.length, 2);
  assert.deepEqual(state.folds[0].units[0].vector, vector);
  assert.equal(readCitationShadow(root, { expectedSessionId: 's1', expectedEmbedding: embedding }).checkpoint, 9);
  assert.throws(() => readCitationShadow(root, { expectedSessionId: 'other' }), /session mismatch/);
  // 5.1.17: a fold whose checkpoint is below the state checkpoint is accepted — the first compaction
  // after a rebuild is written into a state whose checkpoint sits at that run's session end. The fold
  // keeps its own checkpoint; the state checkpoint stays where it was.
  const three = parseCitationSummary({ sessionId: 's1', foldId: 'f3', events, chunks, summary: '- 三。 [seq 5-6｜turn-000005]' });
  three.units[0].vector = vector;
  const late = writeFoldProjection(root, { sessionId: 's1', foldId: 'f3', from: 5, to: 7, checkpoint: 8, embedding, projection: three });
  assert.equal(late.checkpoint, 9);
  assert.equal(late.folds.length, 3);
  assert.equal(late.folds.find(fold => fold.foldId === 'f3').checkpoint, 8);
  assert.equal(late.folds.find(fold => fold.foldId === 'f3').availableCutoff, 8);
  assert.throws(() => writeFoldProjection(root, { sessionId: 's1', foldId: 'f4', checkpoint: 8.5, embedding, projection: three }), /invalid checkpoint/);
  const file = path.join(root, 'state.json');
  const tampered = JSON.parse(fs.readFileSync(file, 'utf8'));
  tampered.payload.checkpoint = 99;
  fs.writeFileSync(file, JSON.stringify(tampered));
  assert.throws(() => readCitationShadow(root), /state hash mismatch/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('full rebuild commit validates every fold before replacing the prior state once', () => {
  const root = path.resolve('.test-temp', 'citation-batch-commit');
  fs.rmSync(root, { recursive: true, force: true });
  const original = parseCitationSummary({ sessionId: 's1', foldId: 'f-old', events, chunks, summary: '- 旧状态。 [seq 1-2｜turn-000001]' });
  original.units[0].vector = [0.6, 0.8];
  writeFoldProjection(root, { sessionId: 's1', foldId: 'f-old', from: 1, to: 4, checkpoint: 5, embedding, projection: original });
  const file = path.join(root, 'state.json');
  const before = fs.readFileSync(file);

  const one = parseCitationSummary({ sessionId: 's1', foldId: 'f1', events, chunks, summary: '- 新一。 [seq 1-2｜turn-000001]' });
  const two = parseCitationSummary({ sessionId: 's1', foldId: 'f2', events, chunks, summary: '- 新二。 [seq 5-6｜turn-000005]' });
  one.units[0].vector = [0.6, 0.8];
  two.units[0].vector = [0.6, 0.8];
  const invalid = structuredClone(two);
  invalid.units[0].references = [];
  assert.throws(() => replaceCitationFoldProjections(root, {
    sessionId: 's1', checkpoint: 10, embedding,
    folds: [
      { foldId: 'f1', from: 1, to: 4, availableCutoff: 4, projection: one },
      { foldId: 'f2', from: 5, to: 8, availableCutoff: 8, projection: invalid },
    ],
  }), /invalid unit/);
  assert.deepEqual(fs.readFileSync(file), before);

  const committed = replaceCitationFoldProjections(root, {
    sessionId: 's1', checkpoint: 10, embedding,
    folds: [
      { foldId: 'f2', from: 5, to: 8, availableCutoff: 8, projection: two },
      { foldId: 'f1', from: 1, to: 4, availableCutoff: 4, projection: one },
    ],
  });
  assert.equal(committed.checkpoint, 10);
  assert.deepEqual(committed.folds.map(fold => fold.foldId), ['f1', 'f2']);
  assert.equal(committed.folds.some(fold => fold.foldId === 'f-old'), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('atomic state replacement retries a transient Windows file lock', () => {
  const root = path.resolve('.test-temp', 'citation-rename-retry');
  fs.rmSync(root, { recursive: true, force: true });
  const projection = parseCitationSummary({ sessionId: 's1', foldId: 'f1', events, chunks, summary: '- 可恢复写入。 [seq 1-2｜turn-000001]' });
  projection.units[0].vector = [0.6, 0.8];
  const rename = fs.renameSync;
  let calls = 0;
  fs.renameSync = (...args) => {
    calls += 1;
    if (calls <= 2) {
      const error = new Error('simulated transient lock');
      error.code = 'EPERM';
      throw error;
    }
    return rename(...args);
  };
  try {
    writeFoldProjection(root, { sessionId: 's1', foldId: 'f1', from: 1, to: 4, checkpoint: 5, embedding, projection });
  } finally {
    fs.renameSync = rename;
  }
  assert.equal(calls, 3);
  assert.equal(readCitationShadow(root).folds[0].foldId, 'f1');
  fs.rmSync(root, { recursive: true, force: true });
});

test('persistent rename failure is bounded and leaves the prior state byte-identical', () => {
  const root = path.resolve('.test-temp', 'citation-rename-permanent');
  fs.rmSync(root, { recursive: true, force: true });
  const projection = parseCitationSummary({ sessionId: 's1', foldId: 'f1', events, chunks, summary: '- 原状态。 [seq 1-2｜turn-000001]' });
  projection.units[0].vector = [0.6, 0.8];
  writeFoldProjection(root, { sessionId: 's1', foldId: 'f1', from: 1, to: 4, checkpoint: 5, embedding, projection });
  const file = path.join(root, 'state.json');
  const before = fs.readFileSync(file);
  const rename = fs.renameSync;
  let calls = 0;
  fs.renameSync = () => {
    calls += 1;
    const error = new Error('simulated persistent lock');
    error.code = 'EPERM';
    throw error;
  };
  assert.throws(() => {
    try {
      writeFoldProjection(root, { sessionId: 's1', foldId: 'f1', from: 1, to: 4, checkpoint: 6, embedding, projection });
    } finally {
      fs.renameSync = rename;
    }
  }, /simulated persistent lock/);
  assert.equal(calls, 5);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(fs.readdirSync(root).some(name => name.endsWith('.tmp')), false);
  fs.rmSync(root, { recursive: true, force: true });
});
