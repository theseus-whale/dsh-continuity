import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// The base compaction engine is resolved from the Host's own installation when it is present;
// elsewhere the bare package specifier is the fallback.
const resources = process.resourcesPath ?? path.join(path.dirname(process.execPath), 'resources');
Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true });
const { ContinuityEngine } = await import('../src/engine.mjs');

// The per-step context carrier: the rules.md / habits.md summaries, their full text when new or
// changed, and the skill bodies the last user message selects. This is the one thing the engine
// appends on its own every turn, so its lifecycle is pinned here: once per turn, one carrier,
// replaced in place after an edit, restored after a fold.
const root = path.resolve('.test-temp', 'context-carrier');

beforeEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
});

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

/** A session whose surface starts with the system head; `append` honours replace like the Host does. */
function makeSession(id = 'carrier-test') {
  const events = [{ seq: 1, type: 'system/message', data: { message: { role: 'system', content: [{ type: 'text', text: 'system' }] } } }];
  const session = {
    id,
    events,
    seq: 1,
    surface: { nodes: [1] },
    eventAt(seq) { return events.find(event => event.seq === seq) ?? null; },
    add(type, data) {
      const event = { seq: events.length + 1, type, data };
      events.push(event);
      this.seq = event.seq;
      this.surface.nodes.push(event.seq);
      return event;
    },
    append(type, data, options = {}) {
      const op = options.surfaceOp?.op ?? 'append';
      const event = { seq: events.length + 1, type, data: { message: data }, surfaceOp: options.surfaceOp ?? 'append', sourceEventSeqs: options.sourceEventSeqs };
      events.push(event);
      this.seq = event.seq;
      if (op === 'replace') {
        const { startSeq, endSeq } = options.surfaceOp;
        const kept = this.surface.nodes.filter(seq => seq < startSeq || seq > endSeq);
        kept.splice(kept.filter(seq => seq < startSeq).length, 0, event.seq);
        this.surface.nodes = kept;
      } else {
        this.surface.nodes.push(event.seq);
      }
      return event;
    },
  };
  return session;
}

const user = (session, text) => session.add('user/message', { message: { role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } } });
const tool = (session, text) => session.add('tool/result', { message: { role: 'tool', content: [{ type: 'text', text }] } });

/** Carriers currently on the surface, oldest first. */
function carriers(session) {
  return session.surface.nodes.map(seq => session.eventAt(seq)).filter(event => event?.data?.message?.source?.kind === 'runtime-context');
}

const textOf = event => event.data.message.content[0].text;

function writeSessionFile(id, name, text) {
  const dir = path.join(root, 'sessions', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), text, 'utf8');
  return path.join(dir, name);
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

// The Host keeps one agent object per session; per-agent memory (what was injected, which skills)
// lives in WeakMaps keyed by it, so the tests step one agent instead of making a new one.
const agentFor = session => ({ session });
const step = (engine, agent, turn) => {
  agent.lastTurn = turn;
  return engine.injectContext(agent);
};

test('a new session gets the full rules and habits once, with their summaries and paths', async () => {
  const session = makeSession();
  const rulesPath = writeSessionFile(session.id, 'rules.md', '## 甲\n甲正文\n');
  const habitsPath = writeSessionFile(session.id, 'habits.md', '## 乙\n乙正文\n');
  await withHome(async () => {
    const engine = bareEngine();
    const agent = agentFor(session);
    await step(engine, agent, 1);
    await step(engine, agent, 1);
    await step(engine, agent, 2);
  });
  const found = carriers(session);
  assert.equal(found.length, 1, 'one carrier for the first turn; a later step or turn adds none');
  const text = textOf(found[0]);
  const lines = text.split('\n');
  assert.match(lines[0], /^\[规则\] Continuity 自己的硬规则（AGENTS 要求必须读；只改这份，不改 AGENTS）：甲 · 全文 /);
  assert.ok(lines[0].endsWith(rulesPath));
  assert.match(lines[1], /^\[习惯\] Continuity 自己的软偏好（与 rules 冲突时让位；只改这份）：乙 · 全文 /);
  assert.ok(lines[1].endsWith(habitsPath));
  assert.ok(text.includes('[规矩·rules.md 全文]\n这是你自己的规矩。AGENTS 只要求你读最新版；这份 rules 你可以改、可以删、可以拒绝。AGENTS 本身不改。\n## 甲\n甲正文\n'));
  assert.ok(text.endsWith('\n[习惯·habits.md 全文]\n这是你自己的软偏好。它让位 rules；这份可以改，AGENTS 不改。\n## 乙\n乙正文\n'));
  assert.match(found[0].data.message.source.continuityRules.signature, /^[0-9a-f]{64}$/);
});

test('a session without rules.md or habits.md is seeded from the package templates', async () => {
  const session = makeSession('seed-test');
  await withHome(() => step(bareEngine(), agentFor(session), 1));
  const template = fs.readFileSync(new URL('../templates/rules.md', import.meta.url), 'utf8');
  assert.equal(fs.readFileSync(path.join(root, 'sessions', session.id, 'rules.md'), 'utf8'), template);
  assert.equal(fs.readFileSync(path.join(root, 'sessions', session.id, 'habits.md'), 'utf8'), fs.readFileSync(new URL('../templates/habits.md', import.meta.url), 'utf8'));
  const found = carriers(session);
  assert.equal(found.length, 1);
  assert.match(textOf(found[0]), /：1\. 证据与表达 · 2\. 历史检索与回读/);
});

test('editing rules.md replaces the carrier in place instead of adding a second one', async () => {
  const session = makeSession();
  writeSessionFile(session.id, 'rules.md', '## 甲\n甲正文\n');
  await withHome(async () => {
    const engine = bareEngine();
    const agent = agentFor(session);
    await step(engine, agent, 1);
    const first = carriers(session)[0];
    writeSessionFile(session.id, 'rules.md', '## 丙\n丙正文\n');
    await step(engine, agent, 2);
    const found = carriers(session);
    assert.equal(found.length, 1);
    assert.notEqual(found[0].seq, first.seq, 'the carrier is a new event');
    assert.equal(session.surface.nodes.length, 2, 'system head + one carrier');
    assert.deepEqual(found[0].sourceEventSeqs, [first.seq]);
    assert.deepEqual(found[0].surfaceOp, { op: 'replace', startSeq: first.seq, endSeq: first.seq });
    const text = textOf(found[0]);
    assert.match(text, /：丙 · 全文 /);
  });
});

test('a carrier that left the surface (folded) is injected again with the full text', async () => {
  const session = makeSession();
  writeSessionFile(session.id, 'rules.md', '## 甲\n甲正文\n');
  await withHome(async () => {
    const engine = bareEngine();
    const agent = agentFor(session);
    await step(engine, agent, 1);
    const first = carriers(session)[0];
    session.surface.nodes = session.surface.nodes.filter(seq => seq !== first.seq);
    await step(engine, agent, 2);
    const found = carriers(session);
    assert.equal(found.length, 1);
    assert.equal(found[0].surfaceOp, 'append');
  });
});

test('a skill the last user message selects is injected with its body and then kept as one line', async () => {
  const session = makeSession();
  writeSessionFile(session.id, 'rules.md', '## 甲\n甲正文\n');
  fs.mkdirSync(path.join(root, 'skills'), { recursive: true });
  fs.writeFileSync(path.join(root, 'skills', 'index.json'), JSON.stringify({
    skills: [{ name: '发布', file: 'release.md', aliases: [] }],
    byKeyword: { '发布': 'release.md' },
  }), 'utf8');
  fs.writeFileSync(path.join(root, 'skills', 'release.md'), '---\nname: 发布\n---\n发布步骤正文\n', 'utf8');
  await withHome(async () => {
    const engine = bareEngine();
    const agent = agentFor(session);
    user(session, '帮我做发布');
    await step(engine, agent, 1);
    let found = carriers(session);
    assert.equal(found.length, 1);
    assert.match(textOf(found[0]), /\n\[技能\] 正在用：发布\n\n\[技能正文\] [^\n]+\n\n发布步骤正文$/);

    // Next turn, same skill: the carrier already on the surface still carries the body.
    await step(engine, agent, 2);
    found = carriers(session);
    assert.equal(found.length, 1);

    // The carrier was folded: the full rules come back on a new carrier. The skill set did not
    // change, so the body is not repeated; this pins what the engine does today.
    session.surface.nodes = session.surface.nodes.filter(seq => seq !== found[0].seq);
    await step(engine, agent, 3);
    found = carriers(session);
    assert.equal(found.length, 1);
    assert.match(textOf(found[0]), /\[规矩·rules\.md 全文\]/);
    assert.match(textOf(found[0]), /\n\[技能\] 正在用：发布$/);
  });
});

test('three turns of tool results with no new content raise the fork hint once per count', async () => {
  const session = makeSession();
  writeSessionFile(session.id, 'rules.md', '## 甲\n甲正文\n');
  await withHome(async () => {
    const engine = bareEngine();
    const agent = agentFor(session);
    for (const turn of [1, 2, 3, 4]) {
      tool(session, 'same output');
      await step(engine, agent, turn);
    }
    const found = carriers(session);
    assert.equal(found.length, 2);
    assert.match(textOf(found[1]), /\[分叉\] 连续 3 轮工具回执没有新内容：把错误原文拿去搜，或换一条路。$/);
    assert.doesNotMatch(textOf(found[1]), /\[规矩·rules\.md 全文\]/, 'a reminder does not repeat the full rules');
  });
});

test('an oversized rules.md gets one size reminder, not one per turn', async () => {
  const session = makeSession();
  writeSessionFile(session.id, 'rules.md', `${Array.from({ length: 201 }, () => '规则行').join('\n')}\n`);
  await withHome(async () => {
    const engine = bareEngine();
    const agent = agentFor(session);
    await step(engine, agent, 1);
    await step(engine, agent, 2);
    const found = carriers(session);
    assert.equal(found.length, 1);
    assert.match(textOf(found[0]), /\n\[规则膨胀\?\] 202 行 \/ \d+ KB —— 同症状两条就合并，别让它变成手册$/);
  });
});

test('each injection is recorded in inject-log.jsonl with what it did and why', async () => {
  const session = makeSession('log-test');
  writeSessionFile(session.id, 'rules.md', '## 甲\n甲正文\n');
  writeSessionFile(session.id, 'habits.md', '');
  // The audit log is appended under <home>/.dsh/continuity without creating directories.
  fs.mkdirSync(path.join(root, '.dsh', 'continuity'), { recursive: true });
  await withHome(async () => {
    const engine = bareEngine();
    const agent = agentFor(session);
    await step(engine, agent, 1);
    await step(engine, agent, 2);
  });
  const rows = fs.readFileSync(path.join(root, '.dsh', 'continuity', 'inject-log.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => [row.sessionId, row.rulesInjected, row.action, row.reason, row.rulesCarrierCount, row.reuseHeader]), [
    ['log-test', true, 'append', 'missing-carrier', 0, false],
    ['log-test', false, 'none', 'unchanged-visible', 1, true],
  ]);
  for (const row of rows) {
    assert.equal(row.news, false);
    assert.equal(row.skillsInjected, false);
  }
});
