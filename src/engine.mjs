/**
 * dsh-continuity — band-controlled compaction engine.
 *
 * Extends the shipped `BasicCompactionEngine` so the durable replacement
 * transaction, balancing rules, overwrite detection, and manual `/compact`
 * path stay inherited. This subclass changes only three things:
 *
 *   1. `compactIfNeeded` — a band controller chooses a *small* oldest range
 *      (`measure` + `planFold` + `oldestRange`) instead of the base
 *      threshold-and-cliff cut; overflow still delegates to the base.
 *   2. `oldestRange` — walk the session surface from the oldest non-system
 *      node, stop at the pass budget or the protected tail, and move the end
 *      back to a tool-pairing-balanced cut.
 *   3. `summarize` — prepend the provenance header for the selected range, so
 *      the replacement checkpoint says which stretch it is a gist of.
 *
 * The base class is resolved from the Host's own package installation when
 * possible (Electron `app.asar`), because `Service` registration and the
 * compaction service must come from the same Cordis generation. A plain
 * `@deepseek-ai/*` import is the portable fallback.
 *
 * The module deliberately has no static DSH imports: a failed base import is
 * reported by the panel instead of preventing the Host row from loading.
 */
import { join } from 'node:path';
import { appendFileSync } from 'node:fs';
import { readSkillsIndex, skillsForKeywords, buildSkillsBlock } from './skills.mjs';
import { needsSkillInjection } from './inject-policy.mjs';
import {
  planRulesLifecycle,
  rulesCarrierMetadata,
  rulesCarrierSignature,
} from './rules-lifecycle.mjs';
import { scheduleSessionBackup } from './backup.mjs';
import { latestUserTurnFromSession } from './user-turn.mjs';

import { pathToFileURL } from 'node:url';
import { eventText } from './session-log.mjs';
import { assetMarker, writeAsset } from './assets.mjs';
import { planFold, resolvePolicy, calibrateProtect } from './policy.mjs';
import { annotateSummary, gistHeader, SYSTEM_CONVENTION } from './provenance.mjs';
import { selectOldestRange } from './range.mjs';
import { contextMessage, latestTurnStartSeq, rulesCarrierText, summarizeRules } from './context-carrier.mjs';
import { readRules, readHabits } from './rules-store.mjs';
import { continuityHome, recordFold } from './folds-store.mjs';
import { turnPingOnFold } from './turn-ping/registry.mjs';
import { alignUnifiedFoldEnd, createUnifiedFoldBatch, recoverUnifiedPending } from './fold/unified-fold.mjs';
import { resolveUnifiedFoldConfig, overlayProviderId } from './fold/unified-config.mjs';
import { hasProtectedSystemHead } from './session-format-guard.mjs';
import { createUnifiedIndexAdapter } from './fold/index-adapter.mjs';
import { buildTurnsFromEvents as buildUnifiedTurns } from './turn-ping/host.mjs';
import { createTurnPingStorage, turnPingRoot } from './turn-ping/storage.mjs';
import { createLlmSummaryProvider, createBgeEmbedder } from './turn-ping/host-adapters.mjs';
import { createFullseedLlmProvider } from './fullseed/llm-adapter.mjs';
import { readConfig as readTurnPingConfig } from './turn-ping/config.mjs';
import { observeCitationFoldSummary } from './citation/observe.mjs';
import { appendCitationFoldObservation } from './citation/store.mjs';
import { buildCitationRangePlan } from './citation/fold.mjs';
import { citationFoldSessionAllowed } from './citation/generate.mjs';
import { generateTopicCitationSummary } from './citation/topic-steps.mjs';
import {
  activeCallIds,
  activePinSeqs,
  compressionBudget,
  eventContentBlocks,
  handleNonTextToolResult,
  isImageToolResult,
  nonTextInfo,
  oldestPinIndex,
  pauseActiveToolResult,
  previewSummaryInput,
  previewToolResultEvent,
  targetFractionFor,
  toolCallMap,
} from './tool-preview.mjs';
import {
  continuityState,
  markEngine,
  recordContext,
  recordError,
  recordPass,
  recordPreview,
} from './state.mjs';

/** Normalize a base result's shadowed span; the inherited engine can return reversed ends. */
function shadowedSpan(result) {
  const raw = result?.shadowedRange;
  const a = Number(raw?.start);
  const b = Number(raw?.end);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

/** One line the model can read after a cut, derived from the same pass record. */
function passReceiptLine(pass) {
  const n = (value) => Number.isFinite(value) ? Math.round(value).toLocaleString('en-US') : '?';
  const range = pass.start === undefined || pass.end === undefined
    ? 'seq ?'
    : `seq ${pass.start}\u2013${pass.end}`;
  const window = Number.isFinite(pass.windowTokens) ? ` \u00b7 window ${n(pass.windowTokens)}` : '';
  const policy = pass.protectBinds === true
    ? ` \u00b7 protectBinds \u00b7 ${pass.protectSource ?? 'default'} protect ${Number.isFinite(pass.protectEffective) ? pass.protectEffective.toFixed(3) : '?'} \u00b7 preBaseline ${n(pass.preBaselineTokens)} \u00b7 floor ${n(pass.floorTokens)} \u2265 low ${n(pass.lowTargetTokens)} \u00b7 after ${n(pass.afterTokens)}`
      + (Number.isFinite(pass.protectSuggested) ? ` \u00b7 suggest protect \u2264 ${pass.protectSuggested.toFixed(3)}` : '')
      + (pass.lowUnreachable && Number.isFinite(pass.lowMinTokens) ? ` \u00b7 low must be \u2265 ${n(pass.lowMinTokens)}` : '')
      + (pass.driftReported ? ` \u00b7 baseline drifted from ${n(pass.protectB0)}` : '')
    : '';
  const drift = pass.driftReported
    ? ` \u00b7 drift ${Number.isFinite(pass.driftDelta) ? pass.driftDelta.toFixed(3) : '?'} \u00b7 suggested protect \u2264 ${Number.isFinite(pass.protectSuggested) ? pass.protectSuggested.toFixed(3) : '?'}`
      + (Number.isFinite(pass.lowMinTokens) ? ` \u00b7 low must be \u2265 ${n(pass.lowMinTokens)}` : '')
    : '';
  return `[continuity:fold] ${range} \u00b7 ${pass.count ?? '?'} \u6761 \u00b7 ${n(pass.tokens)} tokens \u00b7 reason=${pass.reason ?? '?'} \u00b7 \u538b\u524d ${n(pass.estTokens)} \u2192 \u538b\u540e ${n(pass.afterTokens)}${window}${policy}${drift}`;
}

/** Append the receipt as a user-role line; never let diagnostics block the pass. */
function appendPassReceipt(agent, pass) {
  try {
    agent?.session?.append?.('user/message', contextMessage(passReceiptLine(pass)), { surfaceOp: 'append' });
  } catch (error) {
    try { recordError(error?.message ?? String(error), 'pass-receipt'); } catch { /* ignore */ }
  }
}


/** One standing convention, mounted once in the preset's system-prompt layer. */
const SECTION_NAME = 'continuity:provenance';

/** After the tool sections (5000–9000) and before structured output (9900). */
const SECTION_ORDER = 9500;

/**
 * Import a DSH package, preferring the running Host's own copy.
 *
 * `process.resourcesPath` exists in the Electron desktop shell, whose dsh
 * runtime lives under `resources/app.asar/dsh`. The bare specifier fallback
 * serves CLI profiles and tests.
 */
async function importHostPackage(name) {
  const candidates = [];
  const resources = process.resourcesPath;
  if (typeof resources === 'string' && resources.length > 0) {
    candidates.push(pathToFileURL(join(
      resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', name, 'lib', 'index.js',
    )).href);
    candidates.push(pathToFileURL(join(
      resources, 'app.asar', 'node_modules', '@deepseek-ai', name, 'lib', 'index.js',
    )).href);
  }
  candidates.push(`@deepseek-ai/${name}`);

  const failures = [];
  for (const candidate of candidates) {
    try {
      return { module: await import(candidate), source: candidate };
    } catch (error) {
      failures.push(`${candidate} (${error?.message ?? error})`);
    }
  }
  throw new Error(`dsh-continuity: cannot load @deepseek-ai/${name}; tried: ${failures.join(' | ')}`);
}

const basicImport = await importHostPackage('dsh-compaction-basic');
const compactionImport = await importHostPackage('dsh-compaction');

const BaseEngine = basicImport.module.BasicCompactionEngine ?? basicImport.module.default;
const toolPairingBalancedBefore = compactionImport.module.toolPairingBalancedBefore;
const toolPairingBalancedAfter = compactionImport.module.toolPairingBalancedAfter;

if (typeof BaseEngine !== 'function') {
  throw new Error('dsh-continuity: @deepseek-ai/dsh-compaction-basic exported no BasicCompactionEngine');
}
if (typeof toolPairingBalancedBefore !== 'function' || typeof toolPairingBalancedAfter !== 'function') {
  throw new Error('dsh-continuity: @deepseek-ai/dsh-compaction exported no tool-pairing predicates');
}

/** @typedef {{ session: object, options?: { provider?: string, model?: string } }} AgentContext */

const RULES_FULL_MARKERS = ['[规矩·rules.md 全文]', '[习惯·habits.md 全文]'];

/** Find surface messages that carry the full rules/habits block. */
function findRulesCarrierSeqs(session) {
  const nodes = Array.isArray(session?.surface?.nodes) ? session.surface.nodes : [];
  const found = [];
  for (const seq of nodes) {
    let event;
    try { event = session.eventAt?.(seq); } catch { continue; }
    if (event?.type !== 'user/message') continue;
    let text = '';
    try { text = eventText(event).trimStart(); } catch { continue; }
    if (RULES_FULL_MARKERS.some((marker) => text.startsWith(marker) || text.includes(`\n${marker}`))) {
      found.push(seq);
    }
  }
  return found.sort((left, right) => left - right);
}

/** A retired duplicate is replaced with an empty snapshot; history keeps the event. */
function retireRulesCarrier(session, seq) {
  if (!session || typeof session.append !== 'function') throw new Error('rules carrier retire: session.append unavailable');
  return session.append('user/message', contextMessage(''), {
    surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
    sourceEventSeqs: [seq],
  });
}

/** Diagnostic line for the silent exits of the per-step context injection (why a step appended nothing). */
function logInjectDiag(reason, detail = {}) {
  try {
    appendFileSync(join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh', 'continuity', 'inject-log.jsonl'),
      JSON.stringify({ at: Date.now(), reason, ...detail }) + '\n', 'utf8');
  } catch { /* diagnostics must not block */ }
}

export class ContinuityEngine extends BaseEngine {
  static inject = Array.isArray(BaseEngine.inject)
    ? [...BaseEngine.inject]
    : ['llm', 'tokenMeter', 'sessions'];

  /**
   * @param {import('@deepseek-ai/cordis').Context} ctx
   * @param {{ policy?: object, provenance?: object, compactionBasic?: object }} [config]
   */
  constructor(ctx, config = {}) {
    super(ctx, config.compactionBasic ?? {});
    this.continuity = resolvePolicy(config.policy ?? {});
    this.protectCalibrationEnabled = config.protectCalibration !== false;
    const provenance = config.provenance ?? {};
    this.provenance = {
      header: provenance.header !== false,
      standingConvention: provenance.standingConvention !== false,
    };
    const injection = config.injection ?? {};
    this.injection = { enabled: injection.enabled !== false };
    /** Header for the next summarize() call, keyed by agent (concurrent sessions are independent). */
    this.headers = new WeakMap();
    /** Last measurement per agent, reused by oldestRange(). */
    this.measured = new WeakMap();
    /** First-band-high calibration per agent; frozen for the session. */
    this.protectCalibration = new WeakMap();
    this.protectDriftWarned = new WeakSet();
    /** Resolved model metadata, cached per provider/model. */
    this.modelInfo = new Map();
    this.warned = new Set();
    /** Unified fold: same transaction stages turns, then commits index/context. */
    this.unifiedFold = resolveUnifiedFoldConfig(config.unifiedFold, { home: config.unifiedFold?.home ?? continuityHome() });
    this.unifiedBatches = new WeakMap();
    this.unifiedCommitted = new WeakMap();
    if (this.unifiedFold) {
      const llm = typeof ctx.get === 'function' ? ctx.get('llm') : null;
      const uf = this.unifiedFold;
      this.unifiedProvider = typeof uf.provider === 'function'
        ? uf.provider
        : createLlmSummaryProvider({ llm, provider: overlayProviderId(uf), model: uf.model ?? 'deepseek-flash' });
      this.unifiedEmbedder = typeof uf.embedder === 'function'
        ? uf.embedder
        : createBgeEmbedder({ model: uf.embeddingModel ?? './models/Xenova/bge-small-zh-v1.5' });
      this.unifiedConfig = readTurnPingConfig({ ...(uf.turnPing ?? {}), enabled: true, mode: 'opt-in', boundaries: { ...(uf.turnPing?.boundaries ?? {}), allowDefaultEnable: true } });
      this.unifiedHome = uf.home ?? continuityHome();
    }
    this.citationFoldShadow = config.citationFoldShadow ?? this.unifiedFold?.citationShadow ?? null;
    this.citationFoldHome = this.citationFoldShadow?.home ?? this.unifiedHome ?? continuityHome();
    this.citationFoldInputs = new WeakMap();
    this.citationFoldProjections = new WeakMap();
    if (this.citationFoldShadow?.enabled === true) {
      const settings = this.citationFoldShadow;
      const llm = typeof ctx.get === 'function' ? ctx.get('llm') : null;
      this.citationFoldEmbedder = typeof settings.embedder === 'function'
        ? settings.embedder
        : this.unifiedEmbedder ?? createBgeEmbedder({ model: settings.embeddingModel ?? './models/Xenova/bge-small-zh-v1.5' });
      this.citationFoldProvider = typeof settings.provider === 'function'
        ? settings.provider
        : createFullseedLlmProvider({
          llm,
          provider: overlayProviderId(settings, overlayProviderId(this.unifiedFold ?? null)),
          model: settings.model ?? this.unifiedFold?.model ?? 'deepseek-flash',
          maxTokens: settings.maxTokens ?? 4096,
        });
    }
    /** Last turn whose context carrier was injected, keyed by agent. */
    this.contextInjectTurn = new WeakMap();
    /** Last skill set injected into a turn, keyed by agent. */
    this.skillInjectKey = new WeakMap();
    /** seq of the message that carried the skill body, so we can tell if it survived compaction. */
    this.skillMsgSeq = new WeakMap();
    /** seq of the message that carried the full rules text. */
    this.rulesMsgSeq = new WeakMap();
    /** Hash of the rules text last injected, so edits force a fresh full copy. */
    this.rulesSignature = new WeakMap();
    /** habits.md shares the same carrier as rules; separate hashes for change detection. */
    this.habitsMsgSeq = new WeakMap();
    this.habitsSignature = new WeakMap();
    /** Last header signature + seq, so unchanged turns reuse the message already in surface. */
    this.headerState = new WeakMap();
    /** Rules-size warning is emitted once per size signature. */
    this.rulesSizeShown = new WeakMap();
    /** 分叉闸：工具回执指纹 / 连续无新信息轮数 / 上次提醒值。 */
    this.infoHashes = new Set();
    this.infoCursor = 0;
    this.infoInit = false;
    this.stallTurns = 0;
    this.stallShownAt = 0;

    if (this.provenance.standingConvention) this.mountConvention();

    const resolved = this.config ?? {};
    markEngine({
      instance: this,
      policy: this.continuity,
      provenance: this.provenance,
      compactionBasic: {
        thresholdRatio: resolved.thresholdRatio,
        retainRatio: resolved.retainRatio,
        retainTokens: resolved.retainTokens,
        headroomTokens: resolved.headroomTokens,
        maxTokens: resolved.maxTokens,
        auto: resolved.auto,
      },
      base: {
        package: basicImport.source,
        pairing: compactionImport.source,
        standingConvention: this.provenance.standingConvention ? 'pending' : 'disabled',
      },
    });
  }

  /** Register SYSTEM_CONVENTION once, in this engine's (preset) scope. */
  mountConvention() {
    const register = (scoped) => {
      scoped.systemPrompt.section({
        name: SECTION_NAME,
        order: SECTION_ORDER,
        text: SYSTEM_CONVENTION,
        interpolate: false,
      });
      const engine = continuityState.engine;
      if (engine !== null) engine.base.standingConvention = 'registered';
    };
    if (typeof this.ctx.inject === 'function') {
      this.ctx.inject(['systemPrompt'], register);
      return;
    }
    if (this.ctx.get('systemPrompt') !== undefined) register(this.ctx);
  }

  /**
   * Read the used and usable token budget for the agent's latest routed
   * request: `ctx.tokenMeter.measure(session)` for pressure and
   * `ctx.llm.resolveModelInfo(...).context.contextWindow` minus the request's
   * reserved completion tokens for capacity.
   *
   * @param {AgentContext} agent
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ estTokens: number, windowTokens: number, contextWindow: number|null, reservedTokens: number, surfaceTokens: number, provider: string, model: string, measurement: object }>}
   */
  async measure(agent, signal) {
    const session = agent.session;
    const measurement = this.ctx.tokenMeter.measure(session);
    const header = session.requestHeader();
    const headerConfig = header?.config;
    const fallback = agent.options ?? {};
    const provider = headerConfig?.provider || fallback.provider || '';
    const model = headerConfig?.model || fallback.model || '';

    let contextWindow = null;
    let defaultMaxTokens = null;
    if (provider.length > 0 && model.length > 0) {
      try {
        const info = await this.modelInfoFor(provider, model);
        contextWindow = Number.isInteger(info?.context?.contextWindow) ? info.context.contextWindow : null;
        defaultMaxTokens = Number.isInteger(info?.defaultMaxTokens) ? info.defaultMaxTokens : null;
      } catch (error) {
        this.warnOnce(
          `model-info:${provider}/${model}`,
          `dsh-continuity: cannot resolve ${provider}/${model}: ${error?.message ?? error}`,
        );
      }
    }

    const reservedTokens = Number.isInteger(headerConfig?.maxTokens)
      ? headerConfig.maxTokens
      : (defaultMaxTokens ?? 0);
    const windowTokens = contextWindow === null ? 0 : Math.max(0, contextWindow - reservedTokens);
    const surfaceNodes = Array.isArray(measurement.nodes) ? measurement.nodes : [];
    const nodeCount = surfaceNodes.length;
    const nodeTokenSum = surfaceNodes.reduce(
      (sum, node) => sum + (Number.isFinite(node?.tokens) ? node.tokens : 0),
      0,
    );
    const measurementBaseline = Number.isFinite(measurement.baseline) ? measurement.baseline : null;
    const baselineTokens = Math.max(0, measurement.totalTokens - measurement.surfaceTokens);
    const baselinePerNode = nodeCount > 0 ? baselineTokens / nodeCount : null;
    const measured = {
      estTokens: measurement.totalTokens,
      windowTokens,
      surfaceTokens: measurement.surfaceTokens,
      baselineTokens,
      nodeCount,
      nodeTokenSum,
      baselinePerNode,
      measurementBaseline,
      contextWindow,
      reservedTokens,
      provider,
      model,
      measurement,
    };
    this.measured.set(agent, measured);
    recordContext({
      sessionId: String(session.id),
      estTokens: measured.estTokens,
      windowTokens: measured.windowTokens,
      surfaceTokens: measured.surfaceTokens,
      baselineTokens: measured.baselineTokens,
      nodeCount: measured.nodeCount,
      nodeTokenSum: measured.nodeTokenSum,
      baselinePerNode: measured.baselinePerNode,
      measurementBaseline: measured.measurementBaseline,
    });
    // 口径可验：把每次测量落盘，之后可用任何独立方法复核（不再依赖 /api/status）。
    try {
      const logPath = join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.dsh', 'continuity', 'context-log.jsonl');
      appendFileSync(logPath, JSON.stringify({
        at: new Date().toISOString(),
        estTokens: measured.estTokens,
        surfaceTokens: measured.surfaceTokens,
        baselineTokens: measured.baselineTokens,
        windowTokens: measured.windowTokens,
        nodeCount: measured.nodeCount,
        nodeTokenSum: measured.nodeTokenSum,
        baselinePerNode: measured.baselinePerNode,
        measurementBaseline: measured.measurementBaseline,
        provider: measured.provider,
        model: measured.model,
      }) + '\n', 'utf8');
    } catch { /* 落盘失败不影响测量 */ }
    return measured;
  }

  protectFor(agent) {
    if (!this.protectCalibrationEnabled) return this.continuity.protect;
    return this.protectCalibration.get(agent)?.protect ?? this.continuity.protect;
  }

  policyFor(agent) {
    return Object.freeze({ ...this.continuity, protect: this.protectFor(agent) });
  }

  calibrateAtFirstBand(agent, measured) {
    if (!this.protectCalibrationEnabled) return null;
    if (this.protectCalibration.has(agent)) return this.protectCalibration.get(agent);
    const preBaseline = Math.max(0, measured.estTokens - measured.surfaceTokens);
    const calibration = calibrateProtect({
      low: this.continuity.low,
      windowTokens: measured.windowTokens,
      baselineTokens: preBaseline,
    });
    if (calibration === null) return null;
    this.protectCalibration.set(agent, calibration);
    return calibration;
  }

  /** Resolve once per route; adapters own the call and its defaults are static. */
  modelInfoFor(provider, model) {
    const key = `${provider}\u0000${model}`;
    let pending = this.modelInfo.get(key);
    if (pending === undefined) {
      pending = this.ctx.llm.resolveModelInfo(provider, model);
      this.modelInfo.set(key, pending);
      pending.catch(() => this.modelInfo.delete(key));
    }
    return pending;
  }

  /**
   * Select the oldest contiguous surface prefix that fits `budget`.
   *
   * Never starts on the system head; never leaves less than
   * `protect × windowTokens` of recent route-priced tokens after the cut; both
   * edges must be tool-pairing balanced. Returns inclusive surface seqs plus
   * the number of message-producing nodes, or null.
   *
   * @param {AgentContext} agent
   * @param {number} budget
   * @param {Set<number|string>} [activePins] active tool-call messages/results
   * @returns {{ start: number, end: number, count: number, tokens: number } | null}
   */
  oldestRange(agent, budget, activePins = new Set()) {
    const session = agent.session;
    const nodes = session.surface?.nodes ?? [];
    if (nodes.length === 0) return null;

    const measured = this.measured.get(agent);
    const measurement = measured?.measurement ?? this.ctx.tokenMeter.measure(session);
    const priced = measurement.nodes ?? [];
    if (priced.length !== nodes.length) return null;
    for (let index = 0; index < nodes.length; index += 1) {
      if (priced[index]?.seq !== nodes[index]) return null;
    }

    const head = session.eventAt(nodes[0]);
    const systemHead = head?.type === 'system/message';
    let tailFloor = Math.max(0, this.protectFor(agent) * (measured?.windowTokens ?? 0));

    // A4: the active open-turn tool call/result pins are a hard suffix. Their
    // tokens count toward the tail floor, so the compaction range stops before
    // the oldest active pin even when the normal 30% tail is smaller.
    const pinIndex = oldestPinIndex(nodes, activePins);
    if (pinIndex >= 0) {
      let pinTokens = 0;
      for (let index = pinIndex; index < priced.length; index += 1) {
        pinTokens += Number.isFinite(priced[index]?.tokens) ? priced[index].tokens : 0;
      }
      tailFloor = Math.max(tailFloor, pinTokens);
    }

    let picked;
    try {
      const firstIdx = systemHead ? 1 : 0;
      if (firstIdx >= nodes.length) return null;
      if (firstIdx >= nodes.length) return null;
      const workNodes = nodes.slice(firstIdx);
      const workPriced = priced.slice(firstIdx);
      picked = selectOldestRange({
        surfaceSeqs: workNodes,
        pricedTokens: workPriced.map((node) => node.tokens),
        systemHead: false,
        budget,
        tailFloor,
        balancedBefore: (seq) => toolPairingBalancedBefore(session, seq),
        balancedAfter: (seq) => toolPairingBalancedAfter(session, seq),
      });
      if (picked !== null) {
        picked = {
          ...picked,
          startIdx: picked.startIdx + firstIdx,
          endIdx: picked.endIdx + firstIdx,
        };
      }
    } catch (error) {
      this.warnOnce('tool-pairing', `dsh-continuity: tool-pairing check failed: ${error?.message ?? error}`);
      return null;
    }
    if (picked === null) return null;

    const span = nodes.slice(picked.startIdx, picked.endIdx + 1);
    let count = 0;
    for (const seq of span) {
      const event = session.eventAt(seq);
      if (event !== undefined && session.deriveEventMessage(event) !== null) count += 1;
    }
    return {
      start: nodes[picked.startIdx],
      end: nodes[picked.endIdx],
      seqs: [...span],
      count,
      tokens: picked.tokens,
    };
  }

  /**
   * One small auxiliary summary for one non-text result. Reuses the base
   * summarize call (same routed model) and falls back to the deterministic
   * handle if the provider cannot read the payload.
   */
  async semanticSummaryFor(agent, event, meta, signal) {
    const instruction = [
      `Tool: ${meta?.name ?? 'tool'} ${String(meta?.arguments ?? '').slice(0, 300)}`,
      'Create a compact handle for the non-text payload in this message for a future reader.',
      'Use exactly these lines and do not repeat the payload:',
      'TOPIC: <what it is>',
      'FUNCTION: <what it does in the current task>',
      'IMPORTANCE: high|medium|low',
      'CAVEATS: <error, format, truncation, dependency>',
      'SUMMARY: <1-2 sentences>',
    ].join('\n');
    const content = Array.isArray(event.data?.message?.content)
      ? [...event.data.message.content, { type: 'text', text: instruction }]
      : [{ type: 'text', text: instruction }];
    const user = {
      role: 'user',
      content,
      source: { kind: 'user' },
    };
    const result = await super.summarize({ messages: [user] }, agent, signal);
    const blocks = Array.isArray(result?.summary) ? result.summary : [];
    const text = blocks
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim();
    if (text.length === 0) return null;
    const field = (name) => {
      const match = text.match(new RegExp(`^\\s*${name}\\s*:\\s*(.+)$`, 'im'));
      return match?.[1]?.trim() ?? null;
    };
    return {
      summary: text.slice(0, 800),
      topic: field('TOPIC'),
      function: field('FUNCTION'),
      importance: field('IMPORTANCE'),
      caveats: field('CAVEATS'),
      tool: meta?.name ?? 'tool',
    };
  }

  /**
   * D: replace non-text tool results with a small semantic handle before the
   * next request, except images, which stay in the model context. The raw event
   * is untouched; the handle is a normal tool/result with the same call id.
   */
  async handleNonTextResults(agent, signal) {
    const session = agent.session;
    let calls;
    let count = 0;
    let chars = 0;
    let tokens = 0;
    for (const seq of [...session.surface.nodes]) {
      const event = session.eventAt(seq);
      if (nonTextInfo(event) === null) continue;
      if (isImageToolResult(event)) continue;
      const callId = event.data?.message?.source?.callId ?? event.data?.message?.toolCallId;
      // Only a real replacement needs call metadata. Reuse it across the same surface pass.
      if (callId != null && !calls) {
        calls = toolCallMap(typeof session.readEvents === 'function'
          ? await session.readEvents() : session.snapshotEvents());
      }
      const meta = callId === undefined || callId === null ? undefined : calls.get(String(callId));
      let semantic = null;
      try {
        semantic = await this.semanticSummaryFor(agent, event, meta, signal);
      } catch (error) {
        recordError(error?.message ?? String(error), 'non-text-summary');
      }
      const handle = handleNonTextToolResult(event, seq, {
        toolName: meta?.name,
        toolArgs: meta?.arguments,
        semantic,
      });
      if (handle === null) continue;
      let before = 0;
      try {
        before = Number(this.ctx.tokenMeter.estimateMessage(event.data.message));
      } catch {
        before = 0;
      }
      session.append('compaction/prune', {
        shadowedRange: { start: seq, end: seq },
        shadowedSeqs: [seq],
        shadowedTokenCount: before,
      });
      session.append('tool/result', { ...event.data, message: handle.message }, {
        surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
        sourceEventSeqs: [seq],
      });
      count += 1;
      chars += handle.charsBefore - handle.charsAfter;
      tokens += before;
      recordPreview({
        sessionId: String(session.id),
        count: 1,
        tokens: Math.round(before),
        chars: handle.charsBefore - handle.charsAfter,
        reason: 'non-text-handle',
      });
    }
    return { count, chars, tokens };
  }

  /**
   * Preserve non-text payloads before their surface range is folded. The
   * payload lands under sessions/<id>/assets and the gist gets a pointer.
   */
  async materializeRangeAssets(agent, start, end) {
    const session = agent?.session;
    if (session === undefined || session === null) return [];
    const home = join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh', 'continuity');
    const rows = [];
    const raw = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : [];
    const bySeq = new Map((Array.isArray(raw) ? raw : []).map((entry) => [Number(entry?.seq), entry]));
    for (let seq = start; seq <= end; seq += 1) {
      const event = bySeq.get(Number(seq)) ?? session.eventAt?.(seq);
      const blocks = eventContentBlocks(event);
      if (!Array.isArray(blocks)) continue;
      for (const block of blocks) {
        if (block === null || typeof block !== 'object') continue;
        if (!['image', 'file', 'audio', 'video'].includes(block.type)) continue;
        try {
          const result = await writeAsset({
            home,
            sessionId: String(session.id),
            block,
            seq,
          });
          if (result.ok) rows.push(result.row);
        } catch (error) {
          recordError(error?.message ?? String(error), 'asset-write');
        }
      }
    }
    return rows;
  }

  /**
   * A: overflow is the only case where an active tool result may be detached.
   * The largest active result becomes a pause handle; the same call id keeps
   * it active. The base request-error listener retries once after the surface
   * progress; the model tells the user to raise the window.
   */
  async handleOverflow(agent, signal) {
    const session = agent.session;
    const events = session.snapshotEvents();
    const calls = activeCallIds(events);
    const pins = activePinSeqs(session.surface.nodes, (seq) => session.eventAt(seq), calls);
    const candidates = [];
    for (const seq of session.surface.nodes) {
      const event = session.eventAt(seq);
      if (event?.type !== 'tool/result' || !pins.has(seq)) continue;
      const first = event.data?.message?.content?.[0];
      if (first?.type === 'text' && typeof first.text === 'string' && first.text.startsWith('[continuity pause')) continue;
      candidates.push({ seq, event });
    }
    if (candidates.length === 0) return super.compactIfNeeded(agent, 'context-overflow', signal);

    let measured = null;
    try {
      measured = await this.measure(agent, signal);
    } catch {
      measured = null;
    }
    let best = candidates[0];
    let bestTokens = -1;
    for (const candidate of candidates) {
      let tokens = 0;
      try {
        tokens = Number(this.ctx.tokenMeter.estimateMessage(candidate.event.data.message));
      } catch {
        tokens = 0;
      }
      if (tokens > bestTokens) {
        best = candidate;
        bestTokens = tokens;
      }
    }
    const overage = measured === null ? 0 : Math.max(0, measured.estTokens - measured.windowTokens);
    if (overage > 0 && bestTokens < overage) {
      return super.compactIfNeeded(agent, 'context-overflow', signal);
    }

    const callId = best.event.data?.message?.source?.callId ?? best.event.data?.message?.toolCallId ?? '?';
    const pause = pauseActiveToolResult(best.event, best.seq, { callId });
    let before = 0;
    try {
      before = Number(this.ctx.tokenMeter.estimateMessage(best.event.data.message));
    } catch {
      before = 0;
    }
    session.append('compaction/prune', {
      shadowedRange: { start: best.seq, end: best.seq },
      shadowedSeqs: [best.seq],
      shadowedTokenCount: before,
    });
    session.append('tool/result', { ...best.event.data, message: pause.message }, {
      surfaceOp: { op: 'replace', startSeq: best.seq, endSeq: best.seq },
      sourceEventSeqs: [best.seq],
    });
    recordPreview({
      sessionId: String(session.id),
      count: 1,
      tokens: Math.round(before),
      chars: pause.charsAfter,
      reason: 'active-overflow-pause',
    });
    return null;
  }

  /**
   * A4-safe preview stage. It drives the oldest non-active tool results toward
   * the post-compression target (`low` for band-high, `emergencyTo` for
   * emergency). If the preview cannot reach the target, it is still applied and
   * the remaining pass folds the oldest user/reasoning; the current pass is not
   * skipped just because the preview dropped below `high`.
   *
   * @param {AgentContext} agent
   * @param {number} targetSavings tokens to remove before the pass target
   * @returns {{ applied: boolean, pins: Set<number|string>, count: number, tokens: number, chars: number }}
   */
  applyToolPreviews(agent, targetSavings) {
    const session = agent.session;
    const events = session.snapshotEvents();
    const activeCalls = activeCallIds(events);
    const pins = activePinSeqs(session.surface.nodes, (seq) => session.eventAt(seq), activeCalls);
    const empty = { applied: false, pins, count: 0, tokens: 0, chars: 0 };
    if (!(targetSavings > 0) || typeof this.ctx.tokenMeter?.estimateMessage !== 'function') return empty;

    const candidates = [];
    for (const seq of session.surface.nodes) {
      const event = session.eventAt(seq);
      if (event?.type === 'tool/result' && !pins.has(seq)) candidates.push({ seq, event });
    }

    const chosen = [];
    let estimated = 0;
    for (const candidate of candidates) {
      if (estimated >= targetSavings) break;
      const preview = previewToolResultEvent(candidate.event, candidate.seq);
      if (preview === null) continue;
      let before;
      let after;
      try {
        before = Number(this.ctx.tokenMeter.estimateMessage(candidate.event.data.message));
        after = Number(this.ctx.tokenMeter.estimateMessage(preview.message));
      } catch {
        continue;
      }
      const saving = before - after;
      if (!Number.isFinite(saving) || saving <= 0) continue;
      chosen.push({ ...candidate, preview, before, saving });
      estimated += saving;
    }
    if (chosen.length === 0) return empty;

    let chars = 0;
    for (const item of chosen) {
      session.append('compaction/prune', {
        shadowedRange: { start: item.seq, end: item.seq },
        shadowedSeqs: [item.seq],
        shadowedTokenCount: item.before,
      });
      session.append('tool/result', { ...item.event.data, message: item.preview.message }, {
        surfaceOp: { op: 'replace', startSeq: item.seq, endSeq: item.seq },
        sourceEventSeqs: [item.seq],
      });
      chars += item.preview.charsBefore - item.preview.charsAfter;
    }

    recordPreview({
      sessionId: String(session.id),
      count: chosen.length,
      tokens: Math.round(estimated),
      chars,
      reason: 'old-tool-result',
    });
    return { applied: true, pins, count: chosen.length, tokens: Math.round(estimated), chars };
  }

  /**
   * 读出 surface 上最新一条“真正来自用户”的消息文本。
   * 跳过我们自己的 runtime-context 注入（source.kind === 'runtime-context'）与已知前缀行。
   * 读不到就返回空串——调用方只少一行提示，不改变任何行为。
   */
  latestUserTurn(session) {
    return latestUserTurnFromSession(session);
  }

  /** 分叉闸：统计“本轮工具回执有没有新内容”。全见过的原文 = 没有新信息。 */
  scanInfo(session) {
    const nodes = session?.surface?.nodes ? [...session.surface.nodes] : [];
    if (!this.infoInit) {
      this.infoInit = true;
      this.infoCursor = Math.max(0, nodes.length - 200);
    }
    const from = this.infoCursor;
    let tools = 0;
    let novel = 0;
    const hash = (s) => {
      let h = 5381;
      for (let i = 0; i < s.length; i += 1) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
      return h;
    };
    for (let i = from; i < nodes.length; i += 1) {
      let ev;
      try { ev = session.eventAt(nodes[i]); } catch { continue; }
      if (ev?.type !== "tool/result") continue;
      tools += 1;
      const msg = ev?.data?.message;
      const text = Array.isArray(msg?.content) ? msg.content.map((x) => x?.text ?? "").join(" ") : String(ev?.data?.content ?? "");
      if (text.length === 0) continue;
      const h = hash(text.slice(0, 4000));
      if (!this.infoHashes.has(h)) {
        this.infoHashes.add(h);
        novel += 1;
        if (this.infoHashes.size > 4000) this.infoHashes.clear();
      }
    }
    if (nodes.length > 0) this.infoCursor = nodes.length;
    if (tools > 0) {
      if (novel > 0) this.stallTurns = 0;
      else this.stallTurns += 1;
    }
    return this.stallTurns;
  }
  /**
   * Per-step context carrier. Appended as a runtime-context user message after
   * the existing surface, never into the system/tool prefix; at most once per
   * turn. It carries the rules.md and habits.md summaries, their full text on
   * the first turn / after an edit / after the carrier was folded, and the
   * bodies of the skills the last user message selects. Rules are read from the
   * user-owned files every turn.
   */
  async injectContext(agent) {
    const session = agent?.session;
    if (session === undefined) return;
    if (!hasProtectedSystemHead(session)) {
      logInjectDiag('protected-head-not-ready', { sessionId: session.id });
      return;
    }
    const turn = Number.isInteger(agent?.lastTurn) ? agent.lastTurn : latestTurnStartSeq(session);
    const key = turn === null ? 'no-turn' : String(turn);
    if (this.contextInjectTurn.get(agent) === key) {
      logInjectDiag('turn-dedupe', { sessionId: session.id, turn, key });
      return;
    }
    let rules = { text: '', missing: true };
    let rulesReadFailed = false;
    try {
      rules = await readRules(session.id);
    } catch (error) {
      rulesReadFailed = true;
      this.warnOnce('rules-read', `dsh-continuity: rules read failed: ${error?.message ?? error}`);
      logInjectDiag('carrier-read-failed', { sessionId: session.id, turn, key, which: 'rules', error: String(error?.message ?? error) });
    }
    let habits = { text: '', missing: true };
    let habitsReadFailed = false;
    try {
      habits = await readHabits(session.id);
    } catch (error) {
      habitsReadFailed = true;
      this.warnOnce('habits-read', `dsh-continuity: habits read failed: ${error?.message ?? error}`);
      logInjectDiag('carrier-read-failed', { sessionId: session.id, turn, key, which: 'habits', error: String(error?.message ?? error) });
    }
    if (rulesReadFailed || habitsReadFailed) {
      // A failed read is not an empty file. Keep the existing carrier untouched
      // and let the next step retry once the file is readable again.
      this.contextInjectTurn.set(agent, key);
      return;
    }
    const rulesSummary = rules.text.length > 0 ? summarizeRules(rules.text) : '';
    const habitsSummary = habits.text.length > 0 ? summarizeRules(habits.text) : '';
    // 规则/习惯全文：首轮、内容变更、或承载消息被折叠后都必须重新注入；一份 carrier，不每轮追加。
    const signature = rulesCarrierSignature(rules.text, habits.text);
    const combinedText = [rules.text, habits.text].filter((part) => part.length > 0).join('\n');
    const surfaceSeqs = new Set(session.surface?.nodes ?? []);
    const foundCarriers = findRulesCarrierSeqs(session);
    const selectedCarrierSeq = foundCarriers.at(-1) ?? this.rulesMsgSeq.get(agent) ?? null;
    const selectedCarrier = selectedCarrierSeq !== null
      ? { seq: selectedCarrierSeq, event: typeof session.eventAt === 'function' ? session.eventAt(selectedCarrierSeq) : null }
      : null;
    const plan = planRulesLifecycle({
      hasContent: combinedText.length > 0,
      signature,
      carrier: selectedCarrier,
      surfaceSeqs,
    });
    const staleCarriers = foundCarriers.filter((seq) => seq !== selectedCarrierSeq);
    for (const seq of staleCarriers) {
      try {
        retireRulesCarrier(session, seq);
      } catch (error) {
        logInjectDiag('carrier-duplicate-retire-failed', { sessionId: session.id, seq, error: error?.message ?? String(error) });
        throw error;
      }
    }
    let rulesFull = '';
    let habitsFull = '';
    const rulesInjected = plan.action !== 'none';
    if (rulesInjected && rules.text.length > 0) {
      rulesFull = '\n[规矩·rules.md 全文]\n'
        + '这是你自己的规矩。AGENTS 只要求你读最新版；这份 rules 你可以改、可以删、可以拒绝。AGENTS 本身不改。\n'
        + rules.text;
    }
    if (rulesInjected && habits.text.length > 0) {
      habitsFull = '\n[习惯·habits.md 全文]\n'
        + '这是你自己的软偏好。它让位 rules；这份可以改，AGENTS 不改。\n'
        + habits.text;
    }
    let text = rulesCarrierText(rulesSummary, habitsSummary, { rules: rules.path, habits: habits.path }) + rulesFull + habitsFull;
    // 技能预载：按“上一条用户消息”的关键词确定性地选出技能文件；正文在切换时注入，折叠后自动补回。
    let skillsInjected = false;
    let skillNames = '';
    try {
      const skillIndex = await readSkillsIndex();
      const lastTurn = this.latestUserTurn(session);
      const entries = skillsForKeywords(skillIndex, lastTurn?.text ?? '');
      if (entries.length > 0) {
        const names = entries.map((entry) => entry.name).join(', ');
        skillNames = names;
        text += `\n[技能] 正在用：${names}`;
        // 技能正文必须始终可见：如果承载它的消息已被折叠出 surface，就重新注入。
        const carried = this.skillMsgSeq.get(agent);
        const keyChanged = this.skillInjectKey.get(agent) !== names;
        if (needsSkillInjection({ keyChanged, carrierSeq: carried, surfaceSeqs })) {
          const block = await buildSkillsBlock(entries);
          if (block) { text += '\n\n' + block; skillsInjected = true; }
          this.skillInjectKey.set(agent, names);
        }
      }
    } catch (error) {
      this.warnOnce('skills-inject', `dsh-continuity: skill inject failed: ${error?.message ?? error}`);
    }
    let news = false;
    // 分叉闸：连续 3 轮工具回执全是旧内容 → 提示换路（每 3 轮提示一次，不刷屏）。
    try {
      const stall = this.scanInfo(session);
      if (stall >= 3 && stall !== this.stallShownAt) {
        this.stallShownAt = stall;
        text += '\n[分叉] 连续 ' + stall + ' 轮工具回执没有新内容：把错误原文拿去搜，或换一条路。';
        news = true;
      }
    } catch { /* 回查失败不影响注入 */ }
    // The worker owns the copy and frame verification. Never wait for it on the chat path.
    void scheduleSessionBackup({
      home: process.env.USERPROFILE ?? process.env.HOME ?? '',
      sid: session?.id ?? process.env.DSH_SESSION_ID,
    }).catch(error => this.warnOnce('session-backup', `dsh-continuity: session backup failed: ${error?.message ?? error}`));
    // 规则体积守卫：让 rules.md 别长成手册（只在超阈值时说话）。
    try {
      const rulesText = String(rules?.text ?? '');
      const lineCount = rulesText.split('\n').length;
      const kb = Math.round(Buffer.byteLength(rulesText, 'utf8') / 1024);
      if (lineCount > 200 || kb > 20) {
        const sizeKey = lineCount + 'x' + kb;
        if (this.rulesSizeShown.get(agent) !== sizeKey) {
          this.rulesSizeShown.set(agent, sizeKey);
          text += '\n[规则膨胀?] ' + lineCount + ' 行 / ' + kb + ' KB —— 同症状两条就合并，别让它变成手册';
          news = true;
        }
      }
    } catch { /* 守卫失败不影响注入 */ }

    const headerSig = [skillNames, rulesSummary, habitsSummary].join('|');
    const prevHeader = this.headerState.get(agent);
    const headerAlive = prevHeader !== undefined && surfaceSeqs.has(prevHeader.seq);
    const reuseHeader = prevHeader !== undefined && prevHeader.sig === headerSig && headerAlive
      && !rulesInjected && !skillsInjected && !news;
    // 注入审计：每轮记一行，说明这一轮到底注了什么、为什么（重注必须留痕）。
    try {
      appendFileSync(join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh', 'continuity', 'inject-log.jsonl'), JSON.stringify({
        at: Date.now(),
        sessionId: session.id,
        rulesInjected,
        action: plan.action,
        reason: plan.reason,
        signature,
        rulesCarrier: selectedCarrierSeq,
        carrierAlive: selectedCarrierSeq === null ? null : surfaceSeqs.has(selectedCarrierSeq),
        rulesChars: rulesFull.length,
        rulesCarrierCount: foundCarriers.length,
        rulesCarriers: foundCarriers,
        skillsInjected,
        skillNames,
        news,
        reuseHeader,
        textChars: text.length,
      }) + '\n', 'utf8');
    } catch { /* 记不下不影响注入 */ }
    if (reuseHeader) {
      // 状态没变、上一条头还在、本轮无新闻：复用已有那条，不再追加（避免每轮 ~300 tokens 的堆积）。
      this.contextInjectTurn.set(agent, key);
      return;
    }
    if (text.length === 0 && plan.action === 'none') {
      this.contextInjectTurn.set(agent, key);
      return;
    }
    const needsCarrierWrite = plan.action !== 'none' || skillsInjected || news;
    if (needsCarrierWrite) try {
      // One logical rules/habits carrier. A persisted metadata signature decides
      // none / append / replace; replace is atomic at the surface boundary.
      const carrierMessage = contextMessage(text, { continuityRules: rulesCarrierMetadata(signature) });
      const writeOptions = plan.action === 'replace'
        ? {
            surfaceOp: { op: 'replace', startSeq: plan.seq, endSeq: plan.seq },
            sourceEventSeqs: [plan.seq],
          }
        : { surfaceOp: 'append' };
      const appended = session.append('user/message', carrierMessage, writeOptions);
      const appendedSeq = appended?.seq ?? [...(session.surface?.nodes ?? [])].at(-1);
      if (appendedSeq !== undefined) {
        if (skillsInjected) this.skillMsgSeq.set(agent, appendedSeq);
        if (rulesInjected) {
          this.rulesMsgSeq.set(agent, appendedSeq);
          this.habitsMsgSeq.set(agent, appendedSeq);
        }
        this.headerState.set(agent, { sig: headerSig, seq: appendedSeq });
      }
      this.contextInjectTurn.set(agent, key);
    } catch (error) {
      logInjectDiag('carrier-write-failed', {
        sessionId: session.id,
        action: plan.action,
        reason: plan.reason,
        signature,
        seq: plan.seq,
        error: error?.message ?? String(error),
      });
      this.warnOnce('context-inject', `dsh-continuity: carrier ${plan.action} failed: ${error?.message ?? error}`);
      throw error;
    }
    else this.contextInjectTurn.set(agent, key);
  }
  /** Record one engine fold for find/load visible-vs-folded. */
  async recordFolded(agent, result) {
    const span = shadowedSpan(result);
    if (span === null) return;
    try {
      await recordFold(agent.session.id, {
        from: span.start,
        to: span.end,
        gistSeq: result.summarySeq,
        count: result.shadowedSeqs.length,
        compactionId: result.compactionId,
      });
    } catch (error) {
      this.warnOnce('folds-write', `dsh-continuity: folds record failed: ${error?.message ?? error}`);
    }
    try {
      const unified = this.unifiedCommitted.get(agent);
      if (unified !== undefined && String(unified.compactionId) === String(result.compactionId)) return;
      await turnPingOnFold({
        sessionId: agent.session.id,
        session: agent.session,
        fold: {
          compactionId: result.compactionId,
          from: span.start,
          to: span.end,
          cutoff: result.summarySeq ?? span.end,
          shadowedSeqs: result.shadowedSeqs,
        },
        events: typeof agent.session?.snapshotEvents === 'function' ? agent.session.snapshotEvents() : [],
      });
    } catch (error) {
      this.warnOnce('turn-ping-fold', `dsh-continuity: turn-ping fold hook failed: ${error?.message ?? error}`);
    }
  }
  /**
   * Per-step hook: append the context carrier, replace non-text results with
   * handles, then let the band controller choose a small oldest range.
   */
  async compactIfNeeded(agent, trigger, signal) {
    if (this.injection.enabled) {
      try {
        await this.injectContext(agent);
      } catch (error) {
        recordError(error?.message ?? error, 'context-inject');
      }
    }
    // D: non-text payloads never enter the model context; replace them with a
    // handle before the pressure plan or the overflow fallback sees the session.
    try {
      await this.handleNonTextResults(agent, signal);
    } catch (error) {
      recordError(error?.message ?? String(error), 'non-text-handle');
    }

    if (trigger === 'context-overflow') return this.handleOverflow(agent, signal);

    let measured;
    try {
      measured = await this.measure(agent, signal);
    } catch (error) {
      this.warnOnce('measure', `dsh-continuity: measurement failed: ${error?.message ?? error}`);
      return super.compactIfNeeded(agent, trigger, signal);
    }

    let plan = planFold({
      estTokens: measured.estTokens,
      windowTokens: measured.windowTokens,
      policy: this.policyFor(agent),
    });
    // First band-high is the only calibration point. The same fold uses it.
    if (plan.reason === 'band-high' && !this.protectCalibration.has(agent)) {
      const calibration = this.calibrateAtFirstBand(agent, measured);
      if (calibration !== null) {
        plan = planFold({
          estTokens: measured.estTokens,
          windowTokens: measured.windowTokens,
          policy: this.policyFor(agent),
        });
      }
    }
    if (plan.budget <= 0) return null;

    let activePins = new Set();
    const targeted = plan.reason === 'band-high' || plan.reason === 'emergency';
    if (targeted) {
      const targetFraction = targetFractionFor(plan.reason, this.continuity);
      const targetTokens = targetFraction === null ? 0 : targetFraction * measured.windowTokens;
      const previewTarget = targetFraction === null ? 0 : measured.estTokens - targetTokens;
      let preview = { applied: false, pins: activePins };
      try {
        preview = this.applyToolPreviews(agent, previewTarget);
      } catch (error) {
        recordError(error?.message ?? String(error), 'tool-preview');
      }
      activePins = preview.pins ?? new Set();
      if (preview.applied) {
        try {
          measured = await this.measure(agent, signal);
        } catch (error) {
          this.warnOnce('measure-after-preview', `dsh-continuity: re-measure after preview failed: ${error?.message ?? error}`);
          return null;
        }
      }
    } else {
      // Gradual/setpoint path: no A4 preview, but still protect active pins.
      try {
        const pinOnly = this.applyToolPreviews(agent, 0);
        activePins = pinOnly.pins ?? new Set();
      } catch (error) {
        recordError(error?.message ?? String(error), 'tool-preview');
      }
    }

    // target, the remaining pass must continue to low/emergencyTo even when the
    // estimate is now below high; otherwise the context hovers at the trigger.
    const passBudget = targeted
      ? compressionBudget({
        reason: plan.reason,
        estTokens: measured.estTokens,
        windowTokens: measured.windowTokens,
        policy: this.policyFor(agent),
      })
      : plan.budget;
    if (passBudget <= 0) return null;
    const range = this.oldestRange(agent, passBudget, activePins);
    if (range === null) {
      // No small balanced slice fits. With an active open-turn pin, skipping is
      // safer than letting the inherited cut fold the active tools.
      if (activePins.size > 0) return null;
      const fallback = await super.compactIfNeeded(agent, trigger, signal);
      await this.recordFolded(agent, fallback);
      return fallback;
    }

    const assetRows = await this.materializeRangeAssets(agent, range.start, range.end);
    const header = this.provenance.header
      ? [
        gistHeader({
          sessionId: agent.session.id,
          startSeq: range.start,
          endSeq: range.end,
          count: range.count,
        }),
        ...assetRows.map((row) => assetMarker(row)),
      ].join('\n')
      : (assetRows.length > 0 ? assetRows.map((row) => assetMarker(row)).join('\n') : null);
    if (header !== null) this.headers.set(agent, header);

    try {
      const result = await this.compactRegion(range.start, range.end, agent, signal);
      await this.recordFolded(agent, result);
      const span = shadowedSpan(result);
      // A pass is not "done" until the post-pass surface is measured. Without
      // this, the panel only had the pre-pass estimate and a real re-bloat
      // would stay invisible until the next pressure trigger.
      let after = null;
      try {
        after = await this.measure(agent, signal);
      } catch (error) {
        this.warnOnce('measure-after-pass', `dsh-continuity: post-pass measurement failed: ${error?.message ?? error}`);
      }
      const afterBaseline = after === null ? undefined : Math.max(0, after.estTokens - after.surfaceTokens);
      const preBaseline = Math.max(0, measured.estTokens - measured.surfaceTokens);
      const protectEffective = this.protectFor(agent);
      const calibration = this.protectCalibration.get(agent) ?? null;
      const protectSource = calibration === null ? 'default' : 'calibration';
      const protectB0 = calibration?.baselineTokens ?? preBaseline;
      const protectMargin = calibration?.marginTokens ?? 0.01 * measured.windowTokens;
      const floorWindow = measured.windowTokens;
      const floorTokens = preBaseline + protectEffective * floorWindow;
      const lowTargetTokens = this.continuity.low * floorWindow;
      const protectBinds = floorTokens >= lowTargetTokens;
      const lowUnreachable = protectEffective <= 0.1000001 && protectBinds;
      const protectSuggested = Math.max(0, (lowTargetTokens - preBaseline - 0.01 * floorWindow) / floorWindow);
      const drift = calibration !== null && Math.abs(protectSuggested - protectEffective) >= 0.02;
      const driftDelta = protectSuggested - protectEffective;
      const driftReported = drift && !this.protectDriftWarned.has(agent);
      if (driftReported) this.protectDriftWarned.add(agent);
      const lowMinTokens = lowUnreachable || (drift && protectSuggested <= 0.10)
        ? floorTokens + protectMargin
        : undefined;
      if (protectBinds || driftReported) {
        this.warnOnce(
          `protect-floor:${agent.session.id}`,
          `dsh-continuity: protect floor above low/pre drift (pre ${measured.estTokens} / floor ${Math.round(floorTokens)} / low ${Math.round(lowTargetTokens)}); `
          + `suggest protect <= ${protectSuggested.toFixed(3)}`
          + (lowMinTokens !== undefined ? `; low must be >= ${Math.round(lowMinTokens)}` : ''),
        );
      }
      const receipt = {
        sessionId: String(agent.session.id),
        start: span?.start,
        end: span?.end,
        count: result.shadowedSeqs.length,
        tokens: result.shadowedTokenCount,
        compactionId: result.compactionId,
        header,
        reason: plan.reason,
        budget: Math.round(passBudget),
        estTokens: measured.estTokens,
        windowTokens: measured.windowTokens,
        preBaselineTokens: preBaseline,
        afterTokens: after?.estTokens,
        afterSurfaceTokens: after?.surfaceTokens,
        afterBaselineTokens: afterBaseline,
        protectEffective,
        protectSource,
        protectB0,
        protectMargin,
        floorTokens,
        lowTargetTokens,
        lowUnreachable,
        lowMinTokens,
        protectBinds,
        protectSuggested,
        driftDelta,
        driftReported,
        rebloatTokens: after === null ? undefined : Math.max(0, after.estTokens - measured.estTokens),
      };
      recordPass(receipt);
      appendPassReceipt(agent, receipt);
      return result;
    } catch (error) {
      recordError(error?.message ?? String(error), 'compact', agent?.session?.id);
      throw error;
    } finally {
      this.headers.delete(agent);
    }
  }

  /**
   * Manual `/compact` path. The inherited command still chooses its own range
   * and produces an unlabeled summary; after it settles, append the gist header
   * that the normal band path would have attached, and record the pass with a
   * post-pass measurement. This does not make the manual cut less deep; it
   * makes the cut visible and retrievable.
   */
  async compactNow(agent, signal, sourceCommandId) {
    let before = null;
    try {
      before = await this.measure(agent, signal);
    } catch {
      before = null;
    }
    const result = await super.compactNow(agent, signal, sourceCommandId);
    if (result === null) return null;
    await this.recordFolded(agent, result);
    const span = shadowedSpan(result);

    const assetRows = await this.materializeRangeAssets(agent, span.start, span.end);
    const header = this.provenance.header
      ? [
        gistHeader({
          sessionId: agent.session.id,
          startSeq: span.start,
          endSeq: span.end,
          count: result.shadowedSeqs.length,
        }),
        ...assetRows.map((row) => assetMarker(row)),
      ].join('\n')
      : (assetRows.length > 0 ? assetRows.map((row) => assetMarker(row)).join('\n') : null);
    if (header !== null) {
      try {
        agent.session.append('user/message', contextMessage(
          `${header}\nThe preceding summary is the gist of this range; use session_log get to retrieve an original.`,
        ), { surfaceOp: 'append' });
      } catch (error) {
        recordError(error?.message ?? String(error), 'manual-gist-header');
      }
    }

    let after = null;
    try {
      after = await this.measure(agent, signal);
    } catch (error) {
      recordError(error?.message ?? String(error), 'measure-after-manual');
    }
    const receipt = {
      sessionId: String(agent.session.id),
      start: span.start,
      end: span.end,
      count: result.shadowedSeqs.length,
      tokens: result.shadowedTokenCount,
      compactionId: result.compactionId,
      header,
      reason: 'manual',
      budget: 0,
      estTokens: before?.estTokens,
      windowTokens: before?.windowTokens ?? after?.windowTokens,
      afterTokens: after?.estTokens,
      afterSurfaceTokens: after?.surfaceTokens,
      afterBaselineTokens: after === null ? undefined : Math.max(0, after.estTokens - after.surfaceTokens),
      rebloatTokens: after !== null && before !== null ? Math.max(0, after.estTokens - before.estTokens) : undefined,
    };
    recordPass(receipt);
    appendPassReceipt(agent, receipt);
    return result;
  }

  /** Observe the summary already produced by this compaction; never call an LLM. */
  async observeCitationFold(result, agent, events, start, end) {
    const settings = this.citationFoldShadow;
    const sessionId = String(agent?.session?.id ?? '');
    if (settings?.enabled !== true) return null;
    const foldId = String(result?.compactionId ?? `${start}-${end}`);
    const where = `session ${sessionId}, fold ${foldId}, seq ${start}-${end}`;
    const root = join(this.citationFoldHome, 'sessions', sessionId, 'turn-ping', 'citation-shadow');
    // A fold that is not written says why, in the log and in fold-observations.jsonl. Until 5.1.16
    // a skip was one warn line without ids, and a compaction whose fold was refused left no trace
    // until a recall missed it.
    const skipped = (level, reason, extra = {}) => {
      if (citationFoldSessionAllowed(settings, this.unifiedFold, sessionId)) {
        appendCitationFoldObservation(root, { at: new Date().toISOString(), sessionId, foldId, from: Number(start), to: Number(end), status: 'skipped', reason, ...extra });
      }
      this.ctx.logger?.[level]?.(`[dsh-continuity] citation fold shadow skipped: ${reason} (${where})`);
      return null;
    };
    if (!citationFoldSessionAllowed(settings, this.unifiedFold, sessionId)) return skipped('info', 'session-not-allowed');
    if (!this.citationFoldEmbedder) return skipped('warn', 'no-embedder');
    if (!result) return skipped('warn', 'no-compaction-result');
    try {
      const observed = await observeCitationFoldSummary({
        root,
        sessionId, foldId,
        summaryBlocks: result.summary, events, from: start, to: end, checkpoint: Number(end) + 1, availableCutoff: Number(end),
        projection: this.citationFoldProjections.get(agent) ?? null,
        embedder: this.citationFoldEmbedder, embedding: settings.embedding ?? undefined,
      });
      appendCitationFoldObservation(root, {
        at: new Date().toISOString(), sessionId, foldId, from: Number(start), to: Number(end),
        status: observed.status, units: observed.acceptedUnits, invalidReferences: observed.invalidReferences,
      });
      return observed;
    } catch (error) {
      const message = String(error?.message ?? error);
      appendCitationFoldObservation(root, { at: new Date().toISOString(), sessionId, foldId, from: Number(start), to: Number(end), status: 'error', error: message });
      this.ctx.logger?.warn?.(`[dsh-continuity] citation fold shadow skipped: ${message} (${where})`);
      return { status: 'error', error: message, providerCalls: 0 };
    }
  }

  /**
   * Unified fold. The inherited compactSurfaceRegion transaction still owns
   * compaction/start, summary append, checkpoint replacement, and
   * compaction/end. This override only supplies the batch its summarize hook
   * must return, then commits that same batch after the transaction commits.
   */
  async compactRegion(start, end, agent, signal) {
    const uf = this.unifiedFold;
    const sessionId = String(agent?.session?.id ?? '');
    const citation = this.citationFoldShadow;
    const citationAllowed = citationFoldSessionAllowed(citation, uf, sessionId)
      && this.citationFoldProvider && this.citationFoldEmbedder;
    if (citationAllowed) {
      const events = typeof agent.session?.snapshotEvents === 'function' ? agent.session.snapshotEvents() : [];
      if (uf && (uf.sessionIds === null || uf.sessionIds.has(sessionId))) {
        const turns = buildUnifiedTurns(sessionId, events);
        const aligned = alignUnifiedFoldEnd({
          session: agent.session, sessionId, start, end, events, turns,
          isBalancedAfter: (session, seq) => toolPairingBalancedAfter(session, seq),
        });
        if (!aligned.protectedTurn) end = aligned.end;
      }
      this.citationFoldInputs.set(agent, { sessionId, events, start, end });
      try {
        // The citation summary is the compaction summary itself: no parallel
        // per-turn Host summary and no second provider call on the happy path.
        const result = await super.compactRegion(start, end, agent, signal);
        await this.observeCitationFold(result, agent, events, start, end);
        return result;
      } finally {
        this.citationFoldInputs.delete(agent);
        this.citationFoldProjections.delete(agent);
      }
    }
    if (!uf || (uf.sessionIds !== null && !uf.sessionIds.has(sessionId))) {
      const result = await super.compactRegion(start, end, agent, signal);
      const events = typeof agent.session?.snapshotEvents === 'function' ? agent.session.snapshotEvents() : [];
      await this.observeCitationFold(result, agent, events, start, end);
      return result;
    }
    if (!this.unifiedProvider || !this.unifiedEmbedder) throw new Error('unified fold: provider/embedder unavailable');
    const events = typeof agent.session?.snapshotEvents === 'function' ? agent.session.snapshotEvents() : [];
    const turns = buildUnifiedTurns(sessionId, events);
    const aligned = alignUnifiedFoldEnd({
      session: agent.session, sessionId, start, end, events, turns,
      isBalancedAfter: (session, seq) => toolPairingBalancedAfter(session, seq),
    });
    if (!aligned.protectedTurn) end = aligned.end;
    const storage = createTurnPingStorage({ home: this.unifiedHome, sessionId });
    const stagingDir = join(turnPingRoot({ home: this.unifiedHome, sessionId }), 'fold-staging');
    const indexAdapter = createUnifiedIndexAdapter({ home: this.unifiedHome, sessionId, storage, config: this.unifiedConfig });
    if (indexAdapter.mode === 'legacy' || indexAdapter.mode === 'fullseed') {
      await recoverUnifiedPending({ indexAdapter, storage, stagingDir });
    }
    const batch = createUnifiedFoldBatch({
      sessionId,
      session: agent.session,
      start,
      end,
      events,
      turns,
      config: this.unifiedConfig,
      provider: this.unifiedProvider,
      embedder: this.unifiedEmbedder,
      storage,
      indexAdapter,
      stagingDir,
    });
    this.unifiedBatches.set(agent, batch);
    try {
      const result = await super.compactRegion(start, end, agent, signal);
      const commit = await batch.commit(result);
      this.unifiedCommitted.set(agent, { compactionId: result.compactionId, result, commit });
      await this.observeCitationFold(result, agent, events, start, end);
      return result;
    } catch (error) {
      await batch.fail(error);
      throw error;
    } finally {
      this.unifiedBatches.delete(agent);
    }
  }

  /**
   * Summarize through the inherited one-shot LLM call, then label the result
   * as a gist of the selected range. Retries inside one transaction see the
   * same header because it is cleared only after compactRegion settles.
   */
  async summarize(input, agent, signal) {
    const unified = this.unifiedBatches.get(agent);
    if (unified) return unified.summarize();
    const citationInput = this.citationFoldInputs.get(agent);
    if (citationInput) {
      const { sessionId, events, start, end } = citationInput;
      const foldId = `fold-${start}-${end}`;
      const plan = buildCitationRangePlan({ sessionId, events, foldId, from: start, to: end });
      if (plan) {
        try {
          const generated = await generateTopicCitationSummary({
            provider: this.citationFoldProvider, embedder: this.citationFoldEmbedder, sessionId, foldId, signal,
            sourceView: plan.sourceView, turnDocs: plan.turnDocs, softUnitTarget: plan.softUnitTarget, from: start, to: end,
            maxAttempts: this.citationFoldShadow.maxAttempts ?? 3,
            maxTokens: this.citationFoldShadow.maxTokens ?? 4096,
          });
          this.citationFoldProjections.set(agent, generated.projection);
          return {
            summary: [{ type: 'text', text: generated.text }],
            provider: generated.response?.provider ?? overlayProviderId(this.citationFoldShadow),
            model: generated.response?.model ?? this.citationFoldShadow.model ?? 'deepseek-flash',
            usage: generated.response?.usage ?? null,
          };
        } catch (error) {
          signal?.throwIfAborted();
          // A shadow-format failure must not prevent the Host checkpoint. The
          // ordinary inherited summary is a fallback only, never a second
          // summary on a successful citation fold.
          this.ctx.logger?.warn?.(`[dsh-continuity] citation fold ${foldId} failed; using inherited summary: ${error?.message ?? error}`);
        }
      }
    }
    // The provenance header set for this agent's next summarize() (cleared once compactRegion settles):
    // every path that gets here — no citation fold, a range with no citation units, a fold that failed —
    // is the inherited summary, and it is labelled with it.
    const header = this.headers.get(agent);
    const view = previewSummaryInput(input, {
      header: header ?? null,
      maxChars: 1280,
      headChars: 900,
      tailChars: 200,
    });
    const base = await super.summarize(view, agent, signal);
    if (header === undefined || !Array.isArray(base?.summary)) return base;
    return { ...base, summary: annotateSummary(base.summary, header) };
  }

  /**
   * Log only the first occurrence of a recurring diagnostic. Warnings are not
   * errors: lastError is reserved for actual failures.
   */
  warnOnce(key, message) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.ctx.logger?.warn?.(message);
  }
}

export default ContinuityEngine;
