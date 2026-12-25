/**
 * `session_log` — read-only retrieval tool, scoped to the Continuity preset.
 *
 * It is a plain ToolDefinition (no `defineTool` import), so the linked
 * package needs no `@deepseek-ai/dsh-tools` resolution from the workspace.
 * Current-session reads use immutable Host events. Explicit remote references
 * and older Hosts retain the replay-validated sessionQuery path.
 */
import {
  buildIndex,
  buildStats,
  eventRole,
  eventText,
  getRange,
  grepRange,
  parsePointer,
  SessionLogError,
  tailSeqs,
} from './session-log.mjs';
import { readAssetIndex, assetMarker } from './assets.mjs';
import { createSessionAssetTool, createChildAssetTool } from './asset-tool.mjs';
import { createHandoffTool } from './handoff-tool.mjs';
import { join } from 'node:path';
import { continuityState, markSessionLogTool } from './state.mjs';
import { continuityToolDescription } from './tool-help.mjs';

const HELP = `只读检索当前会话的原始记录。它搜的是会话原文本身，不是 Topic／Fact 记忆，不替代 memory_recall，也不启动重建或注入。适合已经知道准确说法的时候：人名、文件名、报错、某个词，要看它在本次会话里出现在哪里；或在 memory_recall／自动回忆给出线索、回读原文之后，找同一个词的其他出现位置。不知道该找什么，先用 memory_recall。
参数：action=help 返回本说明。
grep：query 是至少 2 个字符的字面文本（不分大小写，不是正则），只搜对话——用户说的话、助手的回复与工具调用、工具结果；运行环境快照、规则提示、记忆提示这类注入内容不搜。同一步里的命中合并成一处，每处一行：seq、角色、本地时间和片段。默认按时间先后给最早的 20 处（最多 100 处），要看最近的用 order=newest；afterSeq、beforeSeq 限定 seq 范围；roles 逗号分隔只搜某几类（user、assistant、tool-call、tool，另有可选的 gist、developer）。没显示全时末行写明剩下的怎么取。context=0–10 附命中前后各 N 条对话的一行预览（跳过内部事件）；先用 0 看位置，再用 get 读完整事件。
get：按 seq 读单个事件，或用 start、end 读闭区间；范围正好等于一次折叠时，按那次折叠实际覆盖的消息返回；context=0–10 附相邻事件。
index：列出本会话的折叠记录（最新在前）及各自覆盖的 seq 范围。stats：当前上下文各类内容的 token 占比（scope=raw 时按整个会话估算）。
session 默认当前会话，也可传 log:<id>#seq=A-B 指针。`;

export const name = 'dsh-continuity/session-log-tool';
export const inject = ['tools', 'sessionQuery', 'tokenMeter'];

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['help', 'index', 'get', 'grep', 'stats'],
      description: 'index = list gist ranges; get = read seq or start-end; grep = literal text search; stats = per-block context share.',
    },
    scope: {
      type: 'string',
      enum: ['surface', 'raw'],
      description: 'stats: surface (default, current context via tokenMeter) or raw (whole historical log, chars/4 estimate).',
    },
    session: {
      type: 'string',
      description: 'Session id, or a gist pointer `log:<id>#seq=A-B`. Default: the current session.',
    },
    seq: {
      type: 'integer',
      description: 'get: one event seq.',
    },
    start: {
      type: 'integer',
      description: 'get: inclusive start event seq (pair with end; a gist pointer fills both).',
    },
    end: {
      type: 'integer',
      description: 'get: inclusive end event seq.',
    },
    query: {
      type: 'string',
      description: 'grep: literal, case-insensitive text. At least 2 characters.',
    },
    limit: {
      type: 'integer',
      description: 'Maximum gists/events/grep places to return (default 20, max 100; gists newest first, grep places oldest first unless order=newest).',
    },
    context: {
      type: 'integer',
      description: 'get seq / grep place: neighboring conversational events before and after (default 0, max 10; grep skips bookkeeping events).',
    },
    order: {
      type: 'string',
      enum: ['oldest', 'newest'],
      description: 'grep: oldest (default) lists the earliest places first; newest lists the latest places first.',
    },
    afterSeq: {
      type: 'integer',
      description: 'grep: only hits with a seq greater than this (page forward from the last seq shown).',
    },
    beforeSeq: {
      type: 'integer',
      description: 'grep: only hits with a seq lower than this (page backward from the first seq shown).',
    },
    roles: {
      type: 'string',
      description: 'grep: comma-separated event kinds to search — user, assistant, tool-call, tool (all four by default), gist, developer.',
    },
  },
  required: ['action'],
};

async function logSnapshot(sessionQuery, live, id) {
  if (live?.id === id && typeof live.readEvents === 'function') {
    return { events: await live.readEvents() };
  }
  return sessionQuery.readSession(id);
}

/**
 * Format stats for the live surface or the raw historical log. Surface mode
 * uses the host token meter; raw mode is an explicit chars/4 estimate.
 */
async function statsText({ liveSession, sessionId, scope, sessionQuery, tokenMeter }) {
  const live = liveSession !== null && liveSession !== undefined
    && String(liveSession.id) === String(sessionId);
  if (scope === 'surface' && live) {
    const events = [];
    for (const seq of liveSession.surface?.nodes ?? []) {
      const event = liveSession.eventAt(seq);
      if (event !== undefined) events.push(event);
    }
    let measurement = null;
    try {
      measurement = tokenMeter?.measure?.(liveSession) ?? null;
    } catch {
      measurement = null;
    }
    const tokensBySeq = new Map();
    for (const node of measurement?.nodes ?? []) {
      if (node?.seq !== undefined) tokensBySeq.set(Number(node.seq), Number(node.tokens));
    }
    const stats = buildStats(events, { tokensBySeq });
    const surfaceTokens = Number.isFinite(measurement?.surfaceTokens)
      ? measurement.surfaceTokens
      : stats.totalTokens;
    const totalTokens = Number.isFinite(measurement?.totalTokens)
      ? measurement.totalTokens
      : surfaceTokens;
    const baseline = Math.max(0, totalTokens - surfaceTokens);
    const source = tokensBySeq.size > 0 ? 'tokenMeter' : 'chars4 estimate';

    const header = typeof liveSession.requestHeader === 'function' ? liveSession.requestHeader() : null;
    const tools = Array.isArray(header?.tools) ? header.tools : [];
    const toolSchemaChars = tools.length > 0 ? JSON.stringify(tools).length : 0;

    const lines = [
      `session_log stats · session=${sessionId} · scope=surface · source=${source}`,
      `events=${events.length} surfaceTokens=${Math.round(surfaceTokens)} baseline=${Math.round(baseline)} totalTokens=${Math.round(totalTokens)}`,
    ];
    const denom = stats.totalTokens > 0 ? stats.totalTokens : 1;
    for (const row of stats.rows) {
      if (row.chars <= 0) continue;
      const share = (100 * row.tokens / denom).toFixed(1);
      lines.push(`${row.category.padEnd(14)} count=${String(row.count).padEnd(5)} chars=${String(row.chars).padEnd(9)} tokens=${String(Math.round(row.tokens)).padEnd(8)} share=${share}%`);
    }
    if (tools.length > 0) {
      lines.push(`tools_schema   count=${String(tools.length).padEnd(5)} chars=${String(toolSchemaChars).padEnd(9)} ~tokens=${Math.ceil(toolSchemaChars / 4)} (baseline)`);
    }

    const policy = continuityState.engine?.policy;
    const context = continuityState.context;
    const windowTokens = context?.sessionId === String(sessionId) ? context.windowTokens : null;
    const protect = Number.isFinite(policy?.protect) ? policy.protect : null;
    const tailBudget = Number.isFinite(windowTokens) && protect !== null
      ? Math.round(windowTokens * protect)
      : null;
    if (tailBudget !== null && tokensBySeq.size > 0) {
      const tail = tailSeqs(liveSession.surface.nodes, tokensBySeq, tailBudget);
      const tailEvents = events.filter((event) => tail.has(event.seq));
      const tailStats = buildStats(tailEvents, { tokensBySeq });
      const tailDenom = tailStats.totalTokens > 0 ? tailStats.totalTokens : 1;
      lines.push(`tail · protect=${(protect * 100).toFixed(0)}% × W=${windowTokens} = ${tailBudget} tokens · events=${tailEvents.length}`);
      for (const row of tailStats.rows) {
        if (row.chars <= 0) continue;
        const share = (100 * row.tokens / tailDenom).toFixed(1);
        lines.push(`  ${row.category.padEnd(12)} tokens=${String(Math.round(row.tokens)).padEnd(8)} share=${share}%`);
      }
    }
    return lines.join('\n');
  }

  let snapshot;
  try {
    snapshot = await logSnapshot(sessionQuery, liveSession, sessionId);
  } catch (error) {
    throw new Error(
      `session_log: cannot read session ${sessionId}: ${error?.message ?? error}. `
      + 'The original may be unavailable; if so, say you only remember the gist.',
    );
  }
  const events = Array.isArray(snapshot?.events) ? snapshot.events : [];
  const stats = buildStats(events);
  const note = scope === 'surface'
    ? 'surface unavailable; raw fallback; historical; may overlap summaries; not context'
    : 'historical; may overlap summaries; not context';
  const lines = [
    `session_log stats · session=${sessionId} · scope=raw · source=chars4 estimate (${note})`,
    `events=${events.length} chars=${stats.totalChars} ~tokens=${Math.ceil(stats.totalChars / 4)}`,
  ];
  const denom = stats.totalTokens > 0 ? stats.totalTokens : 1;
  for (const row of stats.rows) {
    if (row.chars <= 0) continue;
    const share = (100 * row.tokens / denom).toFixed(1);
    lines.push(`${row.category.padEnd(14)} count=${String(row.count).padEnd(5)} chars=${String(row.chars).padEnd(9)} ~tokens=${String(Math.ceil(row.tokens)).padEnd(8)} share=${share}%`);
  }
  return lines.join('\n');
}

/**
 * Build the tool definition. Exported for tests with a fake `sessionQuery`.
 * @param {{ sessionQuery: { readSession(sessionId: unknown): Promise<{ events?: unknown[] }> }, tokenMeter?: object }} deps
 */
export function createSessionLogTool({ sessionQuery, tokenMeter }) {
  if (sessionQuery === undefined || sessionQuery === null) {
    throw new Error('session_log: sessionQuery service is required');
  }
  return {
    name: 'session_log',
    help: HELP,
    description: continuityToolDescription(HELP),
    parameters: PARAMETERS,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    timeoutMs: 20_000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const input = args !== null && typeof args === 'object' ? args : {};
      if (input.action === 'help') return HELP;
      const action = input.action;
      if (action !== 'index' && action !== 'get' && action !== 'grep' && action !== 'stats') {
        throw new Error('session_log: action must be "index", "get", "grep", or "stats".');
      }
      exec?.signal?.throwIfAborted?.();

      const pointer = input.session === undefined || input.session === null
        ? { sessionId: null, start: null, end: null }
        : parsePointer(input.session);
      const sessionId = pointer.sessionId ?? exec?.agent?.id ?? null;
      if (sessionId === null) {
        throw new Error('session_log: no session id. Pass session=<id or gist pointer>, or run from an agent.');
      }

      if (action === 'stats') {
        try {
          return await statsText({
            liveSession: exec?.agent?.session ?? null,
            sessionId,
            scope: input.scope === 'raw' ? 'raw' : 'surface',
            sessionQuery,
            tokenMeter,
          });
        } catch (error) {
          if (error instanceof SessionLogError) {
            throw new Error(`session_log stats: ${error.message}`);
          }
          throw error;
        }
      }

      let snapshot;
      try {
        snapshot = await logSnapshot(sessionQuery, exec?.agent?.session, sessionId);
      } catch (error) {
        throw new Error(
          `session_log: cannot read session ${sessionId}: ${error?.message ?? error}. `
          + 'The original may be unavailable; if so, say you only remember the gist.',
        );
      }
      exec?.signal?.throwIfAborted?.();
      const events = Array.isArray(snapshot?.events) ? snapshot.events : [];
      const start = input.start ?? pointer.start ?? undefined;
      const end = input.end ?? pointer.end ?? undefined;

      try {
        if (action === 'index') {
          const text = buildIndex({ sessionId, events, limit: input.limit }).text;
          let childRows = [];
          try {
            const home = join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh', 'continuity');
            childRows = (await readAssetIndex({ home, sessionId }))
              .filter((row) => row.owner === 'child')
              .slice(-20)
              .reverse();
          } catch { /* child assets are optional */ }
          return childRows.length === 0
            ? text
            : [text, 'child assets (use child_asset):', ...childRows.map((row) => assetMarker(row, 'child'))].join('\n');
        }
        if (action === 'get') {
          let assets = [];
          try {
            const home = join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh', 'continuity');
            assets = (await readAssetIndex({ home, sessionId }))
              .filter((row) => row.owner === 'parent');
          } catch { /* markers are optional */ }
          return getRange({
            sessionId,
            events,
            seq: input.seq,
            start,
            end,
            context: input.context,
            limit: input.limit,
            assets,
          }).text;
        }
        return grepRange({
          sessionId,
          events,
          query: input.query,
          context: input.context,
          limit: input.limit,
          order: input.order,
          afterSeq: input.afterSeq,
          beforeSeq: input.beforeSeq,
          roles: input.roles,
        }).text;
      } catch (error) {
        if (error instanceof SessionLogError) {
          throw new Error(`session_log ${action}: ${error.message}`);
        }
        throw error;
      }
    },
  };
}

/**
 * Preset-scoped plugin entry. The row lives inside the `continuity` preset, so
 * `standard` never sees the tool.
 *
 * `session_log` is registered unconditionally. From 5.0.0 to 5.1.16 it sat
 * behind the legacy ABCK switch and was therefore absent in the shipped
 * configuration, which left the preset with no keyword search over its own
 * original text (`read_seq_range` reads by seq, `memory_recall` is semantic).
 */
export function apply(ctx) {
  const tool = createSessionLogTool({ sessionQuery: ctx.sessionQuery, tokenMeter: ctx.tokenMeter });
  ctx.effect(() => {
    const dispose = ctx.tools.register(tool);
    markSessionLogTool({ name: tool.name, scope: 'continuity preset' });
    return dispose;
  });
  const assetTool = createSessionAssetTool({ sessionQuery: ctx.sessionQuery });
  ctx.effect(() => ctx.tools.register(assetTool));
  const childAssetTool = createChildAssetTool({ sessionQuery: ctx.sessionQuery });
  ctx.effect(() => ctx.tools.register(childAssetTool));
  const handoffTool = createHandoffTool();
  ctx.effect(() => ctx.tools.register(handoffTool));
}
