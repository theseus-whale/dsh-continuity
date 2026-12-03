import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { CITATION_MAX_HITS, selectTemporalHits, buildCitationPresentation } from '../src/citation/presentation.mjs';
import { decideCitationCue } from '../src/citation/cue.mjs';

const ref = (seq, turnId = `turn-${String(seq).padStart(6, '0')}`) => ({ seqStart: seq, seqEnd: seq, turnId });
const fact = (id, score, seq, overrides = {}) => ({
  unitId: id, score, references: [ref(seq)], text: id, displayText: id, topicKey: 'b1', ...overrides,
});
const topic = (key, score, from, to, overrides = {}) => ({
  topicKey: key, score, foldFrom: from, foldTo: to, text: key, members: [fact(`${key}-fact`, score, from, { topicKey: key })], ...overrides,
});

test('four slots keep the two highest scores before band-earliest and band-latest', () => {
  assert.equal(CITATION_MAX_HITS, 4);
  const rows = [fact('best', 0.95, 100), fact('second', 0.94, 50), fact('early', 0.93, 1), fact('late', 0.92, 200), fact('weak', 0.60, 300)];
  assert.deepEqual(selectTemporalHits(rows).map(row => row.unitId), ['best', 'second', 'early', 'late']);
  assert.deepEqual(selectTemporalHits(rows.slice(0, 2)).map(row => row.unitId), ['best', 'second']);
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
