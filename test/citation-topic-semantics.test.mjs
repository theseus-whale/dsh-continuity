import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOPIC_CITATION_PROMPT_VERSION,
  TOPIC_FACTS_PROMPT,
  TOPIC_FACTS_BUDGET_REVIEW_PROMPT,
  TOPIC_UPDATE_PROMPT,
  citationFactBudget,
  citationTopicBudget,
} from '../src/citation/fold.mjs';
import { generateTopicCitationSummary } from '../src/citation/topic-steps.mjs';

const prompts = [TOPIC_FACTS_PROMPT, TOPIC_FACTS_BUDGET_REVIEW_PROMPT, TOPIC_UPDATE_PROMPT].join('\n');

test('topic identity prompts preserve essential identifiers without compliance narration', () => {
  assert.equal(TOPIC_CITATION_PROMPT_VERSION, 'citation-fold-shadow-v31-identity');
  assert.match(TOPIC_FACTS_PROMPT, /揭示事实本质的最小充分命题/);
  assert.match(TOPIC_FACTS_PROMPT, /保留本质属性并剔除偶有属性/);
  assert.match(TOPIC_FACTS_PROMPT, /不得描述过程或罗列细节/);
  assert.match(TOPIC_FACTS_PROMPT, /未完成事项写下一步/);
  assert.match(TOPIC_FACTS_BUDGET_REVIEW_PROMPT, /揭示事实本质的最小充分命题/);
  assert.match(TOPIC_FACTS_BUDGET_REVIEW_PROMPT, /合并重复表述/);
  assert.match(TOPIC_UPDATE_PROMPT, /最小充分表述概括事件本质/);
  assert.match(TOPIC_UPDATE_PROMPT, /保留本征属性并剔除偶有属性/);
  for (const prompt of [TOPIC_FACTS_PROMPT, TOPIC_FACTS_BUDGET_REVIEW_PROMPT, TOPIC_UPDATE_PROMPT]) {
    assert.match(prompt, /规定事件同一性的特征词必须保留；偶然提及者必须剔除/);
    assert.match(prompt, /禁止自报生成统计与合规情况/);
  }
  assert.match(TOPIC_UPDATE_PROMPT, /一个 Topic 的全部字段合计以 100 字为上限/);
  const semanticGuideline = prompt => prompt.split('[Guidelines]\n')[1].split('\n')[0];
  const lengths = [TOPIC_FACTS_PROMPT, TOPIC_FACTS_BUDGET_REVIEW_PROMPT, TOPIC_UPDATE_PROMPT]
    .map(prompt => [...semanticGuideline(prompt)].length);
  assert.ok(lengths.every(length => length <= 140), `semantic guidelines too long: ${lengths}`);
  assert.doesNotMatch(prompts, /、|超出即无效|可用四字词/);
  assert.doesNotMatch(prompts, /原始证据现场|可观察细节|保留全部高遗忘成本信息/);
  assert.doesNotMatch(prompts, /爬塔|杀戮尖塔|绝地潜兵|格里姆|953aff38|bb7f26a0/);
});

test('logarithmic item budgets derive bounded character soft caps', () => {
  const rows = [1, 10, 100, 1000].map(turns => {
    const facts = citationFactBudget(turns);
    const topics = citationTopicBudget(turns);
    return { turns, facts, topics, factChars: facts * 50, topicChars: topics * 100 };
  });
  assert.deepEqual(rows, [
    { turns: 1, facts: 4, topics: 1, factChars: 200, topicChars: 100 },
    { turns: 10, facts: 10, topics: 4, factChars: 500, topicChars: 400 },
    { turns: 100, facts: 15, topics: 8, factChars: 750, topicChars: 800 },
    { turns: 1000, facts: 21, topics: 11, factChars: 1050, topicChars: 1100 },
  ]);
});

test('generation renders per-fold character budgets into facts, review, and topic prompts', async () => {
  const turnDocs = Array.from({ length: 10 }, (_, index) => ({
    turnId: `turn-${index + 1}`,
    seqStart: index + 1,
    seqEnd: index + 1,
    text: `第 ${index + 1} 轮讨论事项本体。`,
  }));
  const sourceView = turnDocs.map(turn => `[seq ${turn.seqStart}-${turn.seqEnd}｜${turn.turnId}]\n[用户]\n${turn.text}`).join('\n\n');
  const promptsSeen = [];
  const generated = await generateTopicCitationSummary({
    sessionId: 'semantic-test',
    foldId: 'fold-1',
    turnDocs,
    sourceView,
    embedder: async () => [1, 0],
    provider: async ({ prompt }) => {
      const stage = prompt.startsWith('任务：从本折原文提取可溯源 Facts') ? '01-facts'
        : prompt.startsWith('任务：复核候选 Facts') ? '01r-budget-review'
          : prompt.startsWith('任务：将 Current Facts') ? '02-topic-assignment'
            : prompt.startsWith('任务：根据本折全文') ? '03-topic-update' : 'unknown';
      promptsSeen.push({ stage, prompt });
      if (stage === '01-facts') {
        return {
          text: Array.from({ length: 11 }, (_, index) => `[Fact ${index + 1}]噪声候选 ${index + 1}。`).join('\n'),
          finishReason: { kind: 'stop' },
        };
      }
      if (stage === '01r-budget-review') return { text: '[Fact 1]讨论已收敛到事项本体。', finishReason: { kind: 'stop' } };
      if (stage === '02-topic-assignment') {
        return { text: '[Topic 1]\nName: 事项本体\nExtends: new\nFacts: Fact 1', finishReason: { kind: 'stop' } };
      }
      if (stage === '03-topic-update') {
        return { text: '[Topic 1]\nActivity: 明确事项本体。\nCurrent: 讨论已收敛。\nNext: 无。', finishReason: { kind: 'stop' } };
      }
      throw new Error(`unexpected stage ${stage}`);
    },
  });
  const byStage = Object.fromEntries(promptsSeen.map(entry => [entry.stage, entry.prompt]));
  assert.match(byStage['01-facts'], /Facts 最多 10 条/);
  assert.match(byStage['01-facts'], /合计以 500 字为上限/);
  assert.match(byStage['01r-budget-review'], /当前数量 11 超过本折预算 10/);
  assert.match(byStage['01r-budget-review'], /合计以 500 字为上限/);
  assert.match(byStage['03-topic-update'], /本折 Topics 合计以 400 字为上限/);
  for (const { prompt } of promptsSeen) assert.doesNotMatch(prompt, /\{\{[^}]+\}\}/);
  assert.equal(generated.projection.units.length, 1);
});
