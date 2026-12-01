/** Offline regression of the package aligner with the real local BGE model. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseBackgroundFirst } from '../src/citation/background-first.mjs';
import { alignUnitsToRawTurnsV2, citationCoverage } from '../src/citation/alignment-v2.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const analysis = path.resolve(here, '..', '..', '..');
const fixtureDir = path.join(analysis, 'context-handle-static');
const replayRoot = path.join(analysis, 'citation-replay-511');
const outputRoot = path.join(analysis, 'shadow22-offline');
const sha256 = text => createHash('sha256').update(text).digest('hex');
const readJson = name => JSON.parse(fs.readFileSync(path.join(fixtureDir, name), 'utf8'));
const sameSet = (left, right) => left.length === right.length
  && [...left].sort().every((value, index) => value === [...right].sort()[index]);

const fixture = fs.readFileSync(path.join(fixtureDir, 'background-first-fixture.md'), 'utf8');
const turnDocs = readJson('raw-turns.json');
const labels = readJson('audit-labels.json');
const parsed = parseBackgroundFirst({ summary: fixture, foldId: 'shadow22-real-bge' });
if (parsed.errors.length > 0) throw new Error(`fixture parse failed: ${JSON.stringify(parsed.errors)}`);

const { pipeline, env } = await import(pathToFileURL(path.join(
  replayRoot, 'node_modules', '@huggingface', 'transformers', 'dist', 'transformers.node.mjs',
)));
env.allowRemoteModels = false;
env.allowLocalModels = true;
const modelPath = path.join(replayRoot, 'models', 'Xenova', 'bge-small-zh-v1.5');
const extractor = await pipeline('feature-extraction', modelPath, { dtype: 'q8' });
const cacheFile = path.join(fixtureDir, 'embedding-cache.json');
const cache = new Map(fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : []);
let modelCalls = 0;
async function embedder(text, kind = 'document') {
  const key = `${kind}:${sha256(String(text))}`;
  if (cache.has(key)) return cache.get(key);
  const input = kind === 'query' ? `为这个句子生成表示以用于检索相关文章：${text}` : String(text);
  const output = await extractor(input, { pooling: 'cls', normalize: true });
  const vector = Array.from(output.data);
  cache.set(key, vector);
  modelCalls += 1;
  if (modelCalls % 10 === 0) fs.writeFileSync(cacheFile, JSON.stringify([...cache]));
  return vector;
}

const aligned = await alignUnitsToRawTurnsV2({ units: parsed.units, turnDocs, embedder });
fs.writeFileSync(cacheFile, JSON.stringify([...cache]));
const byConclusion = new Map(aligned.map(row => [row.conclusionIndex, row]));
const decisions = labels.rows.map(label => {
  const row = byConclusion.get(label.sourceLine);
  if (!row) throw new Error(`missing aligned conclusion ${label.sourceLine}`);
  const predicted = row.references.map(reference => reference.turnId);
  const candidates = (row.candidateReferences ?? row.references).map(reference => reference.turnId);
  return {
    sourceLine: label.sourceLine,
    category: label.category,
    expected: label.correctTurnIds,
    predicted,
    candidates,
    alignmentKind: row.alignmentKind,
    reviewFlag: row.reviewFlag,
    exact: sameSet(predicted, label.correctTurnIds),
    primaryHit: label.correctTurnIds.some(turnId => predicted.includes(turnId)),
    candidateCoverage: label.correctTurnIds.every(turnId => candidates.includes(turnId)),
  };
});
const multiTurn = decisions.filter(row => row.category === 'multi-turn');
const singleTurn = decisions.filter(row => row.category !== 'multi-turn');
const coverage = citationCoverage(turnDocs, aligned);
const report = {
  status: decisions.length === 31
    && decisions.filter(row => row.exact).length >= 26
    && decisions.every(row => row.primaryHit)
    ? 'PASS' : 'FAIL',
  packageVersion: JSON.parse(fs.readFileSync(path.resolve(here, '..', 'package.json'), 'utf8')).version,
  staticOnly: true,
  hostCalls: 0,
  liveWrites: 0,
  model: 'Xenova/bge-small-zh-v1.5',
  modelPath,
  dtype: 'q8',
  remoteModels: false,
  backgrounds: parsed.backgrounds.length,
  units: parsed.units.length,
  rawTurns: turnDocs.length,
  auditedRows: decisions.length,
  exactRows: decisions.filter(row => row.exact).length,
  primaryHitRows: decisions.filter(row => row.primaryHit).length,
  singleTurn: {
    total: singleTurn.length,
    exact: singleTurn.filter(row => row.exact).length,
    primaryHit: singleTurn.filter(row => row.primaryHit).length,
  },
  multiTurn: {
    total: multiTurn.length,
    exact: multiTurn.filter(row => row.exact).length,
    primaryHit: multiTurn.filter(row => row.primaryHit).length,
    candidateCoverage: multiTurn.filter(row => row.candidateCoverage).length,
  },
  alignmentKinds: Object.fromEntries([...new Set(aligned.map(row => row.alignmentKind))]
    .map(kind => [kind, aligned.filter(row => row.alignmentKind === kind).length])),
  reviewUnits: aligned.filter(row => row.reviewFlag).length,
  coverage,
  modelCalls,
  errors: decisions.filter(row => !row.exact),
  decisions,
};
fs.mkdirSync(outputRoot, { recursive: true });
fs.writeFileSync(path.join(outputRoot, 'real-bge-report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ ...report, decisions: undefined }, null, 2));
if (report.status !== 'PASS') process.exitCode = 1;
