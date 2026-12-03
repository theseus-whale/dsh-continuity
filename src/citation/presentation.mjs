import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJson } from './atomic-file.mjs';

export const CITATION_RECALL_TAU = 0.55;
export const CITATION_CANDIDATE_POOL = 48;
export const CITATION_MAX_HITS = 4;
export const CITATION_TOPIC_INLINE_LIMIT = 1500;
export const CITATION_TEMPORAL_SCORE_BAND = 0.04;
export const CITATION_TOOLS_GUIDANCE = 'Tools: memory_rebuild, memory_recall, memory_related, read_seq_range, session_log, memory_correction, memory_forget, memory_restore；调用工具时传 action="help" 查看该工具说明。已知准确关键词、要找它在会话原文里的其他出现位置时，用 session_log（action=grep）。';

export function formatCitationRecallHeader(elapsedMs) {
  const timing = Number.isFinite(elapsedMs) && elapsedMs >= 0
    ? `回忆了 ${(elapsedMs / 1000).toFixed(2)} 秒`
    : '回忆耗时未记录';
  return `以下是自动回忆，可能和当前问题有关；核对后再用（${timing}）：`;
}

const scoreOf = row => Number(row?.score ?? 0);
// Since 5.1.20 Facts and Topics share one ranking; every row says its `kind` ('fact' | 'topic'). A row
// that does not say it belongs to the family the caller names (`kind`), which is Facts by default.
const kindOf = (row, fallback = 'fact') => (row?.kind === 'topic' || row?.kind === 'fact' ? row.kind : fallback);
const idOf = (row, fallback = 'fact') => String(kindOf(row, fallback) === 'topic' ? row?.topicKey : row?.unitId);
/** Whether a row of the ranking is a Topic hit (otherwise a Fact hit). */
export const isTopicHit = row => kindOf(row) === 'topic';
const earliestOf = (row, fallback = 'fact') => kindOf(row, fallback) === 'topic'
  ? Number(row?.foldFrom ?? row?.seqStart ?? 0) : Math.min(...(row?.references ?? []).map(ref => Number(ref.seqStart)));
const latestOf = (row, fallback = 'fact') => kindOf(row, fallback) === 'topic'
  ? Number(row?.foldTo ?? row?.seqEnd ?? 0) : Math.max(...(row?.references ?? []).map(ref => Number(ref.seqEnd)));
// The Topic a row belongs to: a Topic is itself, a Fact is its parent.
const topicOf = (row, fallback = 'fact') => (kindOf(row, fallback) === 'topic' ? row?.topicKey : row?.topic?.topicKey ?? row?.topicKey) ?? null;
// The Facts a row shows: a Fact hit is one Fact, a Topic hit its member Facts that are not forgotten.
const unitsOf = (row, fallback = 'fact') => (kindOf(row, fallback) === 'topic'
  ? (row?.members ?? []).filter(unit => unit?.forgotten !== true && unit?.unitId)
  : row?.unitId ? [row] : []);
// Whether two rows show the same Topic: one Topic key, or a Fact that both of them name.
const sameTopic = (left, right, fallback = 'fact') => {
  const topic = topicOf(left, fallback);
  if (topic !== null && topic === topicOf(right, fallback)) return true;
  const facts = new Set(unitsOf(left, fallback).map(unit => unit.unitId));
  return unitsOf(right, fallback).some(unit => facts.has(unit.unitId));
};

/**
 * The one ranking of a recall result: Facts and Topics in the same score order. A result from before
 * 5.1.20 (`ranked` absent) named one family and stays that family alone.
 */
export function rankedRows(recall) {
  if (Array.isArray(recall?.ranked)) return recall.ranked;
  if (recall?.matchKind === 'topic') {
    return (recall.rankedTopicCandidates ?? recall.topicCandidates ?? []).map(topic => ({
      ...topic, kind: 'topic', text: topic.text ?? recall.topic?.text ?? '', members: topic.members ?? recall.selected ?? [],
    }));
  }
  return (recall.rankedCandidates ?? recall.candidates ?? []).map(row => ({ ...row, kind: 'fact' }));
}

// The first two slots follow one rule in both paths, over the mixed ranking. Recall (temporal = true)
// then adds two temporal slots; the cue (temporal = false) stops after the second and takes slotFloor
// in place of τ.
export function selectTemporalHits(candidates, {
  poolSize = CITATION_CANDIDATE_POOL,
  tau = CITATION_RECALL_TAU,
  kind = 'fact',
  limit = CITATION_MAX_HITS,
  scoreBand = CITATION_TEMPORAL_SCORE_BAND,
  temporal = true,
  slotFloor = null,
} = {}) {
  const ranked = (Array.isArray(candidates) ? candidates : [])
    .filter(row => row?.forgotten !== true && Number.isFinite(scoreOf(row)) && scoreOf(row) > 0)
    .sort((left, right) => scoreOf(right) - scoreOf(left) || Number(right?.cosine ?? 0) - Number(left?.cosine ?? 0)
      || idOf(left, kind).localeCompare(idOf(right, kind)))
    .slice(0, poolSize);
  const best = ranked[0];
  if (!best || scoreOf(best) < tau) return [];
  // One Topic, one hit (5.1.20): a result never shows a Topic twice — not as a Fact hit next to the
  // Topic row of that Topic, not as two Facts of one Topic, not as a Topic hit next to one of its
  // member Facts. Until 5.1.19 a band slot could repeat the Topic of the first two and the result
  // carried pointer lines in place of the second copy.
  const shownTopics = new Set();
  const shownFacts = new Set();
  const show = row => {
    const topic = topicOf(row, kind);
    if (topic !== null) shownTopics.add(topic);
    for (const unit of unitsOf(row, kind)) shownFacts.add(unit.unitId);
  };
  const fresh = row => {
    const topic = topicOf(row, kind);
    if (topic !== null && shownTopics.has(topic)) return false;
    return !unitsOf(row, kind).some(unit => shownFacts.has(unit.unitId));
  };
  show(best);
  // Slot one: the best hit of either kind, and τ decides whether it is shown at all. Slot two, the
  // same in recall and in the cue: after the score order, the first candidate of either kind that
  // clears the floor on its own (τ; slotFloor for the cue) and is not a Topic already shown. A
  // Fact without a Topic identity qualifies; nothing is backfilled.
  const floor = temporal ? tau : slotFloor;
  const second = Number.isFinite(floor) ? ranked.slice(1).find(row => scoreOf(row) >= floor && fresh(row)) ?? null : null;
  const head = second ? [best, second] : [best];
  if (second) show(second);
  if (!temporal) return head.slice(0, Math.max(0, limit));
  // The band is a separate thing: it only bounds the two temporal slots — the earliest and the
  // latest identity of either kind inside [best − scoreBand, best] — which need not clear τ. A
  // missing slot collapses instead of being backfilled.
  const eligible = ranked.filter(row => scoreOf(row) >= scoreOf(best) - scoreBand);
  const earliest = [...eligible].sort((left, right) => earliestOf(left, kind) - earliestOf(right, kind)
    || scoreOf(right) - scoreOf(left) || idOf(left, kind).localeCompare(idOf(right, kind)))[0];
  const latest = [...eligible].sort((left, right) => latestOf(right, kind) - latestOf(left, kind)
    || scoreOf(right) - scoreOf(left) || idOf(left, kind).localeCompare(idOf(right, kind)))[0];
  // A temporal slot that shows a Topic the result already shows is merged into that hit (the
  // Owner's rule: of one Topic keep the hit that says more). A later Fact of a shown Topic, or a
  // Topic row with that Fact alone, is dropped; a Topic row with another member Fact takes the
  // Fact hit's place, since the Topic block carries every member. The slot is not backfilled.
  const hits = [];
  for (const row of [...head, earliest, latest]) {
    if (!row) continue;
    const at = hits.findIndex(hit => sameTopic(hit, row, kind));
    if (at === -1) {
      hits.push(row);
      continue;
    }
    const hit = hits[at];
    if (kindOf(row, kind) === 'topic' && kindOf(hit, kind) !== 'topic' && unitsOf(row, kind).length > 1
      && unitsOf(row, kind).some(unit => unit.unitId === hit.unitId)) hits[at] = row;
  }
  return hits.slice(0, Math.max(0, limit));
}

const atomicJson = atomicWriteJson;

// Raw references of a mixed list of hits: a Fact brings its own, a Topic hit those of its member Facts.
function referencesFor(hits) {
  const seen = new Set();
  const references = [];
  for (const hit of hits) for (const unit of isTopicHit(hit) ? (hit.members ?? []) : [hit]) for (const reference of unit.references ?? []) {
    const key = `${reference.turnId}:${reference.seqStart}:${reference.seqEnd}`;
    if (seen.has(key)) continue;
    seen.add(key); references.push(reference);
  }
  return references;
}

function topicBundle(root, topic, inlineLimit) {
  const members = (topic.members ?? []).filter(unit => unit.forgotten !== true);
  const text = `${topic.text}\n${members.map(unit => unit.text).join('\n')}`;
  if (text.length <= inlineLimit) return { inline: true, path: null, facts: members };
  const file = path.join(root, 'topic-bundles', topic.foldId, `${topic.topicKey}.json`);
  atomicJson(file, {
    schema: 'topic-bundle/v2', foldId: topic.foldId, topicKey: topic.topicKey,
    topic: { slot: topic.slot, text: topic.text },
    facts: members.map(unit => ({
      unitId: unit.unitId, text: unit.text, displayText: unit.displayText,
      references: unit.references, score: unit.score ?? null,
    })),
  });
  return { inline: false, path: file, facts: members };
}

// Each Fact carries its own raw references, as the Facts inside a Topic hit do.
const inlineReference = reference => `[seq ${reference.seqStart}-${reference.seqEnd}｜${reference.turnId}]`;

// One Fact, one line, with its own references. A Fact is written once per result: selectTemporalHits
// never puts a Fact hit next to the Topic hit that lists it.
const factLine = (text, references) => `${text} ${(references ?? []).map(inlineReference).join('；')}`.trim();

function formatTopicHit(topic, bundle) {
  const lines = ['[Topic Match]', `TopicKey: ${topic.topicKey}`, topic.text, ''];
  if (bundle.inline) {
    lines.push('[Facts]');
    for (const unit of bundle.facts) lines.push(factLine(unit.text, unit.references));
  } else {
    lines.push(`Facts: ${bundle.facts.length} 条。完整 Facts 位于：${bundle.path}`);
  }
  return lines.join('\n');
}

// A mixed list of hits in slot order: each hit keeps its own format. A Fact hit is numbered among the
// Fact hits and carries its own raw references; a Topic hit is one block with its member Facts. One
// Topic appears once in a list (selectTemporalHits), so no hit repeats a Topic or a Fact of another
// hit and there are no pointer lines. What remains is the 5.1.15 rule for Fact hits of different
// Topic keys that carry the same Topic text: the text is written once and a later hit points back.
function formatMixedHits(hits, bundles) {
  // Topic identity → the label of the Fact hit that wrote the Topic text.
  const topicAt = new Map();
  let factIndex = 0;
  return hits.map(hit => {
    if (isTopicHit(hit)) return formatTopicHit(hit, bundles.get(hit));
    factIndex += 1;
    const label = `Fact Match ${factIndex}`;
    const lines = [`[${label}]`];
    const display = hit.displayText ?? hit.text;
    const key = hit.topic?.topicKey ?? null;
    const topicText = hit.topic?.text
      ?? (hit.topicHeader && !String(display).includes(hit.topicHeader) ? hit.topicHeader : null);
    const identity = key ?? (topicText !== null ? `text:${topicText}` : null);
    if (key) lines.push(`TopicKey: ${key}`);
    if (topicText !== null) {
      const first = identity !== null ? topicAt.get(identity) : undefined;
      if (first !== undefined) lines.push(`Topic 同 ${first}，不重复。`);
      else {
        lines.push('[Topic]', topicText);
        if (identity !== null) topicAt.set(identity, label);
      }
    }
    lines.push(factLine(display, hit.references));
    return lines.join('\n');
  }).join('\n\n');
}

export const CITATION_MATCH_LIST_LIMIT = 10;

/** Diagnostics for `memory_recall({ showMatches: true })`: the mixed ranking with scores and an excerpt. */
function formatMatchList(recall, shown) {
  const rows = rankedRows(recall).slice(0, CITATION_MATCH_LIST_LIMIT);
  const shownIds = new Set(shown.map(row => `${kindOf(row)}:${idOf(row)}`));
  const lines = [`候选排名（最多 ${CITATION_MATCH_LIST_LIMIT} 条，Fact 与 Topic 同一顺位，T＝Topic、F＝Fact；* 为已展示；分数用于调阈值，内容仍须回读原文核对）：`];
  rows.forEach((row, index) => {
    const refs = (row.references ?? []).map(reference => `${reference.seqStart}-${reference.seqEnd}${reference.turnId ? `/${reference.turnId}` : '/raw'}`).join(',');
    const excerpt = String(row.text ?? '').replace(/\s+/g, ' ').slice(0, 80);
    const scores = `score=${Number(row.score ?? 0).toFixed(4)}｜cosine=${Number(row.cosine ?? 0).toFixed(4)}｜bm25=${Number(row.bm25 ?? 0).toFixed(4)}`;
    lines.push(`${index + 1}. ${shownIds.has(`${kindOf(row)}:${idOf(row)}`) ? '*' : ' '}${isTopicHit(row) ? 'T' : 'F'} ${scores}${refs ? `｜${refs}` : ''}${excerpt ? `｜${excerpt}` : ''}`);
  });
  return lines.join('\n');
}

export function buildCitationPresentation(recall, {
  root = recall?.shadowRoot,
  tau = CITATION_RECALL_TAU,
  poolSize = CITATION_CANDIDATE_POOL,
  inlineLimit = CITATION_TOPIC_INLINE_LIMIT,
  maxHits = CITATION_MAX_HITS,
  temporal = true,
  slotFloor = null,
  // The ranked-candidate list is diagnostics, not recall: it is printed only when a manual
  // memory_recall asks for it. Automatic cue never passes this, so 5.1.15 dropped the TOP 5
  // block that used to ride along with every Fact presentation.
  showMatches = false,
} = {}) {
  if (recall?.status !== 'ok') return { matchKind: 'none', status: recall?.status ?? 'no-selection', topics: [], hits: [], text: '[citation-shadow] no-selection' };
  // Facts and Topics come from one ranking; a hit keeps its kind.
  const hits = selectTemporalHits(rankedRows(recall), { tau, poolSize, limit: maxHits, temporal, slotFloor });
  if (!hits.length) return { matchKind: 'none', status: 'no-selection', topics: [], hits: [], text: '[citation-shadow] no-selection' };
  const topics = hits.filter(isTopicHit);
  const bundles = new Map(topics.map(topic => [topic, topicBundle(root, topic, inlineLimit)]));
  const text = formatMixedHits(hits, bundles);
  const kinds = new Set(hits.map(kindOf));
  return {
    matchKind: kinds.size > 1 ? 'mixed' : [...kinds][0],
    status: 'ok',
    hits,
    topics,
    bundles: [...bundles.values()],
    references: referencesFor(hits),
    text: showMatches === true ? `${text}\n\n${formatMatchList(recall, hits)}` : text,
  };
}
