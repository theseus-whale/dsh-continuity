import { parseCitationSummary, citationSentenceCount, citationSentenceTerminated } from './parse.mjs';

const ALIGNMENT = /^(.*?)\s*｜\s*(turn-\d+(?:\s*｜\s*turn-\d+)*)$/;

/** Convert sentence+turnId output into ordinary v3 citations using only real chunk coordinates. */
export function materializeTurnCitationSummary({ summary, chunks, from = null, to = null }) {
  if (typeof summary !== 'string') throw new TypeError('turn-aligned summary must be text');
  if (!Array.isArray(chunks)) throw new TypeError('turn-aligned summary requires chunks');
  const ranges = new Map();
  for (const chunk of chunks) {
    const turnId = String(chunk?.turnId ?? '');
    const rawStart = Number(chunk?.seqStart);
    const rawEnd = Number(chunk?.seqEnd);
    if (!/^turn-\d+$/.test(turnId) || !Number.isInteger(rawStart) || !Number.isInteger(rawEnd)) continue;
    if (Number.isInteger(from) && rawEnd < from) continue;
    if (Number.isInteger(to) && rawStart > to) continue;
    const seqStart = Number.isInteger(from) ? Math.max(rawStart, from) : rawStart;
    const seqEnd = Number.isInteger(to) ? Math.min(rawEnd, to) : rawEnd;
    const previous = ranges.get(turnId);
    ranges.set(turnId, previous
      ? { seqStart: Math.min(previous.seqStart, seqStart), seqEnd: Math.max(previous.seqEnd, seqEnd) }
      : { seqStart, seqEnd });
  }
  const lines = [];
  const mappings = [];
  const errors = [];
  summary.replace(/\r\n?/g, '\n').split('\n').forEach((sourceLine, lineIndex) => {
    const line = sourceLine.trim();
    if (!line) return;
    const match = line.match(ALIGNMENT);
    if (!match) {
      errors.push({ code: 'invalid-turn-alignment', line: lineIndex + 1 });
      return;
    }
    const text = match[1].trim();
    const turnIds = [...new Set(match[2].split('｜').map(value => value.trim()))];
    if (!text || citationSentenceCount(text) !== 1 || !citationSentenceTerminated(text)) {
      errors.push({ code: 'invalid-turn-sentence', line: lineIndex + 1 });
      return;
    }
    const references = [];
    let invalid = false;
    for (const turnId of turnIds) {
      const range = ranges.get(turnId);
      if (!range) {
        errors.push({ code: 'unknown-turn', line: lineIndex + 1, reference: { turnId } });
        invalid = true;
        continue;
      }
      references.push({ ...range, turnId });
    }
    if (invalid) return;
    const citations = references.map(reference => `[seq ${reference.seqStart}-${reference.seqEnd}｜${reference.turnId}]`);
    lines.push(`${text} ${citations.join(' ')}`);
    mappings.push({ line: lineIndex + 1, text, turnIds, references });
  });
  return { summaryText: lines.join('\n'), mappings, errors };
}

/** Materialize first, then reuse the ordinary v3 coordinate validator and storage projection. */
export function projectTurnCitationSummary({ summary, events, chunks, sessionId, foldId, from = null, to = null }) {
  const aligned = materializeTurnCitationSummary({ summary, chunks, from, to });
  const projection = parseCitationSummary({
    summary: aligned.summaryText, events, chunks, sessionId, foldId,
  });
  projection.errors.unshift(...aligned.errors);
  projection.stats.rejectedUnits = projection.errors.filter(error => Number.isInteger(error.line)).length;
  projection.stats.invalidReferences = projection.errors.length;
  projection.turnMappings = aligned.mappings;
  return { text: aligned.summaryText, responseText: summary, projection, turnMappings: aligned.mappings };
}
