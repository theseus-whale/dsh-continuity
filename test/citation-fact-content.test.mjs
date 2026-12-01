import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBackgroundFirst } from '../src/citation/background-first.mjs';

const actualFailureLine = '止血做法：按 fromSeq 重排 threads.json（备份 threads.json.bak-order-2026-10-30T01-39-06-369Z，写前验 seq 集合哈希不变且自身 0 重叠），再按时间上最后一段重算线程级字段；复查 coveredTo=50707、load 无 autoSaveError。此为止血非修复。';

test('one Fact may contain complementary sentences without being split', () => {
  const parsed = parseBackgroundFirst({
    foldId: '9b320199-2c8b-4b7b-8132-46f0e770bfd4',
    summary: `[Background 1]\nActivity: 排序止血。\nCurrent: 已完成。\nNext: 无。\n\n[Facts]\n[Background 1]${actualFailureLine}`,
  });
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.units.length, 1);
  assert.equal(parsed.units[0].text, actualFailureLine);
});

test('a Fact still requires a complete sentence ending', () => {
  const parsed = parseBackgroundFirst({
    foldId: 'unterminated-fact',
    summary: '[Background 1]\nActivity: 内容检查。\nCurrent: 进行中。\nNext: 无。\n\n[Facts]\n[Background 1]这条没有结束',
  });
  assert.deepEqual(parsed.errors.map(error => error.code), ['invalid-conclusion-sentence']);
});
