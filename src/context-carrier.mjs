/**
 * Runtime-context carrier messages.
 *
 * Everything the plugin appends to the surface in its own voice (the per-turn
 * rules carrier, a fold receipt, a memory cue) is a user-role message whose
 * source says it is runtime context, so the Host and the model can tell it
 * apart from what the user typed.
 *
 * The section name `continuity:threads` is a persisted format name: session
 * logs written by earlier versions carry it, so it stays as it is.
 */
import { randomUUID } from 'node:crypto';

export const CARRIER_SECTION = 'continuity:threads';
export const RULES_PATH = '~/.dsh/continuity/rules.md';
export const HABITS_PATH = '~/.dsh/continuity/habits.md';

/** One-line display text. */
export function oneLine(text, max = 120) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/**
 * The carrier message. `sourceExtra` lands in `source` and is how a caller
 * marks its own kind of carrier (for example the rules signature metadata).
 */
export function contextMessage(text, sourceExtra = {}) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: 'runtime-context',
      form: 'snapshot',
      sections: [{ name: CARRIER_SECTION, text }],
      ...sourceExtra,
    },
  };
}

/** The `##` headings of a rules or habits file, kept honest about truncation. */
export function summarizeRules(text, maxChars = 220) {
  const headings = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.match(/^##\s+(.+?)\s*$/)?.[1])
    .filter(Boolean)
    .map((heading) => heading.replace(/[：:]\s*$/, ''));
  if (headings.length === 0) return '按自己的判断使用';
  const summary = headings.join(' · ');
  if (summary.length <= maxChars) return summary;

  // Keep the truncation honest: say how many sections exist and how many fit.
  for (let shown = headings.length - 1; shown > 0; shown -= 1) {
    const suffix = `…（共 ${headings.length} 节，仅显示前 ${shown} 节）`;
    const candidate = `${headings.slice(0, shown).join(' · ')}${suffix}`;
    if (candidate.length <= maxChars) return candidate;
  }
  return oneLine(summary, maxChars);
}

/** The always-present part of the carrier: the rules and habits summaries and where their full text lives. */
export function rulesCarrierText(rulesSummary, habitsSummary = '', paths = {}) {
  const parts = [];
  if (typeof rulesSummary === 'string' && rulesSummary.trim().length > 0) {
    parts.push(`[规则] Continuity 自己的硬规则（AGENTS 要求必须读；只改这份，不改 AGENTS）：${rulesSummary.trim()} · 全文 ${paths.rules ?? RULES_PATH}`);
  }
  if (typeof habitsSummary === 'string' && habitsSummary.trim().length > 0) {
    parts.push(`[习惯] Continuity 自己的软偏好（与 rules 冲突时让位；只改这份）：${habitsSummary.trim()} · 全文 ${paths.habits ?? HABITS_PATH}`);
  }
  return parts.join('\n');
}

/** Latest turn/start seq in this session, or null. */
export function latestTurnStartSeq(session) {
  const end = Number.isInteger(session?.seq) ? session.seq : 0;
  for (let seq = end - 1; seq >= 0; seq -= 1) {
    const event = session.eventAt?.(seq);
    if (event?.type === 'turn/start') return seq;
  }
  return null;
}
