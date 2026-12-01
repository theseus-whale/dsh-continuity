import path from 'node:path';
import { continuityHome } from '../folds-store.mjs';
import { turnPingRoot } from '../turn-ping/storage.mjs';
import { citationRelated } from '../citation/registry.mjs';
import { loadActiveIndex } from './cache.mjs';
import { continuityToolDescription, withToolHelp } from '../tool-help.mjs';
import {
  bestWithinWindow,
  buildChunkTimeline,
  publicChunk,
  scoreDirectionalCandidates,
} from './continuation-shadow.mjs';

export const MEMORY_RELATED_MAX_WINDOW = 20;

function sameVector(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** Ignore exact physical copies left by overlapping deltas, but never merge conflicting content. */
export function buildRelatedTimeline(summaries, vectors) {
  if (summaries.length !== vectors.length) throw new Error('summary/vector count mismatch');
  const seen = new Map();
  const uniqueSummaries = [];
  const uniqueVectors = [];
  for (let index = 0; index < summaries.length; index += 1) {
    const summary = summaries[index];
    const vector = vectors[index];
    const previousIndex = seen.get(summary.chunkId);
    if (previousIndex === undefined) {
      seen.set(summary.chunkId, uniqueSummaries.length);
      uniqueSummaries.push(summary);
      uniqueVectors.push(vector);
      continue;
    }
    const previous = uniqueSummaries[previousIndex];
    const sameIdentity = previous.turnId === summary.turnId
      && previous.chunkIndex === summary.chunkIndex
      && previous.seqStart === summary.seqStart
      && previous.seqEnd === summary.seqEnd
      && previous.summarySha256 === summary.summarySha256;
    if (!sameIdentity || !sameVector(uniqueVectors[previousIndex], vector)) {
      throw new Error(`memory_related: conflicting active chunkId ${summary.chunkId}`);
    }
  }
  return buildChunkTimeline(uniqueSummaries, uniqueVectors);
}

function navigationCoordinates(chunk) {
  return chunk ? {
    chunkId: chunk.chunkId,
    turnId: chunk.turnId,
    chunkIndex: chunk.chunkIndex,
    seqStart: chunk.seqStart,
    seqEnd: chunk.seqEnd,
  } : null;
}

/** Chronological neighbors are coordinate-only and independent of semantic ranking. */
export function relatedNavigation(timeline, anchor) {
  const index = timeline.findIndex((chunk) => chunk.chunkId === anchor.chunkId);
  if (index < 0) throw new Error('memory_related: anchor not found in timeline');
  return {
    prev: navigationCoordinates(index > 0 ? timeline[index - 1] : null),
    next: navigationCoordinates(index + 1 < timeline.length ? timeline[index + 1] : null),
  };
}

/** Resolve the summary chunk, never the raw seq text, used as the semantic anchor. */
export function resolveRelatedAnchor(timeline, { chunkId, turnId, seq, chunkIndex } = {}) {
  const supplied = [chunkId !== undefined, turnId !== undefined, seq !== undefined].filter(Boolean).length;
  if (supplied !== 1) throw new Error('memory_related: supply exactly one of chunkId, turnId, or seq');
  if (chunkId !== undefined && chunkIndex !== undefined) throw new Error('memory_related: chunkIndex is only used with turnId or seq');
  if (chunkIndex !== undefined && (!Number.isInteger(chunkIndex) || chunkIndex < 0)) throw new Error('memory_related: invalid chunkIndex');
  let matches;
  if (chunkId !== undefined) matches = timeline.filter((chunk) => chunk.chunkId === String(chunkId));
  else if (turnId !== undefined) matches = timeline.filter((chunk) => chunk.turnId === String(turnId)
    && (chunkIndex === undefined || chunk.chunkIndex === chunkIndex));
  else {
    if (!Number.isInteger(seq) || seq < 1) throw new Error('memory_related: seq must be a positive integer');
    matches = timeline.filter((chunk) => chunk.seqStart <= seq && chunk.seqEnd >= seq
      && (chunkIndex === undefined || chunk.chunkIndex === chunkIndex));
  }
  if (matches.length === 0) throw new Error('memory_related: anchor not found in active index');
  if (matches.length > 1) {
    const choices = matches.map((chunk) => `${chunk.turnId}#${chunk.chunkIndex} seq ${chunk.seqStart}-${chunk.seqEnd} ${chunk.chunkId}`).join('\n');
    throw new Error(`memory_related: anchor has multiple summary chunks; retry with chunkIndex or chunkId:\n${choices}`);
  }
  return matches[0];
}

const HELP = `从 memory_recall 返回的 turnId／seq 出发，查找前后相关原始自然轮，再用 read_seq_range 回读确切原文。原文、关联 Fact／Topic 辅助查询经 BM25 与本地 BGE 的 RRF 排序，并有 sharedFact／sharedTopic 关系加成；候选不是 Topic 邻居，nav 只是时间导航。
参数：action=help 返回本说明；citation 用 turnId 或 seq 定位，并用 before／after 各 0–20、默认各 5，不能同时为 0；legacy 才用 signed window、chunkId／chunkIndex，不与 citation 参数混用。`;

export function createMemoryRelatedTool({ resolveRoot, citation = citationRelated } = {}) {
  return {
    name: 'memory_related',
    help: HELP,
    description: continuityToolDescription(HELP),
    parameters: withToolHelp({
      type: 'object',
      additionalProperties: false,
      properties: {
        turnId: { type: 'string', description: 'Preferred natural-turn anchor such as turn-000335.' },
        seq: { type: 'integer', description: 'Convenience anchor resolving to the raw natural turn containing this seq.' },
        before: { type: 'integer', description: 'Citation mode: number of earlier natural turns to inspect; default 5, range 0–20.' },
        after: { type: 'integer', description: 'Citation mode: number of later natural turns to inspect; default 5, range 0–20.' },
        chunkId: { type: 'string', description: 'Legacy fullseed only: exact summary-chunk anchor; invalid in citation mode.' },
        chunkIndex: { type: 'integer', description: 'Legacy fullseed only: summary-chunk disambiguator; invalid in citation mode.' },
        window: { type: 'integer', description: 'Legacy fullseed only: nonzero signed neighborhood from -20 to 20, positive=next and negative=prev; invalid in citation mode.' },
      },
    }, [{ required: ['turnId'] }, { required: ['seq'] }, { required: ['chunkId'] }]),
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value ?? '') }] },
    timeoutMs: 60_000,
    isConcurrencySafe: () => false,
    async execute(args = {}, exec = {}) {
      if (args.action === 'help') return HELP;
      const sessionId = exec?.agent?.session?.id;
      if (!sessionId && typeof resolveRoot !== 'function') throw new Error('memory_related: no current session');
      if (sessionId && typeof citation === 'function') {
        const result = await citation({
          sessionId: String(sessionId),
          turnId: args.turnId,
          seq: args.seq,
          before: args.before,
          after: args.after,
          chunkId: args.chunkId,
          chunkIndex: args.chunkIndex,
          window: args.window,
        });
        if (result) return JSON.stringify(result);
      }
      if (args.before !== undefined || args.after !== undefined) {
        throw new Error('memory_related: before/after require citation shadow; legacy fullseed uses signed window');
      }
      const root = typeof resolveRoot === 'function'
        ? resolveRoot({ sessionId: sessionId === undefined ? null : String(sessionId), exec })
        : path.join(turnPingRoot({ home: continuityHome(), sessionId: String(sessionId) }), 'fullseed');
      if (!root) throw new Error('memory_related: fullseed root unavailable');
      const active = loadActiveIndex(path.resolve(root));
      if (!active) return JSON.stringify({ selected: null, candidates: [], reason: 'active-index-not-found' });
      const timeline = buildRelatedTimeline(active.merged.summaries, active.merged.vectors);
      const anchor = resolveRelatedAnchor(timeline, args);
      const window = args.window ?? 5;
      if (!Number.isInteger(window) || window === 0 || Math.abs(window) > MEMORY_RELATED_MAX_WINDOW) {
        throw new Error('memory_related: window must be a nonzero integer from -20 to 20');
      }
      const direction = window < 0 ? 'prev' : 'next';
      const scored = scoreDirectionalCandidates(timeline, anchor, { direction, limit: Math.abs(window) });
      const ranked = [...scored].sort((left, right) => right.cosine - left.cosine || left.ordinalGap - right.ordinalGap);
      const selected = bestWithinWindow(scored, Math.abs(window));
      const candidates = ranked.slice(0, 3).map((candidate) => ({
        chunkId: candidate.chunkId,
        turnId: candidate.turnId,
        chunkIndex: candidate.chunkIndex,
        seqStart: candidate.seqStart,
        seqEnd: candidate.seqEnd,
        cosine: candidate.cosine,
        ordinalGap: candidate.ordinalGap,
      }));
      return JSON.stringify({
        anchor: publicChunk(anchor),
        nav: relatedNavigation(timeline, anchor),
        direction,
        window: Math.abs(window),
        candidateCount: scored.length,
        selected: selected ? {
          ...publicChunk(selected),
          cosine: selected.cosine,
          ordinalGap: selected.ordinalGap,
        } : null,
        candidates,
        checkpoint: active.active.checkpoint ?? null,
        note: '仅为窗口内语义最相似的摘要块，不保证属于同一事情线；按 seq 回读原文。',
      });
    },
  };
}

export function apply(ctx, config = {}) {
  const home = config.home ?? config.continuityHome ?? continuityHome();
  const tool = createMemoryRelatedTool({
    resolveRoot: ({ sessionId }) => path.join(turnPingRoot({ home, sessionId }), 'fullseed'),
  });
  ctx.effect(() => ctx.tools.register(tool));
  return tool;
}

export const name = 'memory-related-tool';
export const inject = ['tools'];
