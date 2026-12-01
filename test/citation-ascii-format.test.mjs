import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBackgroundFirst } from '../src/citation/background-first.mjs';
import { CITATION_SUMMARY_PROMPT, CITATION_PROMPT_VERSION } from '../src/citation/fold.mjs';
import { materializeBackgroundSummary } from '../src/citation/alignment-v2.mjs';

test('only the English Host structure is accepted', () => {
  const valid = parseBackgroundFirst({
    foldId: 'ascii-only',
    summary: '[Background 1]\nActivity: 连续性工程。\nCurrent: 已切换格式。\nNext: 无。\n\n[Facts]\n[Background 1]英文结构已经生效。',
  });
  assert.deepEqual(valid.errors, []);
  assert.equal(valid.backgrounds.length, 1);
  assert.equal(valid.units.length, 1);
  const legacy = parseBackgroundFirst({
    foldId: 'legacy-only',
    summary: '【背景｜1】\n活动：连续性工程。\n\n【结论】\n【背景｜1】旧格式不再接受。',
  });
  assert.deepEqual(legacy.errors.map(error => error.code), ['legacy-format-forbidden']);
  assert.equal(legacy.backgrounds.length, 0);
  assert.equal(legacy.units.length, 0);
});

test('prompt v27 contains only the new structural markers', () => {
  assert.equal(CITATION_PROMPT_VERSION, 'citation-fold-shadow-v27');
  assert.match(CITATION_SUMMARY_PROMPT, /\[Background 1\]/);
  assert.match(CITATION_SUMMARY_PROMPT, /\[Facts\]/);
  assert.match(CITATION_SUMMARY_PROMPT, /Activity:/);
  assert.match(CITATION_SUMMARY_PROMPT, /Current:/);
  assert.match(CITATION_SUMMARY_PROMPT, /Next:/);
  assert.doesNotMatch(CITATION_SUMMARY_PROMPT, /【|】|\[Conclusion\]|活动：|当前状态：|接下来：/);
  const retired = parseBackgroundFirst({
    foldId: 'retired-english',
    summary: '[Background 1]\nActivity: 旧格式。\n\n[Conclusion]\n[Background 1]旧 Conclusion 不再接受。',
  });
  assert.deepEqual(retired.errors.map(error => error.code), ['legacy-format-forbidden']);
});

test('materialized summary retains the same English structure', () => {
  const text = materializeBackgroundSummary({
    backgrounds: [{ slot: 1, text: 'Activity: 格式统一。\nCurrent: 已完成。\nNext: 无。' }],
    aligned: [{ backgroundSlot: 1, text: '英文结构已经生效。', references: [{ seqStart: 1, seqEnd: 2, turnId: 'turn-000001' }] }],
  });
  assert.match(text, /^\[Background 1\]/);
  assert.match(text, /\[Facts\]\n\[Background 1\]英文结构已经生效。 \[seq 1-2｜turn-000001\]/);
  assert.doesNotMatch(text, /【|】|\[Conclusion\]/);
});
