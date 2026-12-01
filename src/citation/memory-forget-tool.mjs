import { citationForget } from './registry.mjs';
import { continuityToolDescription, withToolHelp } from '../tool-help.mjs';

const HELP = `主动软遗忘一条 Fact，或一个 Topic 及其全部成员 Facts。保留投影正文和原始会话，但设置 forgotten=true、vector=null，并从 cue、recall、Topic 成员、bundle 与 related 辅助查询中排除。rebuild 在正常生成后由 Host 映射等价项，再由程序恢复遗忘标记；映射失败或含糊不会激活该折。这不是隐私擦除。
参数：action=help 返回本说明；targetType=fact 时只传完整 unitId；targetType=topic 时只传完整 topicKey；expectedFoldId 可选作身份核验。遗忘不调用 embedder，运行中的 rebuild 会拒绝写入。`;

export function createMemoryForgetTool({ citation = citationForget } = {}) {
  return {
    name: 'memory_forget',
    help: HELP,
    description: continuityToolDescription(HELP),
    parameters: withToolHelp({
      type: 'object',
      additionalProperties: false,
      properties: {
        targetType: { type: 'string', enum: ['fact', 'topic'], description: 'fact requires unitId; topic requires topicKey and cascades to all member Facts.' },
        unitId: { type: 'string', description: 'Complete existing Fact unitId. Required only for targetType=fact.' },
        topicKey: { type: 'string', description: 'Complete existing TopicKey. Required only for targetType=topic.' },
        expectedFoldId: { type: 'string', description: 'Optional optimistic identity check; abort if the target belongs to another fold.' },
      },
      required: ['targetType'],
    }),
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value ?? '') }] },
    timeoutMs: 120_000,
    isConcurrencySafe: () => false,
    async execute(args = {}, exec = {}) {
      if (args.action === 'help') return HELP;
      const allowed = new Set(['targetType', 'unitId', 'topicKey', 'expectedFoldId']);
      const unexpected = Object.keys(args).filter(key => !allowed.has(key));
      if (unexpected.length > 0) throw new Error(`memory_forget: unknown fields are not accepted: ${unexpected.join(', ')}`);
      if (args.targetType === 'fact') {
        if (!args.unitId) throw new Error('memory_forget: unitId is required for targetType=fact');
        if (args.topicKey !== undefined) throw new Error('memory_forget: topicKey must be omitted for targetType=fact');
      } else if (args.targetType === 'topic') {
        if (!args.topicKey) throw new Error('memory_forget: topicKey is required for targetType=topic');
        if (args.unitId !== undefined) throw new Error('memory_forget: unitId must be omitted for targetType=topic');
      } else {
        throw new Error('memory_forget: targetType must be fact or topic');
      }
      const sessionId = exec?.agent?.session?.id;
      if (!sessionId) throw new Error('memory_forget: no current session');
      if (typeof citation !== 'function') throw new Error('memory_forget: citation shadow unavailable');
      const result = await citation({
        sessionId: String(sessionId), targetType: args.targetType, unitId: args.unitId,
        topicKey: args.topicKey, expectedFoldId: args.expectedFoldId,
      });
      if (!result) throw new Error('memory_forget: citation shadow unavailable; legacy memory is not modified');
      return JSON.stringify(result);
    },
  };
}

export function apply(ctx) {
  const tool = createMemoryForgetTool();
  ctx.effect(() => ctx.tools.register(tool));
  return tool;
}

export const name = 'memory-forget-tool';
export const inject = ['tools'];
