import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryRecallTool } from '../src/turn-ping/memory-recall-tool.mjs';

const exec = { agent: { session: { id: 's1' } } };
const resolveSessionQuery = () => ({ readSession: async () => ({ events: [{ seq: 8 }], surface: { nodes: [8] } }) });

test('legacy remains a fallback only when citation is absent', async () => {
  let legacyCalls = 0;
  const tool = createMemoryRecallTool({
    resolveSessionQuery,
    citation: async () => null,
    beforeAnswer: async () => { legacyCalls += 1; return { enabled: true, H: 1, ping: { text: '[记忆共振] legacy fallback' } }; },
  });
  const output = await tool.execute({ query: '苹果' }, exec);
  assert.equal(output, '[记忆共振] legacy fallback');
  assert.equal(legacyCalls, 1);
});

test('citation errors never silently fall back to legacy', async () => {
  let legacyCalls = 0;
  const tool = createMemoryRecallTool({
    resolveSessionQuery,
    citation: async () => { throw new Error('broken citation state'); },
    beforeAnswer: async () => { legacyCalls += 1; return { enabled: true, H: 1, ping: { text: '不得返回 legacy' } }; },
  });
  const output = await tool.execute({ query: '苹果' }, exec);
  assert.equal(output, '[citation-shadow] error: broken citation state');
  assert.equal(legacyCalls, 0);
});

test('legacy cursor is explicit rejected in citation mode without running legacy', async () => {
  let legacyCalls = 0;
  const tool = createMemoryRecallTool({
    resolveSessionQuery,
    citation: async () => ({ text: '[citation-shadow] no-selection' }),
    beforeAnswer: async () => { legacyCalls += 1; return { enabled: true }; },
  });
  const output = await tool.execute({ query: '苹果', cursor: 'legacy-page-2' }, exec);
  assert.match(output, /cursor 仅用于 legacy fullseed/);
  assert.equal(legacyCalls, 0);
});
