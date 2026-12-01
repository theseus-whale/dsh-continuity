import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { findActiveCitationRebuild } from './rebuild.mjs';
import { updateCitationShadow } from './store.mjs';
import {
  appendForgotten, captureForgotten, newForgottenEntry, restoreForgotten,
} from './forgotten.mjs';

const activeUnits = (fold, topicKey = null) => fold.units.filter(unit => unit.forgotten !== true
  && (topicKey === null || unit.topicKey === topicKey));

function refreshAccounting(fold) {
  const units = fold.units;
  const active = activeUnits(fold);
  fold.stats = {
    ...(fold.stats ?? {}),
    acceptedUnits: units.length,
    activeUnits: active.length,
    forgottenUnits: units.length - active.length,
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
    topic.memberCount = fold.units.filter(unit => unit.topicKey === topic.topicKey).length;
    topic.activeMemberCount = activeUnits(fold, topic.topicKey).length;
  }
}

function mark(target, operation) {
  const changed = target.forgotten !== true || target.vector !== null
    || target.forget?.cause !== operation.cause
    || (operation.cause === 'topic-cascade' && target.forget?.cascadeFromTopicKey !== operation.cascadeFromTopicKey);
  if (!changed) return false;
  target.forgotten = true;
  target.vector = null;
  target.forget = {
    operationId: operation.operationId,
    cause: operation.cause,
    at: operation.at,
    ...(operation.cause === 'topic-cascade' ? { cascadeFromTopicKey: operation.cascadeFromTopicKey } : {}),
  };
  return true;
}

function invalidateBundle(root, foldId, topicKey) {
  const file = path.join(root, 'topic-bundles', foldId, `${topicKey}.json`);
  const existed = fs.existsSync(file);
  fs.rmSync(file, { force: true });
  return { topicKey, status: 'invalidated', existed };
}

/** Soft-forget one Fact or one Topic; raw events and projection text remain intact. */
export async function forgetCitationMemory({
  root, sessionId, targetType, unitId, topicKey, expectedFoldId = null,
  stateUpdater = updateCitationShadow, forgottenAppender = appendForgotten,
}) {
  const kind = String(targetType ?? '').trim();
  if (!['fact', 'topic'].includes(kind)) throw new Error('memory_forget: targetType must be fact or topic');
  const id = String(kind === 'fact' ? unitId : topicKey).trim();
  if (kind === 'fact' && !/^bu-[0-9a-f]{24}$/.test(id)) {
    throw new Error('memory_forget: unitId must be a complete bu-* Fact id');
  }
  if (kind === 'topic' && !/^[0-9a-f]{64}$/.test(id)) {
    throw new Error('memory_forget: topicKey must be a complete 64-character TopicKey');
  }
  if (expectedFoldId !== null && !String(expectedFoldId).trim()) throw new Error('memory_forget: expectedFoldId must not be empty');

  const operationId = `forget-${randomUUID()}`;
  const at = new Date().toISOString();
  let audit = null;
  let forgottenSnapshot;
  let forgottenAttempted = false;
  let committed = false;
  try {
    const verified = await stateUpdater(root, {
      expectedSessionId: sessionId,
      update: async payload => {
        const active = findActiveCitationRebuild(root, sessionId);
        if (active) throw new Error(`memory_forget: citation rebuild ${active.jobId} is ${active.status}; retry after it finishes`);
        const fold = payload.folds.find(candidate => kind === 'fact'
          ? candidate.units.some(unit => unit.unitId === id)
          : candidate.topics.some(topic => topic.topicKey === id));
        if (!fold) throw new Error(`memory_forget: unknown ${kind === 'fact' ? 'Fact' : 'Topic'} ${id}`);
        if (expectedFoldId !== null && fold.foldId !== String(expectedFoldId)) {
          throw new Error(`memory_forget: target belongs to ${fold.foldId}, not expected fold ${expectedFoldId}`);
        }
        const topic = kind === 'fact'
          ? fold.topics.find(candidate => candidate.topicKey === fold.units.find(unit => unit.unitId === id).topicKey)
          : fold.topics.find(candidate => candidate.topicKey === id);
        const factCountBefore = fold.units.length;
        const topicCountBefore = fold.topics.length;
        const activeFactCountBefore = activeUnits(fold).length;
        const activeTopicCountBefore = fold.topics.filter(candidate => candidate.forgotten !== true).length;
        const records = [];
        let changed = false;

        if (kind === 'fact') {
          const unit = fold.units.find(candidate => candidate.unitId === id);
          const operation = { operationId, cause: 'explicit', at };
          if (mark(unit, operation)) {
            changed = true;
            records.push(newForgottenEntry({
              kind: 'fact', foldId: fold.foldId, targetId: id, operationId, cause: 'explicit',
              parentTopicKey: topic?.topicKey, createdAt: at,
            }));
          }
          if (topic && topic.forgotten !== true && activeUnits(fold, topic.topicKey).length === 0) {
            const automatic = { operationId, cause: 'no-active-facts', at };
            if (mark(topic, automatic)) {
              changed = true;
              records.push(newForgottenEntry({ kind: 'topic', foldId: fold.foldId, targetId: topic.topicKey, operationId, cause: 'no-active-facts', createdAt: at }));
            }
          }
        } else {
          if (mark(topic, { operationId, cause: 'explicit', at })) {
            changed = true;
            records.push(newForgottenEntry({ kind: 'topic', foldId: fold.foldId, targetId: id, operationId, cause: 'explicit', createdAt: at }));
          }
          for (const unit of fold.units.filter(candidate => candidate.topicKey === id)) {
            // An earlier explicit Fact intention is stronger than this cascade.
            if (unit.forgotten === true && unit.forget?.cause === 'explicit') continue;
            const cascade = { operationId, cause: 'topic-cascade', cascadeFromTopicKey: id, at };
            if (mark(unit, cascade)) {
              changed = true;
              records.push(newForgottenEntry({
                kind: 'fact', foldId: fold.foldId, targetId: unit.unitId, operationId,
                cause: 'topic-cascade', cascadeFromTopicKey: id, parentTopicKey: id, createdAt: at,
              }));
            }
          }
        }

        if (changed) {
          forgottenSnapshot = captureForgotten(root);
          forgottenAttempted = true;
        }
        const forgotten = forgottenAppender(root, String(sessionId), records);
        if (changed) {
          refreshAccounting(fold);
          fold.updatedAt = at;
          payload.updatedAt = at;
        }
        audit = {
          status: 'ok', schema: 'memory-forget/v1', action: 'forget', operationId,
          forgottenAt: at, sessionId: String(sessionId), foldId: fold.foldId,
          targetType: kind, ...(kind === 'fact' ? { unitId: id, topicKey: topic?.topicKey ?? null } : { topicKey: id }),
          changed,
          factCountBefore, factCountAfter: fold.units.length,
          topicCountBefore, topicCountAfter: fold.topics.length,
          activeFactCountBefore, activeFactCountAfter: activeUnits(fold).length,
          activeTopicCountBefore, activeTopicCountAfter: fold.topics.filter(candidate => candidate.forgotten !== true).length,
          cascadeFactCount: records.filter(entry => entry.cause === 'topic-cascade').length,
          vector: { status: changed ? 'removed' : 'unchanged', embeddingCalls: 0 },
          text: { status: changed ? 'retained-in-state' : 'unchanged', rawHistory: 'unchanged' },
          bm25: { status: changed ? 'filtered-on-next-read' : 'unchanged' },
          bundles: [],
          forgotten: {
            file: 'forgotten.json', schema: 'memory-forgotten/v2', status: changed ? 'recorded' : 'unchanged',
            added: forgotten.added.map(entry => entry.id), duplicates: forgotten.duplicates, textRetained: false,
            rebuild: 'post-generation-host-mapping',
          },
        };
        return payload;
      },
    });
    committed = true;
    const fold = verified.folds.find(candidate => candidate.foldId === audit.foldId);
    const targets = kind === 'fact'
      ? [fold.units.find(unit => unit.unitId === id)]
      : [fold.topics.find(candidate => candidate.topicKey === id), ...fold.units.filter(unit => unit.topicKey === id)];
    if (targets.some(target => !target || target.forgotten !== true || target.vector !== null)) {
      throw new Error('memory_forget: readback verification failed');
    }
    // Cache deletion is a post-commit effect: a failed state transaction must
    // leave the pre-existing bundle byte-identical as well as state + journal.
    if (audit.changed && audit.topicKey) audit.bundles = [invalidateBundle(root, audit.foldId, audit.topicKey)];
    return audit;
  } catch (error) {
    if (forgottenAttempted && !committed && forgottenSnapshot !== undefined) restoreForgotten(root, forgottenSnapshot);
    throw error;
  }
}

export async function forgetCitationShadow({ root, sessionId, targetType, unitId, topicKey, expectedFoldId }) {
  return forgetCitationMemory({ root, sessionId: String(sessionId), targetType, unitId, topicKey, expectedFoldId });
}
