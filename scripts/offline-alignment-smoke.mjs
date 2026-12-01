/**
 * One-off offline smoke for the background-first + alignment-v2 pipeline.
 *
 * Reads the static fixture set produced by the context-handle experiment and
 * checks that the new package code can (a) parse the three-block/background-first
 * fixture, (b) align its conclusions against the raw natural turns, and
 * (c) read the 31 human-labelled conclusions. Metrics are reported for
 * comparison only; this script does not try to reproduce the old run.
 *
 * Run: node scripts/offline-alignment-smoke.mjs [fixtureDir]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBackgroundFirst } from '../src/citation/background-first.mjs';
import { alignUnitsToRawTurnsV2, citationCoverage } from '../src/citation/alignment-v2.mjs';
import { tokenize } from '../src/memory/tokenize.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const positional = process.argv.slice(2).filter(argument => !argument.startsWith('--'));
const fixtureDir = positional[0]
  ?? path.resolve(here, '..', '..', '..', 'context-handle-static');

const hashToken = token => [...token].reduce((sum, ch) => (sum * 31 + ch.codePointAt(0)) % 1000003, 7);
/** Deterministic lexical stand-in for the retrieval embedder; no model, no network. */
const embedder = async text => {
  const vector = new Array(256).fill(0);
  for (const token of tokenize(text)) vector[hashToken(token) % 256] += 1;
  const norm = Math.hypot(...vector) || 1;
  return vector.map(value => value / norm);
};

const readJson = name => JSON.parse(fs.readFileSync(path.join(fixtureDir, name), 'utf8'));
const fixture = fs.readFileSync(path.join(fixtureDir, 'background-first-fixture.md'), 'utf8');
const turnDocs = readJson('raw-turns.json');
const labels = readJson('audit-labels.json');
const labelsById = new Map(labels.rows.map(row => [row.sourceLine, row]));

const parsed = parseBackgroundFirst({ summary: fixture, foldId: 'shadow22-smoke' });
if (parsed.errors.length > 0) {
  console.error(JSON.stringify({ status: 'FAIL', stage: 'parse', errors: parsed.errors.slice(0, 10) }, null, 2));
  process.exit(1);
}
const aligned = await alignUnitsToRawTurnsV2({ units: parsed.units, turnDocs, embedder });
const coverage = citationCoverage(turnDocs, aligned);

const rows = aligned.map(result => {
  const label = labelsById.get(result.conclusionIndex) ?? null;
  const predicted = result.references.map(reference => reference.turnId);
  const expected = label?.correctTurnIds ?? null;
  const sameSet = expected !== null
    && predicted.length === expected.length
    && predicted.every(turnId => expected.includes(turnId));
  return {
    conclusionIndex: result.conclusionIndex,
    backgroundSlot: result.backgroundSlot,
    text: result.text.slice(0, 32),
    predicted,
    expected,
    alignmentKind: result.alignmentKind,
    reviewFlag: result.reviewFlag,
    support: Number(result.supportScore.toFixed(3)),
    margin: Number(result.margin.toFixed(3)),
    exact: label ? sameSet : null,
  };
});
const labelled = rows.filter(row => row.expected !== null);
const report = {
  status: labelled.length === 31 ? 'PASS' : 'INCOMPLETE',
  fixtureDir,
  backgrounds: parsed.backgrounds.length,
  units: parsed.units.length,
  rawTurns: turnDocs.length,
  humanLabels: labels.rows.length,
  humanLabelsRead: labelled.length,
  labelledExactMatch: labelled.filter(row => row.exact).length,
  alignmentKinds: rows.reduce((counts, row) => {
    counts[row.alignmentKind] = (counts[row.alignmentKind] ?? 0) + 1;
    return counts;
  }, {}),
  reviewUnits: rows.filter(row => row.reviewFlag).length,
  coverage,
  note: 'Lexical stand-in embedder: exact-match count is informational, not the old metric.',
};
const summaryOnly = process.argv.includes('--summary');
console.log(JSON.stringify(summaryOnly ? { report } : { report, rows }, null, 2));
if (report.status !== 'PASS') process.exit(2);
