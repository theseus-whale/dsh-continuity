import { appendDiagnostic } from './diagnostics.mjs';

/**
 * Attach raw indexing to real host events. No provider, model, timer, or fold is
 * needed. Public defaults never call this; the caller supplies an opted-in config.
 */
export function installRawIndexHost({ ctx, config = {}, home, diagnosticPath, indexFor }) {
  if (config?.enabled !== true || config?.rawIndex?.enabled === false) return { wired: false, reason: 'disabled' };
  if (!ctx || typeof ctx.on !== 'function') return { wired: false, reason: 'no-host-events' };
  if (typeof indexFor !== 'function') throw new Error('raw index host: indexFor required');
  const allowed = Array.isArray(config.sessionIds) && config.sessionIds.length > 0
    ? new Set(config.sessionIds.map(String)) : null;
  const opened = new Set();
  const opening = new Map();
  const disposedWhileOpening = new Set();
  const errors = [];

  const permit = (sessionId) => allowed === null || allowed.has(String(sessionId));
  const fail = (sessionId, error, stage) => {
    const row = {
      at: new Date().toISOString(), kind: 'raw-index-error', sessionId: String(sessionId ?? ''),
      stage, error: String(error?.message ?? error),
    };
    errors.push(row);
    try { appendDiagnostic(diagnosticPath, row); } catch { /* the in-memory error remains visible */ }
    return { indexed: false, error: row.error, stage };
  };
  const open = (session, cooperative = false) => {
    const sessionId = String(session?.id ?? '');
    if (!sessionId || !permit(sessionId) || opened.has(sessionId)) return { reconciled: false };
    const current = opening.get(sessionId);
    if (current) return disposedWhileOpening.has(sessionId) ? current.then(() => open(session, cooperative)) : current;
    try {
      const index = indexFor(sessionId);
      if (cooperative && typeof index.reconcileAsync === 'function') {
        // rc.4 captures immutable event references at readEvents() call time.
        // session/created is observe-only, so appends may arrive before we finish.
        const snapshot = typeof session.readEvents === 'function' ? session.readEvents() : session.snapshotEvents();
        const pending = Promise.resolve(snapshot)
          .then(events => index.reconcileAsync(events))
          .then(result => {
            if (!disposedWhileOpening.has(sessionId)) opened.add(sessionId);
            return result;
          })
          .catch(error => fail(sessionId, error, 'open'))
          .finally(() => {
            disposedWhileOpening.delete(sessionId);
            opening.delete(sessionId);
          });
        opening.set(sessionId, pending);
        return pending;
      }
      const result = index.reconcile(session.snapshotEvents());
      opened.add(sessionId);
      return result;
    } catch (error) { return fail(sessionId, error, 'open'); }
  };

  const disposers = [
    ctx.on('agent/created', async (payload = {}) => { await open(payload?.agent?.session, true); }),
    ctx.on('session/created', (session) => open(session, true)),
    ctx.on('session/disposed', (session) => {
      // The next restore may have new canonical rows and fresh immutable data.
      const id = String(session?.id ?? '');
      opened.delete(id);
      if (opening.has(id)) disposedWhileOpening.add(id);
    }),
    ctx.on('agent/pre-step', async (payload, next) => {
      const session = payload?.agent?.session;
      if (session?.id && !opened.has(String(session.id))) await open(session, true);
      return next();
    }),
    ctx.on('session/event', (session, event) => {
      const sessionId = String(session?.id ?? '');
      if (!sessionId || !permit(sessionId)) return { indexed: false, reason: 'not-allowed' };
      const append = () => {
        try { return indexFor(sessionId).ingest(event); } catch (error) { return fail(sessionId, error, 'event'); }
      };
      const pending = opening.get(sessionId);
      return pending ? pending.then(append) : append();
    }),
  ].filter((entry) => typeof entry === 'function');

  return {
    wired: true,
    open,
    errors,
    dispose() { for (const dispose of disposers) dispose(); },
  };
}
