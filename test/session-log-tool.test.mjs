import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, createSessionLogTool } from '../src/session-log-tool.mjs';
import { buildGlobalPanelExtras } from '../src/index.mjs';
import { continuityState } from '../src/state.mjs';

function presetContext() {
  const registered = [];
  return {
    registered,
    ctx: {
      tools: {
        register(tool) {
          registered.push(tool.name);
          return () => registered.splice(registered.indexOf(tool.name), 1);
        },
      },
      effect(fn) { fn(); },
      sessionQuery: { readSession: async () => ({ events: [] }) },
      tokenMeter: null,
    },
  };
}

test('the preset entry registers session_log without the legacy ABCK switch', () => {
  // 5.0.0 to 5.1.16 registered it only under legacyAbcK, so the shipped preset had no keyword search.
  const { ctx, registered } = presetContext();
  apply(ctx, { legacyAbcK: false });
  assert.deepEqual(registered, ['session_log', 'session_asset', 'child_asset', 'ptc_handoff']);
  assert.equal(continuityState.sessionLogTool?.name, 'session_log');
  assert.equal(continuityState.sessionLogTool?.scope, 'continuity preset');
});

test('an observed session_log reaches the panel catalog with its help', () => {
  const tool = createSessionLogTool({ sessionQuery: { readSession: async () => ({ events: [] }) } });
  const panel = buildGlobalPanelExtras(null, [{ sessionId: 's1', toolDetailsObserved: true, toolDetails: [tool] }], null);
  assert.deepEqual(panel.toolCatalog.tools.map(row => row.name), ['session_log']);
  assert.match(panel.toolCatalog.tools[0].help, /grep：query 是至少 2 个字符的字面文本/);
});

test('grep is a literal, case-insensitive search over the raw events and lists every location oldest first', async () => {
  const text = value => [{ type: 'text', text: value }];
  const events = [
    { seq: 1, type: 'system/message', time: 0, data: { content: text('HP in the system prompt is not conversation') } },
    { seq: 2, type: 'user/message', time: 1000, data: { message: { role: 'user', content: text('活力值最大是多少？') } } },
    { seq: 3, type: 'tool/call', time: 2000, data: { name: 'grep', arguments: '{"pattern":"HP"}' } },
    { seq: 4, type: 'assistant/message', time: 3000, data: { message: { role: 'assistant', content: text('HP 是 42。') } } },
    { seq: 5, type: 'assistant/message', time: 4000, data: { message: { role: 'assistant', content: text('生命值 HP') } } },
  ];
  const tool = createSessionLogTool({ sessionQuery: { readSession: async () => ({ events }) } });
  const exec = { agent: { id: 's1' } };
  const output = await tool.execute({ action: 'grep', query: 'hp' }, exec);
  assert.match(output, /^session_log grep · session=s1 · query="hp" · matches=3/);
  assert.deepEqual([...output.matchAll(/^seq=(\d+) \[/gm)].map(match => Number(match[1])), [3, 4, 5]);
  assert.match(output, /seq=3 \[tool-call\]/);
  assert.match(output, /HP 是 42/);
  // A regular expression is not a pattern: brackets are searched literally.
  const literal = await tool.execute({ action: 'grep', query: 'H.P' }, exec);
  assert.match(literal, /matches=0/);
  await assert.rejects(tool.execute({ action: 'grep', query: 'H' }, exec), /at least 2 characters/);
  assert.match(await tool.execute({ action: 'help' }, exec), /session 默认当前会话/);
  await assert.rejects(tool.execute({ action: 'get' }, exec), /get needs seq, or start and end/);
});
