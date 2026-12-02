import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { buildCitationPresentation, CITATION_TOOLS_GUIDANCE, formatCitationRecallHeader } from './presentation.mjs';

const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
const validReferences = unit => Array.isArray(unit?.references) && unit.references.length > 0
  && unit.references.every(reference => Number.isInteger(reference.seqStart) && Number.isInteger(reference.seqEnd)
    && reference.seqStart >= 1 && reference.seqEnd >= reference.seqStart);

/** Make a quality decision without changing model context. */
export function decideCitationCue({
  recall,
  query = '',
  enabled = true,
  calibration = { status: 'un-calibrated' },
  recentUnitIds = new Set(),
  now = new Date().toISOString(),
  cueMaxHits = 1,
}) {
  // An interruption, not a request: the cue injects the best hit alone (one Topic with its member
  // Facts, or one Fact with its parent Topic). A second hit joins only when cueMaxHits is 2, it
  // clears the Cue τ on its own, and its Topic identity is new. No earliest/latest slots.
  const calibrated = calibration?.status === 'ready' && Number.isFinite(calibration?.tau) && Number.isFinite(calibration?.delta);
  const presentation = buildCitationPresentation(recall, {
    maxHits: cueMaxHits === 2 ? 2 : 1,
    temporal: false,
    slotFloor: calibrated ? calibration.tau : null,
    dedupeByTopic: true,
  });
  const backgroundMatch = recall?.matchKind === 'topic';
  const ranked = backgroundMatch
    ? (recall?.rankedTopicCandidates ?? recall?.topicCandidates ?? [])
    : (recall?.rankedCandidates ?? recall?.candidates ?? []);
  const scoring = ranked[0] ?? null;
  const second = ranked[1] ?? null;
  const score = Number.isFinite(scoring?.score) ? scoring.score : null;
  const topicText = backgroundMatch
    ? String(scoring?.text ?? recall?.topic?.text ?? '')
    : String(scoring?.topic?.text ?? scoring?.topicHeader ?? '');
  const topicHeader = topicText ? topicText.split('\n')[0] : null;
  const candidate = scoring && presentation.status === 'ok' ? {
    topicKey: scoring.topicKey ?? scoring.topic?.topicKey ?? null,
    unitId: backgroundMatch ? null : scoring.unitId ?? null,
    text: presentation.text,
    topicText: topicText || null,
    topicHeader,
    displayText: presentation.text,
    references: presentation.references,
  } : null;
  const margin = candidate && Number.isFinite(score)
    ? (second && Number.isFinite(second.score) ? score - second.score : Infinity)
    : null;
  const reasons = [];
  if (!enabled) reasons.push('disabled');
  if (!candidate || recall?.status !== 'ok') reasons.push('no-selection');
  if (candidate && !validReferences(candidate)) reasons.push('invalid-references');
  if (candidate && !Number.isFinite(score)) reasons.push('invalid-score');
  if (calibration?.status !== 'ready') reasons.push('un-calibrated');
  if (calibration?.status === 'ready') {
    if (!Number.isFinite(calibration.tau) || !Number.isFinite(calibration.delta)) reasons.push('invalid-calibration');
    else if (Number.isFinite(score)) {
      if (score < calibration.tau) reasons.push('below-tau');
      if (margin < calibration.delta) reasons.push('ambiguous-margin');
    }
  }
  if (candidate && recentUnitIds.has(candidate.topicKey ?? candidate.unitId)) reasons.push('recent-duplicate');
  const wouldInject = reasons.length === 0;
  const presentationHits = backgroundMatch ? presentation.topics.length : presentation.hits.length;
  return {
    schemaVersion: 'citation-cue-decision/v1',
    at: now,
    querySha256: sha256(query),
    matchKind: backgroundMatch ? 'topic' : 'fact',
    cueMaxHits: cueMaxHits === 2 ? 2 : 1,
    presentationHits,
    candidate: candidate && validReferences(candidate) ? {
      topicKey: candidate.topicKey,
      unitId: candidate.unitId,
      text: candidate.text,
      topicText: candidate.topicText ?? null,
      topicHeader: candidate.topicHeader ?? null,
      displayText: candidate.displayText ?? candidate.text,
      references: candidate.references,
      score,
      margin: Number.isFinite(margin) ? margin : null,
    } : null,
    alternatives: ranked.slice(0, 5).map(item => ({
      unitId: item.unitId ?? item.topicKey ?? null,
      topicKey: item.topicKey ?? null,
      score: item.score ?? null,
      cosine: item.cosine ?? null,
      bm25: item.bm25 ?? null,
    })),
    calibration: { status: calibration?.status ?? 'un-calibrated', tau: calibration?.tau ?? null, delta: calibration?.delta ?? null },
    reasons,
    wouldInject,
    injected: false,
    injectionMode: 'record-only',
  };
}

export function formatCitationCueDecision(decision) {
  const candidate = decision?.candidate;
  if (decision?.wouldInject !== true || !candidate) throw new Error('citation cue: no injectable candidate');
  const references = candidate.references.map(reference => {
    const turnId = reference.turnId ? `｜${reference.turnId}` : '';
    return `- Evidence: [seq ${reference.seqStart}-${reference.seqEnd}${turnId}]`;
  });
  return [
    formatCitationRecallHeader(decision.elapsedMs),
    '',
    '[Candidate 1]',
    candidate.text,
    ...references,
    '',
    CITATION_TOOLS_GUIDANCE,
  ].join('\n');
}

/** Finalize delivery state after the pre-step has applied its explicit live policy. */
export function finalizeCitationCueDecision(decision, { live = false } = {}) {
  const injected = live === true && decision?.wouldInject === true && Boolean(decision?.candidate);
  return {
    ...decision,
    injected,
    injectionMode: live === true ? 'live' : 'record-only',
    ...(injected ? { injectionText: formatCitationCueDecision(decision) } : {}),
  };
}

export function appendCitationCueDecision(root, decision) {
  const validMode = decision?.injectionMode === 'record-only' || decision?.injectionMode === 'live';
  const validInjection = decision?.injected === false
    || (decision?.injected === true && decision?.injectionMode === 'live' && typeof decision?.injectionText === 'string');
  if (decision?.schemaVersion !== 'citation-cue-decision/v1' || !validMode || !validInjection
    || (decision?.injectionMode === 'record-only' && decision?.injected !== false)) {
    throw new Error('citation cue: record-only and live injection states must be internally consistent');
  }
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, 'cue-decisions.jsonl');
  fs.appendFileSync(file, `${JSON.stringify(decision)}\n`, 'utf8');
  return file;
}

export function recentCitationUnitIds(root, now = Date.now(), windowMs = 1_800_000, { injectedOnly = false } = {}) {
  const file = path.join(root, 'cue-decisions.jsonl');
  if (!fs.existsSync(file)) return new Set();
  const ids = new Set();
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean)) {
    try {
      const row = JSON.parse(line);
      const at = Date.parse(row.at);
      const eligible = injectedOnly ? row.injected === true : row.wouldInject === true;
      const identity = row.candidate?.topicKey ?? row.candidate?.unitId;
      if (eligible && Number.isFinite(at) && now - at >= 0 && now - at <= windowMs && identity) {
        ids.add(identity);
      }
    } catch { /* Ignore a partial trailing line; never fabricate a cue. */ }
  }
  return ids;
}
