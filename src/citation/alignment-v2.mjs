import { hashJsonStringBody } from './json-hash.mjs';
import { createHash } from 'node:crypto';
import { BM25Index } from '../memory/bm25.mjs';
import { tokenize } from '../memory/tokenize.mjs';
import { cosine, textSegments, sha256, parseBackgroundFirst } from './background-first.mjs';
import { SENTENCE_CITATION_SCHEMA_VERSION } from './parse.mjs';

/**
 * Program-side alignment of background-first conclusions to raw natural turns.
 * The Host never supplies coordinates, so every citation comes from here.
 */
export const CITATION_ALIGNMENT_VERSION = 'alignment-v2';

/** Auto-materialization gate for a second turn; below it the candidate stays diagnostic. */
export const MULTI_TURN_GATE = Object.freeze({
  supportScore: 0.65,
  clauseGap: 0.10,
  margin: 0.05,
  lexicalCoverage: 0.50,
  novelTokens: 2,
});

const unique = values => [...new Set(values)];
const coverage = (values, predicate) => values.length === 0 ? null : values.filter(predicate).length / values.length;

function anchors(text) {
  const source = String(text);
  const keyValues = [];
  for (const match of source.matchAll(/([A-Za-z][A-Za-z0-9]*)\s*=\s*(\d+|null)/gi)) {
    keyValues.push(`${match[1].toLowerCase()}=${match[2].toLowerCase()}`);
  }
  return {
    numbers: unique(source.match(/\d+(?:\.\d+)*/g) ?? []).map(value => value.toLowerCase()),
    keyValues: unique(keyValues),
    entities: unique(source.match(/\bT\d+\b/gi) ?? []).map(value => value.toLowerCase()),
    ordinals: unique([...source.matchAll(/第\s*(\d+)\s*轮/g)].map(match => `第${match[1]}轮`)),
    responses: unique(source.match(/\[[^\]\n]+\]\s*y\s*—\s*仍在\s*T\d+/gi) ?? [])
      .map(value => value.toLowerCase().replace(/\s+/g, '')),
  };
}

function normalizeRaw(text) {
  return String(text).toLowerCase().replace(/"([a-z][a-z0-9]*)"\s*:\s*(\d+|null)/gi, '$1=$2');
}

function rankRows(rows, field) {
  return new Map([...rows].sort((a, b) => b[field] - a[field] || a.turnId.localeCompare(b.turnId))
    .map((row, index) => [row.turnId, index + 1]));
}

/**
 * v2 adds exact numeric/state constraints and conservative multi-turn evidence.
 * RRF still proposes semantic candidates; no old summary or previous context is indexed.
 */
export async function alignUnitsToRawTurnsV2({ units, turnDocs, embedder, topK = 5, rrfK = 60, directWindow = 0.05 }) {
  if (typeof embedder !== 'function') throw new TypeError('citation alignment: embedder required');
  const bm25 = new BM25Index().build(turnDocs.map(turn => ({
    turn: turn.turnId, seqStart: turn.seqStart, seqEnd: turn.seqEnd, text: turn.text,
  })));
  const turnById = new Map(turnDocs.map(turn => [turn.turnId, turn]));
  const normalizedRaw = new Map();
  function rawText(turnId) {
    if (!normalizedRaw.has(turnId)) normalizedRaw.set(turnId, normalizeRaw(turnById.get(turnId).text));
    return normalizedRaw.get(turnId);
  }

  // Reduce segment vectors into per-turn maxima as they arrive. A BGE result
  // contains 512 doubles and a long tool response can have thousands of segments.
  const requests = [];
  const queries = [];
  const queryFor = async text => {
    const query = { text, vector: await embedder(text, 'query'), scores: new Float64Array(turnDocs.length).fill(-Infinity) };
    queries.push(query);
    return query;
  };
  for (const unit of units) {
    const main = await queryFor(unit.text);
    const clauses = [];
    for (const part of unit.text.split(/[，；]/)) {
      const clause = part.trim().replace(/。$/, '');
      if (new Set(tokenize(clause).filter(token => token.length >= 2)).size >= 2) {
        clauses.push(await queryFor(clause));
      }
    }
    requests.push({ unit, main, clauses });
  }
  for (const [index, turn] of turnDocs.entries()) {
    for (const text of textSegments(turn.text)) {
      const vector = await embedder(text, 'document');
      for (const query of queries) {
        query.scores[index] = Math.max(query.scores[index], cosine(query.vector, vector));
      }
    }
  }

  for (const query of queries) query.vector = null;

  function rank({ text, scores }) {
    const bmHits = new Map(bm25.search(text, { topK: turnDocs.length }).map(hit => [hit.turn, hit]));
    const queryAnchors = anchors(text);
    const hasAnchors = Object.values(queryAnchors).some(values => values.length);
    const rows = turnDocs.map((turn, index) => {
      const raw = hasAnchors ? rawText(turn.turnId) : '';
      const numberCoverage = coverage(queryAnchors.numbers, value => raw.includes(value));
      const keyValueCoverage = coverage(queryAnchors.keyValues, value => raw.includes(value));
      const entityCoverage = coverage(queryAnchors.entities, value => raw.includes(value));
      const compactRaw = queryAnchors.ordinals.length || queryAnchors.responses.length ? raw.replace(/\s+/g, '') : raw;
      const ordinalCoverage = coverage(queryAnchors.ordinals, value => compactRaw.includes(value));
      const responseCoverage = coverage(queryAnchors.responses, value => compactRaw.includes(value));
      return {
        turnId: turn.turnId,
        seqStart: turn.seqStart,
        seqEnd: turn.seqEnd,
        bm25: Number(bmHits.get(turn.turnId)?.score ?? 0),
        lexicalCoverage: Number(bmHits.get(turn.turnId)?.coverage ?? 0),
        cosine: scores[index],
        numberCoverage,
        keyValueCoverage,
        entityCoverage,
        ordinalCoverage,
        responseCoverage,
      };
    });
    const bmRanks = rankRows(rows, 'bm25');
    const cosineRanks = rankRows(rows, 'cosine');
    for (const row of rows) {
      row.bmRank = bmRanks.get(row.turnId);
      row.cosineRank = cosineRanks.get(row.turnId);
      row.rrf = 1 / (rrfK + row.bmRank) + 1 / (rrfK + row.cosineRank);
    }
    const maxRrf = Math.max(...rows.map(row => row.rrf));
    for (const row of rows) {
      row.baselineSupport = 0.45 * row.cosine
        + 0.25 * (row.bm25 / (row.bm25 + 3))
        + 0.20 * row.lexicalCoverage
        + 0.10 * (row.rrf / maxRrf);
      const numberFactor = row.numberCoverage === null ? 1 : 0.25 + 0.75 * row.numberCoverage;
      const keyValueFactor = row.keyValueCoverage === null ? 1 : 0.20 + 0.80 * row.keyValueCoverage;
      const entityFactor = row.entityCoverage === null ? 1 : 0.40 + 0.60 * row.entityCoverage;
      const ordinalFactor = row.ordinalCoverage === null ? 1 : 0.20 + 0.80 * row.ordinalCoverage;
      const responseFactor = row.responseCoverage === null ? 1 : 0.10 + 0.90 * row.responseCoverage;
      row.adjustedSupport = row.baselineSupport * numberFactor * keyValueFactor * entityFactor * ordinalFactor * responseFactor;
      row.constraintsComplete = [row.numberCoverage, row.keyValueCoverage, row.entityCoverage, row.ordinalCoverage, row.responseCoverage]
        .every(value => value === null || value === 1);
    }
    rows.sort((a, b) => b.adjustedSupport - a.adjustedSupport || b.rrf - a.rrf || a.turnId.localeCompare(b.turnId));
    const selected = rows[0];
    const margin = selected.adjustedSupport - (rows[1]?.adjustedSupport ?? 0);
    return {
      rows,
      selected,
      margin,
      choiceReason: 'highest-constrained-support',
    };
  }

  function resultFromRank(unit, ranked) {
    const { selected, margin, rows, choiceReason } = ranked;
    return {
      ...unit,
      reference: { seqStart: selected.seqStart, seqEnd: selected.seqEnd, turnId: selected.turnId },
      references: [{ seqStart: selected.seqStart, seqEnd: selected.seqEnd, turnId: selected.turnId }],
      alignmentKind: 'single-turn',
      supportScore: selected.adjustedSupport,
      baselineSupport: selected.baselineSupport,
      margin,
      choiceReason,
      reviewFlag: margin < 0.03 || selected.adjustedSupport < 0.55 || !selected.constraintsComplete,
      candidates: rows.slice(0, topK),
    };
  }

  const results = [];
  for (const { unit, main, clauses } of requests) {
    const ranked = rank(main);
    const result = resultFromRank(unit, ranked);
    const primaryTurnId = result.reference.turnId;
    const secondaryByTurn = new Map();
    const clauseDiagnostics = [];
    for (const query of clauses) {
      const clause = query.text;
      const clauseRanked = rank(query);
      const selected = clauseRanked.selected;
      const primaryClauseRow = clauseRanked.rows.find(row => row.turnId === primaryTurnId);
      const clauseGap = selected.adjustedSupport - (primaryClauseRow?.adjustedSupport ?? 0);
      const diagnostic = {
        clause,
        turnId: selected.turnId,
        supportScore: selected.adjustedSupport,
        clauseGap,
        clauseMargin: clauseRanked.margin,
        lexicalCoverage: selected.lexicalCoverage,
      };
      clauseDiagnostics.push(diagnostic);
      if (anchors(unit.text).responses.length > 0 || /判定|认为|说明|建议/.test(clause)) continue;
      // Weak clause evidence may propose a review candidate, but can never be materialized directly.
      if (selected.turnId === primaryTurnId || selected.adjustedSupport < 0.45 || selected.bm25 <= 0
        || selected.lexicalCoverage < 0.15 || clauseGap <= 0 || clauseRanked.margin < 0.015) continue;
      const primaryRaw = rawText(primaryTurnId);
      const secondaryRaw = rawText(selected.turnId);
      const clauseTokens = [...new Set(tokenize(clause))].filter(token => token.length >= 2);
      const novelTokens = clauseTokens.filter(token => !primaryRaw.includes(token) && secondaryRaw.includes(token));
      if (novelTokens.length === 0) continue;
      const fullRow = ranked.rows.find(row => row.turnId === selected.turnId);
      const fullRank = ranked.rows.findIndex(row => row.turnId === selected.turnId) + 1;
      if (!fullRow || (fullRank > 8 && fullRow.adjustedSupport < ranked.rows[0].adjustedSupport - 0.20)) continue;
      const autoMaterializable = selected.adjustedSupport >= MULTI_TURN_GATE.supportScore
        && clauseGap >= MULTI_TURN_GATE.clauseGap
        && clauseRanked.margin >= MULTI_TURN_GATE.margin
        && selected.lexicalCoverage >= MULTI_TURN_GATE.lexicalCoverage
        && novelTokens.length >= MULTI_TURN_GATE.novelTokens;
      const evidence = { ...diagnostic, novelTokens, fullConclusionRank: fullRank, autoMaterializable };
      const aggregate = secondaryByTurn.get(selected.turnId) ?? {
        turnId: selected.turnId,
        clauses: [],
        clauseCount: 0,
        supportScore: 0,
        maxSupportScore: 0,
        autoMaterializable: false,
      };
      aggregate.clauses.push(evidence);
      aggregate.clauseCount = aggregate.clauses.length;
      aggregate.supportScore += evidence.supportScore;
      aggregate.maxSupportScore = Math.max(aggregate.maxSupportScore, evidence.supportScore);
      aggregate.autoMaterializable ||= autoMaterializable;
      secondaryByTurn.set(selected.turnId, aggregate);
    }
    result.clauseDiagnostics = clauseDiagnostics;
    const secondary = [...secondaryByTurn.values()]
      .sort((a, b) => Number(b.autoMaterializable) - Number(a.autoMaterializable)
        || b.clauseCount - a.clauseCount || b.supportScore - a.supportScore);
    result.multiTurnEvidence = secondary;
    if (secondary.length > 0) {
      const candidateReferences = [result.reference, ...secondary.map(candidate => {
        const turn = turnById.get(candidate.turnId);
        return { seqStart: turn.seqStart, seqEnd: turn.seqEnd, turnId: turn.turnId };
      })].sort((a, b) => a.seqStart - b.seqStart);
      result.candidateReferences = candidateReferences;
      // High precision is more important than completing every multi-turn citation automatically.
      if (secondary.length === 1 && secondary[0].autoMaterializable) {
        const extra = turnById.get(secondary[0].turnId);
        result.references = [
          { seqStart: result.reference.seqStart, seqEnd: result.reference.seqEnd, turnId: primaryTurnId },
          { seqStart: extra.seqStart, seqEnd: extra.seqEnd, turnId: extra.turnId },
        ].sort((a, b) => a.seqStart - b.seqStart);
        result.alignmentKind = 'multi-turn';
      } else {
        // Keep only the primary coordinate in the materialized citation; candidates remain diagnostic data.
        result.alignmentKind = 'multi-turn-candidate';
        result.reviewFlag = true;
      }
    }
    results.push(result);
  }
  return results;
}

/** Content identity of the new background chain, independent of fold-local evidence coordinates. */
export function citationContextHash(backgrounds = []) {
  return sha256(JSON.stringify(backgrounds.map(background => ({
    slot: Number(background.slot), text: String(background.text ?? '').trim(),
  }))));
}

/** Coverage of the raw natural turns visible in this fold; gaps are review, never failure. */
export function citationCoverage(turnDocs, aligned) {
  const covered = new Set();
  for (const result of aligned) for (const reference of result.references) covered.add(reference.turnId);
  const turns = turnDocs.map(turn => ({
    turnId: turn.turnId,
    seqStart: turn.seqStart,
    seqEnd: turn.seqEnd,
    status: covered.has(turn.turnId) ? 'covered' : 'coverage-incomplete',
  }));
  const incomplete = turns.filter(turn => turn.status === 'coverage-incomplete');
  return {
    rawTurnCount: turns.length,
    coveredTurnCount: turns.length - incomplete.length,
    incomplete: incomplete.length,
    turns,
  };
}

/** Rebuild the summary the Host would have produced, with real citations appended. */
export function materializeBackgroundSummary({ backgrounds, aligned }) {
  const lines = [];
  for (const background of backgrounds) {
    lines.push(`[Background ${background.slot}]`);
    lines.push(background.text);
    lines.push('');
  }
  lines.push('[Facts]');
  for (const result of aligned) {
    const citations = result.references
      .map(reference => `[seq ${reference.seqStart}-${reference.seqEnd}｜${reference.turnId}]`)
      .join(' ');
    lines.push(`[Background ${result.backgroundSlot}]${result.text} ${citations}`.trim());
  }
  return lines.join('\n');
}

/**
 * Parse a background-first Host response, align every conclusion to raw natural
 * turns and assemble the citation projection. Structural defects are returned
 * as `errors`; alignment gaps only raise review flags.
 */
export async function buildBackgroundFirstProjection({
  summary, sessionId, foldId, turnDocs, embedder, from = null, to = null, topK = 5, allowForgottenEmpty = false,
}) {
  if (!Array.isArray(turnDocs)) throw new TypeError('citation alignment: turnDocs required');
  const parsed = parseBackgroundFirst({ summary, foldId, allowForgottenEmpty });
  if (parsed.errors.length > 0) return { errors: parsed.errors, parsed };
  const visible = turnDocs.filter(turn => (from === null || Number(turn.seqEnd) >= from)
    && (to === null || Number(turn.seqStart) <= to));
  if (visible.length === 0) return { errors: [{ code: 'empty-raw-view' }], parsed };
  const aligned = parsed.units.length === 0
    ? []
    : await alignUnitsToRawTurnsV2({ units: parsed.units, turnDocs: visible, embedder, topK });
  const coverageState = citationCoverage(visible, aligned);
  const summarySha256 = sha256(parsed.normalized);
  // Preserve JSON.stringify(visible) byte for byte without joining the entire fold twice.
  const rawHash = createHash('sha256').update('[');
  for (const [index, turn] of visible.entries()) {
    if (index) rawHash.update(',');
    // Split only the internal shape. Custom documents keep their field order.
    if (typeof turn.text === 'string' && turn.text.length > 16384 &&
        Object.keys(turn).length === 4 && Object.keys(turn).join(',') === 'turnId,seqStart,seqEnd,text' && !turn.toJSON
        && typeof turn.turnId === 'string' && Number.isInteger(turn.seqStart) && Number.isInteger(turn.seqEnd)) {
      const { turnId, seqStart, seqEnd, text } = turn;
      rawHash.update(JSON.stringify({ turnId, seqStart, seqEnd }).slice(0, -1)).update(',"text":"');
      hashJsonStringBody(rawHash, text);
      rawHash.update('"}');
    } else rawHash.update(JSON.stringify(turn));
  }
  const rawSha256 = rawHash.update(']').digest('hex');
  const units = aligned.map((result, index) => {
    const carriesDiagnostics = result.alignmentKind !== 'single-turn';
    return {
      schemaVersion: SENTENCE_CITATION_SCHEMA_VERSION,
      unitId: result.unitId,
      sessionId: String(sessionId),
      foldId: String(foldId),
      unitIndex: index,
      sourceLine: result.sourceLine,
      conclusionIndex: result.conclusionIndex,
      text: result.text,
      embeddingText: result.text,
      displayText: result.text,
      references: result.references,
      backgroundSlot: result.backgroundSlot,
      backgroundKey: result.backgroundKey,
      alignmentKind: result.alignmentKind,
      supportScore: result.supportScore,
      baselineSupport: result.baselineSupport,
      margin: result.margin,
      choiceReason: result.choiceReason,
      reviewFlag: result.reviewFlag,
      ...(carriesDiagnostics ? {
        candidateReferences: result.candidateReferences,
        clauseDiagnostics: result.clauseDiagnostics,
      } : {}),
      summarySha256,
    };
  });
  const reviewUnits = units.filter(unit => unit.reviewFlag).length;
  const multiTurn = units.filter(unit => unit.alignmentKind === 'multi-turn').length;
  const multiTurnCandidates = units.filter(unit => unit.alignmentKind === 'multi-turn-candidate').length;
  const reasons = [];
  const warnings = parsed.warnings ?? [];
  if (reviewUnits > 0) reasons.push('alignment-review');
  if (coverageState.incomplete > 0) reasons.push('coverage-incomplete');
  if (warnings.some(warning => ['too-many-backgrounds', 'background-too-long', 'summary-budget-exceeded'].includes(warning.code))) {
    reasons.push('background-budget-review');
  }
  if (warnings.some(warning => warning.code === 'empty-background-membership')) {
    reasons.push('background-membership-review');
  }
  if (warnings.some(warning => ['background-coordinate-stripped', 'conclusion-coordinate-stripped'].includes(warning.code))) {
    reasons.push('host-coordinate-stripped');
  }
  const review = {
    required: reasons.length > 0, reasons, reviewUnits,
    coverageIncomplete: coverageState.incomplete, warnings,
  };
  const projection = {
    units,
    topics: [],
    errors: [],
    summarySha256,
    rawSha256,
    rawViewSha256: rawSha256,
    backgrounds: parsed.backgrounds.map(background => ({
      slot: background.slot,
      backgroundKey: background.backgroundKey,
      text: background.text,
      memberCount: background.memberCount,
    })),
    contextHash: citationContextHash(parsed.backgrounds),
    coverage: coverageState,
    review,
    alignmentVersion: CITATION_ALIGNMENT_VERSION,
    stats: {
      sourceLines: parsed.normalized.split('\n').length,
      topics: parsed.backgrounds.length,
      backgrounds: parsed.backgrounds.length,
      acceptedUnits: units.length,
      references: units.reduce((count, unit) => count + unit.references.length, 0),
      rejectedUnits: 0,
      invalidReferences: 0,
      duplicateReferences: 0,
      incompleteReferences: 0,
      unreferencedBlocks: 0,
      bodyCharacters: units.reduce((count, unit) => count + unit.text.length, 0),
      multiTurn,
      multiTurnCandidates,
      reviewUnits,
      coverageIncomplete: coverageState.incomplete,
      rawTurns: coverageState.rawTurnCount,
      coveredTurns: coverageState.coveredTurnCount,
      alignmentVersion: CITATION_ALIGNMENT_VERSION,
    },
  };
  return {
    errors: [],
    parsed,
    projection,
    coverage: coverageState,
    review,
    materializedText: materializeBackgroundSummary({ backgrounds: parsed.backgrounds, aligned }),
  };
}
