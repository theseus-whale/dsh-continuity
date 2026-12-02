import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createMemorySettingsTool, setMemorySettingsSource, getMemorySettingsSource } from '../src/memory-settings-tool.mjs';
import { releaseContinuitySession } from '../src/session-enrollment.mjs';

// 5.1.17: the session guard keeps the model's file tools out of ~/.dsh/continuity, so the agent had
// no way to see which plugin switches applied to its own session. This tool is that view, and the
// only thing it changes is the calling session's own allowlist entry.
const root = path.resolve('.test-temp', 'memory-settings-tool');
const memoryFile = path.join(root, 'local', 'memory-resonance.json');
const foldFile = path.join(root, 'local', 'unified-fold.json');
const text = value => `${JSON.stringify(value, null, 2)}\n`;
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const OTHER = 'session-other-0001';
const ME = 'session-me-00000001';

function setup({ memory = {}, fold = {}, ids = [OTHER], liveIds = [OTHER], ruleLiveIds = [] } = {}) {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(memoryFile), { recursive: true });
  fs.writeFileSync(memoryFile, text({
    enabled: true, sessionIds: [...ids], provider: 'router', model: 'deepseek-flash',
    mode: 'opt-in', boundaries: { allowLiveInjection: true },
    citationShadow: { enabled: true, cueMode: 'live', liveSessionIds: [...liveIds], calibration: { status: 'ready', tau: 0.68, delta: 0.03 } },
    ruleCue: { mode: 'live', liveSessionIds: [...ruleLiveIds], tau: 0.6 },
    ...memory,
  }));
  fs.writeFileSync(foldFile, text({ enabled: true, sessionIds: [...ids], citationShadow: { enabled: true }, ...fold }));
  const turnPing = read(memoryFile);
  const unifiedFold = { sessionIds: new Set(read(foldFile).sessionIds), localConfig: './local/unified-fold.json' };
  const runtime = {
    home: root, turnPing, allowedSessions: new Set(turnPing.sessionIds ?? []),
    turnPingLocalConfig: './local/memory-resonance.json', unifiedFoldLocalConfig: './local/unified-fold.json',
    unifiedFold, engine: { citationFoldShadow: { enabled: true } },
  };
  const tool = createMemorySettingsTool({ resolveSource: () => runtime });
  const exec = { agent: { session: { id: ME } } };
  const run = async (args, e = exec) => JSON.parse(await tool.execute(args, e));
  return { runtime, tool, exec, run, turnPing, unifiedFold };
}

test('show reports the plugin switches, their effect on the calling session, and no other session id', async () => {
  const { run } = setup();
  const out = await run({ action: 'show' });
  assert.equal(out.schemaVersion, 'memory-settings/v1');
  assert.equal(out.sessionId, ME);
  assert.deepEqual(out.memoryResonance, {
    enabled: true, mode: 'opt-in',
    recallAllowedForThisSession: false, toolsAllowedForThisSession: false,
    sessionScoped: true, allowlistCount: 1,
    autoRecallMode: null, liveInjectionAllowed: true, hostAdapters: false,
    provider: 'router', model: 'deepseek-flash',
  });
  assert.equal(out.citationShadow.enabled, true);
  assert.equal(out.citationShadow.cueMode, 'live');
  assert.equal(out.citationShadow.liveForThisSession, false);
  assert.equal(out.citationShadow.liveSessionCount, 1);
  assert.equal(out.citationShadow.calibration, 'ready');
  assert.equal(out.citationShadow.thresholds.cueTau, 0.68);
  assert.equal(out.citationShadow.thresholds.recallTau, 0.55);
  assert.equal(out.citationShadow.thresholds.ruleCueTau, 0.6);
  assert.equal(out.citationShadow.thresholds.ruleCueDelta, 0.02);
  assert.deepEqual(out.ruleCue, { mode: 'live', liveForThisSession: false, liveSessionCount: 0, tau: 0.6, delta: 0.02 });
  assert.deepEqual(out.unifiedFold, {
    enabled: true, sessionScoped: true, allowedForThisSession: false, sessionCount: 1,
    citationFoldEnabled: true, citationFoldAllowedForThisSession: true,
  });
  assert.equal(out.allowlists.memory.status, 'enabled');
  assert.equal(out.allowlists.memory.file, 'memory-resonance.json');
  assert.equal(out.allowlists.memory.listed, false);
  assert.equal(out.allowlists.unifiedFold.listed, false);
  assert.deepEqual(out.can, { enroll: true, release: false, reasons: { enroll: [], release: ['this session is not listed'] } });
  assert.equal(JSON.stringify(out).includes(OTHER), false);
  assert.equal(JSON.stringify(out).includes(root), false, 'overlay paths stay inside the plugin');
});

test('enroll adds only the calling session to both allowlists, on disk and in the running process', async () => {
  const { run, turnPing, unifiedFold, runtime } = setup();
  const out = await run({ action: 'enroll' });
  assert.equal(out.status, 'enrolled');
  assert.deepEqual(read(memoryFile).sessionIds, [OTHER, ME]);
  assert.deepEqual(read(foldFile).sessionIds, [OTHER, ME]);
  assert.equal(read(memoryFile).citationShadow.cueMode, 'live');
  assert.equal(read(memoryFile).citationShadow.liveSessionIds.join(','), OTHER);
  assert.deepEqual(turnPing.sessionIds, [OTHER, ME]);
  assert.equal(unifiedFold.sessionIds.has(ME), true);
  assert.equal(runtime.allowedSessions.has(ME), true);
  assert.equal(out.settings.allowlists.memory.listed, true);
  assert.equal(out.settings.memoryResonance.allowlistCount, 2);
  assert.equal(out.settings.memoryResonance.recallAllowedForThisSession, true);
  assert.equal(out.settings.memoryResonance.toolsAllowedForThisSession, true);
  assert.equal(out.settings.unifiedFold.allowedForThisSession, true);
  // Live delivery is a per-session switch the Owner sets by hand; enroll does not touch it.
  assert.equal(out.settings.citationShadow.liveForThisSession, false);
  assert.equal(out.settings.ruleCue.liveForThisSession, false);
  assert.match(out.note, /已加入两个白名单/);
  const before = fs.readFileSync(memoryFile);
  const again = await run({ action: 'enroll' });
  assert.equal(again.status, 'already-authorized');
  assert.deepEqual(fs.readFileSync(memoryFile), before);
});

test('release removes only the calling session and never empties an allowlist', async () => {
  const { run, turnPing, unifiedFold, runtime } = setup({ ids: [OTHER, ME], liveIds: [OTHER, ME] });
  const out = await run({ action: 'release' });
  assert.equal(out.status, 'released');
  assert.deepEqual(read(memoryFile).sessionIds, [OTHER]);
  assert.deepEqual(read(foldFile).sessionIds, [OTHER]);
  assert.deepEqual(read(memoryFile).citationShadow.liveSessionIds, [OTHER, ME]);
  assert.deepEqual(turnPing.sessionIds, [OTHER]);
  assert.equal(unifiedFold.sessionIds.has(ME), false);
  assert.equal(runtime.allowedSessions.has(ME), false);
  assert.equal(out.settings.can.release, false);
  assert.match(out.note, /从下一轮起停止/);

  // The last listed session stays: an empty memory-resonance list would admit every session.
  const solo = setup({ ids: [ME] });
  const before = fs.readFileSync(memoryFile);
  await assert.rejects(solo.run({ action: 'release' }), /last one in the memory-resonance and unified-fold allowlist/);
  assert.deepEqual(fs.readFileSync(memoryFile), before);
  assert.deepEqual(solo.turnPing.sessionIds, [ME]);
  assert.equal(solo.runtime.allowedSessions.has(ME), true);
  assert.equal(solo.unifiedFold.sessionIds.has(ME), true);
  const listedOnce = setup({ ids: [OTHER, ME], fold: { sessionIds: [ME] } });
  assert.deepEqual((await listedOnce.run({ action: 'show' })).can.reasons.release, ['last session in the unified-fold allowlist']);

  const absent = setup();
  assert.equal((await absent.run({ action: 'release' })).status, 'not-listed');
});

test('an overlay that is missing, disabled or autoEnroll:false blocks enroll and says so', async () => {
  const off = setup({ memory: { autoEnroll: false } });
  const shown = await off.run({ action: 'show' });
  assert.equal(shown.allowlists.memory.status, 'enabled-auto-enroll-off');
  assert.equal(shown.can.enroll, false);
  assert.deepEqual(shown.can.reasons.enroll, ['memory-resonance overlay: enabled-auto-enroll-off']);
  const out = await off.run({ action: 'enroll' });
  assert.equal(out.status, 'skipped-local-disabled');
  assert.equal(out.memory, 'memory-resonance-auto-enroll-disabled');
  assert.equal(out.unifiedFold, 'enabled');
  assert.match(out.note, /autoEnroll:false/);
  assert.equal(read(memoryFile).sessionIds.includes(ME), false);
  assert.equal(read(foldFile).sessionIds.includes(ME), false);

  const disabled = setup({ fold: { enabled: false } });
  assert.equal((await disabled.run({ action: 'enroll' })).status, 'skipped-local-disabled');
  assert.equal(read(foldFile).enabled, false);
  assert.equal(read(memoryFile).sessionIds.includes(ME), false, 'the pair is atomic: one disabled overlay writes neither');

  const missing = setup();
  fs.rmSync(foldFile);
  const shownMissing = await missing.run({ action: 'show' });
  assert.equal(shownMissing.allowlists.unifiedFold.status, 'missing');
  assert.equal(shownMissing.can.enroll, false);
});

test('release rolls both overlays back when the second write fails', () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(memoryFile), { recursive: true });
  fs.writeFileSync(memoryFile, text({ enabled: true, sessionIds: [OTHER, ME] }));
  fs.writeFileSync(foldFile, text({ enabled: true, sessionIds: [OTHER, ME] }));
  const before = [fs.readFileSync(memoryFile), fs.readFileSync(foldFile)];
  const turnPing = { sessionIds: [OTHER, ME] };
  const unifiedFold = { sessionIds: new Set([OTHER, ME]) };
  let writes = 0;
  assert.throws(() => releaseContinuitySession({
    sessionId: ME, home: root,
    turnPingLocalConfig: './local/memory-resonance.json', unifiedFoldLocalConfig: './local/unified-fold.json',
    turnPing, unifiedFold,
    overlayWriter: (file, value) => {
      writes += 1;
      if (writes === 2) throw new Error('simulated second-overlay failure');
      fs.writeFileSync(file, text(value));
    },
  }), /continuity release failed: simulated second-overlay failure/);
  assert.deepEqual([fs.readFileSync(memoryFile), fs.readFileSync(foldFile)], before);
  assert.deepEqual(turnPing.sessionIds, [OTHER, ME]);
  assert.equal(unifiedFold.sessionIds.has(ME), true);
});

test('the tool takes no session argument, rejects unknown fields, and help has no side effects', async () => {
  const { tool, run } = setup();
  const before = fs.readFileSync(memoryFile);
  assert.match(await tool.execute({ action: 'help' }, {}), /action=show/);
  assert.deepEqual(fs.readFileSync(memoryFile), before);
  await assert.rejects(tool.execute({ action: 'show', sessionId: OTHER }, { agent: { session: { id: ME } } }), /unknown fields/);
  await assert.rejects(tool.execute({ action: 'enroll', sessionIds: [OTHER] }, { agent: { session: { id: ME } } }), /unknown fields/);
  await assert.rejects(tool.execute({ action: 'show' }, {}), /no current session/);
  await assert.rejects(run({ action: 'restart' }), /action must be show, enroll, release/);
  assert.deepEqual(Object.keys(tool.parameters.properties), ['action']);
  assert.deepEqual(tool.parameters.required, ['action']);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.equal(tool.description, `[dsh-continuity] ${tool.help}`);
  assert.match(tool.help, /总开关、阈值、注入边界（allowLiveInjection）和 live session 名单只读/);
  const bare = createMemorySettingsTool();
  await assert.rejects(bare.execute({ action: 'show' }, { agent: { session: { id: ME } } }), /plugin runtime not ready/);
  setMemorySettingsSource({ home: root, turnPing: null });
  assert.equal(getMemorySettingsSource().home, root);
  assert.equal((await bare.execute({ action: 'show' }, { agent: { session: { id: ME } } })).includes('"enabled":false'), true);
  setMemorySettingsSource(null);
});

test('the preset registers the tool for both presets and the entry hands over the live objects', () => {
  const readSource = name => fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  const patch = readSource('cordis.patch.yml');
  assert.equal((patch.match(/name: '@theseus-whale\/dsh-continuity\/memory-settings-tool'/g) ?? []).length, 2);
  assert.equal((patch.match(/- id: memory-settings-tool/g) ?? []).length, 2);
  const pkg = JSON.parse(readSource('package.json'));
  assert.equal(pkg.exports['./memory-settings-tool'], './src/memory-settings-tool.mjs');
  const entry = readSource('src/index.mjs');
  assert.match(entry, /setMemorySettingsSource\(\(\) => \(\{/);
  assert.match(entry, /turnPing: resolvedTurnPing,\s*allowedSessions,/);
  assert.match(entry, /unifiedFold: continuityState\.engineInstance\?\.unifiedFold \?\? null/);
  // The source is set outside the turn-ping try block, so `show` also answers when memory is off.
  assert.ok(entry.indexOf('setMemorySettingsSource(') > entry.indexOf("const code = 'turn-ping-install-failed';"));
  assert.ok(entry.indexOf('setMemorySettingsSource(') < entry.indexOf("if (panel.enabled === false)"));
});
