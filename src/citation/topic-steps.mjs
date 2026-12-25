import { createHash } from 'node:crypto';
import {
  TOPIC_CITATION_PROMPT_VERSION, TOPIC_FACTS_PROMPT, TOPIC_FACTS_BUDGET_REVIEW_PROMPT,
  TOPIC_ASSIGNMENT_PROMPT, TOPIC_UPDATE_PROMPT, citationFactBudget, citationTopicBudget,
} from './fold.mjs';
import { buildBackgroundFirstProjection } from './alignment-v2.mjs';
import { citationSentenceTerminated } from './parse.mjs';
import { hashJsonStringBody } from './json-hash.mjs';

// Preserve the exact stage input JSON without repeatedly flattening the
// request and serializing the full prompt history. Parts meet at newlines.
function appendStageInput(hash, stage, prompt, parts) {
  hash.update(JSON.stringify({ stage, prompt }).slice(0, -1)).update(',"chunk":"');
  for (const part of parts) hashJsonStringBody(hash, part);
  hash.update('"}');
}
const factText = facts => facts.map(fact => `[Fact ${fact.id}]${fact.text}`).join('\n');
const materializeTopicText = value => String(value ?? '').replace(/\[Background\s+(\d+)\]/g, '[Topic $1]');

function cleanText(value) {
  let text = String(value ?? '').trim().replace(/^\uFEFF/, '');
  if (/^```(?:text|markdown)?\s*\n/.test(text) && text.endsWith('```')) {
    text = text.replace(/^```(?:text|markdown)?\s*\n/, '').replace(/\n```$/, '').trim();
  }
  return text;
}

const isFactsHeading = line => /^(?:\[Facts\]|Facts)$/.test(line.trim());
const isSeparator = line => /^(?:-{3,}|_{3,}|\*{3,})$/.test(line);

export function parseTopicFacts(value) {
  const text = cleanText(value);
  const lines = text.split(/\r?\n/);
  const section = lines.findIndex(isFactsHeading);
  const rows = section >= 0 ? lines.slice(section + 1) : lines;
  const facts = [];
  let current = null;
  for (const raw of rows) {
    const line = raw.trim();
    const match = line.match(/^\[Fact\s+(\d+)\]\s*(.*)$/i) || line.match(/^(\d+)[.)]\s+(.*)$/);
    const bullet = section >= 0 ? line.match(/^[-*+]\s+(.*)$/) : null;
    if (section >= 0 && !match && /^\[[^\]]+\]$/.test(line)) break;
    if (isSeparator(line)) continue;
    if (match || bullet) {
      current = match
        ? { id: Number(match[1]), text: String(match[2] ?? '').trim() }
        : { id: facts.length + 1, text: String(bullet[1] ?? '').trim() };
      facts.push(current);
    } else if (current && line && !/^\[[A-Za-z]/.test(line)) {
      current.text = `${current.text}\n${line}`.trim();
    }
  }
  if (!facts.length) throw new Error('missing [Facts] section or Fact rows');
  const ids = new Set();
  for (const fact of facts) {
    if (!fact.text) throw new Error(`empty Fact ${fact.id}`);
    if (ids.has(fact.id)) throw new Error(`duplicate Fact ${fact.id}`);
    ids.add(fact.id);
  }
  return facts.sort((a, b) => a.id - b.id);
}

const EMPTY_AFTER_FORGOTTEN = '[Facts]\n(none after forgotten exclusions)';

function parseFactsWithForgotten(value, hasForgotten) {
  if (hasForgotten && cleanText(value) === EMPTY_AFTER_FORGOTTEN) return [];
  return parseTopicFacts(value);
}

const TERMINATED_FACT_LINE = /[。！？][”’）)\]]?$/;
const NON_FACT_STRUCTURE_LINE = /^(?:#{1,6}\s|```|~~~|>|[*]{2}|(?:Activity|Current|Next|Name|Extends|Facts|注|备注|说明)\s*[:：])/i;
const EMPTY_PLACEHOLDER_LINE = /^(?:\s*\(\s*none[^)]*\)\s*|\s*(?:无|暂无|无事实|无相关事实|无内容)\s*[。.!！]?)$/i;

/**
 * Conservative fallback when the strict parser finds zero Fact rows because the
 * model omitted [Fact N] prefixes. Never rewrites text: it only numbers complete
 * lines that already form a Fact. Multi-line candidates must all end with a
 * sentence terminator so a wrapped sentence is never split into two facts.
 */
export function normalizeUnnumberedFacts(value) {
  try {
    parseTopicFacts(value);
    return null;
  } catch (error) {
    // Never reinterpret a duplicate id or an empty numbered row as free text.
    if (error.message !== 'missing [Facts] section or Fact rows') return null;
  }
  const lines = cleanText(value).split(/\r?\n/);
  const section = lines.findIndex(isFactsHeading);
  if (section < 0) return null;
  const rows = [];
  for (let index = section + 1; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (isFactsHeading(line)) return null;
    if (line.startsWith('[')) break;
    if (!line || isSeparator(line)) continue;
    if (NON_FACT_STRUCTURE_LINE.test(line) || EMPTY_PLACEHOLDER_LINE.test(line)) return null;
    rows.push(line);
  }
  if (rows.length === 0) return null;
  if (rows.length === 1) return { facts: [{ id: 1, text: rows[0] }], mode: 'single-line' };
  if (!rows.every(row => TERMINATED_FACT_LINE.test(row))) return null;
  return {
    facts: rows.map((text, index) => ({ id: index + 1, text })),
    mode: 'terminated-lines',
  };
}

export function parseBudgetReviewFacts(value) {
  try { return parseTopicFacts(value); } catch (originalError) {
    let rows;
    try { rows = JSON.parse(cleanText(value)); } catch { throw originalError; }
    if (!Array.isArray(rows) || rows.length === 0) throw originalError;
    const ids = new Set();
    const facts = rows.map(row => {
      const idMatch = String(row?.id ?? '').match(/^F?(\d+)$/i);
      if (!idMatch || row?.status !== 'PASS' || typeof row?.evidence !== 'string' || !row.evidence.trim()) {
        throw new Error('invalid JSON budget-review Fact');
      }
      const id = Number(idMatch[1]);
      if (ids.has(id)) throw new Error(`duplicate Fact ${id}`);
      ids.add(id);
      return { id, text: row.evidence.trim() };
    });
    return facts.sort((a, b) => a.id - b.id);
  }
}

function parseBlocks(value, pattern) {
  const blocks = [];
  let block = null, field = null;
  for (const raw of cleanText(value).split(/\r?\n/)) {
    const line = raw.trim();
    const match = line.match(pattern);
    if (match) {
      block = { slot: Number(match[1]), fields: {} };
      blocks.push(block); field = null; continue;
    }
    if (!block || !line || /^\[[A-Za-z]/.test(line)) continue;
    const fieldMatch = line.match(/^([A-Za-z]+)\s*:\s*(.*)$/);
    if (fieldMatch) {
      field = fieldMatch[1];
      block.fields[field] = String(fieldMatch[2] ?? '').trim();
    } else if (field) {
      block.fields[field] = `${block.fields[field] ?? ''}\n${line}`.trim();
    }
  }
  return blocks;
}

export function parseTopicAssignments(value) {
  const topics = parseBlocks(value, /^\[Topic\s+(\d+)\]$/i).map(topic => ({
    slot: topic.slot,
    name: String(topic.fields.Name ?? '').trim(),
    extends: String(topic.fields.Extends ?? '').trim(),
    factIds: [...String(topic.fields.Facts ?? '').matchAll(/Fact\s+(\d+)/gi)].map(match => Number(match[1])),
  }));
  if (!topics.length) throw new Error('missing Topic assignments');
  for (const topic of topics) if (!topic.name || !topic.extends) throw new Error(`incomplete Topic ${topic.slot}`);
  return topics.sort((a, b) => a.slot - b.slot);
}

export function parseTopicUpdates(value) {
  return parseBlocks(value, /^\[Topic\s+(\d+)\]$/i).map(topic => ({
    slot: topic.slot,
    activity: String(topic.fields.Activity ?? '').trim(),
    current: String(topic.fields.Current ?? '').trim(),
    next: String(topic.fields.Next ?? '').trim(),
  })).sort((a, b) => a.slot - b.slot);
}

function previousTopicNumbers(value) {
  const text = String(value ?? '').trim();
  if (/^new$/i.test(text)) return [];
  const numbers = [...text.matchAll(/Previous\s+Topic\s+(\d+)/gi)].map(match => Number(match[1]));
  if (!numbers.length) throw new Error(`invalid Extends value: ${text}`);
  return [...new Set(numbers)];
}

function truncationError(response, maxTokens) {
  const reason = response?.finishReason;
  const kind = String(typeof reason === 'string' ? reason : reason?.kind ?? '').toLowerCase();
  if (['length', 'max_tokens', 'max-tokens', 'token_limit', 'token-limit'].includes(kind)) return `provider finish reason: ${kind}`;
  const outputTokens = Number(response?.usage?.outputTokens);
  if (!kind && Number.isFinite(outputTokens) && outputTokens >= maxTokens) return `outputTokens ${outputTokens} reached maxTokens ${maxTokens}`;
  return null;
}

function normalizeAssignments(rawTopics, facts, topicLimit, previousBackgrounds) {
  const assignmentAudit = { duplicates: [], unknownFacts: [], unassigned: [], invalidExtends: [], emptyTopicsRemoved: [] };
  const validIds = new Set(facts.map(fact => fact.id));
  const seen = new Set();
  let assignments = [];
  for (const topic of rawTopics) {
    const factIds = [...new Set(topic.factIds)].filter(id => {
      if (!validIds.has(id)) { assignmentAudit.unknownFacts.push(id); return false; }
      if (seen.has(id)) { assignmentAudit.duplicates.push(id); return false; }
      seen.add(id); return true;
    });
    if (factIds.length) assignments.push({ ...topic, factIds });
    else assignmentAudit.emptyTopicsRemoved.push(topic.slot);
  }
  const unassigned = facts.map(fact => fact.id).filter(id => !seen.has(id));
  assignmentAudit.unassigned = unassigned;
  if (unassigned.length) assignments.push({ slot: 0, name: '待复核事项', extends: 'new', factIds: unassigned });
  assignments = assignments.map((topic, index) => ({ ...topic, slot: index + 1 }));
  const topicBudgetReview = {
    exceeded: assignments.length > topicLimit,
    attempts: 1,
    initialCount: assignments.length,
    finalCount: assignments.length,
  };
  for (const topic of assignments) {
    try {
      const refs = previousTopicNumbers(topic.extends);
      if (refs.some(slot => !previousBackgrounds.some(candidate => candidate.slot === slot))) throw new Error('unknown previous');
    } catch {
      assignmentAudit.invalidExtends.push({ slot: topic.slot, value: topic.extends });
      topic.extends = 'new';
    }
  }
  return { assignments, assignmentAudit, topicBudgetReview };
}

function addReview(projection, reason) {
  if (!projection.review.reasons.includes(reason)) projection.review.reasons.push(reason);
  projection.review.required = true;
}

export async function generateTopicCitationSummary({
  provider, embedder, sessionId, foldId, turnDocs, sourceView, sourceParts,
  previousBackgrounds = [], forgotten = [], from = null, to = null, maxAttempts = 3, maxTokens = 4096, onAttempt = null,
  promptOverride = null, signal = null,
}) {
  if (typeof provider !== 'function') throw new TypeError('citation fold: provider required');
  if (typeof embedder !== 'function') throw new TypeError('citation fold: embedder required for alignment');
  if (!Array.isArray(turnDocs)) throw new TypeError('citation fold: turnDocs required');
  signal?.throwIfAborted();
  const factLimit = citationFactBudget(turnDocs.length);
  const topicLimit = citationTopicBudget(turnDocs.length);
  const attempts = [];
  const stageHash = createHash('sha256').update('[');
  let globalAttempt = 0;
  let lastResponse = null;

  async function callStage(stage, prompt, chunk, parse, stageMaxAttempts = maxAttempts, retryFeedback = null, options = {}) {
    const { recover = null, formatRepairPrompt = null } = options;
    const throwIfAborted = () => {
      if (!signal?.aborted) return;
      try { signal.throwIfAborted(); }
      catch (error) {
        if (error && typeof error === 'object' && !Array.isArray(error.attempts)) error.attempts = [...attempts];
        throw error;
      }
    };
    const sent = [];
    const alreadySent = (prompt, chunk, tokens) => sent.some(request =>
      request.tokens === tokens && request.prompt === prompt && request.chunk === chunk);
    let failure = null;
    let stageLastResponse = null;
    for (let stageAttempt = 1; stageAttempt <= stageMaxAttempts; stageAttempt += 1) {
      throwIfAborted();
      globalAttempt += 1;
      const isTruncationFailure = Boolean(failure && /provider finish reason|reached maxTokens/.test(failure));
      const attemptTokens = isTruncationFailure ? Math.min(16384, maxTokens * 2) : maxTokens;
      const previousText = String(stageLastResponse?.text ?? '').trim();
      let attemptPrompt = prompt;
      let parts = Array.isArray(chunk) ? chunk : [chunk];
      if (failure && retryFeedback) {
        const feedback = retryFeedback({
          stage, failure, attempt: stageAttempt,
          previousText,
        });
        if (feedback?.prompt) attemptPrompt = `${prompt}\n\n${feedback.prompt}`;
        if (feedback?.chunk) parts = [...parts, '\n\n', feedback.chunk];
      }
      // Later format-only retries operate on the previous invalid output instead of
      // re-summarizing raw source, which also guarantees a different input from attempt 2.
      if (failure && !isTruncationFailure && stageAttempt >= 3 && typeof formatRepairPrompt === 'function' && previousText) {
        attemptPrompt = formatRepairPrompt({ stage, failure, attempt: stageAttempt, maxAttempts: stageMaxAttempts, previousText });
        parts = [`[待格式转换的上一次输出]\n${previousText}`];
      }
      const attemptChunk = parts.reduce((text, part) => text + part, '');
      // Never resend an identical (prompt, chunk, maxTokens) triple.
      if (alreadySent(attemptPrompt, attemptChunk, attemptTokens)) {
        attemptPrompt = `${attemptPrompt}\n\n[重试去重：本阶段第 ${stageAttempt} 次尝试（全局第 ${globalAttempt} 次）。此前相同输入未产出合格结果，请改变结构组织方式重新输出，切勿重复上一次无效文本。]`;
        let salt = 1;
        while (alreadySent(attemptPrompt, attemptChunk, attemptTokens)) {
          salt += 1;
          attemptPrompt = `${attemptPrompt}\n[请求序号 ${stageAttempt}.${salt}]`;
        }
      }
      sent.push({ prompt: attemptPrompt, chunk: attemptChunk, tokens: attemptTokens });
      if (globalAttempt > 1) stageHash.update(',');
      appendStageInput(stageHash, stage, attemptPrompt, parts);
      const structuralRetry = stage === '01-facts' && attempts.at(-1)?.stage === stage
        && attempts.at(-1)?.responseText && !isTruncationFailure;
      let response;
      try {
        response = await provider({
          prompt: attemptPrompt, chunk: attemptChunk, chunkId: foldId, sessionId, purpose: 'compaction',
          promptVersion: TOPIC_CITATION_PROMPT_VERSION, maxTokens: attemptTokens, attempt: globalAttempt,
          ...(structuralRetry ? { temperature: 0.2 } : {}),
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        throwIfAborted();
        failure = String(error?.message ?? error);
        const evidence = { attempt: globalAttempt, stage, ok: false, error: failure, maxTokens: attemptTokens };
        attempts.push(evidence);
        if (typeof onAttempt === 'function') onAttempt(evidence);
        continue;
      }
      throwIfAborted();
      lastResponse = response;
      stageLastResponse = response;
      const responseText = String(response?.text ?? '').trim();
      const truncation = truncationError(response, attemptTokens);
      let value = null;
      let recoveredFromError = null;
      let normalizationMode = null;
      if (responseText && !truncation) {
        try { value = parse(responseText); failure = null; }
        catch (error) {
          failure = String(error?.message ?? error);
          if (typeof recover === 'function' && (stageAttempt >= 2 || stageMaxAttempts === 1)) {
            const recovered = recover(responseText, { failure, stageAttempt });
            if (recovered && Array.isArray(recovered.value) && recovered.value.length > 0) {
              value = recovered.value;
              recoveredFromError = failure;
              normalizationMode = recovered.mode ?? null;
              failure = null;
            }
          }
        }
      } else {
        failure = truncation ?? 'empty-summary';
      }
      const evidence = {
        attempt: globalAttempt, stage, ok: !failure, usage: response?.usage ?? null,
        finishReason: response?.finishReason ?? null, maxTokens: attemptTokens,
        acceptedUnits: stage.startsWith('01') && value ? value.length : 0,
        backgrounds: stage === '02-topic-assignment' && value ? value.assignments.length : 0,
        responseText, error: failure,
        ...(recoveredFromError ? { recovered: true, recoveredFromError, normalizationMode } : {}),
      };
      attempts.push(evidence);
      if (typeof onAttempt === 'function') onAttempt(evidence);
      if (!failure) return { value, response };
    }
    const error = new Error(`citation fold: invalid summary for ${foldId}: ${stage}: ${failure ?? 'unknown failure'}`);
    error.attempts = attempts;
    error.response = stageLastResponse ?? lastResponse;
    throw error;
  }

  // Generate normally. Forgotten identities are mapped onto this projection
  // afterwards by rebuild.mjs, never supplied as generation exclusions.
  const rawChunk = ['[Current Raw Turns]\n', ...(sourceParts ?? [String(sourceView)])];
  const factCharBudget = factLimit * 50;
  const topicCharBudget = topicLimit * 100;
  let factPrefixNormalization = null;
  const factsBasePrompt = (typeof promptOverride === 'string' && promptOverride.trim() ? promptOverride : TOPIC_FACTS_PROMPT)
    .replaceAll('{{factLimit}}', String(factLimit))
    .replaceAll('{{factCharBudget}}', String(factCharBudget));
  const extracted = await callStage(
    '01-facts', factsBasePrompt, rawChunk,
    text => parseFactsWithForgotten(text, forgotten.length > 0),
    maxAttempts,
    ({ failure, previousText, attempt }) => ({
      prompt: `上一次 Facts 输出结构无效：${failure}。请只修正输出结构，保留事实语义与数量。逐条使用 [Fact N] 编号，严格按以下格式输出：\n[Facts]\n[Fact 1]……\n[Fact 2]……\n...\n[Fact N]……\n每条 Fact 一行或明确续行；不得改变本质或上限语义，不得删除、合并或新增事实。只输出 Facts。${attempt >= 3 ? `\n（第 ${attempt} 次修正：不要重复上一次的无效格式；若仍是纯前缀缺失，逐行为事实补上 [Fact 1] 起始的连续编号，不改写句子。）` : ''}`,
      chunk: previousText ? `[上一次无效的 Facts 输出]\n${previousText}` : null,
    }),
    {
      recover: (text, info) => {
        const normalized = normalizeUnnumberedFacts(text);
        if (!normalized) return null;
        factPrefixNormalization = { ...normalized, error: info.failure };
        return { value: normalized.facts, mode: normalized.mode };
      },
      formatRepairPrompt: ({ failure, attempt, maxAttempts: limit }) => `任务：把上一次未通过结构校验的 Facts 输出做纯格式转换（第 ${attempt}/${limit} 次尝试）。上一次失败原因：${failure}。\n要求：\n1. 只输出一个 [Facts] 段，不要输出其他章节、解释或 Markdown 代码围栏。\n2. 每一条事实独占一行，行首依次写 [Fact 1]、[Fact 2]……连续编号（格式：[Fact 1]事实原文，下一行 [Fact 2]事实原文）。\n3. 逐字保留事实文本与条数，不重新总结原文、不改写、不合并、不增删事实；折行续句合并回同一行事实。`,
    },
  );
  let parsedFacts = extracted.value;
  let factBudgetReview = { exceeded: false, attempts: 1, initialCount: parsedFacts.length, finalCount: parsedFacts.length };
  if (parsedFacts.length === 0) {
    const responseText = EMPTY_AFTER_FORGOTTEN;
    const built = await buildBackgroundFirstProjection({
      summary: responseText, sessionId, foldId, turnDocs, embedder, from, to, allowForgottenEmpty: true,
    });
    if (built.errors.length) throw new Error(`citation fold: invalid empty forgotten projection for ${foldId}`);
    const projection = built.projection;
    projection.promptVersion = TOPIC_CITATION_PROMPT_VERSION;
    projection.factLimit = factLimit;
    projection.topicLimit = topicLimit;
    projection.factBudgetReview = factBudgetReview;
    projection.topicBudgetReview = { exceeded: false, attempts: 0, initialCount: 0, finalCount: 0 };
    projection.assignmentAudit = { duplicates: [], unknownFacts: [], unassigned: [], invalidExtends: [], emptyTopicsRemoved: [] };
    projection.topicUpdateAudit = { fallbacks: [] };
    projection.forgottenEmpty = true;
    projection.stageHostInputSha256 = stageHash.update(']').digest('hex');
    addReview(projection, 'forgotten-empty-fold');
    return {
      text: built.materializedText, responseText, response: lastResponse, projection,
      attempts, backgrounds: built.parsed.backgrounds, coverage: built.coverage, review: projection.review,
      stageHostInputSha256: projection.stageHostInputSha256,
    };
  }
  if (parsedFacts.length > factLimit) {
    const reviewPrompt = TOPIC_FACTS_BUDGET_REVIEW_PROMPT
      .replaceAll('{{factCount}}', String(parsedFacts.length))
      .replaceAll('{{softBudget}}', String(factLimit))
      .replaceAll('{{factCharBudget}}', String(factCharBudget));
    const reviewChunk = [...rawChunk, `\n\n[Candidate Facts]\n${factText(parsedFacts)}`];
    const candidateIds = new Set(parsedFacts.map(fact => fact.id));
    const parseReview = text => {
      const reviewed = parseBudgetReviewFacts(text);
      if (reviewed.some(fact => !candidateIds.has(fact.id))) throw new Error('unknown budget-review Fact id');
      return reviewed;
    };
    try {
      const reviewed = await callStage(
        '01r-budget-review', reviewPrompt, reviewChunk, parseReview, 2,
        ({ failure, previousText }) => ({
          prompt: `上一次预算复核输出无效：${failure}。请只输出 JSON 数组，每项为 {"id":"F1","status":"PASS","evidence":"..."}；保留条目沿用原 Fact 编号，按原规则去重压缩，允许合并内容，但不得使用候选之外的编号，也不要返回散文或 Markdown。`,
          chunk: previousText ? `[上一次无效的预算复核输出]\n${previousText}` : null,
        }),
      );
      factBudgetReview = {
        exceeded: reviewed.value.length > factLimit,
        attempts: 1 + attempts.filter(attempt => attempt.stage === '01r-budget-review').length,
        initialCount: parsedFacts.length, finalCount: reviewed.value.length,
        reviewInvalid: false,
      };
      parsedFacts = reviewed.value;
    } catch (error) {
      factBudgetReview = {
        exceeded: true,
        attempts: 1 + attempts.filter(attempt => attempt.stage === '01r-budget-review').length,
        initialCount: parsedFacts.length, finalCount: parsedFacts.length,
        reviewInvalid: true, reviewError: String(error?.message ?? error),
      };
    }
  }
  const facts = parsedFacts.map((fact, index) => ({ id: index + 1, text: fact.text }));
  const previousText = previousBackgrounds.length
    ? previousBackgrounds.map(topic => `[Previous Topic ${topic.slot}]\n${topic.text}`).join('\n\n') : '(empty)';
  const assignmentChunk = `[Current Facts]\n${factText(facts)}\n\n[Previous Topics]\n${previousText}`;
  let topicOverBudgetCount = 0;
  let topicInitialCount = null;
  const assigned = await callStage(
    '02-topic-assignment', TOPIC_ASSIGNMENT_PROMPT.replaceAll('{{topicLimit}}', String(topicLimit)), assignmentChunk,
    text => {
      const normalized = normalizeAssignments(parseTopicAssignments(text), facts, topicLimit, previousBackgrounds);
      if (topicInitialCount === null) topicInitialCount = normalized.assignments.length;
      if (normalized.topicBudgetReview.exceeded) {
        topicOverBudgetCount += 1;
        if (topicOverBudgetCount === 1 && maxAttempts > 1) {
          throw new Error(`Topics limit: ${normalized.assignments.length} > ${topicLimit}`);
        }
      }
      return normalized;
    },
    maxAttempts,
    ({ failure, previousText }) => ({
      prompt: failure.startsWith('Topics limit:')
        ? `上一次 Topic 分配超出数量上限：${failure}。请合并到最多 ${topicLimit} 个 Topic，每条 Fact 恰好归入一个 Topic，不得丢弃、重复或新增 Fact。若本次仍超限，将完整保留并标记复核。只输出修正后的 Topic 分配。`
        : `上一次 Topic 分配必须修正：${failure}。请修正结构错误；保持每条 Fact 恰好归入一个 Topic，不得丢弃、重复或新增 Fact。只输出修正后的 Topic 分配。`,
      chunk: previousText ? `[上一次无效的 Topic 分配]\n${previousText}` : null,
    }),
  );
  const { assignments, assignmentAudit, topicBudgetReview } = assigned.value;
  topicBudgetReview.attempts = attempts.filter(attempt => attempt.stage === '02-topic-assignment').length;
  topicBudgetReview.initialCount = topicInitialCount ?? assignments.length;
  const usedPrevious = new Set();
  for (const topic of assignments) for (const slot of previousTopicNumbers(topic.extends)) usedPrevious.add(slot);
  const assignmentText = assignments.map(topic => `[Topic ${topic.slot}]\nName: ${topic.name}\nExtends: ${topic.extends}\nFacts: ${topic.factIds.map(id => `Fact ${id}`).join(', ')}`).join('\n\n');
  const relevantPrevious = previousBackgrounds.filter(topic => usedPrevious.has(topic.slot));
  const updateChunk = [...rawChunk, `\n\n[Topic Assignments]\n${assignmentText}\n\n[Current Facts]\n${factText(facts)}\n\n[Previous Topics]\n${relevantPrevious.length ? relevantPrevious.map(topic => `[Previous Topic ${topic.slot}]\n${topic.text}`).join('\n\n') : '(empty)'}`];
  const updated = await callStage(
    '03-topic-update', TOPIC_UPDATE_PROMPT.replaceAll('{{topicCharBudget}}', String(topicCharBudget)),
    updateChunk, parseTopicUpdates,
  );
  const updateMap = new Map(updated.value.map(update => [update.slot, update]));
  const topicUpdateAudit = { fallbacks: [] };
  const updates = assignments.map(assignment => {
    const update = updateMap.get(assignment.slot) ?? { activity: '', current: '', next: '' };
    const fields = [];
    if (!update.activity) fields.push('Activity');
    if (!update.current) fields.push('Current');
    if (!update.next) fields.push('Next');
    if (fields.length) topicUpdateAudit.fallbacks.push({ slot: assignment.slot, fields });
    return {
      slot: assignment.slot,
      activity: update.activity || assignment.name,
      current: update.current || '见该 Topic 的 Facts。',
      next: update.next || '无',
    };
  });

  const lines = [];
  for (const update of updates) {
    lines.push(`[Background ${update.slot}]`, `Activity: ${update.activity}`, `Current: ${update.current}`, `Next: ${update.next}`, '');
  }
  lines.push('[Facts]');
  for (const assignment of assignments) {
    for (const id of assignment.factIds) {
      const fact = facts.find(candidate => candidate.id === id);
      let text = fact.text.replace(/\s*\n\s*/g, ' ').trim();
      if (!citationSentenceTerminated(text)) text += '。';
      lines.push(`[Background ${assignment.slot}]${text}`);
    }
  }
  const responseText = lines.join('\n');
  const built = await buildBackgroundFirstProjection({ summary: responseText, sessionId, foldId, turnDocs, embedder, from, to });
  if (built.errors.length) {
    const error = new Error(`citation fold: invalid summary for ${foldId}: assembled projection: ${built.errors.map(item => item.code).join(', ')}`);
    error.attempts = attempts;
    throw error;
  }
  const projection = built.projection;
  projection.promptVersion = TOPIC_CITATION_PROMPT_VERSION;
  projection.factLimit = factLimit;
  projection.topicLimit = topicLimit;
  projection.factBudgetReview = factBudgetReview;
  projection.topicBudgetReview = topicBudgetReview;
  projection.assignmentAudit = assignmentAudit;
  projection.topicUpdateAudit = topicUpdateAudit;
  projection.stageHostInputSha256 = stageHash.update(']').digest('hex');
  if (factPrefixNormalization) {
    projection.factPrefixNormalization = {
      mode: factPrefixNormalization.mode, count: factPrefixNormalization.facts.length,
      fromError: factPrefixNormalization.error,
    };
    projection.review.warnings.push({
      code: 'fact-prefix-normalized', count: factPrefixNormalization.facts.length,
      mode: factPrefixNormalization.mode,
    });
    addReview(projection, 'fact-prefix-normalized');
  }
  if (factBudgetReview.exceeded) {
    projection.review.warnings.push({ code: 'fact-budget-exceeded', count: facts.length, limit: factLimit });
    addReview(projection, 'fact-budget-exceeded');
  }
  if (factBudgetReview.reviewInvalid) {
    projection.review.warnings.push({ code: 'fact-budget-review-invalid', count: facts.length, limit: factLimit });
    addReview(projection, 'fact-budget-review-invalid');
  }
  if (topicBudgetReview.exceeded) {
    projection.review.warnings.push({ code: 'topic-budget-exceeded', count: topicBudgetReview.finalCount, limit: topicLimit });
    addReview(projection, 'topic-budget-exceeded');
  }
  if (Object.values(assignmentAudit).some(rows => rows.length) || topicUpdateAudit.fallbacks.length) {
    addReview(projection, 'topic-structure-review');
  }
  if (attempts.length) {
    attempts.at(-1).acceptedUnits = projection.units.length;
    attempts.at(-1).backgrounds = projection.backgrounds.length;
  }
  return {
    text: materializeTopicText(built.materializedText), responseText: materializeTopicText(responseText), response: lastResponse, projection,
    attempts, backgrounds: built.parsed.backgrounds, coverage: built.coverage, review: projection.review,
    stageHostInputSha256: projection.stageHostInputSha256,
  };
}
