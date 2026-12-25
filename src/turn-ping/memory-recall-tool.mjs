import { turnPingBeforeAnswer } from './registry.mjs';
import { citationRecall } from '../citation/registry.mjs';
import { continuityToolDescription, withToolHelp } from '../tool-help.mjs';

const HELP = `主动寻找 Topic／Fact 定位层；citation state 可用时只走 citation，错误不静默回退 legacy。默认将 cosine 与 BM25 加权融合（Recall 权重默认 0.65），Fact 的词项证据包含其所属 Topic。Fact 与 Topic 在同一个顺位里排名，命中各带自己的种类。先展示最高分 1 条（须达到 Recall τ），再按分数顺位取另一个 Topic 里达到 Recall τ 的最高分 1 条（种类不限；同 Topic 的跳过，没有就不展示，不补低分），再补 [best−0.04, best] 分数带内最早与最晚各 1 条（带宽只管这两条，不要求达到 τ），最多 4 条，不足不补低分；一个 Topic 只出现一次：带宽条若与已展示的命中同属一个 Topic，就并进那条（Topic 行还有别的成员 Fact 时取代那个 Fact 命中，否则不展示），所以同一结果里没有重复的 Topic 或 Fact，也没有“同…，不重复。”的占位行；Topic 命中带成员 Facts，Fact 命中带父 Topic 与自己的原文 seq 引用，均须回读原文。已经知道准确关键词、想找它在会话原文里的其他出现位置时，用 session_log（action=grep）。开头会显示本次真实检索耗时。
参数：action=help 返回本说明；正常检索时 query 必填：用一句完整的话写出要找的关系或语义（谁、做了什么、结果怎样），不要拆成孤立关键词——关键词式 query 只有词项权重高时才可靠，整句 query 在各权重下都稳定；beforeSeq 可限制历史边界；showMatches=true 时在结果末尾附候选排名（分数、原文引用、内容摘录，调阈值时用），默认不带；citationExpand 是旧参数，保留兼容，不再改变展示；cursor 仅用于 legacy fullseed。`;

const pick = (owner) => (typeof owner?.get === 'function' ? owner.get('sessionQuery') : owner?.sessionQuery);

export function createMemoryRecallTool({ beforeAnswer = turnPingBeforeAnswer, resolveSessionQuery, citation = citationRecall } = {}) {
  const resolve = (exec) => (typeof resolveSessionQuery === 'function'
    ? resolveSessionQuery(exec)
    : pick(exec?.agent?.ctx) ?? pick(exec?.agent));
  return {
    name: 'memory_recall',
    help: HELP,
    description: continuityToolDescription(HELP),
    parameters: withToolHelp({
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: 'The memory, topic, decision, or event you want to recall.' },
        cursor: { type: 'string', description: 'Optional legacy-fullseed next-page cursor returned by the same query and index; rejected in citation mode.' },
        beforeSeq: { type: 'integer', description: 'Optional historical upper bound; only memory ending strictly before this seq is searched.' },
        showMatches: { type: 'boolean', description: 'Diagnostics only: when true, append the ranked candidate list (score, cosine, bm25, raw references, text excerpt; at most 10 rows) after the hits. Off by default.' },
        citationExpand: { type: 'integer', enum: [1, 3], description: 'Legacy input kept for compatibility. The four-slot presentation no longer depends on it; it does not change what is displayed.' },
      },
      required: ['query'],
    }),
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value ?? '') }] },
    timeoutMs: 30_000,
    isConcurrencySafe: () => false,
    async execute(args = {}, exec = {}) {
      if (args.action === 'help') return HELP;
      const query = String(args.query ?? '').trim();
      if (!query) throw new Error('memory_recall: query required');
      if (query.length > 4000) throw new Error('memory_recall: query exceeds 4000 chars');
      const cursor = String(args.cursor ?? '').trim() || null;
      const beforeSeq = args.beforeSeq ?? null;
      const sessionId = exec?.agent?.session?.id;
      if (!sessionId) throw new Error('memory_recall: no current session');
      const service = resolve(exec);
      if (!service || typeof service.readSession !== 'function') throw new Error('memory_recall: sessionQuery unavailable');
      // rc.4 seq is the exclusive end of the live log. Citation recall only
      // needs its cutoff, even if another event arrives while embedding.
      const session = exec.agent.session;
      const end = session.seq;
      const live = typeof session.readEvents === 'function' && Number.isSafeInteger(end) && end >= 0;
      const snapshot = live ? null : await service.readSession(String(sessionId));
      const cutoff = live ? (end ? end - 1 : NaN)
        : Number(snapshot?.surface?.nodes?.at(-1) ?? snapshot?.events?.at(-1)?.seq);
      if (!Number.isInteger(cutoff)) return '[memory_recall] 没有可检索的历史边界。';
      const citationResult = await citation({
        sessionId: String(sessionId), query, cutoff, beforeSeq, expand: args.citationExpand ?? 1, showMatches: args.showMatches === true,
      }).catch(error => ({ text: `[citation-shadow] error: ${String(error?.message ?? error)}`, error: true }));
      if (citationResult !== null && citationResult !== undefined) {
        if (citationResult.error) return citationResult.text;
        if (cursor) return '[memory_recall] cursor 仅用于 legacy fullseed；citation 模式不支持该分页参数。';
        return citationResult.text || '[citation-shadow] no-selection';
      }
      // Legacy is a fallback only when no citation runtime/state exists.
      const events = live ? await session.readEvents(0, end) : snapshot?.events ?? [];
      const result = await beforeAnswer({ sessionId: String(sessionId), query, cutoff, events, cursor, beforeSeq });
      if (!result?.enabled) return '[memory_recall] 当前会话未启用记忆共振。';
      const hasHits = Boolean(result.ping?.text) && Number(result.H ?? 0) > 0;
      if (!hasHits && !result.nextCursor) return '[memory_recall] 没有回忆起可靠内容。';
      const footer = [];
      const diagnostics = result.retrieval?.prototype;
      if (diagnostics) footer.push(`[memory_recall] 全库检索：本页候选 ${diagnostics.candidateCount}／全库 ${diagnostics.totalCount ?? diagnostics.candidateCount}，相关 ${diagnostics.relevantCount}，时间探索 ${diagnostics.explorationCount}。`);
      if (result.nextCursor) footer.push(`[memory_recall] 下一页 cursor：${result.nextCursor}`);
      return [hasHits ? result.ping.text : '[memory_recall] 本页没有可靠内容，可继续下一页。', ...footer].join('\n\n');
    },
  };
}

export function apply(ctx) {
  const tool = createMemoryRecallTool({ resolveSessionQuery: (exec) => pick(exec?.agent?.ctx) ?? pick(ctx) });
  ctx.effect(() => ctx.tools.register(tool));
  return tool;
}

export const name = 'memory-recall-tool';
export const inject = ['tools'];
