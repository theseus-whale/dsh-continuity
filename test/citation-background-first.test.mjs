import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseBackgroundFirst } from '../src/citation/background-first.mjs';
import { alignUnitsToRawTurnsV2, buildBackgroundFirstProjection, CITATION_ALIGNMENT_VERSION } from '../src/citation/alignment-v2.mjs';
import { createCitationRebuildService } from '../src/citation/rebuild.mjs';
import { readCitationShadow } from '../src/citation/store.mjs';

const keywordEmbedder = async text => {
  const source = String(text);
  const vector = [source.includes('方案') ? 1 : 0, source.includes('测试') ? 1 : 0, source.includes('回归') ? 1 : 0];
  const norm = Math.hypot(...vector) || 1;
  return vector.map(value => value / norm);
};

const threeBackgrounds = [
  '[Background 1]',
  'Activity: 连续性工程。',
  'Current: 管道已经升级。',
  '',
  '[Background 2]',
  'Activity: 跑团，数箍事件。',
  'Current: 纸条留在磨坊。',
  '',
  '[Background 3]',
  'Activity: 发布准备。',
  'Current: 包未安装。',
  '',
  '[Facts]',
  '[Background 1]引用管道已经升级到背景优先。',
  '[Background 1]旧 job 不再续跑。',
  '[Background 2]纸条写着六已收。',
  '[Background 3]新包尚未安装。',
].join('\n');

test('three background blocks and their conclusions parse into local handles only', () => {
  const parsed = parseBackgroundFirst({ summary: threeBackgrounds, foldId: 'f1' });
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.backgrounds.length, 3);
  assert.deepEqual(parsed.backgrounds.map(background => background.slot), [1, 2, 3]);
  assert.deepEqual(parsed.backgrounds.map(background => background.memberCount), [2, 1, 1]);
  assert.equal(parsed.units.length, 4);
  assert.deepEqual(parsed.units.map(unit => unit.backgroundSlot), [1, 1, 2, 3]);
  assert.equal(parsed.units[0].text, '引用管道已经升级到背景优先。');
  assert.equal(parsed.units[0].conclusionIndex, 1);
  for (const unit of parsed.units) {
    assert.match(unit.unitId, /^bu-[0-9a-f]{24}$/);
    assert.doesNotMatch(unit.text, /seq|turn-\d+|contextId/i);
    assert.equal(unit.backgroundKey, parsed.backgrounds.find(background => background.slot === unit.backgroundSlot).backgroundKey);
  }
});

test('a background evidence suffix is stripped without discarding the background fact', () => {
  const summary = ['[Background 1]', 'Activity: 引用原文。 [seq 1-2｜turn-000001]', '', '[Facts]', '[Background 1]结论成立。'].join('\n');
  const parsed = parseBackgroundFirst({ summary, foldId: 'f1' });
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.backgrounds[0].text, 'Activity: 引用原文。');
  assert.equal(parsed.units.length, 1);
  assert.equal(parsed.warnings[0].code, 'background-coordinate-stripped');
  assert.equal(parsed.warnings[0].kind, 'seq');
});

test('a conclusion citing an undeclared background handle is rejected', () => {
  const summary = ['[Background 1]', 'Activity: 连续性工程。', '', '[Facts]', '[Background 1]已声明的结论。', '[Background 7]未知背景的结论。'].join('\n');
  const parsed = parseBackgroundFirst({ summary, foldId: 'f1' });
  assert.equal(parsed.errors.length, 1);
  const unknown = parsed.errors.find(error => error.code === 'unknown-background-handle');
  assert.equal(unknown?.slot, 7);
  // Only the well-formed line is accepted; a caller must treat any error as a failed fold.
  assert.equal(parsed.units.length, 1);
  assert.equal(parsed.units[0].text, '已声明的结论。');
});

test('formal evidence suffixes are stripped and reported without losing conclusions', () => {
  for (const [line, text, kind] of [
    ['[Background 1]结论挂在证据上。｜turn-000001', '结论挂在证据上。', 'turnId'],
    ['[Background 1]结论带着证据。 [seq 1-2｜raw]', '结论带着证据。', 'seq'],
    ['[Background 1]结论带着证据。｜contextId=old-context', '结论带着证据。', 'contextId'],
  ]) {
    const summary = ['[Background 1]', 'Activity: 连续性工程。', '', '[Facts]', line].join('\n');
    const parsed = parseBackgroundFirst({ summary, foldId: 'f1' });
    assert.deepEqual(parsed.errors, [], line);
    assert.equal(parsed.units.length, 1, line);
    assert.equal(parsed.units[0].text, text, line);
    assert.equal(parsed.warnings[0].code, 'conclusion-coordinate-stripped', line);
    assert.equal(parsed.warnings[0].kind, kind, line);
  }
});

test('bare seq numbers that report source facts remain ordinary conclusion text', () => {
  const conclusions = [
    '[Background 1]save 回执显示 segment 5/5、seq 12345..12498、57 节点。',
    '[Background 1]T2 主段已折进 gist seq=12344，调度只拿到碎片。',
  ];
  const summary = ['[Background 1]', 'Activity: 连续性工程。', '', '[Facts]', ...conclusions].join('\n');
  const parsed = parseBackgroundFirst({ summary, foldId: 'f1' });
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.units.map(unit => unit.text), conclusions.map(line => line.replace('[Background 1]', '')));
});

test('historical coordinate facts are preserved bare or inside inline code', () => {
  const conclusions = [
    '[Background 1]shadow.16 的 16 条证据句共用 [seq 10-38｜turn-000010]。',
    '[Background 1]sourceView 只有块头 turn-000061，模型误写 turn-000067。',
    '[Background 1]responseText 为“结论。｜turn-000010”共 18 行。',
    '[Background 1]旧摘要同时保留 `[seq 10-38]`、`turn-000067` 与 `contextId=old`。',
  ];
  const backgrounds = [
    '历史验收讨论了未闭合的 [seq 36 与非法 turn-000067。',
    'responseText 为“结论。｜turn-000010”共 18 行。',
    '旧摘要也保留 `[seq 10-38｜turn-000010]` 与 `contextId=old`。',
  ];
  const summary = ['[Background 1]', ...backgrounds, '', '[Facts]', ...conclusions].join('\n');
  const parsed = parseBackgroundFirst({ summary, foldId: 'meta-coordinates' });
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.units.map(unit => unit.text), conclusions.map(line => line.replace('[Background 1]', '')));
  assert.equal(parsed.backgrounds[0].text, backgrounds.join('\n'));
});

const twoTurns = [
  { turnId: 'turn-000001', seqStart: 1, seqEnd: 2, text: '决定采用引用方案' },
  { turnId: 'turn-000003', seqStart: 3, seqEnd: 4, text: '回归测试已经通过' },
];

test('a conclusion that clears the multi-turn gate materializes both coordinates', async () => {
  const aligned = await alignUnitsToRawTurnsV2({
    units: [{ unitId: 'u1', sourceLine: 1, text: '决定采用引用方案，回归测试已经通过。' }],
    turnDocs: twoTurns,
    embedder: keywordEmbedder,
  });
  const unit = aligned[0];
  assert.equal(unit.alignmentKind, 'multi-turn');
  assert.equal(unit.references.length, 2);
  assert.deepEqual(unit.references.map(reference => reference.turnId).sort(), ['turn-000001', 'turn-000003']);
  assert.equal(unit.reviewFlag, false);
});

test('a conclusion below the multi-turn gate keeps the primary coordinate and a review candidate', async () => {
  const aligned = await alignUnitsToRawTurnsV2({
    units: [{ unitId: 'u1', sourceLine: 1, text: '决定采用引用方案，回归测试已经通过。' }],
    turnDocs: [
      { turnId: 'turn-000001', seqStart: 1, seqEnd: 2, text: '决定采用引用方案' },
      { turnId: 'turn-000003', seqStart: 3, seqEnd: 4, text: '测试通过' },
    ],
    embedder: keywordEmbedder,
  });
  const unit = aligned[0];
  assert.equal(unit.alignmentKind, 'multi-turn-candidate');
  assert.equal(unit.references.length, 1);
  assert.equal(unit.references[0].turnId, 'turn-000001');
  assert.equal(unit.reviewFlag, true);
  assert.equal(unit.candidateReferences.length, 2);
  assert.equal(Array.isArray(unit.clauseDiagnostics), true);
  assert.equal(unit.multiTurnEvidence[0].autoMaterializable, false);
});

test('raw turns without a conclusion are reported as coverage-incomplete, not as a failure', async () => {
  const turnDocs = [
    ...twoTurns,
    { turnId: 'turn-000005', seqStart: 5, seqEnd: 6, text: '第三段原文另有事实' },
  ];
  const built = await buildBackgroundFirstProjection({
    summary: ['[Background 1]', 'Activity: 覆盖检查。', '', '[Facts]', '[Background 1]决定采用引用方案。'].join('\n'),
    sessionId: 's1', foldId: 'f1', turnDocs, embedder: keywordEmbedder,
  });
  assert.deepEqual(built.errors, []);
  assert.equal(built.coverage.incomplete, 2);
  assert.equal(built.coverage.turns.filter(turn => turn.status === 'coverage-incomplete').length, 2);
  assert.equal(built.projection.stats.coverageIncomplete, 2);
  assert.equal(built.projection.review.required, true);
  assert.equal(built.projection.review.reasons.includes('coverage-incomplete'), true);
  assert.equal(built.projection.alignmentVersion, CITATION_ALIGNMENT_VERSION);
  assert.equal(built.projection.units.length, 1);
});

const message = (seq, role, text) => ({
  seq,
  type: role === 'user' ? 'user/message' : 'assistant/message',
  data: { message: { role, source: role === 'user' ? { kind: 'user' } : undefined, content: [{ type: 'text', text }] } },
});

test('a rebuild whose conclusions leave raw turns uncovered ends complete-with-review, never complete', async () => {
  const root = path.resolve('.test-temp', 'citation-background-review');
  fs.rmSync(root, { recursive: true, force: true });
  const events = [
    message(1, 'user', '请确定方案'), message(2, 'assistant', '决定采用引用方案'),
    message(3, 'user', '验收如何'), message(4, 'assistant', '测试已经通过'),
    {
      seq: 5, type: 'compaction/summary',
      data: { compactionId: 'fold-1', shadowedRange: { start: 1, end: 4 }, summary: [{ type: 'text', text: '旧摘要' }] },
    },
  ];
  const partial = ['[Background 1]', 'Activity: 引用管道。', '', '[Facts]', '[Background 1]决定采用引用方案。'].join('\n');
  const service = createCitationRebuildService({
    home: root,
    sessionQuery: { readSession: async () => ({ events }) },
    provider: async () => ({ text: partial, finishReason: { kind: 'stop' } }),
    embedder: keywordEmbedder,
    embedding: { model: 'test-bge', dimensions: 3, revision: '1' },
  });
  const started = await service.start('s1');
  const complete = await service.wait(started.jobId);
  assert.equal(complete.status, 'complete-with-review');
  assert.equal(complete.review.required, true);
  assert.equal(complete.review.coverageIncomplete, 1);
  assert.deepEqual(complete.review.folds, ['fold-1']);
  const state = readCitationShadow(complete.shadowRoot, {
    expectedSessionId: 's1', expectedEmbedding: { model: 'test-bge', dimensions: 3, revision: '1' },
  });
  assert.equal(state.folds[0].review.required, true);
  assert.equal(state.folds[0].coverage.incomplete, 1);
  assert.equal(state.folds[0].units.length, 1);
  fs.rmSync(root, { recursive: true, force: true });
});
