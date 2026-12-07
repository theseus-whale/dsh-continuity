import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveTurnPingConfig } from '../src/turn-ping/local-config.mjs';
import { resolveUnifiedFoldConfig } from '../src/fold/unified-config.mjs';

const root = path.resolve('.test-temp', 'citation-config');

function overlay(name, value) {
  const home = path.join(root, name);
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(path.join(home, 'local'), { recursive: true });
  fs.writeFileSync(path.join(home, 'local', 'overlay.json'), JSON.stringify(value));
  return home;
}

test('package and public bundle identify the default-off citation shadow without session ids', async () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, '5.1.21');
  assert.equal(pkg.exports['./citation/correction'], './src/citation/correction.mjs');
  assert.equal(pkg.exports['./citation/forget'], './src/citation/forget.mjs');
  assert.equal(pkg.exports['./citation/restore'], './src/citation/restore.mjs');
  assert.equal(pkg.exports['./memory-correction-tool'], './src/citation/memory-correction-tool.mjs');
  assert.equal(pkg.exports['./memory-forget-tool'], './src/citation/memory-forget-tool.mjs');
  assert.equal(pkg.exports['./memory-restore-tool'], './src/citation/memory-restore-tool.mjs');
  assert.equal(pkg.exports['./citation/related'], './src/citation/related.mjs');
  assert.equal(pkg.exports['./citation/fold'], './src/citation/fold.mjs');
  assert.equal(pkg.exports['./citation/rebuild'], './src/citation/rebuild.mjs');
  assert.equal(pkg.exports['./citation/turn-align'], './src/citation/turn-align.mjs');
  assert.equal(pkg.exports['./citation/background-first'], './src/citation/background-first.mjs');
  assert.equal(pkg.exports['./citation/alignment-v2'], './src/citation/alignment-v2.mjs');
  const bundle = fs.readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  assert.equal((bundle.match(/id: memory-restore-tool/g) ?? []).length, 2);
  assert.equal((bundle.match(/@theseus-whale\/dsh-continuity\/memory-restore-tool/g) ?? []).length, 2);
  assert.equal((bundle.match(/^\s+citationShadow:\s*$/gm) ?? []).length, 3);
  assert.equal((bundle.match(/citationShadow:\s*\n\s+enabled: false/g) ?? []).length, 3);
  assert.doesNotMatch(bundle, /session-[0-9a-f]{8}-[0-9a-f-]{27,}/i);
  const exported = await import('@theseus-whale/dsh-continuity/citation/parse');
  assert.equal(typeof exported.parseCitationSummary, 'function');
});

test('local overlays independently enable Host rebuild and isolated fold observation', () => {
  const citationShadow = { enabled: true, cueEnabled: true, calibration: { status: 'un-calibrated' } };
  const hostHome = overlay('host', {
    enabled: true, mode: 'opt-in', sessionIds: ['local-test'],
    boundaries: { allowDefaultEnable: true, allowLiveInjection: false }, citationShadow,
  });
  const host = resolveTurnPingConfig({
    enabled: false, localConfig: './local/overlay.json', citationShadow: { enabled: false },
  }, { home: hostHome });
  assert.equal(host.citationShadow.enabled, true);
  assert.equal(host.boundaries.allowLiveInjection, false);
  assert.deepEqual(host.sessionIds, ['local-test']);

  const foldHome = overlay('fold', {
    enabled: true, sessionIds: ['local-test'], citationShadow: { enabled: true },
  });
  const fold = resolveUnifiedFoldConfig({
    enabled: false, localConfig: './local/overlay.json', citationShadow: { enabled: false },
  }, { home: foldHome });
  assert.equal(fold.citationShadow.enabled, true);
  assert.equal(fold.sessionIds.has('local-test'), true);
  fs.rmSync(root, { recursive: true, force: true });
});

