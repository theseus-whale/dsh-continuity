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

test('cue injects the best hit alone while manual recall keeps all four slots', () => {
  const facts = [fact('best', 0.95, 100, 't1'), fact('second', 0.94, 50, 't2'), fact('early', 0.93, 1, 't3'), fact('late', 0.92, 200, 't4')];
  const recall = recallOf(facts);
  assert.equal(buildCitationPresentation(recall).hits.length, 4);
  const cue = decideCitationCue({ recall, calibration });
  assert.equal(cue.cueMaxHits, 1);
  assert.equal(cue.presentationHits, 1);
  assert.match(cue.candidate.text, /\[Fact Match 1\]/);
  assert.doesNotMatch(cue.candidate.text, /\[Fact Match 2\]/);
  assert.deepEqual(cue.candidate.references, [facts[0].references[0]]);
  assert.equal(cue.wouldInject, true);
});

test('a second cue hit must clear Cue τ on its own and bring a new Topic identity', () => {
  const strong = [fact('best', 0.95, 100, 't1'), fact('second', 0.94, 50, 't2'), fact('third', 0.93, 20, 't3')];
  assert.equal(decideCitationCue({ recall: recallOf(strong), calibration, cueMaxHits: 2 }).presentationHits, 2);
  // The second-ranked Fact is below Cue τ (0.9): the cue stays alone even with cueMaxHits 2.
  const weak = [fact('best', 0.95, 100, 't1'), fact('weak', 0.8, 50, 't2'), fact('third', 0.85, 20, 't3')];
  assert.equal(decideCitationCue({ recall: recallOf(weak), calibration, cueMaxHits: 2 }).presentationHits, 1);
  // A Fact sharing the best hit's Topic is skipped in favour of the next qualifying Fact.
  const sameTopic = [fact('best', 0.95, 100, 't1'), fact('sibling', 0.94, 50, 't1'), fact('other', 0.93, 20, 't2')];
  const skipped = decideCitationCue({ recall: recallOf(sameTopic), calibration, cueMaxHits: 2 });
  assert.equal(skipped.presentationHits, 2);
  assert.doesNotMatch(skipped.candidate.text, /sibling结论/);
  assert.match(skipped.candidate.text, /other结论/);
  assert.equal(decideCitationCue({ recall: recallOf(sameTopic), calibration }).presentationHits, 1);
  // Un-calibrated: no floor for a second slot, and still a single hit by default.
  assert.equal(decideCitationCue({ recall: recallOf(strong) }).presentationHits, 1);
  // A cueMaxHits other than 2 falls back to one hit.
  assert.equal(decideCitationCue({ recall: recallOf(strong), calibration, cueMaxHits: 4 }).cueMaxHits, 1);
});

test('cue never carries the earliest/latest slots', () => {
  const facts = [fact('best', 0.95, 100, 't1'), fact('second', 0.94, 50, 't2'), fact('early', 0.93, 1, 't3'), fact('late', 0.92, 200, 't4')];
  const text = decideCitationCue({ recall: recallOf(facts), calibration, cueMaxHits: 2 }).candidate.text;
  assert.doesNotMatch(text, /early结论|late结论/);
  assert.deepEqual(selectTemporalHits(facts, { limit: 2, temporal: false, slotFloor: 0.9, dedupeByTopic: true }).map(row => row.unitId), ['best', 'second']);
  assert.deepEqual(selectTemporalHits(facts, { limit: 4 }).map(row => row.unitId), ['best', 'second', 'early', 'late']);
});

test('a Topic cue injects one Topic with its member Facts, not the runner-up Topic', () => {
  const topic = (topicKey, score) => ({
    topicKey, foldId: 'f1', foldFrom: 10, foldTo: 20, score, text: `Activity: ${topicKey}。`,
    members: [{ unitId: `u-${topicKey}`, text: `${topicKey}成员。`, references: [{ seqStart: 11, seqEnd: 12, turnId: 'turn-000011' }] }],
  });
  const recall = { status: 'ok', matchKind: 'topic', shadowRoot: root, topicCandidates: [topic('b1', 0.95), topic('b2', 0.94)] };
  const cue = decideCitationCue({ recall, calibration });
  assert.equal(cue.presentationHits, 1);
  assert.equal(markers(cue.candidate.text, '[Topic Match]'), 1);
  assert.match(cue.candidate.text, /b1成员/);
  assert.doesNotMatch(cue.candidate.text, /b2成员/);
  assert.equal(markers(decideCitationCue({ recall, calibration, cueMaxHits: 2 }).candidate.text, '[Topic Match]'), 2);
});

test('runtime reads cueMaxHits from config: 1 by default, 2 allowed, anything else falls back to 1', async () => {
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
  writeFoldProjection(citationRootFor(home, 's1'), { sessionId: 's1', foldId: 'f1', from: 1, to: 4, checkpoint: 5, embedding, projection });
  const embedder = async () => [0.6, 0.8];
  const base = { enabled: true, rankBy: 'hybrid', cueRankBy: 'hybrid', calibration: { status: 'ready', tau: 0.5, delta: 0 } };
  const record = citationShadow => createCitationShadowRuntime({ home, embedder, config: { citationShadow } })
    .recordCue({ sessionId: 's1', query: '香蕉苹果', cutoff: 5 });
  const one = await record(base);
  assert.equal(one.cueMaxHits, 1);
  assert.equal(one.presentationHits, 1);
  assert.equal(markers(one.candidate.text, '[Fact Match'), 1);
  const two = await record({ ...base, cueMaxHits: 2 });
  assert.equal(two.cueMaxHits, 2);
  assert.equal(two.presentationHits, 2);
  assert.equal(markers(two.candidate.text, '[Fact Match'), 2);
  const bogus = await record({ ...base, cueMaxHits: 4 });
  assert.equal(bogus.cueMaxHits, 1);
  assert.equal(bogus.presentationHits, 1);
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});
