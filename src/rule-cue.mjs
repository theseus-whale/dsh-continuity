import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const RULE_CUE_SOURCE = 'rule-cue';
export const RULE_CUE_RETIRED_SOURCE = 'rule-cue-retired';

export const DEFAULT_RULE_CUE = Object.freeze({
  mode: 'shadow', tau: 0.66, delta: 0.02, noveltyThreshold: 0.75,
  liveSessionIds: Object.freeze([]),
});
// tau 0.66 from 5.1.17 (0.56 before). A rule is no longer held back for 30 minutes after it was
// shown: whether it applies to this turn is all that matters, because a Rule Cue lives one turn.
// Without the window, the only thing keeping a rule from coming back every turn is how well it
// matches the turn, so the bar is raised with it: losing some rules is accepted, repeated
// information coming back every turn is not. On the maintainer's log (240 turns, delta 0.02)
// removing the window alone raises the trigger rate from 34% to 67% of turns and 0.63 to 1.30
// rules per turn; at tau 0.62 it is 52% and 0.98, at tau 0.66 it is 30% and 0.43, with 1.7% of
// turns carrying four or more rules. The installer moves an overlay's ruleCue.tau to 0.66 while it
// still says 0.56 (the default until 5.1.16) or 0.62 (the value the maintainer ran in the panel
// before this release); any other value is kept.
// delta is the band width below the best rule. 5.1.14 shipped 0.06, which on the maintainer's log
// (237 turns, full rule corpus) injected 4.35 rules per trigger with 66% carrying four or more;
// 0.02 gives 1.88 and 15%. An overlay that already names ruleCue.delta keeps its value.

export function readRuleCueConfig(config = {}) {
  const value = config.ruleCue ?? {};
  return {
    mode: ['shadow', 'live', 'off'].includes(value.mode) ? value.mode : DEFAULT_RULE_CUE.mode,
    tau: Number.isFinite(value.tau) && value.tau >= 0 && value.tau <= 1 ? value.tau : DEFAULT_RULE_CUE.tau,
    delta: Number.isFinite(value.delta) && value.delta >= 0 && value.delta <= 1 ? value.delta : DEFAULT_RULE_CUE.delta,
    noveltyThreshold: Number.isFinite(value.noveltyThreshold) && value.noveltyThreshold > 0 && value.noveltyThreshold <= 1 ? value.noveltyThreshold : DEFAULT_RULE_CUE.noveltyThreshold,
    // ruleCue.historyWindowMs (the repeat window until 5.1.16) is accepted and ignored.
    liveSessionIds: Array.isArray(value.liveSessionIds) ? [...new Set(value.liveSessionIds.filter(id => typeof id === 'string'))] : [],
    embeddingModel: typeof value.embeddingModel === 'string' ? value.embeddingModel : null,
  };
}

/** Remove transport metadata from the text embedded for Rule Cue only. */
export function stripRuleCueTransportEnvelope(text) {
  const value = String(text ?? '').trim();
  return value.replace(/^\[courier peer message from [^\]\r\n]+\]\s*/i, '').trim();
}

export function isRuleCueMessage(message) {
  const source = message?.source ?? message?.data?.source ?? null;
  return source?.kind === RULE_CUE_SOURCE;
}

/** The host may persist decision messages; pre-step retires the previous cue before adding another. */
export function ruleCueMessage(selected) {
  const rows = Array.isArray(selected) ? selected : [];
  const body = rows.map(hit => `[${hit.id}·${hit.section}]\n${hit.text}`).join('\n\n');
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: `[规则提示·相关条目]\n以下规则/习惯摘录与当前任务可能相关；只补充注意力，不替代全文，无关时忽略。\n\n${body}` }],
    source: { kind: RULE_CUE_SOURCE, ephemeral: true, ruleIds: rows.map(hit => hit.id) },
  };
}

export function retiredRuleCueMessage() {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: '' }],
    source: { kind: RULE_CUE_RETIRED_SOURCE },
  };
}

/** Parse one heading + one complete bullet/continuation block. */
export function parseRuleBlocks(text, prefix, sourcePath) {
  const lines = String(text ?? '').split(/\r?\n/);
  const blocks = [];
  let section = '';
  let sectionIndex = 0;
  let current = null;
  const finish = () => { if (current) blocks.push(current); current = null; };
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      finish();
      sectionIndex += 1;
      section = heading[1].replace(/[：:]\s*$/, '');
      continue;
    }
    if (/^##?\s/.test(line) || !section) continue;
    if (/^-\s+/.test(line)) {
      finish();
      const id = `${prefix}${sectionIndex}.${blocks.filter(block => block.section === section).length + 1}`;
      current = { id, section, sourcePath, text: line, vectorText: `${section}：${line}` };
    } else if (current && line.trim()) {
      current.text += `\n${line}`;
      current.vectorText += `\n${line}`;
    }
  }
  finish();
  return blocks;
}

export function ruleCueCosine(left, right) {
  const length = Math.min(left.length, right.length);
  if (!length) return 0;
  let dot = 0;
  let a = 0;
  let b = 0;
  for (let index = 0; index < length; index++) {
    dot += left[index] * right[index];
    a += left[index] * left[index];
    b += right[index] * right[index];
  }
  return dot / Math.sqrt(a * b || 1);
}

export function selectNovelRuleHits(hits, references = [], threshold = DEFAULT_RULE_CUE.noveltyThreshold) {
  const selected = [];
  const vectors = references.map(row => row.vector);
  for (const hit of [...hits].sort((left, right) => right.score - left.score)) {
    if (!Array.isArray(hit.vector) || !hit.vector.every(Number.isFinite)) continue;
    if (vectors.some(vector => ruleCueCosine(hit.vector, vector) >= threshold)) continue;
    selected.push(hit);
    vectors.push(hit.vector);
  }
  return selected;
}

export function scoreRuleBlocks(blocks, queryVector, config = DEFAULT_RULE_CUE) {
  const candidates = blocks.map(block => ({ ...block, score: ruleCueCosine(queryVector, block.vector) })).sort((a, b) => b.score - a.score);
  const top = candidates[0]?.score ?? 0;
  const threshold = Math.max(config.tau, top - config.delta);
  return { top, threshold, candidates: candidates.filter(row => row.score >= threshold) };
}

export function appendRuleCueLog(root, row) {
  try { fs.appendFileSync(path.join(root, 'rule-cue-log.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`, 'utf8'); }
  catch { /* shadow diagnostics never block delivery */ }
}
