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
const idOf = (row, kind) => kind === 'topic' ? row?.topicKey : row?.unitId;
const earliestOf = (row, kind) => kind === 'topic' ? Number(row?.foldFrom ?? row?.seqStart ?? 0) : Math.min(...(row?.references ?? []).map(ref => Number(ref.seqStart)));
const latestOf = (row, kind) => kind === 'topic' ? Number(row?.foldTo ?? row?.seqEnd ?? 0) : Math.max(...(row?.references ?? []).map(ref => Number(ref.seqEnd)));

export function selectTemporalHits(candidates, {
  poolSize = CITATION_CANDIDATE_POOL,
  tau = CITATION_RECALL_TAU,
  kind = 'fact',
  limit = CITATION_MAX_HITS,
  scoreBand = CITATION_TEMPORAL_SCORE_BAND,
  // Cue mode (temporal = false): score order only, no earliest/latest slots, and every hit after
  // the first must clear slotFloor on its own. With dedupeByTopic a Fact whose Topic identity is
  // already shown is skipped in favour of the next qualifying Fact. Nothing is backfilled.
  temporal = true,
  slotFloor = null,
  dedupeByTopic = false,
} = {}) {
  const ranked = (Array.isArray(candidates) ? candidates : [])
    .filter(row => row?.forgotten !== true && Number.isFinite(scoreOf(row)) && scoreOf(row) > 0)
    .sort((left, right) => scoreOf(right) - scoreOf(left) || String(idOf(left, kind)).localeCompare(String(idOf(right, kind))))
    .slice(0, poolSize);
  const best = ranked[0];
  // Tau decides whether the best candidate is usable. Once usable, the second
  // and temporal slots are selected by rank/band, not independently amputated
  // by the same absolute threshold. Never backfill outside the score band.
  if (!best || scoreOf(best) < tau) return [];
  // Four slots: the two highest scores always come first, then the earliest
  // and latest identities inside the score band. Missing or duplicate slots
  // collapse instead of being backfilled with weaker candidates.
  const top = ranked.slice(0, 2);
  const eligible = ranked.filter(row => scoreOf(row) >= scoreOf(best) - scoreBand);
  const earliest = [...eligible].sort((left, right) => earliestOf(left, kind) - earliestOf(right, kind)
    || scoreOf(right) - scoreOf(left) || String(idOf(left, kind)).localeCompare(String(idOf(right, kind))))[0];
  const latest = [...eligible].sort((left, right) => latestOf(right, kind) - latestOf(left, kind)
    || scoreOf(right) - scoreOf(left) || String(idOf(left, kind)).localeCompare(String(idOf(right, kind))))[0];
  const order = temporal ? [...top, earliest, latest] : ranked.filter((row, index) => index === 0 || !Number.isFinite(slotFloor) || scoreOf(row) >= slotFloor);
  const hits = [];
  const seen = new Set();
  const seenTopics = new Set();
  for (const row of order) {
    if (!row) continue;
    const id = String(idOf(row, kind));
    if (seen.has(id)) continue;
    const topicIdentity = kind === 'fact' ? (row.topic?.topicKey ?? row.topicKey ?? null) : null;
    if (dedupeByTopic && topicIdentity !== null && seenTopics.has(topicIdentity)) continue;
    seen.add(id);
    if (topicIdentity !== null) seenTopics.add(topicIdentity);
    hits.push(row);
    if (hits.length >= limit) break;
  }
  return hits;
}

const atomicJson = atomicWriteJson;

function referencesFor(topics) {
  const seen = new Set();
  const references = [];
  for (const topic of topics) for (const unit of topic.members ?? []) for (const reference of unit.references ?? []) {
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

function formatTopicHit(topic, bundle) {
  const lines = ['[Topic Match]', `TopicKey: ${topic.topicKey}`, topic.text, ''];
  if (bundle.inline) {
    lines.push('[Facts]');
    for (const unit of bundle.facts) {
      const refs = (unit.references ?? []).map(inlineReference).join('；');
      lines.push(`${unit.text} ${refs}`.trim());
    }
  } else {
    lines.push(`Facts: ${bundle.facts.length} 条。完整 Facts 位于：${bundle.path}`);
  }
  return lines.join('\n');
}

// Each Fact carries its own raw references, as the Facts inside a Topic hit do.
const inlineReference = reference => `[seq ${reference.seqStart}-${reference.seqEnd}｜${reference.turnId}]`;

function formatFactHits(hits) {
  // The [Topic] block is written once per Topic identity. A later hit of the same Topic keeps its
  // TopicKey and points back to the first hit instead of repeating the Topic text.
  const topicAt = new Map();
  return hits.map((hit, index) => {
    const lines = [`[Fact Match ${index + 1}]`];
    const display = hit.displayText ?? hit.text;
    const key = hit.topic?.topicKey ?? null;
    const topicText = hit.topic?.text
      ?? (hit.topicHeader && !String(display).includes(hit.topicHeader) ? hit.topicHeader : null);
    const identity = key ?? (topicText !== null ? `text:${topicText}` : null);
    if (key) lines.push(`TopicKey: ${key}`);
    if (topicText !== null) {
      const first = identity !== null ? topicAt.get(identity) : undefined;
      if (first !== undefined) lines.push(`Topic 同 Fact Match ${first}，不重复。`);
      else {
        lines.push('[Topic]', topicText);
        if (identity !== null) topicAt.set(identity, index + 1);
      }
    }
    const references = (hit.references ?? []).map(inlineReference).join('；');
    lines.push(references ? `${display} ${references}` : display);
    return lines.join('\n');
  }).join('\n\n');
}

export const CITATION_MATCH_LIST_LIMIT = 10;

/** Diagnostics for `memory_recall({ showMatches: true })`: ranked candidates with scores and an excerpt. */
function formatMatchList(recall, shown, kind) {
  const rows = (kind === 'topic' ? recall.rankedTopicCandidates ?? recall.topicCandidates ?? [] : recall.rankedCandidates ?? recall.candidates ?? [])
    .slice(0, CITATION_MATCH_LIST_LIMIT);
  const shownIds = new Set(shown.map(row => String(idOf(row, kind))));
  const lines = [`候选排名（最多 ${CITATION_MATCH_LIST_LIMIT} 条；* 为已展示；分数用于调阈值，内容仍须回读原文核对）：`];
  rows.forEach((row, index) => {
    const refs = (row.references ?? []).map(reference => `${reference.seqStart}-${reference.seqEnd}${reference.turnId ? `/${reference.turnId}` : '/raw'}`).join(',');
    const excerpt = String(row.text ?? '').replace(/\s+/g, ' ').slice(0, 80);
    const scores = `score=${Number(row.score ?? 0).toFixed(4)}｜cosine=${Number(row.cosine ?? 0).toFixed(4)}｜bm25=${Number(row.bm25 ?? 0).toFixed(4)}`;
    lines.push(`${index + 1}. ${shownIds.has(String(idOf(row, kind))) ? '*' : ' '}${scores}${refs ? `｜${refs}` : ''}${excerpt ? `｜${excerpt}` : ''}`);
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
  dedupeByTopic = false,
  // The ranked-candidate list is diagnostics, not recall: it is printed only when a manual
  // memory_recall asks for it. Automatic cue never passes this, so 5.1.15 dropped the TOP 5
  // block that used to ride along with every Fact presentation.
  showMatches = false,
} = {}) {
  if (recall?.status !== 'ok') return { matchKind: 'none', status: recall?.status ?? 'no-selection', topics: [], hits: [], text: '[citation-shadow] no-selection' };
  if (recall.matchKind === 'topic') {
    const candidates = (recall.rankedTopicCandidates ?? recall.topicCandidates ?? []).map(topic => ({
      ...topic,
      text: topic.text ?? recall.topic?.text ?? '',
      members: topic.members ?? recall.selected ?? [],
    }));
    const topics = selectTemporalHits(candidates, { kind: 'topic', tau, poolSize, limit: maxHits, temporal, slotFloor, dedupeByTopic });
    if (!topics.length) return { matchKind: 'none', status: 'no-selection', topics: [], hits: [], text: '[citation-shadow] no-selection' };
    const bundles = topics.map(topic => topicBundle(root, topic, inlineLimit));
    const text = topics.map((topic, index) => formatTopicHit(topic, bundles[index])).join('\n\n');
    return {
      matchKind: 'topic', status: 'ok', topics, bundles,
      references: referencesFor(topics),
      text: showMatches === true ? `${text}\n\n${formatMatchList(recall, topics, 'topic')}` : text,
    };
  }
  const candidates = recall.rankedCandidates ?? recall.candidates ?? [];
  const hits = selectTemporalHits(candidates, { kind: 'fact', tau, poolSize, limit: maxHits, temporal, slotFloor, dedupeByTopic });
  if (!hits.length) return { matchKind: 'none', status: 'no-selection', topics: [], hits: [], text: '[citation-shadow] no-selection' };
  const text = formatFactHits(hits);
  return {
    matchKind: 'fact', status: 'ok', topics: [], hits,
    references: referencesFor(hits.map(hit => ({ members: [hit] }))),
    text: showMatches === true ? `${text}\n\n${formatMatchList(recall, hits, 'fact')}` : text,
  };
}
