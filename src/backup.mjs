/** Local session archives. The engine schedules work without awaiting a copy. */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { atomicWriteJson, renameReplacingSync } from './citation/atomic-file.mjs';

const DEFAULT_INTERVAL = 60 * 60 * 1000;
const inFlight = new Set();
const statePath = home => path.join(home, '.dsh', 'continuity', 'backup-state.json');

// DSH 0.3.0-rc.4 session-persistence-jsonl encodes unsafe UTF-16 units as ~XXXX.
function sessionSegment(sid) {
  const escape = c => '~' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
  return String(sid).replace(sid === '.' || sid === '..' ? /\./g : /[^a-zA-Z0-9._-]/g, escape);
}

export function sessionFilePath({ home, sid }) {
  if (!home || !sid) return null;
  const root = path.join(home, '.dsh', 'sessions');
  if (!fs.existsSync(root)) return null;
  const segment = sessionSegment(sid);
  for (const dir of fs.readdirSync(root)) {
    const candidate = path.join(root, dir, segment, 'session.v4.jsonl.zstd');
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

// RFC 8878 §3.1.1, matching DSH's internal scanZstdFrames. The magic bytes can
// occur inside a block. Return 0 when the next read must complete the frame.
function frameEnd(buf, start, limit) {
  if (start + 5 > limit) return 0;
  const descriptor = buf[start + 4];
  if (buf.readUInt32LE(start) !== 0xfd2fb528 || (descriptor & 0x18)) return -1;
  const single = Boolean(descriptor & 0x20);
  const dictionary = [0, 1, 2, 4][descriptor & 3];
  const contentSize = [single ? 1 : 0, 2, 4, 8][descriptor >>> 6];
  let pos = start + 5 + (single ? 0 : 1) + dictionary + contentSize;
  while (pos + 3 <= limit) {
    const header = buf.readUIntLE(pos, 3);
    const type = (header >>> 1) & 3;
    if (type === 3) return -1;
    pos += 3 + (type === 1 ? 1 : header >>> 3);
    if (header & 1) {
      if (descriptor & 4) pos += 4;
      return pos <= limit ? pos : 0;
    }
  }
  return 0;
}

/** Validate every frame, retaining only a read window and one decoded frame. */
export function verifySessionFile(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const bytes = fs.fstatSync(fd).size;
    let buf = Buffer.allocUnsafe(Math.min(bytes, 1024 * 1024));
    let used = 0, decodedFrames = 0, textBytes = 0;
    const invalid = reason => ({ ok: false, reason, bytes, frames: decodedFrames + 1, decodedFrames, textBytes });
    for (;;) {
      const read = fs.readSync(fd, buf, used, buf.length - used, null);
      if (!read) break;
      used += read;
      let pos = 0;
      while (pos < used) {
        const end = frameEnd(buf, pos, used);
        if (end < 0) return invalid(decodedFrames ? 'invalid-frame' : 'no-frame');
        if (!end) break;
        try {
          textBytes += zlib.zstdDecompressSync(buf.subarray(pos, end)).length;
        } catch {
          return invalid('decode-failed');
        }
        decodedFrames++;
        pos = end;
      }
      if (pos) buf.copyWithin(0, pos, used);
      used -= pos;
      if (used === buf.length) {
        if (used === bytes) return invalid('incomplete-frame');
        const larger = Buffer.allocUnsafe(Math.min(bytes, 2 * used));
        buf.copy(larger);
        buf = larger;
      }
    }
    if (used) return invalid('incomplete-frame');
    if (!decodedFrames) return { ok: false, reason: 'no-frame', bytes };
    return { ok: true, bytes, frames: decodedFrames, decodedFrames, textBytes };
  } finally {
    fs.closeSync(fd);
  }
}

function tooSoon(state, { force, now, intervalMs = DEFAULT_INTERVAL }) {
  return !force && state?.lastAt != null && now - Number(state.lastAt) < intervalMs;
}

function rotate(root, filename, keep) {
  const mine = fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^\d{8}T\d{6}$/.test(entry.name))
    .map(entry => entry.name)
    .filter(stamp => fs.existsSync(path.join(root, stamp, filename)))
    .sort().reverse();
  const removed = mine.slice(Number.isSafeInteger(keep) && keep > 0 ? keep : 2);
  for (const stamp of removed) {
    const dir = path.join(root, stamp);
    fs.rmSync(path.join(dir, filename), { force: true });
    // A timestamp directory can contain another session's archive.
    try { fs.rmdirSync(dir); } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(error.code)) throw error;
    }
  }
  return removed;
}

/** Synchronous entry for the worker and existing direct callers. */
export function maybeBackupSession({ home, sid, intervalMs, keep = 2, force = false, now = Date.now() } = {}) {
  const src = sessionFilePath({ home, sid });
  if (src === null) return { skipped: true, reason: 'no-session-file' };
  const stateFile = statePath(home);
  let state;
  try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* first run or unreadable state */ }
  if (tooSoon(state, { force, now, intervalMs })) return { skipped: true, reason: 'too-soon' };

  const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '');
  const root = path.join(home, '.dsh', 'archives');
  fs.mkdirSync(root, { recursive: true });
  const filename = 'session-' + sessionSegment(sid).replace(/^session-/, '') + '.jsonl.zstd';
  const temp = path.join(root, randomUUID() + '.tmp');
  try {
    const before = fs.statSync(src).size;
    fs.copyFileSync(src, temp);
    const check = verifySessionFile(temp);
    if (check.bytes < before || check.bytes > fs.statSync(src).size) {
      check.ok = false;
      check.reason = 'size-mismatch';
    }
    // A concurrent append may leave a torn last frame. Keep one diagnostic
    // copy without displacing any known-good, restorable archive.
    const backup = check.ok ? path.join(root, stamp, filename) : path.join(root, filename + '.partial');
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    renameReplacingSync(temp, backup);
    const removed = check.ok ? rotate(root, filename, keep) : [];
    atomicWriteJson(stateFile, { lastAt: now, lastFile: backup, check });
    return { skipped: false, backup, check, removed };
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** Single-flight per home, matching the existing shared backup-state.json. */
export async function scheduleSessionBackup({ home, sid, intervalMs, keep, force, now = Date.now() } = {}) {
  if (!home || !sid) return { skipped: true, reason: 'no-session-file' };
  const file = statePath(path.resolve(home));
  if (inFlight.has(file)) return { skipped: true, reason: 'in-progress' };
  inFlight.add(file);
  try {
    const options = { home, sid, intervalMs, keep, force, now };
    let state;
    try { state = JSON.parse(await fs.promises.readFile(file, 'utf8')); } catch { /* worker will recheck */ }
    if (tooSoon(state, options)) return { skipped: true, reason: 'too-soon' };
    return await new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./backup-worker.mjs', import.meta.url), {
        workerData: options, execArgv: [],
      });
      let result, failure;
      worker.once('message', value => { result = value; });
      worker.once('error', error => { failure = error; });
      worker.once('exit', code => {
        if (failure) reject(failure);
        else if (!result || code !== 0) reject(new Error('Backup worker exited without a result (' + code + ')'));
        else resolve(result);
      });
    });
  } finally {
    inFlight.delete(file);
  }
}
