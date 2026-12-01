import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { enrollContinuitySession, selectContinuityWithEnrollment } from '../src/session-enrollment.mjs';
import { resolveTurnPingConfig } from '../src/turn-ping/local-config.mjs';
import { resolveUnifiedFoldConfig } from '../src/fold/unified-config.mjs';

const root = path.resolve('.test-temp', 'session-enrollment');
const memoryFile = path.join(root, 'local', 'memory-resonance.json');
const foldFile = path.join(root, 'local', 'unified-fold.json');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const text = value => `${JSON.stringify(value, null, 2)}\n`;

function setup({ memory = {}, fold = {}, ids = ['old-session'] } = {}) {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(memoryFile), { recursive: true });
  const baseMemory = {
    enabled: true, sessionIds: ids, provider: 'deepseek-official', model: 'deepseek-flash',
    citationShadow: { enabled: true, cueMode: 'record-only', calibration: { status: 'un-calibrated', tau: 0.64, delta: 0.02 } },
    ...memory,
  };
  const baseFold = {
    enabled: true, sessionIds: ids, providerId: 'deepseek-official', model: 'deepseek-flash',
    citationShadow: { enabled: true, embeddingModel: '<model>' },
    ...fold,
  };
  fs.writeFileSync(memoryFile, text(baseMemory));
  fs.writeFileSync(foldFile, text(baseFold));
  return { baseMemory, baseFold };
}

function args(overrides = {}) {
  return {
    sessionId: 'new-session', home: root,
    turnPingLocalConfig: './local/memory-resonance.json',
    unifiedFoldLocalConfig: './local/unified-fold.json',
    ...overrides,
  };
}

test('selecting Continuity enrolls the current session in both overlays and live allowlists', async () => {
  setup();
  const turnPing = { sessionIds: ['old-session'] };
  const unifiedFold = { sessionIds: new Set(['old-session']) };
  const allowedSessions = new Set(['old-session']);
  const calls = [];
  const result = await selectContinuityWithEnrollment({
    ...args({ turnPing, unifiedFold, allowedSessions }),
    presets: { select: async (agent, preset) => { calls.push([agent, preset]); return 'continuity'; } },
    agent: { id: 'new-session' },
  });
  assert.deepEqual(calls, [[{ id: 'new-session' }, 'continuity']]);
  assert.equal(result.after, 'continuity');
  assert.equal(result.enrollment.status, 'enrolled');
  assert.deepEqual(read(memoryFile).sessionIds, ['old-session', 'new-session']);
  assert.deepEqual(read(foldFile).sessionIds, ['old-session', 'new-session']);
  assert.equal(read(memoryFile).citationShadow.cueMode, 'record-only');
  assert.equal(read(memoryFile).citationShadow.calibration.tau, 0.64);
  assert.equal(read(foldFile).citationShadow.embeddingModel, '<model>');
  assert.deepEqual(turnPing.sessionIds, ['old-session', 'new-session']);
  assert.equal(unifiedFold.sessionIds.has('new-session'), true);
  assert.equal(allowedSessions.has('new-session'), true);
});

test('already-started Continuity sessions skip Host reselection and remain byte-idempotent', async () => {
  setup({ ids: ['new-session'] });
  const beforeMemory = fs.readFileSync(memoryFile);
  const beforeFold = fs.readFileSync(foldFile);
  let selectCalls = 0;
  const result = await selectContinuityWithEnrollment({
    ...args(),
    presets: {
      composedPreset: ctx => { assert.equal(ctx, 'agent-context'); return 'continuity'; },
      select: async () => { selectCalls += 1; throw new Error('This session has already started'); },
    },
    agent: {
      id: 'new-session', ctx: 'agent-context',
      session: { id: 'new-session', header: { agentPreset: 'standard' } },
    },
  });
  assert.equal(selectCalls, 0);
  assert.equal(result.after, 'continuity');
  assert.equal(result.enrollment.status, 'already-authorized');
  assert.deepEqual(result.enrollment.changedFiles, []);
  assert.deepEqual(fs.readFileSync(memoryFile), beforeMemory);
  assert.deepEqual(fs.readFileSync(foldFile), beforeFold);
});

test('repeat selection is idempotent and does not rewrite either overlay', () => {
  setup();
  enrollContinuitySession(args());
  const beforeMemory = fs.readFileSync(memoryFile);
  const beforeFold = fs.readFileSync(foldFile);
  const result = enrollContinuitySession(args());
  assert.equal(result.status, 'already-authorized');
  assert.deepEqual(result.changedFiles, []);
  assert.deepEqual(fs.readFileSync(memoryFile), beforeMemory);
  assert.deepEqual(fs.readFileSync(foldFile), beforeFold);
});

test('disabled or explicitly non-enrolling overlays remain unchanged', () => {
  const { baseMemory, baseFold } = setup({ fold: { enabled: false } });
  const turnPing = { sessionIds: ['old-session'] };
  const result = enrollContinuitySession(args({ turnPing }));
  assert.equal(result.status, 'skipped-local-disabled');
  assert.equal(read(memoryFile).sessionIds.join(','), 'old-session');
  assert.equal(read(foldFile).enabled, false);
  assert.deepEqual(turnPing.sessionIds, ['old-session']);
  assert.equal(read(memoryFile).citationShadow.cueMode, baseMemory.citationShadow.cueMode);
  assert.equal(read(foldFile).citationShadow.embeddingModel, baseFold.citationShadow.embeddingModel);

  setup({ memory: { autoEnroll: false } });
  const second = enrollContinuitySession(args());
  assert.equal(second.status, 'skipped-local-disabled');
  assert.equal(read(memoryFile).sessionIds.join(','), 'old-session');
  assert.equal(read(foldFile).sessionIds.join(','), 'old-session');
});

test('a second-overlay write failure rolls back the first overlay and live state', () => {
  setup();
  const originalMemory = fs.readFileSync(memoryFile, 'utf8');
  const originalFold = fs.readFileSync(foldFile, 'utf8');
  const turnPing = { sessionIds: ['old-session'] };
  const unifiedFold = { sessionIds: new Set(['old-session']) };
  let writes = 0;
  assert.throws(() => enrollContinuitySession(args({
    turnPing, unifiedFold,
    overlayWriter: (file, value) => {
      writes += 1;
      if (writes === 2) throw new Error('simulated second-overlay failure');
      fs.writeFileSync(file, text(value));
    },
  })), /simulated second-overlay failure/);
  assert.equal(fs.readFileSync(memoryFile, 'utf8'), originalMemory);
  assert.equal(fs.readFileSync(foldFile, 'utf8'), originalFold);
  assert.deepEqual(turnPing.sessionIds, ['old-session']);
  assert.equal(unifiedFold.sessionIds.has('new-session'), false);
});

test('empty initial allowlists can be enrolled without changing other settings', () => {
  setup({ ids: [] });
  const result = enrollContinuitySession(args());
  assert.equal(result.status, 'enrolled');
  assert.deepEqual(read(memoryFile).sessionIds, ['new-session']);
  assert.deepEqual(read(foldFile).sessionIds, ['new-session']);
  assert.equal(read(memoryFile).citationShadow.cueMode, 'record-only');
});

test('blank session ids fail before any write', () => {
  setup();
  const beforeMemory = fs.readFileSync(memoryFile);
  const beforeFold = fs.readFileSync(foldFile);
  assert.throws(() => enrollContinuitySession(args({ sessionId: '  ' })), /sessionId required/);
  assert.deepEqual(fs.readFileSync(memoryFile), beforeMemory);
  assert.deepEqual(fs.readFileSync(foldFile), beforeFold);
});


test('enabled empty allowlists resolve without blocking first-use enrollment', () => {
  setup({ ids: [] });
  const turnPing = resolveTurnPingConfig({
    enabled: false, localConfig: './local/memory-resonance.json',
  }, { home: root });
  const unifiedFold = resolveUnifiedFoldConfig({
    enabled: false, localConfig: './local/unified-fold.json',
  }, { home: root });
  assert.deepEqual(turnPing.sessionIds, []);
  assert.equal(turnPing.citationShadow.cueMode, 'record-only');
  assert.equal(unifiedFold.sessionIds.size, 0);
  assert.equal(unifiedFold.citationShadow.enabled, true);

  const result = enrollContinuitySession(args({ turnPing, unifiedFold }));
  assert.equal(result.status, 'enrolled');
  assert.deepEqual(turnPing.sessionIds, ['new-session']);
  assert.equal(unifiedFold.sessionIds.has('new-session'), true);
});
