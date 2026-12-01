import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBackgroundFirst, CITATION_BACKGROUND_LIMITS } from '../src/citation/background-first.mjs';
import { CITATION_PROMPT_VERSION, CITATION_SUMMARY_PROMPT } from '../src/citation/fold.mjs';
import { generateCitationSummary } from '../src/citation/generate.mjs';

const summaryFor = (texts, conclusions = texts.map((_, index) => `[Background ${index + 1}]事实 ${index + 1} 已记录。`)) => [
  ...texts.flatMap((text, index) => [`[Background ${index + 1}]`, text, '']),
  '[Facts]', ...conclusions,
].join('\n');

test('v27 keeps the best concise positive Guidelines and combined budget', () => {
  assert.equal(CITATION_PROMPT_VERSION, 'citation-fold-shadow-v27');
  assert.match(CITATION_SUMMARY_PROMPT, /\[Guidelines\]/);
  assert.match(CITATION_SUMMARY_PROMPT, /按共同活动归并原文并连续编号/);
  assert.match(CITATION_SUMMARY_PROMPT, /Facts 先逐条展开 Background 中的实质判断/);
  assert.match(CITATION_SUMMARY_PROMPT, /按事件或判断拆分/);
  assert.match(CITATION_SUMMARY_PROMPT, /保留已完成、进行中与待验证内容/);
  assert.match(CITATION_SUMMARY_PROMPT, /每块 Background 不超过 160 字/);
  assert.match(CITATION_SUMMARY_PROMPT, /全部正文不超过 2048 字/);
  assert.doesNotMatch(CITATION_SUMMARY_PROMPT, /\[Output\]|\[Required\]|不得|例如/);
  assert.doesNotMatch(CITATION_SUMMARY_PROMPT, /【|】|\[Conclusion\]|活动：|当前状态：|接下来：/);
});

test('a copied prior background without new conclusions is dropped with review evidence', () => {
  const parsed = parseBackgroundFirst({
    foldId: 'inherited-background',
    summary: [
      '[Background 1]', 'Activity: 旧工作。', 'Current: 已经完成。', 'Next: 无。', '',
      '[Background 2]', 'Activity: 新工作。', 'Current: 正在验收。', 'Next: 完成验收。', '',
      '[Facts]', '[Background 2]新事实已经记录。',
    ].join('\n'),
  });
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.backgrounds.map(background => background.slot), [2]);
  assert.deepEqual(parsed.backgrounds.map(background => background.memberCount), [1]);
  assert.deepEqual(parsed.units.map(unit => unit.backgroundSlot), [2]);
  assert.deepEqual(parsed.warnings, [{ code: 'empty-background-membership', action: 'dropped', slot: 1, line: 1 }]);
});

test('an entirely conclusion-free response remains invalid', () => {
  const parsed = parseBackgroundFirst({
    foldId: 'empty-current-fold',
    summary: summaryFor([['Activity: 只有旧背景。', 'Current: 没有本折进展。', 'Next: 无。'].join('\n')], []),
  });
  assert.deepEqual(parsed.backgrounds, []);
  assert.deepEqual(parsed.units, []);
  assert.deepEqual(parsed.errors.map(error => error.code), ['empty-background-membership']);
});

test('seven complete backgrounds are retained with a budget warning instead of failure', () => {
  const parsed = parseBackgroundFirst({
    foldId: 'too-many', summary: summaryFor(Array.from({ length: 7 }, (_, index) => `活动 ${index + 1}。`)),
  });
  assert.equal(parsed.backgrounds.length, 7);
  assert.equal(parsed.units.length, 7);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.backgrounds.map(background => background.memberCount), Array(7).fill(1));
  assert.deepEqual(parsed.warnings.map(warning => warning.code), ['too-many-backgrounds']);
  assert.equal(parsed.warnings[0].limit, CITATION_BACKGROUND_LIMITS.maxBackgrounds);
});

test('per-background and combined-summary overages become independent warnings', () => {
  const long = parseBackgroundFirst({ foldId: 'long-one', summary: summaryFor(['甲'.repeat(321)]) });
  assert.deepEqual(long.errors, []);
  assert.deepEqual(long.warnings.map(warning => warning.code), ['background-too-long']);
  const aggregate = parseBackgroundFirst({ foldId: 'long-total', summary: summaryFor(Array.from({ length: 14 }, () => '乙'.repeat(160))) });
  assert.deepEqual(aggregate.errors, []);
  assert.deepEqual(aggregate.warnings.map(warning => warning.code), ['too-many-backgrounds', 'summary-budget-exceeded']);
  assert.equal(aggregate.warnings[1].backgroundCharacters, 2240);
  const expectedConclusionCharacters = Array.from({ length: 14 }, (_, index) => `事实 ${index + 1} 已记录。`.length)
    .reduce((total, length) => total + length, 0);
  assert.equal(aggregate.warnings[1].characters, 2240 + expectedConclusionCharacters);
});

test('the combined budget counts conclusions even when the background itself is short', () => {
  const conclusion = `[Background 1]${'结'.repeat(2041)}。`;
  const parsed = parseBackgroundFirst({ foldId: 'combined-total', summary: summaryFor(['Activity: 短背景。'], [conclusion]) });
  assert.deepEqual(parsed.errors, []);
  const warning = parsed.warnings.find(value => value.code === 'summary-budget-exceeded');
  assert.equal(warning.backgroundCharacters, 'Activity: 短背景。'.length);
  assert.equal(warning.conclusionCharacters, 2042);
  assert.equal(warning.characters, 'Activity: 短背景。'.length + 2042);
});

test('backgrounds over 4096 characters are retained with warnings rather than rejected', () => {
  const text = `Activity: ${'史'.repeat(5000)}`;
  const parsed = parseBackgroundFirst({ foldId: 'over-4096', summary: summaryFor([text]) });
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.backgrounds[0].text, text);
  assert.equal(parsed.units.length, 1);
  assert.deepEqual(parsed.warnings.map(warning => warning.code), ['background-too-long', 'summary-budget-exceeded']);
});

test('an over-branched but complete response is accepted in one Host call with review evidence', async () => {
  const events = [1, 2].map((seq, index) => ({
    seq, type: index === 0 ? 'user/message' : 'assistant/message',
    data: { message: { role: index === 0 ? 'user' : 'assistant', source: index === 0 ? { kind: 'user' } : undefined, content: [{ type: 'text', text: index === 0 ? '确定方案' : '方案完成' }] } },
  }));
  const prompts = [];
  const result = await generateCitationSummary({
    sessionId: 'budget-review', foldId: 'budget-fold', events, sourceView: 'raw', from: 1, to: 2,
    maxAttempts: 2, embedder: async () => [1, 0],
    provider: async request => {
      prompts.push(request.prompt);
      return {
        text: summaryFor(Array.from({ length: 7 }, (_, index) => `活动 ${index + 1}。`)),
        finishReason: { kind: 'stop' },
      };
    },
  });
  assert.equal(prompts.length, 1);
  assert.equal(result.projection.errors.length, 0);
  assert.equal(result.projection.units.length, 7);
  assert.equal(result.responseText.includes('活动 7'), true);
  assert.equal(result.review.required, true);
  assert.equal(result.review.reasons.includes('background-budget-review'), true);
  assert.equal(result.review.warnings.some(warning => warning.code === 'too-many-backgrounds'), true);
  assert.equal(result.attempts[0].warningCount, 1);
  assert.deepEqual(result.attempts[0].warnings, result.review.warnings);
});
