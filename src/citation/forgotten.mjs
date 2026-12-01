import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { atomicWriteFile, atomicWriteJson } from './atomic-file.mjs';

export const FORGOTTEN_SCHEMA_VERSION = 'memory-forgotten/v2';
export const FORGOTTEN_LEGACY_SCHEMA_VERSION = 'memory-forgotten/v1';
const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
const fileFor = root => path.join(root, 'forgotten.json');
const causes = new Set(['explicit', 'topic-cascade', 'no-active-facts', 'legacy-delete']);

function validateEntry(entry, legacy = false) {
  if (!entry || typeof entry.id !== 'string' || !entry.id
    || !['fact', 'topic'].includes(entry.kind)
    || !String(entry.foldId ?? '') || !String(entry.targetId ?? '')
    || typeof entry.createdAt !== 'string' || !entry.createdAt) {
    throw new Error('memory_forget: invalid forgotten entry');
  }
  if (entry.text !== undefined && typeof entry.text !== 'string') throw new Error('memory_forget: forgotten text must be a string');
  if (legacy) return;
  if (!['forget', 'delete', 'restore'].includes(entry.action)
    || typeof entry.operationId !== 'string' || !entry.operationId
    || !causes.has(entry.cause)) {
    throw new Error('memory_forget: invalid forgotten operation');
  }
  if (entry.cause === 'topic-cascade' && !/^[0-9a-f]{64}$/.test(entry.cascadeFromTopicKey ?? '')) {
    throw new Error('memory_forget: cascade source TopicKey required');
  }
}

function validateDocument(document, expectedSessionId) {
  if (![FORGOTTEN_SCHEMA_VERSION, FORGOTTEN_LEGACY_SCHEMA_VERSION].includes(document?.schemaVersion)) {
    throw new Error('memory_forget: invalid forgotten schema');
  }
  if (document.sessionId !== String(expectedSessionId)) throw new Error('memory_forget: forgotten session mismatch');
  if (!Array.isArray(document.entries)) throw new Error('memory_forget: forgotten entries must be an array');
  const ids = new Set();
  const legacy = document.schemaVersion === FORGOTTEN_LEGACY_SCHEMA_VERSION;
  for (const entry of document.entries) {
    validateEntry(entry, legacy);
    if (ids.has(entry.id)) throw new Error('memory_forget: duplicate forgotten id');
    ids.add(entry.id);
  }
  return document;
}

function fromLegacy(entry) {
  return {
    id: entry.id,
    action: 'delete',
    kind: entry.kind,
    foldId: String(entry.foldId),
    targetId: String(entry.targetId),
    operationId: entry.correctionId,
    cause: entry.automaticEmptyTopic ? 'no-active-facts' : 'legacy-delete',
    createdAt: entry.createdAt,
    turnIds: Array.isArray(entry.turnIds) ? [...entry.turnIds] : [],
    text: entry.text,
    legacyPhysicalDelete: true,
    ...(entry.automaticEmptyTopic ? { automaticEmptyTopic: true } : {}),
  };
}

export function readForgotten(root, sessionId) {
  const file = fileFor(root);
  if (!fs.existsSync(file)) {
    return { schemaVersion: FORGOTTEN_SCHEMA_VERSION, sessionId: String(sessionId), updatedAt: null, entries: [] };
  }
  const parsed = validateDocument(JSON.parse(fs.readFileSync(file, 'utf8')), sessionId);
  if (parsed.schemaVersion === FORGOTTEN_SCHEMA_VERSION) return parsed;
  return {
    schemaVersion: FORGOTTEN_SCHEMA_VERSION,
    sessionId: String(sessionId),
    updatedAt: parsed.updatedAt ?? null,
    entries: parsed.entries.map(fromLegacy),
  };
}

const atomicJson = atomicWriteJson;

export function writeForgotten(root, document) {
  const next = { ...document, schemaVersion: FORGOTTEN_SCHEMA_VERSION, sessionId: String(document?.sessionId) };
  validateDocument(next, next.sessionId);
  atomicJson(fileFor(root), next);
  return readForgotten(root, next.sessionId);
}

export function captureForgotten(root) {
  const file = fileFor(root);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

export function restoreForgotten(root, snapshot) {
  if (snapshot === null) fs.rmSync(fileFor(root), { force: true });
  else atomicWriteFile(fileFor(root), snapshot);
}

/** Soft-forget operations intentionally omit text; rebuild hydrates it from the old projection. */
export function newForgottenEntry({
  kind, foldId, targetId, operationId, cause = 'explicit', cascadeFromTopicKey = null,
  parentTopicKey = null, turnIds = [], text, createdAt = new Date().toISOString(),
}) {
  return {
    id: `forgot-${randomUUID()}`,
    action: 'forget',
    kind,
    foldId: String(foldId),
    targetId: String(targetId),
    operationId: String(operationId),
    cause,
    ...(parentTopicKey ? { parentTopicKey: String(parentTopicKey) } : {}),
    ...(cause === 'topic-cascade' ? { cascadeFromTopicKey: String(cascadeFromTopicKey) } : {}),
    createdAt,
    turnIds: [...turnIds],
    ...(text !== undefined ? { text: String(text) } : {}),
  };
}

export function appendForgotten(root, sessionId, records) {
  const current = readForgotten(root, sessionId);
  const identity = entry => JSON.stringify({
    action: entry.action, kind: entry.kind, foldId: entry.foldId, targetId: entry.targetId,
    cause: entry.cause, cascadeFromTopicKey: entry.cascadeFromTopicKey ?? null,
  });
  const known = new Set(current.entries.map(identity));
  const added = [];
  let duplicates = 0;
  for (const entry of records) {
    validateEntry(entry);
    const key = identity(entry);
    if (known.has(key)) { duplicates += 1; continue; }
    known.add(key); added.push(entry);
  }
  if (added.length === 0) return { document: current, added, duplicates, changed: false };
  const document = {
    schemaVersion: FORGOTTEN_SCHEMA_VERSION,
    sessionId: String(sessionId),
    updatedAt: new Date().toISOString(),
    entries: [...current.entries, ...added],
  };
  return { document: writeForgotten(root, document), added, duplicates, changed: true };
}

/** Remove every historical record for the selected intentions, so none can resurface later. */
export function removeForgotten(root, sessionId, intentions) {
  const keys = new Set((Array.isArray(intentions) ? intentions : []).map(entry => JSON.stringify({
    kind: entry.kind, foldId: String(entry.foldId), targetId: String(entry.targetId),
  })));
  const current = readForgotten(root, sessionId);
  if (keys.size === 0) return { document: current, removed: [], removedIds: [], changed: false };
  const removed = current.entries.filter(entry => keys.has(JSON.stringify({
    kind: entry.kind, foldId: String(entry.foldId), targetId: String(entry.targetId),
  })));
  if (removed.length === 0) return { document: current, removed: [], removedIds: [], changed: false };
  const removedIds = new Set(removed.map(entry => entry.id));
  const document = {
    schemaVersion: FORGOTTEN_SCHEMA_VERSION,
    sessionId: String(sessionId),
    updatedAt: new Date().toISOString(),
    entries: current.entries.filter(entry => !removedIds.has(entry.id)),
  };
  return {
    document: writeForgotten(root, document), removed, removedIds: [...removedIds], changed: true,
  };
}

/** Latest operation wins per target; restored targets no longer participate in rebuild mapping. */
export function forgottenForFold(root, sessionId, foldId) {
  const latest = new Map();
  for (const entry of readForgotten(root, sessionId).entries) {
    if (entry.foldId !== String(foldId)) continue;
    latest.set(`${entry.kind}:${entry.targetId}`, entry);
  }
  return [...latest.values()].filter(entry => entry.action !== 'restore');
}

/** Cache identity excludes hydrated text; a new operation id still isolates every changed intention. */
export function forgottenDigest(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const stable = entries.map(entry => {
    const { text, ...identity } = entry;
    return identity;
  });
  return sha256(JSON.stringify(stable));
}

/** Resolve the current content-derived target without losing the original journal identity. */
export function resolveForgottenTarget(entry, state) {
  const fold = state?.folds?.find(candidate => candidate.foldId === entry.foldId);
  const mappings = (fold?.forgottenMappings?.matches ?? [])
    .filter(match => match.matchedForgottenId === entry.id);
  const mapping = mappings.length === 1 ? mappings[0] : null;
  const targetId = entry.kind === 'fact'
    ? mapping?.newUnitId ?? entry.targetId
    : mapping?.newTopicKey ?? entry.targetId;
  const target = entry.kind === 'fact'
    ? fold?.units?.find(unit => unit.unitId === targetId)
    : fold?.topics?.find(topic => topic.topicKey === targetId);
  return { fold, target, targetId };
}

/** Attach projection text only in memory for the post-generation Host mapping call. */
export function hydrateForgotten(entries, state) {
  return (Array.isArray(entries) ? entries : []).map(entry => {
    if (typeof entry.text === 'string' && entry.text.trim()) return entry;
    const { fold, target } = resolveForgottenTarget(entry, state);
    // Empty and partial mappings deliberately have no current target. The fold
    // snapshot keeps their original text available without writing it back to
    // the operation journal or requiring a fake mapping on the next rebuild.
    const text = typeof target?.text === 'string' && target.text.trim()
      ? target.text : fold?.forgottenTexts?.[entry.id] ?? '';
    return { ...entry, text: String(text) };
  });
}
