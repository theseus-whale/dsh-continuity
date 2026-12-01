import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createCitationRebuildService } from '../src/citation/rebuild.mjs';

test('probe can run one verified snapshot with a prompt override without live writes', async () => {
  const home = path.resolve('.test-temp', 'guideline-lab');
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(home, { recursive: true });
  const snapshotPath = path.join(home, 'snapshot.json');
  const snapshot = {
    foldId: 'f1', from: 1, to: 2, sourceView: '苹果原文',
    turnDocs: [{ turnId: 'turn-000001', seqStart: 1, seqEnd: 2, text: '苹果已经记录' }],
  };
  fs.writeFileSync(snapshotPath, JSON.stringify(snapshot));
  let promptSeen = null;
  let sessionReads = 0;
  const service = createCitationRebuildService({
    home,
    sessionQuery: { readSession: async () => { sessionReads += 1; throw new Error('must not read current session'); } },
    provider: async ({ prompt }) => {
      promptSeen = prompt;
      return { text: '[Background 1]\nActivity: 测试。\nCurrent: 进行中。\nNext: 无。\n\n[Facts]\n[Background 1]苹果已经记录。', finishReason: { kind: 'stop' } };
    },
    embedder: async () => [1, 0],
    embedding: { model: 'test', dimensions: 2, revision: '1' },
  });
  const result = await service.probe('s1', { foldId: 'f1', snapshotPath, promptOverride: 'CUSTOM GUIDELINES' });
  assert.equal(promptSeen, 'CUSTOM GUIDELINES');
  assert.equal(sessionReads, 0);
  assert.equal(result.status, 'complete');
  assert.equal(result.acceptedUnits, 1);
  assert.equal(result.errors.length, 0);
  assert.equal(result.experiment.promptSha256.length, 64);
  assert.equal(result.projection.units[0].references[0].turnId, 'turn-000001');
  assert.equal(result.projection.topics.length, 1);
  assert.equal(fs.existsSync(path.join(home, 'sessions', 's1', 'turn-ping', 'citation-shadow', 'state.json')), false);
  fs.rmSync(home, { recursive: true, force: true });
});
