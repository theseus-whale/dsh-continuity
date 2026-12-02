import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildGlobalPanelExtras } from '../src/index.mjs';
import { setTurnPingHost } from '../src/turn-ping/registry.mjs';

// 5.1.16: the panel's "existing vectors" counts the citation state (Fact and Topic vectors), because
// the legacy fullseed index it used to count is no longer maintained and may be archived.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'citation-panel-vectors-'));
const shadow = sessionId => path.join(home, 'sessions', sessionId, 'turn-ping', 'citation-shadow');
const writeState = (sessionId, folds) => {
  fs.mkdirSync(shadow(sessionId), { recursive: true });
  fs.writeFileSync(path.join(shadow(sessionId), 'state.json'), JSON.stringify({
    formatVersion: 'citation-shadow/v2', sessionId, embedding: { dimensions: 2 }, checkpoint: 9, updatedAt: 'now',
    payloadSha256: 'x', payload: { sessionId, checkpoint: 9, folds },
  }));
};
const fold = (foldId, unitVectors, topicVectors) => ({
  foldId, from: 1, to: 8,
  units: unitVectors.map((vector, index) => ({ unitId: `${foldId}-u${index}`, vector })),
  topics: topicVectors.map((vector, index) => ({ slot: index + 1, topicKey: `${foldId}-t${index}`, vector })),
});
test.after(() => { setTurnPingHost(null); fs.rmSync(home, { recursive: true, force: true }); });

test('vector count comes from the citation state, falls back to nothing without it, and never throws on a corrupt state', () => {
  // three usable vectors: two Fact vectors and one Topic vector (a null Fact vector is not counted)
  writeState('with-citation', [fold('f1', [[1, 0], [0, 1], null], [[0, 1]])]);
  fs.mkdirSync(path.join(home, 'sessions', 'no-citation', 'turn-ping'), { recursive: true });
  fs.mkdirSync(shadow('corrupt'), { recursive: true });
  fs.writeFileSync(path.join(shadow('corrupt'), 'state.json'), '{ not json');
  const host = {
    home,
    config: { sessionIds: ['with-citation', 'no-citation', 'corrupt'] },
    rawIndexFor: () => ({ status: () => ({ records: 0, lastReconcile: null }) }),
  };
  setTurnPingHost(host);
  const panel = buildGlobalPanelExtras(null, [], null);
  assert.equal(panel.runtime.bge.vectors, 3);
  assert.equal(panel.runtime.bge.status, 'vectors-present');
  // the corrupt session is reported, not thrown
  assert.equal(panel.runtime.recentErrors.some(row => /vector status corrupt/.test(row.message)), true);

  // the count follows a changed state file (cache is keyed by size and mtime)
  writeState('with-citation', [fold('f1', [[1, 0]], []), fold('f2', [[1, 0], [0, 1]], [[1, 0]])]);
  assert.equal(buildGlobalPanelExtras(null, [], null).runtime.bge.vectors, 4);

  // no citation state anywhere: the count is zero and the status says so
  fs.rmSync(shadow('with-citation'), { recursive: true, force: true });
  fs.rmSync(shadow('corrupt'), { recursive: true, force: true });
  const empty = buildGlobalPanelExtras(null, [], null).runtime;
  assert.equal(empty.bge.vectors, 0);
  assert.equal(empty.bge.status, 'not-observed');
  assert.deepEqual(empty.recentErrors, []);
});
