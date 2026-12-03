import { BM25Index } from '../memory/bm25.mjs';
import { readCitationShadow } from './store.mjs';
import { buildCitationPresentation, CITATION_TOOLS_GUIDANCE, formatCitationRecallHeader } from './presentation.mjs';

const cosine = (left, right) => {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length || left.length === 0) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] ** 2;
    rightNorm += right[index] ** 2;
  }
  return leftNorm === 0 || rightNorm === 0 ? 0 : dot / Math.sqrt(leftNorm * rightNorm);
};

const unitRange = unit => ({
  seqStart: Math.min(...unit.references.map(reference => Number(reference.seqStart))),
  seqEnd: Math.max(...unit.references.map(reference => Number(reference.seqEnd))),
});

/** Full-library citation retrieval. Only selected evidence units contain full text. */
export async function recallCitationShadow({
  root,
  query,
  embedder,
  cutoff = Infinity,
  beforeSeq = null,
  rankBy = 'hybrid',
  hybridWeight = 0.65,
  topicWeight = 0.35,
  minScore = null,
  expand = 1,
  sessionId = null,
}) {
  const text = String(query ?? '').trim();
  if (!text) throw new Error('citation recall: query required');
  if (typeof embedder !== 'function') throw new Error('citation recall: embedder required');
  if (!['cosine', 'bm25', 'hybrid'].includes(rankBy)) throw new Error('citation recall: invalid ranking');
  if (![1, 3].includes(expand)) throw new Error('citation recall: expand must be 1 or 3');
  const state = readCitationShadow(root, { expectedSessionId: sessionId });
  const rows = state.folds.filter(fold => Number(fold.availableCutoff ?? fold.checkpoint) <= cutoff)
    .flatMap(fold => {
      const forgottenTopics = new Set((fold.topics ?? []).filter(topic => topic.forgotten === true).map(topic => topic.topicKey));
      return fold.units.filter(unit => !forgottenTopics.has(unit.topicKey))
        .map(unit => ({ ...unit, foldCheckpoint: fold.checkpoint, availableCutoff: fold.availableCutoff ?? fold.checkpoint }));
    })
    .filter(unit => unit.forgotten !== true && Array.isArray(unit.vector))
    .map(unit => ({ ...unit, ...unitRange(unit) }))
    .filter(unit => beforeSeq === null || unit.seqEnd < beforeSeq);
  if (rows.length === 0) return { status: 'no-selection', rankBy, candidates: [], selected: [], checkpoint: state.checkpoint };

  const queryVector = await embedder(text, 'query');
  const topicByKey = new Map(state.folds.flatMap(fold => (fold.topics ?? [])
    .filter(background => background.forgotten !== true)
    .map(background => [background.topicKey, { ...background, foldId: fold.foldId, foldFrom: fold.from, foldTo: fold.to }])));
  const bodyIndex = new BM25Index().build(rows.map(unit => ({
    turn: unit.unitId,
    seqStart: unit.seqStart,
    seqEnd: unit.seqEnd,
    text: unit.text,
  })));
  const topicTextFor = unit => topicByKey.get(unit.topicKey)?.text ?? unit.topicText ?? '';
  const topicIndex = new BM25Index().build(rows.map(unit => ({
    turn: unit.unitId,
    seqStart: unit.seqStart,
    seqEnd: unit.seqEnd,
    text: topicTextFor(unit),
  })));
  const bodyHits = new Map(bodyIndex.search(text, { topK: rows.length }).map(hit => [hit.turn, hit]));
  const topicHits = new Map(topicIndex.search(text, { topK: rows.length }).map(hit => [hit.turn, hit]));
  const maxBody = Math.max(0, ...[...bodyHits.values()].map(hit => Number(hit.score) || 0));
  const maxTopic = Math.max(0, ...[...topicHits.values()].map(hit => Number(hit.score) || 0));
  const weight = Math.min(1, Math.max(0, Number(hybridWeight)));
  const resolvedTopicWeight = Math.min(1, Math.max(0, Number(topicWeight)));
  const candidates = rows.map(unit => {
    const cosineScore = cosine(queryVector, unit.vector);
    const bodyBm25 = Number(bodyHits.get(unit.unitId)?.score ?? 0);
    const topicBm25 = Number(topicHits.get(unit.unitId)?.score ?? 0);
    const bodyNormalized = maxBody > 0 ? bodyBm25 / maxBody : 0;
    const topicNormalized = maxTopic > 0 ? topicBm25 / maxTopic : 0;
    const resolvedTopicText = topicTextFor(unit);
    const hasTopic = typeof resolvedTopicText === 'string' && resolvedTopicText.trim().length > 0;
    const bm25Score = hasTopic
      ? (1 - resolvedTopicWeight) * bodyNormalized + resolvedTopicWeight * topicNormalized
      : bodyNormalized;
    const score = rankBy === 'cosine' ? cosineScore : rankBy === 'bm25' ? bm25Score : weight * cosineScore + (1 - weight) * bm25Score;
    return {
      unitId: unit.unitId,
      foldId: unit.foldId,
      seqStart: unit.seqStart,
      seqEnd: unit.seqEnd,
      references: unit.references,
      topicKey: unit.topicKey ?? null,
      topic: topicByKey.get(unit.topicKey) ?? null,
      topicText: resolvedTopicText || null,
      topicHeader: unit.topicHeader ?? null,
      scopeKind: unit.scopeKind ?? null,
      scopeReferences: unit.scopeReferences ?? null,
      cosine: cosineScore,
      bm25: bm25Score,
      bodyBm25,
      topicBm25,
      bm25Normalized: bodyNormalized,
      lexicalCoverage: bodyHits.get(unit.unitId)?.coverage ?? 0,
      score,
      text: unit.text,
      displayText: unit.displayText,
    };
  }).sort((left, right) => right.score - left.score || right.cosine - left.cosine || left.unitId.localeCompare(right.unitId));

  const top = candidates.slice(0, 5).map(candidate => ({
    unitId: candidate.unitId,
    foldId: candidate.foldId,
    seqStart: candidate.seqStart,
    seqEnd: candidate.seqEnd,
    references: candidate.references,
    topicText: candidate.topicText,
    cosine: candidate.cosine,
    bm25: candidate.bm25,
    bm25Normalized: candidate.bm25Normalized,
    lexicalCoverage: candidate.lexicalCoverage,
    score: candidate.score,
  }));
  const backgroundRows = state.folds.filter(fold => Number(fold.availableCutoff ?? fold.checkpoint) <= cutoff)
    .flatMap(fold => (fold.topics ?? []).map(background => ({
      ...background,
      foldId: fold.foldId,
      foldFrom: fold.from,
      foldTo: fold.to,
      availableCutoff: fold.availableCutoff ?? fold.checkpoint,
      members: rows.filter(unit => unit.foldId === fold.foldId && unit.topicKey === background.topicKey),
    })))
    .filter(background => background.forgotten !== true && Array.isArray(background.vector) && background.members.length > 0);
  // The Topic family: one candidate per Topic background, scored like a Fact.
  const topicCandidates = [];
  if (backgroundRows.length > 0) {
    const backgroundIndex = new BM25Index().build(backgroundRows.map(background => ({
      turn: background.topicKey, seqStart: 0, seqEnd: 0, text: background.text,
    })));
    const backgroundHits = new Map(backgroundIndex.search(text, { topK: backgroundRows.length }).map(hit => [hit.turn, hit]));
    const maxBackground = Math.max(0, ...[...backgroundHits.values()].map(hit => Number(hit.score) || 0));
    topicCandidates.push(...backgroundRows.map(background => {
      const backgroundCosine = cosine(queryVector, background.vector);
      const rawBm25 = Number(backgroundHits.get(background.topicKey)?.score ?? 0);
      const backgroundBm25 = maxBackground > 0 ? rawBm25 / maxBackground : 0;
      const score = rankBy === 'cosine' ? backgroundCosine : rankBy === 'bm25'
        ? backgroundBm25 : weight * backgroundCosine + (1 - weight) * backgroundBm25;
      return {
        foldId: background.foldId,
        foldFrom: background.foldFrom,
        foldTo: background.foldTo,
        topicKey: background.topicKey,
        slot: background.slot,
        text: background.text,
        cosine: backgroundCosine,
        bm25: backgroundBm25,
        lexicalCoverage: backgroundHits.get(background.topicKey)?.coverage ?? 0,
        score,
        members: background.members,
      };
    }));
    topicCandidates.sort((left, right) => right.score - left.score || right.cosine - left.cosine
      || left.topicKey.localeCompare(right.topicKey));
  }
  // One ranking since 5.1.20: Facts and Topics compete in the same score order and every row keeps
  // its kind (`kind`). Until 5.1.19 the two families were ranked apart and the family with the higher
  // best score was shown alone.
  const ranked = [
    ...candidates.map(candidate => ({ ...candidate, kind: 'fact' })),
    ...topicCandidates.map(topic => ({ ...topic, kind: 'topic' })),
  ].sort((left, right) => right.score - left.score || right.cosine - left.cosine
    || String(left.kind === 'topic' ? left.topicKey : left.unitId).localeCompare(String(right.kind === 'topic' ? right.topicKey : right.unitId)));
  const reliable = ranked.length > 0 && (minScore === null || ranked[0].score >= Number(minScore));
  const best = ranked[0] ?? null;
  const bestTopic = topicCandidates[0] ?? null;
  return {
    status: reliable ? 'ok' : 'no-selection',
    // The kind of the best row. A presentation may mix kinds since 5.1.20; `ranked` says which.
    matchKind: best?.kind ?? 'fact',
    rankBy,
    hybridWeight: rankBy === 'hybrid' ? weight : null,
    topicWeight: resolvedTopicWeight,
    minScore,
    checkpoint: state.checkpoint,
    shadowRoot: root,
    candidateCount: ranked.length,
    unitCandidateCount: candidates.length,
    topicCandidateCount: topicCandidates.length,
    ranked,
    // The two families on their own, for callers that need one of them.
    rankedCandidates: candidates,
    candidates: top,
    rankedTopicCandidates: topicCandidates,
    topicCandidates: topicCandidates.slice(0, 5).map(({ members, ...candidate }) => candidate),
    topic: bestTopic ? { foldId: bestTopic.foldId, topicKey: bestTopic.topicKey, slot: bestTopic.slot, text: bestTopic.text } : null,
    // `selected` keeps the shape it had before 5.1.20: the member Facts of the best row when that is a
    // Topic, otherwise the best Facts expanded.
    selected: !reliable ? [] : (best.kind === 'topic' ? best.members.map(unit => ({
      unitId: unit.unitId,
      foldId: unit.foldId,
      topicKey: unit.topicKey,
      text: unit.text,
      displayText: unit.displayText,
      references: unit.references,
      alignmentKind: unit.alignmentKind ?? null,
      reviewFlag: Boolean(unit.reviewFlag),
      candidateReferences: unit.candidateReferences ?? null,
      score: unit.score,
    })) : candidates.slice(0, expand).map(candidate => ({
      unitId: candidate.unitId,
      text: candidate.text,
      topicText: candidate.topicText,
      topicHeader: candidate.topicHeader,
      scopeKind: candidate.scopeKind,
      scopeReferences: candidate.scopeReferences,
      displayText: candidate.displayText,
      references: candidate.references,
      score: candidate.score,
    }))),
  };
}

export function formatCitationRecall(result, { tau, elapsedMs, showMatches = false } = {}) {
  const presentation = buildCitationPresentation(result, { tau, showMatches });
  return [
    formatCitationRecallHeader(elapsedMs),
    presentation.text,
    CITATION_TOOLS_GUIDANCE,
  ].join('\n\n');
}
