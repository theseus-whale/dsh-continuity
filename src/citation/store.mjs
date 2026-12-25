import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { acquireLock } from '../fullseed/storage.mjs';
import { atomicWriteJson } from './atomic-file.mjs';

export const CITATION_SHADOW_FORMAT = 'citation-shadow/v2';
export const CITATION_SHADOW_LEGACY_FORMAT = 'citation-shadow/v1';
const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
const stateFile = root => path.join(root, 'state.json');

function emptyPayload({ sessionId, embedding, checkpoint = 0 }) {
  return {
    formatVersion: CITATION_SHADOW_FORMAT,
    sessionId: String(sessionId),
    embedding: { ...embedding },
    checkpoint: Number(checkpoint),
    folds: [],
    updatedAt: new Date().toISOString(),
  };
}

function envelope(payload) {
  return { formatVersion: CITATION_SHADOW_FORMAT, payloadSha256: sha256(JSON.stringify(payload)), payload };
}

const atomicWrite = atomicWriteJson;

function normalizeTopic(background) {
  return {
    slot: Number(background.slot),
    topicKey: background.topicKey ?? background.backgroundKey,
    text: background.text,
    memberCount: background.memberCount,
    ...(background.activeMemberCount !== undefined ? { activeMemberCount: background.activeMemberCount } : {}),
    ...(background.forgotten !== undefined ? { forgotten: background.forgotten } : {}),
    ...(background.forget !== undefined ? { forget: background.forget } : {}),
    ...(background.vector !== undefined ? { vector: background.vector } : {}),
  };
}

function normalizeUnit(unit) {
  const { backgroundSlot, backgroundKey, ...rest } = unit;
  return {
    ...rest,
    topicSlot: unit.topicSlot ?? backgroundSlot,
    topicKey: unit.topicKey ?? backgroundKey,
  };
}

export function normalizeCitationPayload(payload) {
  if (![CITATION_SHADOW_FORMAT, CITATION_SHADOW_LEGACY_FORMAT].includes(payload?.formatVersion)) {
    throw new Error('citation shadow: unsupported format');
  }
  const { backgrounds, ...payloadRest } = payload;
  const folds = (payload.folds ?? []).map(fold => {
    const { backgrounds: foldBackgrounds, stats, ...rest } = fold;
    const topics = (foldBackgrounds ?? fold.topics ?? []).map(normalizeTopic);
    const normalizedStats = { ...(stats ?? {}) };
    delete normalizedStats.backgrounds;
    normalizedStats.topics = stats?.topics ?? stats?.backgrounds ?? topics.length;
    return {
      ...rest,
      topics,
      stats: normalizedStats,
      units: (fold.units ?? []).map(normalizeUnit),
    };
  });
  return { ...payloadRest, formatVersion: CITATION_SHADOW_FORMAT, folds };
}

export function validateCitationPayload(payload) {
  if (payload?.formatVersion !== CITATION_SHADOW_FORMAT) throw new Error('citation shadow: unsupported format');
  if (typeof payload.sessionId !== 'string' || !payload.sessionId) throw new Error('citation shadow: sessionId required');
  if (!Number.isInteger(payload.checkpoint) || payload.checkpoint < 0) throw new Error('citation shadow: invalid checkpoint');
  if (!Array.isArray(payload.folds)) throw new Error('citation shadow: folds must be an array');
  const foldIds = new Set();
  const unitIds = new Set();
  for (const fold of payload.folds) {
    if (!fold.foldId || foldIds.has(fold.foldId)) throw new Error('citation shadow: duplicate or missing foldId');
    if (!Number.isInteger(fold.checkpoint) || !Number.isInteger(fold.availableCutoff ?? fold.checkpoint)) {
      throw new Error('citation shadow: invalid fold checkpoint or availability cutoff');
    }
    foldIds.add(fold.foldId);
    if (!/^[0-9a-f]{64}$/.test(fold.summarySha256 ?? '') || !/^[0-9a-f]{64}$/.test(fold.rawSha256 ?? '')) {
      throw new Error('citation shadow: source hashes required');
    }
    if (fold.review !== undefined && fold.review !== null && typeof fold.review?.required !== 'boolean') {
      throw new Error('citation shadow: invalid fold review state');
    }
    if (fold.alignmentVersion !== undefined && fold.alignmentVersion !== null && typeof fold.alignmentVersion !== 'string') {
      throw new Error('citation shadow: invalid alignment version');
    }
    if (!Array.isArray(fold.units) || !Array.isArray(fold.errors)) throw new Error('citation shadow: invalid fold projection');
    if (fold.forgottenTexts !== undefined && (!fold.forgottenTexts || typeof fold.forgottenTexts !== 'object'
      || Array.isArray(fold.forgottenTexts) || Object.entries(fold.forgottenTexts)
        .some(([id, text]) => !id || typeof text !== 'string' || !text.trim()))) {
      throw new Error('citation shadow: invalid forgotten text snapshot');
    }
    const topics = fold.topics ?? [];
    if (!Array.isArray(topics)) throw new Error('citation shadow: invalid topics');
    if (topics.length > 0 && !/^[0-9a-f]{64}$/.test(fold.contextHash ?? '')) {
      throw new Error('citation shadow: topic context hash required');
    }
    for (const topic of topics) {
      if (!Number.isInteger(topic.slot) || !/^[0-9a-f]{64}$/.test(topic.topicKey ?? '')
        || !String(topic.text ?? '').trim() || !Number.isInteger(topic.memberCount) || topic.memberCount < 1) {
        throw new Error('citation shadow: invalid topic handle');
      }
      if (topic.forgotten !== undefined && typeof topic.forgotten !== 'boolean') {
        throw new Error('citation shadow: invalid topic forgotten flag');
      }
      if (topic.forgotten === true && topic.vector !== null) {
        throw new Error('citation shadow: forgotten topic must have a null vector');
      }
      if (topic.vector !== undefined && topic.vector !== null && (!Array.isArray(topic.vector)
        || topic.vector.length !== Number(payload.embedding?.dimensions) || !topic.vector.every(Number.isFinite))) {
        throw new Error('citation shadow: invalid topic vector');
      }
    }
    for (const unit of fold.units) {
      if (!unit.unitId || unitIds.has(unit.unitId)) throw new Error('citation shadow: duplicate or missing unitId');
      unitIds.add(unit.unitId);
      if (!['citation-unit/v1', 'citation-unit/v2', 'citation-unit/v3'].includes(unit.schemaVersion)
        || !unit.text || !Array.isArray(unit.references) || unit.references.length === 0) {
        throw new Error('citation shadow: invalid unit');
      }
      if (unit.alignmentKind !== undefined
        && !['single-turn', 'multi-turn', 'multi-turn-candidate'].includes(unit.alignmentKind)) {
        throw new Error('citation shadow: invalid alignment kind');
      }
      const legacyTopic = unit.schemaVersion === 'citation-unit/v2';
      const sentence = unit.schemaVersion === 'citation-unit/v3';
      if (sentence && (unit.topicText || unit.topicHeader || unit.scopeReferences)) {
        throw new Error('citation shadow: sentence unit cannot contain legacy topic metadata');
      }
      if (legacyTopic && (!unit.topicText || !unit.topicHeader || !['范围', '大致范围'].includes(unit.scopeKind)
        || !Array.isArray(unit.scopeReferences) || unit.scopeReferences.length === 0)) {
        throw new Error('citation shadow: invalid legacy topic unit');
      }
      const expectedEmbedding = legacyTopic ? `${unit.topicText}\n${unit.text}` : unit.text;
      if (unit.embeddingText !== expectedEmbedding) throw new Error('citation shadow: embedding text must exclude references');
      if (legacyTopic && !String(unit.displayText).startsWith(`${unit.topicHeader}\n${unit.text}`)) {
        throw new Error('citation shadow: legacy topic display must contain only its header and evidence unit');
      }
      if (unit.forgotten !== undefined && typeof unit.forgotten !== 'boolean') {
        throw new Error('citation shadow: invalid Fact forgotten flag');
      }
      if (unit.forgotten === true && unit.vector !== null) {
        throw new Error('citation shadow: forgotten Fact must have a null vector');
      }
      if (unit.vector !== undefined && unit.vector !== null) {
        if (!Array.isArray(unit.vector) || unit.vector.length !== Number(payload.embedding?.dimensions)
          || !unit.vector.every(Number.isFinite)) throw new Error('citation shadow: invalid vector');
      }
    }
  }
  return payload;
}

// Keep at most one verified session. A multi-session panel must not pin every
// library. File identity catches same-size replacements even with restored mtime.
let cachedShadow;
function revision(file) {
  const stat = fs.statSync(file, { bigint: true });
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.birthtimeNs].join(':');
}

function freezeTree(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
  if (Array.isArray(value)) {
    for (const child of value) freezeTree(child);
  } else {
    for (const child of Object.values(value)) freezeTree(child);
  }
  Object.freeze(value);
}

function verifiedShadow(file) {
  const before = revision(file);
  if (cachedShadow?.file === file && cachedShadow.revision === before) return cachedShadow.payload;
  cachedShadow = undefined;
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (![CITATION_SHADOW_FORMAT, CITATION_SHADOW_LEGACY_FORMAT].includes(parsed?.formatVersion)
    || sha256(JSON.stringify(parsed.payload)) !== parsed.payloadSha256) {
    throw new Error('citation shadow: state hash mismatch');
  }
  const payload = validateCitationPayload(normalizeCitationPayload(parsed.payload));
  freezeTree(payload);
  if (revision(file) === before) cachedShadow = { file, revision: before, payload };
  return payload;
}

/** The verified snapshot is immutable. Writers must create their own draft. */
export function readCitationShadow(root, { expectedSessionId = null, expectedEmbedding = null } = {}) {
  const payload = verifiedShadow(path.resolve(stateFile(root)));
  if (expectedSessionId !== null && payload.sessionId !== String(expectedSessionId)) throw new Error('citation shadow: session mismatch');
  if (expectedEmbedding && sha256(JSON.stringify(payload.embedding)) !== sha256(JSON.stringify(expectedEmbedding))) {
    throw new Error('citation shadow: embedding identity mismatch');
  }
  return payload;
}

function commitShadow(root, payload) {
  if (cachedShadow?.file === path.resolve(stateFile(root))) cachedShadow = undefined;
  atomicWrite(stateFile(root), envelope(payload));
}

function foldFromProjection({ foldId, from, to, checkpoint, availableCutoff, projection }) {
  const topics = (projection.backgrounds ?? []).map(normalizeTopic);
  const stats = { ...(projection.stats ?? {}) };
  delete stats.backgrounds;
  stats.topics = projection.stats?.topics ?? projection.stats?.backgrounds ?? topics.length;
  return {
    foldId: String(foldId), from, to, checkpoint,
    availableCutoff: availableCutoff ?? checkpoint,
    summarySha256: projection.summarySha256,
    rawSha256: projection.rawSha256,
    topics,
    contextHash: projection.contextHash ?? null,
    previousContextHash: projection.previousContextHash ?? null,
    units: projection.units.map(normalizeUnit),
    errors: projection.errors,
    stats,
    review: projection.review ?? null,
    coverage: projection.coverage ?? null,
    alignmentVersion: projection.alignmentVersion ?? null,
    promptVersion: projection.promptVersion ?? null,
    ...(projection.forgottenExclusions ? { forgottenExclusions: projection.forgottenExclusions } : {}),
    ...(projection.forgottenMappings ? { forgottenMappings: projection.forgottenMappings } : {}),
    ...(projection.forgottenTexts ? { forgottenTexts: projection.forgottenTexts } : {}),
    ...(projection.forgottenEmpty === true ? { forgottenEmpty: true } : {}),
    updatedAt: new Date().toISOString(),
  };
}

/** Serialize one read-modify-write transaction and verify the persisted envelope. */
export async function updateCitationShadow(root, { expectedSessionId, update }) {
  if (typeof update !== 'function') throw new TypeError('citation shadow: update function required');
  fs.mkdirSync(root, { recursive: true });
  const lock = acquireLock(root);
  try {
    const current = readCitationShadow(root, { expectedSessionId });
    const payload = await update(structuredClone(current));
    validateCitationPayload(payload);
    commitShadow(root, payload);
    return readCitationShadow(root, { expectedSessionId });
  } finally {
    lock.release();
  }
}

/** Replace one fold in the independent shadow state; never activates a live index. */
export function writeFoldProjection(root, {
  sessionId,
  foldId,
  from = null,
  to = null,
  checkpoint,
  availableCutoff = null,
  embedding,
  projection,
}) {
  if (!projection || !Array.isArray(projection.units) || !Array.isArray(projection.errors)) {
    throw new TypeError('citation shadow: parsed projection required');
  }
  fs.mkdirSync(root, { recursive: true });
  const lock = acquireLock(root);
  try {
    let payload;
    if (fs.existsSync(stateFile(root))) {
      payload = { ...readCitationShadow(root, { expectedSessionId: sessionId, expectedEmbedding: embedding }) };
    } else {
      payload = emptyPayload({ sessionId, embedding, checkpoint });
    }
    if (!Number.isInteger(checkpoint)) throw new Error('citation shadow: invalid checkpoint');
    const fold = foldFromProjection({ foldId, from, to, checkpoint, availableCutoff, projection });
    validateCitationPayload({ ...payload, folds: [fold] });
    payload.folds = [...payload.folds.filter(item => item.foldId !== fold.foldId), fold]
      .sort((a, b) => Number(a.from ?? 0) - Number(b.from ?? 0) || a.foldId.localeCompare(b.foldId));
    // The fold keeps its own checkpoint; the state checkpoint only moves forward. A rebuild leaves
    // it at the session end of its run, so the first compaction inside the then-uncompacted tail
    // carries a lower checkpoint than the state. Until 5.1.17 that fold was refused ("checkpoint
    // cannot move backwards") and its summary never reached recall.
    payload.checkpoint = Math.max(payload.checkpoint, checkpoint);
    payload.updatedAt = new Date().toISOString();
    validateCitationPayload(payload);
    commitShadow(root, payload);
    return readCitationShadow(root, { expectedSessionId: sessionId, expectedEmbedding: embedding });
  } finally {
    lock.release();
  }
}

/**
 * Evidence that a compaction was, or was not, written as a fold (citation-shadow/fold-observations.jsonl).
 * Diagnosis only: nothing reads it back, and a failed append never reaches the compaction path.
 */
export function appendCitationFoldObservation(root, row) {
  try {
    fs.mkdirSync(root, { recursive: true });
    fs.appendFileSync(path.join(root, 'fold-observations.jsonl'), `${JSON.stringify(row)}\n`, 'utf8');
    return true;
  } catch { return false; }
}

/** Replace a complete rebuild in one validated state write, never fold by fold. */
export function replaceCitationFoldProjections(root, {
  sessionId,
  checkpoint,
  embedding,
  folds,
}) {
  if (!Array.isArray(folds)) throw new TypeError('citation shadow: fold projections required');
  fs.mkdirSync(root, { recursive: true });
  const lock = acquireLock(root);
  try {
    if (fs.existsSync(stateFile(root))) {
      const current = readCitationShadow(root, { expectedSessionId: sessionId, expectedEmbedding: embedding });
      if (!Number.isInteger(checkpoint) || checkpoint < current.checkpoint) {
        throw new Error('citation shadow: checkpoint cannot move backwards');
      }
    } else if (!Number.isInteger(checkpoint) || checkpoint < 0) {
      throw new Error('citation shadow: invalid checkpoint');
    }
    const replacements = folds.map(input => {
      if (!input?.projection || !Array.isArray(input.projection.units) || !Array.isArray(input.projection.errors)) {
        throw new TypeError('citation shadow: parsed projection required');
      }
      return foldFromProjection({ ...input, sessionId, checkpoint });
    }).sort((a, b) => Number(a.from ?? 0) - Number(b.from ?? 0) || a.foldId.localeCompare(b.foldId));
    const payload = emptyPayload({ sessionId, embedding, checkpoint });
    payload.folds = replacements;
    payload.updatedAt = new Date().toISOString();
    validateCitationPayload(payload);
    commitShadow(root, payload);
    return readCitationShadow(root, { expectedSessionId: sessionId, expectedEmbedding: embedding });
  } finally {
    lock.release();
  }
}
