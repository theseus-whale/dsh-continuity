import { citationRestore } from './registry.mjs';
import { continuityToolDescription } from '../tool-help.mjs';

const HELP = `分两阶段恢复软遗忘内容：先用 query 在遗忘记录及对应正文中做 BM25 排序，只返回最高分一条；判断不是它就调整 query，是它就按 forgottenId 确认。恢复 Fact 会同时恢复父 Topic；恢复 Topic 会恢复全部成员 Facts，包括此前单独遗忘的成员。恢复后设置 forgotten=false、重算向量、失效相关 bundle，并从 forgotten.json 移除这些目标的全部历史记录，后续 rebuild 不再映射。原始会话不变，物理删除或当前投影无等价项的内容不可恢复。
参数：action=help 返回本说明；action=search 时只传 query，不调用 embedder；action=restore 时只传搜索返回的 forgottenId，会调用 embedder。运行中的 rebuild 会拒绝恢复；恢复本身不需要 rebuild。`;

export function createMemoryRestoreTool({ citation = citationRestore } = {}) {
  return {
    name: 'memory_restore',
    help: HELP,
    description: continuityToolDescription(HELP),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['help', 'search', 'restore'], description: 'help returns usage without side effects; search requires query; restore requires the forgottenId returned by the selected search candidate.' },
        query: { type: 'string', description: 'Words used to rank forgotten memory. Required only for action=search; no embedder call is made during search.' },
        forgottenId: { type: 'string', description: 'The exact candidate identifier returned by action=search. Required only for action=restore.' },
      },
      required: ['action'],
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value ?? '') }] },
    timeoutMs: 120_000,
    isConcurrencySafe: () => false,
    async execute(args = {}, exec = {}) {
      if (args.action === 'help') return HELP;
      const allowed = new Set(['action', 'query', 'forgottenId']);
      const unexpected = Object.keys(args).filter(key => !allowed.has(key));
      if (unexpected.length > 0) throw new Error(`memory_restore: unknown fields are not accepted: ${unexpected.join(', ')}`);
      if (args.action === 'search') {
        if (!String(args.query ?? '').trim()) throw new Error('memory_restore: query is required for action=search');
        if (args.forgottenId !== undefined) throw new Error('memory_restore: forgottenId must be omitted for action=search');
      } else if (args.action === 'restore') {
        if (!String(args.forgottenId ?? '').trim()) throw new Error('memory_restore: forgottenId is required for action=restore');
        if (args.query !== undefined) throw new Error('memory_restore: query must be omitted for action=restore');
      } else {
        throw new Error('memory_restore: action must be search or restore');
      }
      const sessionId = exec?.agent?.session?.id;
      if (!sessionId) throw new Error('memory_restore: no current session');
      if (typeof citation !== 'function') throw new Error('memory_restore: citation shadow unavailable');
      const result = await citation({
        sessionId: String(sessionId), action: args.action, query: args.query, forgottenId: args.forgottenId,
      });
      if (!result) throw new Error('memory_restore: citation shadow unavailable; legacy memory is not modified');
      return JSON.stringify(result);
    },
  };
}

export function apply(ctx) {
  const tool = createMemoryRestoreTool();
  ctx.effect(() => ctx.tools.register(tool));
  return tool;
}

export const name = 'memory-restore-tool';
export const inject = ['tools'];
