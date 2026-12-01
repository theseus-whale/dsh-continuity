import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { selectTemporalHits, buildCitationPresentation, CITATION_TOPIC_INLINE_LIMIT } from '../src/citation/presentation.mjs';
import { decideCitationCue, appendCitationCueDecision, recentCitationUnitIds } from '../src/citation/cue.mjs';
import { observeCitationFoldSummary } from '../src/citation/observe.mjs';
import { rankCitationRelatedCandidates } from '../src/citation/related.mjs';
import { readCitationShadow } from '../src/citation/store.mjs';

const ref = (seq, turnId = `turn-${String(seq).padStart(6, '0')}`) => ({ seqStart: seq, seqEnd: seq, turnId });
const unit = (id, score, seq, text = id, topicKey = 'b1') => ({ unitId: id, score, references: [ref(seq)], text, displayText: text, topicKey });

test('temporal hits use best, band-earliest and band-latest with identity deduplication', () => {
  const rows = [unit('old', 0.93, 10), unit('best', 0.95, 50), unit('new', 0.94, 90), unit('noise', 0.2, 1)];
  assert.deepEqual(selectTemporalHits(rows).map(row => row.unitId), ['best', 'new', 'old']);
  assert.deepEqual(selectTemporalHits(rows.slice(0, 2)).map(row => row.unitId), ['best', 'old']);
  assert.deepEqual(selectTemporalHits([rows[1]]).map(row => row.unitId), ['best']);
  assert.deepEqual(selectTemporalHits([rows[0], rows[0], rows[1]]).map(row => row.unitId), ['best', 'old']);
  assert.deepEqual(selectTemporalHits([unit('late-low', 0.88, 99), unit('early-high', 0.9, 1)]).map(row => row.unitId), ['early-high', 'late-low']);
  assert.deepEqual(selectTemporalHits([unit('excluded', 0.54, 1)]), []);

  const scattered = [unit('low-old', 0.59, 1), unit('near-old', 0.68, 10), unit('peak', 0.70, 50), unit('near-new', 0.67, 90), unit('low-new', 0.55, 99)];
  assert.deepEqual(selectTemporalHits(scattered).map(row => row.unitId), ['peak', 'near-old', 'near-new']);
  assert.deepEqual(selectTemporalHits([unit('below-band', 0.65, 1), unit('peak', 0.70, 50)]).map(row => row.unitId), ['peak', 'below-band']);
  assert.deepEqual(selectTemporalHits([unit('band-edge', 0.66, 1), unit('peak', 0.70, 50)]).map(row => row.unitId), ['peak', 'band-edge']);
});

test('topic presentation returns all member Facts and a JSON bundle when long', () => {
  const root = path.resolve('.test-temp', 'topic-presentation');
  fs.rmSync(root, { recursive: true, force: true });
  const topic = {
    topicKey: 'b1', foldId: 'f1', foldFrom: 10, foldTo: 20, score: 0.9,
    text: 'Activity: 跑团。\nCurrent: 磨坊调查。',
    members: [unit('u1', 0.9, 11, '发现脚印', 'b1'), unit('u2', 0.8, 12, '听见呼吸', 'b1')],
  };
  const result = buildCitationPresentation({ status: 'ok', matchKind: 'topic', rankedTopicCandidates: [topic] }, { root });
  assert.equal(result.matchKind, 'topic');
  assert.match(result.text, /\[Topic Match\]/);
  assert.match(result.text, /TopicKey: b1/);
  assert.match(result.text, /发现脚印/);
  assert.match(result.text, /听见呼吸/);
  const long = buildCitationPresentation({ status: 'ok', matchKind: 'topic', rankedTopicCandidates: [topic] }, { root, inlineLimit: 10 });
  assert.equal(long.bundles[0].inline, false);
  const bundle = JSON.parse(fs.readFileSync(long.bundles[0].path, 'utf8'));
  assert.equal(bundle.schema, 'topic-bundle/v2');
  assert.equal(bundle.facts.length, 2);
});

test('cue exposes Topic metadata and the same match kind as its presentation', () => {
  const topic = {
    topicKey: 'b1', foldId: 'f1', foldFrom: 10, foldTo: 20, score: 0.9,
    text: 'Activity: 跑团。\nCurrent: 磨坊调查。',
    members: [unit('u1', 0.9, 11, '发现脚印', 'b1')],
  };
  const decision = decideCitationCue({
    recall: { status: 'ok', matchKind: 'topic', rankedTopicCandidates: [topic] },
    calibration: { status: 'ready', tau: 0.5, delta: 0.1 },
  });
  assert.equal(decision.matchKind, 'topic');
  assert.equal(decision.candidate.topicKey, 'b1');
  assert.equal(decision.candidate.unitId, null);
  assert.equal(decision.candidate.topicText, topic.text);
  assert.equal(decision.candidate.topicHeader, 'Activity: 跑团。');
  assert.match(decision.candidate.displayText, /\[Topic Match\]/);
  assert.equal(CITATION_TOPIC_INLINE_LIMIT, 1500);
});

test('Topic duplicate detection uses topicKey when unitId is null', () => {
  const root = path.resolve('.test-temp', 'topic-duplicate');
  fs.rmSync(root, { recursive: true, force: true });
  const topic = {
    topicKey: 'b1', foldId: 'f1', foldFrom: 10, foldTo: 20, score: 0.9,
    text: 'Activity: 跑团。', members: [unit('u1', 0.9, 11, '发现脚印', 'b1')],
  };
  const first = decideCitationCue({
    recall: { status: 'ok', matchKind: 'topic', rankedTopicCandidates: [topic] },
    calibration: { status: 'ready', tau: 0.5, delta: 0.1 },
  });
  appendCitationCueDecision(root, first);
  const recent = recentCitationUnitIds(root);
  assert.equal(recent.has('b1'), true);
  const second = decideCitationCue({
    recall: { status: 'ok', matchKind: 'topic', rankedTopicCandidates: [topic] },
    calibration: { status: 'ready', tau: 0.5, delta: 0.1 },
    recentUnitIds: new Set(['b1']),
  });
  assert.equal(second.wouldInject, false);
  assert.equal(second.reasons.includes('recent-duplicate'), true);
});

test('fact presentation keeps the parent Topic and preserves legacy topic headers', () => {
  const hit = { ...unit('u1', 0.9, 1, '苹果决定'), topic: { text: 'Activity: 方案。' } };
  const result = buildCitationPresentation({ status: 'ok', matchKind: 'unit', rankedCandidates: [hit], candidates: [hit] });
  assert.match(result.text, /\[Fact Match 1\]/);
  assert.match(result.text, /\[Topic\]\nActivity: 方案。/);
  const legacy = buildCitationPresentation({
    status: 'ok', matchKind: 'unit',
    rankedCandidates: [{ ...unit('u2', 0.9, 2, '苹果决定'), topicHeader: '连续性工作线' }],
  });
  assert.match(legacy.text, /\[Topic\]\n连续性工作线/);
});

test('incremental observer writes both Fact and Topic vectors', async () => {
  const root = path.resolve('.test-temp', 'observer-topic-vector');
  fs.rmSync(root, { recursive: true, force: true });
  const projection = {
    units: [{ unitId: 'u1', schemaVersion: 'citation-unit/v3', text: '苹果已经记录。', embeddingText: '苹果已经记录。', references: [ref(1)] }],
    backgrounds: [{ slot: 1, topicKey: 'd'.repeat(64), text: 'Activity: 苹果。', memberCount: 1 }],
    summarySha256: 'a'.repeat(64), rawSha256: 'b'.repeat(64), contextHash: 'c'.repeat(64),
    errors: [],
  };
  await observeCitationFoldSummary({
    root, sessionId: 's1', foldId: 'f1', summaryBlocks: [], projection,
    events: [], from: 1, to: 1, checkpoint: 2,
    embedding: { model: 'test', revision: '1', dimensions: 2 }, embedder: async () => [1, 0],
  });
  const state = readCitationShadow(root, { expectedSessionId: 's1' });
  assert.deepEqual(state.folds[0].units[0].vector, [1, 0]);
  assert.deepEqual(state.folds[0].topics[0].vector, [1, 0]);
});

test('observer can consume materialized Topic summaries without an existing projection', async () => {
  const root = path.resolve('.test-temp', 'observer-topic-summary');
  fs.rmSync(root, { recursive: true, force: true });
  const events = [
    { seq: 1, type: 'user/message', data: { message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '记录苹果方案' }] } } },
    { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '苹果方案已经记录' }] } } },
  ];
  const summaryBlocks = [{ type: 'text', text: '[Topic 1]\nActivity: 苹果方案。\nCurrent: 已记录。\nNext: 无。\n\n[Facts]\n[Topic 1]苹果方案已经记录。' }];
  await observeCitationFoldSummary({
    root, sessionId: 's1', foldId: 'f-topic', summaryBlocks, events, from: 1, to: 2, checkpoint: 3,
    embedding: { model: 'test', revision: '1', dimensions: 2 }, embedder: async () => [1, 0],
  });
  const state = readCitationShadow(root, { expectedSessionId: 's1' });
  assert.equal(state.folds[0].units.length, 1);
  assert.equal(state.folds[0].topics.length, 1);
  assert.deepEqual(state.folds[0].topics[0].vector, [1, 0]);
});

test('related ranking applies shared Fact and Topic bonuses without changing chronology', async () => {
  const candidates = [
    { turnId: 'turn-a', seqStart: 1, seqEnd: 1, text: '无关内容', direction: 'prev', ordinalGap: 1 },
    { turnId: 'turn-b', seqStart: 2, seqEnd: 2, text: '无关内容', direction: 'next', ordinalGap: 1 },
  ];
  const { ranked } = await rankCitationRelatedCandidates({
    anchor: { text: '锚点内容' }, candidates,
    conclusions: [{ unitId: 'u1', topicKey: 'b1', text: '关联事实', topic: { text: '关联 Topic' } }],
    embedder: async () => [1, 0],
    relationFor: candidate => candidate.turnId === 'turn-b' ? { sharedFact: true, sharedTopic: true } : { sharedFact: false, sharedTopic: false },
  });
  const related = ranked.find(row => row.turnId === 'turn-b');
  assert.equal(related.relationMultiplier, 1.45);
  assert.equal(related.sharedFact, true);
  assert.equal(related.sharedTopic, true);
  assert.equal(ranked[0].ordinalGap, 1);
  assert.equal(ranked[1].ordinalGap, 1);
});
