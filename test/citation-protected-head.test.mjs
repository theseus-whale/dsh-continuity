import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { hasProtectedSystemHead } from '../src/session-format-guard.mjs';
import { maybeOnboard } from '../src/memory/onboarding.mjs';

Object.defineProperty(process, 'resourcesPath', { value: 'C:\\Users\\35794\\AppData\\Local\\Programs\\DeepSeek Harness\\resources', configurable: true });
const { ContinuityEngine } = await import('../src/engine.mjs');

const root = path.resolve('.test-temp', 'protected-head');
const doctor = path.resolve('../../install-5.1.0-shadow.2/continuity-before-rebuild/doctor.mjs');

beforeEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
});

function sessionWith(types = []) {
  const events = types.map((type, index) => ({ seq: index + 1, type, data: {} }));
  const session = {
    id: 'protected-test',
    events,
    surface: { nodes: events.map(event => event.seq) },
    eventAt(seq) { return events.find(event => event.seq === seq) ?? null; },
    append(type, data, options = {}) {
      const event = { seq: events.length + 1, type, data: { message: data }, surfaceOp: options.surfaceOp ?? 'append' };
      events.push(event);
      this.surface.nodes.push(event.seq);
      return event;
    },
  };
  return session;
}

function withHome(fn) {
  const previous = process.env.DSH_CONTINUITY_HOME;
  process.env.DSH_CONTINUITY_HOME = root;
  try { return fn(); } finally {
    if (previous === undefined) delete process.env.DSH_CONTINUITY_HOME;
    else process.env.DSH_CONTINUITY_HOME = previous;
  }
}

test('protected head exists only when the first surface event is system/message', () => {
  assert.equal(hasProtectedSystemHead(sessionWith([])), false);
  assert.equal(hasProtectedSystemHead(sessionWith(['user/message'])), false);
  assert.equal(hasProtectedSystemHead(sessionWith(['system/message'])), true);
  assert.equal(hasProtectedSystemHead(sessionWith(['system/message', 'user/message'])), true);
});

test('injectThreadContext does not append before a protected system head exists', async () => {
  const session = sessionWith(['step/start', 'user/message']);
  const before = session.events.length;
  const engine = Object.create(ContinuityEngine.prototype);
  await engine.injectThreadContext({ session });
  assert.equal(session.events.length, before);
  assert.equal(hasProtectedSystemHead(session), false);
});

test('ensureHistoryMap waits instead of writing a carrier without a protected head', async () => {
  const session = sessionWith(['step/start', 'user/message']);
  const before = session.events.length;
  fs.mkdirSync(path.join(root, 'sessions', session.id), { recursive: true });
  const engine = Object.create(ContinuityEngine.prototype);
  engine.threads = { inject: true };
  await withHome(() => engine.ensureHistoryMap({ session }));
  const probe = JSON.parse(fs.readFileSync(path.join(root, 'sessions', session.id, 'history-map-probe.json'), 'utf8'));
  assert.equal(probe.reason, 'returned-protected-head-not-ready');
  assert.equal(session.events.length, before);
});

test('onboarding leaves no pending state before the protected head, then retries successfully', () => {
  const session = sessionWith(['step/start', 'system/message', 'user/message']);
  const stateFile = path.join(root, 'bootstrap.json');
  const first = maybeOnboard({ session, messages: [], home: root, stateFile });
  assert.equal(first, true);
  const second = maybeOnboard({ session, messages: [], home: root, stateFile });
  assert.equal(second, false);
  assert.equal(session.events.filter(event => event.type === 'user/message' && event.data?.message?.source?.kind === 'runtime-context').length, 1);
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(state.status, 'done');
});

test('onboarding before a protected head does not append or mark a pending injection', () => {
  const session = sessionWith(['step/start', 'user/message']);
  const before = session.events.length;
  const stateFile = path.join(root, 'bootstrap.json');
  const result = maybeOnboard({ session, messages: [], home: root, stateFile });
  assert.equal(result, false);
  assert.equal(session.events.length, before);
  assert.equal(fs.existsSync(stateFile), false);
});

test('a valid step → system → plugin carrier sequence passes the format doctor', () => {
  const session = sessionWith(['step/start', 'system/message']);
  const stateFile = path.join(root, 'bootstrap.json');
  assert.equal(maybeOnboard({ session, messages: [], home: root, stateFile }), true);
  const file = path.join(root, 'valid-sequence.jsonl');
  fs.writeFileSync(file, session.events.map(event => JSON.stringify(event)).join('\n') + '\n');
  const report = JSON.parse(execFileSync(process.execPath, [doctor, file], { encoding: 'utf8' }));
  assert.equal(report.violations, 0);
});
