import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseCitationSummary, TOPIC_CITATION_SCHEMA_VERSION } from '../src/citation/parse.mjs';
import { writeFoldProjection } from '../src/citation/store.mjs';
import { recallCitationShadow, formatCitationRecall } from '../src/citation/query.mjs';
import { decideCitationCue } from '../src/citation/cue.mjs';

const events = Array.from({ length: 8 }, (_, index) => ({
  seq: index + 1,
  type: 'assistant/message',
  data: { message: { role: 'assistant', content: [{ type: 'text', text: `事实 ${index + 1}` }] } },
}));
const chunks = [
  { chunkId: 'a'.repeat(64), chunkIndex: 0, turnId: 'turn-000001', seqStart: 1, seqEnd: 4 },
  { chunkId: 'c'.repeat(64), chunkIndex: 0, turnId: 'turn-000005', seqStart: 5, seqEnd: 8 },
];
const topicSummary = `连续性工作线 {大致范围：[seq 1-2｜turn-000001] → [seq 5-6｜turn-000005]}：
苹果决定已经通过。[seq 1-2｜turn-000001]
香蕉状态仍待验收。[seq 5-6｜turn-000005]`;

test('topic blocks bind evidence sentences to their own references and inherit only their header', () => {
  const result = parseCitationSummary({ sessionId: 's1', foldId: 'f1', events, chunks, summary: topicSummary });
  assert.equal(result.errors.length, 0);
  assert.equal(result.topics.length, 1);
  assert.equal(result.units.length, 2);
  assert.equal(result.units[0].schemaVersion, TOPIC_CITATION_SCHEMA_VERSION);
  assert.equal(result.units[0].text, '苹果决定已经通过。');
  assert.equal(result.units[0].embeddingText, '连续性工作线\n苹果决定已经通过。');
  assert.equal(result.units[0].references.length, 1);
  assert.equal(result.units[0].scopeReferences.length, 2);
  assert.equal(result.units[0].displayText.split('\n').length, 2);
  assert.match(result.units[0].displayText, /大致范围/);
  assert.doesNotMatch(result.units[0].displayText, /香蕉状态/);
});

test('citation removal does not leave whitespace before Chinese or ASCII punctuation', () => {
  const result = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '连续性工作线 {范围：[seq 1-2｜turn-000001] → [seq 5-6｜turn-000005]}：\n苹果决定已经通过 [seq 1-2｜turn-000001]。\n香蕉状态仍待验收 [seq 5-6｜turn-000005]!',
  });
  assert.equal(result.errors.length, 0);
  assert.equal(result.units[0].text, '苹果决定已经通过。');
  assert.equal(result.units[1].text, '香蕉状态仍待验收!');
  assert.doesNotMatch(result.units[0].displayText, /通过 \。/);
});

test('a title and scope on separate lines are normalized into one recall header', () => {
  const result = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '连续性工作线\n{范围：[seq 1-2｜turn-000001]}：\n苹果决定已经通过。[seq 1-2｜turn-000001]',
  });
  assert.equal(result.errors.length, 0);
  assert.equal(result.units.length, 1);
  assert.equal(result.units[0].topicText, '连续性工作线');
  assert.match(result.units[0].topicHeader, /连续性工作线 \{范围：/);
  assert.equal(result.units[0].displayText.split('\n').length, 2);
});

test('a legal turn borrowed from another seq is rejected as a seq-turn mismatch', () => {
  const result = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '- 错配坐标。 [seq 5-6｜turn-000001]',
  });
  assert.equal(result.units.length, 0);
  assert.equal(result.errors[0].code, 'seq-turn-mismatch');
});

test('bare and inline-code seq tokens are prose while genuinely unclosed references still fail', () => {
  const result = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '- 属性 sourceEventSeqs:[seq] 与示例 `[seq 3-4｜turn-000001]` 均保留。 [seq 1-2｜turn-000001]',
  });
  assert.equal(result.errors.length, 0);
  assert.equal(result.units.length, 1);
  assert.match(result.units[0].text, /sourceEventSeqs:\[seq\]/);
  assert.match(result.units[0].text, /`\[seq 3-4｜turn-000001\]`/);
  assert.equal(result.units[0].references.length, 1);
  const truncated = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '- 截断结论。 [seq 5',
  });
  assert.equal(truncated.units.length, 0);
  assert.equal(truncated.errors[0].code, 'incomplete-reference');
});

test('topic recall returns header plus one hit sentence and cue retains that exact display', async () => {
  const root = path.resolve('.test-temp', 'citation-topic-query');
  fs.rmSync(root, { recursive: true, force: true });
  const projection = parseCitationSummary({ sessionId: 's1', foldId: 'f1', events, chunks, summary: topicSummary });
  projection.units[0].vector = [1, 0];
  projection.units[1].vector = [0, 1];
  writeFoldProjection(root, {
    sessionId: 's1', foldId: 'f1', from: 1, to: 6, checkpoint: 7,
    embedding: { model: 'test-bge', dimensions: 2, revision: '1' }, projection,
  });
  const result = await recallCitationShadow({
    root, sessionId: 's1', query: '苹果', embedder: async text => text.includes('苹果') ? [1, 0] : [0, 1],
  });
  assert.equal(result.selected.length, 1);
  assert.match(result.selected[0].displayText, /连续性工作线/);
  assert.match(result.selected[0].displayText, /苹果决定/);
  assert.doesNotMatch(result.selected[0].displayText, /香蕉状态/);
  const output = formatCitationRecall(result);
  assert.match(output, /大致范围/);
  const decision = decideCitationCue({
    recall: result, query: '苹果', calibration: { status: 'ready', tau: 0.2, delta: 0.1 },
  });
  assert.equal(decision.wouldInject, true);
  assert.match(decision.candidate.displayText, /\[Fact Match 1\]/);
  assert.match(decision.candidate.displayText, /连续性工作线/);
  assert.match(decision.candidate.displayText, /苹果决定已经通过/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('copying one broad topic scope onto every evidence sentence is rejected', () => {
  const result = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: `交接工作线\n{范围：[seq 1-4｜turn-000001]}：\n用户提出方案。[seq 1-4｜turn-000001]\n助手记录方案。[seq 1-4｜turn-000001]`,
  });
  assert.equal(result.units.length, 2);
  assert.equal(result.stats.scopeOnlyEvidenceUnits, 2);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].code, 'scope-only-evidence');
  assert.deepEqual(result.errors[0].reference.seqStart, 1);
  assert.deepEqual(result.errors[0].reference.seqEnd, 4);
});

test('sentence-local references and an occasional genuine broad synthesis remain valid', () => {
  const precise = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: `交接工作线 {范围：[seq 1-4｜turn-000001]}：\n用户提出方案。[seq 1-1｜turn-000001]\n助手记录方案。[seq 2-2｜turn-000001]`,
  });
  assert.equal(precise.errors.length, 0);
  assert.equal(precise.stats.scopeOnlyEvidenceUnits, 0);
  const mixed = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: `交接工作线 {范围：[seq 1-4｜turn-000001]}：\n用户提出方案。[seq 1-1｜turn-000001]\n整体交接已经完成。[seq 1-4｜turn-000001]`,
  });
  assert.equal(mixed.errors.length, 0);
  assert.equal(mixed.stats.scopeOnlyEvidenceUnits, 0);
});

test('multiple evidence sentences cannot share one physical line, unlike adjacent citations for one sentence', () => {
  const interleaved = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '交接工作线 {范围：[seq 1-2｜turn-000001]}：\n用户提出方案。[seq 1-1｜turn-000001] 助手记录方案。[seq 2-2｜turn-000001]',
  });
  assert.equal(interleaved.units.length, 0);
  assert.equal(interleaved.errors[0].code, 'interleaved-evidence-sentences');
  const oneSentence = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '交接工作线 {范围：[seq 1-2｜turn-000001]}：\n交接结论由两处原文共同证明。[seq 1-1｜turn-000001] [seq 2-2｜turn-000001]',
  });
  assert.equal(oneSentence.errors.length, 0);
  assert.equal(oneSentence.units.length, 1);
  assert.equal(oneSentence.units[0].references.length, 2);
});

test('flat v3 splits adjacent sentence groups while keeping semicolons inside one sentence', () => {
  const result = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '你好；再见。[seq 1-1｜turn-000001] 后续复核完成。[seq 2-2｜turn-000001]',
  });
  assert.equal(result.errors.length, 0);
  assert.equal(result.topics.length, 0);
  assert.equal(result.units.length, 2);
  assert.equal(result.units[0].schemaVersion, 'citation-unit/v3');
  assert.equal(result.units[0].text, '你好；再见。');
  assert.equal(result.units[1].text, '后续复核完成。');
  assert.equal(result.units[0].displayText.split('\n').length, 1);
  assert.equal(result.units[0].topicHeader, undefined);
});

test('flat v3 keeps adjacent citations on one sentence but rejects two full stops sharing one citation', () => {
  const oneSentence = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '交接结论由两处原文共同证明。[seq 1-1｜turn-000001] [seq 2-2｜turn-000001]',
  });
  assert.equal(oneSentence.errors.length, 0);
  assert.equal(oneSentence.units.length, 1);
  assert.equal(oneSentence.units[0].references.length, 2);
  const unsplit = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '第一句。第二句。[seq 1-2｜turn-000001]',
  });
  assert.equal(unsplit.units.length, 0);
  assert.equal(unsplit.errors[0].code, 'unsplit-evidence-sentences');
});
