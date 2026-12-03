import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { CITATION_MAX_HITS, selectTemporalHits, buildCitationPresentation } from '../src/citation/presentation.mjs';
import { decideCitationCue } from '../src/citation/cue.mjs';

const ref = (seq, turnId = `turn-${String(seq).padStart(6, '0')}`) => ({ seqStart: seq, seqEnd: seq, turnId });
// Since 5.1.20 the second slot leaves the best hit's Topic, so a row carries its own Topic unless told otherwise.
const fact = (id, score, seq, overrides = {}) => ({
  unitId: id, score, references: [ref(seq)], text: id, displayText: id, topicKey: `t-${id}`, ...overrides,
});
const topic = (key, score, from, to, overrides = {}) => ({
  topicKey: key, score, foldFrom: from, foldTo: to, text: key, members: [fact(`${key}-fact`, score, from, { topicKey: key })], ...overrides,
});

test('four slots keep the two highest scores in different Topics before band-earliest and band-latest', () => {
  assert.equal(CITATION_MAX_HITS, 4);
  const rows = [fact('best', 0.95, 100), fact('second', 0.94, 50), fact('early', 0.93, 1), fact('late', 0.92, 200), fact('weak', 0.60, 300)];
  assert.deepEqual(selectTemporalHits(rows).map(row => row.unitId), ['best', 'second', 'early', 'late']);
  assert.deepEqual(selectTemporalHits(rows.slice(0, 2)).map(row => row.unitId), ['best', 'second']);
  // The second slot skips a same-Topic sibling and takes the next Fact above τ in another Topic.
  const siblings = [fact('best', 0.95, 100, { topicKey: 'b1' }), fact('sibling', 0.94, 50, { topicKey: 'b1' }), fact('other', 0.93, 1, { topicKey: 'b2' })];
  assert.deepEqual(selectTemporalHits(siblings).map(row => row.unitId), ['best', 'other']);
  // The second slot must clear Recall τ on its own (τ 0.55): a 0.54 runner-up is not backfilled.
  const below = [fact('best', 0.95, 100), fact('runner-up', 0.54, 50), fact('early', 0.94, 1)];
  assert.deepEqual(selectTemporalHits(below).map(row => row.unitId), ['best', 'early']);
});

test('duplicate identities collapse and missing slots never backfill with weaker rows', () => {
  const rows = [fact('a', 0.95, 50), fact('b', 0.94, 10), fact('a', 0.94, 50), fact('c', 0.93, 99), fact('weak', 0.60, 1)];
  assert.deepEqual(selectTemporalHits(rows).map(row => row.unitId), ['a', 'b', 'c']);
  assert.deepEqual(selectTemporalHits([fact('only', 0.95, 10)]).map(row => row.unitId), ['only']);
  assert.deepEqual(selectTemporalHits([fact('best', 0.95, 1), fact('second', 0.94, 2)]).map(row => row.unitId), ['best', 'second']);
  assert.deepEqual(selectTemporalHits([fact('best', 0.95, 1), fact('weak', 0.60, 2)]).map(row => row.unitId), ['best', 'weak']);
  assert.deepEqual(selectTemporalHits([fact('hidden', 0.99, 1, { forgotten: true }), fact('shown', 0.90, 2)]).map(row => row.unitId), ['shown']);
});

test('Fact and Topic presentation expose all four slots while the cue takes only the best hit', () => {
  const root = path.resolve('.test-temp', 'four-slot-presentation');
  const facts = [fact('best', 0.95, 100), fact('second', 0.94, 50), fact('early', 0.93, 1), fact('late', 0.92, 200)];
  const factRecall = { status: 'ok', matchKind: 'fact', shadowRoot: root, candidates: facts, rankedCandidates: facts };
  const factPresentation = buildCitationPresentation(factRecall, { root });
  assert.equal(factPresentation.hits.length, 4);
  assert.match(factPresentation.text, /\[Fact Match 4\]/);
  const factCue = decideCitationCue({ recall: factRecall, enabled: false });
  // Since 5.1.13 the cue injects the best hit alone; only manual recall exposes all four slots.
  assert.match(factCue.candidate.text, /\[Fact Match 1\]/);
  assert.doesNotMatch(factCue.candidate.text, /\[Fact Match 2\]/);

  const topics = [topic('t-best', 0.95, 100, 110), topic('t-second', 0.94, 50, 60), topic('t-early', 0.93, 1, 10), topic('t-late', 0.92, 200, 210)];
  const topicRecall = { status: 'ok', matchKind: 'topic', shadowRoot: root, topicCandidates: topics, rankedTopicCandidates: topics };
  const topicPresentation = buildCitationPresentation(topicRecall, { root });
  assert.equal(topicPresentation.topics.length, 4);
  assert.match(topicPresentation.text, /\[Topic Match\][\s\S]*\[Topic Match\][\s\S]*\[Topic Match\][\s\S]*\[Topic Match\]/);
  const topicCue = decideCitationCue({ recall: topicRecall, enabled: false });
  assert.equal(topicCue.candidate.text.split('[Topic Match]').length - 1, 1);
});

// 5.1.20: one Topic, one hit. A band slot that shows a Topic the result already shows is merged into
// that hit — dropped when it says no more, taking the Fact hit's place when the Topic row has another
// member Fact — so no Topic and no Fact is written twice and there is no pointer line. Until 5.1.19
// the band slot was listed again and the second copy was a pointer line.
test('one Topic, one hit: a band slot that repeats a shown Topic is merged into it and never written again', () => {
  const root = path.resolve('.test-temp', 'one-topic-one-hit');
  fs.rmSync(root, { recursive: true, force: true });
  try {
    const present = ranked => buildCitationPresentation({ status: 'ok', shadowRoot: root, ranked }, { root });
    // Lines of one hit are joined by a newline, hits by a blank line.
    const block = (...hits) => hits.map(lines => lines.join('\n')).join('\n\n');
    const ids = result => result.hits.map(row => row.kind === 'topic' ? row.topicKey : row.unitId);
    // A Fact of a Topic, as the real recall returns it: the parent Topic is named on the row.
    const hit = (id, score, seq, key) => ({ kind: 'fact', ...fact(id, score, seq, { topicKey: key, topic: { topicKey: key } }) });

    // The Owner's case: the best Fact, and the Topic row of that Topic is the band's earliest and its
    // latest. The Topic has that one Fact, so it says no more than the Fact hit: the slot collapses.
    const alone = present([
      hit('f-best', 0.80, 100, 't-one'),
      { kind: 'topic', ...topic('t-one', 0.79, 90, 110, { members: [fact('f-best', 0.79, 100, { topicKey: 't-one' })] }) },
      { kind: 'topic', ...topic('t-far', 0.44, 1, 5) },
    ]);
    assert.deepEqual(ids(alone), ['f-best']);
    assert.equal(alone.text, block(['[Fact Match 1]', 'TopicKey: t-one', 'f-best [seq 100-100｜turn-000100]']));
    assert.deepEqual(alone.references.map(reference => reference.seqStart), [100]);

    // The Topic has another member Fact: its row takes the Fact hit's place and the block lists both.
    const richer = present([
      hit('f-best', 0.80, 100, 't-one'),
      { kind: 'topic', ...topic('t-one', 0.79, 90, 110, { members: [fact('f-sibling', 0.79, 90, { topicKey: 't-one' }), fact('f-best', 0.79, 100, { topicKey: 't-one' })] }) },
      { kind: 'topic', ...topic('t-far', 0.44, 1, 5) },
    ]);
    assert.deepEqual(ids(richer), ['t-one']);
    assert.equal(richer.text, block(['[Topic Match]', 'TopicKey: t-one', 't-one', '', '[Facts]', 'f-sibling [seq 90-90｜turn-000090]', 'f-best [seq 100-100｜turn-000100]']));
    assert.deepEqual(richer.references.map(reference => reference.seqStart), [90, 100]);

    // A sibling Fact in the band takes no slot; a band row of another Topic still does. The merged
    // slot is not backfilled with the next row of the band.
    const mixed = present([
      hit('f-best', 0.95, 100, 't-one'),
      hit('f-second', 0.94, 50, 't-two'),
      hit('f-sibling', 0.93, 1, 't-one'),
      hit('f-late', 0.92, 200, 't-three'),
    ]);
    assert.deepEqual(ids(mixed), ['f-best', 'f-second', 'f-late']);
    assert.equal(mixed.text, block(
      ['[Fact Match 1]', 'TopicKey: t-one', 'f-best [seq 100-100｜turn-000100]'],
      ['[Fact Match 2]', 'TopicKey: t-two', 'f-second [seq 50-50｜turn-000050]'],
      ['[Fact Match 3]', 'TopicKey: t-three', 'f-late [seq 200-200｜turn-000200]'],
    ));
    assert.doesNotMatch(mixed.text, /不重复/);

    // A Topic hit first: a member Fact of it in the band is already inside the block and takes no slot.
    const topicFirst = [
      { kind: 'topic', ...topic('t-best', 0.95, 0, 0, { foldFrom: undefined, foldTo: undefined, members: [fact('f-inner', 0.95, 100, { topicKey: 't-best' }), fact('f-member', 0.95, 150, { topicKey: 't-best' })] }) },
      hit('f-second', 0.94, 50, 't-two'),
      hit('f-member', 0.93, 150, 't-best'),
    ];
    const first = present(topicFirst);
    assert.deepEqual(ids(first), ['t-best', 'f-second']);
    assert.equal(first.text, block(
      ['[Topic Match]', 'TopicKey: t-best', 't-best', '', '[Facts]', 'f-inner [seq 100-100｜turn-000100]', 'f-member [seq 150-150｜turn-000150]'],
      ['[Fact Match 1]', 'TopicKey: t-two', 'f-second [seq 50-50｜turn-000050]'],
    ));
    assert.deepEqual(first.references.map(reference => reference.seqStart), [100, 150, 50]);
    // The same with the Facts of the Topic in a bundle file: the member Fact is still not repeated.
    const bundled = buildCitationPresentation({ status: 'ok', shadowRoot: root, ranked: topicFirst.map(row => (row.kind === 'topic' ? { ...row, foldId: 'fold-1' } : row)) }, { root, inlineLimit: 10 });
    assert.match(bundled.text, /Facts: 2 条。完整 Facts 位于：/);
    assert.doesNotMatch(bundled.text, /f-member \[seq|不重复/);

    // The cue has no band and the same rule for its second hit: a Topic row that lists the best Fact
    // is the best hit's own Topic and not a second hit.
    const calibration = { status: 'ready', tau: 0.66, delta: 0.03 };
    const cue = decideCitationCue({ recall: { status: 'ok', shadowRoot: root, ranked: [
      hit('f-best', 0.95, 100, 't-one'),
      { kind: 'topic', ...topic('t-one', 0.90, 50, 60, { members: [fact('f-two', 0.90, 50, { topicKey: 't-one' }), fact('f-best', 0.90, 100, { topicKey: 't-one' })] }) },
    ] }, calibration });
    assert.equal(cue.presentationHits, 1);
    assert.equal(cue.candidate.text, block(['[Fact Match 1]', 'TopicKey: t-one', 'f-best [seq 100-100｜turn-000100]']));
    const two = decideCitationCue({ recall: { status: 'ok', shadowRoot: root, ranked: [
      hit('f-best', 0.95, 100, 't-one'),
      { kind: 'topic', ...topic('t-two', 0.90, 50, 60, { members: [fact('f-two', 0.90, 50, { topicKey: 't-two' })] }) },
    ] }, calibration });
    assert.equal(two.presentationHits, 2);
    assert.equal(two.candidate.text, block(
      ['[Fact Match 1]', 'TopicKey: t-one', 'f-best [seq 100-100｜turn-000100]'],
      ['[Topic Match]', 'TopicKey: t-two', 't-two', '', '[Facts]', 'f-two [seq 50-50｜turn-000050]'],
    ));
    assert.equal(two.calibration.delta, 0.03, 'Cue δ is logged as stored and read nowhere else');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
