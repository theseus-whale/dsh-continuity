import { sha256 } from './chunks.mjs';

export const CLUE_NOTE = '摘要仅作定位：按 seq 回读；追溯用原文措辞＋beforeSeq 查更早。无命中≠不存在。\n工具：memory_recall 找回忆点；memory_related 按 turnId/seq 找相近；再按 seq 回读原文。';

/**
 * Build a chunk-level ping from active summaries only. No raw-turn rebuild and
 * no per-turn merge: one HIT line per chunk, keyed by chunkId.
 */
export function buildChunkPing({ summaries, scored, cutoff, config }) {
  const active = summaries.filter((summary) => summary.availableCutoff !== null && summary.availableCutoff <= cutoff);
  const byChunk = new Map(active.map((summary) => [summary.chunkId, summary]));
  const timeline = [...active].sort((a, b) => a.seqStart - b.seqStart || a.seqEnd - b.seqEnd);
  const positions = new Map(timeline.map((summary, index) => [summary.chunkId, index]));
  const hits = [];
  for (const row of scored) {
    const summary = byChunk.get(row.chunkId ?? row.summary?.chunkId);
    if (!summary) continue;
    hits.push(summary);
    if (hits.length >= config.retrieval.maxSummariesPerFacet) break;
  }
  const lines = [];
  for (const summary of hits) {
    lines.push(`- HIT ${summary.chunkId}｜${summary.turnId}｜seq ${summary.seqStart}-${summary.seqEnd}｜${summary.summaryText}`);
    const index = positions.get(summary.chunkId);
    const previous = index > 0 ? timeline[index - 1] : null;
    const next = Number.isInteger(index) && index + 1 < timeline.length ? timeline[index + 1] : null;
    const navigation = [];
    if (previous) navigation.push(`prev ${previous.seqStart}-${previous.seqEnd}`);
    if (next) navigation.push(`next ${next.seqStart}-${next.seqEnd}`);
    if (navigation.length > 0) lines.push(`  nav: ${navigation.join(' · ')}`);
  }
  let text = hits.length > 0 ? ['[记忆共振]', ...lines].join('\n') : '';
  let omittedHigh = Math.max(0, scored.length - hits.length);
  if (lines.length > 0) text = `${text}\n\n${CLUE_NOTE}`;
  const limit = config.retrieval.maxPingUtf8Bytes;
  if (Buffer.byteLength(text, 'utf8') > limit) {
    const parts = text.split('\n');
    while (Buffer.byteLength(parts.join('\n'), 'utf8') > limit && parts.length) {
      const removed = parts.pop();
      if (removed?.startsWith('- HIT ')) omittedHigh += 1;
    }
    text = parts.join('\n');
  }
  return { text, bytes: Buffer.byteLength(text, 'utf8'), sha256: sha256(text), clipped: false, omittedHigh, hits };
}
