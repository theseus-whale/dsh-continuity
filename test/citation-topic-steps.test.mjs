import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  TOPIC_CITATION_PROMPT_VERSION, TOPIC_FACTS_PROMPT, TOPIC_ASSIGNMENT_PROMPT,
  citationFactBudget, citationTopicBudget, buildCitationFoldPlans,
} from '../src/citation/fold.mjs';
import { generateTopicCitationSummary, parseTopicFacts, parseBudgetReviewFacts } from '../src/citation/topic-steps.mjs';
import { createHostRebuildService } from '../src/fullseed/host-rebuild.mjs';

const turnDocs = [{ turnId: 'turn-000001', seqStart: 1, seqEnd: 2, text: '记录苹果方案\n已记录苹果方案' }];
const sourceView = '[seq 1-2｜turn-000001]\n[用户]\n记录苹果方案\n[助手]\n已记录苹果方案';
const embedder = async text => {
  const source = String(text);
  const vector = [source.includes('苹果') ? 1 : 0, source.includes('香蕉') ? 1 : 0];
  const norm = Math.hypot(...vector) || 1;
  return vector.map(value => value / norm);
};
const factRows = count => Array.from({ length: count }, (_, index) => `[Fact ${index + 1}]苹果方案事实 ${index + 1}`).join('\n');
const assignment = count => `[Topic 1]\nName: 苹果方案\nExtends: new\nFacts: ${Array.from({ length: count }, (_, index) => `Fact ${index + 1}`).join(', ')}`;
const update = '[Topic 1]\nActivity: 记录苹果方案。\nCurrent: 苹果方案已记录。\nNext: 无。';

function providerWithFacts(initialCount, reviewCount = null, calls = []) {
  return async ({ prompt, stage }) => {
    calls.push(prompt);
    if (prompt.startsWith('任务：从本折原文提取可溯源 Facts')) return { text: factRows(initialCount), finishReason: { kind: 'stop' } };
    if (prompt.startsWith('任务：复核候选 Facts')) return { text: factRows(reviewCount), finishReason: { kind: 'stop' } };
    if (prompt.startsWith('任务：将 Current Facts')) {
      const count = reviewCount ?? initialCount;
      return { text: assignment(count), finishReason: { kind: 'stop' } };
    }
    if (prompt.startsWith('任务：根据本折全文')) return { text: update, finishReason: { kind: 'stop' } };
    throw new Error('unexpected prompt');
  };
}

test('topic budgets use the agreed logarithmic caps', () => {
  assert.equal(citationFactBudget(100), 15);
  assert.deepEqual([citationTopicBudget(1), citationTopicBudget(10), citationTopicBudget(100)], [1, 4, 8]);
  assert.match(TOPIC_FACTS_PROMPT, /规定事件同一性的特征词必须保留/);
  assert.match(TOPIC_ASSIGNMENT_PROMPT, /每条 Fact 只归入一个 Topic/);
});

test('Facts accepts a Markdown bullet list only inside an explicit Facts section', () => {
  assert.deepEqual(parseTopicFacts('[Facts]\n- 用户要求先备份 Coo，再 apply 2。\n- 备份包含 companion/（865 个文件、22.55 MB）。').map(fact => fact.id), [1, 2]);
  assert.throws(() => parseTopicFacts('- 没有 Facts 分节'), /missing \[Facts\] section or Fact rows/);
});

test('budget review accepts only id/PASS/evidence JSON facts', () => {
  const rows = parseBudgetReviewFacts('[{"id":"F1","status":"PASS","evidence":"第一条事实。"},{"id":"F2","status":"PASS","evidence":"第二条事实。"}]');
  assert.deepEqual(rows, [{ id: 1, text: '第一条事实。' }, { id: 2, text: '第二条事实。' }]);
  assert.throws(() => parseBudgetReviewFacts('[{"id":"F1","status":"DROP","evidence":"不应接受。"}]'), /invalid JSON budget-review Fact/);
});

test('normal generation is Facts → Assignment → Update with three Host calls', async () => {
  const calls = [];
  const generated = await generateTopicCitationSummary({
    provider: providerWithFacts(1, null, calls), embedder, sessionId: 's1', foldId: 'f1', turnDocs, sourceView,
  });
  assert.equal(calls.length, 3);
  assert.equal(generated.attempts.map(attempt => attempt.stage).join(','), '01-facts,02-topic-assignment,03-topic-update');
  assert.equal(generated.projection.promptVersion, TOPIC_CITATION_PROMPT_VERSION);
  assert.equal(generated.projection.units.length, 1);
  assert.equal(generated.projection.stats.topics, 1);
  assert.equal(generated.projection.topics.length, 0);
  assert.equal(generated.projection.errors.length, 0);
  assert.equal(generated.projection.units[0].references[0].turnId, 'turn-000001');
  assert.equal(generated.projection.factBudgetReview.exceeded, false);
  assert.match(generated.responseText, /\[Topic 1\]/);
  assert.doesNotMatch(generated.responseText, /\[Background 1\]/);
  assert.match(generated.text, /\[Topic 1\]/);
  assert.doesNotMatch(generated.text, /\[Background 1\]/);
});

test('a second over-budget Facts response is accepted with review evidence', async () => {
  const calls = [];
  const generated = await generateTopicCitationSummary({
    provider: providerWithFacts(5, 5, calls), embedder, sessionId: 's1', foldId: 'f-over', turnDocs, sourceView,
  });
  assert.equal(calls.length, 4);
  assert.equal(generated.projection.units.length, 5);
  assert.deepEqual(generated.projection.factBudgetReview, { exceeded: true, attempts: 2, initialCount: 5, finalCount: 5, reviewInvalid: false });
  assert.equal(generated.projection.review.required, true);
  assert.equal(generated.projection.review.reasons.includes('fact-budget-exceeded'), true);
  assert.equal(generated.projection.review.warnings.some(warning => warning.code === 'fact-budget-exceeded'), true);
});

test('budget review can reduce Facts without raising a budget warning', async () => {
  const generated = await generateTopicCitationSummary({
    provider: providerWithFacts(5, 4), embedder, sessionId: 's1', foldId: 'f-reviewed', turnDocs, sourceView,
  });
  assert.equal(generated.projection.units.length, 4);
  assert.equal(generated.projection.factBudgetReview.exceeded, false);
  assert.equal(generated.projection.review.reasons.includes('fact-budget-exceeded'), false);
});

test('malformed Facts use the bounded retry before the remaining two steps', async () => {
  let factsCalls = 0;
  const calls = [];
  const generated = await generateTopicCitationSummary({
    embedder, sessionId: 's1', foldId: 'f-retry', turnDocs, sourceView, maxAttempts: 2,
    provider: async ({ prompt }) => {
      calls.push(prompt);
      if (prompt.startsWith('任务：从本折原文提取可溯源 Facts')) {
        factsCalls += 1;
        return { text: factsCalls === 1 ? '没有结构' : factRows(1), finishReason: { kind: 'stop' } };
      }
      if (prompt.startsWith('任务：将 Current Facts')) return { text: assignment(1), finishReason: { kind: 'stop' } };
      return { text: update, finishReason: { kind: 'stop' } };
    },
  });
  assert.equal(factsCalls, 2);
  assert.equal(calls.length, 4);
  assert.equal(generated.projection.units.length, 1);
});

test('production rebuild defaults to the three-step generator and preserves atomic shadow output', async () => {
  const root = path.resolve('.test-temp', 'citation-topic-steps');
  fs.rmSync(root, { recursive: true, force: true });
  const events = [
    { seq: 1, type: 'user/message', data: { message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '记录苹果方案' }] } } },
    { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '已记录苹果方案' }] } } },
    { seq: 3, type: 'compaction/summary', data: { compactionId: 'f1', from: 1, to: 2 } },
  ];
  assert.equal(buildCitationFoldPlans({ sessionId: 's1', events }).plans.length, 1);
  const service = createHostRebuildService({
    home: root, sessionQuery: { readSession: async () => ({ events }) }, provider: providerWithFacts(1), embedder,
    citationShadow: { enabled: true, embedding: { model: 'test', revision: '1', dimensions: 2 } },
  });
  const started = await service.start('s1');
  const complete = await service.wait(started.jobId);
  assert.equal(complete.status, 'complete-with-review');
  assert.equal(complete.review.required, true);
  assert.equal(complete.completedFolds, 1);
  assert.equal(complete.promptVersion, TOPIC_CITATION_PROMPT_VERSION);
  assert.equal(complete.acceptedUnits, 1);
  assert.equal(complete.invalidReferences, 0);
  const probe = await service.probe('s1');
  assert.equal(probe.status, 'complete-with-review');
  assert.equal(probe.promptVersion, TOPIC_CITATION_PROMPT_VERSION);
  assert.equal(probe.topics, 1);
  assert.equal(probe.writes, 0);
  fs.rmSync(root, { recursive: true, force: true });
});



function assignmentOverBudgetFixture(topicCount) {
  const docs = Array.from({ length: 16 }, (_, index) => ({
    turnId: `turn-${String(index + 1).padStart(6, '0')}`, seqStart: index * 2 + 1, seqEnd: index * 2 + 2,
    text: `第 ${index + 1} 轮记录。`,
  }));
  const source = docs.map(turn => `[seq ${turn.seqStart}-${turn.seqEnd}｜${turn.turnId}]\n[用户]\n第 ${turn.turnId} 轮记录。\n[助手]\n已记录。`).join('\n\n');
  const factTexts = [
    '引擎每轮自动扫上一条用户消息，唯一命中且非当前线且文本≥8字时自动写 run。',
    '多命中已改为自动写 memberships 多标签，仅零命中才给候选或新标签提示。',
    '归拢提议仅在凭据≥3次时提示，否则只记入 groups-answered.json 不提示。',
    '拆的触发为每24轮检查线头段数≥8，同一阈值只提示一次并指向 segment-scan。',
    '零模型方差为零时 z 输出 null 只报 p，不再出现 z=1e9。',
    '归拢父名优先取两标签关键词交集，无交集显示未命名组，原句降级为凭据。',
    'group-detect.mjs 已改为薄封装，复用 groups.mjs 的 detectGroups 逻辑。',
    'estTokens 每次测量追加写入 context-log.jsonl，含 estTokens 与 surfaceTokens 等字段。',
    'esttokens-check.mjs 以四条判据复核口径，无日志时返回 ok:false 不假装通过。',
    '补课将未覆盖从316条降至16条（0.3%），跑团区间归T8，混线区间归T12与T2。',
    '自动 save 仅在调用 load 时发生，换话题自动收旧线尚未实现，仍留在 rules。',
  ];
  const facts = factTexts.map((text, index) => `[Fact ${index + 1}]${text}`).join('\n');
  const groups = Array.from({ length: topicCount }, (_, index) => index < topicCount - 1
    ? [index + 1]
    : Array.from({ length: 11 - (topicCount - 1) }, (_, offset) => topicCount + offset));
  const raw = Array.from({ length: topicCount }, (_, index) => {
    const ids = groups[index] ?? [];
    return `[Topic ${index + 1}]\nName: 主题 ${index + 1}\nExtends: new\nFacts: ${ids.map(id => `Fact ${id}`).join(', ')}`;
  }).join('\n\n');
  const updates = Array.from({ length: topicCount }, (_, index) => `[Topic ${index + 1}]\nActivity: 主题 ${index + 1}。\nCurrent: 已记录。\nNext: 无。`).join('\n\n');
  return { docs, source, facts, raw, updates };
}

test('an over-budget assignment is retried with exact feedback and can return within the limit', async () => {
  const initial = assignmentOverBudgetFixture(6);
  const corrected = assignmentOverBudgetFixture(5);
  const assignmentPrompts = [];
  const assignmentChunks = [];
  const generated = await generateTopicCitationSummary({
    provider: async ({ prompt, chunk }) => {
      if (prompt.startsWith('任务：从本折原文提取可溯源 Facts')) return { text: `[Facts]\n${initial.facts}`, finishReason: { kind: 'stop' } };
      if (prompt.startsWith('任务：将 Current Facts')) {
        assignmentPrompts.push(prompt); assignmentChunks.push(chunk);
        return { text: assignmentPrompts.length === 1 ? initial.raw : corrected.raw, finishReason: { kind: 'stop' } };
      }
      if (prompt.startsWith('任务：根据本折全文')) return { text: corrected.updates, finishReason: { kind: 'stop' } };
      throw new Error('unexpected prompt');
    },
    embedder, sessionId: 's1', foldId: 'f-over-budget', turnDocs: initial.docs, sourceView: initial.source,
    previousBackgrounds: [{ slot: 4, text: '旧主题四。' }, { slot: 5, text: '旧主题五。' }],
  });
  assert.equal(assignmentPrompts.length, 2);
  assert.match(assignmentPrompts[1], /Topics limit: 6 > 5/);
  assert.match(assignmentPrompts[1], /合并到最多 5 个 Topic/);
  assert.match(assignmentPrompts[1], /本次仍超限，将完整保留并标记复核/);
  assert.match(assignmentChunks[1], /上一次无效的 Topic 分配/);
  assert.match(assignmentChunks[1], /\[Topic 6\]/);
  assert.equal(generated.attempts.filter(attempt => attempt.stage === '02-topic-assignment').length, 2);
  assert.equal(generated.projection.stats.topics, 5);
  assert.equal(generated.projection.units.length, 11);
  assert.deepEqual(generated.projection.topicBudgetReview, { exceeded: false, attempts: 2, initialCount: 6, finalCount: 5 });
  assert.doesNotMatch(generated.projection.review.reasons.join(','), /topic-budget-exceeded/);
  assert.deepEqual(generated.projection.assignmentAudit.unassigned, []);
  assert.deepEqual(generated.projection.assignmentAudit.duplicates, []);
  assert.deepEqual(generated.projection.assignmentAudit.unknownFacts, []);
});

test('a second over-budget assignment is preserved as complete-with-review', async () => {
  const fixture = assignmentOverBudgetFixture(7);
  const assignmentPrompts = [];
  const generated = await generateTopicCitationSummary({
    provider: async ({ prompt }) => {
      if (prompt.startsWith('任务：从本折原文提取可溯源 Facts')) return { text: `[Facts]\n${fixture.facts}`, finishReason: { kind: 'stop' } };
      if (prompt.startsWith('任务：将 Current Facts')) {
        assignmentPrompts.push(prompt);
        return { text: fixture.raw, finishReason: { kind: 'stop' } };
      }
      if (prompt.startsWith('任务：根据本折全文')) return { text: fixture.updates, finishReason: { kind: 'stop' } };
      throw new Error('unexpected prompt');
    },
    embedder, sessionId: 's1', foldId: 'f-persistent-over-budget', turnDocs: fixture.docs, sourceView: fixture.source,
    previousBackgrounds: [{ slot: 4, text: '旧主题四。' }, { slot: 5, text: '旧主题五。' }],
  });
  assert.equal(assignmentPrompts.length, 2);
  assert.match(assignmentPrompts[1], /Topics limit: 7 > 5/);
  assert.equal(generated.projection.stats.topics, 7);
  assert.deepEqual(generated.projection.topicBudgetReview, { exceeded: true, attempts: 2, initialCount: 7, finalCount: 7 });
  assert.match(generated.projection.review.reasons.join(','), /topic-budget-exceeded/);
  assert.equal(generated.projection.units.length, 11);
  assert.deepEqual(generated.projection.assignmentAudit.unassigned, []);
  assert.deepEqual(generated.projection.assignmentAudit.duplicates, []);
  assert.deepEqual(generated.projection.assignmentAudit.unknownFacts, []);
});

test('malformed prose Facts are retried with structure-only feedback and the invalid output', async () => {
  const prose = '[Facts]\nCoo 收到 0.2.15 升级包，当前版本 0.2.13 仍在运行。更新闸门 PASS 且无 granted.json，退出不会安装。安装包 5406 条目中 data/ 与 companion/ 均为 0，不覆盖记忆目录。'
  const numbered = Array.from({ length: 4 }, (_, index) => `[Fact ${index + 1}]第 ${index + 1} 条事实。`).join('\n');
  const prompts = [];
  const chunks = [];
  let factCalls = 0;
  const generated = await generateTopicCitationSummary({
    provider: async ({ prompt, chunk }) => {
      if (prompt.startsWith('任务：从本折原文提取可溯源 Facts')) {
        factCalls += 1; prompts.push(prompt); chunks.push(chunk);
        return { text: factCalls === 1 ? prose : `[Facts]\n${numbered}`, finishReason: { kind: 'stop' } };
      }
      if (prompt.startsWith('任务：将 Current Facts')) return { text: '[Topic 1]\nName: 主题\nExtends: new\nFacts: Fact 1, Fact 2, Fact 3, Fact 4', finishReason: { kind: 'stop' } };
      if (prompt.startsWith('任务：根据本折全文')) return { text: '[Topic 1]\nActivity: 主题。\nCurrent: 已记录。\nNext: 无。', finishReason: { kind: 'stop' } };
      throw new Error('unexpected prompt');
    },
    embedder, sessionId: 's1', foldId: 'f-facts-retry', turnDocs, sourceView,
  });
  assert.equal(factCalls, 2);
  assert.match(prompts[1], /missing \[Facts\] section or Fact rows/);
  assert.match(prompts[1], /逐条使用 \[Fact N\] 编号/);
  assert.match(prompts[1], /\[Fact 1\]……/);
  assert.match(prompts[1], /\[Fact 2\]……/);
  assert.match(prompts[1], /\[Fact N\]……/);
  assert.match(chunks[1], /上一次无效的 Facts 输出/);
  assert.match(chunks[1], /Coo 收到 0\.2\.15 升级包/);
  assert.equal(generated.projection.units.length, 4);
  assert.equal(generated.projection.stats.topics, 1);
  assert.equal(generated.attempts.filter(row => row.stage === '01-facts').length, 2);
});

test('malformed budget review preserves the original Facts and completes with a review warning', async () => {
  const docs = Array.from({ length: 100 }, (_, index) => ({
    turnId: `turn-${String(index + 1).padStart(6, '0')}`, seqStart: index * 2 + 1, seqEnd: index * 2 + 2,
    text: `第 ${index + 1} 轮记录。`,
  }));
  const source = docs.map(turn => `[seq ${turn.seqStart}-${turn.seqEnd}｜${turn.turnId}]\n[用户]\n第 ${turn.turnId} 轮记录。\n[助手]\n已记录。`).join('\n\n');
  const facts = Array.from({ length: 18 }, (_, index) => `[Fact ${index + 1}]第 ${index + 1} 条事实。`).join('\n');
  const assignments = `[Topic 1]\nName: 大主题\nExtends: new\nFacts: ${Array.from({ length: 18 }, (_, index) => `Fact ${index + 1}`).join(', ')}`;
  let reviewCalls = 0;
  const retryPrompts = [];
  const generated = await generateTopicCitationSummary({
    provider: async ({ prompt }) => {
      if (prompt.startsWith('任务：从本折原文提取可溯源 Facts')) return { text: `[Facts]\n${facts}`, finishReason: { kind: 'stop' } };
      if (prompt.startsWith('任务：复核候选 Facts')) {
        reviewCalls += 1; retryPrompts.push(prompt);
        return { text: '[Facts]\n这是一段散文复核，没有 JSON。', finishReason: { kind: 'stop' } };
      }
      if (prompt.startsWith('任务：将 Current Facts')) return { text: assignments, finishReason: { kind: 'stop' } };
      if (prompt.startsWith('任务：根据本折全文')) return { text: '[Topic 1]\nActivity: 大主题。\nCurrent: 已记录。\nNext: 无。', finishReason: { kind: 'stop' } };
      throw new Error('unexpected prompt');
    },
    embedder, sessionId: 's1', foldId: 'f-review-invalid', turnDocs: docs, sourceView: source,
  });
  assert.equal(reviewCalls, 2);
  assert.match(retryPrompts[1], /允许合并内容/);
  assert.equal(generated.projection.units.length, 18);
  assert.equal(generated.projection.factBudgetReview.reviewInvalid, true);
  assert.equal(generated.projection.factBudgetReview.attempts, 3);
  assert.equal(generated.projection.factBudgetReview.finalCount, 18);
  assert.equal(generated.projection.factBudgetReview.initialCount, 18);
  assert.match(generated.projection.review.reasons.join(','), /fact-budget-review-invalid/);
  assert.match(generated.projection.review.reasons.join(','), /fact-budget-exceeded/);
  assert.equal(generated.projection.stats.topics, 1);

  const foreignReview = await generateTopicCitationSummary({
    provider: async ({ prompt }) => {
      if (prompt.startsWith('任务：从本折原文提取可溯源 Facts')) return { text: `[Facts]\n${facts}`, finishReason: { kind: 'stop' } };
      if (prompt.startsWith('任务：复核候选 Facts')) return { text: '[{"id":"F999","status":"PASS","evidence":"候选之外的事实。"}]', finishReason: { kind: 'stop' } };
      if (prompt.startsWith('任务：将 Current Facts')) return { text: assignments, finishReason: { kind: 'stop' } };
      if (prompt.startsWith('任务：根据本折全文')) return { text: '[Topic 1]\nActivity: 大主题。\nCurrent: 已记录。\nNext: 无。', finishReason: { kind: 'stop' } };
      throw new Error('unexpected prompt');
    },
    embedder, sessionId: 's1', foldId: 'f-review-foreign', turnDocs: docs, sourceView: source,
  });
  assert.equal(foreignReview.projection.units.length, 18);
  assert.equal(foreignReview.projection.factBudgetReview.reviewInvalid, true);
  assert.match(foreignReview.projection.factBudgetReview.reviewError, /unknown budget-review Fact id/);
  assert.equal(foreignReview.projection.units.some(unit => unit.text.includes('候选之外')), false);
});
