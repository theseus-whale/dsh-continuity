import { continuityToolDescription } from '../tool-help.mjs';

export const MEMORY_REBUILD_TOOL_TIMEOUT_MS = 900_000;

const HELP = `让 Host 从当前 session 已完成折及其原始自然轮生成 Topic／Fact；调用方 LLM 不逐折写摘要。仅在记忆格式升级后做一次全量重建，不作为例行维护；完整验证后启用独立 citation state，不替换 legacy fullseed base。
参数：action=help 返回本说明；probe 只运行生产生成器（使用与生产一致的 maxAttempts 重试，不写状态），同步等待单折全流程，默认内部超时预算 600000ms，可在 overlay 的 citationShadow.probeTimeoutMs 调整，工具整体协作超时上限 900000ms（15 分钟），超时或取消会中止底层模型流；start 创建一次后台任务，返回后用同一 jobId 调 status；status 查询进度；cancel 请求取消并保留 staging；resume 续跑未完成的任务（已完成的任务只返回状态，不重跑；staging 连续前缀缓存命中时直接复用）；catchup 把当前 session 里已有压实摘要、但 citation state 缺的折补上，只用摘要原文和本地 embedding，不调 provider、不改已有折。生产操作不要传 snapshotPath 或 promptOverride 等实验参数。`;

let activeService = null;
let unavailableReason = { code: 'host-rebuild-not-ready', message: 'turn-ping Host installation has not completed' };
export function setHostRebuildService(service) {
  activeService = service;
  if (service) unavailableReason = null;
  return service;
}
export function setHostRebuildUnavailable(reason = {}) {
  activeService = null;
  unavailableReason = {
    code: String(reason.code ?? 'host-rebuild-unavailable'),
    message: String(reason.message ?? 'turn-ping Host installation did not complete'),
  };
}
export function getHostRebuildService() { return activeService; }

export function createMemoryRebuildTool({ resolveService = () => activeService, resolveUnavailableReason = () => unavailableReason } = {}) {
  return {
    name: 'memory_rebuild',
    help: HELP,
    description: continuityToolDescription(HELP),
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['help', 'start', 'status', 'cancel', 'resume', 'catchup', 'probe'], description: 'help returns usage without side effects; probe one summary without writes; start/resume a full job; catchup adds folds for stored compaction summaries that citation state lacks; query progress; or cancel shadow work.' },
        jobId: { type: 'string', description: 'Optional job ID for status/cancel/resume; defaults to the latest job for this session.' },
        foldId: { type: 'string', description: 'Optional fold ID for an isolated probe; omitted probes use the first fold.' },
        snapshotPath: { type: 'string', description: 'Optional verified snapshot JSON for an isolated read-only guideline experiment.' },
        promptOverride: { type: 'string', description: 'Optional complete system prompt for an isolated experiment; production prompts remain unchanged.' },
      },
      required: ['action'],
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value ?? '') }] },
    timeoutMs: MEMORY_REBUILD_TOOL_TIMEOUT_MS,
    isConcurrencySafe: () => false,
    async execute(args = {}, exec = {}) {
      if (args.action === 'help') return HELP;
      const sessionId = exec?.agent?.session?.id;
      if (!sessionId) throw new Error('memory_rebuild: no current session');
      const service = resolveService(exec);
      if (!service) {
        const reason = resolveUnavailableReason(exec);
        const detail = `${String(reason?.code ?? 'host-rebuild-unavailable')}: ${String(reason?.message ?? 'turn-ping Host installation did not complete')}`;
        throw new Error(`memory_rebuild: Host rebuild service unavailable; ${detail}; check the panel recent error and ~/.dsh/continuity/gate-errors.jsonl`);
      }
      const action = String(args.action ?? 'start');
      const jobId = typeof args.jobId === 'string' && args.jobId ? args.jobId : null;
      let result;
      // start/resume are background jobs: never bind their lifetime to this tool call's signal.
      if (action === 'start') result = await service.start(String(sessionId));
      else if (action === 'resume') result = await service.start(String(sessionId), { resume: true, jobId });
      else if (action === 'probe') result = await service.probe(String(sessionId), {
        foldId: typeof args.foldId === 'string' && args.foldId ? args.foldId : null,
        snapshotPath: typeof args.snapshotPath === 'string' && args.snapshotPath ? args.snapshotPath : null,
        promptOverride: typeof args.promptOverride === 'string' && args.promptOverride ? args.promptOverride : null,
        ...(exec?.signal ? { signal: exec.signal } : {}),
      });
      else if (action === 'catchup') {
        if (typeof service.catchup !== 'function') throw new Error('memory_rebuild: catchup applies to the citation shadow only (citationShadow.enabled)');
        result = await service.catchup(String(sessionId));
      }
      else if (action === 'status') result = await service.status(String(sessionId), jobId);
      else if (action === 'cancel') result = await service.cancel(String(sessionId), jobId);
      else throw new Error(`memory_rebuild: unknown action ${action}`);
      return JSON.stringify({ ...result, note: action === 'start' || action === 'resume' ? 'Host 后台重建已受理；调用方不需要也不应当逐条编写摘要。' : undefined });
    },
  };
}

export function apply(ctx) {
  const tool = createMemoryRebuildTool();
  ctx.effect(() => ctx.tools.register(tool));
  return tool;
}
export const name = 'memory-rebuild-tool';
export const inject = ['tools'];
