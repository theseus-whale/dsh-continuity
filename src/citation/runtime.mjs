import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { recallCitationShadow, formatCitationRecall } from './query.mjs';
import { decideCitationCue, finalizeCitationCueDecision, appendCitationCueDecision, recentCitationUnitIds } from './cue.mjs';
import { relatedCitationShadow } from './related.mjs';
import { citationThresholds } from './settings.mjs';
import { correctCitationShadow } from './correction.mjs';
import { forgetCitationShadow } from './forget.mjs';
import { restoreCitationShadow, searchForgottenMemory } from './restore.mjs';

export const citationRootFor = (home, sessionId) => path.join(home, 'sessions', String(sessionId), 'turn-ping', 'citation-shadow');

export function createCitationShadowRuntime({ home, config = {}, embedder, readSession }) {
  const settings = config?.citationShadow ?? {};
  const enabled = settings.enabled === true;
  const common = ({ sessionId }) => ({
    root: citationRootFor(home, sessionId),
    sessionId: String(sessionId),
    embedder,
    rankBy: settings.rankBy ?? 'hybrid',
    hybridWeight: settings.hybridWeight ?? 0.65,
    topicWeight: settings.topicWeight ?? 0.35,
  });
  const available = sessionId => enabled && typeof embedder === 'function'
    && fs.existsSync(path.join(citationRootFor(home, sessionId), 'state.json'));

  return {
    enabled,
    async recall({ sessionId, query, cutoff, beforeSeq = null, expand = 1, showMatches = false }) {
      if (!available(sessionId)) return null;
      const startedAt = performance.now();
      const result = await recallCitationShadow({
        ...common({ sessionId }), query, cutoff, beforeSeq, expand,
        minScore: settings.recallMinScore ?? null,
      });
      const elapsedMs = Math.max(0, performance.now() - startedAt);
      return { result, elapsedMs, text: formatCitationRecall(result, { tau: citationThresholds(settings).recallTau, elapsedMs, showMatches: showMatches === true }) };
    },
    async related(args) {
      const root = citationRootFor(home, args.sessionId);
      if (!enabled || !fs.existsSync(path.join(root, 'state.json'))) return null;
      if (args.chunkId !== undefined || args.chunkIndex !== undefined) {
        throw new Error('memory_related: citation mode uses raw natural turns; chunkId/chunkIndex belong to legacy fullseed only');
      }
      if (args.window !== undefined) {
        throw new Error('memory_related: citation mode uses before/after, not the signed legacy window');
      }
      return relatedCitationShadow({
        ...common(args), ...args, root, readSession,
      });
    },
    async correct(args) {
      if (!available(args.sessionId)) return null;
      return correctCitationShadow({
        root: citationRootFor(home, args.sessionId), sessionId: String(args.sessionId),
        readSession, embedder, unitId: args.unitId, turnIds: args.turnIds, text: args.text,
      });
    },
    async forget(args) {
      if (!available(args.sessionId)) return null;
      return forgetCitationShadow({
        root: citationRootFor(home, args.sessionId), sessionId: String(args.sessionId),
        targetType: args.targetType, unitId: args.unitId, topicKey: args.topicKey,
        expectedFoldId: args.expectedFoldId,
      });
    },
    async restore(args) {
      if (!available(args.sessionId)) return null;
      const root = citationRootFor(home, args.sessionId);
      if (args.action === 'search') {
        return searchForgottenMemory({ root, sessionId: String(args.sessionId), query: args.query });
      }
      return restoreCitationShadow({
        root, sessionId: String(args.sessionId), forgottenId: args.forgottenId, embedder,
      });
    },
    async recordCue({ sessionId, query, cutoff, liveInjection = false }) {
      if (!available(sessionId) || !String(query ?? '').trim() || !Number.isInteger(cutoff)) return null;
      const root = citationRootFor(home, sessionId);
      const live = liveInjection === true;
      const startedAt = performance.now();
      let decision;
      try {
        const recall = await recallCitationShadow({
          ...common({ sessionId }), query, cutoff,
          rankBy: settings.cueRankBy ?? settings.rankBy ?? 'hybrid',
          hybridWeight: settings.cueHybridWeight ?? 0.8,
          minScore: settings.recallMinScore ?? null, expand: 1,
        });
        decision = decideCitationCue({
          recall, query,
          enabled: settings.cueEnabled !== false,
          calibration: settings.calibration ?? { status: 'un-calibrated' },
          recentUnitIds: recentCitationUnitIds(root, Date.now(), settings.historyWindowMs ?? 1_800_000, { injectedOnly: live }),
          cueMaxHits: settings.cueMaxHits === 2 ? 2 : 1,
        });
      } catch (error) {
        decision = {
          schemaVersion: 'citation-cue-decision/v1', at: new Date().toISOString(),
          candidate: null, alternatives: [], reasons: ['error'], error: String(error?.message ?? error),
          wouldInject: false, injected: false, injectionMode: 'record-only',
        };
      }
      decision = finalizeCitationCueDecision({
        ...decision,
        elapsedMs: Math.max(0, performance.now() - startedAt),
      }, { live });
      appendCitationCueDecision(root, decision);
      return decision;
    },
  };
}
