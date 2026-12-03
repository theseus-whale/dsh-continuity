import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { selectTemporalHits, buildCitationPresentation, CITATION_TOPIC_INLINE_LIMIT } from '../src/citation/presentation.mjs';
import { decideCitationCue, finalizeCitationCueDecision, appendCitationCueDecision, visibleCitationCues } from '../src/citation/cue.mjs';
import { observeCitationFoldSummary } from '../src/citation/observe.mjs';
import { rankCitationRelatedCandidates } from '../src/citation/related.mjs';
import { readCitationShadow } from '../src/citation/store.mjs';

const ref = (seq, turnId = `turn-${String(seq).padStart(6, '0')}`) => ({ seqStart: seq, seqEnd: seq, turnId });
// Since 5.1.20 the second slot leaves the best hit's Topic, so a unit carries its own Topic unless told otherwise.
const unit = (id, score, seq, text = id, topicKey = `t-${id}`) => ({ unitId: id, score, references: [ref(seq)], text, displayText: text, topicKey });

test('temporal hits use best, band-earliest and band-latest with one hit per Topic', () => {
  const rows = [unit('old', 0.93, 10), unit('best', 0.95, 50), unit('new', 0.94, 90), unit('noise', 0.2, 1)];
  assert.deepEqual(selectTemporalHits(rows).map(row => row.unitId), ['best', 'new', 'old']);
  assert.deepEqual(selectTemporalHits(rows.slice(0, 2)).map(row => row.unitId), ['best', 'old']);
  assert.deepEqual(selectTemporalHits([rows[1]]).map(row => row.unitId), ['best']);
  assert.deepEqual(selectTemporalHits([rows[0], rows[0], rows[1]]).map(row => row.unitId), ['best', 'old']);
  assert.deepEqual(selectTemporalHits([unit('late-low', 0.88, 99), unit('early-high', 0.9, 1)]).map(row => row.unitId), ['early-high', 'late-low']);
  assert.deepEqual(selectTemporalHits([unit('excluded', 0.54, 1)]), []);

  // All in one Topic: one hit. Since 5.1.20 a temporal slot that shows a Topic the result already shows
  // is merged into that hit, so the same-Topic rows take no slot (until 5.1.19 they followed in time order).
  const oneTopic = rows.map(row => ({ ...row, topicKey: 'b1' }));
  assert.deepEqual(selectTemporalHits(oneTopic).map(row => row.unitId), ['best']);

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

test('a Topic cue still in the context withholds the same Topic; identity comes from the text or the decision log', () => {
  const root = path.resolve('.test-temp', 'topic-duplicate');
  fs.rmSync(root, { recursive: true, force: true });
  const topic = {
    topicKey: 'b1', foldId: 'f1', foldFrom: 10, foldTo: 20, score: 0.9,
    text: 'Activity: 跑团。', members: [unit('u1', 0.9, 11, '发现脚印', 'b1')],
  };
  const recall = { status: 'ok', matchKind: 'topic', rankedTopicCandidates: [topic] };
  const first = finalizeCitationCueDecision(decideCitationCue({
    recall, calibration: { status: 'ready', tau: 0.5, delta: 0.1 },
  }), { live: true });
  assert.equal(first.injected, true);
  assert.deepEqual(first.presented, [{ kind: 'topic', topicKey: 'b1', unitId: null }]);
  appendCitationCueDecision(root, first);
  const shown = (dir, texts) => {
    const cues = visibleCitationCues(dir, texts);
    return { facts: [...cues.facts], topics: [...cues.topics] };
  };
  // Nothing on the surface: nothing is withheld, whatever was injected before.
  assert.deepEqual(shown(root, []), { facts: [], topics: [] });
  assert.deepEqual(shown(root, ['无关的提示']), { facts: [], topics: [] });
  // The injected text itself: the decision log gives the identity even without a TopicKey line.
  assert.deepEqual(shown(root, [first.injectionText]), { facts: [], topics: ['b1'] });
  // A Topic cue whose log row is gone still carries its TopicKey.
  assert.deepEqual(shown(path.join(root, 'no-log'), ['[Topic Match]\nTopicKey: b1\nActivity: 跑团。']), { facts: [], topics: ['b1'] });
  // A Fact cue carries its parent's TopicKey, but it was not a Topic hit: its text alone names nothing.
  assert.deepEqual(shown(path.join(root, 'no-log'), ['[Fact Match 1]\nTopicKey: b1\n[Topic]\nActivity: 跑团。\n发现脚印 [seq 11-11｜turn-000011]']), { facts: [], topics: [] });
  const visible = visibleCitationCues(root, [first.injectionText]);
  const second = decideCitationCue({
    recall, calibration: { status: 'ready', tau: 0.5, delta: 0.1 },
    visibleCues: visible,
  });
  assert.equal(second.wouldInject, false);
  assert.deepEqual(second.reasons, ['already-in-context']);
  assert.equal(second.keptInContext, true);
  // The same Topic below Cue τ: the cue in the context is stale and is not kept.
  const stale = decideCitationCue({
    recall, calibration: { status: 'ready', tau: 0.95, delta: 0.1 },
    visibleCues: visible,
  });
  assert.deepEqual(stale.reasons, ['below-tau', 'already-in-context']);
  assert.equal(stale.keptInContext, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('identity follows the kind of hit: the same Fact is withheld by a Fact cue, the same Topic by a Topic cue', () => {
  const root = path.resolve('.test-temp', 'fact-duplicate');
  fs.rmSync(root, { recursive: true, force: true });
  const topicOf = key => ({ topicKey: key, foldId: 'f1', foldFrom: 10, foldTo: 20, score: 0.9, text: 'Activity: 跑团。', members: [unit('u1', 0.9, 11, '发现脚印', key)] });
  const factRecall = (...rows) => ({ status: 'ok', matchKind: 'fact', rankedCandidates: rows });
  const topicRecall = topic => ({ status: 'ok', matchKind: 'topic', rankedTopicCandidates: [topic] });
  const calibration = { status: 'ready', tau: 0.5, delta: 0.1 };
  const live = decision => finalizeCitationCueDecision(decision, { live: true });
  // A Fact cue for u1 under Topic b1 was injected and is still on the surface.
  const first = live(decideCitationCue({
    recall: factRecall(unit('u1', 0.9, 11, '发现脚印', 'b1'), unit('u2', 0.7, 12, '追踪', 'b1')),
    calibration,
  }));
  assert.equal(first.injected, true);
  appendCitationCueDecision(root, first);
  const visible = visibleCitationCues(root, [first.injectionText]);
  assert.deepEqual({ facts: [...visible.facts], topics: [...visible.topics] }, { facts: ['u1'], topics: [] });
  // The same Fact again: withheld, the cue stays.
  const same = decideCitationCue({ recall: factRecall(unit('u1', 0.9, 11, '发现脚印', 'b1')), calibration, visibleCues: visible });
  assert.deepEqual(same.reasons, ['already-in-context']);
  assert.equal(same.keptInContext, true);
  assert.deepEqual(same.presented, [{ kind: 'fact', topicKey: 'b1', unitId: 'u1' }]);
  // Another Fact of the same Topic: it was never shown, so it replaces the cue.
  const sibling = decideCitationCue({ recall: factRecall(unit('u2', 0.9, 12, '追踪', 'b1')), calibration, visibleCues: visible });
  assert.deepEqual(sibling.reasons, []);
  assert.equal(sibling.wouldInject, true);
  // The parent Topic as a Topic hit: the Fact cue did not present it as a Topic hit.
  const parent = decideCitationCue({ recall: topicRecall(topicOf('b1')), calibration, visibleCues: visible });
  assert.deepEqual(parent.reasons, []);
  assert.equal(parent.wouldInject, true);

  // A Topic cue for b1 lists its member Facts; that does not count as having shown u2 as a Fact hit.
  const topicCue = live(decideCitationCue({ recall: topicRecall({ ...topicOf('b1'), members: [unit('u2', 0.9, 12, '追踪', 'b1')] }), calibration }));
  assert.equal(topicCue.injected, true);
  appendCitationCueDecision(root, topicCue);
  const topicVisible = visibleCitationCues(root, [topicCue.injectionText]);
  assert.deepEqual({ facts: [...topicVisible.facts], topics: [...topicVisible.topics] }, { facts: [], topics: ['b1'] });
  assert.deepEqual(decideCitationCue({ recall: topicRecall(topicOf('b1')), calibration, visibleCues: topicVisible }).reasons, ['already-in-context']);
  assert.deepEqual(decideCitationCue({ recall: factRecall(unit('u2', 0.9, 12, '追踪', 'b1')), calibration, visibleCues: topicVisible }).reasons, []);
  // Both cues on the surface: either identity withholds its own kind.
  const both = visibleCitationCues(root, [first.injectionText, topicCue.injectionText]);
  assert.deepEqual({ facts: [...both.facts], topics: [...both.topics] }, { facts: ['u1'], topics: ['b1'] });
  // A row from before the `presented` field names only its best hit.
  fs.appendFileSync(path.join(root, 'cue-decisions.jsonl'), `${JSON.stringify({
    schemaVersion: 'citation-cue-decision/v1', matchKind: 'fact', injected: true, injectionMode: 'live', injectionText: '旧提示',
    candidate: { topicKey: 'b9', unitId: 'u9' }, reasons: [],
  })}\n`);
  const legacy = visibleCitationCues(root, ['旧提示']);
  assert.deepEqual({ facts: [...legacy.facts], topics: [...legacy.topics] }, { facts: ['u9'], topics: [] });
  fs.rmSync(root, { recursive: true, force: true });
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
