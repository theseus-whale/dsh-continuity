import fs from 'node:fs';
import { atomicWriteJson } from './atomic-file.mjs';

export const DEFAULT_CITATION_THRESHOLDS = Object.freeze({
  recallTau: 0.55,
  // Cue gates were re-based in 5.1.13 for the 0.8 cue weight (Owner's tuning defaults).
  cueTau: 0.7,
  cueDelta: 0.03,
  // Cosine share of the hybrid score. Manual recall uses 0.65 (sentence-first, still
  // tolerant of keyword queries); automatic cue uses 0.8 because the BM25 half is
  // max-normalized per query (floor 1 - w for every input), which made the cue gates
  // admit unrelated input at 0.5. See release 5.1.12 notes.
  hybridWeight: 0.65,
  cueHybridWeight: 0.8,
});

const FIELDS = new Set(Object.keys(DEFAULT_CITATION_THRESHOLDS));
const validUnitInterval = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

export function citationThresholds(settings = {}) {
  return {
    recallTau: validUnitInterval(settings?.recallTau) ? settings.recallTau : DEFAULT_CITATION_THRESHOLDS.recallTau,
    cueTau: validUnitInterval(settings?.calibration?.tau) ? settings.calibration.tau : DEFAULT_CITATION_THRESHOLDS.cueTau,
    cueDelta: validUnitInterval(settings?.calibration?.delta) ? settings.calibration.delta : DEFAULT_CITATION_THRESHOLDS.cueDelta,
    hybridWeight: validUnitInterval(settings?.hybridWeight) ? settings.hybridWeight : DEFAULT_CITATION_THRESHOLDS.hybridWeight,
    cueHybridWeight: validUnitInterval(settings?.cueHybridWeight) ? settings.cueHybridWeight : DEFAULT_CITATION_THRESHOLDS.cueHybridWeight,
  };
}

export function validateCitationThresholdPatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('memory settings: JSON object required');
  const keys = Object.keys(body);
  if (keys.length === 0) throw new Error('memory settings: at least one threshold is required');
  for (const key of keys) {
    if (!FIELDS.has(key)) throw new Error(`memory settings: unsupported field ${key}`);
    if (!validUnitInterval(body[key])) throw new Error(`memory settings: ${key} must be a finite number in [0, 1]`);
  }
  return Object.fromEntries(keys.map(key => [key, body[key]]));
}

export function applyCitationThresholds(settings = {}, values) {
  const current = citationThresholds(settings);
  const resolved = { ...current, ...values };
  const next = {
    ...settings,
    recallTau: resolved.recallTau,
    calibration: {
      ...(settings?.calibration ?? {}),
      tau: resolved.cueTau,
      delta: resolved.cueDelta,
    },
  };
  // A weight is rewritten only when the patch names it, so a τ-only save leaves both weights alone.
  if (values.hybridWeight !== undefined) next.hybridWeight = resolved.hybridWeight;
  if (values.cueHybridWeight !== undefined) next.cueHybridWeight = resolved.cueHybridWeight;
  return next;
}

/** Mutate the resolved Host object so the existing runtime observes the save immediately. */
export function applyCitationThresholdsLive(turnPing, values) {
  if (!turnPing?.citationShadow || typeof turnPing.citationShadow !== 'object') return false;
  const next = applyCitationThresholds(turnPing.citationShadow, values);
  turnPing.citationShadow.recallTau = next.recallTau;
  turnPing.citationShadow.calibration = next.calibration;
  if (values.hybridWeight !== undefined) turnPing.citationShadow.hybridWeight = next.hybridWeight;
  if (values.cueHybridWeight !== undefined) turnPing.citationShadow.cueHybridWeight = next.cueHybridWeight;
  return true;
}

export function updateCitationThresholdsFile(file, values) {
  const current = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!current || typeof current !== 'object' || Array.isArray(current)) throw new Error('memory settings: local config must be a JSON object');
  if (current.citationShadow !== undefined && (!current.citationShadow || typeof current.citationShadow !== 'object' || Array.isArray(current.citationShadow))) {
    throw new Error('memory settings: citationShadow must be a JSON object');
  }
  const citationShadow = applyCitationThresholds(current.citationShadow ?? {}, values);
  const next = { ...current, citationShadow };
  atomicWriteJson(file, next);
  return { config: next, values: citationThresholds(citationShadow) };
}
