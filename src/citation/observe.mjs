import { createHash } from 'node:crypto';
import { parseCitationSummary } from './parse.mjs';
import { writeFoldProjection } from './store.mjs';
import { buildBackgroundFirstProjection } from './alignment-v2.mjs';
import { buildCitationRangePlan } from './fold.mjs';

const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
const referenceKey = reference => JSON.stringify({
  seqStart: Number(reference?.seqStart),
  seqEnd: Number(reference?.seqEnd),
  turnId: reference?.turnId ?? null,
});

/** Re-key an already aligned projection to the fold id this observer stores. */
export function rekeyCitationProjection({ projection, sessionId, foldId }) {
  const units = projection.units.map((unit, index) => ({
    ...unit,
    sessionId: String(sessionId),
    foldId: String(foldId),
    unitIndex: index,
    unitId: `su-${sha256(JSON.stringify({
      sessionId, foldId, sourceLine: unit.sourceLine, text: unit.text, references: (unit.references ?? []).map(referenceKey),
    })).slice(0, 24)}`,
  }));
  return { ...projection, sessionId: String(sessionId), foldId: String(foldId), units };
}

/** The text of a stored compaction summary, whatever block shape the Host used. */
export function citationSummaryText(summaryBlocks) {
  return (Array.isArray(summaryBlocks) ? summaryBlocks : [])
    .map(block => typeof block === 'string' ? block : block?.text ?? '')
    .filter(text => typeof text === 'string' && text.trim()).join('\n');
}

/** Consume the already-returned compaction summary; never calls an LLM. */
export async function observeCitationFoldSummary({
  root, sessionId, foldId, summaryBlocks, projection = null, events, from, to, checkpoint, availableCutoff = checkpoint, embedder,
  embedding = { model: 'Xenova/bge-small-zh-v1.5', revision: 'local-q8-cls-l2', dimensions: 512 },
}) {
  let resolved = projection;
  if (!resolved) {
    const summary = citationSummaryText(summaryBlocks);
    if (/\[Topic\s+\d+\]/i.test(summary)) {
      const plan = buildCitationRangePlan({ sessionId, events, foldId, from, to });
      if (!plan) throw new Error('citation fold observer: empty raw view');
      const built = await buildBackgroundFirstProjection({
        summary: summary.replace(/\[Topic\s+(\d+)\]/gi, '[Background $1]'),
        sessionId, foldId, turnDocs: plan.turnDocs, embedder, from, to,
      });
      if (built.errors.length) throw new Error(`citation fold observer: ${built.errors.map(error => error.code).join(', ')}`);
      resolved = built.projection;
    } else {
      resolved = parseCitationSummary({ summary, events, sessionId, foldId });
    }
  } else if (resolved.foldId !== String(foldId) || resolved.sessionId !== String(sessionId)) {
    resolved = rekeyCitationProjection({ projection: resolved, sessionId, foldId });
  }
  for (const unit of resolved.units) {
    const vector = await embedder(unit.embeddingText, 'document');
    if (!Array.isArray(vector) || vector.length !== embedding.dimensions || !vector.every(Number.isFinite)) {
      throw new Error(`citation fold observer: invalid vector for ${unit.unitId}`);
    }
    unit.vector = vector;
  }
  for (const background of resolved.backgrounds ?? []) {
    const vector = await embedder(background.text, 'document');
    if (!Array.isArray(vector) || vector.length !== embedding.dimensions || !vector.every(Number.isFinite)) {
      throw new Error(`citation fold observer: invalid background vector for ${background.backgroundKey}`);
    }
    background.vector = vector;
  }
  const state = writeFoldProjection(root, {
    sessionId, foldId, from, to, checkpoint, availableCutoff, embedding, projection: resolved,
  });
  return {
    status: resolved.units.length > 0 ? 'projected' : 'no-citation-units',
    providerCalls: 0,
    acceptedUnits: resolved.units.length,
    invalidReferences: resolved.errors.length,
    review: resolved.review ?? null,
    checkpoint: state.checkpoint,
  };
}
