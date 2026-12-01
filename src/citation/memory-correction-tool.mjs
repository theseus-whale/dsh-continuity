import { citationCorrection } from './registry.mjs';
import { continuityToolDescription, withToolHelp } from '../tool-help.mjs';

const HELP = `只修正一条仍然有效的 Fact，不负责删除或遗忘。回读证据后提供完整替换文本；保留 unitId 与 Topic 归属，分别记录声明／程序对齐证据并重算向量。已遗忘 Fact 不能借 correction 隐式恢复。
参数：action=help 返回本说明；正常修正时 unitId（完整 bu-*）、text 与 turnIds（该折内已回读轮次）必填。运行中的 rebuild 会拒绝写入。不想记起请改用 memory_forget；已遗忘内容用 memory_restore。`;

export function createMemoryCorrectionTool({ citation = citationCorrection } = {}) {
  return {
    name: 'memory_correction',
    help: HELP,
    description: continuityToolDescription(HELP),
    parameters: withToolHelp({
      type: 'object',
      additionalProperties: false,
      properties: {
        unitId: { type: 'string', description: 'Complete existing active Fact unitId; numeric or fold-local Fact N ids are rejected.' },
        text: { type: 'string', description: 'Complete replacement Fact text, not a diff or comment.' },
        turnIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Raw natural turnIds inside this Fact\'s fold that were read before the correction.',
        },
      },
      required: ['unitId', 'text', 'turnIds'],
    }),
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value ?? '') }] },
    timeoutMs: 120_000,
    isConcurrencySafe: () => false,
    async execute(args = {}, exec = {}) {
      if (args.action === 'help') return HELP;
      const allowed = new Set(['unitId', 'text', 'turnIds']);
      const unexpected = Object.keys(args).filter(key => !allowed.has(key));
      if (unexpected.length > 0) {
        const hint = unexpected.includes('action') ? '; deletion has moved to memory_forget' : '';
        throw new Error(`memory_correction: immutable or unknown fields are not accepted: ${unexpected.join(', ')}${hint}`);
      }
      if (!String(args.text ?? '').trim()) throw new Error('memory_correction: text is required');
      const sessionId = exec?.agent?.session?.id;
      if (!sessionId) throw new Error('memory_correction: no current session');
      if (typeof citation !== 'function') throw new Error('memory_correction: citation shadow unavailable');
      const result = await citation({
        sessionId: String(sessionId), action: 'correct', unitId: args.unitId, text: args.text, turnIds: args.turnIds,
      });
      if (!result) throw new Error('memory_correction: citation shadow unavailable; legacy memory is not modified');
      return JSON.stringify(result);
    },
  };
}

export function apply(ctx) {
  const tool = createMemoryCorrectionTool();
  ctx.effect(() => ctx.tools.register(tool));
  return tool;
}

export const name = 'memory-correction-tool';
export const inject = ['tools'];
