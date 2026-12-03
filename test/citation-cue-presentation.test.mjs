import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { decideCitationCue } from '../src/citation/cue.mjs';
import { buildCitationPresentation, selectTemporalHits } from '../src/citation/presentation.mjs';
import { createCitationShadowRuntime, citationRootFor } from '../src/citation/runtime.mjs';
import { parseCitationSummary } from '../src/citation/parse.mjs';
import { writeFoldProjection } from '../src/citation/store.mjs';

const root = path.resolve('.test-temp', 'cue-presentation');
fs.rmSync(root, { recursive: true, force: true });
const fact = (unitId, score, seq, topicKey) => ({
  unitId, score, text: `${unitId}结论。`,
  topic: topicKey ? { topicKey, text: `Topic ${topicKey}` } : null,
  references: [{ seqStart: seq, seqEnd: seq + 1, turnId: `turn-${String(seq).padStart(6, '0')}` }],
});
const recallOf = facts => ({ status: 'ok', matchKind: 'fact', shadowRoot: root, candidates: facts, rankedCandidates: facts });
const calibration = { status: 'ready', tau: 0.9, delta: 0.01 };
const markers = (text, marker) => text.split(marker).length - 1;
const shown = cue => cue.presented.map(hit => hit.unitId);

test('cue takes the best hit and, by default, the best candidate in a different Topic; manual recall keeps all four slots', () => {
  // `sibling` shares the best hit's Topic: it is never the second slot, and in recall it only arrives through a temporal slot.
  const facts = [fact('best', 0.95, 100, 't1'), fact('sibling', 0.94, 50, 't1'), fact('second', 0.93, 20, 't2'), fact('early', 0.92, 1, 't4'), fact('late', 0.91, 200, 't3')];
  const recall = recallOf(facts);
  assert.deepEqual(buildCitationPresentation(recall).hits.map(hit => hit.unitId), ['best', 'second', 'early', 'late']);
  const cue = decideCitationCue({ recall, calibration });
  assert.equal(cue.cueMaxHits, 2);
  assert.equal(cue.presentationHits, 2);
  assert.equal(cue.wouldInject, true);
  assert.deepEqual(shown(cue), ['best', 'second']);
  assert.match(cue.candidate.text, /best结论/);
  assert.match(cue.candidate.text, /second结论/);
  assert.doesNotMatch(cue.candidate.text, /sibling结论|late结论/);
  // cueMaxHits 1: the best hit alone.
  const alone = decideCitationCue({ recall, calibration, cueMaxHits: 1 });
  assert.equal(alone.cueMaxHits, 1);
  assert.equal(alone.presentationHits, 1);
  assert.match(alone.candidate.text, /\[Fact Match 1\]/);
  assert.doesNotMatch(alone.candidate.text, /\[Fact Match 2\]/);
  assert.deepEqual(alone.candidate.references, [facts[0].references[0]]);
});

test('a close runner-up never silences the best hit, and Cue δ is no longer read', () => {
  // Until 5.1.19 this decision was withheld as `ambiguous-margin` (lead 0.0136 < δ 0.03).
  const facts = [fact('best', 0.6982, 100, 't1'), fact('second', 0.6846, 50, 't2'), fact('third', 0.6126, 20, 't3')];
  for (const delta of [0.03, 0, 0.5]) {
    const cue = decideCitationCue({ recall: recallOf(facts), calibration: { status: 'ready', tau: 0.66, delta } });
    assert.equal(cue.wouldInject, true, `δ ${delta}`);
    assert.deepEqual(cue.reasons, [], `δ ${delta}`);
    assert.equal(cue.candidate.score, 0.6982);
    assert.ok(Math.abs(cue.candidate.margin - 0.0136) < 1e-9);
    assert.equal(cue.presentationHits, 2, `δ ${delta}`);
    assert.match(cue.candidate.text, /second结论/);
    assert.doesNotMatch(cue.candidate.text, /third结论/);
  }
  // Cue τ still decides the best hit on its own.
  const gated = decideCitationCue({ recall: recallOf([fact('best', 0.65, 100, 't1'), fact('second', 0.64, 50, 't2')]), calibration: { status: 'ready', tau: 0.66, delta: 0.03 } });
  assert.equal(gated.wouldInject, false);
  assert.deepEqual(gated.reasons, ['below-tau']);
});

test("the maintainer's example: five hits above 0.68, the second is the best one outside the best hit's Topic", () => {
  const facts = [
    fact('f0', 0.702, 10, 't1'), fact('f1', 0.695, 20, 't1'), fact('f2', 0.689, 30, 't1'),
    fact('f3', 0.681, 40, 't2'), fact('f4', 0.680, 50, 't3'),
  ];
  const cue = decideCitationCue({ recall: recallOf(facts), calibration: { status: 'ready', tau: 0.68, delta: 0.02 } });
  assert.equal(cue.wouldInject, true);
  assert.deepEqual(shown(cue), ['f0', 'f3']);
});

test('a second cue hit must clear Cue τ on its own and belong to a different Topic; nothing else limits it', () => {
  const strong = [fact('best', 0.95, 100, 't1'), fact('second', 0.94, 50, 't2'), fact('third', 0.93, 20, 't3')];
  assert.equal(decideCitationCue({ recall: recallOf(strong), calibration, cueMaxHits: 2 }).presentationHits, 2);
  // The second-ranked Fact is below Cue τ (0.9): the cue stays alone even with cueMaxHits 2.
  const weak = [fact('best', 0.95, 100, 't1'), fact('weak', 0.8, 50, 't2'), fact('third', 0.85, 20, 't3')];
  assert.equal(decideCitationCue({ recall: recallOf(weak), calibration, cueMaxHits: 2 }).presentationHits, 1);
  // Far below the best hit but above Cue τ, in another Topic: it joins. There is no band any more.
  const far = [fact('best', 0.95, 100, 't1'), fact('far', 0.905, 50, 't2')];
  const joined = decideCitationCue({ recall: recallOf(far), calibration, cueMaxHits: 2 });
  assert.equal(joined.presentationHits, 2);
  assert.deepEqual(shown(joined), ['best', 'far']);
  // A Fact sharing the best hit's Topic is skipped in favour of the next Fact in another Topic.
  const sameTopic = [fact('best', 0.95, 100, 't1'), fact('sibling', 0.94, 50, 't1'), fact('other', 0.93, 20, 't2')];
  const skipped = decideCitationCue({ recall: recallOf(sameTopic), calibration, cueMaxHits: 2 });
  assert.equal(skipped.presentationHits, 2);
  assert.doesNotMatch(skipped.candidate.text, /sibling结论/);
  assert.match(skipped.candidate.text, /other结论/);
  assert.equal(decideCitationCue({ recall: recallOf(sameTopic), calibration, cueMaxHits: 1 }).presentationHits, 1);
  // Only same-Topic siblings above Cue τ: the cue stays with the best hit.
  const siblings = [fact('best', 0.95, 100, 't1'), fact('sibling', 0.94, 50, 't1')];
  assert.equal(decideCitationCue({ recall: recallOf(siblings), calibration }).presentationHits, 1);
  // Un-calibrated: no floor for a second slot, and a single hit.
  assert.equal(decideCitationCue({ recall: recallOf(strong) }).presentationHits, 1);
  // A cueMaxHits other than 1 falls back to the default of two.
  assert.equal(decideCitationCue({ recall: recallOf(strong), calibration, cueMaxHits: 4 }).cueMaxHits, 2);
});

test('cue never carries the earliest/latest slots', () => {
  const facts = [fact('best', 0.95, 100, 't1'), fact('second', 0.94, 50, 't2'), fact('early', 0.93, 1, 't3'), fact('late', 0.92, 200, 't4')];
  const text = decideCitationCue({ recall: recallOf(facts), calibration, cueMaxHits: 2 }).candidate.text;
  assert.doesNotMatch(text, /early结论|late结论/);
  assert.deepEqual(selectTemporalHits(facts, { limit: 2, temporal: false, slotFloor: 0.9 }).map(row => row.unitId), ['best', 'second']);
  assert.deepEqual(selectTemporalHits(facts, { limit: 4 }).map(row => row.unitId), ['best', 'second', 'early', 'late']);
});

test('manual recall takes the same second slot as the cue; the band only bounds the earliest and the latest', () => {
  // The Owner's example: Recall τ 0.55, best 0.57, band 0.04, second 0.56. The earliest and the latest sit
  // inside the band and below τ, and are still returned; a hit outside the band is not.
  const rows = [fact('best', 0.57, 100, 't1'), fact('second', 0.56, 90, 't2'), fact('early', 0.535, 1, 't3'), fact('late', 0.54, 200, 't4'), fact('outside', 0.52, 300, 't5')];
  assert.deepEqual(selectTemporalHits(rows, { limit: 4, tau: 0.55, scoreBand: 0.04 }).map(row => row.unitId), ['best', 'second', 'early', 'late']);
  // A second hit below Recall τ is not shown, nothing takes its place, and the temporal slots do not move.
  const weak = [fact('best', 0.57, 100, 't1'), fact('weak', 0.54, 150, 't2'), fact('early', 0.535, 1, 't3'), fact('late', 0.54, 200, 't4')];
  assert.deepEqual(selectTemporalHits(weak, { limit: 4, tau: 0.55, scoreBand: 0.04 }).map(row => row.unitId), ['best', 'early', 'late']);
  // Same-Topic siblings are skipped for the second slot, exactly as in the cue...
  const siblings = [fact('best', 0.57, 100, 't1'), fact('sibling', 0.565, 90, 't1'), fact('other', 0.56, 50, 't2')];
  assert.deepEqual(selectTemporalHits(siblings, { limit: 4, tau: 0.55, scoreBand: 0.04 }).map(row => row.unitId), ['best', 'other']);
  // ...and since 5.1.20 a temporal slot does the same: a band row of a Topic the result already shows is
  // merged into that hit, so the sibling inside the band takes no slot (until 5.1.19 it was listed).
  const temporal = [fact('best', 0.57, 100, 't1'), fact('sibling', 0.54, 1, 't1')];
  assert.deepEqual(selectTemporalHits(temporal, { limit: 4, tau: 0.55, scoreBand: 0.04 }).map(row => row.unitId), ['best']);
  // The cue keeps the best hit alone (it has no band), and so does recall once the siblings fall
  // outside the band.
  const alone = [fact('best', 0.57, 100, 't1'), fact('sibling', 0.56, 1, 't1')];
  assert.deepEqual(selectTemporalHits(alone, { limit: 2, temporal: false, slotFloor: 0.55 }).map(row => row.unitId), ['best']);
  assert.deepEqual(selectTemporalHits([fact('best', 0.95, 100, 't1'), fact('sibling', 0.90, 1, 't1')], { limit: 4, tau: 0.55 }).map(row => row.unitId), ['best']);
  // The cue path applies the same τ to its second hit and never uses the band.
  const cueRows = [fact('best', 0.57, 100, 't1'), fact('weak', 0.54, 1, 't2'), fact('second', 0.56, 50, 't3')];
  assert.deepEqual(selectTemporalHits(cueRows, { limit: 2, temporal: false, slotFloor: 0.55 }).map(row => row.unitId), ['best', 'second']);
  // Topic hits: the second Topic must clear τ as well; there is no margin or band for it.
  const topic = (topicKey, score) => ({ topicKey, foldId: 'f1', foldFrom: 10, foldTo: 20, score, text: `Activity: ${topicKey}。`, members: [] });
  const topics = [topic('b1', 0.57), topic('b2', 0.56), topic('b3', 0.54)];
  assert.deepEqual(selectTemporalHits(topics, { kind: 'topic', limit: 4, tau: 0.55, scoreBand: 0.04 }).map(row => row.topicKey), ['b1', 'b2']);
});

test('a Topic cue injects one Topic with its member Facts; the runner-up Topic joins when it clears Cue τ', () => {
  const topic = (topicKey, score) => ({
    topicKey, foldId: 'f1', foldFrom: 10, foldTo: 20, score, text: `Activity: ${topicKey}。`,
    members: [{ unitId: `u-${topicKey}`, text: `${topicKey}成员。`, references: [{ seqStart: 11, seqEnd: 12, turnId: 'turn-000011' }] }],
  });
  const recall = { status: 'ok', matchKind: 'topic', shadowRoot: root, topicCandidates: [topic('b1', 0.95), topic('b2', 0.94)] };
  const alone = decideCitationCue({ recall, calibration, cueMaxHits: 1 });
  assert.equal(alone.presentationHits, 1);
  assert.equal(markers(alone.candidate.text, '[Topic Match]'), 1);
  assert.match(alone.candidate.text, /b1成员/);
  assert.doesNotMatch(alone.candidate.text, /b2成员/);
  assert.equal(markers(decideCitationCue({ recall, calibration, cueMaxHits: 2 }).candidate.text, '[Topic Match]'), 2);
  // b2 at 0.80 is below Cue τ 0.9: it stays out however close or far it is.
  const apart = { status: 'ok', matchKind: 'topic', shadowRoot: root, topicCandidates: [topic('b1', 0.95), topic('b2', 0.80)] };
  assert.equal(markers(decideCitationCue({ recall: apart, calibration, cueMaxHits: 2 }).candidate.text, '[Topic Match]'), 1);
});

test('Facts and Topics share one ranking: the second hit is the next qualifying row of either kind, and so are the temporal slots', () => {
  // The maintainer's example (Cue τ 0.68): 0.688 (fact of topic 1), 0.685 (topic 1), 0.684 (topic 2),
  // 0.683 (fact of topic 2), 0.683 (another fact of topic 1). The cue shows the first fact and topic 2
  // with all its Facts; topic 1 is skipped because it is the best hit's own Topic.
  const span = (seqStart, seqEnd) => [{ seqStart, seqEnd, turnId: `turn-${String(seqStart).padStart(6, '0')}` }];
  const parent = key => ({ topicKey: key, text: `Activity: ${key}。` });
  const rows = [
    { kind: 'fact', unitId: 't1-f1', topicKey: 't1', topic: parent('t1'), text: 't1-f1 的结论。', displayText: 't1-f1 的结论。', references: span(100, 101), score: 0.688, cosine: 0.6, bm25: 0.8 },
    { kind: 'topic', topicKey: 't1', foldId: 'f1', foldFrom: 100, foldTo: 130, text: 'Activity: t1。', score: 0.685, cosine: 0.6, bm25: 0.8,
      members: [{ unitId: 't1-f1', text: 't1-f1 的结论。', references: span(100, 101) }, { unitId: 't1-f3', text: 't1-f3 的结论。', references: span(120, 121) }] },
    { kind: 'topic', topicKey: 't2', foldId: 'f1', foldFrom: 50, foldTo: 60, text: 'Activity: t2。', score: 0.684, cosine: 0.6, bm25: 0.8,
      members: [{ unitId: 't2-f1', text: 't2-f1 的结论。', references: span(50, 51) }, { unitId: 't2-f2', text: 't2-f2 的结论。', references: span(60, 61) }] },
    { kind: 'fact', unitId: 't2-f1', topicKey: 't2', topic: parent('t2'), text: 't2-f1 的结论。', displayText: 't2-f1 的结论。', references: span(50, 51), score: 0.683, cosine: 0.6, bm25: 0.8 },
    { kind: 'fact', unitId: 't1-f3', topicKey: 't1', topic: parent('t1'), text: 't1-f3 的结论。', displayText: 't1-f3 的结论。', references: span(120, 121), score: 0.683, cosine: 0.6, bm25: 0.8 },
    { kind: 'fact', unitId: 't3-f9', topicKey: 't3', topic: parent('t3'), text: 't3-f9 的结论。', displayText: 't3-f9 的结论。', references: span(900, 901), score: 0.66, cosine: 0.6, bm25: 0.75 },
  ];
  const recall = {
    status: 'ok', matchKind: 'fact', shadowRoot: root, ranked: rows,
    rankedCandidates: rows.filter(row => row.kind === 'fact'), candidates: rows.slice(0, 5),
    rankedTopicCandidates: rows.filter(row => row.kind === 'topic'),
  };
  const cue = decideCitationCue({ recall, calibration: { status: 'ready', tau: 0.68, delta: 0.02 } });
  assert.equal(cue.wouldInject, true);
  assert.equal(cue.matchKind, 'fact');
  assert.deepEqual(cue.presented, [{ kind: 'fact', topicKey: 't1', unitId: 't1-f1' }, { kind: 'topic', topicKey: 't2', unitId: null }]);
  assert.equal(cue.candidate.unitId, 't1-f1');
  assert.equal(cue.presentationHits, 2);
  assert.equal(cue.candidate.text, [
    '[Fact Match 1]', 'TopicKey: t1', '[Topic]', 'Activity: t1。', 't1-f1 的结论。 [seq 100-101｜turn-000100]',
    '', '[Topic Match]', 'TopicKey: t2', 'Activity: t2。', '', '[Facts]',
    't2-f1 的结论。 [seq 50-51｜turn-000050]', 't2-f2 的结论。 [seq 60-61｜turn-000060]',
  ].join('\n'));
  assert.deepEqual(cue.candidate.references.map(reference => reference.seqStart), [100, 50, 60]);
  assert.deepEqual(cue.alternatives.slice(0, 3).map(row => `${row.kind}:${row.unitId}`), ['fact:t1-f1', 'topic:t1', 'topic:t2']);
  // Manual recall from the same ranking: the same two slots, then the latest identity in the band
  // [0.648, 0.688]; the earliest one (topic 2, from 50) is already shown.
  const hits = buildCitationPresentation(recall, { root }).hits;
  assert.deepEqual(hits.map(hit => `${hit.kind}:${hit.kind === 'topic' ? hit.topicKey : hit.unitId}`), ['fact:t1-f1', 'topic:t2', 'fact:t3-f9']);
  assert.match(buildCitationPresentation(recall, { root }).text, /\n\n\[Fact Match 2\]\nTopicKey: t3\n\[Topic\]\nActivity: t3。\nt3-f9 的结论。 \[seq 900-901｜turn-000900\]$/);
  // A Topic can be the best hit with a Fact as its second: the Fact does not sit in the Topic's own Topic.
  const topicBest = { status: 'ok', matchKind: 'topic', shadowRoot: root, ranked: [
    { ...rows[2], topicKey: 't5', score: 0.70, text: 'Activity: t5。', members: [] },
    { ...rows[0], unitId: 't5-f1', topicKey: 't5', topic: parent('t5'), text: 't5-f1 的结论。', displayText: 't5-f1 的结论。', score: 0.69 },
    { ...rows[3], unitId: 't6-f1', topicKey: 't6', topic: parent('t6'), text: 't6-f1 的结论。', displayText: 't6-f1 的结论。', score: 0.685 },
  ] };
  const mixed = decideCitationCue({ recall: topicBest, calibration: { status: 'ready', tau: 0.68, delta: 0.02 } });
  assert.equal(mixed.matchKind, 'topic');
  assert.deepEqual(mixed.presented, [{ kind: 'topic', topicKey: 't5', unitId: null }, { kind: 'fact', topicKey: 't6', unitId: 't6-f1' }]);
  assert.match(mixed.candidate.text, /^\[Topic Match\]\nTopicKey: t5\nActivity: t5。\n\n\[Facts\]\n\n\[Fact Match 1\]\nTopicKey: t6/);
});

test('runtime reads cueMaxHits from config: 2 by default, 1 keeps the best hit alone, anything else falls back to 2', async () => {
  const home = path.resolve('.test-temp', 'cue-presentation-runtime');
  fs.rmSync(home, { recursive: true, force: true });
  const events = [1, 2, 3, 4].map(seq => ({ seq, type: 'assistant/message', data: {} }));
  const chunks = [
    { chunkId: 'a'.repeat(64), chunkIndex: 0, turnId: 'turn-000001', seqStart: 1, seqEnd: 2 },
    { chunkId: 'b'.repeat(64), chunkIndex: 0, turnId: 'turn-000002', seqStart: 3, seqEnd: 4 },
  ];
  const projection = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '- 香蕉结论。 [seq 1-2｜turn-000001]\n- 苹果结论。 [seq 3-4｜turn-000002]',
  });
  assert.equal(projection.units.length, 2);
  const embedding = { model: 'cue-presentation-test', dimensions: 2, revision: '1' };
  for (const unit of projection.units) unit.vector = [0.6, 0.8];
  // The two Facts must not tie exactly, so the runner-up is unambiguous.
  projection.units[1].vector = [0.6, 0.6];
  writeFoldProjection(citationRootFor(home, 's1'), { sessionId: 's1', foldId: 'f1', from: 1, to: 4, checkpoint: 5, embedding, projection });
  const embedder = async () => [0.6, 0.8];
  // Both Facts clear Cue τ, so the default two hits carry both of them whatever δ says.
  const base = { enabled: true, rankBy: 'hybrid', cueRankBy: 'hybrid', calibration: { status: 'ready', tau: 0.5, delta: 0 } };
  const record = citationShadow => createCitationShadowRuntime({ home, embedder, config: { citationShadow } })
    .recordCue({ sessionId: 's1', query: '香蕉苹果', cutoff: 5 });
  const two = await record(base);
  assert.equal(two.cueMaxHits, 2);
  assert.equal(two.presentationHits, 2);
  assert.equal(markers(two.candidate.text, '[Fact Match'), 2);
  const wide = await record({ ...base, calibration: { status: 'ready', tau: 0.5, delta: 0.5 } });
  assert.equal(wide.presentationHits, 2);
  const one = await record({ ...base, cueMaxHits: 1 });
  assert.equal(one.cueMaxHits, 1);
  assert.equal(one.presentationHits, 1);
  assert.equal(markers(one.candidate.text, '[Fact Match'), 1);
  const bogus = await record({ ...base, cueMaxHits: 4 });
  assert.equal(bogus.cueMaxHits, 2);
  assert.equal(bogus.presentationHits, 2);
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});
