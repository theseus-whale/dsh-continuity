import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicWriteJson } from './atomic-file.mjs';
import {
  CITATION_SHADOW_FORMAT, CITATION_SHADOW_LEGACY_FORMAT,
  normalizeCitationPayload, validateCitationPayload, readCitationShadow,
} from './store.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const envelope = payload => ({ formatVersion: CITATION_SHADOW_FORMAT, payloadSha256: sha256(JSON.stringify(payload)), payload });

function invariants(payload) {
  return {
    folds: payload.folds.length,
    units: payload.folds.reduce((sum, fold) => sum + fold.units.length, 0),
    topics: payload.folds.reduce((sum, fold) => sum + fold.topics.length, 0),
    references: payload.folds.reduce((sum, fold) => sum + fold.units.reduce((count, unit) => count + unit.references.length, 0), 0),
  };
}

export async function migrateCitationShadowFile({ root, statePath = null, backupDir }) {
  const file = statePath ?? path.join(root, 'state.json');
  const originalBytes = fs.readFileSync(file);
  const original = JSON.parse(originalBytes.toString('utf8'));
  if (original.formatVersion === CITATION_SHADOW_FORMAT) {
    readCitationShadow(root, { expectedSessionId: original.payload.sessionId });
    return { status: 'already-v2', statePath: file, hostCalls: 0, liveWrites: 0 };
  }
  if (original.formatVersion !== CITATION_SHADOW_LEGACY_FORMAT) throw new Error('citation migration: unsupported source format');
  if (sha256(JSON.stringify(original.payload)) !== original.payloadSha256) throw new Error('citation migration: source payload hash mismatch');
  if (typeof backupDir !== 'string' || !backupDir.trim()) throw new Error('citation migration: backupDir required');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, 'state-v1.json');
  if (fs.existsSync(backupPath)) throw new Error(`citation migration: backup already exists: ${backupPath}`);
  fs.writeFileSync(backupPath, originalBytes);
  if (sha256(fs.readFileSync(backupPath)) !== sha256(originalBytes)) throw new Error('citation migration: backup verification failed');

  const source = original.payload;
  const payload = validateCitationPayload(normalizeCitationPayload(source));
  const before = invariants(payload);
  try {
    atomicWriteJson(file, envelope(payload));
    const verified = readCitationShadow(root, { expectedSessionId: source.sessionId });
    const after = invariants(verified);
    if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('citation migration: invariant mismatch');
    const result = {
      status: 'migrated', statePath: file, backupPath,
      sourceSha256: sha256(originalBytes), stateSha256: sha256(fs.readFileSync(file)),
      payloadSha256: verified.payloadSha256 ?? envelope(verified).payloadSha256,
      counts: after, hostCalls: 0, liveWrites: 0,
    };
    fs.writeFileSync(path.join(backupDir, 'migration-report.json'), `${JSON.stringify(result, null, 2)}\n`);
    return result;
  } catch (error) {
    fs.writeFileSync(file, originalBytes);
    throw error;
  }
}
