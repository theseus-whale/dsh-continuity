import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { correctCitationFact } from '../src/citation/correction.mjs';
import { readCitationShadow, writeFoldProjection } from '../src/citation/store.mjs';
import { recallCitationShadow, formatCitationRecall } from '../src/citation/query.mjs';
import { createMemoryCorrectionTool } from '../src/citation/memory-correction-tool.mjs';

const embedding = { model: 'test-bge', revision: '1', dimensions: 2 };
const unitId = 'bu-0123456789abcdef01234567';
const topicKey = 'a'.repeat(64);
const message = (seq, role, text) => ({
  seq,
  type: role === 'user' ? 'user/message' : 'assistant/message',
  data: { message: { role, source: role === 'user' ? { kind: 'user' } : undefined, content: [{ type: 'text', text }] } },
});
const events = [
  message(1, 'user', '苹果数量是 2'), message(2, 'assistant', '已记录苹果'),
  message(3, 'user', '香蕉数量是 3'), message(4, 'assistant', '已记录香蕉'),
  message(5, 'user', '未来橙子数量是 4'), message(6, 'assistant', '未来内容'),
];
const embedder = async text => String(text).includes('香蕉') ? [1, 0] : [0, 1];
const aligner = async ({ units, turnDocs }) => {
  const turn = units[0].text.includes('香蕉') ? turnDocs.find(candidate => candidate.text.includes('香蕉')) : turnDocs[0];
  const reference = { turnId: turn.turnId, seqStart: turn.seqStart, seqEnd: turn.seqEnd };
  return [{
    ...units[0], reference, references: [reference], alignmentKind: 'single-turn',
    supportScore: 0.9, baselineSupport: 0.85, margin: 0.4,
    choiceReason: 'test-alignment', reviewFlag: false,
  }];
};

function prepare(root) {
  fs.rmSync(root, { recursive: true, force: true });
  const reference = { turnId: 'turn-000001', seqStart: 1, seqEnd: 2 };
  const projection = {
    units: [{
      schemaVersion: 'citation-unit/v3', unitId, sessionId: 's1', foldId: 'fold-1',
      unitIndex: 0, sourceLine: 7, conclusionIndex: 1,
      text: '苹果数量是 2。', embeddingText: '苹果数量是 2。', displayText: '苹果数量是 2。',
      references: [reference], alignmentKind: 'single-turn', supportScore: 0.8,
      baselineSupport: 0.8, margin: 0.3, choiceReason: 'initial', reviewFlag: false,
      summarySha256: 'e'.repeat(64), topicSlot: 1, topicKey, vector: [0, 1],
    }],
    backgrounds: [{ slot: 1, topicKey, text: 'Activity: 苹果方案。\nCurrent: 已记录。\nNext: 无。', memberCount: 1, vector: [0, 1] }],
    summarySha256: 'b'.repeat(64), rawSha256: 'c'.repeat(64), contextHash: 'd'.repeat(64),
    errors: [], stats: { acceptedUnits: 1, references: 1, bodyCharacters: 9, reviewUnits: 0 },
    review: { required: false, reasons: [], reviewUnits: 0 },
  };
  writeFoldProjection(root, {
    sessionId: 's1', foldId: 'fold-1', from: 1, to: 4, checkpoint: 7, embedding, projection,
  });
}

const args = (root, overrides = {}) => ({
  root, sessionId: 's1', unitId, text: '香蕉数量已改为 3。', turnIds: ['turn-000003'],
  events, embedder, aligner, ...overrides,
});

test('correction updates one Fact, preserves Topic identity, refreshes retrieval and invalidates only its bundle', async () => {
  const root = path.resolve('.test-temp', 'citation-correction-success');
  prepare(root);
  const before = readCitationShadow(root, { expectedSessionId: 's1' });
  const bundle = path.join(root, 'topic-bundles', 'fold-1', `${topicKey}.json`);
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  fs.writeFileSync(bundle, JSON.stringify({ facts: [{ text: '苹果数量是 2。' }] }));
  const otherBundle = path.join(root, 'topic-bundles', 'other-fold', `${'f'.repeat(64)}.json`);
  fs.mkdirSync(path.dirname(otherBundle), { recursive: true });
  fs.writeFileSync(otherBundle, '{}');

  const audit = await correctCitationFact(args(root));
  const after = readCitationShadow(root, { expectedSessionId: 's1' });
  const unit = after.folds[0].units[0];
  assert.equal(after.folds.length, 1);
  assert.equal(after.folds[0].units.length, 1);
  assert.deepEqual(after.folds[0].topics, before.folds[0].topics);
  assert.equal(after.folds[0].summarySha256, before.folds[0].summarySha256);
  assert.equal(after.folds[0].rawSha256, before.folds[0].rawSha256);
  assert.equal(unit.text, '香蕉数量已改为 3。');
  assert.equal(unit.embeddingText, unit.text);
  assert.equal(unit.displayText, unit.text);
  assert.deepEqual(unit.vector, [1, 0]);
  assert.deepEqual(unit.references, [{ turnId: 'turn-000003', seqStart: 3, seqEnd: 4 }]);
  assert.deepEqual(unit.declaredReferences, unit.references);
  assert.deepEqual(unit.alignedReferences, unit.references);
  assert.equal(unit.referenceAgreement, undefined);
  assert.equal(unit.correction.referenceAgreement, true);
  assert.equal(unit.correction.previousTextSha256.length, 64);
  assert.equal(JSON.stringify(unit).includes('苹果数量是 2。'), false);
  assert.equal(audit.versionsRetained, 0);
  assert.equal(audit.factCountBefore, audit.factCountAfter);
  assert.equal(audit.topicCountBefore, audit.topicCountAfter);
  assert.equal(fs.existsSync(bundle), false);
  assert.equal(fs.existsSync(otherBundle), true);

  const recalled = await recallCitationShadow({ root, sessionId: 's1', query: '香蕉数量', cutoff: 7, embedder });
  const presented = formatCitationRecall(recalled, { tau: 0.55 });
  assert.match(presented, /香蕉数量已改为 3/);
  assert.doesNotMatch(presented, /苹果数量是 2/);
  const regenerated = path.join(root, 'topic-bundles', 'fold-1', `${topicKey}.json`);
  assert.equal(fs.existsSync(regenerated), false, 'Fact Match does not needlessly regenerate a Topic bundle');
  fs.rmSync(root, { recursive: true, force: true });
});

test('declared and aligned evidence remain separate and disagreement enters review', async () => {
  const root = path.resolve('.test-temp', 'citation-correction-disagreement');
  prepare(root);
  const misaligned = async ({ units, turnDocs }) => {
    const rows = await aligner({ units, turnDocs });
    const turn = turnDocs[0];
    rows[0].reference = { turnId: turn.turnId, seqStart: turn.seqStart, seqEnd: turn.seqEnd };
    rows[0].references = [rows[0].reference];
    return rows;
  };
  const audit = await correctCitationFact(args(root, { aligner: misaligned }));
  const unit = readCitationShadow(root).folds[0].units[0];
  assert.equal(audit.referenceAgreement, false);
  assert.equal(audit.reviewFlag, true);
  assert.deepEqual(unit.declaredReferences.map(ref => ref.turnId), ['turn-000003']);
  assert.deepEqual(unit.alignedReferences.map(ref => ref.turnId), ['turn-000001']);
  assert.deepEqual(unit.references, unit.declaredReferences);
  assert.equal(readCitationShadow(root).folds[0].review.required, true);
  assert.ok(readCitationShadow(root).folds[0].review.reasons.includes('alignment-review'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('invalid targets, text, evidence and vectors leave the original state byte-identical', async (t) => {
  const cases = [
    ['numeric Fact id', { unitId: '11' }, /complete bu-\*/],
    ['unknown Fact', { unitId: 'bu-ffffffffffffffffffffffff' }, /unknown Fact/],
    ['empty text', { text: '   ' }, /must not be empty/],
    ['fabricated turn', { turnIds: ['turn-999999'] }, /not raw natural turns/],
    ['future turn outside fold', { turnIds: ['turn-000005'] }, /not raw natural turns/],
    ['empty evidence', { turnIds: [] }, /non-empty array/],
    ['invalid vector', { embedder: async () => [Number.NaN, 0] }, /finite dimensions/],
    ['wrong vector dimensions', { embedder: async () => [1] }, /2 finite dimensions/],
  ];
  for (const [name, overrides, error] of cases) {
    await t.test(name, async () => {
      const root = path.resolve('.test-temp', `citation-correction-reject-${cases.indexOf(cases.find(item => item[0] === name))}`);
      prepare(root);
      const file = path.join(root, 'state.json');
      const before = fs.readFileSync(file);
      await assert.rejects(correctCitationFact(args(root, overrides)), error);
      assert.deepEqual(fs.readFileSync(file), before);
      fs.rmSync(root, { recursive: true, force: true });
    });
  }
});

test('a persisted rebuild without an in-memory execution body is interrupted; terminal jobs do not block', async () => {
  const root = path.resolve('.test-temp', 'citation-correction-rebuild-lock');
  prepare(root);
  const jobDir = path.join(root, 'citation-rebuild-jobs', 'job-active');
  fs.mkdirSync(jobDir, { recursive: true });
  const jobFile = path.join(jobDir, 'job.json');
  fs.writeFileSync(jobFile, JSON.stringify({ jobId: 'job-active', sessionId: 's1', status: 'running' }));
  await correctCitationFact(args(root));
  assert.equal(JSON.parse(fs.readFileSync(jobFile, 'utf8')).status, 'interrupted');
  assert.equal(readCitationShadow(root).folds[0].units[0].text, '香蕉数量已改为 3。');
  fs.writeFileSync(jobFile, JSON.stringify({ jobId: 'job-active', sessionId: 's1', status: 'complete-with-review' }));
  await correctCitationFact(args(root));
  assert.equal(readCitationShadow(root).folds[0].units[0].text, '香蕉数量已改为 3。');
  fs.rmSync(root, { recursive: true, force: true });
});

test('tool rejects Topic or identity tampering and never falls back to legacy writes', async () => {
  let calls = 0;
  const tool = createMemoryCorrectionTool({ citation: async () => { calls += 1; return null; } });
  const exec = { agent: { session: { id: 's1' } } };
  await assert.rejects(tool.execute({ unitId, text: '新事实', turnIds: ['turn-000003'], topicKey: 'tampered' }, exec), /immutable or unknown fields/);
  assert.equal(calls, 0);
  await assert.rejects(tool.execute({ unitId, text: '新事实', turnIds: ['turn-000003'] }, exec), /citation shadow unavailable/);
  assert.equal(calls, 1);
  assert.equal(tool.parameters.oneOf[1].additionalProperties, false);
  assert.deepEqual(tool.parameters.oneOf[1].required, ['unitId', 'text', 'turnIds']);
});

test('continuity panel consumes correction help from the observed tool definition', async () => {
  const client = fs.readFileSync(path.resolve('client.js'), 'utf8');
  const host = fs.readFileSync(path.resolve('src', 'index.mjs'), 'utf8');
  assert.doesNotMatch(host, /PANEL_TOOL_NAMES/);
  assert.doesNotMatch(client, /TOOL_NOTES/);

  const { buildGlobalPanelExtras } = await import('../src/index.mjs');
  const tool = createMemoryCorrectionTool({ citation: async () => null });
  assert.match(tool.help, /只修正一条仍然有效的 Fact/);
  assert.match(tool.help, /unitId（完整 bu-\*）/);
  assert.match(tool.help, /memory_forget/);
  const panel = buildGlobalPanelExtras(null, [{
    sessionId: 's1', toolDetailsObserved: true,
    toolDetails: [tool],
  }], null);
  const row = panel.toolCatalog.tools.find(candidate => candidate.name === 'memory_correction');
  assert.equal(panel.toolCatalog.observed, true);
  assert.equal(row.help, tool.help);
  assert.equal(row.description, tool.description);
  assert.deepEqual(row.parameters, tool.parameters);
  assert.equal(row.visibleSessions, 1);
});
