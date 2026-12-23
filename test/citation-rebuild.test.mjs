import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { buildCitationFoldPlans, citationUnitSoftTarget } from '../src/citation/fold.mjs';
import { createCitationRebuildService, citationFoldCacheKey } from '../src/citation/rebuild.mjs';
import { readCitationShadow } from '../src/citation/store.mjs';
import { CITATION_PROMPT_VERSION } from '../src/citation/fold.mjs';
import { CITATION_ALIGNMENT_VERSION } from '../src/citation/alignment-v2.mjs';
import { SENTENCE_CITATION_SCHEMA_VERSION } from '../src/citation/parse.mjs';
import { generateCitationSummary } from '../src/citation/generate.mjs';
import { createMemoryRebuildTool } from '../src/fullseed/host-rebuild-tool.mjs';

const embedding = { model: 'test-bge', dimensions: 4, revision: '1' };
const embedder = async text => {
  const source = String(text);
  return [
    source.includes('方案') ? 1 : 0,
    source.includes('测试') ? 1 : 0,
    source.includes('苹果') ? 1 : 0,
    source.includes('香蕉') ? 1 : 0,
  ];
};
const message = (seq, role, text) => ({
  seq,
  type: role === 'user' ? 'user/message' : 'assistant/message',
  data: { message: { role, source: role === 'user' ? { kind: 'user' } : undefined, content: [{ type: 'text', text }] } },
});
const fold = (seq, compactionId, start, end) => ({
  seq, type: 'compaction/summary',
  data: { compactionId, shadowedRange: { start, end }, summary: [{ type: 'text', text: '旧摘要不是重建事实来源' }] },
});
const hostFoldOne = [
  '[Background 1]', 'Activity: 连续性工程。', 'Current: 方案与验收都有结论。', '',
  '[Facts]', '[Background 1]决定采用引用方案。', '[Background 1]测试已经通过。',
].join('\n');
const hostFoldTwo = [
  '[Background 1]', 'Activity: 第二折。', 'Current: 两支都已归档。', '',
  '[Facts]', '[Background 1]苹果尾巴已经归档。', '[Background 1]香蕉第二折已经完成。',
].join('\n');
function history() {
  return [
    message(1, 'user', '请确定方案'), message(2, 'assistant', '决定采用引用方案'),
    message(3, 'user', '验收如何'), message(4, 'assistant', '测试已经通过'),
    fold(5, 'fold-1', 1, 4),
    message(6, 'user', '苹果尾巴开始'), message(7, 'assistant', '苹果尾巴继续'),
    message(8, 'user', '香蕉第二折'), message(9, 'assistant', '香蕉第二折结论'),
  ];
}

function serviceAt(root, events, provider = null) {
  return createCitationRebuildService({
    home: root, sessionQuery: { readSession: async () => ({ events }) },
    provider: provider ?? (async () => ({ text: hostFoldOne })),
    embedder, providerName: 'test', model: 'test', embedding,
    generator: generateCitationSummary, promptVersion: CITATION_PROMPT_VERSION,
  });
}

function stagedFiles(root, jobId) {
  const dir = path.join(root, 'sessions', 's1', 'turn-ping', 'citation-shadow', 'citation-rebuild-jobs', jobId, 'folds');
  return fs.existsSync(dir) ? fs.readdirSync(dir).map(name => path.join(dir, name)) : [];
}

test('fold plans use real compaction ranges and coordinate raw chunks, excluding the recent tail', () => {
  const { plans } = buildCitationFoldPlans({ sessionId: 's1', events: [...history(), fold(10, 'fold-2', 6, 9)] });
  assert.equal(plans.length, 2);
  assert.equal(plans[0].foldId, 'fold-1');
  assert.match(plans[0].sourceView, /\[seq 1-2｜turn-000001\]/);
  assert.match(plans[0].sourceView, /决定采用引用/);
  assert.doesNotMatch(plans[0].sourceView, /旧摘要不是重建事实来源/);
  assert.doesNotMatch(plans[0].sourceView, /苹果尾巴/);
  assert.deepEqual(plans[0].turnDocs.map(turn => turn.turnId), ['turn-000001', 'turn-000003']);
  assert.equal(citationUnitSoftTarget(2), 18);
});

test('fold plans prefer the compaction range and filter carried shadowedSeqs to it', () => {
  const events = [
    message(1, 'user', '旧影子一'), message(2, 'assistant', '旧影子二'),
    message(3, 'user', '本折起点'), message(4, 'assistant', '本折终点'),
    message(5, 'user', '范围外尾部'),
    {
      seq: 6, type: 'compaction/summary',
      data: {
        compactionId: 'fold-ranged', shadowedRange: { start: 3, end: 4 },
        shadowedSeqs: [1, 2, 3, 4, 5], summary: [{ type: 'text', text: '旧摘要' }],
      },
    },
  ];
  const { plans } = buildCitationFoldPlans({ sessionId: 's1', events });
  assert.equal(plans.length, 1);
  assert.equal(plans[0].from, 3);
  assert.equal(plans[0].to, 4);
  assert.deepEqual(plans[0].shadowedSeqs, [3, 4]);
  assert.match(plans[0].sourceView, /本折起点/);
  assert.match(plans[0].sourceView, /本折终点/);
  assert.doesNotMatch(plans[0].sourceView, /旧影子|范围外尾部/);
});

test('probe writes nothing; rebuild completes an independent shadow without live activation or duplicate catch-up calls', async () => {
  const root = path.resolve('.test-temp', 'citation-rebuild');
  fs.rmSync(root, { recursive: true, force: true });
  let calls = 0;
  const service = serviceAt(root, [...history(), fold(10, 'fold-2', 6, 9)], async ({ chunkId }) => {
    calls += 1;
    return { text: chunkId === 'fold-1' ? hostFoldOne : hostFoldTwo };
  });
  const probe = await service.probe('s1');
  assert.equal(probe.status, 'complete');
  assert.equal(probe.writes, 0);
  assert.equal(probe.acceptedUnits, 2);
  assert.equal(probe.alignmentVersion, CITATION_ALIGNMENT_VERSION);
  assert.equal(fs.existsSync(path.join(root, 'sessions', 's1', 'turn-ping', 'citation-shadow', 'state.json')), false);
  const started = await service.start('s1');
  const complete = await service.wait(started.jobId);
  assert.equal(complete.status, 'complete');
  assert.equal(complete.mode, 'citation-shadow');
  assert.equal(complete.liveBaseId, undefined);
  assert.equal(complete.totalFolds, 2);
  assert.equal(complete.acceptedUnits, 4);
  assert.equal(complete.review.required, false);
  assert.equal(complete.schemaVersion, SENTENCE_CITATION_SCHEMA_VERSION);
  assert.equal(complete.alignmentVersion, CITATION_ALIGNMENT_VERSION);
  assert.equal(complete.promptVersion, CITATION_PROMPT_VERSION);
  assert.equal(calls, 3); // one probe + one call per fold; catch-up reuses staging.
  const shadowRoot = complete.shadowRoot;
  const state = readCitationShadow(shadowRoot, { expectedSessionId: 's1', expectedEmbedding: embedding });
  assert.equal(state.folds.length, 2);
  assert.equal(state.folds[0].units[0].references[0].turnId, 'turn-000001');
  assert.equal(state.folds[0].alignmentVersion, CITATION_ALIGNMENT_VERSION);
  assert.equal(fs.existsSync(path.join(root, 'sessions', 's1', 'turn-ping', 'fullseed', 'active.json')), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('probe rejects legacy headings and hand-written seq citations before storage', async () => {
  const root = path.resolve('.test-temp', 'citation-probe-missing-scopes');
  fs.rmSync(root, { recursive: true, force: true });
  const withoutScopes = [
    '工作线一：方案\n决定采用引用。[seq 1-2｜turn-000001]',
    '工作线二：验收\n测试已经通过。[seq 3-4｜turn-000003]',
  ].join('\n\n');
  const service = serviceAt(root, history(), async () => ({ text: withoutScopes, finishReason: { kind: 'stop' } }));
  const probe = await service.probe('s1');
  assert.equal(probe.status, 'failed');
  assert.equal(probe.writes, 0);
  assert.equal(probe.topics, 0);
  assert.equal(probe.acceptedUnits, 0);
  assert.equal(probe.invalidReferences, 1);
  assert.match(probe.error, /invalid citation summary/);
  assert.equal(fs.existsSync(path.join(root, 'sessions', 's1', 'turn-ping', 'citation-shadow', 'state.json')), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('cancel preserves staging and resume completes without regenerating the staged fold', async () => {
  const root = path.resolve('.test-temp', 'citation-resume');
  fs.rmSync(root, { recursive: true, force: true });
  const events = [...history(), fold(10, 'fold-2', 6, 9)];
  let calls = 0;
  let release = null;
  const gate = new Promise(resolve => { release = resolve; });
  const service = serviceAt(root, events, async ({ chunkId }) => {
    calls += 1;
    if (calls === 1) await gate;
    return { text: chunkId === 'fold-1' ? hostFoldOne : hostFoldTwo };
  });
  const started = await service.start('s1');
  await service.cancel('s1', started.jobId);
  release();
  const cancelled = await service.wait(started.jobId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.completedFolds, 1);
  const [stagedFile] = stagedFiles(root, started.jobId);
  const staged = JSON.parse(fs.readFileSync(stagedFile, 'utf8'));
  assert.match(staged.cacheKey, /^[0-9a-f]{64}$/);
  const resumed = await service.start('s1', { resume: true, jobId: started.jobId });
  const complete = await service.wait(resumed.jobId);
  assert.equal(complete.status, 'complete');
  assert.equal(complete.completedFolds, 2);
  assert.equal(calls, 2);
  fs.rmSync(root, { recursive: true, force: true });
});

test('resume rewinds to the earliest staged fold with rejected units instead of preserving a partial projection', async () => {
  const root = path.resolve('.test-temp', 'citation-resume-invalid-staging');
  fs.rmSync(root, { recursive: true, force: true });
  const events = [...history(), fold(10, 'fold-2', 6, 9)];
  let calls = 0;
  let release = null;
  const gate = new Promise(resolve => { release = resolve; });
  const service = serviceAt(root, events, async ({ chunkId }) => {
    calls += 1;
    if (calls === 1) await gate;
    return { text: chunkId === 'fold-1' ? hostFoldOne : hostFoldTwo };
  });
  const started = await service.start('s1');
  await service.cancel('s1', started.jobId);
  release();
  const cancelled = await service.wait(started.jobId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.completedFolds, 1);
  const [stagedFile] = stagedFiles(root, started.jobId);
  const staged = JSON.parse(fs.readFileSync(stagedFile, 'utf8'));
  staged.projection.errors = [{ code: 'legacy-invalid-reference', message: 'simulated partial staging' }];
  fs.writeFileSync(stagedFile, JSON.stringify(staged));
  const resumed = await service.start('s1', { resume: true, jobId: started.jobId });
  assert.equal(resumed.completedFolds, 0);
  assert.equal(resumed.acceptedUnits, 0);
  const complete = await service.wait(resumed.jobId);
  assert.equal(complete.status, 'complete');
  assert.equal(complete.invalidReferences, 0);
  assert.equal(calls, 3);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a job built on an older schema cannot be resumed and says why', async () => {
  const root = path.resolve('.test-temp', 'citation-resume-schema');
  fs.rmSync(root, { recursive: true, force: true });
  const events = [...history(), fold(10, 'fold-2', 6, 9)];
  let calls = 0;
  let release = null;
  const gate = new Promise(resolve => { release = resolve; });
  const service = serviceAt(root, events, async ({ chunkId }) => {
    calls += 1;
    if (calls === 1) await gate;
    return { text: chunkId === 'fold-1' ? hostFoldOne : hostFoldTwo };
  });
  const started = await service.start('s1');
  await service.cancel('s1', started.jobId);
  release();
  await service.wait(started.jobId);
  const jobFile = path.join(root, 'sessions', 's1', 'turn-ping', 'citation-shadow', 'citation-rebuild-jobs', started.jobId, 'job.json');
  const saved = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
  saved.promptVersion = 'citation-fold-shadow-v11';
  saved.alignmentVersion = 'alignment-v1';
  saved.schemaVersion = 'citation-unit/v2';
  fs.writeFileSync(jobFile, JSON.stringify(saved, null, 2));
  const before = calls;
  const refused = await service.start('s1', { resume: true, jobId: started.jobId });
  assert.equal(refused.status, 'incompatible-job');
  assert.match(refused.error, /cannot resume citation job/);
  assert.match(refused.error, /schemaVersion citation-unit\/v2 != citation-unit\/v3/);
  assert.match(refused.error, /alignmentVersion alignment-v1 != alignment-v2/);
  assert.match(refused.error, /promptVersion citation-fold-shadow-v11 != citation-fold-shadow-v27/);
  assert.equal(refused.required.promptVersion, CITATION_PROMPT_VERSION);
  assert.equal(calls, before);
  assert.equal(fs.existsSync(path.join(root, 'sessions', 's1', 'turn-ping', 'citation-shadow', 'state.json')), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('the fold cache key covers raw view, previous context, prompt, alignment and schema', () => {
  const base = { sourceViewSha256: 'a'.repeat(64), previousContextHash: 'b'.repeat(64) };
  const key = citationFoldCacheKey(base);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.notEqual(key, citationFoldCacheKey({ ...base, sourceViewSha256: 'c'.repeat(64) }));
  assert.notEqual(key, citationFoldCacheKey({ ...base, previousContextHash: 'd'.repeat(64) }));
  // The remaining three parts are module constants; changing any of them must change the hash too.
  const parts = {
    rawViewSha256: base.sourceViewSha256,
    previousContextHash: base.previousContextHash,
    promptVersion: CITATION_PROMPT_VERSION,
    alignmentVersion: CITATION_ALIGNMENT_VERSION,
    schemaVersion: SENTENCE_CITATION_SCHEMA_VERSION,
  };
  assert.equal(key, createHash('sha256').update(JSON.stringify(parts), 'utf8').digest('hex'));
  assert.equal(citationFoldCacheKey(base), citationFoldCacheKey({ ...base }));
});

test('truncated host output fails probe and rebuild as an incomplete citation summary', async () => {
  const root = path.resolve('.test-temp', 'citation-truncated');
  fs.rmSync(root, { recursive: true, force: true });
  const requests = [];
  const service = serviceAt(root, history(), async request => {
    requests.push(request);
    return { text: hostFoldOne, usage: { outputTokens: request.maxTokens } };
  });
  const probe = await service.probe('s1');
  assert.equal(probe.status, 'failed');
  assert.equal(probe.acceptedUnits, 0);
  assert.match(probe.error, /incomplete citation summary/);
  assert.match(probe.error, /outputTokens 4096 reached maxTokens 4096/);
  assert.equal(requests[0].maxTokens, 4096);
  assert.equal(requests[0].softUnitTarget, 18);
  const started = await service.start('s1');
  const failed = await service.wait(started.jobId);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /incomplete citation summary/);
  assert.equal(fs.existsSync(path.join(root, 'sessions', 's1', 'turn-ping', 'citation-shadow', 'state.json')), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('rebuild raises only the retry after truncation to a bounded 8192-token budget', async () => {
  const root = path.resolve('.test-temp', 'citation-truncation-retry-budget');
  fs.rmSync(root, { recursive: true, force: true });
  const requests = [];
  const service = serviceAt(root, history(), async request => {
    requests.push(request);
    return {
      text: hostFoldOne,
      finishReason: { kind: requests.length === 1 ? 'max-tokens' : 'stop' },
    };
  });
  const started = await service.start('s1');
  const complete = await service.wait(started.jobId);
  assert.equal(complete.status, 'complete');
  assert.deepEqual(requests.map(request => request.maxTokens), [4096, 8192]);
  assert.match(requests[1].prompt, /增加预算只用于完整输出规定结构/);
  const [stagedFile] = stagedFiles(root, started.jobId);
  const staged = JSON.parse(fs.readFileSync(stagedFile, 'utf8'));
  assert.equal(staged.projection.attempts[0].maxTokens, 4096);
  assert.equal(staged.projection.attempts[1].maxTokens, 8192);
  fs.rmSync(root, { recursive: true, force: true });
});

test('invalid background-first structure fails closed after bounded retries and preserves failure evidence', async () => {
  const root = path.resolve('.test-temp', 'citation-invalid');
  fs.rmSync(root, { recursive: true, force: true });
  let calls = 0;
  const service = serviceAt(root, history(), async () => {
    calls += 1;
    return { text: ['[Background 1]', 'Activity: 连续性工程。', '', '[Facts]', '[Background 9]编造背景的结论。'].join('\n') };
  });
  const started = await service.start('s1');
  const failed = await service.wait(started.jobId);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /invalid citation summary/);
  assert.match(failed.error, /unknown-background-handle/);
  assert.equal(calls, 3);
  assert.equal(failed.failure.foldId, 'fold-1');
  assert.equal(failed.failure.attempts.length, 3);
  const shadow = path.join(root, 'sessions', 's1', 'turn-ping', 'citation-shadow');
  const attemptsDir = path.join(shadow, 'citation-rebuild-jobs', started.jobId, 'attempts');
  const evidence = fs.readdirSync(attemptsDir).map(name => JSON.parse(fs.readFileSync(path.join(attemptsDir, name), 'utf8')));
  assert.equal(evidence.length, 3);
  assert.match(evidence[0].responseText, /编造背景/);
  assert.equal(evidence[0].acceptedUnits, 0);
  assert.equal(evidence[0].invalidReferences, 1);
  assert.equal(fs.existsSync(path.join(shadow, 'state.json')), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a malformed background-first response is retried without replacing the valid result with a later failure', async () => {
  const root = path.resolve('.test-temp', 'citation-format-retry');
  fs.rmSync(root, { recursive: true, force: true });
  let calls = 0;
  const service = serviceAt(root, history(), async () => {
    calls += 1;
    return { text: calls === 1 ? '- 没有背景与结论结构的内容。' : hostFoldOne };
  });
  const started = await service.start('s1');
  const complete = await service.wait(started.jobId);
  assert.equal(complete.status, 'complete');
  assert.equal(calls, 2);
  assert.equal(complete.acceptedUnits, 2);
  const shadow = readCitationShadow(complete.shadowRoot, { expectedSessionId: 's1', expectedEmbedding: embedding });
  assert.equal(shadow.folds[0].units.length, 2);
  const [stagedFile] = stagedFiles(root, started.jobId);
  const staged = JSON.parse(fs.readFileSync(stagedFile, 'utf8'));
  assert.equal(staged.projection.attempts[0].ok, false);
  assert.equal(staged.projection.attempts[1].ok, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('mixed valid and invalid structure fails probe and retry rebuild instead of staging partial success', async () => {
  const root = path.resolve('.test-temp', 'citation-mixed-retry');
  fs.rmSync(root, { recursive: true, force: true });
  const mixed = ['[Background 1]', 'Activity: 连续性工程。', '', '[Facts]',
    '[Background 1]决定采用引用方案。', '[Background 1]测试已经通过。', '[Background 9]坏背景的结论。'].join('\n');
  let calls = 0;
  // Since 5.1.24 probe uses the same maxAttempts as production (default 3). Keep mixed
  // output for all 3 probe attempts plus the first rebuild attempt, then return valid structure.
  const service = serviceAt(root, history(), async () => {
    calls += 1;
    return { text: calls <= 4 ? mixed : hostFoldOne };
  });
  const probe = await service.probe('s1');
  assert.equal(probe.status, 'failed');
  assert.equal(probe.maxAttempts, 3);
  assert.equal(probe.attempts.length, 3);
  assert.equal(probe.acceptedUnits, 2);
  assert.equal(probe.invalidReferences, 1);
  assert.match(probe.error, /invalid citation summary/);
  const started = await service.start('s1');
  const complete = await service.wait(started.jobId);
  assert.equal(complete.status, 'complete');
  assert.equal(complete.acceptedUnits, 2);
  assert.equal(complete.invalidReferences, 0);
  assert.equal(calls, 5);
  const [stagedFile] = stagedFiles(root, started.jobId);
  const staged = JSON.parse(fs.readFileSync(stagedFile, 'utf8'));
  assert.equal(staged.projection.attempts.length, 2);
  assert.match(staged.projection.attempts[0].error, /unknown-background-handle/);
  assert.equal(staged.projection.attempts[1].ok, true);
  assert.equal(staged.projection.errors.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('persistently invalid background-first output fails closed without a shadow state or staged fold', async () => {
  const root = path.resolve('.test-temp', 'citation-mixed-failed');
  fs.rmSync(root, { recursive: true, force: true });
  let calls = 0;
  const service = serviceAt(root, history(), async () => {
    calls += 1;
    return { text: ['[Background 1]', 'Activity: 连续性工程。', '', '[Facts]', '[Background 9]坏背景的结论。'].join('\n') };
  });
  const started = await service.start('s1');
  const failed = await service.wait(started.jobId);
  assert.equal(failed.status, 'failed');
  assert.equal(calls, 3);
  assert.equal(failed.completedFolds, 0);
  assert.equal(failed.acceptedUnits, 0);
  assert.match(failed.error, /invalid citation summary/);
  const jobRoot = path.join(root, 'sessions', 's1', 'turn-ping', 'citation-shadow', 'citation-rebuild-jobs', started.jobId);
  assert.equal(fs.existsSync(path.join(root, 'sessions', 's1', 'turn-ping', 'citation-shadow', 'state.json')), false);
  const stagedFolds = path.join(jobRoot, 'folds');
  assert.equal(!fs.existsSync(stagedFolds) || fs.readdirSync(stagedFolds).length === 0, true);
  assert.equal(fs.readdirSync(path.join(jobRoot, 'attempts')).length, 3);
  fs.rmSync(root, { recursive: true, force: true });
});

test('retry prompts carry concrete structural errors and the third bounded attempt can succeed', async () => {
  const root = path.resolve('.test-temp', 'citation-guided-retry');
  fs.rmSync(root, { recursive: true, force: true });
  const requests = [];
  const service = serviceAt(root, history(), async request => {
    requests.push(request);
    return { text: requests.length < 3
      ? ['[Background 1]', 'Activity: 连续性工程。', '', '[Facts]', '[Background 9]坏背景的结论。'].join('\n')
      : hostFoldOne };
  });
  const started = await service.start('s1');
  const complete = await service.wait(started.jobId);
  assert.equal(complete.status, 'complete');
  assert.equal(requests.length, 3);
  assert.doesNotMatch(requests[0].prompt, /上次输出未通过/);
  assert.match(requests[1].prompt, /上次输出未通过/);
  assert.match(requests[1].prompt, /unknown-background-handle/);
  assert.match(requests[1].prompt, /[Background 9]/);
  assert.doesNotMatch(requests[1].prompt, /坐标|seq|turnId|contextId|证据引用/);
  assert.match(requests[2].prompt, /unknown-background-handle/);
  assert.equal(requests[2].promptVersion, 'citation-fold-shadow-v27');
  const [stagedFile] = stagedFiles(root, started.jobId);
  const staged = JSON.parse(fs.readFileSync(stagedFile, 'utf8'));
  assert.equal(staged.projection.promptVersion, 'citation-fold-shadow-v27');
  assert.equal(staged.projection.attempts.length, 3);
  assert.equal(staged.projection.attempts[2].ok, true);
  fs.rmSync(root, { recursive: true, force: true });
});

// 5.1.17, the missed-fold report: resume on a finished job, and catchup for a compaction that
// left no fold.
const tail = (from, to) => Array.from({ length: to - from + 1 }, ( _, offset) => {
  const seq = from + offset;
  return message(seq, seq % 2 === 1 ? 'user' : 'assistant', `尾部事件 ${seq}`);
});
const liveSummary = (text, ref) => [{ type: 'text', text: `[Topic 1]\nActivity: 第二折。\nCurrent: 两支都已归档。\nNext: 无。\n\n[Facts]\n[Topic 1]${text} [seq ${ref}]` }];

test('resume on a finished job returns its state and does not run again', async () => {
  const root = path.resolve('.test-temp', 'citation-resume-finished');
  fs.rmSync(root, { recursive: true, force: true });
  let calls = 0;
  const service = serviceAt(root, [...history(), fold(10, 'fold-2', 6, 9)], async ({ chunkId }) => {
    calls += 1;
    return { text: chunkId === 'fold-1' ? hostFoldOne : hostFoldTwo };
  });
  const started = await service.start('s1');
  const complete = await service.wait(started.jobId);
  assert.equal(complete.status, 'complete');
  // Until 5.1.16 this relaunched the job; one fold whose staging the walk and the run judged
  // differently was enough to turn the finished job into a failed one.
  const resumed = await service.start('s1', { resume: true, jobId: started.jobId });
  assert.equal(resumed.status, 'complete');
  assert.equal(resumed.resumed, false);
  assert.match(resumed.hint, /already complete; there is nothing to resume/);
  assert.match(resumed.hint, /action catchup/);
  assert.equal(calls, 2);
  const saved = JSON.parse(fs.readFileSync(path.join(complete.shadowRoot, 'citation-rebuild-jobs', started.jobId, 'job.json'), 'utf8'));
  assert.equal(saved.status, 'complete');
  assert.equal(saved.completedFolds, 2);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a staged fold that went stale below the resume point is generated again, not "staging missing"', async () => {
  const root = path.resolve('.test-temp', 'citation-resume-stale-staging');
  fs.rmSync(root, { recursive: true, force: true });
  const events = [...history(), fold(10, 'fold-2', 6, 9), ...tail(11, 14), fold(15, 'fold-3', 11, 14)];
  let calls = 0;
  let release = null;
  let reach = null;
  const gate = new Promise(resolve => { release = resolve; });
  const reached = new Promise(resolve => { reach = resolve; });
  const service = serviceAt(root, events, async () => {
    calls += 1;
    if (calls === 2) { reach(); await gate; }
    return { text: hostFoldOne };
  });
  const started = await service.start('s1');
  await reached;
  await service.cancel('s1', started.jobId);
  release();
  const cancelled = await service.wait(started.jobId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.completedFolds, 2);
  const stagedDir = path.dirname(stagedFiles(root, started.jobId)[0]);
  const stagedFile = path.join(stagedDir, `${createHash('sha256').update('fold-1', 'utf8').digest('hex')}.json`);
  assert.equal(stagedFiles(root, started.jobId).length, 2);
  // fold-1's staging no longer matches its cache identity (the way a forgotten Fact changes it).
  const staged = JSON.parse(fs.readFileSync(stagedFile, 'utf8'));
  fs.writeFileSync(stagedFile, JSON.stringify({ ...staged, cacheKey: '0'.repeat(64) }));
  const resumed = await service.start('s1', { resume: true, jobId: started.jobId });
  assert.equal(resumed.completedFolds, 0);
  const complete = await service.wait(resumed.jobId);
  assert.ok(['complete', 'complete-with-review'].includes(complete.status), complete.error);
  assert.equal(complete.completedFolds, 3);
  assert.equal(complete.acceptedUnits, 6);
  assert.equal(complete.invalidReferences, 0);
  // fold-1 again, fold-2 reused (its staged identity still matches), fold-3 for the first time.
  assert.equal(calls, 4);
  const state = readCitationShadow(complete.shadowRoot, { expectedSessionId: 's1', expectedEmbedding: embedding });
  assert.deepEqual(state.folds.map(item => item.foldId), ['fold-1', 'fold-2', 'fold-3']);
  assert.equal(state.checkpoint, 16);
  fs.rmSync(root, { recursive: true, force: true });
});

test('catchup adds the fold a compaction left behind, from the stored summary, with no provider call', async () => {
  const root = path.resolve('.test-temp', 'citation-catchup');
  fs.rmSync(root, { recursive: true, force: true });
  // The rebuild saw one fold and a long uncompacted tail, so the state checkpoint is 30.
  const events = [...history(), ...tail(10, 29)];
  let calls = 0;
  const service = serviceAt(root, events, async ({ chunkId }) => {
    calls += 1;
    return { text: chunkId === 'fold-1' ? hostFoldOne : hostFoldTwo };
  });
  const noState = await service.catchup('s1');
  assert.equal(noState.status, 'failed');
  assert.equal(noState.error, 'no-citation-state');
  assert.match(noState.hint, /start a rebuild first/);
  const started = await service.start('s1');
  const complete = await service.wait(started.jobId);
  assert.equal(complete.status, 'complete');
  const shadowRoot = complete.shadowRoot;
  const stateAt = () => readCitationShadow(shadowRoot, { expectedSessionId: 's1', expectedEmbedding: embedding });
  assert.equal(stateAt().checkpoint, 30);
  const callsAfterRebuild = calls;

  // A live compaction wrote its summary into the session at seq 30 for the range 6-9, but the fold
  // never reached state (until 5.1.17 the observer refused its lower checkpoint).
  events.push({ seq: 30, type: 'compaction/summary', data: { compactionId: 'fold-live', shadowedRange: { start: 6, end: 9 }, summary: liveSummary('苹果尾巴已经归档。', '6-7｜turn-000006') } });
  const report = await service.catchup('s1');
  assert.equal(report.status, 'complete');
  assert.equal(report.providerCalls, 0);
  assert.equal(calls, callsAfterRebuild);
  assert.equal(report.markers, 2);
  assert.deepEqual(report.filled, [{ foldId: 'fold-live', seq: 30, from: 6, to: 9, status: 'projected', units: 1, invalidReferences: 0 }]);
  assert.deepEqual(report.skipped, [{ foldId: 'fold-1', seq: 5, reason: 'already-present' }]);
  assert.equal(report.foldsBefore, 1);
  assert.equal(report.foldsAfter, 2);
  const after = stateAt();
  assert.equal(after.checkpoint, 30);
  const live = after.folds.find(item => item.foldId === 'fold-live');
  assert.deepEqual([live.from, live.to, live.checkpoint, live.availableCutoff, live.units.length], [6, 9, 10, 9, 1]);
  assert.equal(live.units[0].vector.length, 4);

  // Nothing left to add: every marker is already a fold.
  const again = await service.catchup('s1');
  assert.equal(again.status, 'nothing-to-do');
  assert.equal(again.filled.length, 0);
  assert.equal(again.skipped.filter(row => row.reason === 'already-present').length, 2);
  // A marker without a range, or whose range holds no raw text, is reported and never guessed.
  events.push({ seq: 31, type: 'compaction/summary', data: { compactionId: 'fold-no-range', summary: liveSummary('没有范围。', '1-2｜turn-000001') } });
  events.push({ seq: 32, type: 'compaction/summary', data: { compactionId: 'fold-empty', shadowedRange: { start: 6, end: 9 }, summary: [] } });
  events.push(fold(33, 'fold-no-text', 31, 33));
  const survey = await service.catchup('s1');
  assert.equal(survey.status, 'nothing-to-do');
  assert.equal(survey.markers, 5);
  assert.deepEqual(survey.skipped, [
    { foldId: 'fold-1', seq: 5, reason: 'already-present' },
    { foldId: 'fold-live', seq: 30, reason: 'already-present' },
    { foldId: 'fold-no-range', seq: 31, reason: 'no-range' },
    { foldId: 'fold-empty', seq: 32, reason: 'empty-summary' },
    { foldId: 'fold-no-text', seq: 33, reason: 'no-raw-text' },
  ]);
  assert.equal(stateAt().folds.length, 2);
  assert.equal(calls, callsAfterRebuild);
  fs.rmSync(root, { recursive: true, force: true });
});

test('catchup is refused while a rebuild of the same session is running', async () => {
  const root = path.resolve('.test-temp', 'citation-catchup-running');
  fs.rmSync(root, { recursive: true, force: true });
  let release = null;
  const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const service = serviceAt(root, [...history(), fold(10, 'fold-2', 6, 9)], async ({ chunkId }) => {
    calls += 1;
    if (calls === 1) await gate;
    return { text: chunkId === 'fold-1' ? hostFoldOne : hostFoldTwo };
  });
  const started = await service.start('s1');
  const refused = await service.catchup('s1');
  assert.equal(refused.status, 'failed');
  assert.equal(refused.error, 'rebuild-in-progress');
  await service.cancel('s1', started.jobId);
  release();
  await service.wait(started.jobId);
  const allowed = createCitationRebuildService({
    home: root, sessionQuery: { readSession: async () => ({ events: [] }) }, provider: async () => ({ text: '' }), embedder,
    allowedSessionIds: new Set(['other']), embedding, generator: generateCitationSummary, promptVersion: CITATION_PROMPT_VERSION,
  });
  assert.equal((await allowed.catchup('s1')).status, 'not-authorized');
  fs.rmSync(root, { recursive: true, force: true });
});

test('memory_rebuild catchup reaches the citation service; a legacy service says it does not apply', async () => {
  const tool = createMemoryRebuildTool({ resolveService: () => ({ catchup: async sessionId => ({ status: 'nothing-to-do', sessionId }) }) });
  const out = JSON.parse(await tool.execute({ action: 'catchup' }, { agent: { session: { id: 's1' } } }));
  assert.equal(out.status, 'nothing-to-do');
  assert.equal(out.sessionId, 's1');
  assert.equal(out.note, undefined);
  assert.ok(tool.parameters.properties.action.enum.includes('catchup'));
  assert.match(tool.help, /catchup 把当前 session 里已有压实摘要、但 citation state 缺的折补上/);
  assert.match(tool.help, /不调 provider、不改已有折/);
  assert.match(tool.help, /已完成的任务只返回状态，不重跑/);
  const legacy = createMemoryRebuildTool({ resolveService: () => ({ start() {}, status() {} }) });
  await assert.rejects(legacy.execute({ action: 'catchup' }, { agent: { session: { id: 's1' } } }), /citation shadow only/);
});
