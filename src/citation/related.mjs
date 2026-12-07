import { BM25Index } from '../memory/bm25.mjs';
import { buildCitationRangePlan } from './fold.mjs';
import { readCitationShadow } from './store.mjs';

export const CITATION_RELATED_MAX_WINDOW = 20;

/**
 * Reciprocal rank fusion over ranked lists. Each hit is keyed by `turn`; a hit
 * appearing in several lists collects one weighted term per list.
 */
function reciprocalRankFusion(lists, { k = 60, weights = {} } = {}) {
  const scores = new Map();
  for (const [layer, hits] of Object.entries(lists)) {
    const weight = weights[layer] ?? 1;
    hits.forEach((hit, index) => {
      const key = hit.turn;
      const add = weight / (k + index + 1);
      const current = scores.get(key) ?? { turn: key, sources: {}, score: 0, hit };
      current.score += add;
      current.sources[layer] = (current.sources[layer] ?? 0) + add;
      scores.set(key, current);
    });
  }
  return [...scores.values()].sort((a, b) => b.score - a.score);
}

export const CITATION_RELATED_RRF_WEIGHTS = Object.freeze({
  rawBm25: 1,
  rawCosine: 1,
  conclusionBm25: 0.5,
  conclusionCosine: 0.5,
  topicBm25: 0.35,
  topicCosine: 0.35,
});

const coordinate = turn => turn ? {
  turnId: turn.turnId,
  seqStart: turn.seqStart,
  seqEnd: turn.seqEnd,
} : null;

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

function validateSide(value, name) {
  if (!Number.isInteger(value) || value < 0 || value > CITATION_RELATED_MAX_WINDOW) {
    throw new Error(`memory_related: ${name} must be an integer from 0 to ${CITATION_RELATED_MAX_WINDOW}`);
  }
}

/** Chronology chooses the window; semantic ranking never changes prev/next. */
export function resolveCitationRelatedWindow(turns, {
  turnId,
  seq,
  before = 5,
  after = 5,
} = {}) {
  const supplied = [turnId !== undefined, seq !== undefined].filter(Boolean).length;
  if (supplied !== 1) throw new Error('memory_related: citation mode supplies exactly one of turnId or seq');
  validateSide(before, 'before');
  validateSide(after, 'after');
  if (before === 0 && after === 0) throw new Error('memory_related: before and after cannot both be zero');
  let anchorIndex;
  if (turnId !== undefined) {
    const normalized = String(turnId).trim();
    if (!normalized) throw new Error('memory_related: turnId must not be empty');
    anchorIndex = turns.findIndex(turn => turn.turnId === normalized);
  } else {
    if (!Number.isInteger(seq) || seq < 1) throw new Error('memory_related: seq must be a positive integer');
    anchorIndex = turns.findIndex(turn => turn.seqStart <= seq && turn.seqEnd >= seq);
  }
  if (anchorIndex < 0) throw new Error('memory_related: raw-turn anchor not found at the visible cutoff');
  const anchor = turns[anchorIndex];
  const candidates = turns.slice(
    Math.max(0, anchorIndex - before),
    Math.min(turns.length, anchorIndex + after + 1),
  ).filter(turn => turn.turnId !== anchor.turnId).map(turn => ({
    ...turn,
    ordinalGap: Math.abs(turns.indexOf(turn) - anchorIndex),
    direction: turns.indexOf(turn) < anchorIndex ? 'prev' : 'next',
  }));
  return {
    anchor,
    candidates,
    before,
    after,
    nav: {
      prev: coordinate(anchorIndex > 0 ? turns[anchorIndex - 1] : null),
      next: coordinate(anchorIndex + 1 < turns.length ? turns[anchorIndex + 1] : null),
    },
  };
}

function anchorConclusions(state, anchorTurnId, cutoff) {
  const seen = new Set();
  const rows = [];
  const visibleFolds = state.folds.filter(fold => Number(fold.availableCutoff ?? fold.checkpoint) <= cutoff);
  for (const fold of visibleFolds) {
    const forgottenTopics = new Set((fold.topics ?? []).filter(topic => topic.forgotten === true).map(topic => topic.topicKey));
    for (const unit of fold.units) {
      if (unit.forgotten === true || forgottenTopics.has(unit.topicKey) || seen.has(unit.unitId) || !unit.references.some(reference => reference.turnId === anchorTurnId)) continue;
      const text = String(unit.text ?? '').trim();
      if (!text) continue;
      seen.add(unit.unitId);
      rows.push({
        unitId: unit.unitId,
        foldId: fold.foldId,
        topicKey: unit.topicKey ?? null,
        topic: (fold.topics ?? []).find(background => background.topicKey === unit.topicKey && background.forgotten !== true) ?? null,
        text,
      });
    }
  }
  return rows;
}

function diagnostics(lists) {
  const result = {};
  for (const [channel, hits] of Object.entries(lists)) {
    result[channel] = new Map(hits.map((hit, index) => [hit.turn, {
      rank: index + 1,
      score: hit.score,
    }]));
  }
  return result;
}

/** Raw turns, anchor Facts and their Topics rank the same raw-turn candidates. */
export async function rankCitationRelatedCandidates({
  anchor,
  candidates,
  conclusions = [],
  embedder,
  rrfK = 60,
  weights = CITATION_RELATED_RRF_WEIGHTS,
  relationFor = null,
}) {
  if (typeof embedder !== 'function') throw new TypeError('memory_related: citation embedder required');
  if (candidates.length === 0) return { ranked: [], channels: ['raw'] };
  const bm25 = new BM25Index().build(candidates.map(turn => ({
    turn: turn.turnId, seqStart: turn.seqStart, seqEnd: turn.seqEnd, text: turn.text,
  })));
  const documentVectors = [];
  for (const candidate of candidates) documentVectors.push(await embedder(candidate.text, 'document'));
  const anchorTopics = [...new Map(conclusions.filter(unit => unit.topic?.text).map(unit => [unit.topicKey, unit.topic])).values()];
  const channels = ['raw'];
  if (conclusions.length) channels.push('conclusion');
  if (anchorTopics.length) channels.push('topic');
  const lists = {};

  async function addFamily(prefix, queryTexts) {
    const bmRows = candidates.map(candidate => {
      let score = 0;
      for (const text of queryTexts) score = Math.max(score, Number(bm25.search(text, { topK: candidates.length }).find(hit => hit.turn === candidate.turnId)?.score ?? 0));
      return { turn: candidate.turnId, seqStart: candidate.seqStart, seqEnd: candidate.seqEnd, score };
    });
    lists[`${prefix}Bm25`] = bmRows.sort((left, right) => right.score - left.score || left.seqStart - right.seqStart);
    const cosineRows = [];
    for (const [index, candidate] of candidates.entries()) {
      let score = 0;
      for (const text of queryTexts) {
        const queryVector = await embedder(text, 'query');
        score = Math.max(score, cosine(queryVector, documentVectors[index]));
      }
      cosineRows.push({ turn: candidate.turnId, seqStart: candidate.seqStart, seqEnd: candidate.seqEnd, score });
    }
    lists[`${prefix}Cosine`] = cosineRows.sort((left, right) => right.score - left.score || left.seqStart - right.seqStart);
  }

  await addFamily('raw', [anchor.text]);
  if (conclusions.length) await addFamily('conclusion', conclusions.map(unit => unit.text));
  if (anchorTopics.length) await addFamily('topic', anchorTopics.map(topic => topic.text));

  const byChannel = diagnostics(lists);
  const candidateById = new Map(candidates.map(candidate => [candidate.turnId, candidate]));
  const fused = reciprocalRankFusion(lists, { k: rrfK, weights });
  const ranked = fused.map(row => {
    const candidate = candidateById.get(row.turn);
    const channelRows = {};
    for (const channel of Object.keys(lists)) channelRows[channel] = byChannel[channel].get(row.turn) ?? null;
    const relation = typeof relationFor === 'function' ? relationFor(candidate) : { sharedFact: false, sharedTopic: false };
    const relationMultiplier = 1 + (relation.sharedFact ? 0.30 : 0) + (relation.sharedTopic ? 0.15 : 0);
    return {
      ...coordinate(candidate),
      kind: 'raw-turn',
      direction: candidate.direction,
      ordinalGap: candidate.ordinalGap,
      rrf: row.score * relationMultiplier,
      baseRrf: row.score,
      relationMultiplier,
      sharedFact: relation.sharedFact,
      sharedTopic: relation.sharedTopic,
      rrfSources: row.sources,
      cosine: channelRows.rawCosine?.score ?? 0,
      conclusionCosine: channelRows.conclusionCosine?.score ?? null,
      topicCosine: channelRows.topicCosine?.score ?? null,
      channels: channelRows,
      text: candidate.text,
    };
  }).sort((left, right) => right.rrf - left.rrf
    || right.cosine - left.cosine
    || left.ordinalGap - right.ordinalGap
    || left.seqStart - right.seqStart);
  return { ranked, channels };
}

function publicCandidate(candidate) {
  const { text, ...publicRow } = candidate;
  return publicRow;
}

/** Read-only related retrieval over canonical raw natural turns. */
export async function relatedCitationState({
  state,
  sessionId,
  events,
  embedder,
  cutoff,
  turnId,
  seq,
  before = 5,
  after = 5,
  limit = 3,
}) {
  if (!Number.isInteger(cutoff) || cutoff < 1) throw new Error('memory_related: no visible session cutoff');
  const visibleEvents = events.filter(event => Number(event.seq) <= cutoff);
  const plan = buildCitationRangePlan({
    sessionId,
    events: visibleEvents,
    foldId: 'memory-related-readonly',
    from: 0,
    to: cutoff,
  });
  const turns = plan?.turnDocs ?? [];
  const window = resolveCitationRelatedWindow(turns, { turnId, seq, before, after });
  const conclusions = anchorConclusions(state, window.anchor.turnId, cutoff);
  const anchorFactIds = new Set(conclusions.map(unit => unit.unitId));
  const anchorTopicKeys = new Set(conclusions.map(unit => unit.topicKey).filter(Boolean));
  const visibleUnits = state.folds.filter(fold => Number(fold.availableCutoff ?? fold.checkpoint) <= cutoff)
    .flatMap(fold => {
      const forgottenTopics = new Set((fold.topics ?? []).filter(topic => topic.forgotten === true).map(topic => topic.topicKey));
      return fold.units.filter(unit => !forgottenTopics.has(unit.topicKey));
    })
    .filter(unit => unit.forgotten !== true);
  const relationFor = candidate => {
    const linked = visibleUnits.filter(unit => (unit.references ?? []).some(reference => reference.turnId === candidate.turnId));
    return {
      sharedFact: linked.some(unit => anchorFactIds.has(unit.unitId)),
      sharedTopic: linked.some(unit => anchorTopicKeys.has(unit.topicKey)),
    };
  };
  const { ranked, channels } = await rankCitationRelatedCandidates({
    anchor: window.anchor,
    candidates: window.candidates,
    conclusions,
    embedder,
    relationFor,
  });
  const best = ranked[0] ?? null;
  const selectedTextLimit = 2000;
  return {
    status: 'ok',
    mode: 'citation-raw-turn-rrf',
    anchor: { ...coordinate(window.anchor), kind: 'raw-turn', chars: window.anchor.text.length },
    nav: window.nav,
    window: { before, after, candidateCount: window.candidates.length },
    ranking: {
      method: 'RRF',
      k: 60,
      weights: CITATION_RELATED_RRF_WEIGHTS,
      queryChannels: channels,
      candidateCorpus: 'raw-natural-turns-only',
      note: 'RRF 是排序分数，不是概率；candidates 按相关度排序，nav 独立表示时间顺序。',
    },
    conclusionQuery: {
      unitCount: conclusions.length,
      unitIds: conclusions.map(unit => unit.unitId),
      topicCount: anchorTopicKeys.size,
      topicKeys: [...anchorTopicKeys],
      role: conclusions.length > 0 ? 'auxiliary-query-only' : 'unavailable-raw-only',
      relationBonus: { sharedFact: 0.30, sharedTopic: 0.15 },
    },
    candidateCount: ranked.length,
    selected: best ? {
      ...publicCandidate(best),
      chars: best.text.length,
      text: best.text.slice(0, selectedTextLimit),
      textTruncated: best.text.length > selectedTextLimit,
      readSeqRange: { seqStart: best.seqStart, seqEnd: best.seqEnd },
    } : null,
    candidates: ranked.slice(0, limit).map(publicCandidate),
    checkpoint: state.checkpoint,
    cutoff,
    note: '近邻候选与 selected 均为原文自然轮；摘要结论只作辅助查询，不是证据。长原文请用 read_seq_range 完整回读；相似不证明同一事情线。',
  };
}

export async function relatedCitationShadow({
  root,
  sessionId,
  readSession,
  embedder,
  turnId,
  seq,
  before = 5,
  after = 5,
  cutoff = null,
}) {
  if (typeof readSession !== 'function') throw new Error('memory_related: sessionQuery unavailable for citation mode');
  const state = readCitationShadow(root, { expectedSessionId: sessionId });
  const snapshot = await readSession(String(sessionId));
  const events = Array.isArray(snapshot?.events) ? snapshot.events : [];
  const nodes = Array.isArray(snapshot?.surface?.nodes) ? snapshot.surface.nodes : [];
  const resolvedCutoff = cutoff ?? Number(nodes.at(-1) ?? events.at(-1)?.seq);
  return relatedCitationState({
    state,
    sessionId: String(sessionId),
    events,
    embedder,
    cutoff: resolvedCutoff,
    turnId,
    seq,
    before,
    after,
  });
}
