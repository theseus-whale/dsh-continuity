import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { generateTopicCitationSummary, normalizeUnnumberedFacts } from '../src/citation/topic-steps.mjs';
import { TOPIC_CITATION_PROMPT_VERSION, buildCitationFoldPlans, citationFactBudget } from '../src/citation/fold.mjs';
import { createCitationRebuildService } from '../src/citation/rebuild.mjs';
import { createHostRebuildService } from '../src/fullseed/host-rebuild.mjs';
import { createFullseedLlmProvider } from '../src/fullseed/llm-adapter.mjs';
import { createMemoryRebuildTool, MEMORY_REBUILD_TOOL_TIMEOUT_MS } from '../src/fullseed/host-rebuild-tool.mjs';
import { readCitationShadow } from '../src/citation/store.mjs';

const EMBEDDING = { model: 'test', revision: '1', dimensions: 64 };

// Content-only character unigram + bigram hash vector so any Fact taken verbatim from
// a turn aligns with that turn without keyword-specific fixtures.
const embedder = async text => {
  const source = String(text ?? '').replace(/\s+/g, '');
  const vector = new Array(64).fill(0);
  const add = token => {
    let hash = 2166136261 >>> 0;
    for (let index = 0; index < token.length; index += 1) {
      hash ^= token.charCodeAt(index);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    vector[hash % 64] += 1;
  };
  for (const ch of source) add(ch);
  for (let index = 0; index + 2 <= source.length; index += 1) add(source.slice(index, index + 2));
  const norm = Math.hypot(...vector) || 1;
  return vector.map(value => value / norm);
};

const REPORT_LINES = [
  'Qwen-Image-2.1扩散模型INT8版7.26GB，BF16版14.2GB。',
  '文字编码器为Qwen3-VL 8B，有BF16、INT8、W4A8变体。',
  '授权为Qwen Research License，默认仅限非商用研究评估。',
  '8GB显存可用约7.5GB，需CPU offload，速度未实测。',
  '搬家分三步：装包重启、新建continuity会话试跑、改配置。',
  '下一步：写搬家步骤文档放桌面并安装插件供测试。',
];
const REPORT_UNNUMBERED = `[Facts]\n${REPORT_LINES.join('\n')}`;

const factRows = count => Array.from({ length: count }, (_, index) => `[Fact ${index + 1}]记录苹果方案第 ${index + 1} 条事实。`).join('\n');
const assignmentFor = (chunk, countHint = null) => {
  const section = String(chunk).split('[Previous Topics]')[0];
  const ids = [...new Set([...section.matchAll(/\[Fact (\d+)\]/g)].map(match => Number(match[1])))].sort((a, b) => a - b);
  const list = ids.length > 0 ? ids : Array.from({ length: countHint ?? 1 }, (_, index) => index + 1);
  return `[Topic 1]\nName: 方案记录\nExtends: new\nFacts: ${list.map(id => `Fact ${id}`).join(', ')}`;
};
const updateText = '[Topic 1]\nActivity: 记录苹果与方案要点。\nCurrent: 方案事实已记录并确认。\nNext: 按既定方案继续执行。';

const okResponse = text => ({ text, finishReason: { kind: 'stop' } });

function classifyStage(prompt) {
  if (prompt.startsWith('任务：复核候选 Facts')) return '01r';
  if (prompt.startsWith('任务：将 Current Facts')) return '02';
  if (prompt.startsWith('任务：根据本折全文')) return '03';
  return '01';
}

/**
 * Build a session with one compaction fold per entry of foldTurnTexts.
 * Each inner array holds turn texts (each turn is a user message + assistant echo).
 */
function sessionWithFolds(foldTurnTexts, sessionId = 's1') {
  const events = [];
  let seq = 1;
  foldTurnTexts.forEach((turnTexts, foldIndex) => {
    const from = seq;
    for (const text of turnTexts) {
      events.push({ seq: seq++, type: 'user/message', data: { message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } } });
      events.push({ seq: seq++, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: `已记录。${text}` }] } } });
    }
    const to = seq - 1;
    events.push({
      seq: seq++,
      type: 'compaction/summary',
      data: { compactionId: `fold-${foldIndex + 1}`, from, to, summary: [{ type: 'text', text: turnTexts.join(' ') }] },
    });
  });
  const foldIds = buildCitationFoldPlans({ sessionId, events }).plans.map(plan => plan.foldId);
  return { events, foldIds };
}

function tempHome(label) {
  const root = path.resolve('.test-temp', `citation-5124-${label}`);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('5.1.24 normalizeUnnumberedFacts accepts only clean [Facts] bare lines and never rewrites text', () => {
  const report = normalizeUnnumberedFacts(REPORT_UNNUMBERED);
  assert.equal(report.mode, 'terminated-lines');
  assert.deepEqual(report.facts, REPORT_LINES.map((text, index) => ({ id: index + 1, text })));

  const single = normalizeUnnumberedFacts('[Facts]\n用户只要求先备份再改配置');
  assert.equal(single.mode, 'single-line');
  assert.deepEqual(single.facts, [{ id: 1, text: '用户只要求先备份再改配置' }]);

  assert.equal(normalizeUnnumberedFacts('[Facts]\n第一行没有句号\n第二行也没有句号'), null, 'multi-line without sentence terminators must not be guessed');
  assert.equal(normalizeUnnumberedFacts('没有 Facts 分节的第一句话。'), null);
  assert.equal(normalizeUnnumberedFacts('[Facts]\n[Fact 1]已有编号的事实。'), null, 'already-valid numbered Facts parse strictly');
  assert.equal(normalizeUnnumberedFacts('[Facts]\n- 已有 bullet 的事实。\n- 第二条。'), null, 'bullet lists already parse strictly');
  assert.deepEqual(normalizeUnnumberedFacts('[Facts]\n第一条事实。\n[Notes]\n备注').facts, [{ id: 1, text: '第一条事实。' }], 'stops at a bracket section header like [Notes] without swallowing notes');
  assert.equal(normalizeUnnumberedFacts('[Facts]\nActivity: 混合了 Topic 字段。\n第二条事实。'), null);
  assert.equal(normalizeUnnumberedFacts('[Facts]\n注：这是说明而不是事实。\n第二条事实。'), null);
  assert.equal(normalizeUnnumberedFacts('[Facts]\n(none)\n第二条事实。'), null);
  assert.equal(normalizeUnnumberedFacts('[Facts]\n无\n第二条事实。'), null);
  assert.deepEqual(normalizeUnnumberedFacts('[Facts]\n第一条事实。').facts, [{ id: 1, text: '第一条事实。' }]);
  assert.deepEqual(normalizeUnnumberedFacts(`[Facts]\n${REPORT_LINES[0]}\n${REPORT_LINES[1]}\n\n[Notes]\n后续说明`).facts.length, 2, 'stops cleanly at a following bracket section when rows are valid');
});

test('5.1.24 report reproduction: identical unnumbered 6-line Facts recover on attempt 2 without rewriting', async () => {
  const turnDocs = REPORT_LINES.map((text, index) => ({
    turnId: `turn-${String(index + 1).padStart(6, '0')}`, seqStart: index * 2 + 1, seqEnd: index * 2 + 2, text: `${text}\n已记录。${text}`,
  }));
  const sourceView = turnDocs.map(turn => `[seq ${turn.seqStart}-${turn.seqEnd}｜${turn.turnId}]\n${turn.text}`).join('\n\n');
  const factCalls = [];
  let assignmentCalls = 0;
  const generated = await generateTopicCitationSummary({
    embedder, sessionId: 's1', foldId: 'fold-b', turnDocs, sourceView,
    provider: async ({ prompt, chunk }) => {
      const stage = classifyStage(prompt);
      if (stage === '01') {
        factCalls.push({ prompt, chunk });
        return okResponse(REPORT_UNNUMBERED);
      }
      if (stage === '02') { assignmentCalls += 1; return okResponse(assignmentFor(chunk, 6)); }
      return okResponse(updateText);
    },
  });
  assert.equal(factCalls.length, 2, 'attempt 1 strict-fails; attempt 2 normalizes and succeeds');
  assert.notEqual(factCalls[1].prompt, factCalls[0].prompt, 'attempt 2 carries retry feedback, not a byte-identical cached request');
  assert.equal(assignmentCalls, 1);
  assert.equal(generated.projection.units.length, 6);
  assert.deepEqual(generated.projection.units.map(unit => unit.text), REPORT_LINES, 'Fact text is verbatim, never rewritten');
  assert.deepEqual(generated.projection.factPrefixNormalization, {
    mode: 'terminated-lines', count: 6, fromError: generated.projection.factPrefixNormalization.fromError,
  });
  assert.match(generated.projection.factPrefixNormalization.fromError, /Facts/i);
  assert.equal(generated.projection.review.reasons.includes('fact-prefix-normalized'), true);
  assert.equal(generated.projection.review.warnings.some(warning => warning.code === 'fact-prefix-normalized' && warning.count === 6), true);
  const factsAttempts = generated.attempts.filter(attempt => attempt.stage === '01-facts');
  assert.equal(factsAttempts.length, 2);
  assert.equal(factsAttempts[0].ok, false);
  assert.equal(factsAttempts[1].ok, true);
  assert.equal(factsAttempts[1].recovered, true);
  assert.equal(factsAttempts[1].normalizationMode, 'terminated-lines');
  assert.equal(factsAttempts[1].responseText, REPORT_UNNUMBERED, 'responseText preserves the raw model output');
});

test('5.1.24 single-line unnumbered Fact recovers on attempt 2 as single-line', async () => {
  const turnDocs = [{ turnId: 'turn-000001', seqStart: 1, seqEnd: 2, text: '苹果方案已经确定采用。\n苹果方案已经确定采用。' }];
  let factCalls = 0;
  const generated = await generateTopicCitationSummary({
    embedder, sessionId: 's1', foldId: 'f-single', turnDocs, sourceView: '苹果方案已经确定采用。',
    provider: async ({ prompt, chunk }) => {
      const stage = classifyStage(prompt);
      if (stage === '01') { factCalls += 1; return okResponse('[Facts]\n苹果方案已经确定采用'); }
      if (stage === '02') return okResponse(assignmentFor(chunk, 1));
      return okResponse(updateText);
    },
  });
  assert.equal(factCalls, 2);
  assert.equal(generated.projection.units.length, 1);
  assert.equal(generated.projection.factPrefixNormalization.mode, 'single-line');
  assert.equal(generated.projection.review.reasons.includes('fact-prefix-normalized'), true);
});

test('5.1.24 multi-line without sentence terminators is not auto-accepted on attempt 2; attempt 3 uses pure format repair', async () => {
  const turnDocs = [{ turnId: 'turn-000001', seqStart: 1, seqEnd: 2, text: '用户要求把记忆宫殿的重建任务拆成三步执行第一步先备份\n已记录' }];
  const prompts = [];
  const chunks = [];
  let factCalls = 0;
  const generated = await generateTopicCitationSummary({
    embedder, sessionId: 's1', foldId: 'f-format', turnDocs, sourceView: turnDocs[0].text,
    provider: async ({ prompt, chunk }) => {
      const stage = classifyStage(prompt);
      if (stage === '01') {
        factCalls += 1;
        prompts.push(prompt);
        chunks.push(chunk);
        if (factCalls <= 2) return okResponse('[Facts]\n用户要求把记忆宫殿的重建任务\n拆成三步执行第一步先备份');
        return okResponse('[Facts]\n[Fact 1]用户要求把记忆宫殿的重建任务拆成三步执行，第一步先备份。');
      }
      if (stage === '02') return okResponse(assignmentFor(chunk, 1));
      return okResponse(updateText);
    },
  });
  assert.equal(factCalls, 3);
  assert.notEqual(prompts[2], prompts[1]);
  assert.notEqual(chunks[2], chunks[1]);
  assert.match(prompts[2], /纯格式转换/);
  assert.match(chunks[2], /^\[待格式转换的上一次输出\]\n/);
  assert.equal(generated.projection.factPrefixNormalization, undefined, 'model repaired format itself, no prefix normalization review');
  assert.equal(generated.projection.review.reasons.includes('fact-prefix-normalized'), false);
});

test('5.1.24 attempt 3 format-repair returning recoverable unnumbered lines falls back to deterministic normalization', async () => {
  const turnDocs = REPORT_LINES.map((text, index) => ({ turnId: `t${index + 1}`, seqStart: index + 1, seqEnd: index + 1, text }));
  let factCalls = 0;
  const generated = await generateTopicCitationSummary({
    embedder, sessionId: 's1', foldId: 'f-fallback3', turnDocs, sourceView: REPORT_LINES.join('\n'),
    provider: async ({ prompt, chunk }) => {
      const stage = classifyStage(prompt);
      if (stage === '01') {
        factCalls += 1;
        // Attempts 1-2 have no sentence terminators so recover() cannot accept them;
        // after format repair on attempt 3 the model returns the 6 terminated bare lines.
        return okResponse(factCalls < 3
          ? '[Facts]\n第一行没有句号也不是完整句\n第二行同样没有结束标点'
          : REPORT_UNNUMBERED);
      }
      if (stage === '02') return okResponse(assignmentFor(chunk, 6));
      return okResponse(updateText);
    },
  });
  assert.equal(factCalls, 3);
  assert.equal(generated.projection.units.length, 6);
  assert.equal(generated.projection.factPrefixNormalization.mode, 'terminated-lines');
  const factsAttempts = generated.attempts.filter(attempt => attempt.stage === '01-facts');
  assert.deepEqual(factsAttempts.map(attempt => attempt.recovered === true), [false, false, true]);
});

test('5.1.24 non-prefix retry dedupe never sends identical (prompt, chunk) twice when model repeats itself', async () => {
  const turnDocs = [{ turnId: 'turn-000001', seqStart: 1, seqEnd: 2, text: '记录苹果方案\n已记录苹果方案' }];
  const assignmentCalls = [];
  await assert.rejects(generateTopicCitationSummary({
    embedder, sessionId: 's1', foldId: 'f-dedupe2', turnDocs, sourceView: turnDocs[0].text, maxAttempts: 3,
    provider: async ({ prompt, chunk, maxTokens }) => {
      const stage = classifyStage(prompt);
      if (stage === '01') return okResponse(factRows(1));
      if (stage === '02') {
        assignmentCalls.push({ prompt, chunk, maxTokens });
        return okResponse('完全相同的无效 Topic 分配输出');
      }
      return okResponse(updateText);
    },
  }), /02-topic-assignment/);
  assert.equal(assignmentCalls.length, 3);
  const keys = assignmentCalls.map(call => JSON.stringify([call.prompt, call.chunk, call.maxTokens]));
  assert.equal(new Set(keys).size, 3, 'all three assignment attempts have pairwise distinct (prompt, chunk, maxTokens)');
  assert.match(assignmentCalls[2].prompt, /重试去重/, 'third attempt triggers explicit dedupe notice when feedback alone would repeat attempt 2');
});

test('5.1.24 promptOverride replaces the 01-facts base prompt verbatim (apart from budget placeholders)', async () => {
  const turnDocs = [{ turnId: 'turn-000001', seqStart: 1, seqEnd: 2, text: '记录苹果方案\n已记录苹果方案' }];
  const seenPrompts = [];
  await generateTopicCitationSummary({
    embedder, sessionId: 's1', foldId: 'f-override', turnDocs, sourceView: turnDocs[0].text,
    promptOverride: 'CUSTOM V31 FACTS PROMPT 预算 {{factLimit}}',
    provider: async ({ prompt, chunk }) => {
      const stage = classifyStage(prompt);
      if (stage === '01') { seenPrompts.push(prompt); return okResponse(factRows(1)); }
      if (stage === '02') return okResponse(assignmentFor(chunk, 1));
      return okResponse(updateText);
    },
  });
  assert.equal(seenPrompts.length, 1);
  assert.equal(seenPrompts[0], `CUSTOM V31 FACTS PROMPT 预算 ${citationFactBudget(turnDocs.length)}`);
});

test('5.1.24 llm-adapter forwards signal to llm.stream and stops consuming on abort', async () => {
  const controller = new AbortController();
  let streamOpts = null;
  let streamCleanedUp = false;
  const llm = {
    async *stream(options) {
      streamOpts = options;
      try {
        yield { type: 'text-delta', text: 'partial' };
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('llm.stream was never aborted')), 3000);
          const onAbort = () => { clearTimeout(timer); reject(options.signal.reason ?? new Error('aborted')); };
          if (options.signal?.aborted) onAbort();
          else options.signal?.addEventListener('abort', onAbort, { once: true });
        });
      } finally {
        streamCleanedUp = true;
      }
    },
  };
  const provider = createFullseedLlmProvider({ llm, provider: 'deepseek-official', model: 'deepseek-flash' });
  const pending = provider({ prompt: 'p', chunk: 'c', sessionId: 's1', signal: controller.signal });
  setTimeout(() => controller.abort(new Error('caller cancelled')), 20);
  const started = Date.now();
  await assert.rejects(pending, /caller cancelled|aborted/i);
  assert.ok(Date.now() - started < 1500, 'aborted stream must settle promptly');
  assert.equal(streamOpts.signal, controller.signal);
  assert.equal(streamCleanedUp, true, 'underlying stream loop is closed, not orphaned');
});

test('5.1.24 memory_rebuild tool timeout is 900s and only probe receives exec.signal', async () => {
  const controller = new AbortController();
  const calls = [];
  const mockService = {
    async probe(sessionId, options) { calls.push({ action: 'probe', sessionId, options }); return { status: 'complete', writes: 0 }; },
    async start(sessionId, options) { calls.push({ action: 'start', sessionId, options }); return { status: 'running', jobId: 'j1' }; },
  };
  const tool = createMemoryRebuildTool({ resolveService: () => mockService });
  assert.equal(MEMORY_REBUILD_TOOL_TIMEOUT_MS, 900_000);
  assert.equal(tool.timeoutMs, 900_000);
  assert.match(tool.help, /900000ms|15 分钟/);
  const exec = { agent: { session: { id: 's1' } }, signal: controller.signal };
  await tool.execute({ action: 'probe' }, exec);
  await tool.execute({ action: 'start' }, exec);
  await tool.execute({ action: 'resume', jobId: 'j1' }, exec);
  assert.equal(calls[0].options.signal, controller.signal);
  assert.equal(calls[1].options?.signal, undefined, 'start never binds job lifetime to tool call signal');
  assert.equal(calls[2].options.resume, true);
  assert.equal(calls[2].options?.signal, undefined, 'resume never binds job lifetime to tool call signal');
});

function hangingLlm(streamState) {
  return {
    async *stream(options) {
      streamState.calls += 1;
      streamState.signals.push(options.signal);
      try {
        yield { type: 'text-delta', text: '[Facts]\n' };
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('stream was not aborted within 5s')), 5000);
          const onAbort = () => { clearTimeout(timer); reject(options.signal.reason ?? new Error('aborted')); };
          if (options.signal?.aborted) onAbort();
          else options.signal?.addEventListener('abort', onAbort, { once: true });
        });
      } finally {
        streamState.settled += 1;
      }
    },
  };
}

test('5.1.24 probe end-to-end timeout aborts the underlying Host model stream and writes nothing', async () => {
  const home = tempHome('probe-timeout');
  const { events } = sessionWithFolds([['记录苹果方案']]);
  const streamState = { calls: 0, signals: [], settled: 0 };
  const provider = createFullseedLlmProvider({ llm: hangingLlm(streamState), provider: 'deepseek-official', model: 'deepseek-flash' });
  const service = createHostRebuildService({
    home, sessionQuery: { readSession: async () => ({ events }) }, provider, embedder,
    citationShadow: { enabled: true, probeTimeoutMs: 150, embedding: EMBEDDING },
  });
  const tool = createMemoryRebuildTool({ resolveService: () => service });
  const startedAt = Date.now();
  const raw = await tool.execute({ action: 'probe' }, { agent: { session: { id: 's1' } } });
  const elapsed = Date.now() - startedAt;
  const result = JSON.parse(raw);
  assert.equal(result.status, 'failed');
  assert.equal(result.aborted, true);
  assert.equal(result.timeout, true);
  assert.equal(result.probeTimeoutMs, 150);
  assert.equal(result.maxAttempts, 3);
  assert.ok(elapsed < 3000, `probe timeout should fire near 150ms, took ${elapsed}ms`);
  assert.equal(streamState.calls, 1);
  assert.equal(streamState.settled, 1, 'timed-out LLM stream was actually terminated');
  assert.equal(streamState.signals[0].aborted, true);
  const stateFile = path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow', 'state.json');
  assert.equal(fs.existsSync(stateFile), false);
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

test('5.1.24 probe end-to-end external exec.signal cancels immediately with timeout=false and terminates stream', async () => {
  const home = tempHome('probe-external-abort');
  const { events } = sessionWithFolds([['记录苹果方案']]);
  const streamState = { calls: 0, signals: [], settled: 0 };
  const provider = createFullseedLlmProvider({ llm: hangingLlm(streamState), provider: 'deepseek-official', model: 'deepseek-flash' });
  const service = createHostRebuildService({
    home, sessionQuery: { readSession: async () => ({ events }) }, provider, embedder,
    citationShadow: { enabled: true, probeTimeoutMs: 600_000, embedding: EMBEDDING },
  });
  const tool = createMemoryRebuildTool({ resolveService: () => service });
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error('user escape')), 40);
  const startedAt = Date.now();
  const result = JSON.parse(await tool.execute({ action: 'probe' }, { agent: { session: { id: 's1' } }, signal: controller.signal }));
  const elapsed = Date.now() - startedAt;
  assert.equal(result.status, 'failed');
  assert.equal(result.aborted, true);
  assert.equal(result.timeout, false, 'external cancellation is not reported as internal timeout');
  assert.equal(result.probeTimeoutMs, 600_000);
  assert.ok(elapsed < 3000);
  assert.equal(streamState.settled, 1);
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

test('5.1.24 probe honors maxAttempts and promptOverride like production', async () => {
  const home = tempHome('probe-maxattempts');
  const { events } = sessionWithFolds([['苹果方案已经确定采用。', '苹果方案已经确定采用。']]);
  const override = 'CUSTOM V31 PROBE PROMPT 预算 {{factLimit}}';
  const prompts = [];
  const service = createHostRebuildService({
    home, sessionQuery: { readSession: async () => ({ events }) }, embedder,
    citationShadow: { enabled: true, maxAttempts: 3, embedding: EMBEDDING },
    provider: async ({ prompt, chunk }) => {
      const stage = classifyStage(prompt);
      if (stage === '01') {
        prompts.push(prompt);
        return okResponse(prompts.length === 1
          ? '[Facts]\n第一行没有句号也不是完整句\n第二行同样没有结束标点'
          : '[Facts]\n[Fact 1]苹果方案已经确定采用。');
      }
      if (stage === '02') return okResponse(assignmentFor(chunk, 1));
      return okResponse(updateText);
    },
  });
  const probe = await service.probe('s1', { promptOverride: override });
  assert.notEqual(probe.status, 'failed', probe.error);
  assert.equal(probe.maxAttempts, 3);
  assert.equal(probe.probeTimeoutMs, 600_000);
  assert.equal(probe.writes, 0);
  assert.equal(prompts.length, 2);
  const planTurnCount = buildCitationFoldPlans({ sessionId: 's1', events }).plans[0].turnDocs.length;
  const expectedPrompt = override.replaceAll('{{factLimit}}', String(citationFactBudget(planTurnCount))).replaceAll('{{factCharBudget}}', String(citationFactBudget(planTurnCount) * 50));
  assert.equal(prompts[0], expectedPrompt, 'first probe request uses promptOverride with production budget placeholder substitution');
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

test('5.1.24 v31 probe and rebuild never pass session-wide events/chunks into the generator and write consistent state', async () => {
  const home = tempHome('v31-slim-args');
  const { events } = sessionWithFolds([
    ['记录苹果方案。'], ['记录香蕉方案。'], ['记录樱桃方案。'],
  ]);
  let readSessionCalls = 0;
  const seen = [];
  const service = createCitationRebuildService({
    home, sessionQuery: { readSession: async () => { readSessionCalls += 1; return { events }; } },
    provider: async ({ prompt, chunk }) => {
      const stage = classifyStage(prompt);
      if (stage === '01') {
        const keyword = chunk.includes('香蕉') ? '香蕉方案' : chunk.includes('樱桃') ? '樱桃方案' : '苹果方案';
        return okResponse(`[Facts]\n[Fact 1]${keyword}已记录并确认。`);
      }
      if (stage === '02') return okResponse(assignmentFor(chunk, 1));
      return okResponse(updateText);
    },
    embedder, embedding: EMBEDDING,
    generator: args => {
      seen.push({ hasEvents: 'events' in args, hasChunks: 'chunks' in args, maxAttempts: args.maxAttempts, turnDocs: args.turnDocs?.length });
      return generateTopicCitationSummary(args);
    },
    promptVersion: TOPIC_CITATION_PROMPT_VERSION,
  });

  const probe = await service.probe('s1');
  assert.notEqual(probe.status, 'failed', probe.error);
  assert.equal(probe.writes, 0);
  assert.ok(seen.length > 0);
  for (const entry of seen) {
    assert.equal(entry.hasEvents, false, 'v31 probe generator args must omit events');
    assert.equal(entry.hasChunks, false, 'v31 probe generator args must omit chunks');
    assert.equal(entry.maxAttempts, 3);
  }
  assert.equal(fs.existsSync(path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow', 'state.json')), false);

  seen.length = 0;
  const started = await service.start('s1');
  const complete = await service.wait(started.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(complete.status), complete.error);
  assert.equal(complete.completedFolds, 3);
  assert.ok(seen.length >= 3);
  for (const entry of seen) {
    assert.equal(entry.hasEvents, false, 'v31 rebuild generator args must omit events');
    assert.equal(entry.hasChunks, false, 'v31 rebuild generator args must omit chunks');
    assert.equal(entry.maxAttempts, 3);
  }
  const root = path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow');
  const state = readCitationShadow(root, { expectedSessionId: 's1', expectedEmbedding: EMBEDDING });
  assert.equal(state.folds.length, 3);
  assert.ok(readSessionCalls >= 3, 'start reads initial and latest snapshots');
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

test('5.1.24 duplicate start/resume during an active job neither reads session nor starts a second job', async () => {
  const home = tempHome('start-idempotent');
  const { events } = sessionWithFolds([['记录苹果方案。']]);
  let readSessionCalls = 0;
  const gate = deferred();
  const reached = deferred();
  let factsCalls = 0;
  const service = createHostRebuildService({
    home,
    sessionQuery: { readSession: async () => { readSessionCalls += 1; return { events }; } },
    embedder, citationShadow: { enabled: true, embedding: EMBEDDING },
    provider: async ({ prompt, chunk }) => {
      const stage = classifyStage(prompt);
      if (stage === '01') {
        factsCalls += 1;
        if (factsCalls === 1) { reached.resolve(); await gate.promise; }
        return okResponse(factRows(1));
      }
      if (stage === '02') return okResponse(assignmentFor(chunk, 1));
      return okResponse(updateText);
    },
  });
  const first = await service.start('s1');
  await reached.promise;
  const beforeReads = readSessionCalls;
  const dupStart = await service.start('s1');
  const dupResume = await service.start('s1', { resume: true, jobId: first.jobId });
  assert.equal(dupStart.jobId, first.jobId);
  assert.equal(dupResume.jobId, first.jobId);
  assert.equal(readSessionCalls, beforeReads, 'duplicate start/resume returns active job before readSession');
  gate.resolve();
  const done = await service.wait(first.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(done.status), done.error);
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

test('5.1.24 probe is single-flight per session and refused while a rebuild is active, releasing slot afterwards', async () => {
  const home = tempHome('probe-mutex');
  const { events } = sessionWithFolds([['记录苹果方案。']]);
  let readSessionCalls = 0;
  const probeGate = deferred();
  const probeReached = deferred();
  let blockFirstFacts = true;
  let factsCalls = 0;
  const service = createHostRebuildService({
    home,
    sessionQuery: { readSession: async () => { readSessionCalls += 1; return { events }; } },
    embedder, citationShadow: { enabled: true, embedding: EMBEDDING },
    provider: async ({ prompt, chunk }) => {
      const stage = classifyStage(prompt);
      if (stage === '01') {
        factsCalls += 1;
        if (blockFirstFacts) { blockFirstFacts = false; probeReached.resolve(); await probeGate.promise; }
        return okResponse(factRows(1));
      }
      if (stage === '02') return okResponse(assignmentFor(chunk, 1));
      return okResponse(updateText);
    },
  });

  const firstProbePromise = service.probe('s1');
  await probeReached.promise;
  const readsDuringFirstProbe = readSessionCalls;
  const callsDuringFirstProbe = factsCalls;
  const secondProbe = await service.probe('s1');
  assert.equal(secondProbe.status, 'failed');
  assert.equal(secondProbe.code, 'probe-in-progress');
  assert.equal(secondProbe.writes, 0);
  assert.equal(readSessionCalls, readsDuringFirstProbe, 'second probe refused before reading session');
  assert.equal(factsCalls, callsDuringFirstProbe, 'second probe made zero LLM calls');

  probeGate.resolve();
  const firstProbe = await firstProbePromise;
  assert.notEqual(firstProbe.status, 'failed', firstProbe.error);

  // Slot released in finally: a subsequent probe succeeds normally.
  const thirdProbe = await service.probe('s1');
  assert.notEqual(thirdProbe.status, 'failed', thirdProbe.error);

  // Now block a rebuild and verify probe is refused immediately with rebuild-in-progress.
  const rebuildGate = deferred();
  const rebuildReached = deferred();
  let rebuildBlocked = true;
  const rebuildService = createHostRebuildService({
    home: tempHome('rebuild-active-blocks-probe'),
    sessionQuery: { readSession: async () => ({ events }) },
    embedder, citationShadow: { enabled: true, embedding: EMBEDDING },
    provider: async ({ prompt, chunk }) => {
      const stage = classifyStage(prompt);
      if (stage === '01') {
        if (rebuildBlocked) { rebuildBlocked = false; rebuildReached.resolve(); await rebuildGate.promise; }
        return okResponse(factRows(1));
      }
      if (stage === '02') return okResponse(assignmentFor(chunk, 1));
      return okResponse(updateText);
    },
  });
  const job = await rebuildService.start('s1');
  await rebuildReached.promise;
  const refusedProbe = await rebuildService.probe('s1');
  assert.equal(refusedProbe.status, 'failed');
  assert.equal(refusedProbe.code, 'rebuild-in-progress');
  assert.equal(refusedProbe.writes, 0);
  rebuildGate.resolve();
  const rebuildDone = await rebuildService.wait(job.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(rebuildDone.status), rebuildDone.error);

  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

function snapshotDirectoryFiles(dir) {
  const map = new Map();
  if (!fs.existsSync(dir)) return map;
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isFile()) map.set(name, fs.readFileSync(full));
  }
  return map;
}

test('5.1.24 failed job resume reuses staged prefix, keeps old attempt files immutable, records model provenance and recovers fold facts', async t => {
  const baseHome = tempHome('resume-base');
  // Fold 1: clean numbered facts. Fold 2: the 6 report sentences as 6 turns. Fold 3: clean facts.
  const { events, foldIds } = sessionWithFolds([
    ['苹果方案已经确定采用。'],
    REPORT_LINES,
    ['香蕉备份方案已经确认执行。'],
  ]);
  const [fold1Id, fold2Id, fold3Id] = foldIds;
  const shadowRoot = path.join(baseHome, 'sessions', 's1', 'turn-ping', 'citation-shadow');

  const run1FactsByFold = [];
  const service1 = createHostRebuildService({
    home: baseHome, sessionQuery: { readSession: async () => ({ events }) }, embedder,
    model: 'deepseek-flash',
    citationShadow: { enabled: true, embedding: EMBEDDING },
    provider: async ({ prompt, chunk, chunkId }) => {
      const stage = classifyStage(prompt);
      if (stage === '01') {
        run1FactsByFold.push(chunkId);
        if (chunkId === fold2Id) throw new Error('simulated fold-2 provider failure');
        return okResponse(factRows(1));
      }
      if (stage === '02') return okResponse(assignmentFor(chunk, 1));
      return okResponse(updateText);
    },
  });
  const started1 = await service1.start('s1');
  const failed1 = await service1.wait(started1.jobId);
  assert.equal(failed1.status, 'failed');
  assert.equal(failed1.completedFolds, 1, 'fold 1 completed and staged before fold 2 failed');
  assert.ok(run1FactsByFold.includes(fold2Id));
  const jobDir = path.join(shadowRoot, 'citation-rebuild-jobs', started1.jobId);
  assert.equal(fs.existsSync(path.join(shadowRoot, 'state.json')), false, 'failed job never partially writes state.json');

  const attemptsBefore = snapshotDirectoryFiles(path.join(jobDir, 'attempts'));
  assert.ok(attemptsBefore.size >= 6, 'attempt files exist from run 1');
  const fold1StagedName = `${crypto.createHash('sha256').update(fold1Id).digest('hex')}.json`;
  const fold1StagedBefore = fs.readFileSync(path.join(jobDir, 'folds', fold1StagedName));

  // Clone the exact failed state into two independent homes for Run 2 (same model) and Run 3 (new model).
  const home2 = path.resolve(`${baseHome}-run2`);
  const home3 = path.resolve(`${baseHome}-run3`);
  fs.rmSync(home2, { recursive: true, force: true });
  fs.rmSync(home3, { recursive: true, force: true });
  fs.cpSync(baseHome, home2, { recursive: true });
  fs.cpSync(baseHome, home3, { recursive: true });

  // Run 2: resume with original model; fold 2 01-facts now returns the unnumbered 6-line report text.
  const run2ChunkIds = [];
  const service2 = createHostRebuildService({
    home: home2, sessionQuery: { readSession: async () => ({ events }) }, embedder,
    model: 'deepseek-flash',
    citationShadow: { enabled: true, embedding: EMBEDDING },
    provider: async ({ prompt, chunk, chunkId }) => {
      const stage = classifyStage(prompt);
      run2ChunkIds.push({ chunkId, stage });
      if (stage === '01') {
        if (chunkId === fold2Id) return okResponse(REPORT_UNNUMBERED);
        if (chunkId === fold3Id) return okResponse('[Facts]\n[Fact 1]香蕉备份方案已经确认执行。');
      }
      if (stage === '02') {
        const section = String(chunk).split('[Previous Topics]')[0];
        const count = [...new Set([...section.matchAll(/\[Fact (\d+)\]/g)].map(m => Number(m[1])))].length;
        return okResponse(assignmentFor(chunk, count));
      }
      return okResponse(updateText);
    },
  });
  const resumed2 = await service2.start('s1', { resume: true, jobId: started1.jobId });
  assert.equal(resumed2.resumed ?? true, true);
  const done2 = await service2.wait(resumed2.jobId);
  assert.notEqual(done2.status, 'failed', done2.error);
  assert.equal(done2.completedFolds, 3);
  assert.equal(done2.mixedProviders, false);
  assert.equal(done2.originModel, 'deepseek-flash');
  assert.equal(done2.model, 'deepseek-flash');
  assert.equal(done2.review.reasons.includes('fact-prefix-normalized'), true, 'resumed fold 2 prefix recovery surfaces review reason');
  assert.equal(run2ChunkIds.filter(entry => entry.chunkId === fold1Id).length, 0, 'staged fold 1 made zero provider calls on resume');
  assert.ok(run2ChunkIds.some(entry => entry.chunkId === fold2Id), 'failed fold 2 was generated');
  assert.ok(run2ChunkIds.some(entry => entry.chunkId === fold3Id), 'unprocessed fold 3 was generated');

  const jobDir2 = path.join(home2, 'sessions', 's1', 'turn-ping', 'citation-shadow', 'citation-rebuild-jobs', started1.jobId);
  const fold1StagedAfter = fs.readFileSync(path.join(jobDir2, 'folds', fold1StagedName));
  assert.deepEqual(fold1StagedAfter, fold1StagedBefore, 'reused fold 1 staging bytes are untouched');
  const attemptsAfter = snapshotDirectoryFiles(path.join(jobDir2, 'attempts'));
  for (const [name, bytes] of attemptsBefore) {
    assert.ok(attemptsAfter.has(name), `old attempt file ${name} still exists`);
    assert.deepEqual(attemptsAfter.get(name), bytes, `old attempt file ${name} was not overwritten`);
  }
  assert.ok(attemptsAfter.size > attemptsBefore.size, 'new attempts from resume were written under fresh executionId names');
  const state2 = readCitationShadow(path.join(home2, 'sessions', 's1', 'turn-ping', 'citation-shadow'), { expectedSessionId: 's1', expectedEmbedding: EMBEDDING });
  assert.equal(state2.folds.length, 3);

  // Run 3: resume a still-failed copy with a different model -> mixedProviders provenance flagged, fold 1 still reused.
  const run3ChunkIds = [];
  const service3 = createHostRebuildService({
    home: home3, sessionQuery: { readSession: async () => ({ events }) }, embedder,
    model: 'deepseek-pro',
    citationShadow: { enabled: true, embedding: EMBEDDING },
    provider: async ({ prompt, chunk, chunkId }) => {
      const stage = classifyStage(prompt);
      run3ChunkIds.push(chunkId);
      if (stage === '01') {
        return okResponse(chunkId === fold2Id ? REPORT_UNNUMBERED : '[Facts]\n[Fact 1]方案事实已确认。');
      }
      if (stage === '02') return okResponse(assignmentFor(chunk, 1));
      return okResponse(updateText);
    },
  });
  const resumed3 = await service3.start('s1', { resume: true, jobId: started1.jobId });
  const done3 = await service3.wait(resumed3.jobId);
  assert.notEqual(done3.status, 'failed', done3.error);
  assert.equal(done3.model, 'deepseek-pro');
  assert.equal(done3.originModel, 'deepseek-flash');
  assert.equal(done3.mixedProviders, true, 'switching model mid-job is explicitly flagged, never silently claimed pure');
  assert.equal(done3.lastResumedWith?.model, 'deepseek-pro');
  assert.equal(run3ChunkIds.filter(id => id === fold1Id).length, 0, 'fold 1 staging reused even when model changed');

  for (const dir of [baseHome, home2, home3]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
