import test from 'node:test';
import assert from 'node:assert/strict';
import { createFullseedLlmProvider } from '../src/fullseed/llm-adapter.mjs';

test('citation callers can raise only their own output budget and retain finish evidence', async () => {
  const requests = [];
  const llm = {
    async *stream(request) {
      requests.push(request);
      yield { type: 'text-delta', text: '摘要。' };
      yield { type: 'usage', usage: { outputTokens: 2 } };
      yield { type: 'finish', reason: { kind: request.maxTokens === 4096 ? 'length' : 'stop' } };
    },
  };
  const provider = createFullseedLlmProvider({ llm, provider: 'test', model: 'test' });
  const ordinary = await provider({ chunk: '原文' });
  const citation = await provider({ chunk: '原文', maxTokens: 4096 });
  assert.equal(requests[0].maxTokens, 800);
  assert.equal(requests[1].maxTokens, 4096);
  assert.equal(ordinary.finishReason.kind, 'stop');
  assert.equal(citation.finishReason.kind, 'length');
  assert.equal(citation.maxTokens, 4096);
});

test('per-call output budget must be a positive integer', async () => {
  const provider = createFullseedLlmProvider({ llm: { async *stream() {} }, provider: 'test', model: 'test' });
  await assert.rejects(() => provider({ chunk: '原文', maxTokens: 0 }), /positive integer/);
});
