import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { migrateCitationShadowFile } from '../src/citation/migrate-v2.mjs';
import { CITATION_SHADOW_FORMAT, readCitationShadow } from '../src/citation/store.mjs';
import { recallCitationShadow, formatCitationRecall } from '../src/citation/query.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const embedding = { model: 'test', revision: '1', dimensions: 2 };
const embedder = async text => text.includes('苹果') ? [1, 0] : [0, 1];

function fixture(root) {
  const payload = {
    formatVersion: 'citation-shadow/v1', sessionId: 's1', embedding, checkpoint: 5,
    folds: [{
      foldId: 'f1', from: 1, to: 2, checkpoint: 5, availableCutoff: 5,
      summarySha256: 'a'.repeat(64), rawSha256: 'b'.repeat(64),
      backgrounds: [{ slot: 1, backgroundKey: 'c'.repeat(64), text: 'Activity: 苹果方案。', memberCount: 1, vector: [1, 0] }],
      contextHash: 'd'.repeat(64), previousContextHash: null,
      units: [{ unitId: 'u1', foldId: 'f1', schemaVersion: 'citation-unit/v3', text: '苹果方案已记录。', embeddingText: '苹果方案已记录。', displayText: '苹果方案已记录。', references: [{ seqStart: 1, seqEnd: 2, turnId: 'turn-000001' }], backgroundSlot: 1, backgroundKey: 'c'.repeat(64), vector: [1, 0] }],
      errors: [], stats: { topics: 1, backgrounds: 1, acceptedUnits: 1 }, review: { required: false, reasons: [] },
    }],
  };
  fs.mkdirSync(root, { recursive: true });
  const original = { formatVersion: 'citation-shadow/v1', payloadSha256: sha256(JSON.stringify(payload)), payload };
  const bytes = Buffer.from(JSON.stringify(original, null, 2));
  fs.writeFileSync(path.join(root, 'state.json'), bytes);
  return { payload, bytes };
}

test('v1 state migrates atomically with a byte-identical backup and working Topic recall', async () => {
  const root = path.resolve('.test-temp', 'citation-migrate-v2');
  fs.rmSync(root, { recursive: true, force: true });
  const { bytes } = fixture(root);
  const backupDir = path.join(root, 'backup');
  const result = await migrateCitationShadowFile({ root, backupDir });
  assert.equal(result.status, 'migrated');
  assert.equal(result.hostCalls, 0);
  assert.equal(result.counts.topics, 1);
  assert.equal(result.counts.units, 1);
  const state = readCitationShadow(root, { expectedSessionId: 's1', expectedEmbedding: embedding });
  assert.equal(state.formatVersion, CITATION_SHADOW_FORMAT);
  assert.equal(state.folds[0].topics.length, 1);
  assert.equal(state.folds[0].topics[0].topicKey, 'c'.repeat(64));
  assert.equal(state.folds[0].units[0].topicKey, 'c'.repeat(64));
  assert.equal(state.folds[0].units[0].backgroundKey, undefined);
  assert.equal(state.folds[0].backgrounds, undefined);
  assert.deepEqual(state.folds[0].topics[0].vector, [1, 0]);
  assert.deepEqual(state.folds[0].units[0].vector, [1, 0]);
  assert.deepEqual(fs.readFileSync(path.join(backupDir, 'state-v1.json')), bytes);
  const recalled = await recallCitationShadow({ root, sessionId: 's1', query: '苹果', embedder });
  assert.equal(recalled.matchKind, 'topic');
  assert.match(formatCitationRecall(recalled), /\[Topic Match\]/);
  const again = await migrateCitationShadowFile({ root, backupDir: path.join(root, 'backup-again') });
  assert.equal(again.status, 'already-v2');
  assert.equal(again.liveWrites, 0);
});

test('a source hash failure leaves the original file untouched', async () => {
  const root = path.resolve('.test-temp', 'citation-migrate-v2-invalid');
  fs.rmSync(root, { recursive: true, force: true });
  const { bytes } = fixture(root);
  const statePath = path.join(root, 'state.json');
  fs.writeFileSync(statePath, bytes);
  const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  parsed.payloadSha256 = '0'.repeat(64);
  fs.writeFileSync(statePath, JSON.stringify(parsed, null, 2));
  const before = fs.readFileSync(statePath);
  await assert.rejects(() => migrateCitationShadowFile({ root, backupDir: path.join(root, 'backup') }), /source payload hash mismatch/);
  assert.deepEqual(fs.readFileSync(statePath), before);
});
