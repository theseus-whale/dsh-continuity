import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCitationFoldPlans, buildCitationRangePlan } from '../src/citation/fold.mjs';
import { generateCitationSummary } from '../src/citation/generate.mjs';

const events = [
  { seq: 1, type: 'user/message', data: { message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '记录苹果方案' }] } } },
  { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '已记录苹果方案' }] } } },
];
const host = ['[Background 1]', 'Activity: 方案记录。', '', '[Facts]', '[Background 1]苹果方案已经记录。'].join('\n');
const materialized = '[Background 1]\nActivity: 方案记录。\n\n[Facts]\n[Background 1]苹果方案已经记录。 [seq 1-2｜turn-000001]';
const legacyMaterialized = '苹果方案已经记录。 [seq 1-2｜turn-000001]';
const appleEmbedder = async text => {
  const source = String(text);
  const vector = [source.includes('苹果') ? 1 : 0, source.includes('香蕉') ? 1 : 0];
  const norm = Math.hypot(...vector) || 1;
  return vector.map(value => value / norm);
};

test('running fold and historical rebuild share the exact same source-view builder', () => {
  const marker = { seq: 3, type: 'compaction/summary', data: { compactionId: 'f1', from: 1, to: 2 } };
  const historical = buildCitationFoldPlans({ sessionId: 's1', events: [...events, marker] });
  const current = buildCitationRangePlan({ sessionId: 's1', events, foldId: 'current', from: 1, to: 2 });
  assert.equal(current.sourceView, historical.plans[0].sourceView);
  assert.match(current.sourceView, /\[seq 1-2｜turn-000001\]/);
  assert.match(current.sourceView, /\[用户\]/);
  assert.doesNotMatch(current.sourceView, /\[seq 1｜用户\]/);
  assert.deepEqual(current.turnIds, ['turn-000001']);
  // Alignment sees the same raw natural turns the Host saw, never the summary.
  assert.deepEqual(current.turnDocs, [{
    turnId: 'turn-000001', seqStart: 1, seqEnd: 2, text: '记录苹果方案\n已记录苹果方案',
  }]);
  assert.deepEqual(historical.plans[0].turnDocs, current.turnDocs);
});

test('generator returns only a fully valid citation summary', async () => {
  let calls = 0;
  const generated = await generateCitationSummary({
    sessionId: 's1', foldId: 'f1', events, sourceView: 'source', maxAttempts: 2, embedder: appleEmbedder,
    provider: async () => { calls += 1; return { text: host, finishReason: { kind: 'stop' } }; },
  });
  assert.equal(calls, 1);
  assert.equal(generated.responseText, host);
  assert.equal(generated.text, materialized);
  assert.equal(generated.projection.units.length, 1);
  assert.equal(generated.projection.errors.length, 0);
  assert.equal(generated.projection.units[0].references[0].turnId, 'turn-000001');
  assert.equal(generated.backgrounds.length, 1);
  assert.deepEqual(generated.coverage.turns.map(turn => turn.status), ['covered']);
});

test('generator feeds a structured background-first failure into one bounded retry', async () => {
  const prompts = [];
  const generated = await generateCitationSummary({
    sessionId: 's1', foldId: 'f1', events, sourceView: 'source', maxAttempts: 2, embedder: appleEmbedder,
    provider: async ({ prompt }) => {
      prompts.push(prompt);
      return { text: prompts.length === 1
        ? ['[Background 1]', 'Activity: 方案记录。', '', '[Facts]', '[Background 2]苹果方案已经记录。'].join('\n')
        : host, finishReason: { kind: 'stop' } };
    },
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /unknown-background-handle/);
  assert.match(prompts[1], /事实行首的背景编号必须与上面声明过的背景块一致/);
  assert.equal(generated.attempts.length, 2);
  assert.equal(generated.attempts[0].ok, false);
  assert.equal(generated.attempts[1].ok, true);
});

test('empty membership retry asks for a new conclusion from the current fold only', async () => {
  const prompts = [];
  const generated = await generateCitationSummary({
    sessionId: 's1', foldId: 'f1', events, sourceView: 'source', maxAttempts: 2, embedder: appleEmbedder,
    provider: async ({ prompt }) => {
      prompts.push(prompt);
      return { text: prompts.length === 1
        ? ['[Background 1]', 'Activity: 方案记录。', '', '[Facts]'].join('\n')
        : host, finishReason: { kind: 'stop' } };
    },
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /empty-background-membership/);
  assert.match(prompts[1], /本折没有任何有效事实/);
  assert.match(prompts[1], /不要复制上一折背景或为旧背景补写/);
  assert.doesNotMatch(prompts[1], /每个背景块至少要有对应的一条结论/);
  assert.equal(generated.attempts.length, 2);
  assert.equal(generated.attempts[0].ok, false);
  assert.equal(generated.attempts[1].ok, true);
  assert.equal(generated.projection.units.length, 1);
  assert.equal(generated.projection.backgrounds.length, 1);
});

test('length-terminated output is not accepted as a successful fold', async () => {
  await assert.rejects(generateCitationSummary({
    sessionId: 's1', foldId: 'f1', events, sourceView: 'source', maxAttempts: 1, embedder: appleEmbedder,
    provider: async () => ({ text: host, finishReason: { kind: 'length' } }),
  }), /provider finish reason: length/);
});

test('only a truncation retry receives a bounded doubled output budget', async () => {
  const budgets = [];
  const prompts = [];
  const generated = await generateCitationSummary({
    sessionId: 's1', foldId: 'f1', events, sourceView: 'source', maxAttempts: 2, maxTokens: 4096, embedder: appleEmbedder,
    provider: async ({ maxTokens, prompt }) => {
      budgets.push(maxTokens); prompts.push(prompt);
      return budgets.length === 1
        ? { text: host, finishReason: { kind: 'max-tokens' } }
        : { text: host, finishReason: { kind: 'stop' } };
    },
  });
  assert.deepEqual(budgets, [4096, 8192]);
  assert.match(prompts[1], /增加预算只用于完整输出规定结构/);
  assert.equal(generated.attempts[1].maxTokens, 8192);
});

test('structure retry keeps the original output budget', async () => {
  const budgets = [];
  await generateCitationSummary({
    sessionId: 's1', foldId: 'f1', events, sourceView: 'source', maxAttempts: 2, maxTokens: 4096, embedder: appleEmbedder,
    provider: async ({ maxTokens }) => {
      budgets.push(maxTokens);
      return { text: budgets.length === 1 ? '苹果方案已经记录。｜turn-000001' : host, finishReason: { kind: 'stop' } };
    },
  });
  assert.deepEqual(budgets, [4096, 4096]);
});

test('retry removes a preface before the first background block without weakening structure checks', async () => {
  const prompts = [];
  const preface = '用户要求整理背景与结论。以下为摘要。';
  const generated = await generateCitationSummary({
    sessionId: 's1', foldId: 'f1', events, sourceView: 'source', maxAttempts: 2, embedder: appleEmbedder,
    provider: async ({ prompt }) => {
      prompts.push(prompt);
      return { text: prompts.length === 1 ? `${preface}\n${host}` : host, finishReason: { kind: 'stop' } };
    },
  });
  assert.match(prompts[0], /仅输出指定结构/);
  assert.match(prompts[0], /仅输出指定结构/);
  assert.match(prompts[1], /background-text-before-declaration/);
  assert.match(prompts[1], /第一行起直接写 \[Background N\] 声明，声明之前不得有任何文字/);
  assert.equal(generated.attempts[0].invalidReferences, 1);
  assert.equal(generated.attempts[0].rejectedUnits, 1);
  assert.equal(generated.projection.units.length, 1);
  assert.equal(generated.responseText, host);
});

test('tool results inherit the block turn and no conclusion may derive a turnId from its seq', async () => {
  const regressionEvents = Array.from({ length: 29 }, (_, offset) => {
    const seq = 63 + offset;
    if (seq === 67) {
      return { seq, type: 'tool/result', data: { content: [{ type: 'text', text: '目录结果' }] } };
    }
    const text = seq === 63 ? '先检查目录' : seq === 91 ? '检查完成' : `过程 ${seq}`;
    return { seq, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text }] } } };
  });
  const regressionChunks = [{
    chunkId: 'c'.repeat(64), chunkIndex: 0, turnId: 'turn-000061', seqStart: 61, seqEnd: 91,
    eventOffsets: [{ seq: 63 }, { seq: 67 }, { seq: 91 }],
  }];
  const plan = buildCitationRangePlan({
    sessionId: 's1', foldId: 'fold-regression', events: regressionEvents, from: 63, to: 91,
    chunks: regressionChunks,
  });
  assert.deepEqual(plan.turnIds, ['turn-000061']);
  assert.match(plan.sourceView, /\[工具结果\]/);
  assert.doesNotMatch(plan.sourceView, /\[seq 67｜工具结果\]/);
  let request = null;
  const generated = await generateCitationSummary({
    sessionId: 's1', foldId: 'fold-regression', events: regressionEvents, chunks: regressionChunks,
    sourceView: plan.sourceView, turnDocs: plan.turnDocs, from: plan.from, to: plan.to, maxAttempts: 1,
    embedder: async () => [1, 0],
    provider: async input => {
      request = input;
      return { text: ['[Background 1]', 'Activity: 工具归档。', '', '[Facts]', '[Background 1]工具结果已经归档。'].join('\n'), finishReason: { kind: 'stop' } };
    },
  });
  assert.match(request.prompt, /保留已完成、进行中与待验证内容/);
  assert.match(request.prompt, /按共同活动归并原文并连续编号/);
  assert.doesNotMatch(request.prompt, /坐标|seq|turnId|contextId|证据引用|turn-000067/);
  assert.equal(generated.projection.units.length, 1);
  assert.equal(generated.projection.units[0].references[0].seqStart, 63);
  assert.equal(generated.projection.units[0].references[0].seqEnd, 91);
});

test('retry prompt omits source coordinates and soft conclusion quotas', async () => {
  const { citationRetryPrompt, citationRetrySourceHints } = await import('../src/citation/generate.mjs');
  const errors = [{ code: 'unknown-turn', reference: { seqStart: 405, seqEnd: 405, turnId: 'turn-000405' } }];
  const chunks = [
    { chunkId: 'a'.repeat(64), chunkIndex: 0, turnId: 'turn-000403', seqStart: 405, seqEnd: 405 },
    { chunkId: 'b'.repeat(64), chunkIndex: 0, turnId: 'turn-000412', seqStart: 412, seqEnd: 412 },
  ];
  const hints = citationRetrySourceHints(errors, chunks);
  assert.deepEqual(hints, ['[seq 405-405｜turn-000403]']);
  const prompt = citationRetryPrompt('3 invalid reference(s)', errors, hints, 22);
  assert.doesNotMatch(prompt, /405|000403|000405|坐标|turnId|contextId|证据引用/);
  assert.doesNotMatch(prompt, /约 22 条结论|软参考/);
});

test('retry diagnostics do not reintroduce reference-shaped coordinates', async () => {
  const { citationRetryPrompt, citationRetrySourceHints } = await import('../src/citation/generate.mjs');
  const errors = [{
    code: 'scope-only-evidence',
    block: 2,
    unitCount: 4,
    reference: { seqStart: 73, seqEnd: 81, turnId: 'turn-000061' },
  }];
  const chunks = [{
    chunkId: 'a'.repeat(64),
    chunkIndex: 0,
    turnId: 'turn-000061',
    seqStart: 73,
    seqEnd: 81,
    eventOffsets: [{ seq: 73 }, { seq: 74 }, { seq: 81 }],
  }];
  const hints = citationRetrySourceHints(errors, chunks);
  assert.deepEqual(hints, [
    '[seq 73-73｜turn-000061]',
    '[seq 74-74｜turn-000061]',
    '[seq 81-81｜turn-000061]',
  ]);
  const prompt = citationRetryPrompt('3 invalid reference(s)', errors, hints, 22);
  assert.doesNotMatch(prompt, /73-73|000061|坐标|turnId|contextId|证据引用/);
});

test('citation folds inherit the unified allowlist instead of opening to every preset session', async () => {
  const { citationFoldSessionAllowed } = await import('../src/citation/generate.mjs');
  const unifiedFold = { sessionIds: new Set(['allowed']) };
  unifiedFold.citationShadow = { enabled: true };
  assert.equal(citationFoldSessionAllowed(unifiedFold.citationShadow, unifiedFold, 'allowed'), true);
  assert.equal(citationFoldSessionAllowed(unifiedFold.citationShadow, unifiedFold, 'other'), false);
  assert.equal(citationFoldSessionAllowed({ enabled: true, sessionIds: ['explicit'] }, unifiedFold, 'explicit'), true);
  assert.equal(citationFoldSessionAllowed({ enabled: false }, unifiedFold, 'allowed'), false);
});

test('several conclusions may point at one natural turn without duplicating the coordinate work', async () => {
  const prompts = [];
  const precise = ['[Background 1]', 'Activity: 方案记录。', '', '[Facts]', '[Background 1]苹果方案已经记录。', '[Background 1]苹果记录已经复核。'].join('\n');
  const generated = await generateCitationSummary({
    sessionId: 's1', foldId: 'f1', events, sourceView: 'source', maxAttempts: 2, embedder: appleEmbedder,
    provider: async ({ prompt }) => {
      prompts.push(prompt);
      return { text: precise, finishReason: { kind: 'stop' } };
    },
  });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /分别成行/);
  assert.match(prompts[0], /保留已完成、进行中与待验证内容/);
  assert.match(prompts[0], /标注所属 Background/);
  assert.equal(generated.projection.topics.length, 0);
  assert.equal(generated.projection.units.length, 2);
  assert.equal(generated.projection.units[0].schemaVersion, 'citation-unit/v3');
  assert.deepEqual(generated.projection.units[0].references, generated.projection.units[1].references);
});

test('legacy topic and turnId output is rejected by the background-first contract', async () => {
  const prompts = [];
  const legacy = '交接工作线 {范围：[seq 1-2｜turn-000001]}：\n苹果方案已经记录。 [seq 1-1｜turn-000001]';
  const generated = await generateCitationSummary({
    sessionId: 's1', foldId: 'f1', events, sourceView: 'source', maxAttempts: 2, embedder: appleEmbedder,
    provider: async ({ prompt }) => {
      prompts.push(prompt);
      return { text: prompts.length === 1 ? legacy : host, finishReason: { kind: 'stop' } };
    },
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /仅输出指定结构/);
  assert.match(generated.attempts[0].error, /missing-conclusion-section/);
  assert.equal(generated.projection.topics.length, 0);
  assert.equal(generated.projection.units.length, 1);
    assert.equal(generated.responseText, host);
});

test('shared gate reports an unreferenced explanation line in a legacy parsed summary', async () => {
  const { citationProjectionFailure } = await import('../src/citation/generate.mjs');
  const { parseCitationSummary } = await import('../src/citation/parse.mjs');
  const projection = parseCitationSummary({
    sessionId: 's1', foldId: 'f1', events,
    summary: `${legacyMaterialized}\n这行补充说明没有引用。`,
  });
  assert.equal(projection.units.length, 1);
  assert.equal(projection.units[0].schemaVersion, 'citation-unit/v3');
  assert.equal(projection.stats.unreferencedBlocks, 1);
  assert.equal(citationProjectionFailure(projection), '1 unreferenced block(s)');
});
