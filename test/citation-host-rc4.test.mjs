import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readCitationSession } from '../src/fullseed/host-rebuild.mjs';

const resources = process.resourcesPath ?? path.join(path.dirname(process.execPath), 'resources');
Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true });
const host = name => import(pathToFileURL(path.join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', name, 'lib', 'index.js')).href);
const { ContinuityEngine } = await import('../src/engine.mjs');

test('rc4 live citation reads use real immutable session data without calling the detached reader', async () => {
  const { ArraySessionData } = await host('dsh-session-data');
  const { buildSessionHeader } = await host('dsh-session');
  const { Session } = await host('dsh-session-store');
  const { SessionQueryEngine } = await host('dsh-session-query');
  const session = Session.fromData(new ArraySessionData({
    header: buildSessionHeader('synthetic'), events: [], inheritedEventCount: 0,
  }, {}), { mode: 'create' });
  const ctx = {
    sessions: new Map([[session.id, session]]), reflect: { provide() {} },
    get(name) { return this[name]; }, inject() { return { dispose() {} }; }, effect() {},
  };
  const query = new SessionQueryEngine(ctx);
  session.append('turn/start', { turn: 1 });
  const detached = await query.readSession(session.id);
  query.readSession = () => assert.fail('unnecessary readSession');
  const pending = readCitationSession(query, session.id);
  session.append('turn/end', { turn: 1 });
  const first = await pending;
  assert.deepEqual(first.events, detached.events);
  assert.notEqual(first.events[0], detached.events[0]);
  assert.equal(first.events[0], (await session.readEvents())[0]);
  assert.ok(Object.isFrozen(first.events[0]));
  assert.equal((await readCitationSession(query, session.id)).events.length, 2);
  assert.equal(first.events.length, 1);
});

test('ordinary text and small images skip history, two non-text replacements share one lookup', async () => {
  let reads = 0;
  const result = (type, callId) => ({ type: 'tool/result', data: { message: {
    source: { callId }, content: [{ type, size: 123, text: 'test' }],
  } } });
  const events = [
    { type: 'tool/call', data: { callId: 'f', name: 'open_file' } },
    { type: 'tool/call', data: { callId: 'a', name: 'audio' } },
    result('image', 'i'), result('text', 't'), result('file', 'f'), result('audio', 'a'),
  ];
  const appends = [];
  const session = {
    id: 'synthetic', surface: { nodes: [2, 3] }, eventAt: seq => events[seq],
    snapshotEvents: () => { reads++; return events; },
    append: (...args) => appends.push(args),
  };
  const engine = { semanticSummaryFor: async () => null, ctx: { tokenMeter: { estimateMessage: () => 100 } } };
  const handle = () => ContinuityEngine.prototype.handleNonTextResults.call(engine, { session });
  assert.deepEqual(await handle(), { count: 0, chars: 0, tokens: 0 });
  assert.equal(reads, 0);
  session.surface.nodes.push(4, 5);
  assert.equal((await handle()).count, 2);
  assert.equal(reads, 1);
  assert.equal(appends.length, 4);
  assert.match(appends[1][1].message.content[0].text, /tool=open_file .*call=f/);
  assert.match(appends[3][1].message.content[0].text, /tool=audio .*call=a/);
});
