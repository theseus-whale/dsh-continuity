import fs from 'node:fs';
import { atomicWriteJson } from './atomic-file.mjs';
import { DEFAULT_RULE_CUE } from '../rule-cue.mjs';

export const DEFAULT_CITATION_THRESHOLDS = Object.freeze({
  recallTau: 0.55,
  // Cue τ and Cue weight. The cue gates were re-based in 5.1.13 for a 0.8 cue weight; 5.1.16 moved
  // the default τ to 0.68. 5.1.20 sets both by decision of the Owner: τ 0.66 and weight 0.78, the
  // values the maintainer ran in the panel. On the maintainer's log (28 inputs that carry evidence,
  // 18 that should stay silent) τ 0.66 / w 0.78 answers 18 of 28 with 1 false alarm, where the defaults
  // until 5.1.19 (τ 0.68 / w 0.80) answer 12 with none: τ decides whether a question crosses the
  // line, the weight how many unrelated inputs do. Cue δ is no longer a setting at all: until 5.1.19
  // it was a minimum lead that silenced the best hit, the automatic cue does not read it, and the
  // panel has no slider for it. A `calibration.delta` an overlay already stores is left as it is.
  cueTau: 0.66,
  // Cosine share of the hybrid score. Manual recall uses 0.65 (sentence-first, still
  // tolerant of keyword queries); automatic cue uses 0.78. The BM25 half is max-normalized
  // per query (floor 1 - w for every input), which made the cue gates admit unrelated input
  // at 0.5. See release 5.1.12 notes.
  hybridWeight: 0.65,
  cueHybridWeight: 0.78,
  // Rule Cue gates. Rule Cue ranks rules and habits by pure cosine, so it has no weight.
  ruleCueTau: DEFAULT_RULE_CUE.tau,
  ruleCueDelta: DEFAULT_RULE_CUE.delta,
});

const FIELDS = new Set(Object.keys(DEFAULT_CITATION_THRESHOLDS));
const validUnitInterval = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function citationThresholds(settings = {}) {
  return {
    recallTau: validUnitInterval(settings?.recallTau) ? settings.recallTau : DEFAULT_CITATION_THRESHOLDS.recallTau,
    cueTau: validUnitInterval(settings?.calibration?.tau) ? settings.calibration.tau : DEFAULT_CITATION_THRESHOLDS.cueTau,
    hybridWeight: validUnitInterval(settings?.hybridWeight) ? settings.hybridWeight : DEFAULT_CITATION_THRESHOLDS.hybridWeight,
    cueHybridWeight: validUnitInterval(settings?.cueHybridWeight) ? settings.cueHybridWeight : DEFAULT_CITATION_THRESHOLDS.cueHybridWeight,
    ruleCueTau: validUnitInterval(settings?.ruleCue?.tau) ? settings.ruleCue.tau : DEFAULT_CITATION_THRESHOLDS.ruleCueTau,
    ruleCueDelta: validUnitInterval(settings?.ruleCue?.delta) ? settings.ruleCue.delta : DEFAULT_CITATION_THRESHOLDS.ruleCueDelta,
  };
}

/** The six values of a whole turn-ping config: four under `citationShadow`, two under `ruleCue`. */
export function configThresholds(config = {}) {
  return citationThresholds({ ...(config?.citationShadow ?? {}), ruleCue: config?.ruleCue });
}

/** Rule Cue gates in the shape the overlay stores them (top-level `ruleCue`). */
function applyRuleCueThresholds(ruleCue = {}, values) {
  const next = { ...ruleCue };
  if (values.ruleCueTau !== undefined) next.tau = values.ruleCueTau;
  if (values.ruleCueDelta !== undefined) next.delta = values.ruleCueDelta;
  return next;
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
    // Only τ is written. A `delta` the overlay already stores is carried along untouched; none is created.
    calibration: {
      ...(settings?.calibration ?? {}),
      tau: resolved.cueTau,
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
  // The pre-step re-reads `ruleCue` on every turn, so the next turn sees these values.
  if (values.ruleCueTau !== undefined || values.ruleCueDelta !== undefined) {
    if (!isPlainObject(turnPing.ruleCue)) turnPing.ruleCue = {};
    if (values.ruleCueTau !== undefined) turnPing.ruleCue.tau = values.ruleCueTau;
    if (values.ruleCueDelta !== undefined) turnPing.ruleCue.delta = values.ruleCueDelta;
  }
  return true;
}

export function updateCitationThresholdsFile(file, values) {
  const current = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!current || typeof current !== 'object' || Array.isArray(current)) throw new Error('memory settings: local config must be a JSON object');
  if (current.citationShadow !== undefined && (!current.citationShadow || typeof current.citationShadow !== 'object' || Array.isArray(current.citationShadow))) {
    throw new Error('memory settings: citationShadow must be a JSON object');
  }
  if (current.ruleCue !== undefined && !isPlainObject(current.ruleCue)) throw new Error('memory settings: ruleCue must be a JSON object');
  const citationShadow = applyCitationThresholds(current.citationShadow ?? {}, values);
  const next = { ...current, citationShadow };
  if (values.ruleCueTau !== undefined || values.ruleCueDelta !== undefined) next.ruleCue = applyRuleCueThresholds(current.ruleCue ?? {}, values);
  atomicWriteJson(file, next);
  return { config: next, values: configThresholds(next) };
}
