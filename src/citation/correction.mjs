import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { alignUnitsToRawTurnsV2 } from './alignment-v2.mjs';
import { buildCitationRangePlan } from './fold.mjs';
import { findActiveCitationRebuild } from './rebuild.mjs';
import { readCitationShadow, updateCitationShadow } from './store.mjs';

const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
const referenceKey = reference => `${reference.turnId}:${reference.seqStart}:${reference.seqEnd}`;
const sameReferences = (left, right) => {
  const a = left.map(referenceKey).sort();
  const b = right.map(referenceKey).sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
};

function validateVector(vector, dimensions) {
  if (!Array.isArray(vector) || vector.length !== dimensions || !vector.every(Number.isFinite)) {
    throw new Error(`memory_correction: embedder must return ${dimensions} finite dimensions`);
  }
  return vector;
}

function refreshFoldAccounting(fold) {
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
  if (fold.review || fold.stats.reviewUnits > 0) {
    const reasons = new Set(fold.review?.reasons ?? []);
    if (fold.stats.reviewUnits > 0) reasons.add('alignment-review');
    else reasons.delete('alignment-review');
    fold.review = {
      ...(fold.review ?? {}),
      required: reasons.size > 0,
      reasons: [...reasons],
      reviewUnits: fold.stats.reviewUnits,
    };
  }
}

/** Correct exactly one active Fact in place; raw history and Topic identity stay immutable. */
export async function correctCitationFact({
  root, sessionId, unitId, text, turnIds, events, embedder,
  aligner = alignUnitsToRawTurnsV2,
}) {
  const id = String(unitId ?? '').trim();
  if (!/^bu-[0-9a-f]{24}$/.test(id)) throw new Error('memory_correction: unitId must be a complete bu-* Fact id');
  const cleanText = String(text ?? '').trim();
  if (!cleanText) throw new Error('memory_correction: text must not be empty');
  if (cleanText.length > 4000) throw new Error('memory_correction: text exceeds 4000 chars');
  if (!Array.isArray(turnIds) || turnIds.length === 0) throw new Error('memory_correction: turnIds must be a non-empty array');
  const declaredTurnIds = [...new Set(turnIds.map(value => String(value ?? '').trim()))];
  if (declaredTurnIds.some(value => !value)) throw new Error('memory_correction: turnIds must not contain empty values');
  if (typeof embedder !== 'function') throw new Error('memory_correction: citation embedder required');
  if (typeof aligner !== 'function') throw new Error('memory_correction: citation aligner required');
  if (!Array.isArray(events)) throw new Error('memory_correction: raw events required');

  let audit = null;
  const verified = await updateCitationShadow(root, {
    expectedSessionId: sessionId,
    update: async payload => {
      const active = findActiveCitationRebuild(root, sessionId);
      if (active) throw new Error(`memory_correction: citation rebuild ${active.jobId} is ${active.status}; retry after it finishes`);
      const fold = payload.folds.find(candidate => candidate.units.some(unit => unit.unitId === id));
      if (!fold) throw new Error(`memory_correction: unknown Fact ${id}`);
      const unitIndex = fold.units.findIndex(unit => unit.unitId === id);
      const unit = fold.units[unitIndex];
      if (unit.forgotten === true) throw new Error('memory_correction: forgotten Facts cannot be corrected; forgetting is not reversible through this tool');
      if (fold.topics.some(topic => topic.topicKey === unit.topicKey && topic.forgotten === true)) {
        throw new Error('memory_correction: a Fact under a forgotten Topic cannot be corrected');
      }
      const plan = buildCitationRangePlan({
        sessionId: String(sessionId), events, foldId: fold.foldId, from: fold.from, to: fold.to,
      });
      const turnDocs = plan?.turnDocs ?? [];
      const rawById = new Map(turnDocs.map(turn => [turn.turnId, turn]));
      const invalid = declaredTurnIds.filter(turnId => !rawById.has(turnId));
      if (invalid.length > 0) {
        throw new Error(`memory_correction: turnIds are not raw natural turns inside this Fact's fold: ${invalid.join(', ')}`);
      }
      const declaredReferences = declaredTurnIds.map(turnId => {
        const turn = rawById.get(turnId);
        return { turnId, seqStart: turn.seqStart, seqEnd: turn.seqEnd };
      });
      const aligned = await aligner({
        units: [{ unitId: unit.unitId, text: cleanText }], turnDocs, embedder, topK: 5,
      });
      const realigned = aligned?.[0];
      if (!realigned) throw new Error('memory_correction: aligner returned no result');
      const alignedReferences = (realigned.references ?? [realigned.reference]).filter(Boolean)
        .map(reference => ({ turnId: reference.turnId, seqStart: reference.seqStart, seqEnd: reference.seqEnd }));
      if (alignedReferences.length === 0 || alignedReferences.some(reference => !rawById.has(reference.turnId))) {
        throw new Error('memory_correction: aligner returned an invalid raw reference');
      }
      const dimensions = Number(payload.embedding?.dimensions);
      const vector = validateVector(await embedder(cleanText, 'document'), dimensions);
      const referenceAgreement = sameReferences(declaredReferences, alignedReferences);
      const correctedAt = new Date().toISOString();
      const correctionId = `correction-${randomUUID()}`;
      const corrected = {
        ...unit,
        text: cleanText,
        embeddingText: cleanText,
        displayText: cleanText,
        reference: declaredReferences[0],
        references: declaredReferences,
        declaredReferences,
        alignedReferences,
        alignmentKind: realigned.alignmentKind ?? 'single-turn',
        supportScore: realigned.supportScore,
        baselineSupport: realigned.baselineSupport,
        margin: realigned.margin,
        choiceReason: realigned.choiceReason ?? 'highest-constrained-support',
        reviewFlag: Boolean(realigned.reviewFlag) || !referenceAgreement,
        vector,
        correction: {
          id: correctionId,
          at: correctedAt,
          previousTextSha256: sha256(unit.text),
          referenceAgreement,
        },
      };
      delete corrected.candidateReferences;
      delete corrected.clauseDiagnostics;
      if (realigned.alignmentKind !== 'single-turn') {
        if (Array.isArray(realigned.candidateReferences)) corrected.candidateReferences = realigned.candidateReferences;
        if (Array.isArray(realigned.clauseDiagnostics)) corrected.clauseDiagnostics = realigned.clauseDiagnostics;
      }
      fold.units[unitIndex] = corrected;
      refreshFoldAccounting(fold);
      fold.updatedAt = correctedAt;
      payload.updatedAt = correctedAt;
      const bundle = path.join(root, 'topic-bundles', fold.foldId, `${unit.topicKey}.json`);
      const bundleInvalidated = fs.existsSync(bundle);
      fs.rmSync(bundle, { force: true });
      audit = {
        status: 'ok',
        schema: 'memory-correction/v1',
        action: 'correct',
        correctionId,
        correctedAt,
        sessionId: String(sessionId),
        foldId: fold.foldId,
        unitId: unit.unitId,
        topicKey: unit.topicKey,
        topicSlot: unit.topicSlot,
        text: cleanText,
        declaredReferences,
        alignedReferences,
        referenceAgreement,
        reviewFlag: corrected.reviewFlag,
        previousTextSha256: sha256(unit.text),
        versionsRetained: 0,
        factCountBefore: fold.units.length,
        factCountAfter: fold.units.length,
        topicCountBefore: fold.topics.length,
        topicCountAfter: fold.topics.length,
        vector: { status: 'updated', dimensions },
        bm25: { status: 'rebuilt-on-next-read' },
        bundle: { status: 'invalidated', existed: bundleInvalidated },
      };
      return payload;
    },
  });
  const persisted = verified.folds.flatMap(fold => fold.units).find(unit => unit.unitId === id);
  if (!persisted || persisted.text !== cleanText || persisted.correction?.id !== audit.correctionId) {
    throw new Error('memory_correction: readback verification failed');
  }
  return audit;
}

export async function correctCitationShadow({
  root, sessionId, readSession, embedder, unitId, text, turnIds, aligner,
}) {
  if (typeof readSession !== 'function') throw new Error('memory_correction: sessionQuery unavailable for citation mode');
  const snapshot = await readSession(String(sessionId));
  const events = Array.isArray(snapshot?.events) ? snapshot.events : [];
  return correctCitationFact({
    root, sessionId: String(sessionId), unitId, text, turnIds, events, embedder, aligner,
  });
}

export function correctedCitationFact(root, sessionId, unitId) {
  return readCitationShadow(root, { expectedSessionId: sessionId }).folds
    .flatMap(fold => fold.units).find(unit => unit.unitId === unitId) ?? null;
}
