import fs from 'node:fs';
import path from 'node:path';
import { continuityToolDescription } from './tool-help.mjs';
import { enrollContinuitySession, readSessionAllowlist, releaseContinuitySession } from './session-enrollment.mjs';
import { readRuleCueConfig } from './rule-cue.mjs';
import { configThresholds } from './citation/settings.mjs';
import { citationFoldSessionAllowed } from './citation/generate.mjs';

const HELP = `查看 Continuity 插件对当前 session 生效的开关、阈值和白名单成员，并管理本 session 自己的白名单成员；不必也不该去读 ~/.dsh/continuity 下的配置文件（会话守卫会拦）。
参数：action=help 返回本说明；action=show 只读：返回记忆共振、citation shadow、Rule Cue、unified fold 四组开关的状态与阈值、对当前 session 是否生效、本 session 在各白名单里的成员资格，以及现在能否 enroll／release；action=enroll 把当前 session 加进记忆共振与 unified fold 两个 overlay 的 sessionIds（等同在面板上选一次 Continuity 预设），下一轮起生效；action=release 把当前 session 从这两个名单移除，本 session 的记忆检索、自动提示和折写从下一轮起停止，其他 session 不受影响。
边界：总开关、阈值、注入边界（allowLiveInjection）和 live session 名单只读，本工具不改；只改当前 session 自己的名单项，其他 session 的 id 不读也不显示，只给数量；名单里只剩本 session 时 release 被拒绝（空名单等于放行全部 session）；某个 overlay 缺失、停用或写了 autoEnroll:false 时 enroll 不执行，需要 Owner 手工编辑 overlay。`;

const ACTIONS = ['show', 'enroll', 'release'];
const strings = value => (Array.isArray(value) ? value.map(String) : []);

let source = null;
/** The plugin runtime hands over its live objects; the tool never loads configuration itself. */
export function setMemorySettingsSource(value) {
  source = typeof value === 'function' ? value : () => value ?? null;
  return value;
}
export function getMemorySettingsSource() { return typeof source === 'function' ? source() : source; }

function capabilities(allowlists) {
  const keys = ['memory', 'unifiedFold'];
  const enroll = keys
    .filter(key => allowlists[key].status !== 'enabled')
    .map(key => `${allowlists[key].overlay} overlay: ${allowlists[key].status}`);
  const listed = keys.filter(key => allowlists[key].listed === true);
  const release = listed.length === 0
    ? ['this session is not listed']
    : listed
      .filter(key => allowlists[key].sessionCount === 1)
      .map(key => `last session in the ${allowlists[key].overlay} allowlist`);
  return { enroll: enroll.length === 0, release: release.length === 0, reasons: { enroll, release } };
}

/** The switches as they apply to one session. Global state is reported; only membership is per session. */
function describe(runtime, sessionId) {
  const home = runtime.home;
  const turnPing = runtime.turnPing ?? null;
  const unifiedFold = runtime.unifiedFold ?? null;
  const citationFold = runtime.engine?.citationFoldShadow ?? null;
  const citation = turnPing?.citationShadow ?? null;
  const memoryIds = strings(turnPing?.sessionIds);
  // The two readers of the memory-resonance list disagree on an empty list, so both are reported
  // as they are: the pre-step's allowlist treats empty as every session, the memory_* tools'
  // authorization (allowedSessions) as none.
  const allowedSessions = runtime.allowedSessions;
  const liveIds = strings(citation?.liveSessionIds);
  const ruleCue = turnPing ? readRuleCueConfig(turnPing) : null;
  const ruleLiveIds = strings(ruleCue?.liveSessionIds);
  const foldScope = unifiedFold?.sessionIds ?? null;
  const allowlists = readSessionAllowlist({
    home,
    turnPingLocalConfig: runtime.turnPingLocalConfig ?? null,
    unifiedFoldLocalConfig: runtime.unifiedFoldLocalConfig ?? null,
    sessionId,
  });
  return {
    schemaVersion: 'memory-settings/v1',
    sessionId,
    memoryResonance: {
      enabled: turnPing?.enabled === true,
      mode: turnPing?.mode ?? null,
      recallAllowedForThisSession: Boolean(turnPing) && (memoryIds.length === 0 || memoryIds.includes(sessionId)),
      toolsAllowedForThisSession: Boolean(turnPing) && (allowedSessions instanceof Set ? allowedSessions.has(sessionId) : true),
      sessionScoped: memoryIds.length > 0,
      allowlistCount: memoryIds.length,
      autoRecallMode: turnPing?.autoRecall?.mode ?? null,
      liveInjectionAllowed: turnPing?.boundaries?.allowLiveInjection === true,
      hostAdapters: turnPing?.useHostAdapters === true,
      provider: typeof turnPing?.provider === 'string' && turnPing.provider ? turnPing.provider : null,
      model: typeof turnPing?.model === 'string' && turnPing.model ? turnPing.model : null,
    },
    citationShadow: {
      enabled: citation?.enabled === true,
      cueEnabled: citation ? citation.cueEnabled !== false : null,
      cueMode: citation?.cueMode ?? 'record-only',
      liveForThisSession: citation?.cueMode === 'live' && liveIds.includes(sessionId),
      liveSessionCount: liveIds.length,
      allowedForThisSession: Array.isArray(citation?.sessionIds)
        ? strings(citation.sessionIds).includes(sessionId)
        : null,
      calibration: citation?.calibration?.status ?? 'un-calibrated',
      statePresent: fs.existsSync(path.join(home, 'sessions', sessionId, 'turn-ping', 'citation-shadow', 'state.json')),
      thresholds: turnPing ? configThresholds(turnPing) : null,
    },
    ruleCue: ruleCue && {
      mode: ruleCue.mode,
      liveForThisSession: ruleCue.mode === 'live' && ruleLiveIds.includes(sessionId),
      liveSessionCount: ruleLiveIds.length,
      tau: ruleCue.tau,
      delta: ruleCue.delta,
    },
    unifiedFold: {
      enabled: Boolean(unifiedFold),
      sessionScoped: foldScope instanceof Set,
      allowedForThisSession: foldScope instanceof Set ? foldScope.has(sessionId) : Boolean(unifiedFold),
      sessionCount: foldScope instanceof Set ? foldScope.size : null,
      citationFoldEnabled: citationFold?.enabled === true,
      citationFoldAllowedForThisSession: citationFold
        ? citationFoldSessionAllowed(citationFold, unifiedFold, sessionId) : false,
    },
    allowlists,
    can: capabilities(allowlists),
    readOnly: ['global switches', 'thresholds', 'allowLiveInjection', 'liveSessionIds', 'ruleCue.liveSessionIds'],
  };
}

export function createMemorySettingsTool({ resolveSource = () => source } = {}) {
  return {
    name: 'memory_settings',
    help: HELP,
    description: continuityToolDescription(HELP),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['help', 'show', 'enroll', 'release'],
          description: 'help returns usage without side effects; show returns the switches as they apply to the current session; enroll adds the current session to both allowlists; release removes it from them.',
        },
      },
      required: ['action'],
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value ?? '') }] },
    timeoutMs: 30_000,
    isConcurrencySafe: () => false,
    async execute(args = {}, exec = {}) {
      if (args.action === 'help') return HELP;
      const unexpected = Object.keys(args).filter(key => key !== 'action');
      if (unexpected.length > 0) throw new Error(`memory_settings: unknown fields are not accepted: ${unexpected.join(', ')}`);
      const action = String(args.action ?? '');
      if (!ACTIONS.includes(action)) throw new Error(`memory_settings: action must be ${ACTIONS.join(', ')}`);
      const sessionId = exec?.agent?.session?.id;
      if (!sessionId) throw new Error('memory_settings: no current session');
      // Only the calling session is ever described or changed: no session argument exists.
      const resolved = resolveSource(exec);
      const runtime = typeof resolved === 'function' ? resolved() : resolved;
      if (!runtime?.home) throw new Error('memory_settings: plugin runtime not ready');
      const id = String(sessionId);
      if (action === 'show') return JSON.stringify(describe(runtime, id));
      const common = {
        sessionId: id, home: runtime.home,
        turnPingLocalConfig: runtime.turnPingLocalConfig ?? null,
        unifiedFoldLocalConfig: runtime.unifiedFoldLocalConfig ?? null,
        turnPing: runtime.turnPing ?? null, unifiedFold: runtime.unifiedFold ?? null,
        allowedSessions: runtime.allowedSessions ?? null,
      };
      const change = action === 'enroll' ? enrollContinuitySession(common) : releaseContinuitySession(common);
      const notes = {
        enrolled: '已加入两个白名单，下一轮起生效。',
        'already-authorized': '本 session 已在两个白名单里，没有改动。',
        'skipped-local-disabled': '未执行：有 overlay 缺失、停用或写了 autoEnroll:false（见 memory／unifiedFold），需要 Owner 手工编辑 overlay。',
        released: '已从两个白名单移除；本 session 的记忆检索、自动提示和折写从下一轮起停止，再次 enroll 可恢复。',
        'not-listed': '本 session 不在这两个白名单里，没有改动。',
      };
      return JSON.stringify({ action, ...change, settings: describe(runtime, id), note: notes[change.status] ?? null });
    },
  };
}

export function apply(ctx) {
  const tool = createMemorySettingsTool();
  ctx.effect(() => ctx.tools.register(tool));
  return tool;
}
export const name = 'memory-settings-tool';
export const inject = ['tools'];
