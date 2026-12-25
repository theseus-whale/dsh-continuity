import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { eventText, userSourceKind } from './source-view.mjs';

export const RAW_INDEX_VERSION = 'raw-index-v1';
const RAW_INDEX_FILE = 'events.jsonl';
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Only canonical conversation content is indexed; runtime/cue injections are not. */
export function rawIndexRecord(sessionId, event) {
  const seq = Number(event?.seq);
  const type = String(event?.type ?? '');
  if (!Number.isInteger(seq) || seq < 0) return null;
  if (!['user/message', 'assistant/message', 'tool/result'].includes(type)) return null;
  const sourceKind = userSourceKind(event);
  if (type === 'user/message' && !['user', 'peer'].includes(sourceKind)) return null;
  const text = eventText(event);
  if (type === 'tool/result' && /^\[(?:记忆共振|memory_recall)\]/.test(text.trim())) return null;
  if (!text.trim()) return null;
  return {
    version: RAW_INDEX_VERSION,
    sessionId: String(sessionId),
    seq,
    type,
    sourceKind,
    text,
    bytes: Buffer.byteLength(text, 'utf8'),
    rawTextSha256: sha256(text),
  };
}

function termsFor(query) {
  const lower = query.toLowerCase();
  const terms = new Set();
  for (const match of lower.matchAll(/[a-z0-9_+#.]+/g)) {
    if (match[0].length >= 2) terms.add(match[0]);
  }
  for (const match of lower.matchAll(/[\u3400-\u9fff\uf900-\ufaff]+/g)) {
    const run = match[0];
    if (run.length === 2) terms.add(run);
    for (let i = 0; i + 1 < run.length; i += 1) terms.add(run.slice(i, i + 2));
  }
  return [...terms];
}

function excerpt(text, at, maxChars = 180) {
  const start = Math.max(0, at - 48);
  const end = Math.min(text.length, start + maxChars);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/[\r\n]+/g, ' ')}${end < text.length ? '…' : ''}`;
}

// Decode one block plus a possible long row. UTF-8 characters, escaped
// newlines and CRLF delimiters may straddle block boundaries.
function* readRows(file, sid, position = { line: 0 }) {
  const block = Buffer.allocUnsafe(128 * 1024);
  const decoder = new StringDecoder('utf8');
  const fd = fs.openSync(file, 'r');
  let tail = '';
  try {
    for (;;) {
      const bytes = fs.readSync(fd, block, 0, block.length, null);
      const lines = bytes ? decoder.write(block.subarray(0, bytes)).split('\n') : [decoder.end()];
      lines[0] = tail + lines[0];
      tail = bytes ? lines.pop() : '';
      if (!bytes && !lines[0]) break;
      for (const text of lines) {
        const line = ++position.line;
        if (!text || text === '\r') continue;
        let row;
        try { row = JSON.parse(text); } catch { throw new Error(`raw index: corrupt JSONL at line ${line}`); }
        if (row?.version !== RAW_INDEX_VERSION || row?.sessionId !== sid || !Number.isInteger(row?.seq)
          || typeof row?.text !== 'string' || row.rawTextSha256 !== sha256(row.text)) {
          throw new Error(`raw index: invalid record at line ${line}`);
        }
        yield { line, row };
      }
      if (!bytes) { position.needsNewline = true; break; }
    }
  } finally {
    fs.closeSync(fd);
  }
}

function emptyIndex() {
  return { rows: new Map(), line: 0, needsNewline: false, lastSeq: null };
}

function remember(index, row, line) {
  index.rows.set(row.seq, { line, type: row.type, bytes: row.bytes, rawTextSha256: row.rawTextSha256, source: null });
  if (index.lastSeq === null || row.seq > index.lastSeq) index.lastSeq = row.seq;
}

// rc.4 guarantees deeply frozen event data. Borrow it weakly while the session
// lives so lexical queries don't reread the log, and never pin a closed session.
function borrowSource(pointer, event) {
  const data = event?.data;
  if (!data || !Object.isFrozen(data) || !Object.isFrozen(data.message)) return;
  const content = data.message?.content ?? data.content;
  if (!Object.isFrozen(content) || (Array.isArray(content) && !content.every(Object.isFrozen))) return;
  pointer.source = new WeakRef(data);
}

function append(index, target, row) {
  fs.appendFileSync(target, `${index.needsNewline ? '\n' : ''}${JSON.stringify(row)}\n`, 'utf8');
  index.needsNewline = false;
  remember(index, row, ++index.line);
}

function finish(steps) {
  let step;
  do { step = steps.next(); } while (!step.done);
  return step.value;
}

/**
 * Append-only, rebuildable lexical pointer index. Raw events remain canonical.
 * Only sequence metadata stays resident. Lexical searches use complete event
 * text, falling back to verified JSONL rows when no live source is available.
 */
export function createRawIndex({ home, sessionId, diagnosticPath = null }) {
  if (!home) throw new Error('raw index: home required');
  const sid = String(sessionId ?? '');
  if (!sid) throw new Error('raw index: sessionId required');
  const root = path.join(home, 'sessions', sid, 'turn-ping', 'raw-index');
  const file = path.join(root, RAW_INDEX_FILE);
  const diagnostics = diagnosticPath ?? path.join(home, 'turn-ping-prestep-debug.jsonl');
  let index = null;
  let opening = null;
  let panelError = null;
  let lastReconcile = null;

  function log(kind, detail = {}) {
    const row = { at: new Date().toISOString(), kind, sessionId: sid, ...detail };
    fs.mkdirSync(path.dirname(diagnostics), { recursive: true });
    fs.appendFileSync(diagnostics, `${JSON.stringify(row)}\n`, 'utf8');
  }

  function* load() {
    if (index) return;
    const loaded = emptyIndex();
    if (fs.existsSync(file)) {
      for (const { row, line } of readRows(file, sid, loaded)) {
        const previous = loaded.rows.get(row.seq);
        if (previous && previous.rawTextSha256 !== row.rawTextSha256) throw new Error(`raw index: conflicting seq ${row.seq}`);
        remember(loaded, row, line);
        if (line % 32 === 0 || row.text.length > 65536) yield;
      }
    }
    index = loaded;
    panelError = null;
  }

  // A panel warmup and host reconciliation share one cursor. Direct synchronous
  // consumers can finish that cursor, and the promise sees the same outcome.
  function advance(job, synchronous) {
    const start = performance.now();
    try {
      for (;;) {
        const step = job.steps.next();
        if (step.done) { job.result = step.value; break; }
        if (!synchronous && performance.now() - start >= 6) return;
      }
      panelError = null;
    } catch (error) {
      job.error = error;
      panelError = String(error?.message ?? error);
    }
    opening = null;
  }

  function schedule(steps, warmup = false) {
    const job = { steps, warmup };
    opening = job;
    job.pending = (async () => {
      while (opening === job) {
        await yieldToHost();
        if (opening === job) advance(job, false);
      }
      if (job.error) throw job.error;
      return job.result;
    })();
    return job.pending;
  }

  function finishOpening(repair = false) {
    const job = opening;
    if (!job) return;
    advance(job, true);
    if (job.error && !(repair && job.warmup)) throw job.error;
  }

  function ready() {
    // Synchronous public callers must never see a partially reconciled index.
    finishOpening();
    if (!index) finish(load());
  }

  function ingest(event) {
    const row = rawIndexRecord(sid, event);
    if (!row) return { indexed: false, reason: 'not-indexable' };
    ready();
    const old = index.rows.get(row.seq);
    if (old) {
      if (old.rawTextSha256 !== row.rawTextSha256 || old.type !== row.type) {
        const error = `raw index: canonical event changed at seq ${row.seq}`;
        log('raw-index-conflict', { seq: row.seq });
        throw new Error(error);
      }
      return { indexed: false, duplicate: true, seq: row.seq };
    }
    fs.mkdirSync(root, { recursive: true });
    append(index, file, row);
    borrowSource(index.rows.get(row.seq), event);
    return { indexed: true, seq: row.seq, rawTextSha256: row.rawTextSha256 };
  }

  function* reconcileSteps(events) {
    let rebuilt = false;
    try { yield* load(); } catch (error) {
      if (error.code) throw error; // An I/O failure is not evidence of corrupt data.
      rebuilt = true;
      events = [...events].sort((a, b) => Number(a?.seq) - Number(b?.seq));
    }
    const target = rebuilt ? path.join(root, `events.${process.pid}.${Date.now()}.tmp`) : file;
    const current = rebuilt ? emptyIndex() : index;
    const missingSeqs = [];
    let fd = null;
    let added = 0;
    let duplicates = 0;
    try {
      try {
        if (rebuilt) fd = fs.openSync(target, 'wx');
        for (let i = 0; i < events.length; i += 1) {
          if (i && i % 32 === 0) yield;
          const row = rawIndexRecord(sid, events[i]);
          if (!row) continue;
          const old = current.rows.get(row.seq);
          if (old && (old.rawTextSha256 !== row.rawTextSha256 || old.type !== row.type)) {
            if (rebuilt) throw new Error(`raw index: conflicting raw events at seq ${row.seq}`);
            log('raw-index-conflict', { seq: row.seq });
            throw new Error(`raw index: canonical event changed at seq ${row.seq}`);
          }
          if (!old) {
            if (fd === null) {
              fs.mkdirSync(root, { recursive: true });
              fd = fs.openSync(target, 'a');
            }
            append(current, fd, row);
          }
          if (old || rebuilt) duplicates += 1;
          else added += 1;
          const pointer = current.rows.get(row.seq);
          if (pointer) borrowSource(pointer, events[i]);
          else missingSeqs.push(row.seq);
          if (row.text.length > 65536) yield;
        }
      } finally {
        if (fd !== null) fs.closeSync(fd);
      }
      if (rebuilt) {
        fs.renameSync(target, file);
        index = current;
        log('raw-index-rebuilt', { records: index.rows.size });
      }
    } finally {
      if (rebuilt && fd !== null && fs.existsSync(target)) fs.rmSync(target, { force: true });
    }
    lastReconcile = { at: new Date().toISOString(), added, duplicates, missingSeqs, rebuilt };
    panelError = null;
    if (missingSeqs.length > 0) log('raw-index-missing', { seqs: missingSeqs });
    return lastReconcile;
  }

  function reconcile(events = []) {
    finishOpening(true);
    return finish(reconcileSteps(events));
  }

  async function reconcileAsync(events = []) {
    while (opening) {
      try { await opening.pending; } catch { /* retry invalid JSONL with canonical events available */ }
    }
    return schedule(reconcileSteps(events));
  }

  function* searchableRows(beforeSeq) {
    let needsDisk = false;
    for (const [seq, pointer] of index.rows) {
      if (beforeSeq !== null && seq >= beforeSeq) continue;
      const data = pointer.source?.deref();
      if (data) yield { ...pointer, seq, text: eventText({ data }) };
      else needsDisk = true;
    }
    if (!needsDisk) return;
    for (const { row, line } of readRows(file, sid)) {
      if (beforeSeq !== null && row.seq >= beforeSeq) continue;
      const pointer = index.rows.get(row.seq);
      if (pointer?.line !== line || pointer.source?.deref()) continue;
      if (pointer.rawTextSha256 !== row.rawTextSha256 || pointer.type !== row.type) throw new Error(`raw index: conflicting seq ${row.seq}`);
      yield row;
    }
  }

  function search(query, { limit = 4, beforeSeq = null } = {}) {
    const needle = String(query ?? '').trim().toLowerCase();
    if (needle.length < 2) return [];
    const terms = termsFor(needle);
    const hits = [];
    const count = Math.max(1, Math.min(20, Math.trunc(limit) || 4));
    ready();
    for (const row of searchableRows(beforeSeq)) {
      const text = row.text.toLowerCase();
      const exactAt = text.indexOf(needle);
      let matchedTerms = 0;
      let firstAt = exactAt;
      for (const term of terms) {
        const at = text.indexOf(term);
        if (at >= 0) {
          matchedTerms += 1;
          if (firstAt < 0 || at < firstAt) firstAt = at;
        }
      }
      const exact = exactAt >= 0;
      // A Latin/identifier term is distinctive; CJK bigrams need two hits.
      const enough = exact || matchedTerms >= 2 || (matchedTerms >= 1 && /[a-z0-9_]/.test(needle));
      if (!enough) continue;
      const score = exact ? 1000 + matchedTerms : matchedTerms / Math.max(1, terms.length);
      if (hits.length === count && (score < hits.at(-1).score || (score === hits.at(-1).score && row.seq > hits.at(-1).seq))) continue;
      hits.push({
        sessionId: sid,
        seq: row.seq,
        type: row.type,
        rawTextSha256: row.rawTextSha256,
        bytes: row.bytes,
        score,
        excerpt: excerpt(row.text, Math.max(0, firstAt)),
        indexVersion: RAW_INDEX_VERSION,
      });
      hits.sort((a, b) => b.score - a.score || a.seq - b.seq);
      if (hits.length > count) hits.pop();
    }
    return hits;
  }

  function counts() {
    return {
      version: RAW_INDEX_VERSION,
      records: index?.rows.size ?? 0,
      lastSeq: index?.lastSeq ?? null,
      lastReconcile,
      file,
    };
  }

  function status() {
    ready();
    return counts();
  }

  function statusForPanel() {
    if (!index && !opening && !panelError) {
      // A status poll cannot repair a corrupt index without canonical events.
      // Report the failure until reconciliation succeeds instead of retrying on every poll.
      schedule(load(), true).catch(() => {});
    }
    return { ...counts(), loading: Boolean(opening), error: panelError };
  }

  return { ingest, reconcile, reconcileAsync, search, status, statusForPanel, file };
}

/** Exact raw-hit cue used only when the summary/vector path has no cue. */
export function buildRawIndexPing(hits) {
  if (!Array.isArray(hits) || hits.length === 0) return null;
  const lines = hits.map((hit) => `- 原文 seq=${hit.seq} · ${hit.excerpt}`);
  const text = ['[记忆共振]', ...lines, '以上是原始记录的定位片段；需要完整语义时请核对对应原文。'].join('\n');
  return { text, bytes: Buffer.byteLength(text, 'utf8'), sha256: sha256(text), clipped: false, omittedHigh: 0 };
}
