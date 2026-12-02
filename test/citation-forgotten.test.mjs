import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { forgetCitationMemory } from '../src/citation/forget.mjs';
import { readForgotten, writeForgotten } from '../src/citation/forgotten.mjs';
import { applyForgottenAfterGeneration } from '../src/citation/forgotten-mapping.mjs';
import { readCitationShadow, writeFoldProjection } from '../src/citation/store.mjs';
import { recallCitationShadow, formatCitationRecall } from '../src/citation/query.mjs';
import { relatedCitationState } from '../src/citation/related.mjs';
import { createMemoryCorrectionTool } from '../src/citation/memory-correction-tool.mjs';
import { createMemoryForgetTool } from '../src/citation/memory-forget-tool.mjs';
import { createMemoryRestoreTool } from '../src/citation/memory-restore-tool.mjs';
import { restoreCitationMemory, searchForgottenMemory } from '../src/citation/restore.mjs';
import { createHostRebuildService } from '../src/fullseed/host-rebuild.mjs';

const embedding = { model: 'forgotten-test', revision: '1', dimensions: 2 };
const ids = {
  a: 'bu-aaaaaaaaaaaaaaaaaaaaaaaa', b: 'bu-bbbbbbbbbbbbbbbbbbbbbbbb', c: 'bu-cccccccccccccccccccccccc',
};
const topics = { left: '1'.repeat(64), right: '2'.repeat(64) };
const message = (seq, role, text) => ({
  seq, type: role === 'user' ? 'user/message' : 'assistant/message',
  data: { message: { role, source: role === 'user' ? { kind: 'user' } : undefined, content: [{ type: 'text', text }] } },
});
const reference = { turnId: 'turn-000001', seqStart: 1, seqEnd: 2 };

function unit(unitId, topicKey, topicSlot, text, vector) {
  return {
    schemaVersion: 'citation-unit/v3', unitId, sessionId: 's1', foldId: 'fold-1',
    unitIndex: 0, sourceLine: 1, conclusionIndex: 1,
    text, embeddingText: text, displayText: text,
    references: [reference], alignmentKind: 'single-turn', supportScore: 0.8,
    baselineSupport: 0.8, margin: 0.3, choiceReason: 'initial', reviewFlag: false,
    summarySha256: 'e'.repeat(64), topicSlot, topicKey, vector,
  };
}

function prepare(root) {
  fs.rmSync(root, { recursive: true, force: true });
  const projection = {
    units: [
      unit(ids.a, topics.left, 1, '苹果噪声应当遗忘。', [0, 1]),
      unit(ids.b, topics.left, 1, '苹果方案仍然保留。', [1, 0]),
      unit(ids.c, topics.right, 2, '香蕉噪声单独成题。', [0.6, 0.8]),
    ],
    backgrounds: [
      { slot: 1, topicKey: topics.left, text: 'Topic: 苹果组合。', memberCount: 2, vector: [0, 1] },
      { slot: 2, topicKey: topics.right, text: 'Topic: 香蕉噪声。', memberCount: 1, vector: [0.6, 0.8] },
    ],
    summarySha256: 'b'.repeat(64), rawSha256: 'c'.repeat(64), contextHash: 'd'.repeat(64),
    errors: [], stats: { acceptedUnits: 3, references: 3, bodyCharacters: 42, reviewUnits: 0 },
    review: { required: false, reasons: [], reviewUnits: 0 },
  };
  writeFoldProjection(root, { sessionId: 's1', foldId: 'fold-1', from: 1, to: 2, checkpoint: 7, embedding, projection });
}

const forgetFact = (root, unitId, overrides = {}) => forgetCitationMemory({
  root, sessionId: 's1', targetType: 'fact', unitId, ...overrides,
});
const forgetTopic = (root, topicKey, overrides = {}) => forgetCitationMemory({
  root, sessionId: 's1', targetType: 'topic', topicKey, ...overrides,
});

test('Fact soft forget retains text, removes vectors, filters every recall ranking and invalidates its bundle', async () => {
  const root = path.resolve('.test-temp', 'forget-fact-soft');
  prepare(root);
  const before = readCitationShadow(root);
  const bundle = path.join(root, 'topic-bundles', 'fold-1', `${topics.left}.json`);
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  fs.writeFileSync(bundle, '{}');
  const audit = await forgetFact(root, ids.a);
  const after = readCitationShadow(root);
  const forgotten = after.folds[0].units.find(item => item.unitId === ids.a);
  assert.equal(forgotten.forgotten, true);
  assert.equal(forgotten.vector, null);
  assert.equal(forgotten.forget.cause, 'explicit');
  assert.equal(forgotten.text, '苹果噪声应当遗忘。');
  assert.deepEqual(after.folds[0].units.find(item => item.unitId === ids.b), before.folds[0].units[1]);
  assert.equal(after.folds[0].topics.find(item => item.topicKey === topics.left).forgotten, undefined);
  assert.equal(after.folds[0].topics.find(item => item.topicKey === topics.left).activeMemberCount, 1);
  assert.equal(audit.vector.embeddingCalls, 0);
  assert.equal(audit.factCountAfter, 3);
  assert.equal(audit.activeFactCountAfter, 2);
  assert.equal(fs.existsSync(bundle), false);
  const journal = readForgotten(root, 's1');
  assert.equal(journal.schemaVersion, 'memory-forgotten/v2');
  assert.equal(journal.entries.length, 1);
  assert.equal(journal.entries[0].text, undefined);
  assert.equal(journal.entries[0].cause, 'explicit');
  for (const rankBy of ['cosine', 'bm25', 'hybrid']) {
    const recalled = await recallCitationShadow({
      root, sessionId: 's1', query: '苹果噪声应当遗忘', cutoff: 7, rankBy,
      embedder: async () => [0, 1],
    });
    assert.equal(JSON.stringify(recalled).includes('苹果噪声应当遗忘。'), false, rankBy);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('Topic forget cascades without overwriting a prior explicit Fact intention; related ignores both', async () => {
  const root = path.resolve('.test-temp', 'forget-topic-cascade');
  prepare(root);
  await forgetFact(root, ids.a);
  const audit = await forgetTopic(root, topics.left);
  const fold = readCitationShadow(root).folds[0];
  const a = fold.units.find(item => item.unitId === ids.a);
  const b = fold.units.find(item => item.unitId === ids.b);
  const topic = fold.topics.find(item => item.topicKey === topics.left);
  assert.equal(topic.forgotten, true);
  assert.equal(topic.vector, null);
  assert.equal(topic.forget.cause, 'explicit');
  assert.equal(a.forget.cause, 'explicit');
  assert.equal(b.forget.cause, 'topic-cascade');
  assert.equal(b.forget.cascadeFromTopicKey, topics.left);
  assert.equal(audit.cascadeFactCount, 1);
  assert.equal(fold.units.find(item => item.unitId === ids.c).forgotten, undefined);
  assert.equal(fold.topics.find(item => item.topicKey === topics.right).forgotten, undefined);
  const related = await relatedCitationState({
    state: readCitationShadow(root), sessionId: 's1', cutoff: 7,
    events: [message(1, 'user', '苹果'), message(2, 'assistant', '收到'), message(3, 'user', '后续'), message(4, 'assistant', '好的')],
    embedder: async () => [1, 0], turnId: 'turn-000001', before: 0, after: 1,
  });
  assert.deepEqual(related.conclusionQuery.unitIds, [ids.c]);
  assert.deepEqual(related.conclusionQuery.topicKeys, [topics.right]);
  const presented = formatCitationRecall(await recallCitationShadow({
    root, sessionId: 's1', query: '苹果组合', cutoff: 7, embedder: async () => [0, 1],
  }), { tau: 0 });
  assert.doesNotMatch(presented, /苹果噪声应当遗忘|苹果方案仍然保留/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('last active Fact soft-forgets its Topic but leaves an auditable non-empty projection frame', async () => {
  const root = path.resolve('.test-temp', 'forget-last-fact');
  prepare(root);
  await forgetFact(root, ids.a);
  await forgetFact(root, ids.b);
  const fold = readCitationShadow(root).folds[0];
  assert.equal(fold.units.length, 3);
  assert.equal(fold.topics.length, 2);
  assert.equal(fold.topics.find(item => item.topicKey === topics.left).forgotten, true);
  assert.equal(fold.topics.find(item => item.topicKey === topics.left).forget.cause, 'no-active-facts');
  assert.equal(fold.stats.activeUnits, 1);
  assert.equal(fold.stats.activeTopics, 1);
  const entries = readForgotten(root, 's1').entries;
  assert.ok(entries.some(entry => entry.kind === 'topic' && entry.targetId === topics.left && entry.cause === 'no-active-facts'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('an explicit Topic intention survives member Fact changes and repeated forgets are inert', async () => {
  const root = path.resolve('.test-temp', 'forget-topic-provenance-idempotence');
  prepare(root);
  await forgetTopic(root, topics.left);
  const member = await forgetFact(root, ids.a);
  assert.equal(member.changed, true);
  let fold = readCitationShadow(root).folds[0];
  assert.equal(fold.topics.find(item => item.topicKey === topics.left).forget.cause, 'explicit');
  assert.equal(fold.units.find(item => item.unitId === ids.a).forget.cause, 'explicit');
  const entries = readForgotten(root, 's1').entries;
  assert.equal(entries.length, 4);
  assert.equal(entries.some(entry => entry.kind === 'topic' && entry.cause === 'no-active-facts'), false);
  const stateBeforeRepeat = fs.readFileSync(path.join(root, 'state.json'));
  const journalBeforeRepeat = fs.readFileSync(path.join(root, 'forgotten.json'));
  for (const repeated of [await forgetFact(root, ids.a), await forgetTopic(root, topics.left)]) {
    assert.equal(repeated.changed, false);
    assert.equal(repeated.vector.status, 'unchanged');
    assert.equal(repeated.text.status, 'unchanged');
    assert.equal(repeated.bm25.status, 'unchanged');
    assert.deepEqual(repeated.bundles, []);
  }
  assert.deepEqual(fs.readFileSync(path.join(root, 'state.json')), stateBeforeRepeat);
  assert.deepEqual(fs.readFileSync(path.join(root, 'forgotten.json')), journalBeforeRepeat);
  fs.rmSync(root, { recursive: true, force: true });
});

test('invalid identity and commit failure leave state, journal and bundle unchanged', async () => {
  const root = path.resolve('.test-temp', 'forget-rejections');
  prepare(root);
  const before = fs.readFileSync(path.join(root, 'state.json'));
  await assert.rejects(forgetFact(root, ids.a, { expectedFoldId: 'other-fold' }), /not expected fold/);
  assert.deepEqual(fs.readFileSync(path.join(root, 'state.json')), before);
  assert.equal(fs.existsSync(path.join(root, 'forgotten.json')), false);
  const bundle = path.join(root, 'topic-bundles', 'fold-1', `${topics.left}.json`);
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  fs.writeFileSync(bundle, 'cached-bundle');
  const stateUpdater = async (_root, options) => {
    await options.update(structuredClone(readCitationShadow(root, { expectedSessionId: 's1' })));
    throw new Error('simulated state commit failure');
  };
  await assert.rejects(forgetFact(root, ids.a, { stateUpdater }), /simulated state commit failure/);
  assert.deepEqual(fs.readFileSync(path.join(root, 'state.json')), before);
  assert.equal(fs.existsSync(path.join(root, 'forgotten.json')), false);
  assert.equal(fs.readFileSync(bundle, 'utf8'), 'cached-bundle');
  fs.rmSync(root, { recursive: true, force: true });
});

test('stale running or cancelling rebuild records become interrupted instead of blocking forget', async () => {
  for (const status of ['running', 'cancelling']) {
    const root = path.resolve('.test-temp', `forget-stale-${status}`);
    prepare(root);
    const jobDir = path.join(root, 'citation-rebuild-jobs', `job-${status}`);
    fs.mkdirSync(jobDir, { recursive: true });
    const jobFile = path.join(jobDir, 'job.json');
    fs.writeFileSync(jobFile, JSON.stringify({ jobId: `job-${status}`, sessionId: 's1', status }));
    const audit = await forgetFact(root, ids.a);
    assert.equal(audit.changed, true);
    assert.equal(JSON.parse(fs.readFileSync(jobFile, 'utf8')).status, 'interrupted');
    assert.equal(readCitationShadow(root).folds[0].units.find(item => item.unitId === ids.a).forgotten, true);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('recall and related defensively exclude active-looking members of a forgotten Topic', async () => {
  const root = path.resolve('.test-temp', 'forget-inconsistent-topic-defense');
  prepare(root);
  const { updateCitationShadow } = await import('../src/citation/store.mjs');
  await updateCitationShadow(root, {
    expectedSessionId: 's1',
    update: payload => {
      const topic = payload.folds[0].topics.find(item => item.topicKey === topics.left);
      topic.forgotten = true;
      topic.vector = null;
      return payload;
    },
  });
  const recalled = await recallCitationShadow({
    root, sessionId: 's1', query: '苹果组合', cutoff: 7, embedder: async () => [0, 1],
  });
  assert.equal(JSON.stringify(recalled).includes(ids.a), false);
  assert.equal(JSON.stringify(recalled).includes(ids.b), false);
  assert.equal(JSON.stringify(recalled).includes('苹果噪声应当遗忘。'), false);
  const related = await relatedCitationState({
    state: readCitationShadow(root), sessionId: 's1', cutoff: 7,
    events: [message(1, 'user', '苹果'), message(2, 'assistant', '收到'), message(3, 'user', '后续'), message(4, 'assistant', '好的')],
    embedder: async () => [1, 0], turnId: 'turn-000001', before: 0, after: 1,
  });
  assert.deepEqual(related.conclusionQuery.unitIds, [ids.c]);
  assert.deepEqual(related.conclusionQuery.topicKeys, [topics.right]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('memory_correction is correct-only and memory_forget validates Fact and Topic dispatch', async () => {
  const correctionCalls = [];
  const correction = createMemoryCorrectionTool({ citation: async args => { correctionCalls.push(args); return { status: 'ok' }; } });
  const exec = { agent: { session: { id: 's1' } } };
  await correction.execute({ unitId: ids.a, text: '修正文本', turnIds: ['turn-000001'] }, exec);
  assert.equal(correctionCalls[0].action, 'correct');
  assert.equal(correction.parameters.required, undefined);
  assert.deepEqual(correction.parameters.oneOf.map(branch => branch.required), [
    ['action'], ['unitId', 'text', 'turnIds'],
  ]);
  await assert.rejects(correction.execute({ action: 'delete', unitId: ids.a, turnIds: ['turn-000001'] }, exec), /moved to memory_forget/);

  const calls = [];
  const tool = createMemoryForgetTool({ citation: async args => { calls.push(args); return { status: 'ok' }; } });
  await tool.execute({ targetType: 'fact', unitId: ids.a, expectedFoldId: 'fold-1' }, exec);
  await tool.execute({ targetType: 'topic', topicKey: topics.left }, exec);
  assert.equal(calls[0].targetType, 'fact');
  assert.equal(calls[1].topicKey, topics.left);
  await assert.rejects(tool.execute({ targetType: 'fact', topicKey: topics.left }, exec), /unitId is required/);
  await assert.rejects(tool.execute({ targetType: 'topic', topicKey: topics.left, unitId: ids.a }, exec), /unitId must be omitted/);
});

test('post-generation Topic mapping cascades to all new members without embedding forgotten targets', async () => {
  const projection = {
    units: [unit(ids.a, topics.left, 1, '换措辞后的甲。', [9, 9]), unit(ids.b, topics.left, 1, '换措辞后的乙。', [9, 9])],
    backgrounds: [{ slot: 1, topicKey: topics.left, text: '换措辞后的 Topic。', memberCount: 2, vector: [9, 9] }],
    errors: [], stats: {}, review: { required: false, reasons: [] },
  };
  const forgotten = [{ id: 'forgot-old-topic', action: 'forget', kind: 'topic', foldId: 'fold-1', targetId: topics.left, operationId: 'forget-old', cause: 'explicit', createdAt: 'now', text: '旧 Topic。' }];
  await applyForgottenAfterGeneration({
    provider: async () => ({ text: JSON.stringify({ matches: [{ newTopicKey: topics.left, matchedForgottenId: 'forgot-old-topic', forgotten: true }], unresolved: [] }) }),
    projection, forgotten, sessionId: 's1', foldId: 'fold-1', promptVersion: 'test',
  });
  assert.equal(projection.backgrounds[0].forgotten, true);
  assert.ok(projection.units.every(item => item.forgotten === true && item.vector === null));
  assert.ok(projection.units.every(item => item.forget.cause === 'topic-cascade'));
  assert.equal(projection.stats.activeUnits, 0);
  assert.equal(projection.forgottenMappings.schema, 'memory-forget-mapping/v1');
  assert.equal(projection.forgottenMappings.attempt, 1);
  assert.equal(projection.forgottenMappings.maxTokens, 2048);
});

test('mapped Topic absorbs redundant cascade mappings when Host merges old Facts', async () => {
  const projection = {
    units: [unit(ids.a, topics.left, 1, '合并后的甲和乙。', [9, 9]), unit(ids.b, topics.left, 1, '新丙。', [9, 9])],
    backgrounds: [{ slot: 1, topicKey: topics.left, text: '新 Topic。', memberCount: 2, vector: [9, 9] }],
    errors: [], stats: {}, review: { required: false, reasons: [] },
  };
  const forgotten = [
    { id: 'forgot-topic', action: 'forget', kind: 'topic', foldId: 'fold-1', targetId: topics.left,
      operationId: 'forget-topic', cause: 'explicit', createdAt: 'now', text: '旧 Topic。' },
    { id: 'forgot-a', action: 'forget', kind: 'fact', foldId: 'fold-1', targetId: 'old-a',
      operationId: 'forget-topic', cause: 'topic-cascade', cascadeFromTopicKey: topics.left, createdAt: 'now', text: '旧甲。' },
    { id: 'forgot-b', action: 'forget', kind: 'fact', foldId: 'fold-1', targetId: 'old-b',
      operationId: 'forget-topic', cause: 'topic-cascade', cascadeFromTopicKey: topics.left, createdAt: 'now', text: '旧乙。' },
  ];
  await applyForgottenAfterGeneration({
    provider: async () => ({ text: JSON.stringify({ matches: [
      { newTopicKey: topics.left, matchedForgottenId: 'forgot-topic', forgotten: true },
      { newUnitId: ids.a, matchedForgottenId: 'forgot-a', forgotten: true },
      { newUnitId: ids.a, matchedForgottenId: 'forgot-b', forgotten: true },
    ], unresolved: [] }) }),
    projection, forgotten, sessionId: 's1', foldId: 'fold-1', promptVersion: 'test',
  });
  assert.deepEqual(projection.forgottenMappings.matches, [
    { newTopicKey: topics.left, matchedForgottenId: 'forgot-topic', forgotten: true },
  ]);
  assert.deepEqual(projection.forgottenMappings.forgottenIds, ['forgot-topic', 'forgot-a', 'forgot-b']);
  assert.ok(projection.units.every(item => item.forgotten === true && item.vector === null));
  assert.equal(projection.backgrounds[0].forgotten, true);
});

test('independent explicit Facts merged into one target remain ambiguous', async () => {
  const projection = {
    units: [unit(ids.a, topics.left, 1, '合并后的甲和乙。', [9, 9])],
    backgrounds: [{ slot: 1, topicKey: topics.left, text: '新 Topic。', memberCount: 1, vector: [9, 9] }],
    errors: [], stats: {}, review: { required: false, reasons: [] },
  };
  const forgotten = ['forgot-a', 'forgot-b'].map((id, index) => ({
    id, action: 'forget', kind: 'fact', foldId: 'fold-1', targetId: `old-${index}`,
    operationId: id, cause: 'explicit', createdAt: 'now', text: `旧 Fact ${index}`,
  }));
  await assert.rejects(applyForgottenAfterGeneration({
    provider: async () => ({ text: JSON.stringify({ matches: [
      { newUnitId: ids.a, matchedForgottenId: 'forgot-a', forgotten: true },
      { newUnitId: ids.a, matchedForgottenId: 'forgot-b', forgotten: true },
    ], unresolved: [] }) }),
    projection, forgotten, sessionId: 's1', foldId: 'fold-1', promptVersion: 'test',
  }), /ambiguous multiple forgotten identities/);
});

test('mapping scales its budget, records failure evidence and rejects two targets for one forgotten identity', async () => {
  const projection = {
    units: [unit(ids.a, topics.left, 1, '新甲。', [9, 9]), unit(ids.b, topics.left, 1, '新乙。', [9, 9])],
    backgrounds: [{ slot: 1, topicKey: topics.left, text: '新 Topic。', memberCount: 2, vector: [9, 9] }],
    errors: [], stats: {}, review: { required: false, reasons: [] },
  };
  const forgotten = Array.from({ length: 8 }, (_, index) => ({
    id: `forgot-${index}`, action: 'forget', kind: 'fact', foldId: 'fold-1', targetId: ids.a,
    operationId: `forget-${index}`, cause: 'explicit', createdAt: 'now', text: `旧 Fact ${index}`,
  }));
  let request;
  await assert.rejects(applyForgottenAfterGeneration({
    provider: async input => {
      request = input;
      return { text: JSON.stringify({ matches: [
        { newUnitId: ids.a, matchedForgottenId: 'forgot-0', forgotten: true },
        { newUnitId: ids.b, matchedForgottenId: 'forgot-0', forgotten: true },
      ], unresolved: [] }), usage: { totalTokens: 17 }, finishReason: { kind: 'stop' } };
    },
    projection, forgotten, sessionId: 's1', foldId: 'fold-1', promptVersion: 'test',
  }), error => {
    assert.match(error.message, /multiple new targets/);
    assert.equal(error.forgottenMapping.stage, 'forgotten-mapping');
    assert.equal(error.forgottenMapping.maxTokens, 4096);
    assert.equal(error.forgottenMapping.usage.totalTokens, 17);
    return true;
  });
  assert.equal(request.maxTokens, 4096);
});

function rebuildEvents() {
  return [
    message(1, 'user', '苹果噪声'), message(2, 'assistant', '已记录'),
    message(3, 'user', '香蕉方案'), message(4, 'assistant', '已记录'),
    { seq: 5, type: 'compaction/summary', data: { compactionId: 'fold-1', from: 1, to: 4 } },
  ];
}

function productionProvider(requests, {
  mapping = 'fact', factText = '苹果噪声应当遗忘。', otherText = '香蕉方案保留。',
  topicText = '当前方案已记录。',
} = {}) {
  return async request => {
    requests.push(request);
    if (request.prompt.startsWith('任务：从本折原文提取可溯源 Facts')) {
      return { text: `[Facts]\n[Fact 1]${factText}\n[Fact 2]${otherText}`, finishReason: { kind: 'stop' } };
    }
    if (request.prompt.startsWith('任务：将 Current Facts')) {
      return { text: '[Topic 1]\nName: 当前方案\nExtends: new\nFacts: Fact 1, Fact 2', finishReason: { kind: 'stop' } };
    }
    if (request.prompt.startsWith('任务：根据本折全文')) {
      return { text: `[Topic 1]\nActivity: 处理方案。\nCurrent: ${topicText}\nNext: 无。`, finishReason: { kind: 'stop' } };
    }
    if (request.prompt.startsWith('任务：将重建结果映射到本折此前已经遗忘的记忆')) {
      if (mapping === 'empty') {
        return { text: JSON.stringify({ matches: [], unresolved: [] }), finishReason: { kind: 'stop' } };
      }
      if (mapping === 'invalid') return { text: 'not-json', finishReason: { kind: 'stop' } };
      if (mapping === 'unresolved') {
        const data = JSON.parse(request.chunk);
        return { text: JSON.stringify({ matches: [], unresolved: data.forgotten.map(entry => entry.id) }), finishReason: { kind: 'stop' } };
      }
      const data = JSON.parse(request.chunk);
      if (mapping === 'topic') {
        const old = data.forgotten.find(entry => entry.kind === 'topic');
        const target = data.projection.topics[0];
        return { text: JSON.stringify({ matches: [{ newTopicKey: target.newTopicKey, matchedForgottenId: old.id, forgotten: true }], unresolved: [] }), finishReason: { kind: 'stop' } };
      }
      const old = data.forgotten.find(entry => entry.kind === 'fact');
      const target = data.projection.units.find(item => item.text.includes('苹果'));
      return { text: JSON.stringify({ matches: [{ newUnitId: target.newUnitId, matchedForgottenId: old.id, forgotten: true }], unresolved: [] }), finishReason: { kind: 'stop' } };
    }
    throw new Error('unexpected production prompt');
  };
}

function service(home, requests, embedder, options) {
  return createHostRebuildService({
    home, sessionQuery: { readSession: async () => ({ events: rebuildEvents() }) },
    provider: productionProvider(requests, options), embedder,
    citationShadow: { enabled: true, embedding },
  });
}

test('production rebuild generates normally, maps the forgotten Fact and persists soft flags', async () => {
  const home = path.resolve('.test-temp', 'forget-production-rebuild');
  const embedder = async text => String(text).includes('香蕉') ? [1, 0] : [0, 1];
  const firstService = service(home, [], embedder);
  const first = await firstService.start('s1');
  await firstService.wait(first.jobId);
  const root = path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow');
  const target = readCitationShadow(root).folds[0].units.find(item => item.text.includes('苹果噪声'));
  await forgetFact(root, target.unitId);
  const secondRequests = [];
  const secondService = service(home, secondRequests, embedder);
  const second = await secondService.start('s1');
  const complete = await secondService.wait(second.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(complete.status));
  assert.equal(secondRequests.length, 4);
  assert.ok(secondRequests.slice(0, 3).every(request => !request.chunk.includes('[Forgotten Memory')));
  assert.match(secondRequests[3].chunk, /苹果噪声应当遗忘/);
  const final = readCitationShadow(root);
  const regenerated = final.folds[0].units.find(item => item.text.includes('苹果噪声'));
  assert.equal(regenerated.unitId, target.unitId, 'deterministic projection ids may be stable across rebuilds');
  assert.equal(regenerated.forgotten, true);
  assert.equal(regenerated.vector, null);
  assert.equal(regenerated.forget.cause, 'explicit');
  assert.equal(final.folds[0].units.find(item => item.text.includes('香蕉')).forgotten, undefined);
  assert.equal(final.folds[0].forgottenMappings.matches[0].newUnitId, regenerated.unitId);
  const recalled = await recallCitationShadow({ root, sessionId: 's1', query: '苹果噪声', cutoff: 9, embedder });
  assert.equal(JSON.stringify(recalled).includes('苹果噪声应当遗忘。'), false);
  fs.rmSync(home, { recursive: true, force: true });
});

test('successive rebuilds rebind forgotten text through the prior mapping after content-derived ids change', async () => {
  const home = path.resolve('.test-temp', 'forget-rebind-across-rebuilds');
  const embedder = async text => String(text).includes('香蕉') ? [1, 0] : [0, 1];
  const firstService = service(home, [], embedder);
  const first = await firstService.start('s1');
  await firstService.wait(first.jobId);
  const root = path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow');
  const original = readCitationShadow(root).folds[0].units.find(item => item.text.includes('苹果噪声'));
  await forgetFact(root, original.unitId);
  const journal = readForgotten(root, 's1');
  assert.equal(journal.entries.length, 1);
  assert.equal(journal.entries[0].text, undefined);

  const secondRequests = [];
  const secondService = service(home, secondRequests, embedder, { factText: '苹果噪音应当被遗忘。' });
  const second = await secondService.start('s1');
  const secondComplete = await secondService.wait(second.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(secondComplete.status));
  const secondState = readCitationShadow(root);
  const secondTarget = secondState.folds[0].units.find(item => item.text.includes('苹果噪音'));
  assert.notEqual(secondTarget.unitId, original.unitId);
  assert.equal(secondTarget.forgotten, true);
  assert.equal(secondState.folds[0].forgottenMappings.matches[0].matchedForgottenId, journal.entries[0].id);
  const journalBeforeThird = fs.readFileSync(path.join(root, 'forgotten.json'));

  const thirdRequests = [];
  const thirdService = service(home, thirdRequests, embedder, { factText: '苹果杂音无需再提示。' });
  const third = await thirdService.start('s1');
  const thirdComplete = await thirdService.wait(third.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(thirdComplete.status));
  assert.match(thirdRequests[3].chunk, /苹果噪音应当被遗忘。/);
  const thirdState = readCitationShadow(root);
  const thirdTarget = thirdState.folds[0].units.find(item => item.text.includes('苹果杂音'));
  assert.notEqual(thirdTarget.unitId, secondTarget.unitId);
  assert.equal(thirdTarget.forgotten, true);
  assert.equal(thirdTarget.vector, null);
  assert.equal(thirdState.folds[0].forgottenMappings.matches[0].matchedForgottenId, journal.entries[0].id);
  assert.deepEqual(fs.readFileSync(path.join(root, 'forgotten.json')), journalBeforeThird);
  fs.rmSync(home, { recursive: true, force: true });
});

test('empty mappings retain fold-local source text across successive rebuilds without changing the journal', async () => {
  const home = path.resolve('.test-temp', 'forget-empty-mapping-across-rebuilds');
  const embedder = async text => String(text).includes('香蕉') ? [1, 0] : [0, 1];
  const firstService = service(home, [], embedder);
  const first = await firstService.start('s1');
  await firstService.wait(first.jobId);
  const root = path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow');
  const original = readCitationShadow(root).folds[0].units.find(item => item.text.includes('苹果噪声'));
  await forgetFact(root, original.unitId);
  const forgottenId = readForgotten(root, 's1').entries[0].id;

  const secondService = service(home, [], embedder, {
    factText: '苹果噪音应当被遗忘。', mapping: 'empty',
  });
  const second = await secondService.start('s1');
  const secondComplete = await secondService.wait(second.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(secondComplete.status));
  const secondState = readCitationShadow(root);
  const secondTarget = secondState.folds[0].units.find(item => item.text.includes('苹果噪音'));
  assert.notEqual(secondTarget.unitId, original.unitId);
  assert.equal(secondTarget.forgotten, undefined);
  assert.deepEqual(secondState.folds[0].forgottenMappings.matches, []);
  assert.equal(secondState.folds[0].forgottenTexts[forgottenId], '苹果噪声应当遗忘。');
  const journalBeforeThird = fs.readFileSync(path.join(root, 'forgotten.json'));

  const thirdRequests = [];
  const thirdService = service(home, thirdRequests, embedder, {
    factText: '苹果杂音无需再提示。', mapping: 'empty',
  });
  const third = await thirdService.start('s1');
  const thirdComplete = await thirdService.wait(third.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(thirdComplete.status));
  assert.match(thirdRequests[3].chunk, /苹果噪声应当遗忘。/);
  const thirdState = readCitationShadow(root);
  const thirdTarget = thirdState.folds[0].units.find(item => item.text.includes('苹果杂音'));
  assert.notEqual(thirdTarget.unitId, secondTarget.unitId);
  assert.equal(thirdTarget.forgotten, undefined);
  assert.equal(thirdState.folds[0].forgottenTexts[forgottenId], '苹果噪声应当遗忘。');
  assert.deepEqual(fs.readFileSync(path.join(root, 'forgotten.json')), journalBeforeThird);
  fs.rmSync(home, { recursive: true, force: true });
});

test('partial mappings retain unmatched Fact text across successive rebuilds without changing the journal', async () => {
  const home = path.resolve('.test-temp', 'forget-partial-mapping-across-rebuilds');
  const embedder = async text => String(text).includes('香蕉') ? [1, 0] : [0, 1];
  const firstService = service(home, [], embedder);
  const first = await firstService.start('s1');
  await firstService.wait(first.jobId);
  const root = path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow');
  const firstState = readCitationShadow(root);
  const originalApple = firstState.folds[0].units.find(item => item.text.includes('苹果噪声'));
  const originalBanana = firstState.folds[0].units.find(item => item.text.includes('香蕉'));
  const originalTopic = firstState.folds[0].topics[0];
  await forgetFact(root, originalApple.unitId);
  await forgetFact(root, originalBanana.unitId);
  const journal = readForgotten(root, 's1');
  assert.equal(journal.entries.length, 3);
  const bananaEntry = journal.entries.find(entry => entry.kind === 'fact' && entry.targetId === originalBanana.unitId);
  const topicEntry = journal.entries.find(entry => entry.kind === 'topic');

  const secondService = service(home, [], embedder, {
    factText: '苹果噪音应当被遗忘。', otherText: '香蕉方案仍可保留。',
  });
  const second = await secondService.start('s1');
  const secondComplete = await secondService.wait(second.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(secondComplete.status));
  const secondState = readCitationShadow(root);
  const secondBanana = secondState.folds[0].units.find(item => item.text.includes('香蕉方案仍可保留'));
  assert.notEqual(secondBanana.unitId, originalBanana.unitId);
  assert.equal(secondBanana.forgotten, undefined);
  assert.equal(secondState.folds[0].forgottenMappings.matches.length, 1);
  assert.equal(secondState.folds[0].forgottenTexts[bananaEntry.id], '香蕉方案保留。');
  assert.equal(secondState.folds[0].forgottenTexts[topicEntry.id], originalTopic.text);
  const journalBeforeThird = fs.readFileSync(path.join(root, 'forgotten.json'));

  const thirdRequests = [];
  const thirdService = service(home, thirdRequests, embedder, {
    factText: '苹果杂音无需再提示。', otherText: '香蕉方案继续保留。',
  });
  const third = await thirdService.start('s1');
  const thirdComplete = await thirdService.wait(third.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(thirdComplete.status));
  assert.match(thirdRequests[3].chunk, /香蕉方案保留。/);
  const thirdState = readCitationShadow(root);
  const thirdBanana = thirdState.folds[0].units.find(item => item.text.includes('香蕉方案继续保留'));
  assert.notEqual(thirdBanana.unitId, secondBanana.unitId);
  assert.equal(thirdBanana.forgotten, undefined);
  assert.equal(thirdState.folds[0].forgottenTexts[bananaEntry.id], '香蕉方案保留。');
  assert.deepEqual(fs.readFileSync(path.join(root, 'forgotten.json')), journalBeforeThird);
  fs.rmSync(home, { recursive: true, force: true });
});

test('invalid or ambiguous rebuild mapping fails without replacing the previous state', async () => {
  for (const mode of ['invalid', 'unresolved']) {
    const home = path.resolve('.test-temp', `forget-mapping-${mode}`);
    const firstService = service(home, [], async () => [0, 1]);
    const first = await firstService.start('s1');
    await firstService.wait(first.jobId);
    const root = path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow');
    const target = readCitationShadow(root).folds[0].units.find(item => item.text.includes('苹果噪声'));
    await forgetFact(root, target.unitId);
    const before = fs.readFileSync(path.join(root, 'state.json'));
    const secondService = service(home, [], async () => [0, 1], { mapping: mode });
    const second = await secondService.start('s1');
    const failed = await secondService.wait(second.jobId);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /forgotten mapping/);
    assert.equal(failed.failure.stage, 'forgotten-mapping');
    assert.equal(failed.failure.maxTokens, 2048);
    assert.deepEqual(fs.readFileSync(path.join(root, 'state.json')), before);
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('legacy physical-deletion journal remains readable as audit data', () => {
  const root = path.resolve('.test-temp', 'forget-legacy-journal');
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'forgotten.json'), JSON.stringify({
    schemaVersion: 'memory-forgotten/v1', sessionId: 's1', updatedAt: 'old', entries: [{
      id: 'forgot-legacy', kind: 'fact', foldId: 'fold-1', targetId: ids.a, text: '旧删除正文',
      turnIds: ['turn-000001'], correctionId: 'correction-old', createdAt: 'old',
    }],
  }));
  const journal = readForgotten(root, 's1');
  assert.equal(journal.schemaVersion, 'memory-forgotten/v2');
  assert.equal(journal.entries[0].legacyPhysicalDelete, true);
  assert.equal(journal.entries[0].text, '旧删除正文');
  fs.rmSync(root, { recursive: true, force: true });
});

test('restore search returns one candidate; Fact restore revives its parent Topic and removes only their journal records', async () => {
  const root = path.resolve('.test-temp', 'restore-fact-and-parent');
  prepare(root);
  await forgetFact(root, ids.a);
  await forgetFact(root, ids.b);
  assert.equal(searchForgottenMemory({ root, sessionId: 's1', query: '完全无关的词' }).status, 'no-selection');
  const found = searchForgottenMemory({ root, sessionId: 's1', query: '苹果噪声应当遗忘' });
  assert.equal(found.status, 'ok');
  assert.equal(found.candidate.targetType, 'fact');
  assert.equal(found.candidate.unitId, ids.a);
  assert.equal(found.candidate.topicKey, topics.left);
  assert.equal(found.candidate.text, '苹果噪声应当遗忘。');
  assert.equal(JSON.stringify(found).includes('苹果方案仍然保留。'), false, 'only the best candidate is exposed');
  const bundle = path.join(root, 'topic-bundles', 'fold-1', `${topics.left}.json`);
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  fs.writeFileSync(bundle, 'stale');
  const embedded = [];
  const audit = await restoreCitationMemory({
    root, sessionId: 's1', forgottenId: found.candidate.forgottenId,
    embedder: async text => { embedded.push(text); return String(text).startsWith('Topic:') ? [0.5, 0.5] : [0, 1]; },
  });
  const fold = readCitationShadow(root).folds[0];
  assert.equal(fold.units.find(item => item.unitId === ids.a).forgotten, false);
  assert.deepEqual(fold.units.find(item => item.unitId === ids.a).vector, [0, 1]);
  assert.equal(fold.topics.find(item => item.topicKey === topics.left).forgotten, false);
  assert.equal(fold.units.find(item => item.unitId === ids.b).forgotten, true);
  assert.equal(fold.units.find(item => item.unitId === ids.c).forgotten, undefined);
  assert.equal(audit.vector.embeddingCalls, 2);
  assert.equal(embedded.length, 2);
  assert.equal(fs.existsSync(bundle), false);
  const journal = readForgotten(root, 's1');
  assert.equal(journal.entries.length, 1);
  assert.equal(journal.entries[0].targetId, ids.b);
  const recalled = await recallCitationShadow({
    root, sessionId: 's1', query: '苹果噪声', cutoff: 7, embedder: async () => [0, 1],
  });
  assert.equal(JSON.stringify(recalled).includes('苹果噪声应当遗忘。'), true);
  const beforeRepeat = fs.readFileSync(path.join(root, 'state.json'));
  await assert.rejects(restoreCitationMemory({
    root, sessionId: 's1', forgottenId: found.candidate.forgottenId, embedder: async () => [0, 1],
  }), /unknown or non-restorable/);
  assert.deepEqual(fs.readFileSync(path.join(root, 'state.json')), beforeRepeat);
  fs.rmSync(root, { recursive: true, force: true });
});

test('Topic restore revives every member, removes all matching history and permits a later independent forget', async () => {
  const root = path.resolve('.test-temp', 'restore-topic-cascade');
  prepare(root);
  await forgetFact(root, ids.a);
  await forgetTopic(root, topics.left);
  const found = searchForgottenMemory({ root, sessionId: 's1', query: '苹果组合' });
  assert.equal(found.candidate.targetType, 'topic');
  assert.equal(found.candidate.topicKey, topics.left);
  assert.equal(found.candidate.memberCount, 2);
  let embeddingCalls = 0;
  const audit = await restoreCitationMemory({
    root, sessionId: 's1', forgottenId: found.candidate.forgottenId,
    embedder: async () => { embeddingCalls += 1; return [0.25, 0.75]; },
  });
  assert.equal(audit.restoredFactCount, 2);
  assert.equal(audit.restoredTopicCount, 1);
  assert.equal(embeddingCalls, 3);
  const fold = readCitationShadow(root).folds[0];
  for (const id of [ids.a, ids.b]) {
    assert.equal(fold.units.find(item => item.unitId === id).forgotten, false);
    assert.deepEqual(fold.units.find(item => item.unitId === id).vector, [0.25, 0.75]);
  }
  assert.equal(fold.topics.find(item => item.topicKey === topics.left).forgotten, false);
  assert.equal(fold.units.find(item => item.unitId === ids.c).forgotten, undefined);
  assert.equal(readForgotten(root, 's1').entries.length, 0);
  await forgetFact(root, ids.a);
  const reforgotten = readForgotten(root, 's1').entries;
  assert.equal(reforgotten.length, 1);
  assert.notEqual(reforgotten[0].id, found.candidate.forgottenId);
  assert.equal(reforgotten[0].targetId, ids.a);
  await assert.rejects(restoreCitationMemory({
    root, sessionId: 's1', forgottenId: found.candidate.forgottenId, embedder: async () => [1, 0],
  }), /unknown or non-restorable/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('restore follows a rebuilt content id and later rebuilds no longer map the removed intention', async () => {
  const home = path.resolve('.test-temp', 'restore-after-rebind');
  const embedder = async text => String(text).includes('香蕉') ? [1, 0] : [0, 1];
  const firstService = service(home, [], embedder);
  const first = await firstService.start('s1');
  await firstService.wait(first.jobId);
  const root = path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow');
  const original = readCitationShadow(root).folds[0].units.find(item => item.text.includes('苹果噪声'));
  await forgetFact(root, original.unitId);
  const secondService = service(home, [], embedder, { factText: '苹果噪音应当被遗忘。' });
  const second = await secondService.start('s1');
  const secondComplete = await secondService.wait(second.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(secondComplete.status));
  const secondTarget = readCitationShadow(root).folds[0].units.find(item => item.text.includes('苹果噪音'));
  assert.notEqual(secondTarget.unitId, original.unitId);
  const found = searchForgottenMemory({ root, sessionId: 's1', query: '苹果噪音' });
  assert.equal(found.candidate.originalTargetId, original.unitId);
  assert.equal(found.candidate.unitId, secondTarget.unitId);
  await restoreCitationMemory({ root, sessionId: 's1', forgottenId: found.candidate.forgottenId, embedder });
  const restored = readCitationShadow(root).folds[0];
  assert.equal(restored.units.find(item => item.unitId === secondTarget.unitId).forgotten, false);
  assert.equal(restored.forgottenMappings, undefined);
  assert.equal(restored.forgottenTexts, undefined);
  assert.equal(readForgotten(root, 's1').entries.length, 0);

  const thirdRequests = [];
  const thirdService = service(home, thirdRequests, embedder, { factText: '苹果杂音无需再提示。' });
  const third = await thirdService.start('s1');
  const thirdComplete = await thirdService.wait(third.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(thirdComplete.status));
  assert.equal(thirdRequests.length, 3, 'no mapping call remains after the intention is removed');
  const thirdTarget = readCitationShadow(root).folds[0].units.find(item => item.text.includes('苹果杂音'));
  assert.notEqual(thirdTarget.forgotten, true);
  assert.ok(Array.isArray(thirdTarget.vector));
  fs.rmSync(home, { recursive: true, force: true });
});

test('Topic restore survives changed Fact and Topic ids with Topic-only partial mapping', async () => {
  const home = path.resolve('.test-temp', 'restore-topic-only-partial-rebind');
  const embedder = async text => String(text).includes('香蕉') ? [1, 0] : [0, 1];
  const firstService = service(home, [], embedder);
  const first = await firstService.start('s1');
  await firstService.wait(first.jobId);
  const root = path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow');
  const originalFold = readCitationShadow(root).folds[0];
  const originalTopicKey = originalFold.topics[0].topicKey;
  await forgetFact(root, originalFold.units.find(unit => unit.text.includes('苹果')).unitId);
  await forgetTopic(root, originalTopicKey);
  const originalJournal = readForgotten(root, 's1');
  assert.equal(originalJournal.entries.length, 3);
  assert.equal(originalJournal.entries.filter(entry => entry.kind === 'fact' && entry.cause === 'explicit').length, 1);
  assert.equal(originalJournal.entries.filter(entry => entry.kind === 'fact' && entry.cause === 'topic-cascade').length, 1);
  assert.ok(originalJournal.entries.filter(entry => entry.kind === 'fact')
    .every(entry => entry.parentTopicKey === originalTopicKey));

  const secondService = service(home, [], embedder, {
    mapping: 'topic', factText: '苹果噪音应当被遗忘。', otherText: '香蕉噪音也应当被遗忘。',
    topicText: '水果方案已改写。',
  });
  const second = await secondService.start('s1');
  const secondComplete = await secondService.wait(second.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(secondComplete.status));
  const secondFold = readCitationShadow(root).folds[0];
  assert.notEqual(secondFold.topics[0].topicKey, originalTopicKey);
  assert.ok(secondFold.units.every(unit => unit.forgotten === true));
  assert.equal(secondFold.forgottenMappings.matches.length, 1, 'only the Topic has an explicit mapping');
  const found = searchForgottenMemory({ root, sessionId: 's1', query: '水果方案' });
  assert.equal(found.candidate.targetType, 'topic');
  assert.equal(found.candidate.memberCount, 2);
  const audit = await restoreCitationMemory({
    root, sessionId: 's1', forgottenId: found.candidate.forgottenId, embedder,
  });
  assert.equal(audit.restoredFactCount, 2);
  assert.equal(audit.restoredTopicCount, 1);
  const restoredFold = readCitationShadow(root).folds[0];
  assert.ok(restoredFold.units.every(unit => unit.forgotten === false && Array.isArray(unit.vector)));
  assert.equal(restoredFold.topics[0].forgotten, false);
  assert.equal(restoredFold.forgottenMappings, undefined);
  assert.equal(restoredFold.forgottenTexts, undefined);
  assert.equal(readForgotten(root, 's1').entries.length, 0);

  const thirdRequests = [];
  const thirdService = service(home, thirdRequests, embedder, {
    factText: '苹果恢复后保持活跃。', otherText: '香蕉恢复后保持活跃。', topicText: '恢复后的方案。',
  });
  const third = await thirdService.start('s1');
  const thirdComplete = await thirdService.wait(third.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(thirdComplete.status));
  assert.equal(thirdRequests.length, 3, 'removed Topic and member intentions are not mapped again');
  assert.ok(readCitationShadow(root).folds[0].units.every(unit => unit.forgotten !== true));
  fs.rmSync(home, { recursive: true, force: true });
});

test('Fact restore also removes an active parent Topic intention left by a partial mapping', async () => {
  const home = path.resolve('.test-temp', 'restore-partial-parent-intention');
  const embedder = async text => String(text).includes('香蕉') ? [1, 0] : [0, 1];
  const firstService = service(home, [], embedder);
  const first = await firstService.start('s1');
  await firstService.wait(first.jobId);
  const root = path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow');
  const originalFold = readCitationShadow(root).folds[0];
  const original = originalFold.units;
  const originalTopicKey = originalFold.topics[0].topicKey;
  await forgetFact(root, original.find(item => item.text.includes('苹果')).unitId);
  await forgetFact(root, original.find(item => item.text.includes('香蕉')).unitId);
  const journalBefore = readForgotten(root, 's1');
  const appleEntry = journalBefore.entries.find(entry => entry.kind === 'fact' && entry.targetId === original.find(item => item.text.includes('苹果')).unitId);
  const bananaEntry = journalBefore.entries.find(entry => entry.kind === 'fact' && entry.targetId === original.find(item => item.text.includes('香蕉')).unitId);
  assert.equal(appleEntry.parentTopicKey, originalTopicKey);
  const secondService = service(home, [], embedder, {
    factText: '苹果噪音应当被遗忘。', otherText: '香蕉方案仍可保留。', topicText: '改写后的水果方案。',
  });
  const second = await secondService.start('s1');
  const secondComplete = await secondService.wait(second.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(secondComplete.status));
  const secondFold = readCitationShadow(root).folds[0];
  assert.notEqual(secondFold.topics[0].topicKey, originalTopicKey);
  assert.equal(secondFold.topics[0].forgotten, undefined, 'the active sibling keeps the new Topic active');
  assert.equal(secondFold.units.find(item => item.text.includes('香蕉方案仍可保留')).forgotten, undefined);
  const found = searchForgottenMemory({ root, sessionId: 's1', query: '苹果噪音' });
  const audit = await restoreCitationMemory({
    root, sessionId: 's1', forgottenId: found.candidate.forgottenId, embedder,
  });
  const journalAfter = readForgotten(root, 's1');
  assert.equal(journalAfter.entries.length, 1);
  assert.equal(journalAfter.entries[0].id, bananaEntry.id, 'the unselected sibling intention remains');
  assert.equal(audit.forgotten.removedIds.length, 2, 'Fact and original parent Topic intentions are both removed');
  const restoredFold = readCitationShadow(root).folds[0];
  assert.equal(restoredFold.units.find(item => item.text.includes('苹果噪音')).forgotten, false);
  assert.notEqual(restoredFold.topics[0].forgotten, true);
  assert.equal(restoredFold.forgottenMappings.forgottenIds.length, 1);
  assert.equal(restoredFold.forgottenMappings.forgottenIds[0], bananaEntry.id);
  assert.equal(restoredFold.forgottenTexts[appleEntry.id], undefined);
  fs.rmSync(home, { recursive: true, force: true });
});

test('Fact restore does not remove an old parent intention mapped to a different Topic', async () => {
  const root = path.resolve('.test-temp', 'restore-fact-mapped-elsewhere');
  prepare(root);
  await forgetFact(root, ids.a);
  await forgetFact(root, ids.b);
  const journal = readForgotten(root, 's1');
  const appleEntry = journal.entries.find(entry => entry.kind === 'fact' && entry.targetId === ids.a);
  const bananaEntry = journal.entries.find(entry => entry.kind === 'fact' && entry.targetId === ids.b);
  const oldTopicEntry = journal.entries.find(entry => entry.kind === 'topic');
  const rebound = {
    apple: 'bu-dddddddddddddddddddddddd', other: 'bu-eeeeeeeeeeeeeeeeeeeeeeee',
    leftMember: 'bu-ffffffffffffffffffffffff', left: '3'.repeat(64), right: '4'.repeat(64),
  };
  const projection = {
    units: [
      unit(rebound.apple, rebound.right, 2, '苹果已转到新主题。', [0, 1]),
      unit(rebound.other, rebound.right, 2, '新主题的活跃成员。', [1, 0]),
      unit(rebound.leftMember, rebound.left, 1, '旧主题的改写成员。', [0.5, 0.5]),
    ],
    backgrounds: [
      { slot: 1, topicKey: rebound.left, text: 'Topic: 旧主题仍然存在。', memberCount: 1, vector: [0.5, 0.5] },
      { slot: 2, topicKey: rebound.right, text: 'Topic: 新主题。', memberCount: 2, vector: [0, 1] },
    ],
    summarySha256: 'b'.repeat(64), rawSha256: 'c'.repeat(64), contextHash: 'd'.repeat(64),
    errors: [], stats: { acceptedUnits: 3, references: 3, bodyCharacters: 42, reviewUnits: 0 },
    review: { required: false, reasons: [], reviewUnits: 0 },
  };
  const forgotten = journal.entries.map(entry => ({
    ...entry,
    text: entry.id === appleEntry.id ? '苹果噪声应当遗忘。'
      : entry.id === bananaEntry.id ? '苹果方案仍然保留。' : 'Topic: 苹果组合。',
  }));
  await applyForgottenAfterGeneration({
    provider: async () => ({ text: JSON.stringify({ matches: [
      { newUnitId: rebound.apple, matchedForgottenId: appleEntry.id, forgotten: true },
      { newTopicKey: rebound.left, matchedForgottenId: oldTopicEntry.id, forgotten: true },
    ], unresolved: [] }) }),
    projection, forgotten, sessionId: 's1', foldId: 'fold-1', promptVersion: 'test',
  });
  writeFoldProjection(root, {
    sessionId: 's1', foldId: 'fold-1', from: 1, to: 2, checkpoint: 7, embedding, projection,
  });
  const found = searchForgottenMemory({ root, sessionId: 's1', query: '苹果已转到新主题' });
  assert.equal(found.candidate.targetType, 'fact');
  assert.equal(found.candidate.topicKey, rebound.right);
  const audit = await restoreCitationMemory({
    root, sessionId: 's1', forgottenId: found.candidate.forgottenId, embedder: async () => [0, 1],
  });
  assert.deepEqual(audit.forgotten.removedIds, [appleEntry.id]);
  const remainingJournal = readForgotten(root, 's1');
  assert.deepEqual(new Set(remainingJournal.entries.map(entry => entry.id)), new Set([bananaEntry.id, oldTopicEntry.id]));
  const restoredFold = readCitationShadow(root).folds[0];
  assert.equal(restoredFold.units.find(unit => unit.unitId === rebound.apple).forgotten, false);
  assert.notEqual(restoredFold.topics.find(topic => topic.topicKey === rebound.right).forgotten, true);
  assert.equal(restoredFold.topics.find(topic => topic.topicKey === rebound.left).forgotten, true);
  assert.equal(restoredFold.forgottenMappings.matches.length, 1);
  assert.equal(restoredFold.forgottenMappings.matches[0].matchedForgottenId, oldTopicEntry.id);
  fs.rmSync(root, { recursive: true, force: true });
});

test('restore embedder and commit failures preserve state, journal and bundle bytes', async () => {
  const root = path.resolve('.test-temp', 'restore-rollback');
  prepare(root);
  await forgetFact(root, ids.a);
  const found = searchForgottenMemory({ root, sessionId: 's1', query: '苹果噪声' });
  const bundle = path.join(root, 'topic-bundles', 'fold-1', `${topics.left}.json`);
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  fs.writeFileSync(bundle, 'cached-bundle');
  const stateBefore = fs.readFileSync(path.join(root, 'state.json'));
  const journalBefore = fs.readFileSync(path.join(root, 'forgotten.json'));
  await assert.rejects(restoreCitationMemory({
    root, sessionId: 's1', forgottenId: found.candidate.forgottenId, embedder: async () => [1],
  }), /2 finite dimensions/);
  assert.deepEqual(fs.readFileSync(path.join(root, 'state.json')), stateBefore);
  assert.deepEqual(fs.readFileSync(path.join(root, 'forgotten.json')), journalBefore);
  const stateUpdater = async (_root, options) => {
    await options.update(structuredClone(readCitationShadow(root, { expectedSessionId: 's1' })));
    throw new Error('simulated restore commit failure');
  };
  await assert.rejects(restoreCitationMemory({
    root, sessionId: 's1', forgottenId: found.candidate.forgottenId,
    embedder: async () => [0, 1], stateUpdater,
  }), /simulated restore commit failure/);
  assert.deepEqual(fs.readFileSync(path.join(root, 'state.json')), stateBefore);
  assert.deepEqual(fs.readFileSync(path.join(root, 'forgotten.json')), journalBefore);
  assert.equal(fs.readFileSync(bundle, 'utf8'), 'cached-bundle');
  fs.rmSync(root, { recursive: true, force: true });
});

test('forgotten journal retries a transient Windows file lock without losing content', () => {
  const root = path.resolve('.test-temp', 'forgotten-rename-retry');
  fs.rmSync(root, { recursive: true, force: true });
  const rename = fs.renameSync;
  let calls = 0;
  fs.renameSync = (...args) => {
    calls += 1;
    if (calls <= 2) {
      const error = new Error('simulated transient journal lock');
      error.code = 'EPERM';
      throw error;
    }
    return rename(...args);
  };
  try {
    writeForgotten(root, { sessionId: 's1', updatedAt: null, entries: [] });
  } finally {
    fs.renameSync = rename;
  }
  assert.equal(calls, 3);
  assert.deepEqual(readForgotten(root, 's1').entries, []);
  assert.equal(fs.readdirSync(root).some(name => name.endsWith('.tmp')), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('memory_restore tool enforces the two-step schema and forwards only the current session', async () => {
  const calls = [];
  const tool = createMemoryRestoreTool({ citation: async args => {
    calls.push(args);
    return { status: 'ok', action: args.action };
  } });
  const exec = { agent: { session: { id: 's1' } } };
  assert.equal(JSON.parse(await tool.execute({ action: 'search', query: '苹果' }, exec)).action, 'search');
  assert.equal(JSON.parse(await tool.execute({ action: 'restore', forgottenId: 'forgot-1' }, exec)).action, 'restore');
  assert.deepEqual(calls.map(call => call.sessionId), ['s1', 's1']);
  await assert.rejects(tool.execute({ action: 'search', query: '苹果', forgottenId: 'forgot-1' }, exec), /forgottenId must be omitted/);
  await assert.rejects(tool.execute({ action: 'restore', forgottenId: 'forgot-1', query: '苹果' }, exec), /query must be omitted/);
  await assert.rejects(tool.execute({ action: 'delete' }, exec), /action must be search or restore/);
  await assert.rejects(tool.execute({ action: 'search', query: '苹果', targetId: ids.a }, exec), /unknown fields/);
  assert.equal(calls.length, 2);
  assert.deepEqual(tool.parameters.required, ['action']);
});

// 5.1.17, the missed-fold report: a finished rebuild was resumed after a Fact had been forgotten.
const productionEmbedder = async text => String(text).includes('香蕉') ? [1, 0] : [0, 1];
/** The production provider with fold `gateAt`'s generation held open; `onReach` fires when it starts. */
function gatedProvider(requests, { gate = null, gateAt = 2, onReach = () => {} } = {}) {
  const base = productionProvider(requests);
  let generations = 0;
  return async request => {
    if (request.prompt.startsWith('任务：从本折原文提取可溯源 Facts')) {
      generations += 1;
      if (generations === gateAt && gate) { onReach(); await gate; }
    }
    return base(request);
  };
}
const threeFoldEvents = () => [
  ...rebuildEvents(),
  message(6, 'user', '苹果噪声'), message(7, 'assistant', '已记录'),
  message(8, 'user', '香蕉方案'), message(9, 'assistant', '已记录'),
  { seq: 10, type: 'compaction/summary', data: { compactionId: 'fold-2', from: 6, to: 9 } },
  message(11, 'user', '苹果噪声'), message(12, 'assistant', '已记录'),
  message(13, 'user', '香蕉方案'), message(14, 'assistant', '已记录'),
  { seq: 15, type: 'compaction/summary', data: { compactionId: 'fold-3', from: 11, to: 14 } },
];

test('5.1.17 report: resume on a finished job after a Fact was forgotten neither reruns nor fails it', async () => {
  const home = path.resolve('.test-temp', 'forget-resume-finished');
  fs.rmSync(home, { recursive: true, force: true });
  const first = service(home, [], productionEmbedder);
  const started = await first.start('s1');
  const complete = await first.wait(started.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(complete.status));
  const root = path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow');
  const target = readCitationShadow(root).folds[0].units.find(item => item.text.includes('苹果噪声'));
  await forgetFact(root, target.unitId);
  const stateBefore = fs.readFileSync(path.join(root, 'state.json'));
  const requests = [];
  const again = service(home, requests, productionEmbedder);
  // Until 5.1.16 this relaunched the finished job: the walk accepted the staged fold under a key
  // without the forgotten digest, the run rejected it under the key with it, and the job ended
  // "citation staging missing".
  const resumed = await again.start('s1', { resume: true, jobId: started.jobId });
  assert.equal(resumed.status, complete.status);
  assert.equal(resumed.resumed, false);
  assert.match(resumed.hint, /nothing to resume/);
  assert.match(resumed.hint, /action catchup/);
  assert.equal(requests.length, 0);
  assert.deepEqual(fs.readFileSync(path.join(root, 'state.json')), stateBefore);
  const saved = JSON.parse(fs.readFileSync(path.join(root, 'citation-rebuild-jobs', started.jobId, 'job.json'), 'utf8'));
  assert.equal(saved.status, complete.status);
  fs.rmSync(home, { recursive: true, force: true });
});

test('5.1.17 report: a staged fold made stale by a later forget is regenerated on resume, not "staging missing"', async () => {
  const home = path.resolve('.test-temp', 'forget-resume-stale-staging');
  fs.rmSync(home, { recursive: true, force: true });
  const events = threeFoldEvents();
  const make = provider => createHostRebuildService({
    home, sessionQuery: { readSession: async () => ({ events }) }, provider, embedder: productionEmbedder,
    citationShadow: { enabled: true, embedding },
  });
  // Job 1 completes and leaves a citation state.
  const firstService = make(gatedProvider([]));
  const first = await firstService.start('s1');
  const firstDone = await firstService.wait(first.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(firstDone.status), firstDone.error);
  // Job 2 stages fold-1 and fold-2, then is cancelled before fold-3.
  let release = null;
  let reach = null;
  const gate = new Promise(resolve => { release = resolve; });
  const reached = new Promise(resolve => { reach = resolve; });
  const second = make(gatedProvider([], { gate, onReach: reach }));
  const secondJob = await second.start('s1');
  await reached;
  await second.cancel('s1', secondJob.jobId);
  release();
  const cancelled = await second.wait(secondJob.jobId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.completedFolds, 2);
  // A Fact of fold-1 is forgotten on the completed state, which changes fold-1's cache identity.
  const root = path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow');
  const target = readCitationShadow(root).folds.find(fold => fold.foldId === 'fold-1').units.find(item => item.text.includes('苹果噪声'));
  await forgetFact(root, target.unitId);
  const requests = [];
  const third = make(gatedProvider(requests));
  const resumed = await third.start('s1', { resume: true, jobId: secondJob.jobId });
  assert.equal(resumed.completedFolds, 0, 'the walk and the run now judge the staging by the same key');
  const complete = await third.wait(resumed.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(complete.status), complete.error);
  assert.equal(complete.error, null);
  assert.equal(complete.completedFolds, 3);
  const generations = requests.filter(request => request.prompt.startsWith('任务：从本折原文提取可溯源 Facts')).length;
  const mappings = requests.filter(request => request.prompt.startsWith('任务：将重建结果映射到本折此前已经遗忘的记忆')).length;
  // fold-1 generated again and mapped; fold-2 reused from staging; fold-3 generated for the first time.
  assert.equal(generations, 2);
  assert.equal(mappings, 1);
  const final = readCitationShadow(root);
  assert.deepEqual(final.folds.map(fold => fold.foldId), ['fold-1', 'fold-2', 'fold-3']);
  assert.equal(final.folds[0].units.find(item => item.text.includes('苹果噪声')).forgotten, true);
  assert.equal(final.folds[1].units.some(item => item.forgotten === true), false);
  fs.rmSync(home, { recursive: true, force: true });
});
