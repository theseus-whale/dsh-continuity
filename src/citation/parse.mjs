import { createHash } from 'node:crypto';
import { buildRawChunks } from '../fullseed/chunks.mjs';

export const CITATION_SCHEMA_VERSION = 'citation-unit/v1';
export const TOPIC_CITATION_SCHEMA_VERSION = 'citation-unit/v2';
export const SENTENCE_CITATION_SCHEMA_VERSION = 'citation-unit/v3';
export const CITATION_REFERENCE_PATTERN = /\[\s*seq\s+\d+(?:\s*[-–—]\s*\d+)?\s*｜\s*(?:raw|turn-\d+)(?:\s*｜\s*(?:chunkIndex=\d+|chunk=[0-9a-fA-F-]+)){0,2}\s*\]/g;

const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
// Bare [seq] is ordinary prose. A candidate must at least contain content after seq.
const REFERENCE_TOKEN = /\[\s*seq\s+[^\]]*\]/gi;
const INCOMPLETE_REFERENCE = /\[\s*seq\s+(?=[^\]\s])/gi;
const EXACT_REFERENCE = /^\[\s*seq\s+(\d+)(?:\s*[-–—]\s*(\d+))?\s*｜\s*(raw|turn-\d+)((?:\s*｜\s*[^｜\]]+)*)\s*\]$/i;
const UNIT_LABEL = /^\*\*(?:fold\s+)?\d+[-–]u\d+(?:\s*·\s*[SML])?\*\*\s*[:：]?\s*/i;
const TOPIC_SCOPE = /\{\s*(大致范围|范围)\s*：([\s\S]*?)\}/;

export function maskInlineCode(line) {
  return String(line).replace(/(`+)([\s\S]*?)\1/g, match => ' '.repeat(match.length));
}

/** Count outer conclusion terminators, not punctuation inside code or paired quotation marks. */
export function citationSentenceCount(text) {
  const source = String(text).trim();
  const masked = maskInlineCode(source).replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』/g, match => ' '.repeat(match.length));
  const quotedFinalTerminator = /。[”’」』]$/.test(source) ? 1 : 0;
  return (masked.match(/。/g) ?? []).length + quotedFinalTerminator;
}

/** A full stop immediately before a final closing quote also terminates the outer sentence. */
export function citationSentenceTerminated(text) {
  return /。(?:[”’」』])?$/.test(String(text).trim());
}

function referenceTokens(line) {
  const masked = maskInlineCode(line);
  return [...masked.matchAll(REFERENCE_TOKEN)].map(match => ({
    token: line.slice(match.index, match.index + match[0].length),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function cleanUnitText(line, tokens) {
  let text = String(line);
  for (const token of [...tokens].sort((left, right) => right.start - left.start)) {
    text = `${text.slice(0, token.start)} ${text.slice(token.end)}`;
  }
  return text
    .replace(/^\s*(?:[-*+]\s+|\d+[.)]\s*)/, '')
    .replace(UNIT_LABEL, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([。！？；，、：,.!?;:])/g, '$1')
    .trim();
}

function parseReference(token) {
  const match = String(token).match(EXACT_REFERENCE);
  if (!match) return { error: { code: 'invalid-reference-syntax', reference: String(token) } };
  const seqStart = Number(match[1]);
  const seqEnd = Number(match[2] ?? match[1]);
  const source = match[3];
  const reference = {
    seqStart,
    seqEnd,
    turnId: source.toLowerCase() === 'raw' ? null : source,
    sourceKind: source.toLowerCase() === 'raw' ? 'raw' : 'turn',
  };
  const selectors = String(match[4] ?? '').split('｜').map(value => value.trim()).filter(Boolean);
  for (const selector of selectors) {
    if (/^chunkIndex=\d+$/.test(selector) && reference.chunkIndex === undefined) {
      reference.chunkIndex = Number(selector.slice('chunkIndex='.length));
    } else if (/^chunk=[0-9a-fA-F-]+$/.test(selector) && reference.chunkId === undefined) {
      reference.chunkId = selector.slice('chunk='.length);
    } else {
      return { error: { code: 'invalid-reference-syntax', reference: String(token) } };
    }
  }
  return { reference };
}

function resolveReference(reference, { eventsBySeq, chunks, turnIds }) {
  const { seqStart, seqEnd } = reference;
  if (!Number.isSafeInteger(seqStart) || !Number.isSafeInteger(seqEnd) || seqStart < 1 || seqEnd < seqStart) {
    return { error: { code: 'invalid-seq-range', reference } };
  }
  if (seqEnd - seqStart > 1_000_000) return { error: { code: 'seq-range-too-large', reference } };
  for (let seq = seqStart; seq <= seqEnd; seq += 1) {
    if (!eventsBySeq.has(seq)) return { error: { code: 'missing-seq', missingSeq: seq, reference } };
  }
  if (reference.turnId && !turnIds.has(reference.turnId)) {
    return { error: { code: 'unknown-turn', reference } };
  }
  let matches = chunks.filter(chunk => Number(chunk.seqStart) <= seqEnd && Number(chunk.seqEnd) >= seqStart);
  if (reference.turnId) {
    matches = matches.filter(chunk => String(chunk.turnId) === reference.turnId);
    if (matches.length === 0) return { error: { code: 'seq-turn-mismatch', reference } };
  }
  if (reference.chunkIndex !== undefined) matches = matches.filter(chunk => Number(chunk.chunkIndex) === reference.chunkIndex);
  if (reference.chunkId) matches = matches.filter(chunk => String(chunk.chunkId) === reference.chunkId);
  if ((reference.chunkIndex !== undefined || reference.chunkId) && matches.length === 0) {
    return { error: { code: 'unknown-chunk', reference } };
  }
  const resolved = { ...reference };
  if (matches.length > 0) {
    resolved.chunks = matches.map(chunk => ({ chunkId: chunk.chunkId, chunkIndex: chunk.chunkIndex }));
  }
  return { reference: resolved };
}

function referenceKey(reference) {
  return JSON.stringify({
    seqStart: reference.seqStart,
    seqEnd: reference.seqEnd,
    turnId: reference.turnId,
    chunkId: reference.chunkId ?? null,
    chunkIndex: reference.chunkIndex ?? null,
  });
}

/** Legacy line-oriented projection, retained for existing shadow stores. */
function parseLegacySummary({ summary, events, sessionId, foldId, chunks }) {
  const eventsBySeq = new Map(events.map(event => [Number(event.seq), event]));
  const turnIds = new Set(chunks.map(chunk => String(chunk.turnId)));
  const units = [];
  const errors = [];
  const lines = summary.replace(/\r\n?/g, '\n').split('\n');
  let unreferencedBlocks = 0;
  let duplicateReferences = 0;
  let incompleteReferences = 0;

  lines.forEach((sourceLine, lineIndex) => {
    const line = sourceLine.trim();
    if (!line || /^#{1,6}\s/.test(line)) return;
    const tokens = referenceTokens(line);
    const openingCount = maskInlineCode(line).match(INCOMPLETE_REFERENCE)?.length ?? 0;
    const incompleteOnLine = Math.max(0, openingCount - tokens.length);
    if (incompleteOnLine > 0) {
      incompleteReferences += incompleteOnLine;
      errors.push({ code: 'incomplete-reference', line: lineIndex + 1, count: incompleteOnLine });
    }
    if (tokens.length === 0) {
      unreferencedBlocks += 1;
      return;
    }
    const text = cleanUnitText(line, tokens);
    if (!text) {
      errors.push({ code: 'empty-unit', line: lineIndex + 1 });
      return;
    }
    const references = [];
    const keys = new Set();
    let invalid = incompleteOnLine > 0;
    for (const { token } of tokens) {
      const parsed = parseReference(token);
      if (parsed.error) {
        errors.push({ ...parsed.error, line: lineIndex + 1 });
        invalid = true;
        continue;
      }
      const resolved = resolveReference(parsed.reference, { eventsBySeq, chunks, turnIds });
      if (resolved.error) {
        errors.push({ ...resolved.error, line: lineIndex + 1 });
        invalid = true;
        continue;
      }
      const key = referenceKey(resolved.reference);
      if (keys.has(key)) {
        duplicateReferences += 1;
        continue;
      }
      keys.add(key);
      references.push(resolved.reference);
    }
    if (invalid || references.length === 0) return;
    const unitId = `cu-${sha256(JSON.stringify({ sessionId, foldId, lineIndex, text, references: references.map(referenceKey) })).slice(0, 24)}`;
    units.push({
      schemaVersion: CITATION_SCHEMA_VERSION,
      unitId,
      sessionId: String(sessionId),
      foldId: String(foldId),
      unitIndex: units.length,
      sourceLine: lineIndex + 1,
      text,
      embeddingText: text,
      displayText: `${text} ${tokens.map(token => token.token).join(' ')}`.trim(),
      references,
      summarySha256: sha256(summary),
    });
  });

  return {
    units,
    topics: [],
    errors,
    summarySha256: sha256(summary),
    rawSha256: sha256(JSON.stringify(events)),
    stats: {
      sourceLines: lines.length,
      acceptedUnits: units.length,
      references: units.reduce((count, unit) => count + unit.references.length, 0),
      rejectedUnits: errors.filter(error => Number.isInteger(error.line)).length,
      invalidReferences: errors.length,
      duplicateReferences,
      incompleteReferences,
      unreferencedBlocks,
      bodyCharacters: units.reduce((count, unit) => count + unit.text.length, 0),
    },
  };
}

/** Split adjacent sentence+citation groups; whitespace alone keeps multiple citations on one sentence. */
function sentenceSegments(line) {
  const tokens = referenceTokens(line);
  if (tokens.length < 2) return [line];
  const segments = [];
  let start = 0;
  for (let index = 0; index < tokens.length - 1; index += 1) {
    const token = tokens[index];
    const next = tokens[index + 1];
    if (!line.slice(token.end, next.start).trim()) continue;
    segments.push(line.slice(start, token.end));
    start = token.end;
  }
  segments.push(line.slice(start));
  return segments.map(segment => segment.trim()).filter(Boolean);
}

/** Flat v3 projection: one conclusion sentence per unit, with no topic or scope metadata. */
function parseSentenceSummary({ summary, events, sessionId, foldId, chunks }) {
  const normalized = summary.replace(/\r\n?/g, '\n');
  const sourceLines = normalized.split('\n');
  const syntheticLines = [];
  const sourceLineMap = [];
  sourceLines.forEach((line, lineIndex) => {
    for (const segment of sentenceSegments(line)) {
      syntheticLines.push(segment);
      sourceLineMap.push(lineIndex + 1);
    }
  });
  const parsed = parseLegacySummary({
    summary: syntheticLines.join('\n'), events, sessionId, foldId, chunks,
  });
  const errors = parsed.errors.map(error => ({
    ...error,
    line: Number.isInteger(error.line) ? sourceLineMap[error.line - 1] : error.line,
  }));
  const units = [];
  for (const evidence of parsed.units) {
    const sourceLine = sourceLineMap[evidence.sourceLine - 1];
    if (citationSentenceCount(evidence.text) > 1) {
      errors.push({ code: 'unsplit-evidence-sentences', line: sourceLine });
      continue;
    }
    const unitId = `su-${sha256(JSON.stringify({ sessionId, foldId, sourceLine, text: evidence.text, references: evidence.references.map(referenceKey) })).slice(0, 24)}`;
    units.push({
      ...evidence,
      schemaVersion: SENTENCE_CITATION_SCHEMA_VERSION,
      unitId,
      unitIndex: units.length,
      sourceLine,
      summarySha256: sha256(normalized),
    });
  }
  return {
    units,
    topics: [],
    errors,
    summarySha256: sha256(normalized),
    rawSha256: sha256(JSON.stringify(events)),
    stats: {
      sourceLines: sourceLines.length,
      topics: 0,
      acceptedUnits: units.length,
      references: units.reduce((count, unit) => count + unit.references.length, 0),
      rejectedUnits: errors.filter(error => Number.isInteger(error.line)).length,
      invalidReferences: errors.length,
      duplicateReferences: parsed.stats.duplicateReferences,
      incompleteReferences: parsed.stats.incompleteReferences,
      unreferencedBlocks: parsed.stats.unreferencedBlocks,
      bodyCharacters: units.reduce((count, unit) => count + unit.text.length, 0),
    },
  };
}

/** Topic header + sentence-local evidence; scope never substitutes for evidence. */
function parseTopicSummary({ summary, events, sessionId, foldId, chunks }) {
  const normalized = summary.replace(/\r\n?/g, '\n');
  const units = [];
  const topics = [];
  const errors = [];
  const blocks = normalized.split(/\n\s*\n/);
  let cursor = 0;
  let duplicateReferences = 0;
  let incompleteReferences = 0;
  let unreferencedBlocks = 0;

  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const block = blocks[blockIndex];
    const blockOffset = normalized.indexOf(block, cursor);
    cursor = Math.max(cursor, blockOffset + block.length);
    const firstSourceLine = normalized.slice(0, Math.max(0, blockOffset)).split('\n').length;
    const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    let topicHeader = lines[0];
    let scopeMatch = topicHeader.match(TOPIC_SCOPE);
    let evidenceStart = 1;
    // Host models may place the title and its scope on two separate lines.
    if (!scopeMatch && lines.length > 2) {
      const scopeLine = lines[1];
      const candidate = scopeLine.match(TOPIC_SCOPE);
      const scopeOnly = scopeLine.replace(TOPIC_SCOPE, '').replace(/[：:]\s*$/, '').trim() === '';
      if (candidate && scopeOnly) {
        scopeMatch = candidate;
        topicHeader = `${topicHeader} ${scopeLine}`;
        evidenceStart = 2;
      }
    }
    if (!scopeMatch) {
      errors.push({ code: 'missing-topic-scope', line: firstSourceLine, block: blockIndex + 1 });
      continue;
    }
    const topicText = lines[0].replace(TOPIC_SCOPE, '').replace(/^#{1,6}\s*/, '').replace(/[：:]\s*$/, '').trim();
    const scopeTokens = scopeMatch[2].match(CITATION_REFERENCE_PATTERN) ?? [];
    const scopeProjection = parseLegacySummary({
      summary: `- 范围定位。 ${scopeTokens.join(' ')}`, events, sessionId, foldId, chunks,
    });
    if (!topicText || scopeTokens.length === 0 || scopeProjection.errors.length > 0 || scopeProjection.units.length !== 1) {
      errors.push({ code: 'invalid-topic-scope', line: firstSourceLine, block: blockIndex + 1, errors: scopeProjection.errors });
      continue;
    }
    const topic = {
      topicIndex: topics.length,
      topicText,
      topicHeader,
      scopeKind: scopeMatch[1],
      scopeReferences: scopeProjection.units[0].references,
    };
    topics.push(topic);
    for (let lineIndex = evidenceStart; lineIndex < lines.length; lineIndex += 1) {
      const evidenceLine = lines[lineIndex];
      const evidenceTokens = referenceTokens(evidenceLine);
      const interleaved = evidenceTokens.slice(1).some((token, index) => evidenceLine
        .slice(evidenceTokens[index].end, token.start).trim().length > 0);
      if (interleaved) {
        errors.push({
          code: 'interleaved-evidence-sentences',
          line: firstSourceLine + lineIndex,
          block: blockIndex + 1,
          blockLine: lineIndex + 1,
        });
        continue;
      }
      const parsed = parseLegacySummary({ summary: evidenceLine, events, sessionId, foldId, chunks });
      duplicateReferences += parsed.stats.duplicateReferences;
      incompleteReferences += parsed.stats.incompleteReferences;
      unreferencedBlocks += parsed.stats.unreferencedBlocks;
      errors.push(...parsed.errors.map(error => ({
        ...error,
        line: firstSourceLine + lineIndex,
        block: blockIndex + 1,
        blockLine: lineIndex + 1,
      })));
      if (parsed.units.length !== 1) {
        // A prose-only line is an unreferenced block, not an invalid citation.
        if (parsed.errors.length === 0 && parsed.stats.unreferencedBlocks === 0) {
          errors.push({ code: 'missing-sentence-evidence', line: firstSourceLine + lineIndex, block: blockIndex + 1, blockLine: lineIndex + 1 });
        }
        continue;
      }
      const evidence = parsed.units[0];
      const unitId = `tu-${sha256(JSON.stringify({ sessionId, foldId, topicText, text: evidence.text, references: evidence.references.map(referenceKey) })).slice(0, 24)}`;
      units.push({
        ...evidence,
        schemaVersion: TOPIC_CITATION_SCHEMA_VERSION,
        unitId,
        unitIndex: units.length,
        sourceLine: firstSourceLine + lineIndex,
        topicIndex: topic.topicIndex,
        topicText,
        topicHeader,
        scopeKind: topic.scopeKind,
        scopeReferences: topic.scopeReferences,
        embeddingText: `${topicText}\n${evidence.text}`,
        displayText: `${topicHeader}\n${evidence.displayText}`,
        summarySha256: sha256(normalized),
      });
    }
  }

  return {
    units,
    topics,
    errors,
    summarySha256: sha256(normalized),
    rawSha256: sha256(JSON.stringify(events)),
    stats: {
      sourceLines: normalized.split('\n').length,
      topics: topics.length,
      acceptedUnits: units.length,
      references: units.reduce((count, unit) => count + unit.references.length, 0),
      rejectedUnits: errors.filter(error => Number.isInteger(error.line)).length,
      invalidReferences: errors.length,
      duplicateReferences,
      incompleteReferences,
      unreferencedBlocks,
      bodyCharacters: units.reduce((count, unit) => count + unit.text.length, 0),
    },
  };
}

function validateEvidencePrecision(projection) {
  let scopeOnlyEvidenceUnits = 0;
  for (const topic of projection.topics) {
    if (topic.scopeReferences.length !== 1) continue;
    const scope = topic.scopeReferences[0];
    if (scope.seqEnd <= scope.seqStart) continue;
    const topicUnits = projection.units.filter(unit => unit.topicIndex === topic.topicIndex);
    if (topicUnits.length < 2) continue;
    const scopeKey = referenceKey(scope);
    const allCopyScope = topicUnits.every(unit => unit.references.length === 1
      && referenceKey(unit.references[0]) === scopeKey);
    if (!allCopyScope) continue;
    scopeOnlyEvidenceUnits += topicUnits.length;
    projection.errors.push({
      code: 'scope-only-evidence',
      line: topicUnits[0].sourceLine,
      block: topic.topicIndex + 1,
      unitCount: topicUnits.length,
      reference: scope,
    });
  }
  projection.stats.scopeOnlyEvidenceUnits = scopeOnlyEvidenceUnits;
  projection.stats.rejectedUnits = projection.errors.filter(error => Number.isInteger(error.line)).length;
  projection.stats.invalidReferences = projection.errors.length;
  return projection;
}

/** Project a complete host summary into retrieval units without modifying the source summary. */
export function parseCitationSummary({ summary, events, sessionId, foldId, chunks = null }) {
  if (typeof summary !== 'string') throw new TypeError('citation summary must be text');
  if (!Array.isArray(events)) throw new TypeError('citation summary requires complete raw events');
  const resolvedChunks = Array.isArray(chunks) ? chunks : buildRawChunks(String(sessionId), events).chunks;
  const normalized = summary.replace(/\r\n?/g, '\n');
  const args = { summary: normalized, events, sessionId, foldId, chunks: resolvedChunks };
  const projection = TOPIC_SCOPE.test(normalized) ? parseTopicSummary(args) : parseSentenceSummary(args);
  return validateEvidencePrecision(projection);
}
