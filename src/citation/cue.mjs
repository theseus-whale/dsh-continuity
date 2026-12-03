import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { buildCitationPresentation, CITATION_TOOLS_GUIDANCE, formatCitationRecallHeader, isTopicHit, rankedRows } from './presentation.mjs';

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
  // What the memory cues still in the model's context showed (see visibleCitationCues): `facts` are
  // the Facts shown as a Fact hit, `topics` the Topics shown as a Topic hit. There is no time-based
  // memory of past cues: a cue that has left the context may be injected again at once.
  visibleCues = { facts: new Set(), topics: new Set() },
  now = new Date().toISOString(),
  cueMaxHits = 2,
}) {
  // An interruption, not a request. Cue τ decides whether the best hit is shown at all. One hit is
  // one Topic with its member Facts, or one Fact with its parent Topic; with cueMaxHits 2 a second
  // hit joins as the Owner designed it: after the score order, the best candidate that clears Cue τ
  // on its own and belongs to a different Topic than the best hit. No margin is involved — until
  // 5.1.19 a runner-up within Cue δ of the best hit withheld the whole cue (`ambiguous-margin`) — and
  // there are no earliest/latest slots.
  // Only τ is read. δ is logged as stored and nothing else: it is neither a gate nor required to be present.
  const calibrated = calibration?.status === 'ready' && Number.isFinite(calibration?.tau);
  // Facts and Topics come from one ranking; the best row may be of either kind and a second hit may be
  // the other kind (a Topic hit then brings its member Facts).
  const ranked = rankedRows(recall);
  const scoring = ranked[0] ?? null;
  const second = ranked[1] ?? null;
  const bestIsTopic = scoring ? isTopicHit(scoring) : false;
  const score = Number.isFinite(scoring?.score) ? scoring.score : null;
  // The same first two slots as manual recall (selectTemporalHits): the best hit, then — with
  // cueMaxHits 2 — the first candidate in score order that clears Cue τ on its own and sits in
  // another Topic. No temporal slots.
  const presentation = buildCitationPresentation(recall, {
    maxHits: calibrated && cueMaxHits !== 1 ? 2 : 1,
    temporal: false,
    slotFloor: calibrated ? calibration.tau : null,
  });
  const topicText = String(bestIsTopic ? scoring?.text ?? '' : scoring?.topic?.text ?? scoring?.topicHeader ?? '');
  const topicHeader = topicText ? topicText.split('\n')[0] : null;
  const candidate = scoring && presentation.status === 'ok' ? {
    topicKey: scoring.topicKey ?? scoring.topic?.topicKey ?? null,
    unitId: bestIsTopic ? null : scoring.unitId ?? null,
    text: presentation.text,
    topicText: topicText || null,
    topicHeader,
    displayText: presentation.text,
    references: presentation.references,
  } : null;
  const margin = candidate && Number.isFinite(score)
    ? (second && Number.isFinite(second.score) ? score - second.score : Infinity)
    : null;
  // Identity follows what was hit: a Fact hit is that Fact, a Topic hit is that Topic. A cue is
  // logged with every hit it presented, so the context can be compared kind by kind.
  const presented = presentation.status === 'ok'
    ? presentation.hits.map(hit => (isTopicHit(hit)
      ? { kind: 'topic', topicKey: hit.topicKey ?? null, unitId: null }
      : { kind: 'fact', topicKey: hit.topic?.topicKey ?? hit.topicKey ?? null, unitId: hit.unitId ?? null }))
    : [];
  const reasons = [];
  if (!enabled) reasons.push('disabled');
  if (!candidate || recall?.status !== 'ok') reasons.push('no-selection');
  if (candidate && !validReferences(candidate)) reasons.push('invalid-references');
  if (candidate && !Number.isFinite(score)) reasons.push('invalid-score');
  if (calibration?.status !== 'ready') reasons.push('un-calibrated');
  if (calibration?.status === 'ready') {
    if (!Number.isFinite(calibration.tau)) reasons.push('invalid-calibration');
    else if (Number.isFinite(score)) {
      if (score < calibration.tau) reasons.push('below-tau');
    }
  }
  // Already in the context when a visible cue showed the same thing of the same kind: the same Fact
  // for a Fact hit, the same Topic for a Topic hit.
  const inContext = candidate && (bestIsTopic
    ? visibleCues.topics.has(candidate.topicKey)
    : visibleCues.facts.has(candidate.unitId));
  if (inContext) reasons.push('already-in-context');
  const wouldInject = reasons.length === 0;
  // The same memory is the best hit again and its cue is already in the context: the pre-step keeps
  // that cue and injects nothing. Any other reason (below τ) still retires it.
  const keptInContext = inContext === true && reasons.every(reason => reason === 'already-in-context');
  const presentationHits = presentation.hits.length;
  return {
    schemaVersion: 'citation-cue-decision/v1',
    at: now,
    querySha256: sha256(query),
    // The kind of the best hit; `presented` gives the kind of every hit (a cue may mix kinds).
    matchKind: bestIsTopic ? 'topic' : 'fact',
    presented,
    cueMaxHits: calibrated && cueMaxHits !== 1 ? 2 : 1,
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
      kind: isTopicHit(item) ? 'topic' : 'fact',
      unitId: item.unitId ?? item.topicKey ?? null,
      topicKey: item.topicKey ?? null,
      score: item.score ?? null,
      cosine: item.cosine ?? null,
      bm25: item.bm25 ?? null,
    })),
    calibration: { status: calibration?.status ?? 'un-calibrated', tau: calibration?.tau ?? null, delta: calibration?.delta ?? null },
    reasons,
    wouldInject,
    keptInContext,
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

/**
 * What the memory cues still in the model's context showed, by kind of hit.
 *
 * `visibleTexts` are the memory-cue messages the pre-step found on the session surface. Each is the
 * `injectionText` of one logged decision, so the decision log says which Facts and which Topics
 * that cue presented (`presented`; a row written before that field names only its best hit). Topic
 * cues also carry their TopicKey in the text, which covers a visible Topic cue whose log row is
 * gone; a Fact cue is known only through its row. Nothing here depends on when a cue was injected.
 */
export function visibleCitationCues(root, visibleTexts = []) {
  const cues = { facts: new Set(), topics: new Set() };
  const texts = new Set((Array.isArray(visibleTexts) ? visibleTexts : []).map(text => String(text ?? '')));
  if (texts.size === 0) return cues;
  for (const text of texts) {
    if (!/^\[Topic Match\]$/m.test(text)) continue;
    for (const match of text.matchAll(/^TopicKey: (\S+)$/gm)) cues.topics.add(match[1]);
  }
  const file = path.join(root, 'cue-decisions.jsonl');
  if (!fs.existsSync(file)) return cues;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean)) {
    try {
      const row = JSON.parse(line);
      if (row.injected !== true || !texts.has(row.injectionText)) continue;
      const best = row.candidate ?? {};
      const hits = Array.isArray(row.presented) && row.presented.length > 0
        ? row.presented
        : [{ kind: row.matchKind === 'fact' ? 'fact' : 'topic', topicKey: best.topicKey ?? null, unitId: best.unitId ?? null }];
      for (const hit of hits) {
        const id = hit?.kind === 'fact' ? hit.unitId : hit?.kind === 'topic' ? hit.topicKey : null;
        if (id) (hit.kind === 'fact' ? cues.facts : cues.topics).add(String(id));
      }
    } catch { /* Ignore a partial trailing line; never fabricate a cue. */ }
  }
  return cues;
}
