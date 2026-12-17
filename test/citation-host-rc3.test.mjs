import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { installTurnPingPreStep } from '../src/turn-ping/pre-step.mjs';
import { readToolCatalog } from '../src/index.mjs';

// These tests run in the real DSH Electron Node mode. The engine and Cordis must
// come from the same rc3 ASAR, just as they do in the installed desktop Host.
const resources = process.resourcesPath ?? path.join(path.dirname(process.execPath), 'resources');
Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true });
const { ContinuityEngine } = await import('../src/engine.mjs');
const { Service } = await import(pathToFileURL(path.join(
  resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js',
)).href);

function hostHarness() {
  const projectionDefinitions = [];
  const requests = [];
  const provided = [];
  const ctx = {
    reflect: {
      provide(name, value) { provided.push({ name, value }); },
    },
    get(name) { return ctx[name]; },
    sessionProjections: {
      register(definition) {
        projectionDefinitions.push(definition);
        return Promise.resolve({
          stateOf(session) {
            return (session.events ?? []).reduce((state, event) => definition.apply(state, event), definition.init());
          },
        });
      },
    },
    llm: {
      async *stream(options) {
        requests.push(options);
        yield { type: 'text-delta', text: '继承摘要。' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    },
    tokenMeter: {},
    sessions: {},
    logger: { info() {}, warn() {} },
  };
  return { ctx, projectionDefinitions, requests, provided };
}

function constructEngine(harness) {
  return new ContinuityEngine(harness.ctx, {
    compactionBasic: { auto: false },
    provenance: { standingConvention: false },
  });
}

function routedAgent() {
  const session = {
    id: 'rc3-route',
    events: [{
      seq: 1,
      type: 'assistant/message',
      data: { message: { role: 'assistant', source: { kind: 'model', provider: 'answered-provider', model: 'answered-model' }, content: [] } },
    }],
    requestHeader() { return { config: { provider: 'header-provider', model: 'header-model' } }; },
    toolHistory() { return []; },
  };
  return { session, options: { provider: 'option-provider', model: 'option-model' } };
}

function surfaceAgent() {
  const events = [
    { seq: 1, type: 'system/message', data: { message: { role: 'system', content: [{ type: 'text', text: 'system' }] } } },
    { seq: 2, type: 'user/message', data: { message: { role: 'user', content: [{ type: 'text', text: 'old user' }] } } },
    { seq: 3, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'old answer' }] } } },
    { seq: 4, type: 'user/message', data: { message: { role: 'user', content: [{ type: 'text', text: 'recent user' }] } } },
  ];
  const session = {
    id: 'rc3-protected-head',
    seq: 5,
    events,
    surface: { nodes: [1, 2, 3, 4], replaceGeneration: 0 },
    eventAt(seq) { return events.find(event => event.seq === seq); },
    deriveEventMessage(event) { return event?.data?.message ?? null; },
  };
  return { session };
}

test('rc3 engine construction inherits sessionProjections and initializes the answered-route projection', async () => {
  const harness = hostHarness();
  assert.ok(ContinuityEngine.inject.includes('sessionProjections'));
  assert.deepEqual(ContinuityEngine.inject, Object.getPrototypeOf(ContinuityEngine).inject);
  const engine = constructEngine(harness);
  assert.ok(engine.answeredRoute);
  assert.equal(harness.projectionDefinitions.length, 1);
  assert.equal(harness.projectionDefinitions[0].key, 'compactionAnsweredRoute');
  await engine[Service.init]();
  assert.equal(harness.provided[0].name, 'compaction');
  assert.equal(harness.provided[0].value, engine);
});

test('the inherited rc3 summarizer routes to the latest answered message before header and options', async () => {
  const harness = hostHarness();
  const engine = constructEngine(harness);
  await engine[Service.init]();
  const agent = routedAgent();
  const result = await engine.summarize({
    messages: [{ role: 'user', content: [{ type: 'text', text: '请压缩这段历史。' }] }],
  }, agent);
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.requests[0].provider, 'answered-provider');
  assert.equal(harness.requests[0].model, 'answered-model');
  assert.equal(harness.requests[0].purpose, 'compaction');
  assert.equal(result.provider, 'answered-provider');
  assert.equal(result.model, 'answered-model');
  assert.deepEqual(result.summary, [{ type: 'text', text: '继承摘要。' }]);
});

test('oldestRange excludes the initial system node and rc3 rejects an explicit range containing it', async () => {
  const harness = hostHarness();
  const engine = constructEngine(harness);
  const agent = surfaceAgent();
  const measurement = { nodes: [1, 2, 3, 4].map(seq => ({ seq, tokens: 10 })) };
  engine.measured.set(agent, { windowTokens: 0, measurement });
  const selected = engine.oldestRange(agent, 20);
  assert.equal(selected.start, 2);
  assert.equal(selected.end, 3);
  assert.deepEqual(selected.seqs, [2, 3]);
  await assert.rejects(
    engine.compactRegion(1, 2, agent),
    /selected range includes the protected initial system message/,
  );
});

test('rc3 getAll supplies live tool metadata, while the 0.2 schemas fallback remains readable', () => {
  const agent = { id: 'agent-1' };
  const modern = readToolCatalog({
    getAll(scope) {
      assert.equal(scope, agent);
      return [{ name: 'memory_recall', help: '回忆工具说明', description: '回忆', parameters: { type: 'object' } }];
    },
    schemas() { throw new Error('rc3 must not call removed schemas()'); },
  }, agent);
  assert.equal(modern.observed, true);
  assert.equal(modern.api, 'getAll');
  assert.deepEqual(modern.entries.map(tool => tool.name), ['memory_recall']);
  assert.equal(modern.entries[0].help, '回忆工具说明');

  const legacy = readToolCatalog({
    schemas(scope) {
      assert.equal(scope, agent);
      return [{ name: 'session_log', description: '原文检索', inputSchema: { type: 'object' } }];
    },
  }, agent);
  assert.equal(legacy.observed, true);
  assert.equal(legacy.api, 'schemas');
  assert.deepEqual(legacy.entries.map(tool => tool.name), ['session_log']);
  assert.deepEqual(readToolCatalog({}, agent), { entries: [], observed: false, api: null });
});

test('continuity-ptc mounts the rc3 registry and never references the retired executor package', () => {
  const patch = fs.readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  assert.match(patch, /- id: tool-registry-ptc\n\s+name: '@deepseek-ai\/dsh-tool-registry-ptc'/);
  assert.doesNotMatch(patch, /dsh-tool-executor-ptc|id: tool-executor-ptc/);
});

test('agent/pre-step preserves the rc3 decision and payload shape when all cues are off', async () => {
  let handler;
  const current = { role: 'user', content: [{ type: 'text', text: '继续当前任务' }], source: { kind: 'user' } };
  const session = {
    id: 'rc3-pre-step',
    surface: { nodes: [1] },
    eventAt(seq) { return { seq, type: 'user/message', data: { message: current } }; },
    append() { throw new Error('no cue should be retired'); },
    snapshotEvents() { return []; },
  };
  installTurnPingPreStep({
    ctx: { on(name, fn) { if (name === 'agent/pre-step') handler = fn; } },
    config: {
      mode: 'opt-in', boundaries: { allowLiveInjection: true },
      autoRecall: { mode: 'off' }, ruleCue: { mode: 'off' }, citationShadow: { cueMode: 'off' },
    },
    beforeAnswer: async () => { throw new Error('off mode must not retrieve'); },
    log: {},
  });
  const decision = { kind: 'enter', messages: [current], startsRequestSeries: true };
  const signal = new AbortController().signal;
  const payload = {
    agent: { session }, messages: [current], turn: 2, step: 0, signal,
    modelSelection: { provider: 'p', model: 'm' },
  };
  const returned = await handler(payload, async () => decision);
  assert.equal(returned, decision);
  assert.equal(returned.kind, 'enter');
  assert.deepEqual(returned.messages, [current]);
  assert.equal(returned.startsRequestSeries, true);
  assert.equal('modelSelection' in returned, false);
  assert.equal(payload.turn, 2);
  assert.equal(payload.step, 0);
  assert.equal(payload.signal, signal);

  const rejected = { kind: 'reject' };
  assert.equal(await handler(payload, async () => rejected), rejected);
});
