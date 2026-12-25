import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { prepareCitationFoldPlans, identifyCitationPlan, prepareCitationRequest, materializeCitationPlan, listCitationFoldMarkers, CITATION_PROMPT_VERSION, TOPIC_CITATION_PROMPT_VERSION } from './fold.mjs';
import { observeCitationFoldSummary, citationSummaryText } from './observe.mjs';
import { CITATION_ALIGNMENT_VERSION, citationContextHash } from './alignment-v2.mjs';
import { SENTENCE_CITATION_SCHEMA_VERSION } from './parse.mjs';
import { citationTruncationFailure, citationProjectionFailure, citationHostInput, generateCitationSummary } from './generate.mjs';
import { replaceCitationFoldProjections, readCitationShadow } from './store.mjs';
import { acquireLock } from '../fullseed/storage.mjs';
import { forgottenDigest, forgottenForFold, hydrateForgotten } from './forgotten.mjs';
import { applyForgottenAfterGeneration } from './forgotten-mapping.mjs';
import { atomicWriteJson } from './atomic-file.mjs';
import { generateTopicCitationSummary } from './topic-steps.mjs';

const activeJobs = new Map();
const pendingStarts = new Map();
const activeReads = new Map(); // sessionId -> probe or catchup
const ACTIVE_STATES = new Set(['queued', 'running', 'cancelling']);
const now = () => new Date().toISOString();
const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
const REVIEWED_STATUS = 'complete-with-review';
const FINISHED_STATES = new Set(['complete', REVIEWED_STATUS]);
const emptyReview = () => ({ required: false, reasons: [], reviewUnits: 0, coverageIncomplete: 0, warningCount: 0, folds: [] });

const atomicJson = atomicWriteJson;
function busyRead(sessionId) {
  const action = activeReads.get(sessionId);
  return {
    status: 'failed', sessionId, mode: 'citation-shadow', writes: 0, code: `${action}-in-progress`,
    error: `memory_rebuild: ${action} is already running for this session (${action}-in-progress)`,
  };
}
function persist(job) {
  const { promise, cancelRequested, ...fields } = job;
  atomicJson(path.join(job.workRoot, 'job.json'), { ...fields, cancelRequested: Boolean(cancelRequested) });
}
function reviewSummary(review) {
  if (!review) return null;
  return {
    required: Boolean(review.required),
    reasons: review.reasons ?? [],
    reviewUnits: review.reviewUnits ?? 0,
    coverageIncomplete: review.coverageIncomplete ?? 0,
    warningCount: review.warningCount ?? (review.warnings ?? []).length,
    folds: review.folds ?? [],
  };
}
function publicState(job) {
  if (!job) return { status: 'none' };
  return {
    jobId: job.jobId, sessionId: job.sessionId, status: job.status,
    engine: 'host-ctx.llm', mode: 'citation-shadow', provider: job.providerName, model: job.model,
    originProvider: job.originProvider ?? job.providerName, originModel: job.originModel ?? job.model,
    mixedProviders: Boolean(job.mixedProviders), lastResumedWith: job.lastResumedWith ?? null,
    checkpoint: job.checkpoint, latestCheckpoint: job.latestCheckpoint ?? null,
    totalFolds: job.totalFolds, completedFolds: job.completedFolds ?? 0,
    acceptedUnits: job.acceptedUnits ?? 0, invalidReferences: job.invalidReferences ?? 0,
    schemaVersion: job.schemaVersion, alignmentVersion: job.alignmentVersion, promptVersion: job.promptVersion,
    review: reviewSummary(job.review),
    createdAt: job.createdAt, updatedAt: job.updatedAt, completedAt: job.completedAt ?? null,
    shadowRoot: job.shadowRoot, error: job.error ?? null, failure: job.failure ?? null,
  };
}
function readJob(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
function latestJob(root, sessionId) {
  const dir = path.join(root, 'citation-rebuild-jobs');
  if (!fs.existsSync(dir)) return null;
  return fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .map(entry => readJob(path.join(dir, entry.name, 'job.json')))
    .filter(job => job?.sessionId === sessionId)
    .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))[0] ?? null;
}
export function findActiveCitationRebuild(root, sessionId) {
  const dir = path.join(root, 'citation-rebuild-jobs');
  if (!fs.existsSync(dir)) return null;
  const candidates = fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .map(entry => ({ file: path.join(dir, entry.name, 'job.json'), job: readJob(path.join(dir, entry.name, 'job.json')) }))
    .filter(({ job }) => job?.sessionId === String(sessionId) && ACTIVE_STATES.has(job.status));
  for (const { file, job } of candidates) {
    const memory = activeJobs.get(job.jobId);
    if (memory?.sessionId === String(sessionId) && ACTIVE_STATES.has(memory.status)) return job;
    // A persisted active state without its in-process execution body is a
    // crashed / restarted job, not a lock that should block edits forever.
    job.status = 'interrupted';
    job.updatedAt = now();
    job.error ??= 'memory_rebuild: host execution is no longer present';
    atomicJson(file, job);
  }
  return null;
}
function snapshotEvents(snapshot) {
  const events = Array.isArray(snapshot?.events) ? snapshot.events : [];
  const lastSeq = Number(events.at(-1)?.seq);
  if (!Number.isInteger(lastSeq)) throw new Error('memory_rebuild: no valid history checkpoint');
  return { events, checkpoint: lastSeq + 1 };
}

function incompleteCitationError(foldId, truncation) {
  return truncation ? `memory_rebuild: incomplete citation summary for ${foldId}: ${truncation}` : null;
}

function rebuildCitationFailure(foldId, failure) {
  const text = String(failure ?? 'unknown failure');
  return `memory_rebuild: invalid citation summary for ${foldId}: ${text}`;
}

/** Current cache identity: a staged fold is reusable only when every part matches. */
export function citationFoldCacheKey({ sourceViewSha256, previousContextHash, promptVersion = CITATION_PROMPT_VERSION, forgottenSha256 = null }) {
  return sha256(JSON.stringify({
    rawViewSha256: sourceViewSha256,
    previousContextHash,
    promptVersion,
    alignmentVersion: CITATION_ALIGNMENT_VERSION,
    schemaVersion: SENTENCE_CITATION_SCHEMA_VERSION,
    ...(forgottenSha256 ? { forgottenSha256, forgottenSchema: 'memory-forgotten/v2', mappingSchema: 'memory-forget-mapping/v1' } : {}),
  }));
}

export function createCitationRebuildService({
  home, sessionQuery, provider, embedder, allowedSessionIds = null,
  providerName = 'deepseek-official', model = 'deepseek-flash', maxAttempts = 3, maxTokens = 4096, probeTimeoutMs = 600_000,
  embedding = { model: 'Xenova/bge-small-zh-v1.5', revision: 'local-q8-cls-l2', dimensions: 512 },
  generator = generateCitationSummary, promptVersion = CITATION_PROMPT_VERSION,
}) {
  if (typeof sessionQuery?.readSession !== 'function') throw new Error('memory_rebuild: Host sessionQuery required');
  if (typeof provider !== 'function' || typeof embedder !== 'function') throw new Error('memory_rebuild: Host provider/embedder required');
  if (!Number.isInteger(maxTokens) || maxTokens <= 0) throw new Error('memory_rebuild: citation maxTokens must be a positive integer');
  if (!Number.isInteger(probeTimeoutMs) || probeTimeoutMs <= 0) throw new Error('memory_rebuild: citation probeTimeoutMs must be a positive integer');
  const shadowRoot = sessionId => path.join(home, 'sessions', String(sessionId), 'turn-ping', 'citation-shadow');
  const jobRoot = sessionId => path.join(shadowRoot(sessionId), 'citation-rebuild-jobs');
  const stagedPath = (job, plan) => path.join(job.workRoot, 'folds', `${sha256(plan.foldId)}.json`);
  // v31 generates strictly from the fold's own turnDocs/sourceView and never reads the
  // session-wide events/chunks arrays; omitting them keeps only one fold in scope.
  const isV31Generator = generator === generateTopicCitationSummary || promptVersion === TOPIC_CITATION_PROMPT_VERSION;

  function readStaged(job, plan, cacheKey) {
    const file = stagedPath(job, plan);
    if (!fs.existsSync(file)) return null;
    let staged = null;
    try { staged = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
    if (!staged || staged.cacheKey !== cacheKey) return null;
    if (staged.sourceViewSha256 !== plan.sourceViewSha256) return null;
    if (!Array.isArray(staged.projection?.units)) return null;
    const validEmpty = staged.projection.forgottenEmpty === true
      && (staged.projection.forgottenExclusions?.count > 0 || Array.isArray(staged.projection.forgottenMappings?.forgottenIds));
    if (staged.projection.units.length === 0 && !validEmpty) return null;
    if (!Array.isArray(staged.projection.errors) || !Array.isArray(staged.projection.topics) || !staged.projection.stats) return null;
    if (!Array.isArray(staged.projection.backgrounds) || !/^[0-9a-f]{64}$/.test(staged.projection.contextHash ?? '')) return null;
    if (staged.projection.contextHash !== citationContextHash(staged.projection.backgrounds)) return null;
    if (staged.projection.promptVersion !== promptVersion) return null;
    if (staged.projection.alignmentVersion !== CITATION_ALIGNMENT_VERSION) return null;
    if (citationProjectionFailure(staged.projection)) return null;
    return staged;
  }

  async function projectPlan(job, plan, events, chunks, cacheKey, previousBackgrounds = [], forgotten = []) {
    const stagedFile = stagedPath(job, plan);
    let hostInputSha256 = plan.sourceViewSha256;
    if (previousBackgrounds.length) {
      const hash = createHash('sha256').update(citationHostInput({ sourceView: '', previousBackgrounds }));
      for (const part of plan.sourceParts ?? [plan.sourceView]) hash.update(part);
      hostInputSha256 = hash.digest('hex');
    }
    const forgottenSha256 = forgottenDigest(forgotten);
    let generated = null;
    let error = null;
    try {
      generated = await generator({
        provider, embedder, sessionId: job.sessionId, foldId: plan.foldId,
        ...(isV31Generator ? {} : { events, chunks }),
        turnDocs: plan.turnDocs, previousBackgrounds, forgotten: [],
        ...(plan.sourceParts ? { sourceParts: plan.sourceParts } : { sourceView: plan.sourceView }),
        softUnitTarget: plan.softUnitTarget, from: plan.from, to: plan.to, maxAttempts, maxTokens,
      });
    } catch (failure) {
      error = failure;
    }
    const attempts = generated?.attempts ?? error?.attempts ?? [];
    for (const evidence of attempts) {
      atomicJson(path.join(job.workRoot, 'attempts', `${sha256(plan.foldId)}-${job.executionId ?? 'run'}-${evidence.attempt}.json`), {
        foldId: plan.foldId, executionId: job.executionId ?? null,
        previousContextHash: citationContextHash(previousBackgrounds),
        hostInputSha256, forgottenSha256,
        forgottenIds: forgotten.map(entry => entry.id),
        ...evidence,
        summaryText: evidence.responseText,
        materializedText: generated && evidence.ok ? generated.text : null,
      });
    }
    if (!generated) {
      const truncation = attempts.map(attempt => attempt.error).find(value => citationTruncationFailure(value));
      const failureText = String(error?.message ?? error).replace(/^citation fold: invalid summary for [^:]+: /, '');
      const reported = incompleteCitationError(plan.foldId, truncation)
        ?? rebuildCitationFailure(plan.foldId, failureText);
      job.failure = { foldId: plan.foldId, attempts, error: reported };
      job.updatedAt = now(); persist(job);
      throw new Error(reported);
    }
    const projection = generated.projection;
    await applyForgottenAfterGeneration({
      provider, projection, forgotten, sessionId: job.sessionId, foldId: plan.foldId, promptVersion,
    });
    for (const unit of projection.units) {
      if (unit.forgotten === true) { unit.vector = null; continue; }
      const vector = await embedder(unit.embeddingText, 'document');
      if (!Array.isArray(vector) || vector.length !== embedding.dimensions || !vector.every(Number.isFinite)) {
        throw new Error(`memory_rebuild: invalid vector for ${unit.unitId}`);
      }
      unit.vector = vector;
    }
    for (const background of projection.backgrounds) {
      if (background.forgotten === true) { background.vector = null; continue; }
      const vector = await embedder(background.text, 'document');
      if (!Array.isArray(vector) || vector.length !== embedding.dimensions || !vector.every(Number.isFinite)) {
        throw new Error(`memory_rebuild: invalid background vector for ${background.backgroundKey}`);
      }
      background.vector = vector;
    }
    projection.previousContextHash = citationContextHash(previousBackgrounds);
    projection.hostInputSha256 = generated.stageHostInputSha256 ?? hostInputSha256;
    projection.attempts = generated.attempts;
    projection.provider = generated.response?.provider ?? providerName;
    projection.model = generated.response?.model ?? model;
    projection.promptVersion = promptVersion;
    projection.alignmentVersion = CITATION_ALIGNMENT_VERSION;
    atomicJson(stagedFile, {
      cacheKey, sourceViewSha256: plan.sourceViewSha256, hostInputSha256, forgottenSha256, projection,
      materializedText: generated.text, backgrounds: generated.backgrounds, coverage: generated.coverage,
    });
    return projection;
  }

  // Backgrounds a fold hands to the next one: only those still present (a forgotten Topic leaves the chain).
  const carryBackgrounds = previous => (previous?.backgrounds ?? []).filter(background => background.forgotten !== true);

  /** One cache identity for the resume walk and for runPlans. */
  function foldKey(job, plan, previous) {
    const storedForgotten = forgottenForFold(shadowRoot(job.sessionId), job.sessionId, plan.foldId);
    const forgottenSha256 = forgottenDigest(storedForgotten);
    return {
      storedForgotten,
      previousBackgrounds: carryBackgrounds(previous),
      cacheKey: citationFoldCacheKey({
        sourceViewSha256: plan.sourceViewSha256, previousContextHash: citationContextHash(carryBackgrounds(previous)), promptVersion, forgottenSha256,
      }),
    };
  }

  /** Count from the projections that will be written, never from a running total. */
  function resetCounts(job) {
    job.acceptedUnits = 0;
    job.invalidReferences = 0;
    job.review = emptyReview();
  }

  function countProjection(job, plan, projection) {
    job.acceptedUnits += projection.units.length;
    job.invalidReferences += projection.errors.length;
    const review = projection.review ?? emptyReview();
    job.review ??= emptyReview();
    job.review.warningCount += (review.warnings ?? []).length;
    if (!review.required) return;
    job.review.required = true;
    job.review.reviewUnits += review.reviewUnits ?? 0;
    job.review.coverageIncomplete += review.coverageIncomplete ?? 0;
    for (const reason of review.reasons ?? []) if (!job.review.reasons.includes(reason)) job.review.reasons.push(reason);
    job.review.folds.push(plan.foldId);
  }

  /** Only the final pass collects projections. The initial pass just stages them. */
  async function runPlans(job, batch, finalPass = false) {
    const { plans, events, chunks } = batch;
    const prepare = generator === generateTopicCitationSummary ? prepareCitationRequest : materializeCitationPlan;
    let previous = batch.previous ?? null;
    const folds = [];
    const root = shadowRoot(job.sessionId);
    // Only load and normalize the full shadow state when a forgotten entry actually needs
    // its text resolved from current units. With empty forgotten this avoids pinning a
    // full parsed state copy across the entire fold loop.
    let priorState = null;
    let priorStateLoaded = false;
    const priorStateFor = entries => {
      if (!entries.some(entry => typeof entry?.text !== 'string' || !entry.text.trim())) return null;
      if (!priorStateLoaded) {
        priorState = fs.existsSync(path.join(root, 'state.json'))
          ? readCitationShadow(root, { expectedSessionId: job.sessionId }) : null;
        priorStateLoaded = true;
      }
      return priorState;
    };
    // The tail pass always revalidates staging from fold zero. If a previously
    // staged fold is missing or stale it must still be generated again.
    for (let index = finalPass ? 0 : job.completedFolds; index < plans.length; index += 1) {
      // A staged pass has no provider await. Give timers and socket I/O a turn
      // between folds even when every staging file can be reused.
      if (index > 0) await yieldToHost();
      if (job.cancelRequested) throw new Error('citation rebuild cancelled');
      const rawPlan = plans[index];
      const plan = finalPass ? identifyCitationPlan(rawPlan) : prepare(rawPlan);
      plans[index] = null;
      const { previousBackgrounds, cacheKey, storedForgotten } = foldKey(job, plan, previous);
      const staged = readStaged(job, plan, cacheKey);
      if (staged) {
        previous = staged.projection;
      } else {
        const forgotten = hydrateForgotten(storedForgotten, priorStateFor(storedForgotten));
        previous = await projectPlan(job, finalPass ? prepare(rawPlan) : plan, events, chunks, cacheKey, previousBackgrounds, forgotten);
      }
      if (finalPass) folds.push({
        foldId: plan.foldId, from: plan.from, to: plan.to,
        availableCutoff: plan.compactionSeq, projection: previous,
      });
      if (!staged || index >= job.completedFolds) {
        job.completedFolds = Math.max(job.completedFolds, index + 1);
        job.updatedAt = now(); persist(job);
      }
    }
    return folds;
  }

  async function execute(job, initial) {
    job.status = job.cancelRequested ? 'cancelling' : 'running'; job.updatedAt = now(); persist(job);
    await runPlans(job, initial);
    initial = null;
    if (job.cancelRequested) throw new Error('citation rebuild cancelled');
    let latest = await readPlans(job.sessionId);
    job.latestCheckpoint = latest.checkpoint;
    job.totalFolds = latest.plans.length;
    const folds = await runPlans(job, latest, true);
    const checkpoint = latest.checkpoint;
    latest = null;
    const foldCount = folds.length;
    if (job.completedFolds !== foldCount) throw new Error('memory_rebuild: citation fold coverage mismatch');
    resetCounts(job);
    for (const fold of folds) countProjection(job, fold, fold.projection);
    // replaceCitationFoldProjections already returns the freshly persisted and verified
    // payload via readCitationShadow; do not parse and normalize it a second time.
    const verified = replaceCitationFoldProjections(job.shadowRoot, {
      sessionId: job.sessionId, checkpoint, embedding, folds,
    });
    if (verified.folds.length !== foldCount || verified.checkpoint !== checkpoint) {
      throw new Error('memory_rebuild: citation shadow verification mismatch');
    }
    // Deliberately no fullseed activate(), no liveBaseId and no live writes.
    job.status = job.review?.required ? REVIEWED_STATUS : 'complete';
    job.completedAt = now(); job.updatedAt = job.completedAt; persist(job);
  }

  function launch(job, initial) {
    job.executionId = randomUUID();
    const lock = acquireLock(job.shadowRoot);
    try {
      const existing = [...activeJobs.values()].find(candidate => candidate.sessionId === job.sessionId && ACTIVE_STATES.has(candidate.status));
      if (existing) return publicState(existing);
      activeJobs.set(job.jobId, job);
      persist(job);
    } finally {
      lock.release();
    }
    job.promise = execute(job, initial).catch(error => {
      job.status = job.cancelRequested ? 'cancelled' : 'failed';
      job.error = String(error?.message ?? error);
      job.failure = error?.forgottenMapping ?? job.failure ?? null;
      job.updatedAt = now(); persist(job);
    });
    return publicState(job);
  }
  // Drop the unfiltered snapshot before indexing a resumed job. Never truncate
  // or clear the Host's event array. Only legacy generators need it after planning.
  async function readPlans(sessionId, before = null, signal = null) {
    let { events, checkpoint } = snapshotEvents(await (signal
      ? sessionQuery.readSession(sessionId, { signal })
      : sessionQuery.readSession(sessionId)));
    signal?.throwIfAborted();
    if (before !== null) events = events.filter(event => Number(event.seq) < before);
    const batch = await prepareCitationFoldPlans({ sessionId, events, includeChunks: !isV31Generator, signal });
    if (isV31Generator) events = null;
    await yieldToHost();
    signal?.throwIfAborted();
    return { ...batch, checkpoint: before ?? checkpoint, events };
  }

  async function prepareFold(sessionId, events, chunks, foldId, plan, promptOverride = null, { signal = null } = {}) {
    signal?.throwIfAborted();
    const root = shadowRoot(sessionId);
    const storedForgotten = forgottenForFold(root, sessionId, foldId);
    const needsState = storedForgotten.some(entry => typeof entry?.text !== 'string' || !entry.text.trim());
    const priorState = needsState && fs.existsSync(path.join(root, 'state.json'))
      ? readCitationShadow(root, { expectedSessionId: sessionId }) : null;
    const forgotten = hydrateForgotten(storedForgotten, priorState);
    signal?.throwIfAborted();
    const generated = await generator({
      provider, embedder, sessionId, foldId,
      ...(isV31Generator ? {} : { events, chunks }), forgotten: [],
      turnDocs: plan.turnDocs, sourceView: plan.sourceView, softUnitTarget: plan.softUnitTarget,
      from: plan.from, to: plan.to, maxAttempts, maxTokens, promptOverride,
      ...(signal ? { signal } : {}),
    });
    signal?.throwIfAborted();
    await applyForgottenAfterGeneration({
      provider, projection: generated.projection, forgotten, sessionId, foldId, promptVersion,
      ...(signal ? { signal } : {}),
    });
    return generated;
  }

  /**
     * Resolve one fold plan and return from this scope so snapshot/plans/chunks go out of
     * scope before any LLM request starts. v31 never receives session-wide events/chunks.
     */
  async function selectProbePlan(sessionId, foldId, snapshotPath, signal) {
    signal?.throwIfAborted();
    let plans;
    let events = null;
    let chunks = null;
    if (snapshotPath) {
      const saved = JSON.parse(fs.readFileSync(path.resolve(snapshotPath), 'utf8'));
      if (!saved || typeof saved.sourceView !== 'string' || !Array.isArray(saved.turnDocs)) {
        return { error: 'invalid-guideline-snapshot' };
      }
      if (foldId && saved.foldId !== foldId) {
        return { error: 'guideline-snapshot-fold-mismatch' };
      }
      plans = [saved];
    } else {
      ({ plans, chunks, events } = await readPlans(sessionId, null, signal));
    }
    if (plans.length === 0) return { error: 'no-completed-folds' };
    const plan = foldId ? plans.find(candidate => candidate.foldId === foldId) : plans[0];
    if (!plan) return { error: 'fold-not-found', foldId };
    return {
      plan: snapshotPath ? plan : materializeCitationPlan(plan),
      events: isV31Generator ? [] : (events ?? []),
      chunks: isV31Generator ? [] : (chunks ?? []),
    };
  }

  async function beginStart(sessionId, { resume = false, jobId = null }) {
    if (resume) {
      const saved = jobId ? readJob(path.join(jobRoot(sessionId), String(jobId), 'job.json')) : latestJob(shadowRoot(sessionId), sessionId);
      if (!saved) return { status: 'none', sessionId };
      if (FINISHED_STATES.has(saved.status)) {
        // Nothing left to run. Until 5.1.16 a finished job was relaunched, and one fold whose
        // staging the walk and the run judged differently turned the finished job into a failed one.
        return {
          ...publicState(saved), resumed: false,
          hint: `memory_rebuild: job ${saved.jobId} is already ${saved.status}; there is nothing to resume. `
            + 'A compaction that left no fold is added with action catchup.',
        };
      }
      const incompatible = [
        ['schemaVersion', SENTENCE_CITATION_SCHEMA_VERSION],
        ['alignmentVersion', CITATION_ALIGNMENT_VERSION],
        ['promptVersion', promptVersion],
      ].filter(([field, current]) => saved[field] !== current);
      if (incompatible.length > 0) {
        return {
          status: 'incompatible-job', sessionId, jobId: saved.jobId,
          required: {
            schemaVersion: SENTENCE_CITATION_SCHEMA_VERSION,
            alignmentVersion: CITATION_ALIGNMENT_VERSION,
            promptVersion,
          },
          job: {
            schemaVersion: saved.schemaVersion ?? null,
            alignmentVersion: saved.alignmentVersion ?? null,
            promptVersion: saved.promptVersion ?? null,
          },
          error: `memory_rebuild: cannot resume citation job ${saved.jobId}; incompatible ${incompatible
            .map(([field, current]) => `${field} ${saved[field] ?? 'unknown'} != ${current}`).join(', ')}`,
        };
      }
      const initial = await readPlans(sessionId, saved.checkpoint);
      const resumedAt = now();
      const providerChanged = (saved.providerName != null && saved.providerName !== providerName)
        || (saved.model != null && saved.model !== model);
      const job = {
        ...saved, shadowRoot: shadowRoot(sessionId), workRoot: path.join(jobRoot(sessionId), saved.jobId), cancelRequested: false, error: null, failure: null,
        providerName, model,
        originProvider: saved.originProvider ?? saved.providerName ?? null,
        originModel: saved.originModel ?? saved.model ?? null,
        mixedProviders: saved.mixedProviders === true || providerChanged,
        lastResumedWith: { provider: providerName, model, at: resumedAt },
      };
      resetCounts(job);
      job.completedFolds = 0;
      for (let i = 0; i < initial.plans.length; i++) {
        if (i > 0) await yieldToHost();
        const plan = identifyCitationPlan(initial.plans[i]);
        const staged = readStaged(job, plan, foldKey(job, plan, initial.previous).cacheKey);
        if (!staged) break;
        countProjection(job, plan, staged.projection);
        job.completedFolds++;
        initial.previous = staged.projection;
        initial.plans[i] = null;
      }
      if (job.completedFolds === initial.plans.length) {
        initial.events = null;
        initial.chunks = null;
        initial.previous = null;
      }
      return launch(job, initial);
    }
    const initial = await readPlans(sessionId);
    if (initial.plans.length === 0) return { status: 'failed', sessionId, mode: 'citation-shadow', error: 'no-completed-folds' };
    const newJobId = `citation-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const job = {
      jobId: newJobId, sessionId, status: 'queued', engine: 'host-ctx.llm', providerName, model,
      checkpoint: initial.checkpoint, totalFolds: initial.plans.length, completedFolds: 0,
      acceptedUnits: 0, invalidReferences: 0, createdAt: now(), updatedAt: now(),
      schemaVersion: SENTENCE_CITATION_SCHEMA_VERSION,
      alignmentVersion: CITATION_ALIGNMENT_VERSION,
      promptVersion,
      review: emptyReview(),
      shadowRoot: shadowRoot(sessionId), workRoot: path.join(jobRoot(sessionId), newJobId), cancelRequested: false,
    };
    return launch(job, initial);
  }

  return {
    async probe(sessionId, { foldId = null, snapshotPath = null, promptOverride = null, signal: callerSignal = null, timeoutMs = null } = {}) {
      sessionId = String(sessionId);
      if (allowedSessionIds && !allowedSessionIds.has(sessionId)) return { status: 'not-authorized', sessionId };
      const budgetMs = timeoutMs ?? probeTimeoutMs;
      if (!Number.isInteger(budgetMs) || budgetMs <= 0) {
        return { status: 'failed', sessionId, mode: 'citation-shadow', writes: 0, error: `memory_rebuild: invalid probeTimeoutMs ${String(budgetMs)}` };
      }
      if (pendingStarts.has(sessionId) || [...activeJobs.values()].some(job => job.sessionId === sessionId && ACTIVE_STATES.has(job.status))) {
        return {
          status: 'failed', sessionId, mode: 'citation-shadow', foldId, writes: 0, code: 'rebuild-in-progress',
          error: 'memory_rebuild: probe refused while a rebuild is active for this session (rebuild-in-progress)',
        };
      }
      if (activeReads.has(sessionId)) return { ...busyRead(sessionId), foldId };
      const timeoutController = new AbortController();
      const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutController.signal]) : timeoutController.signal;
      const timer = setTimeout(() => {
        timeoutController.abort(new Error(`memory_rebuild: probe timed out after ${budgetMs}ms (probeTimeoutMs)`));
      }, budgetMs);
      timer.unref?.();
      let activeFoldId = foldId;
      activeReads.set(sessionId, 'probe');
      try {
        signal.throwIfAborted();
        const selection = await selectProbePlan(sessionId, foldId, snapshotPath, signal);
        if (selection.error) {
          return {
            status: 'failed', sessionId, mode: 'citation-shadow', writes: 0, error: selection.error,
            ...(selection.error === 'fold-not-found' ? { foldId: selection.foldId } : {}),
          };
        }
        const plan = selection.plan;
        activeFoldId = plan.foldId;
        const generated = await prepareFold(sessionId, selection.events, selection.chunks, plan.foldId, plan, promptOverride, { signal });
        signal.throwIfAborted();
        const projection = generated.projection;
        const review = projection.review;
        return {
          status: review.required ? REVIEWED_STATUS : 'complete', sessionId, mode: 'citation-shadow',
          engine: 'host-ctx.llm', provider: providerName, model, foldId: plan.foldId, writes: 0,
          maxAttempts, probeTimeoutMs: budgetMs,
          acceptedUnits: projection.units.length, invalidReferences: projection.errors.length,
          topics: projection.stats.topics, scopeOnlyEvidenceUnits: 0,
          rejectedUnits: projection.stats.rejectedUnits, incompleteReferences: projection.stats.incompleteReferences,
          unreferencedBlocks: projection.stats.unreferencedBlocks,
          multiTurn: projection.stats.multiTurn, multiTurnCandidates: projection.stats.multiTurnCandidates,
          coverageIncomplete: projection.stats.coverageIncomplete, reviewUnits: projection.stats.reviewUnits,
          reviewReasons: review.reasons, coverage: projection.coverage,
          warnings: review.warnings ?? [], warningCount: (review.warnings ?? []).length,
          alignmentVersion: CITATION_ALIGNMENT_VERSION, promptVersion,
          errors: projection.errors,
          responseText: generated.responseText, summaryText: generated.text, materializedText: generated.text,
          turnMappings: 0, usage: generated.response?.usage ?? null,
          maxTokens, finishReason: generated.response?.finishReason ?? null,
          ...(snapshotPath ? {
            experiment: { snapshotPath: path.resolve(snapshotPath), promptSha256: sha256(promptOverride ?? '') },
            projection: {
              units: projection.units,
              topics: (projection.topics?.length ? projection.topics : projection.backgrounds).map(topic => ({
                slot: topic.slot, topicKey: topic.topicKey ?? topic.backgroundKey,
                text: topic.text, memberCount: topic.memberCount, vector: topic.vector,
              })),
              errors: projection.errors,
            },
          } : {}),
        };
      } catch (error) {
        const attempts = error?.attempts ?? [];
        if (signal.aborted) {
          return {
            status: 'failed', sessionId, mode: 'citation-shadow', foldId: activeFoldId ?? null, writes: 0,
            error: String(signal.reason?.message ?? signal.reason ?? error?.message ?? error),
            aborted: true, timeout: timeoutController.signal.aborted, budgetMs, probeTimeoutMs: budgetMs, maxAttempts, attempts,
          };
        }
        const truncation = attempts.map(attempt => attempt.error).find(value => citationTruncationFailure(value));
        const reported = incompleteCitationError(activeFoldId, truncation)
          ?? rebuildCitationFailure(activeFoldId, String(error?.message ?? error).replace(/^citation fold: invalid summary for [^:]+: /, ''));
        return {
          status: 'failed', sessionId, mode: 'citation-shadow', foldId: activeFoldId, writes: 0,
          error: reported,
          acceptedUnits: attempts.at(-1)?.acceptedUnits ?? 0,
          invalidReferences: attempts.at(-1)?.invalidReferences ?? 0,
          incompleteReferences: 0, unreferencedBlocks: 0, topics: attempts.at(-1)?.backgrounds ?? 0,
          attempts, maxAttempts, probeTimeoutMs: budgetMs,
          ...(error?.forgottenMapping ? { forgottenMapping: error.forgottenMapping } : {}),
        };
      } finally {
        clearTimeout(timer);
        activeReads.delete(sessionId);
      }
    },
    async start(sessionId, options = {}) {
      sessionId = String(sessionId);
      if (allowedSessionIds && !allowedSessionIds.has(sessionId)) return { status: 'not-authorized', sessionId };
      for (const job of activeJobs.values()) if (job.sessionId === sessionId && ACTIVE_STATES.has(job.status)) return publicState(job);
      if (activeReads.has(sessionId)) return busyRead(sessionId);
      // Reserve the session before readSession awaits. Otherwise two concurrent
      // callers can each have an entire decoded log in memory before launch.
      if (pendingStarts.has(sessionId)) return pendingStarts.get(sessionId);
      const pending = Promise.resolve().then(() => beginStart(sessionId, options));
      pendingStarts.set(sessionId, pending);
      try { return await pending; }
      finally { pendingStarts.delete(sessionId); }
    },
    /** Add folds for compaction summaries that citation state lacks, from the stored summary text. */
    async catchup(sessionId) {
      sessionId = String(sessionId);
      if (allowedSessionIds && !allowedSessionIds.has(sessionId)) return { status: 'not-authorized', sessionId };
      const root = shadowRoot(sessionId);
      const refused = (error, hint) => ({ status: 'failed', sessionId, mode: 'citation-shadow', providerCalls: 0, writes: 0, error, hint });
      if (pendingStarts.has(sessionId) || [...activeJobs.values()].some(job => job.sessionId === sessionId && ACTIVE_STATES.has(job.status))) {
        return refused('rebuild-in-progress', 'memory_rebuild: a rebuild job is running for this session and its result replaces the whole state; run catchup after it finishes.');
      }
      if (activeReads.has(sessionId)) {
        const busy = busyRead(sessionId);
        return refused(busy.code, busy.error);
      }
      if (!fs.existsSync(path.join(root, 'state.json'))) {
        return refused('no-citation-state', 'memory_rebuild: catchup only adds folds to an existing citation state; start a rebuild first.');
      }
      activeReads.set(sessionId, 'catchup');
      try {
        const before = readCitationShadow(root, { expectedSessionId: sessionId, expectedEmbedding: embedding });
        const present = new Set(before.folds.map(fold => fold.foldId));
        const snapshot = snapshotEvents(await sessionQuery.readSession(sessionId));
        const report = {
          sessionId, mode: 'citation-shadow', providerCalls: 0,
          markers: 0, foldsBefore: before.folds.length,
          filled: [], failed: [], skipped: [],
        };
        for (const { marker, foldId, range, plan } of listCitationFoldMarkers({ sessionId, events: snapshot.events, presenceOnly: true })) {
          report.markers += 1;
          const seq = Number(marker.seq);
          if (present.has(foldId)) { report.skipped.push({ foldId, seq, reason: 'already-present' }); continue; }
          if (!range) { report.skipped.push({ foldId, seq, reason: 'no-range' }); continue; }
          if (!plan) { report.skipped.push({ foldId, seq, reason: 'no-raw-text' }); continue; }
          if (!citationSummaryText(marker?.data?.summary).trim()) { report.skipped.push({ foldId, seq, reason: 'empty-summary' }); continue; }
          try {
            const observed = await observeCitationFoldSummary({
              root, sessionId, foldId, summaryBlocks: marker.data.summary, events: snapshot.events,
              // The same checkpoint and cutoff the observer writes during a live compaction.
              from: range.from, to: range.to, checkpoint: range.to + 1, availableCutoff: range.to,
              embedder, embedding,
            });
            present.add(foldId);
            report.filled.push({
              foldId, seq, from: range.from, to: range.to,
              status: observed.status, units: observed.acceptedUnits, invalidReferences: observed.invalidReferences,
            });
          } catch (error) {
            report.failed.push({ foldId, seq, from: range.from, to: range.to, error: String(error?.message ?? error) });
          }
        }
        const after = readCitationShadow(root, { expectedSessionId: sessionId, expectedEmbedding: embedding });
        report.foldsAfter = after.folds.length;
        report.checkpoint = after.checkpoint;
        report.status = report.failed.length > 0 ? (report.filled.length > 0 ? 'partial' : 'failed')
          : report.filled.length > 0 ? 'complete' : 'nothing-to-do';
        return report;
      } finally {
        activeReads.delete(sessionId);
      }
    },
    async status(sessionId, jobId = null) {
      sessionId = String(sessionId);
      const candidate = jobId ? activeJobs.get(jobId) : [...activeJobs.values()].find(job => job.sessionId === sessionId && ACTIVE_STATES.has(job.status));
      const memory = candidate?.sessionId === sessionId ? candidate : null;
      const saved = memory ?? (jobId ? readJob(path.join(jobRoot(sessionId), String(jobId), 'job.json')) : latestJob(shadowRoot(sessionId), sessionId));
      if (!saved || saved.sessionId !== sessionId) return { status: 'none', sessionId };
      if (!memory && ACTIVE_STATES.has(saved.status)) {
        saved.status = 'interrupted'; saved.updatedAt = now();
        atomicJson(path.join(jobRoot(sessionId), saved.jobId, 'job.json'), saved);
      }
      return publicState(saved);
    },
    async cancel(sessionId, jobId = null) {
      sessionId = String(sessionId);
      const candidate = jobId ? activeJobs.get(jobId) : [...activeJobs.values()].find(job => job.sessionId === sessionId && ACTIVE_STATES.has(job.status));
      const job = candidate?.sessionId === sessionId ? candidate : null;
      if (!job) return { status: 'not-running', sessionId };
      job.cancelRequested = true; job.status = 'cancelling'; job.updatedAt = now(); persist(job);
      return publicState(job);
    },
    async wait(jobId) {
      const job = activeJobs.get(jobId);
      if (job?.promise) await job.promise;
      return publicState(job);
    },
  };
}
