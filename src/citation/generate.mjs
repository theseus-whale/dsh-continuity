import { CITATION_PROMPT_VERSION, CITATION_SUMMARY_PROMPT, buildCitationRangePlan } from './fold.mjs';
import { buildBackgroundFirstProjection, CITATION_ALIGNMENT_VERSION } from './alignment-v2.mjs';
import { buildRawChunks } from '../fullseed/chunks.mjs';

function truncationError(response, maxTokens) {
  const reason = response?.finishReason;
  const kind = String(typeof reason === 'string' ? reason : reason?.kind ?? '').toLowerCase();
  if (['length', 'max_tokens', 'max-tokens', 'token_limit', 'token-limit'].includes(kind)) {
    return `provider finish reason: ${kind}`;
  }
  const outputTokens = Number(response?.usage?.outputTokens);
  if (!kind && Number.isFinite(outputTokens) && outputTokens >= maxTokens) {
    return `outputTokens ${outputTokens} reached maxTokens ${maxTokens}`;
  }
  return null;
}

export function citationRetrySourceHints(errors, chunks, limit = 20) {
  const hints = [];
  const seen = new Set();
  const push = hint => { if (!seen.has(hint)) { seen.add(hint); hints.push(hint); } };
  for (const error of (Array.isArray(errors) ? errors : [])) {
    const reference = error?.reference;
    const seqStart = Number(reference?.seqStart);
    const seqEnd = Number(reference?.seqEnd ?? seqStart);
    if (!Number.isInteger(seqStart) || !Number.isInteger(seqEnd)) continue;
    const precisionFailure = error?.code === 'scope-only-evidence';
    for (const chunk of (Array.isArray(chunks) ? chunks : [])) {
      if (Number(chunk.seqStart) > seqEnd || Number(chunk.seqEnd) < seqStart) continue;
      const disambiguator = (Array.isArray(chunks) ? chunks : [])
        .filter(candidate => candidate.turnId === chunk.turnId).length > 1
        ? `｜chunkIndex=${chunk.chunkIndex}｜chunk=${chunk.chunkId}` : '';
      const exactSeqs = precisionFailure && Array.isArray(chunk.eventOffsets)
        ? [...new Set(chunk.eventOffsets.map(offset => Number(offset?.seq))
          .filter(seq => Number.isInteger(seq) && seq >= seqStart && seq <= seqEnd))].sort((a, b) => a - b)
        : [];
      if (exactSeqs.length > 0) {
        for (const seq of exactSeqs) push(`[seq ${seq}-${seq}｜${chunk.turnId}${disambiguator}]`);
      } else {
        push(`[seq ${chunk.seqStart}-${chunk.seqEnd}｜${chunk.turnId}${disambiguator}]`);
      }
    }
  }
  return hints.slice(0, limit);
}

export function citationTruncationFailure(value) {
  const failure = String(value ?? '').toLowerCase();
  return /provider finish reason: (?:length|max[_-]tokens|token[_-]limit)/.test(failure)
    || /outputtokens \d+ reached maxtokens \d+/.test(failure);
}

/** Increase output budget only after observed truncation; never on ordinary structure retries. */
export function citationAttemptMaxTokens(baseMaxTokens, previousFailure) {
  if (!citationTruncationFailure(previousFailure)) return baseMaxTokens;
  return Math.min(16384, baseMaxTokens * 2);
}

/** Shared acceptance gate for newly generated summaries, probes and staged rebuilds. */
export function citationProjectionFailure(projection) {
  if (projection.errors.length > 0) return `${projection.errors.length} invalid reference(s)`;
  if (projection.topics.length > 0 || projection.units.some(unit => unit.schemaVersion !== 'citation-unit/v3')) {
    return 'topic-blocks-disabled';
  }
  if (projection.stats.unreferencedBlocks > 0) return `${projection.stats.unreferencedBlocks} unreferenced block(s)`;
  const validEmpty = projection.forgottenEmpty === true
    && (projection.forgottenExclusions?.count > 0 || Array.isArray(projection.forgottenMappings?.forgottenIds));
  if (projection.units.length === 0 && !validEmpty) return 'no-valid-citation-units';
  return null;
}

const RETRY_GUIDANCE = {
  'missing-conclusion-section': '保留唯一的 [Facts] 分节并让它单独占一行。',
  'duplicate-conclusion-section': '[Facts] 只能出现一次。',
  'legacy-format-forbidden': '旧中文结构标记已停用；只能使用 [Background N] 与 [Facts]。',
  'duplicate-background-slot': '背景块编号不得重复。',
  'background-text-before-declaration': '第一行起直接写 [Background N] 声明，声明之前不得有任何文字。',
  'empty-background': '每个背景块声明下必须有背景文字。',
  'invalid-conclusion-handle': '每条事实必须以已声明过的 [Background N] 开头。',
  'unknown-background-handle': '事实行首的背景编号必须与上面声明过的背景块一致。',
  'invalid-conclusion-sentence': '一行只写一条事实并以中文句号结束；分号不拆句。',
  'empty-background-membership': '本折没有任何有效事实。请只依据本折原文，至少写一条挂到本折新提炼背景下的事实、进展或结论；不要复制上一折背景或为旧背景补写。',
  'missing-background': '至少写一个 [Background N] 背景块。',
  'empty-raw-view': '原文视图为空，本次无法对齐。',
};

export function citationRetryPrompt(previousFailure, previousErrors, sourceHints = [], softUnitTarget = null, promptOverride = null) {
  const basePrompt = typeof promptOverride === 'string' && promptOverride.trim() ? promptOverride : CITATION_SUMMARY_PROMPT;
  if (!previousFailure) return basePrompt;
  const errors = Array.isArray(previousErrors) ? previousErrors : [];
  const diagnostics = errors.length > 0
    ? `\n上次逐条错误：${JSON.stringify(errors.slice(0, 20).map(error => Object.fromEntries(Object.entries(error ?? {}).filter(([key]) => key !== 'reference'))))}`
    : '';
  const guidance = [...new Set(errors.map(error => RETRY_GUIDANCE[error?.code]).filter(Boolean))];
  const rules = guidance.length > 0 ? `\n本次必须修复：${guidance.join(' ')}` : '';
  const truncation = citationTruncationFailure(previousFailure)
    ? '\n上次输出触及 token 上限。必须优先执行背景数量与字符限制，合并共同活动并删减次要步骤；不得增加背景块或牺牲重要结论。增加预算只用于完整输出规定结构。'
    : '';
  return `${basePrompt}\n上次输出未通过结构核验：${previousFailure}${diagnostics}${rules}${truncation}\n请对照原文重新输出完整摘要，不要只解释或修补错误。`;
}

export function citationFoldSessionAllowed(settings, unifiedFold, sessionId) {
  if (settings?.enabled !== true) return false;
  const inherited = settings === unifiedFold?.citationShadow;
  const scope = settings.sessionIds ?? (inherited ? unifiedFold?.sessionIds : null);
  if (scope instanceof Set) return scope.has(String(sessionId));
  if (Array.isArray(scope)) return scope.map(String).includes(String(sessionId));
  return true;
}

function resolveTurnDocs({ sessionId, foldId, events, chunks, from, to }) {
  const plan = buildCitationRangePlan({
    sessionId, events, chunks, foldId,
    from: Number.isInteger(from) ? from : 0,
    to: Number.isInteger(to) ? to : Number.MAX_SAFE_INTEGER,
  });
  return plan?.turnDocs ?? [];
}

/** Only newly generated backgrounds are inherited; legacy summaries never enter this view. */
export function citationHostInput({ sourceView, previousBackgrounds = [] }) {
  // Forgotten entries are deliberately absent here. Rebuild first generates a
  // normal projection, then performs a separate post-generation mapping call.
  if (!Array.isArray(previousBackgrounds) || previousBackgrounds.length === 0) return String(sourceView ?? '');
  const frames = previousBackgrounds.map(background => `[Background ${background.slot}]\n${String(background.text ?? '').trim()}`).join('\n\n');
  return `[Previous Backgrounds | Reference Only]\n仅供识别本折活动与理解变化，不是本折内容或证据；不得复制正文或编号。\n${frames}\n\n[Current Raw Turns | Only Evidence]\n${String(sourceView ?? '')}`;
}

/**
 * One Host call per attempt, then program-side alignment of every conclusion to
 * raw natural turns. Structural defects retry; review flags and coverage gaps do not.
 */
export async function generateCitationSummary({
  provider, embedder, sessionId, foldId, events, chunks = null, turnDocs = null, sourceView,
  previousBackgrounds = [], forgotten = [], softUnitTarget, from = null, to = null, maxAttempts = 3, maxTokens = 4096, onAttempt = null,
  promptOverride = null,
}) {
  if (typeof provider !== 'function') throw new TypeError('citation fold: provider required');
  if (typeof embedder !== 'function') throw new TypeError('citation fold: embedder required for alignment');
  if (!Number.isInteger(maxAttempts) || maxAttempts <= 0) throw new TypeError('citation fold: maxAttempts must be positive');
  if (!Number.isInteger(maxTokens) || maxTokens <= 0) throw new TypeError('citation fold: maxTokens must be positive');
  const resolvedChunks = Array.isArray(chunks) ? chunks : buildRawChunks(String(sessionId), events).chunks;
  const resolvedTurnDocs = Array.isArray(turnDocs)
    ? turnDocs
    : resolveTurnDocs({ sessionId: String(sessionId), foldId: String(foldId), events, chunks: resolvedChunks, from, to });
  const attempts = [];
  let previousFailure = null;
  let previousErrors = [];
  let lastResponse = null;
  let lastProjection = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const attemptMaxTokens = citationAttemptMaxTokens(maxTokens, previousFailure);
    let response = null;
    try {
      response = await provider({
        prompt: citationRetryPrompt(previousFailure, previousErrors, citationRetrySourceHints(previousErrors, resolvedChunks), softUnitTarget, promptOverride),
        chunk: citationHostInput({ sourceView, previousBackgrounds, forgotten }), chunkId: foldId,
        sessionId, purpose: 'compaction', promptVersion: CITATION_PROMPT_VERSION,
        maxTokens: attemptMaxTokens, softUnitTarget, attempt,
      });
    } catch (error) {
      previousFailure = String(error?.message ?? error);
      previousErrors = [];
      const evidence = { attempt, ok: false, error: previousFailure, maxTokens: attemptMaxTokens };
      attempts.push(evidence);
      if (typeof onAttempt === 'function') onAttempt(evidence);
      continue;
    }
    lastResponse = response;
    const responseText = String(response?.text ?? '');
    const truncation = truncationError(response, attemptMaxTokens);
    const built = responseText.trim() && !truncation
      ? await buildBackgroundFirstProjection({
        summary: responseText, sessionId, foldId, turnDocs: resolvedTurnDocs, embedder, from, to,
      })
      : null;
    const projection = built?.projection ?? null;
    lastProjection = projection;
    const failure = !responseText.trim()
      ? 'empty-summary'
      : truncation ?? (built.errors.length > 0
        ? `background-first structure failed: ${built.errors.map(error => error.code).join(', ')}`
        : null);
    const evidence = {
      attempt, ok: !failure, usage: response?.usage ?? null, finishReason: response?.finishReason ?? null,
      maxTokens: attemptMaxTokens,
      acceptedUnits: projection?.units.length ?? built?.parsed?.units?.length ?? 0,
      invalidReferences: built?.errors?.length ?? 0,
      rejectedUnits: built?.errors?.filter(error => Number.isInteger(error.line)).length ?? 0,
      incompleteReferences: 0,
      unreferencedBlocks: 0,
      backgrounds: built?.parsed?.backgrounds?.length ?? 0,
      multiTurn: projection?.stats.multiTurn ?? 0,
      multiTurnCandidates: projection?.stats.multiTurnCandidates ?? 0,
      coverageIncomplete: projection?.stats.coverageIncomplete ?? 0,
      reviewUnits: projection?.stats.reviewUnits ?? 0,
      warnings: built?.parsed?.warnings ?? [],
      warningCount: built?.parsed?.warnings?.length ?? 0,
      alignmentVersion: CITATION_ALIGNMENT_VERSION,
      error: failure,
      errors: built?.errors ?? [],
      responseText,
    };
    attempts.push(evidence);
    if (typeof onAttempt === 'function') onAttempt(evidence);
    if (!failure) {
      return {
        text: built.materializedText, responseText, response, projection,
        attempts, backgrounds: built.parsed.backgrounds, coverage: built.coverage, review: built.review,
      };
    }
    previousFailure = failure;
    previousErrors = built?.errors ?? [];
  }
  const error = new Error(`citation fold: invalid summary for ${foldId}: ${previousFailure ?? 'unknown failure'}`);
  error.attempts = attempts;
  error.response = lastResponse;
  error.projection = lastProjection;
  throw error;
}
