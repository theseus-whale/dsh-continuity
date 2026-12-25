import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { groupTurnEvents } from '../turn-ping/turn-groups.mjs';

export const FULLSEED_CHUNK_LIMIT = 16000;
export const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

export function eventText(event) {
  const data = event?.data ?? {};
  const content = data.message?.content ?? data.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((b) => typeof b?.text === 'string').map((b) => b.text).join('\n');
  return typeof data.text === 'string' ? data.text : '';
}

/** Per-turn lossless chunks. Chunks never cross a turn; chunkIndex is local. */
function* rawChunkBatches(sessionId, events, {
  checkpointSeq = Infinity, maxChars = FULLSEED_CHUNK_LIMIT, offsetsOnly = false,
} = {}) {
  const groups = groupTurnEvents(events.filter(e => Number(e.seq) < checkpointSeq));
  const chunks = [];
  let turnCount = 0;
  // Break up hashing a large log. Both readers use identical turn boundaries,
  // chunk IDs and offsets so old staged folds remain reusable.
  if (groups.length > 32) yield;
  for (const group of groups) {
    const start = group.start;
    const allowed = group.allowed;
    const blocks = [];
    for (const event of allowed) {
      const text = eventText(event);
      if (!text.trim()) continue;
      if (text.length > maxChars) {
        for (let offset = 0; offset < text.length; offset += maxChars) {
          const part = text.slice(offset, offset + maxChars);
          blocks.push({ seq: Number(event.seq), text: part, offsetStart: offset, offsetEnd: offset + part.length, event });
        }
      } else {
        blocks.push({ seq: Number(event.seq), text, offsetStart: 0, offsetEnd: text.length, event });
      }
    }
    if (blocks.length === 0) continue;
    turnCount += 1;
    const turnId = `turn-${String(start).padStart(6, '0')}`;
    let pending = [];
    let chars = 0;
    let chunkIndex = 0;
    let lastEvent;
    let lastRecordHash;
    const recordHash = () => {
      // A split event can occupy many chunks. Its whole JSON record is identical
      // for each singleton chunk, even though the text and chunk ids differ.
      if (pending.length > 1) return sha256(pending.map(b => JSON.stringify(b.event)).join('\n'));
      if (lastEvent !== pending[0].event) {
        lastEvent = pending[0].event;
        lastRecordHash = sha256(JSON.stringify(lastEvent));
      }
      return lastRecordHash;
    };
    const emit = () => {
      if (pending.length === 0) return;
      const rawText = pending.map((b) => b.text).join('\n\n');
      const rawTextSha256 = sha256(rawText);
      chunks.push({
        sessionId,
        turnId,
        chunkId: sha256(`${sessionId}|${turnId}|${chunkIndex}|${rawTextSha256}`),
        chunkIndex,
        seqStart: pending[0].seq,
        seqEnd: pending.at(-1).seq,
        eventOffsets: pending.map((b) => ({ seq: b.seq, start: b.offsetStart, end: b.offsetEnd })),
        // Citation views only need the offsets and the canonical chunk id.
        ...(!offsetsOnly && {
          rawText,
          rawTextSha256,
          rawRecordSha256: recordHash(),
          checkpointSeq,
          chars: rawText.length,
          bytes: Buffer.byteLength(rawText, 'utf8'),
        }),
      });
      chunkIndex += 1;
      pending = [];
      chars = 0;
    };
    for (const block of blocks) {
      const added = pending.length ? 2 : 0;
      if (pending.length && chars + block.text.length + added > maxChars) emit();
      if (pending.length) chars += 2;
      pending.push(block);
      chars += block.text.length;
    }
    emit();
    if (turnCount % 32 === 0) yield;
  }
  return { chunks, turns: turnCount, checkpointSeq };
}

export function buildRawChunks(sessionId, events, options) {
  const batches = rawChunkBatches(sessionId, events, options);
  let step = batches.next();
  while (!step.done) step = batches.next();
  return step.value;
}

export async function buildRawChunksAsync(sessionId, events, options = {}) {
  const { signal } = options;
  signal?.throwIfAborted();
  const batches = rawChunkBatches(sessionId, events, options);
  let step = batches.next();
  while (!step.done) {
    await yieldToHost();
    signal?.throwIfAborted();
    step = batches.next();
  }
  return step.value;
}

export function verifyChunk(chunk, eventsBySeq) {
  const pieces = chunk.eventOffsets.map((off) => {
    const event = eventsBySeq.get(Number(off.seq)) ?? eventsBySeq.get(String(off.seq));
    if (!event) throw new Error(`missing source seq ${off.seq}`);
    const full = eventText(event);
    if (off.start < 0 || off.end > full.length || off.start >= off.end) throw new Error(`invalid offset ${off.seq}:${off.start}-${off.end}`);
    return full.slice(off.start, off.end);
  });
  const text = pieces.join('\n\n');
  return text === chunk.rawText && sha256(text) === chunk.rawTextSha256;
}

/** Prefix insertion before a turn must not change that turn's chunkId. */
export function chunkIdentity(chunk) {
  return sha256(`${chunk.sessionId}|${chunk.turnId}|${chunk.chunkIndex}|${chunk.rawTextSha256}`);
}
