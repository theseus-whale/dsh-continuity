import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { hasProtectedSystemHead } from '../src/session-format-guard.mjs';

// The base compaction engine is resolved from the Host's own installation when it is present;
// elsewhere the bare package specifier is the fallback.
const resources = process.resourcesPath ?? path.join(path.dirname(process.execPath), 'resources');
Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true });
const { ContinuityEngine } = await import('../src/engine.mjs');

const root = path.resolve('.test-temp', 'protected-head');
// Independent format check kept outside the package; the sequence test is skipped where it is absent.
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

/** Everything the per-step context carrier touches, without running the constructor. */
function bareEngine() {
  const engine = Object.create(ContinuityEngine.prototype);
  Object.assign(engine, {
    warned: new Set(),
    contextInjectTurn: new WeakMap(),
    skillInjectKey: new WeakMap(),
    skillMsgSeq: new WeakMap(),
    rulesMsgSeq: new WeakMap(),
    habitsMsgSeq: new WeakMap(),
    headerState: new WeakMap(),
    rulesSizeShown: new WeakMap(),
    infoHashes: new Set(),
    infoCursor: 0,
    infoInit: false,
    stallTurns: 0,
    stallShownAt: 0,
  });
  return engine;
}

/** Point every home the engine reads (the continuity root and the diagnostics root) at the test directory. */
async function withHome(fn) {
  const names = ['DSH_CONTINUITY_HOME', 'USERPROFILE', 'HOME'];
  const previous = names.map(name => process.env[name]);
  process.env.DSH_CONTINUITY_HOME = root;
  process.env.USERPROFILE = root;
  process.env.HOME = root;
  try { return await fn(); } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  }
}

test('protected head exists only when the first surface event is system/message', () => {
  assert.equal(hasProtectedSystemHead(sessionWith([])), false);
  assert.equal(hasProtectedSystemHead(sessionWith(['user/message'])), false);
  assert.equal(hasProtectedSystemHead(sessionWith(['system/message'])), true);
  assert.equal(hasProtectedSystemHead(sessionWith(['system/message', 'user/message'])), true);
});

test('injectContext does not append before a protected system head exists', async () => {
  const session = sessionWith(['step/start', 'user/message']);
  const before = session.events.length;
  const engine = bareEngine();
  await withHome(() => engine.injectContext({ session }));
  assert.equal(session.events.length, before);
  assert.equal(hasProtectedSystemHead(session), false);
});

test('the context carrier lands once the protected head exists and is not appended twice in a turn', async () => {
  const session = sessionWith(['step/start', 'system/message', 'user/message']);
  await withHome(async () => {
    fs.mkdirSync(path.join(root, 'sessions', session.id), { recursive: true });
    fs.writeFileSync(path.join(root, 'sessions', session.id, 'rules.md'), '## 规矩一\n正文\n', 'utf8');
    const engine = bareEngine();
    await engine.injectContext({ session, lastTurn: 1 });
    await engine.injectContext({ session, lastTurn: 1 });
  });
  const carriers = session.events.filter(event => event.type === 'user/message' && event.data?.message?.source?.kind === 'runtime-context');
  assert.equal(carriers.length, 1);
  assert.equal(carriers[0].surfaceOp, 'append');
  const text = carriers[0].data.message.content[0].text;
  assert.match(text, /^\[规则\] Continuity 自己的硬规则/);
  assert.match(text, /规矩一 · 全文 /);
  assert.match(text, /\[规矩·rules\.md 全文\]\n[\s\S]*正文/);
  assert.equal(carriers[0].data.message.source.sections[0].name, 'continuity:threads');
});

test('a valid step → system → plugin carrier sequence passes the format doctor', { skip: !fs.existsSync(doctor) && 'format doctor not present' }, async () => {
  const session = sessionWith(['step/start', 'system/message']);
  await withHome(async () => {
    fs.mkdirSync(path.join(root, 'sessions', session.id), { recursive: true });
    fs.writeFileSync(path.join(root, 'sessions', session.id, 'rules.md'), '## 规矩一\n正文\n', 'utf8');
    await bareEngine().injectContext({ session });
  });
  const file = path.join(root, 'valid-sequence.jsonl');
  fs.writeFileSync(file, session.events.map(event => JSON.stringify(event)).join('\n') + '\n');
  const report = JSON.parse(execFileSync(process.execPath, [doctor, file], { encoding: 'utf8' }));
  assert.equal(report.violations, 0);
});
