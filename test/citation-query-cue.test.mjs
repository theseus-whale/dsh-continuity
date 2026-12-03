import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseCitationSummary } from '../src/citation/parse.mjs';
import { writeFoldProjection } from '../src/citation/store.mjs';
import { recallCitationShadow, formatCitationRecall } from '../src/citation/query.mjs';
import { decideCitationCue, appendCitationCueDecision } from '../src/citation/cue.mjs';

const embedding = { model: 'test-bge', dimensions: 2, revision: '1' };
const events = Array.from({ length: 8 }, (_, index) => ({ seq: index + 1, type: 'assistant/message', data: {} }));
const chunks = [{ chunkId: 'a'.repeat(64), chunkIndex: 0, turnId: 'turn-000001', seqStart: 1, seqEnd: 8 }];
const root = path.resolve('.test-temp', 'citation-query');
const embedder = async text => text.includes('苹果') ? [1, 0] : [0, 1];

function fixture() {
  fs.rmSync(root, { recursive: true, force: true });
  const parsed = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events, chunks,
    summary: '- 苹果决定已经通过。 [seq 1-2｜turn-000001]\n- 香蕉状态仍待验收。 [seq 3-4｜turn-000001]\n- 无关的一条。 [seq 5-6｜turn-000001]',
  });
  parsed.units[0].vector = [1, 0];
  parsed.units[1].vector = [0, 1];
  parsed.units[2].vector = [-1, 0];
  writeFoldProjection(root, { sessionId: 's1', foldId: 'f1', from: 1, to: 6, checkpoint: 7, embedding, projection: parsed });
}

test('recall output shows the top hit with its reference and prints the ranked list only on request', async () => {
  fixture();
  const result = await recallCitationShadow({ root, sessionId: 's1', query: '苹果', embedder });
  assert.equal(result.status, 'ok');
  assert.equal(result.selected.length, 1);
  assert.equal(result.selected[0].text, '苹果决定已经通过。');
  assert.equal(result.candidates.length, 3);
  assert.equal(result.candidates[0].cosine, 1);
  assert.equal(result.candidates[0].references[0].seqStart, 1);
  const output = formatCitationRecall(result, { elapsedMs: 420 });
  assert.match(output, /^以下是自动回忆，可能和当前问题有关；核对后再用（回忆了 0\.42 秒）：/);
  assert.match(output, /苹果决定已经通过。 \[seq 1-2｜turn-000001\]/);
  assert.doesNotMatch(output, /香蕉状态仍待验收。 \[/);
  // Since 5.1.15 the ranked list is opt-in; the hit carries its own reference instead.
  assert.doesNotMatch(output, /TOP 5|候选排名/);
  const withList = formatCitationRecall(result, { elapsedMs: 420, showMatches: true });
  assert.match(withList, /候选排名（最多 10 条/);
  assert.match(withList, /^2\.  F score=[\d.]+｜cosine=[\d.]+｜bm25=[\d.]+｜3-4\/turn-000001｜香蕉状态仍待验收。$/m);
  assert.match(output, /Tools: memory_rebuild, memory_recall, memory_related, read_seq_range, session_log, memory_correction, memory_forget, memory_restore/);
  assert.match(output, /action="help"/);
  assert.doesNotMatch(output, /wrong-hit repair|triggering user\/recall query|memory_recall=semantic/);
});

test('production Topic recall preserves fold chronology for best, band-earliest and band-latest', async () => {
  const topicRoot = path.resolve('.test-temp', 'citation-query-topic-temporal');
  fs.rmSync(topicRoot, { recursive: true, force: true });
  const rows = [
    { foldId: 'fold-early', from: 1, to: 6, checkpoint: 7, score: 0.68, key: '1'.repeat(64) },
    { foldId: 'fold-best', from: 11, to: 16, checkpoint: 17, score: 0.70, key: '2'.repeat(64) },
    { foldId: 'fold-latest', from: 21, to: 26, checkpoint: 27, score: 0.66, key: '3'.repeat(64) },
  ];
  for (const row of rows) {
    const parsed = parseCitationSummary({
      sessionId: 's1', foldId: row.foldId, events, chunks,
      summary: '- 苹果决定已经通过。 [seq 1-2｜turn-000001]',
    });
    parsed.units[0].vector = [-1, 0];
    parsed.units[0].topicKey = row.key;
    parsed.units[0].topicSlot = 1;
    parsed.contextHash = 'c'.repeat(64);
    parsed.backgrounds = [{
      slot: 1, topicKey: row.key, text: `Activity: 苹果 ${row.foldId}。`, memberCount: 1,
      vector: [row.score, Math.sqrt(1 - row.score ** 2)],
    }];
    writeFoldProjection(topicRoot, {
      sessionId: 's1', foldId: row.foldId, from: row.from, to: row.to,
      checkpoint: row.checkpoint, embedding, projection: parsed,
    });
  }
  const result = await recallCitationShadow({ root: topicRoot, sessionId: 's1', query: '苹果', embedder });
  assert.equal(result.matchKind, 'topic');
  assert.deepEqual(result.rankedTopicCandidates.map(topic => [topic.foldFrom, topic.foldTo]), [[11, 16], [1, 6], [21, 26]]);
  const output = formatCitationRecall(result);
  const bestAt = output.indexOf(rows[1].key);
  const earlyAt = output.indexOf(rows[0].key);
  const latestAt = output.indexOf(rows[2].key);
  assert.ok(bestAt >= 0 && bestAt < earlyAt && earlyAt < latestAt);
  fs.rmSync(topicRoot, { recursive: true, force: true });
});

test('recall can expand top3 and supports bm25 and hybrid ranking', async () => {
  fixture();
  const cosine = await recallCitationShadow({ root, query: '苹果', embedder, expand: 3 });
  assert.equal(cosine.selected.length, 3);
  const lexical = await recallCitationShadow({ root, query: '香蕉', embedder, rankBy: 'bm25' });
  assert.equal(lexical.selected[0].text, '香蕉状态仍待验收。');
  const hybrid = await recallCitationShadow({ root, query: '香蕉', embedder, rankBy: 'hybrid', hybridWeight: 0.75 });
  assert.equal(hybrid.selected[0].text, '香蕉状态仍待验收。');
});

test('cutoff, beforeSeq and threshold produce no-selection without expanding text', async () => {
  fixture();
  assert.equal((await recallCitationShadow({ root, query: '苹果', embedder, cutoff: 6 })).status, 'no-selection');
  assert.equal((await recallCitationShadow({ root, query: '苹果', embedder, beforeSeq: 2 })).status, 'no-selection');
  const gated = await recallCitationShadow({ root, query: '苹果', embedder, minScore: 1.1 });
  assert.equal(gated.status, 'no-selection');
  assert.equal(gated.selected.length, 0);
});

test('cue is record-only and remains off while calibration is absent or invalid', async () => {
  fixture();
  const recall = await recallCitationShadow({ root, query: '苹果', embedder });
  const uncalibrated = decideCitationCue({ recall, query: '苹果' });
  assert.equal(uncalibrated.wouldInject, false);
  assert.equal(uncalibrated.injected, false);
  assert.ok(uncalibrated.reasons.includes('un-calibrated'));
  const invalid = decideCitationCue({ recall, query: '苹果', calibration: { status: 'ready', tau: 'wide', delta: 0.03 } });
  assert.equal(invalid.wouldInject, false);
  assert.ok(invalid.reasons.includes('invalid-calibration'));
  // Cue δ is not read any more: a wide, missing or non-numeric δ neither silences the best hit nor
  // invalidates the calibration (since 5.1.20 only τ is read).
  for (const calibration of [{ status: 'ready', tau: 0.2, delta: 2 }, { status: 'ready', tau: 0.2 }, { status: 'ready', tau: 0.2, delta: 'wide' }]) {
    const anyDelta = decideCitationCue({ recall, query: '苹果', calibration });
    assert.equal(anyDelta.wouldInject, true);
    assert.ok(!anyDelta.reasons.includes('ambiguous-margin'));
    assert.ok(!anyDelta.reasons.includes('invalid-calibration'));
  }
  const accepted = decideCitationCue({ recall, query: '苹果', calibration: { status: 'ready', tau: 0.2, delta: 0.1 } });
  assert.equal(accepted.wouldInject, true);
  assert.equal(accepted.injected, false);
  const file = appendCitationCueDecision(root, accepted);
  const logged = JSON.parse(fs.readFileSync(file, 'utf8').trim());
  assert.equal(logged.injected, false);
  assert.equal(logged.queryText, undefined);
  assert.throws(() => appendCitationCueDecision(root, { ...accepted, injected: true }), /record-only/);
  fs.rmSync(root, { recursive: true, force: true });
});
