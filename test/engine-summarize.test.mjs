import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { gistHeader } from '../src/provenance.mjs';

// The base compaction engine is resolved from the Host's own installation when it is present;
// elsewhere the bare package specifier is the fallback.
const resources = process.resourcesPath ?? path.join(path.dirname(process.execPath), 'resources');
Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true });
const { ContinuityEngine } = await import('../src/engine.mjs');
const BaseEngine = Object.getPrototypeOf(ContinuityEngine.prototype);

// summarize() whenever the citation fold did not make the summary: the inherited one-shot call, with the
// provenance header in the preview of long tool results and on top of what it returns. 5.1.21 lost the line
// that reads the header (deleted with the block beside it), so every compaction that got here threw
// `header is not defined` and nothing was compressed. No test ran these paths: a citation fold that succeeds
// returns before them. Three ways to get here, each pinned: no citation fold is set for the agent, the range
// holds nothing a citation fold can use, the fold itself fails.

const HEADER = gistHeader({ sessionId: 's1', startSeq: 1, endSeq: 2, count: 2 });
const ANSWER = { summary: [{ type: 'text', text: 'inherited summary' }], provider: 'provider-a', model: 'model-a' };
const INPUT = { messages: [
  { role: 'user', content: [{ type: 'text', text: '记录苹果方案' }] },
  // longer than the preview keeps, so the preview says where the original is: that line carries the header
  { role: 'tool', content: [{ type: 'text', text: 'x'.repeat(3000) }] },
] };
const TALK = [
  { seq: 1, type: 'user/message', data: { message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '记录苹果方案' }] } } },
  { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '已记录苹果方案' }] } } },
];

/** An engine with only what summarize() touches, made without the constructor (as context-carrier.test.mjs does). */
function engine() {
  const item = Object.create(ContinuityEngine.prototype);
  const warnings = [];
  Object.assign(item, {
    unifiedBatches: new Map(),
    citationFoldInputs: new Map(),
    citationFoldProjections: new WeakMap(),
    headers: new WeakMap(),
    citationFoldShadow: {},
    ctx: { logger: { warn: (line) => warnings.push(String(line)) } },
  });
  return { item, warnings };
}

/** The inherited one-shot call, replaced for one test: it notes what it was given and answers `answer`. */
function inherited(answer = ANSWER) {
  const real = BaseEngine.summarize;
  const calls = [];
  BaseEngine.summarize = async function (view, agent, signal) {
    calls.push({ self: this, view, agent, signal });
    return structuredClone(answer);
  };
  return { calls, restore: () => { BaseEngine.summarize = real; } };
}

/** What the three fallbacks have in common: one inherited call, its preview pointing at this fold, the header on top. */
function assertFallback(call, { header = HEADER } = {}) {
  const preview = call.view.messages[1].content[0].text;
  assert.ok(preview.length < 3000, 'the long tool result was previewed');
  assert.ok(preview.includes(`original retrievable via ${header}`), preview.slice(-200));
  assert.equal(call.result.summary.length, 1);
  assert.equal(call.result.summary[0].text, `${header}\ninherited summary`);
  assert.equal(call.result.provider, 'provider-a');
  assert.equal(call.result.model, 'model-a');
}

test('summarize() without a citation fold is the inherited summary, labelled with the header', async (t) => {
  const { item } = engine();
  const agent = { session: { id: 's1' } };
  item.headers.set(agent, HEADER);
  const base = inherited();
  t.after(base.restore);
  const signal = new AbortController().signal;
  const result = await item.summarize(INPUT, agent, signal);
  assert.equal(base.calls.length, 1);
  assert.equal(base.calls[0].self, item);
  assert.equal(base.calls[0].agent, agent);
  assert.equal(base.calls[0].signal, signal);
  assertFallback({ view: base.calls[0].view, result });
  assert.equal(INPUT.messages[1].content[0].text.length, 3000, 'the input itself is not changed');
});

test('summarize() falls back the same way when the range holds nothing a citation fold can use', async (t) => {
  const { item, warnings } = engine();
  const agent = { session: { id: 's1' } };
  item.headers.set(agent, HEADER);
  // a citation fold is set for this agent, and its plan comes out empty: no turn with words in the range
  item.citationFoldInputs.set(agent, { sessionId: 's1', events: [], start: 1, end: 2 });
  const base = inherited();
  t.after(base.restore);
  const result = await item.summarize(INPUT, agent, undefined);
  assert.equal(base.calls.length, 1);
  assert.equal(warnings.length, 0);
  assert.equal(item.citationFoldProjections.has(agent), false);
  assertFallback({ view: base.calls[0].view, result });
});

test('summarize() falls back the same way when the citation fold itself fails, and says so once', async (t) => {
  const { item, warnings } = engine();
  const agent = { session: { id: 's1' } };
  item.headers.set(agent, HEADER);
  // a range the fold can work on, and no provider to work with: the fold throws before it calls anything
  item.citationFoldInputs.set(agent, { sessionId: 's1', events: TALK, start: 1, end: 2 });
  const base = inherited();
  t.after(base.restore);
  const result = await item.summarize(INPUT, agent, undefined);
  assert.equal(base.calls.length, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^\[dsh-continuity\] citation fold fold-1-2 failed; using inherited summary: citation fold: provider required$/);
  assert.equal(item.citationFoldProjections.has(agent), false);
  assertFallback({ view: base.calls[0].view, result });
});

test('without a header for the agent the inherited summary comes back as it is', async (t) => {
  const { item } = engine();
  const agent = { session: { id: 's1' } };
  item.citationFoldInputs.set(agent, { sessionId: 's1', events: [], start: 1, end: 2 });
  const base = inherited({ ...ANSWER, usage: { input: 3, output: 4 } });
  t.after(base.restore);
  const result = await item.summarize(INPUT, agent, undefined);
  assert.equal(base.calls.length, 1);
  assert.ok(base.calls[0].view.messages[1].content[0].text.includes('original retrievable via session_log get on the gist range'));
  assert.deepEqual(result, { ...ANSWER, usage: { input: 3, output: 4 } });
});

test('a summary that is not a list of blocks is not annotated', async (t) => {
  const { item } = engine();
  const agent = { session: { id: 's1' } };
  item.headers.set(agent, HEADER);
  const odd = { summary: null, provider: 'provider-a', model: 'model-a' };
  const base = inherited(odd);
  t.after(base.restore);
  assert.deepEqual(await item.summarize(INPUT, agent, undefined), odd);
});

test('an agent in a unified batch is answered by the batch, and the inherited call is not made', async (t) => {
  const { item } = engine();
  const agent = { session: { id: 's1' } };
  item.headers.set(agent, HEADER);
  let asked = 0;
  item.unifiedBatches.set(agent, { summarize: async () => { asked += 1; return { summary: [{ type: 'text', text: 'batch summary' }] }; } });
  const base = inherited();
  t.after(base.restore);
  const result = await item.summarize(INPUT, agent, undefined);
  assert.equal(asked, 1);
  assert.equal(base.calls.length, 0);
  assert.deepEqual(result.summary, [{ type: 'text', text: 'batch summary' }]);
});
