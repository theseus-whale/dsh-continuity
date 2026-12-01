import test from 'node:test';
import assert from 'node:assert/strict';
import { materializeTurnCitationSummary, projectTurnCitationSummary } from '../src/citation/turn-align.mjs';

const events = Array.from({ length: 6 }, (_, index) => ({
  seq: index + 1,
  type: index % 2 === 0 ? 'user/message' : 'assistant/message',
  data: { message: { role: index % 2 === 0 ? 'user' : 'assistant', source: index % 2 === 0 ? { kind: 'user' } : undefined, content: [{ type: 'text', text: `事实 ${index + 1}` }] } },
}));
const chunks = [
  { chunkId: 'a'.repeat(64), chunkIndex: 0, turnId: 'turn-000001', seqStart: 1, seqEnd: 2 },
  { chunkId: 'b'.repeat(64), chunkIndex: 1, turnId: 'turn-000001', seqStart: 1, seqEnd: 2 },
  { chunkId: 'c'.repeat(64), chunkIndex: 0, turnId: 'turn-000003', seqStart: 3, seqEnd: 4 },
  { chunkId: 'd'.repeat(64), chunkIndex: 0, turnId: 'turn-000005', seqStart: 5, seqEnd: 6 },
];

test('same-turn sentences, cross-turn sentences and multi-turn synthesis all materialize mechanically', () => {
  const aligned = materializeTurnCitationSummary({
    chunks,
    summary: '你好。｜turn-000001\n再见。｜turn-000001\n另一轮已经复核。｜turn-000003\n三轮共同证明结论。｜turn-000001｜turn-000003｜turn-000005',
  });
  assert.equal(aligned.errors.length, 0);
  assert.equal(aligned.mappings.length, 4);
  assert.equal(aligned.mappings[0].references[0].seqStart, 1);
  assert.equal(aligned.mappings[0].references[0].seqEnd, 2);
  assert.deepEqual(aligned.mappings[1].references, aligned.mappings[0].references);
  assert.deepEqual(aligned.mappings[2].turnIds, ['turn-000003']);
  assert.deepEqual(aligned.mappings[3].turnIds, ['turn-000001', 'turn-000003', 'turn-000005']);
  const projected = projectTurnCitationSummary({
    summary: '你好。｜turn-000001\n再见。｜turn-000001\n另一轮已经复核。｜turn-000003\n三轮共同证明结论。｜turn-000001｜turn-000003｜turn-000005',
    events, chunks, sessionId: 's1', foldId: 'f1',
  });
  assert.equal(projected.projection.errors.length, 0);
  assert.equal(projected.projection.units.length, 4);
  assert.equal(projected.projection.units[0].schemaVersion, 'citation-unit/v3');
  assert.notEqual(projected.projection.units[0].unitId, projected.projection.units[1].unitId);
  assert.deepEqual(projected.projection.units[0].references[0].seqStart, 1);
  assert.deepEqual(projected.projection.units[0].references[0].seqEnd, 2);
  assert.equal(projected.projection.units[3].references.length, 3);
});

test('semicolons stay inside one sentence and repeated turn citations are never deduplicated by coordinate', () => {
  const projected = projectTurnCitationSummary({
    summary: '你好；再见。｜turn-000001\n同一轮还有第二件事。｜turn-000001',
    events, chunks, sessionId: 's1', foldId: 'f1',
  });
  assert.equal(projected.projection.errors.length, 0);
  assert.equal(projected.projection.units.length, 2);
  assert.equal(projected.projection.units[0].text, '你好；再见。');
  assert.deepEqual(projected.projection.units[0].references, projected.projection.units[1].references);
});

test('quoted full stops and historical seq mentions stay inside one evidence sentence', () => {
  const summary = 'grep 命中 seq=45607 的原话，与 gist seq=49539 的引文逐字一致，仅少了句首“A啊。”。｜turn-000001';
  const aligned = materializeTurnCitationSummary({ summary, chunks });
  assert.equal(aligned.errors.length, 0);
  assert.equal(aligned.mappings.length, 1);
  const projected = projectTurnCitationSummary({ summary, events, chunks, sessionId: 's1', foldId: 'f1' });
  assert.equal(projected.projection.errors.length, 0);
  assert.equal(projected.projection.units.length, 1);
  assert.equal(projected.projection.units[0].text, 'grep 命中 seq=45607 的原话，与 gist seq=49539 的引文逐字一致，仅少了句首“A啊。”。');
});

test('a quoted full stop can terminate the outer sentence without a duplicate outer stop', () => {
  const text = '纸条末行写着“六已收。七待接。接的人不署名。”';
  const projected = projectTurnCitationSummary({
    summary: `${text}｜turn-000001`, events, chunks, sessionId: 's1', foldId: 'f1',
  });
  assert.equal(projected.projection.errors.length, 0);
  assert.equal(projected.projection.units.length, 1);
  assert.equal(projected.projection.units[0].text, text);
  const unterminated = projectTurnCitationSummary({
    summary: '纸条末行写着“六已收”｜turn-000001', events, chunks, sessionId: 's1', foldId: 'f1',
  });
  assert.equal(unterminated.projection.units.length, 0);
  assert.equal(unterminated.projection.errors[0].code, 'invalid-turn-sentence');
});

test('unknown turns, missing alignment and two full stops sharing one turn fail closed', () => {
  for (const [summary, code] of [
    ['未知轮结论。｜turn-999999', 'unknown-turn'],
    ['没有轮号的结论。', 'invalid-turn-alignment'],
    ['第一句。第二句。｜turn-000001', 'invalid-turn-sentence'],
  ]) {
    const projected = projectTurnCitationSummary({ summary, events, chunks, sessionId: 's1', foldId: 'f1' });
    assert.equal(projected.projection.units.length, 0);
    assert.equal(projected.projection.errors[0].code, code);
  }
});

test('turn ranges are clipped to the visible fold boundary before citations are filled', () => {
  const aligned = materializeTurnCitationSummary({
    summary: '边界内结论。｜turn-000001',
    chunks: [
      { turnId: 'turn-000001', seqStart: 1, seqEnd: 10 },
      { turnId: 'turn-000001', seqStart: 11, seqEnd: 20 },
    ],
    from: 5,
    to: 15,
  });
  assert.equal(aligned.errors.length, 0);
  assert.deepEqual(aligned.mappings[0].references, [{ seqStart: 5, seqEnd: 15, turnId: 'turn-000001' }]);
  assert.match(aligned.summaryText, /\[seq 5-15｜turn-000001\]/);
});
