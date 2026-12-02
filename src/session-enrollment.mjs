import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

function overlayFile(home, localConfig) {
  if (typeof localConfig !== 'string' || localConfig.length === 0) return null;
  return path.isAbsolute(localConfig) ? localConfig : path.resolve(home, localConfig);
}

function readOverlay(file, label) {
  if (!file || !fs.existsSync(file)) return { enabled: false, reason: `${label}-missing` };
  const text = fs.readFileSync(file, 'utf8');
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}: local config must be a JSON object`);
  if (value.enabled !== true) return { enabled: false, reason: `${label}-disabled` };
  if (value.autoEnroll === false) return { enabled: false, reason: `${label}-auto-enroll-disabled` };
  if (value.sessionIds !== undefined && !Array.isArray(value.sessionIds)) throw new Error(`${label}: sessionIds must be an array`);
  return {
    enabled: true,
    value,
    sessionIds: [...new Set((value.sessionIds ?? []).map(String).filter(id => id.length > 0))],
  };
}

function atomicWrite(file, text) {
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function writeOverlay(file, value) {
  atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`);
}

function addLiveIds(target, sessionId) {
  if (!target) return;
  if (target.sessionIds instanceof Set) target.sessionIds.add(sessionId);
  else if (Array.isArray(target.sessionIds)) target.sessionIds = [...new Set([...target.sessionIds, sessionId])];
}

function removeLiveIds(target, sessionId) {
  if (!target) return;
  if (target.sessionIds instanceof Set) target.sessionIds.delete(sessionId);
  else if (Array.isArray(target.sessionIds)) target.sessionIds = target.sessionIds.filter(id => String(id) !== sessionId);
}

/**
 * What the two overlays say about one session. File names only, and never another session's id:
 * this feeds the agent-facing memory_settings tool.
 */
export function readSessionAllowlist({ home, turnPingLocalConfig, unifiedFoldLocalConfig, sessionId }) {
  const id = String(sessionId ?? '');
  const inspect = (label, localConfig) => {
    const file = overlayFile(home, localConfig);
    if (!file) return { overlay: label, file: null, status: 'not-configured' };
    const base = { overlay: label, file: path.basename(file) };
    if (!fs.existsSync(file)) return { ...base, status: 'missing' };
    let value;
    try { value = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { return { ...base, status: 'unreadable', error: String(error?.message ?? error) }; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...base, status: 'unreadable', error: `${label}: local config must be a JSON object` };
    if (value.enabled !== true) return { ...base, status: 'disabled' };
    if (value.sessionIds !== undefined && !Array.isArray(value.sessionIds)) return { ...base, status: 'unreadable', error: `${label}: sessionIds must be an array` };
    const ids = [...new Set((value.sessionIds ?? []).map(String).filter(item => item.length > 0))];
    return {
      ...base,
      status: value.autoEnroll === false ? 'enabled-auto-enroll-off' : 'enabled',
      listed: ids.includes(id),
      sessionCount: ids.length,
    };
  };
  return {
    memory: inspect('memory-resonance', turnPingLocalConfig),
    unifiedFold: inspect('unified-fold', unifiedFoldLocalConfig),
  };
}

/**
 * The counterpart of enrollContinuitySession for a session that leaves on its own: the same two
 * overlays, the same atomic pair, only this session's own entry. It never empties a list — an
 * empty memory-resonance sessionIds admits every session — so the last listed session stays.
 */
export function releaseContinuitySession({
  sessionId,
  home,
  turnPingLocalConfig,
  unifiedFoldLocalConfig,
  turnPing = null,
  unifiedFold = null,
  allowedSessions = null,
  overlayWriter = writeOverlay,
}) {
  const id = String(sessionId ?? '').trim();
  if (!id) throw new Error('continuity release: sessionId required');
  const memoryFile = overlayFile(home, turnPingLocalConfig);
  const foldFile = overlayFile(home, unifiedFoldLocalConfig);
  const memory = readOverlay(memoryFile, 'memory-resonance');
  const fold = readOverlay(foldFile, 'unified-fold');
  const listed = [
    ['memory-resonance', memoryFile, memory],
    ['unified-fold', foldFile, fold],
  ].filter(([, file, overlay]) => file && overlay.enabled && overlay.sessionIds.includes(id));
  if (listed.length === 0) return { status: 'not-listed', sessionId: id, changedFiles: [] };
  const last = listed.filter(([, , overlay]) => overlay.sessionIds.length === 1).map(([label]) => label);
  if (last.length > 0) {
    throw new Error(`continuity release refused: this session is the last one in the ${last.join(' and ')} allowlist, and an empty list admits every session; remove it by editing the overlay`);
  }
  const next = listed.map(([, file, overlay]) => [file, {
    ...overlay.value, sessionIds: overlay.sessionIds.filter(item => item !== id),
  }]);
  try {
    for (const [file, value] of next) overlayWriter(file, value);
  } catch (error) {
    const rollbackErrors = [];
    for (const [, file, overlay] of listed) {
      try { atomicWrite(file, `${JSON.stringify(overlay.value, null, 2)}\n`); }
      catch (rollbackError) { rollbackErrors.push(String(rollbackError?.message ?? rollbackError)); }
    }
    throw new Error(`continuity release failed: ${String(error?.message ?? error)}; rollbackErrors=${rollbackErrors.join('|') || 'none'}`);
  }
  removeLiveIds(turnPing, id);
  removeLiveIds(unifiedFold, id);
  if (allowedSessions instanceof Set) allowedSessions.delete(id);
  return {
    status: 'released',
    sessionId: id,
    changedFiles: listed.map(([, file]) => file),
    memoryIds: (memory.enabled ? memory.sessionIds : []).filter(item => item !== id),
    foldIds: (fold.enabled ? fold.sessionIds : []).filter(item => item !== id),
  };
}

export function enrollContinuitySession({
  sessionId,
  home,
  turnPingLocalConfig,
  unifiedFoldLocalConfig,
  turnPing = null,
  unifiedFold = null,
  allowedSessions = null,
  overlayWriter = writeOverlay,
}) {
  const id = String(sessionId ?? '').trim();
  if (!id) throw new Error('continuity auto-enroll: sessionId required');
  const memoryFile = overlayFile(home, turnPingLocalConfig);
  const foldFile = overlayFile(home, unifiedFoldLocalConfig);
  const memory = readOverlay(memoryFile, 'memory-resonance');
  const fold = readOverlay(foldFile, 'unified-fold');
  if (!memory.enabled || !fold.enabled) {
    return {
      status: 'skipped-local-disabled', sessionId: id,
      memory: memory.reason ?? 'enabled', unifiedFold: fold.reason ?? 'enabled',
      changedFiles: [],
    };
  }
  const memoryIds = [...new Set([...memory.sessionIds, id])];
  const foldIds = [...new Set([...fold.sessionIds, id])];
  const memoryChanged = !memory.sessionIds.includes(id);
  const foldChanged = !fold.sessionIds.includes(id);
  const changedFiles = [];
  try {
    if (memoryChanged) {
      overlayWriter(memoryFile, { ...memory.value, sessionIds: memoryIds });
      changedFiles.push(memoryFile);
    }
    if (foldChanged) {
      overlayWriter(foldFile, { ...fold.value, sessionIds: foldIds });
      changedFiles.push(foldFile);
    }
  } catch (error) {
    const rollbackErrors = [];
    if (memoryChanged) {
      try { atomicWrite(memoryFile, `${JSON.stringify(memory.value, null, 2)}\n`); }
      catch (rollbackError) { rollbackErrors.push(String(rollbackError?.message ?? rollbackError)); }
    }
    if (foldChanged) {
      try { atomicWrite(foldFile, `${JSON.stringify(fold.value, null, 2)}\n`); }
      catch (rollbackError) { rollbackErrors.push(String(rollbackError?.message ?? rollbackError)); }
    }
    throw new Error(`continuity auto-enroll failed: ${String(error?.message ?? error)}; rollbackErrors=${rollbackErrors.join('|') || 'none'}`);
  }
  addLiveIds(turnPing, id);
  addLiveIds(unifiedFold, id);
  if (allowedSessions instanceof Set) allowedSessions.add(id);
  return {
    status: changedFiles.length === 0 ? 'already-authorized' : 'enrolled',
    sessionId: id, changedFiles, memoryIds, foldIds,
  };
}

export async function selectContinuityWithEnrollment({
  presets,
  agent,
  sessionId,
  home,
  turnPingLocalConfig,
  unifiedFoldLocalConfig,
  turnPing = null,
  unifiedFold = null,
  allowedSessions = null,
}) {
  // The creation header is not the running preset: later preset selections are
  // recorded as events. Ask the Host registry for the live composed identity.
  const current = agent?.ctx && typeof presets.composedPreset === 'function'
    ? presets.composedPreset(agent.ctx) ?? null
    : agent?.session?.header?.agentPreset ?? null;
  // Same-preset selection is a no-op; Host reselect rejects started sessions.
  const after = current === 'continuity' ? 'continuity' : await presets.select(agent, 'continuity');
  const enrollment = enrollContinuitySession({
    sessionId, home, turnPingLocalConfig, unifiedFoldLocalConfig,
    turnPing, unifiedFold, allowedSessions,
  });
  return { after, enrollment };
}
