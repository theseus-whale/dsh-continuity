import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, createSessionLogTool } from '../src/session-log-tool.mjs';
import { grepRange } from '../src/session-log.mjs';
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

const text = value => [{ type: 'text', text: value }];
const userHit = (seq, value, kind = 'user') => ({
  seq, type: 'user/message', time: seq * 60_000,
  data: { source: { kind }, message: { role: 'user', content: text(value) } },
});
// 5.1.18: rows read `seq=<seqs> [<roles>] MM-DD HH:MM: …snippet…` in the host's local time.
const rowSeqs = output => [...output.matchAll(/^seq=(\d+)(?:,\d+)* \[(?:[a-z-]+→?)+\] \d{2}-\d{2} \d{2}:\d{2}: /gm)].map(match => Number(match[1]));
const rowHeads = output => output.split('\n').filter(line => line.startsWith('seq=')).map(line => line.slice(0, line.indexOf('] ') + 1));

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

test('grep is a literal, case-insensitive search over the raw events, one row per place, oldest first', async () => {
  const events = [
    { seq: 1, type: 'system/message', time: 0, data: { content: text('HP in the system prompt is not conversation') } },
    userHit(2, '活力值最大是多少？'),
    { seq: 3, type: 'tool/call', time: 2000, data: { name: 'grep', arguments: '{"pattern":"HP"}' } },
    { seq: 4, type: 'assistant/message', time: 3000, data: { message: { role: 'assistant', content: text('HP 是 42。') } } },
    { seq: 5, type: 'assistant/message', time: 4000, data: { message: { role: 'assistant', content: text('生命值 HP') } } },
  ];
  const tool = createSessionLogTool({ sessionQuery: { readSession: async () => ({ events }) } });
  const exec = { agent: { id: 's1' } };
  const output = await tool.execute({ action: 'grep', query: 'hp' }, exec);
  // 5.1.18: the header no longer carries the session id, and events without a turn/step never merge.
  assert.equal(output.split('\n')[0], 'session_log grep · query="hp" · 3 hits in 3 places · times are local');
  assert.deepEqual(rowSeqs(output), [3, 4, 5]);
  assert.match(output, /^seq=3 \[tool-call\] /m);
  assert.match(output, /HP 是 42/);
  assert.doesNotMatch(output, /session=s1|system prompt/);
  // A regular expression is not a pattern: brackets are searched literally.
  const literal = await tool.execute({ action: 'grep', query: 'H.P' }, exec);
  assert.match(literal, /^session_log grep · query="H\.P" · no matches$/m);
  assert.match(literal, /no matches; try another term or a shorter phrase\./);
  await assert.rejects(tool.execute({ action: 'grep', query: 'H' }, exec), /at least 2 characters/);
  assert.match(await tool.execute({ action: 'help' }, exec), /session 默认当前会话/);
  await assert.rejects(tool.execute({ action: 'get' }, exec), /get needs seq, or start and end/);
});

test('5.1.18 grep: hits of one model step are one place, injected context is not searched, context skips bookkeeping', async () => {
  const events = [
    { seq: 1, type: 'step/start', time: 0, data: { turn: 7, step: 1 } },
    { seq: 2, type: 'assistant/message', time: 1000, surfaceOp: undefined, data: { turn: 7, step: 1, message: { role: 'assistant', source: { kind: 'model' }, content: [
      { type: 'reasoning', text: 'HP is the term; check the file' },
    ] } } },
    { seq: 3, type: 'session-log-deepseek/delivery-accepted', time: 1100, data: { throughSeq: 2 } },
    { seq: 4, type: 'tool/call', time: 2000, data: { callId: 'c1', name: 'grep', turn: 7, step: 1, arguments: '{"pattern":"HP"}' } },
    { seq: 5, type: 'job/registered', time: 2100, data: { jobId: 'j1', label: 'HP scan' } },
    { seq: 6, type: 'tool/result', time: 3000, data: { turn: 7, step: 1, message: { toolCallId: 'c1', role: 'tool', content: text('HP: no such file') } } },
    { seq: 7, type: 'user/message', time: 4000, data: { source: { kind: 'runtime-context' }, message: { role: 'user', content: text('cwd HP\\notes') } } },
    { seq: 8, type: 'step/end', time: 4100, data: { turn: 7, step: 1 } },
    userHit(9, 'what about HP again?'),
    { seq: 10, type: 'user/message', time: 9500, data: { source: { kind: 'rule-cue' }, message: { role: 'user', content: text('[规则提示] HP rule') } } },
    { seq: 11, type: 'assistant/message', time: 10_000, data: { turn: 8, step: 1, message: { role: 'assistant', content: text('HP again is 42') } } },
  ];
  const tool = createSessionLogTool({ sessionQuery: { readSession: async () => ({ events }) } });
  const exec = { agent: { id: 's1' } };
  const output = await tool.execute({ action: 'grep', query: 'hp' }, exec);
  assert.equal(output.split('\n')[0], 'session_log grep · query="hp" · 5 hits in 3 places · times are local');
  // The assistant message, its tool call and that call's result are one place; the user's message
  // and the next step's reply stand alone. The runtime snapshot, the rule cue and the job label
  // are not conversation.
  assert.deepEqual(rowHeads(output), [
    'seq=2,4,6 [assistant→tool-call→tool]',
    'seq=9 [user]',
    'seq=11 [assistant]',
  ]);
  assert.doesNotMatch(output, /seq=7|seq=10|seq=5|HP scan|cwd HP/);
  assert.match(output, /^seq=2,4,6 \[assistant→tool-call→tool\] [^\n]*: …\[reasoning\] HP is the term; check the file…$/m);

  // Neighbours are conversation only: around the user's hit the step/end marker is skipped.
  const withContext = await tool.execute({ action: 'grep', query: 'hp', context: 1, roles: 'user' }, exec);
  assert.match(withContext, /^  before seq=6 \[tool\] \d{2}-\d{2} \d{2}:\d{2}: HP: no such file$/m);
  assert.match(withContext, /^  after seq=11 \[assistant\] \d{2}-\d{2} \d{2}:\d{2}: HP again is 42$/m);
  assert.doesNotMatch(withContext, /step\/end|step\/end|turn 7 step 1 end/);

  // A long run inside one step is summarised as a seq span.
  const many = [
    { seq: 20, type: 'assistant/message', time: 20_000, data: { turn: 9, step: 1, message: { content: text('HP one') } } },
    ...[21, 22, 23, 24].map(seq => ({ seq, type: 'tool/call', time: seq * 1000, data: { name: 'read', turn: 9, step: 1, arguments: '{"path":"HP"}' } })),
  ];
  const span = createSessionLogTool({ sessionQuery: { readSession: async () => ({ events: many }) } });
  assert.match(await span.execute({ action: 'grep', query: 'HP' }, exec), /^seq=20…24 \(5 hits\) \[assistant→tool-call\] /m);
});

test('5.1.18 grep: order=newest, afterSeq/beforeSeq paging and the roles filter', async () => {
  const events = [1, 3, 5, 7, 9].map(seq => userHit(seq, `note ${seq} on HP`));
  events.push({ seq: 10, type: 'assistant/message', time: 600_000, data: { turn: 2, step: 1, message: { content: text('HP, said the notes') } } });
  const tool = createSessionLogTool({ sessionQuery: { readSession: async () => ({ events }) } });
  const exec = { agent: { id: 's1' } };

  const firstPage = await tool.execute({ action: 'grep', query: 'HP', limit: 2 }, exec);
  assert.deepEqual(rowSeqs(firstPage), [1, 3]);
  assert.match(firstPage, /^\[showing 2 places, oldest first; 4 newer places not shown: raise limit \(max 100\), order=newest, or afterSeq=3\]$/m);

  const newest = await tool.execute({ action: 'grep', query: 'HP', limit: 2, order: 'newest' }, exec);
  assert.deepEqual(rowSeqs(newest), [10, 9]);
  assert.match(newest, /^\[showing 2 places, newest first; 4 older places not shown: raise limit \(max 100\), order=oldest, or beforeSeq=9\]$/m);

  const page = await tool.execute({ action: 'grep', query: 'HP', afterSeq: 3, beforeSeq: 9, limit: 2 }, exec);
  assert.equal(page.split('\n')[0], 'session_log grep · query="HP" · 2 hits in 2 places · afterSeq=3 · beforeSeq=9 · times are local');
  assert.deepEqual(rowSeqs(page), [5, 7]);
  assert.doesNotMatch(page, /showing/);

  const mine = await tool.execute({ action: 'grep', query: 'HP', roles: 'assistant' }, exec);
  assert.deepEqual(rowSeqs(mine), [10]);
  assert.match(mine, /^session_log grep · query="HP" · 1 hit in 1 place · roles=assistant · times are local$/m);
  const none = await tool.execute({ action: 'grep', query: 'HP', roles: 'user, assistant', afterSeq: 10 }, exec);
  assert.match(none, /^session_log grep · query="HP" · no matches · roles=user,assistant · afterSeq=10$/m);
  assert.match(none, /^no matches; try another term or a shorter phrase\.$/m);
  assert.match(none, /^\(6 hits outside afterSeq\/beforeSeq\)$/m);
  const otherKind = await tool.execute({ action: 'grep', query: 'HP', roles: 'tool' }, exec);
  assert.match(otherKind, /^\(6 hits in other event kinds: leave roles out to see them\)$/m);
  // Summaries and developer messages are searched only when asked for.
  const gist = { seq: 11, type: 'compaction/summary', time: 700_000, data: { summary: text('HP was discussed') } };
  const withGist = createSessionLogTool({ sessionQuery: { readSession: async () => ({ events: [...events, gist] }) } });
  assert.doesNotMatch(await withGist.execute({ action: 'grep', query: 'HP', order: 'newest', limit: 1 }, exec), /seq=11/);
  assert.deepEqual(rowSeqs(await withGist.execute({ action: 'grep', query: 'HP', order: 'newest', limit: 1, roles: 'gist' }, exec)), [11]);

  await assert.rejects(tool.execute({ action: 'grep', query: 'HP', roles: 'banana' }, exec), /grep roles must be from user, assistant, tool-call, tool, gist, developer; unknown: banana/);
  await assert.rejects(tool.execute({ action: 'grep', query: 'HP', order: 'sideways' }, exec), /grep order must be "oldest" or "newest"/);
  await assert.rejects(tool.execute({ action: 'grep', query: 'HP', afterSeq: 'later' }, exec), /grep afterSeq must be an integer event seq/);
});

test('5.1.18 grep: a search does not find its own earlier grep calls', async () => {
  const grepArgs = JSON.stringify({ action: 'grep', query: 'HP' });
  const events = [
    userHit(1, 'HP first'),
    // An earlier search for the same term: the call inside the assistant message, the call event and its result.
    { seq: 2, type: 'assistant/message', time: 1000, data: { turn: 3, step: 1, message: { content: [
      { type: 'text', text: 'Searching for HP now.' },
      { type: 'tool-call', name: 'session_log', arguments: grepArgs },
    ] } } },
    { seq: 3, type: 'tool/call', time: 1100, data: { callId: 'g1', name: 'session_log', turn: 3, step: 1, arguments: grepArgs } },
    { seq: 4, type: 'tool/result', time: 1200, data: { turn: 3, step: 1, message: { toolCallId: 'g1', content: text('seq=1 [user] …HP first…') } } },
    // A read of the log is not a search and stays searchable.
    { seq: 5, type: 'tool/call', time: 2000, data: { callId: 'r1', name: 'session_log', turn: 3, step: 2, arguments: JSON.stringify({ action: 'get', seq: 1 }) } },
    { seq: 6, type: 'tool/result', time: 2100, data: { turn: 3, step: 2, message: { toolCallId: 'r1', content: text('[user/message | seq=1] HP first') } } },
    userHit(7, 'HP again'),
  ];
  const tool = createSessionLogTool({ sessionQuery: { readSession: async () => ({ events }) } });
  const exec = { agent: { id: 's1' } };
  const output = await tool.execute({ action: 'grep', query: 'HP' }, exec);
  // The assistant's own sentence stays (it is step 3/1); the search's call, arguments and result do not.
  assert.equal(output.split('\n')[0], 'session_log grep · query="HP" · 4 hits in 4 places · times are local');
  assert.deepEqual(rowHeads(output), ['seq=1 [user]', 'seq=2 [assistant]', 'seq=6 [tool]', 'seq=7 [user]']);
  assert.match(output, /^seq=2 \[assistant\] [^\n]*: …Searching for HP now\./m);
  assert.doesNotMatch(output, /seq=3|seq=4|seq=5|"action"/);
});

test('5.1.18 grep: a first row longer than the character limit is shown cut, not dropped', () => {
  const events = [userHit(1, `note 1 on HP ${'x'.repeat(200)}`), userHit(3, 'note 3 on HP'), userHit(5, 'note 5 on HP')];
  // The header is 62 characters; a 120-character budget leaves less than the first row needs.
  const output = grepRange({ sessionId: 's1', events, query: 'HP', maxChars: 120 });
  assert.equal(output.returned, 1);
  assert.equal(output.truncated, true);
  const lines = output.text.split('\n');
  assert.match(lines[1], /^seq=1 \[user\] \d{2}-\d{2} \d{2}:\d{2}: ….*… \[truncated \d+ chars\]$/);
  assert.equal(lines[2], '[showing 1 place, oldest first; 2 newer places not shown: raise limit (max 100), order=newest, or afterSeq=1]');
});
