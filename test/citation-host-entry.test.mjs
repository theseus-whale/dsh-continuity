import test from 'node:test';
import assert from 'node:assert/strict';
import { createHostRebuildService } from '../src/fullseed/host-rebuild.mjs';

test('memory_rebuild host entry selects the record-only citation service when configured', async () => {
  const service = createHostRebuildService({
    home: 'unused', sessionQuery: { readSession: async () => ({ events: [] }) },
    provider: async () => ({ text: '' }), embedder: async () => [0],
    citationShadow: { enabled: true, embedding: { model: 'test', dimensions: 1 } },
  });
  assert.equal((await service.status('s1')).status, 'none');
  assert.equal(typeof service.probe, 'function');
  assert.equal(typeof service.resume, 'undefined'); // resume remains start(..., {resume:true}), as in 5.0.10.
});
