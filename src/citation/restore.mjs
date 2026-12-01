import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { BM25Index } from '../memory/bm25.mjs';
import { findActiveCitationRebuild } from './rebuild.mjs';
import { readCitationShadow, updateCitationShadow } from './store.mjs';
import {
  captureForgotten, hydrateForgotten, readForgotten, removeForgotten,
  resolveForgottenTarget, restoreForgotten,
} from './forgotten.mjs';

const identityOf = entry => `${entry.kind}:${entry.foldId}:${entry.targetId}`;
const targetIdOf = (kind, target) => kind === 'fact' ? target.unitId : target.topicKey;

function latestOperations(document) {
  const latest = new Map();
  for (const entry of document.entries) latest.set(identityOf(entry), entry);
  return latest;
}

function validateVector(vector, dimensions) {
  if (!Array.isArray(vector) || vector.length !== dimensions || !vector.every(Number.isFinite)) {
    throw new Error(`memory_restore: embedder must return ${dimensions} finite dimensions`);
  }
  return vector;
}

function refreshAccounting(fold) {
  const units = fold.units;
  fold.stats = {
    ...(fold.stats ?? {}),
    acceptedUnits: units.length,
    activeUnits: units.filter(unit => unit.forgotten !== true).length,
    forgottenUnits: units.filter(unit => unit.forgotten === true).length,
    references: units.reduce((count, unit) => count + unit.references.length, 0),
    bodyCharacters: units.reduce((count, unit) => count + unit.text.length, 0),
    multiTurn: units.filter(unit => unit.alignmentKind === 'multi-turn').length,
    multiTurnCandidates: units.filter(unit => unit.alignmentKind === 'multi-turn-candidate').length,
    reviewUnits: units.filter(unit => unit.reviewFlag).length,
    topics: fold.topics.length,
    activeTopics: fold.topics.filter(topic => topic.forgotten !== true).length,
    forgottenTopics: fold.topics.filter(topic => topic.forgotten === true).length,
  };
  for (const topic of fold.topics) {
    const members = units.filter(unit => unit.topicKey === topic.topicKey);
    topic.memberCount = members.length;
    topic.activeMemberCount = members.filter(unit => unit.forgotten !== true).length;
  }
}

function intentionForTarget({ fold, kind, target, journal, latest, required = true }) {
  const id = targetIdOf(kind, target);
  const matches = (fold.forgottenMappings?.matches ?? []).filter(match => (
    kind === 'fact' ? match.newUnitId === id : match.newTopicKey === id
  ));
  if (matches.length > 1) throw new Error(`memory_restore: multiple forgotten intentions claim ${id}`);
  if (matches.length === 1) {
    const original = journal.entries.find(entry => entry.id === matches[0].matchedForgottenId);
    if (original && latest.get(identityOf(original))?.id === original.id && original.action === 'forget') return original;
  }
  const direct = latest.get(`${kind}:${fold.foldId}:${id}`);
  if (direct?.action === 'forget' && direct.legacyPhysicalDelete !== true) return direct;
  if (required) throw new Error(`memory_restore: no active forgotten intention resolves to ${id}`);
  return null;
}

/** Rank only currently restorable forgotten targets and expose exactly one candidate. */
export function searchForgottenMemory({ root, sessionId, query }) {
  const text = String(query ?? '').trim();
  if (!text) throw new Error('memory_restore: query is required for search');
  if (text.length > 4000) throw new Error('memory_restore: query exceeds 4000 chars');
  const state = readCitationShadow(root, { expectedSessionId: sessionId });
  const journal = readForgotten(root, sessionId);
  const latest = latestOperations(journal);
  const active = [...latest.values()].filter(entry => entry.action === 'forget' && entry.legacyPhysicalDelete !== true);
  const candidates = [];
  let unavailableCount = 0;
  for (const entry of active) {
    const { fold, target, targetId } = resolveForgottenTarget(entry, state);
    if (!fold || !target || target.forgotten !== true) { unavailableCount += 1; continue; }
    const hydrated = hydrateForgotten([entry], state)[0];
    if (!hydrated.text.trim()) { unavailableCount += 1; continue; }
    const parentTopic = entry.kind === 'fact'
      ? fold.topics.find(topic => topic.topicKey === target.topicKey)
      : null;
    candidates.push({
      entry, fold, target, targetId, parentTopic, text: hydrated.text,
    });
  }
  if (candidates.length === 0) {
    return {
      status: 'no-selection', schema: 'memory-restore-search/v1', query: text,
      activeForgottenCount: active.length, unavailableCount, candidate: null,
    };
  }
  const index = new BM25Index().build(candidates.map(candidate => ({
    turn: candidate.entry.id,
    seqStart: candidate.fold.from ?? 0,
    seqEnd: candidate.fold.to ?? 0,
    text: `${candidate.text}\n${candidate.entry.kind}\n${candidate.entry.foldId}\n${candidate.entry.targetId}`,
  })));
  const hits = index.search(text, { topK: candidates.length })
    .sort((left, right) => right.score - left.score || right.coverage - left.coverage
      || left.turn.localeCompare(right.turn));
  if (hits.length === 0) {
    return {
      status: 'no-selection', schema: 'memory-restore-search/v1', query: text,
      activeForgottenCount: active.length, unavailableCount, candidate: null,
    };
  }
  const best = candidates.find(candidate => candidate.entry.id === hits[0].turn);
  const candidate = {
    forgottenId: best.entry.id,
    targetType: best.entry.kind,
    foldId: best.entry.foldId,
    originalTargetId: best.entry.targetId,
    ...(best.entry.kind === 'fact'
      ? { unitId: best.targetId, topicKey: best.parentTopic?.topicKey ?? null }
      : { topicKey: best.targetId, memberCount: best.fold.units.filter(unit => unit.topicKey === best.targetId).length }),
    text: best.text,
    cause: best.entry.cause,
    forgottenAt: best.entry.createdAt,
    score: hits[0].score,
    lexicalCoverage: hits[0].coverage,
  };
  return {
    status: 'ok', schema: 'memory-restore-search/v1', query: text,
    activeForgottenCount: active.length, unavailableCount, candidate,
    next: { action: 'restore', forgottenId: candidate.forgottenId },
  };
}

function invalidateBundle(root, foldId, topicKey) {
  const file = path.join(root, 'topic-bundles', foldId, `${topicKey}.json`);
  const existed = fs.existsSync(file);
  fs.rmSync(file, { force: true });
  return { topicKey, status: 'invalidated', existed };
}

/** Restore a confirmed search candidate, remove its journal history and recompute vectors. */
export async function restoreCitationMemory({
  root, sessionId, forgottenId, embedder,
  stateUpdater = updateCitationShadow, forgottenRemover = removeForgotten,
}) {
  const id = String(forgottenId ?? '').trim();
  if (!id) throw new Error('memory_restore: forgottenId is required for restore');
  if (typeof embedder !== 'function') throw new Error('memory_restore: citation embedder required');

  const operationId = `restore-${randomUUID()}`;
  const at = new Date().toISOString();
  let audit = null;
  let restoredTargets = [];
  let affectedTopicKeys = [];
  let forgottenSnapshot;
  let forgottenAttempted = false;
  let committed = false;
  try {
    const verified = await stateUpdater(root, {
      expectedSessionId: sessionId,
      update: async payload => {
        const active = findActiveCitationRebuild(root, sessionId);
        if (active) throw new Error(`memory_restore: citation rebuild ${active.jobId} is ${active.status}; retry after it finishes`);
        const journal = readForgotten(root, sessionId);
        const entry = journal.entries.find(candidate => candidate.id === id);
        if (!entry || entry.action !== 'forget' || entry.legacyPhysicalDelete === true) {
          throw new Error(`memory_restore: unknown or non-restorable forgottenId ${id}`);
        }
        const latest = latestOperations(journal);
        if (latest.get(identityOf(entry))?.id !== entry.id) {
          throw new Error('memory_restore: stale candidate; search again before restoring');
        }
        const resolved = resolveForgottenTarget(entry, payload);
        if (!resolved.fold || !resolved.target || resolved.target.forgotten !== true) {
          throw new Error('memory_restore: candidate has no currently forgotten projection equivalent; search again');
        }
        const { fold } = resolved;
        const parentTopic = entry.kind === 'fact'
          ? fold.topics.find(topic => topic.topicKey === resolved.target.topicKey)
          : resolved.target;
        if (!parentTopic) throw new Error('memory_restore: the selected Fact has no parent Topic');
        const targets = entry.kind === 'fact'
          ? [{ kind: 'fact', target: resolved.target }, { kind: 'topic', target: parentTopic }]
          : [
              { kind: 'topic', target: resolved.target },
              ...fold.units.filter(unit => unit.topicKey === resolved.targetId)
                .map(unit => ({ kind: 'fact', target: unit })),
            ];
        const forgottenTargets = targets.filter(item => item.target.forgotten === true);
        // Content-derived ids can all change while the Host maps only part of a
        // forgotten Topic. Keep the original parent linkage so restore removes
        // the whole selected intention scope instead of resurrecting it later.
        const intentions = [entry];
        const addIntention = candidate => { if (candidate) intentions.push(candidate); };
        const directIntention = (kind, targetId) => {
          const candidate = latest.get(`${kind}:${fold.foldId}:${targetId}`);
          return candidate?.action === 'forget' && candidate.legacyPhysicalDelete !== true ? candidate : null;
        };
        if (entry.kind === 'fact') {
          addIntention(intentionForTarget({
            fold, kind: 'topic', target: parentTopic, journal, latest, required: false,
          }));
          const oldParentIntention = directIntention('topic', entry.parentTopicKey);
          const oldParentCurrent = oldParentIntention ? resolveForgottenTarget(oldParentIntention, payload) : null;
          if (oldParentIntention && (!oldParentCurrent?.target || oldParentCurrent.targetId === parentTopic.topicKey)) {
            addIntention(oldParentIntention);
          }
          if (parentTopic.forgotten === true && !intentions.some(candidate => candidate.kind === 'topic')) {
            throw new Error(`memory_restore: no active forgotten intention resolves to ${parentTopic.topicKey}`);
          }
        } else {
          for (const item of targets.filter(item => item.kind === 'fact')) {
            addIntention(intentionForTarget({
              fold, kind: 'fact', target: item.target, journal, latest, required: false,
            }));
          }
          for (const candidate of latest.values()) {
            if (candidate.action !== 'forget' || candidate.legacyPhysicalDelete === true
              || candidate.kind !== 'fact' || candidate.foldId !== fold.foldId) continue;
            if (candidate.parentTopicKey !== entry.targetId && candidate.cascadeFromTopicKey !== entry.targetId) continue;
            const current = resolveForgottenTarget(candidate, payload);
            if (current.target && (current.fold?.foldId !== fold.foldId || current.target.topicKey !== resolved.targetId)) continue;
            addIntention(candidate);
          }
        }
        const uniqueIntentions = [...new Map(intentions.map(item => [item.id, item])).values()];
        const dimensions = Number(payload.embedding?.dimensions);
        let embeddingCalls = 0;
        for (const item of forgottenTargets) {
          const vector = validateVector(await embedder(item.target.embeddingText ?? item.target.text, 'document'), dimensions);
          embeddingCalls += 1;
          item.target.vector = vector;
          item.target.forgotten = false;
          delete item.target.forget;
        }

        forgottenSnapshot = captureForgotten(root);
        forgottenAttempted = true;
        const removed = forgottenRemover(root, String(sessionId), uniqueIntentions);
        if (!removed.changed) throw new Error('memory_restore: forgotten journal removal failed');
        const removedIds = new Set(removed.removedIds);
        if (fold.forgottenTexts) {
          for (const removedId of removedIds) delete fold.forgottenTexts[removedId];
          if (Object.keys(fold.forgottenTexts).length === 0) delete fold.forgottenTexts;
        }
        if (fold.forgottenMappings) {
          fold.forgottenMappings = {
            ...fold.forgottenMappings,
            forgottenIds: (fold.forgottenMappings.forgottenIds ?? []).filter(item => !removedIds.has(item)),
            matches: (fold.forgottenMappings.matches ?? []).filter(match => !removedIds.has(match.matchedForgottenId)),
          };
          if (fold.forgottenMappings.forgottenIds.length === 0 && fold.forgottenMappings.matches.length === 0) {
            delete fold.forgottenMappings;
          }
        }
        refreshAccounting(fold);
        fold.updatedAt = at;
        payload.updatedAt = at;

        restoredTargets = forgottenTargets.map(item => ({ kind: item.kind, id: targetIdOf(item.kind, item.target) }));
        affectedTopicKeys = [...new Set(forgottenTargets.map(item => (
          item.kind === 'topic' ? item.target.topicKey : item.target.topicKey
        )))];
        audit = {
          status: 'ok', schema: 'memory-restore/v1', action: 'restore', operationId,
          restoredAt: at, sessionId: String(sessionId), foldId: fold.foldId,
          targetType: entry.kind, forgottenId: entry.id,
          ...(entry.kind === 'fact'
            ? { unitId: resolved.targetId, topicKey: parentTopic.topicKey }
            : { topicKey: resolved.targetId }),
          changed: true,
          restoredFactCount: restoredTargets.filter(item => item.kind === 'fact').length,
          restoredTopicCount: restoredTargets.filter(item => item.kind === 'topic').length,
          activeFactCount: fold.stats.activeUnits,
          activeTopicCount: fold.stats.activeTopics,
          vector: { status: 'updated', embeddingCalls, dimensions },
          text: { status: 'retained-in-state', rawHistory: 'unchanged' },
          bm25: { status: 'rebuilt-on-next-read' },
          bundles: [],
          forgotten: {
            file: 'forgotten.json', schema: 'memory-forgotten/v2', status: 'removed',
            removedIds: [...removedIds], rebuild: 'removed-intentions-are-not-mapped',
          },
        };
        return payload;
      },
    });
    committed = true;
    for (const item of restoredTargets) {
      const persisted = verified.folds.flatMap(fold => item.kind === 'fact' ? fold.units : fold.topics)
        .find(target => targetIdOf(item.kind, target) === item.id);
      if (!persisted || persisted.forgotten !== false || !Array.isArray(persisted.vector)) {
        throw new Error('memory_restore: readback verification failed');
      }
    }
    audit.bundles = affectedTopicKeys.map(topicKey => invalidateBundle(root, audit.foldId, topicKey));
    return audit;
  } catch (error) {
    if (forgottenAttempted && !committed && forgottenSnapshot !== undefined) restoreForgotten(root, forgottenSnapshot);
    throw error;
  }
}

export async function restoreCitationShadow({ root, sessionId, forgottenId, embedder }) {
  return restoreCitationMemory({ root, sessionId: String(sessionId), forgottenId, embedder });
}
