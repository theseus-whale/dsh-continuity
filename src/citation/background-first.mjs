import { createHash } from 'node:crypto';
import { citationSentenceTerminated, maskInlineCode } from './parse.mjs';

/**
 * Background-first summary contract.
 *
 * The Host only writes local, human-readable handles:
 *   [Background N] then the background text for that block
 *   [Facts] then one conclusion per line, each line shaped [Background N]结论句。
 * Coordinate literals discussed as historical facts remain ordinary text. Only
 * a formal evidence suffix after sentence-ending punctuation is stripped with a
 * warning; the program aligns every conclusion to raw natural turns afterwards.
 * The former Chinese markers are intentionally rejected: there is one wire format.
 */
export const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
// Prompt-side quality targets, not rejection gates. Output token limits bound resources.
export const CITATION_BACKGROUND_LIMITS = Object.freeze({
  maxBackgrounds: 6,
  maxPerBackgroundChars: 160,
  maxTotalSummaryChars: 2048,
});
const BACKGROUND = /^\[Background (\d+)\]\s*(.*)$/;
const CONCLUSION_SECTION = /^\[Facts\]\s*$/m;
const LEGACY_FORMAT = /(?:【(?:背景｜\d+|结论)】|\[Conclusion\])/;
const SEQ_REFERENCE = String.raw`\[\s*seq\s+\d+(?:\s*[-–—]\s*\d+)?\s*｜\s*(?:raw|turn-\d+)(?:\s*｜\s*(?:chunkIndex=\d+|chunk=[0-9a-fA-F-]+)){0,2}\s*\]`;
const SEQUENCE_COORDINATE = new RegExp(`(?:^|[。！？!?])(?:\\s*[；;]?\\s*${SEQ_REFERENCE})+\\s*$`, 'i');
const TURN_COORDINATE = /(?:^|[。！？!?])\s*｜\s*turn-\d+\s*$/i;
const CONTEXT_COORDINATE = /(?:^|[。！？!?])\s*｜\s*context[-_\s]?(?:id|unit)[-_:=\s][^\s｜]+\s*$/i;
const COORDINATE_SUFFIXES = [
  ['seq', SEQUENCE_COORDINATE],
  ['turnId', TURN_COORDINATE],
  ['contextId', CONTEXT_COORDINATE],
];

function coordinateSuffix(text) {
  const source = maskInlineCode(String(text));
  for (const [kind, pattern] of COORDINATE_SUFFIXES) {
    const match = source.match(pattern);
    if (match) return { kind, match };
  }
  return null;
}

/** True only for a formal evidence suffix, not a coordinate stated as a fact. */
export function hostCoordinate(text) {
  return coordinateSuffix(text)?.kind ?? null;
}

/** Remove only an exact trailing evidence suffix; historical mentions stay verbatim. */
export function stripHostCoordinate(text) {
  let value = String(text);
  const kinds = [];
  for (let count = 0; count < 4; count += 1) {
    const found = coordinateSuffix(value);
    if (!found) break;
    const punctuation = /^[。！？!?]/.test(found.match[0]) ? 1 : 0;
    value = value.slice(0, found.match.index + punctuation).trimEnd();
    kinds.push(found.kind);
  }
  return { text: value, kinds };
}

/**
 * Parse one Host response. Never throws for bad output: every structural defect
 * is returned as an error row so the caller can retry with diagnostics.
 */
export function parseBackgroundFirst({ summary, foldId, allowForgottenEmpty = false }) {
  const normalized = String(summary ?? '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const warnings = [];
  if (allowForgottenEmpty && normalized.trim() === '[Facts]\n(none after forgotten exclusions)') {
    return { backgrounds: [], units: [], normalized, warnings, errors: [] };
  }
  if (LEGACY_FORMAT.test(normalized)) {
    return {
      backgrounds: [], units: [], normalized, warnings,
      errors: [{ code: 'legacy-format-forbidden', line: lines.findIndex(line => LEGACY_FORMAT.test(line)) + 1 }],
    };
  }
  const sectionIndex = lines.findIndex(line => CONCLUSION_SECTION.test(line.trim()));
  if (sectionIndex < 0) {
    return {
      backgrounds: [], units: [], normalized, warnings,
      errors: [{ code: 'missing-conclusion-section', line: 1 }],
    };
  }
  if (lines.slice(sectionIndex + 1).some(line => CONCLUSION_SECTION.test(line.trim()))) {
    return {
      backgrounds: [], units: [], normalized, warnings,
      errors: [{ code: 'duplicate-conclusion-section', line: sectionIndex + 1 }],
    };
  }
  const backgrounds = [];
  const units = [];
  const errors = [];
  const bySlot = new Map();
  let current = null;
  lines.slice(0, sectionIndex).forEach((sourceLine, index) => {
    const line = sourceLine.trim();
    if (!line) return;
    const match = line.match(BACKGROUND);
    if (match) {
      const slot = Number(match[1]);
      if (bySlot.has(slot)) {
        errors.push({ code: 'duplicate-background-slot', line: index + 1, slot });
        current = null;
        return;
      }
      current = { slot, sourceLines: match[2].trim() ? [match[2].trim()] : [], line: index + 1 };
      bySlot.set(slot, current);
      backgrounds.push(current);
      return;
    }
    if (!current) {
      errors.push({ code: 'background-text-before-declaration', line: index + 1, text: line });
      return;
    }
    current.sourceLines.push(line);
  });
  for (const background of backgrounds) {
    const sourceText = background.sourceLines.join('\n').trim();
    delete background.sourceLines;
    const stripped = stripHostCoordinate(sourceText);
    background.text = stripped.text;
    for (const kind of stripped.kinds) {
      warnings.push({ code: 'background-coordinate-stripped', slot: background.slot, kind, line: background.line });
    }
    if (!background.text) {
      errors.push({ code: 'empty-background', slot: background.slot, line: background.line });
      continue;
    }
    if (background.text.length > CITATION_BACKGROUND_LIMITS.maxPerBackgroundChars) {
      warnings.push({
        code: 'background-too-long', slot: background.slot, line: background.line,
        characters: background.text.length, limit: CITATION_BACKGROUND_LIMITS.maxPerBackgroundChars,
      });
    }
    background.backgroundKey = sha256(JSON.stringify({ foldId, slot: background.slot, text: background.text }));
  }
  if (backgrounds.length > CITATION_BACKGROUND_LIMITS.maxBackgrounds) {
    warnings.push({ code: 'too-many-backgrounds', count: backgrounds.length, limit: CITATION_BACKGROUND_LIMITS.maxBackgrounds });
  }
  if (backgrounds.length === 0) errors.push({ code: 'missing-background', line: 1 });

  lines.slice(sectionIndex + 1).forEach((sourceLine, index) => {
    const line = sourceLine.trim();
    const lineNumber = sectionIndex + index + 2;
    if (!line) return;
    const match = line.match(BACKGROUND);
    if (!match || !match[2].trim()) {
      errors.push({ code: 'invalid-conclusion-handle', line: lineNumber, text: line });
      return;
    }
    const slot = Number(match[1]);
    const stripped = stripHostCoordinate(match[2].trim());
    const text = stripped.text;
    const background = bySlot.get(slot);
    if (!background || !background.backgroundKey) {
      errors.push({ code: 'unknown-background-handle', slot, line: lineNumber, text: line });
      return;
    }
    for (const kind of stripped.kinds) {
      warnings.push({ code: 'conclusion-coordinate-stripped', kind, line: lineNumber });
    }
    // A line is one Fact when its sentences jointly describe the same item.
    // Do not split on punctuation: a limitation or consequence may need its own sentence.
    if (!text || !citationSentenceTerminated(text)) {
      errors.push({ code: 'invalid-conclusion-sentence', line: lineNumber, text });
      return;
    }
    units.push({
      unitId: `bu-${sha256(JSON.stringify({ foldId, slot, text, line: lineNumber })).slice(0, 24)}`,
      sourceLine: lineNumber,
      conclusionIndex: units.length + 1,
      backgroundSlot: slot,
      backgroundKey: background.backgroundKey,
      backgroundText: background.text,
      text,
    });
  });
  const backgroundCharacters = backgrounds.reduce((total, background) => total + background.text.length, 0);
  const conclusionCharacters = units.reduce((total, unit) => total + unit.text.length, 0);
  const summaryCharacters = backgroundCharacters + conclusionCharacters;
  if (summaryCharacters > CITATION_BACKGROUND_LIMITS.maxTotalSummaryChars) {
    warnings.push({
      code: 'summary-budget-exceeded', characters: summaryCharacters,
      backgroundCharacters, conclusionCharacters, limit: CITATION_BACKGROUND_LIMITS.maxTotalSummaryChars,
    });
  }
  if (errors.length === 0) {
    for (const background of backgrounds) {
      background.memberCount = units.filter(unit => unit.backgroundKey === background.backgroundKey).length;
      if (background.memberCount > 0) continue;
      if (units.length === 0) {
        errors.push({ code: 'empty-background-membership', slot: background.slot, line: background.line });
      } else {
        warnings.push({ code: 'empty-background-membership', action: 'dropped', slot: background.slot, line: background.line });
      }
    }
  }
  const cleaned = backgrounds.filter(background => background.memberCount > 0)
    .map(({ sourceLines, ...rest }) => rest);
  return { backgrounds: cleaned, units, errors, warnings, normalized };
}

export const cosine = (left, right) => {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] ** 2;
    rightNorm += right[index] ** 2;
  }
  return leftNorm && rightNorm ? dot / Math.sqrt(leftNorm * rightNorm) : 0;
};

export function textSegments(text, maxChars = 1800) {
  const source = String(text);
  if (source.length <= maxChars) return [source];
  const segments = [];
  let rest = source;
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars);
    const split = Math.max(window.lastIndexOf('\n'), window.lastIndexOf('。'));
    const at = split >= maxChars * 0.55 ? split + 1 : maxChars;
    segments.push(rest.slice(0, at));
    rest = rest.slice(at);
  }
  if (rest.trim()) segments.push(rest);
  return segments;
}
