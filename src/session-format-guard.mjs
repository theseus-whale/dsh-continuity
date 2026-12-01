/**
 * Plugin-injection guard for the session format's protected first surface head.
 * The host and the actual user are not gated: only Continuity's own derived
 * user/message injections must wait until a system/message is already first.
 */
const SURFACE_TYPES = new Set(['system/message', 'user/message', 'developer/message', 'assistant/message', 'tool/result']);

export function hasProtectedSystemHead(session) {
  const nodes = session?.surface?.nodes;
  if (!Array.isArray(nodes) || nodes.length === 0) return false;
  for (const seq of nodes) {
    const event = typeof session.eventAt === 'function' ? session.eventAt(seq) : null;
    if (!SURFACE_TYPES.has(event?.type)) continue;
    return event.type === 'system/message';
  }
  return false;
}
