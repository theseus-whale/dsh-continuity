import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createMemoryRebuildTool } from '../src/fullseed/host-rebuild-tool.mjs';
import { createMemoryRecallTool } from '../src/turn-ping/memory-recall-tool.mjs';
import { createMemoryRelatedTool } from '../src/fullseed/memory-related-tool.mjs';
import { createMemoryRestoreTool } from '../src/citation/memory-restore-tool.mjs';
import { DEFAULT_CITATION_THRESHOLDS } from '../src/citation/settings.mjs';
import * as ruleCueNamespace from '../src/rule-cue.mjs';

const read = name => fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

test('5.1.25 docs, co-located help, short retrieval guidance, and dynamic panel match the current contract', () => {
  const pkg = JSON.parse(read('package.json'));
  const readme = read('README.md');
  const install = read('INSTALL.md');
  const rebuild = read('templates/rebuild.md');
  const rules = read('templates/rules.md');
  const rulesSafe = read('templates/rules-safe.md');
  const portability = read('docs/PORTABILITY.md');
  const api = read('docs/API-NOTES.md');
  const panel = read('PANEL.md');
  const notes = read('RELEASE-NOTES.md');
  const client = read('client.js');
  const host = read('src/index.mjs');
  const presentation = read('src/citation/presentation.mjs');

  assert.equal(pkg.version, '5.1.25');
  assert.match(readme, /dsh-continuity 5\.1\.25/);
  assert.match(readme, /citation-shadow\/v2/);
  assert.match(readme, /forgotten\.json/);
  assert.match(readme, /one additional fold-local Host call/);
  assert.match(readme, /action: "help"/);
  assert.match(readme, /actual observed Host schemas/);
  assert.match(install, /Install and operate 5\.1\.25/);
  assert.match(install, /targetType: "fact"/);
  assert.match(install, /action: "search"/);
  assert.match(install, /Restoration itself does not require rebuild/);
  assert.match(install, /post-generation Host mapping/);
  assert.match(install, /action: "help"/);
  assert.doesNotMatch(install, /5\.1\.0-shadow\.5|5\.0\.6|atomic sentences|top-5 scored|completedChunks|totalChunks|liveBaseId|formatErrors/);

  assert.match(rebuild, /memory_rebuild/);
  assert.match(rebuild, /citation-shadow\/v2/);
  assert.doesNotMatch(rebuild, /bc-relabel|node bin\/|A／C／K|手工索引替换/);
  for (const text of [rules, rulesSafe]) {
    assert.match(text, /memory_forget/);
    assert.match(text, /memory_restore/);
    assert.doesNotMatch(text, /memory_search/);
  }
  assert.match(portability, /Current citation minimum: record-only/);
  assert.match(portability, /"cueMode": "record-only"/);
  assert.match(api, /Every registered Continuity tool accepts/);
  assert.match(api, /read_seq_range\(\{ fromSeq, toSeq \}\)/);
  assert.doesNotMatch(api, /read_seq_range\(\{ fromSeq, toSeq, maxBytes\?/);
  assert.match(panel, /actually observed in Host schemas/);
  assert.match(panel, /intentionally empty/);

  const rebuildTool = createMemoryRebuildTool();
  assert.match(rebuildTool.help, /原始自然轮/);
  assert.match(rebuildTool.help, /不替换 legacy fullseed base/);
  assert.equal(rebuildTool.description, `[dsh-continuity] ${rebuildTool.help}`);
  const recallTool = createMemoryRecallTool();
  assert.match(recallTool.help, /真实检索耗时/);
  assert.match(recallTool.help, /最多 4 条/);
  assert.match(recallTool.help, /用一句完整的话写出要找的关系或语义/);
  assert.match(readme, /Cue hybrid w/);
  // 5.1.20: no margin gate. Cue τ alone decides the best hit; the second hit is the best candidate in a different Topic.
  assert.match(readme, /The cue takes the best hit when it clears Cue τ/);
  assert.match(readme, /belongs to a different Topic than the best hit/);
  assert.doesNotMatch(readme, /injects only the best hit/);
  assert.match(api, /cueMaxHits/);
  assert.match(api, /default `2`/);
  assert.match(readme, /Cue δ is no longer a setting at all/);
  assert.match(panel, /The panel has no Cue δ slider since 5\.1\.20/);
  assert.doesNotMatch(`${readme}${api}${portability}${panel}`, /minimum top1-minus-top2 margin/);
  // Cue δ left the panel with the gate it belonged to: no control, no hint, no settings field.
  assert.doesNotMatch(client, /memory-cue-delta|settings\.cueDelta|cueDelta:/);
  assert.equal('cueDelta' in DEFAULT_CITATION_THRESHOLDS, false);
  assert.match(notes, /Release notes — 5\.1\.25[\s\S]*DSH 0\.3\.0-rc\.4/);
  assert.match(notes, /Release notes — 5\.1\.24[\s\S]*Unnumbered Facts fallback, unique retry input, cooperative probe timeout, and resumable failure jobs/);
  assert.match(notes, /Release notes — 5\.1\.23[\s\S]*DSH 0\.3\.0-rc\.3 Host compatibility/);
  assert.match(notes, /ToolsService\.getAll\(scope\)/);
  assert.match(notes, /@deepseek-ai\/dsh-tool-registry-ptc/);
  assert.match(notes, /Release notes — 5\.1\.22[\s\S]*the inherited summary threw before it ran/);
  assert.match(notes, /## 5\.1\.21, unchanged by this release: Retired mechanisms leave the package/);
  assert.match(notes, /## 5\.1\.20, unchanged by this release: Facts and Topics share one ranking; a close runner-up no longer withholds the cue/);
  // 5.1.20: Facts and Topics share one ranking, in recall and in the cue; the second slot needs τ in both.
  const querySource = read('src/citation/query.mjs');
  assert.match(querySource, /kind: 'fact'/);
  assert.match(querySource, /kind: 'topic'/);
  assert.match(querySource, /^\s+ranked,$/m);
  assert.match(api, /rank Facts and Topics in one list/);
  assert.match(api, /Recall τ applies to the best candidate and to the second alike/);
  assert.match(readme, /Facts and Topics in one bounded pool/);
  assert.match(readme, /the next candidate of either kind that clears Cue τ/);
  assert.match(install, /ranks Facts and Topics together/);
  assert.match(recallTool.help, /Fact 与 Topic 在同一个顺位里排名/);
  assert.match(recallTool.help, /两条都须达到 Recall τ|须达到 Recall τ/);
  assert.match(install, /cueHybridWeight = 0\.78/);
  // 5.1.14: the Rule Cue gates join the panel; Rule Cue stays pure cosine.
  assert.match(readme, /Rule cue τ/);
  assert.match(readme, /Rule cue δ/);
  assert.match(readme, /six independent values/);
  assert.match(readme, /Rule Cue has no weight slider, and a hybrid blend would not help/);
  // 5.1.15: Rule cue δ default 0.06 -> 0.02 (README bullet states the starting value).
  assert.match(readme, /starting at `0\.02` \(slider track 0–0\.2\)\. 5\.1\.14 shipped 0\.06/);
  assert.match(panel, /six memory values/);
  assert.match(panel, /`ruleCue\.tau`, and `ruleCue\.delta`/);
  assert.match(api, /`ruleCueTau`, and\s+`ruleCueDelta`/);
  // 5.1.17: Rule cue τ default 0.56 -> 0.66, the counterpart of removing the repeat window.
  assert.match(portability, /ruleCue\.tau = 0\.66/);
  assert.match(panel, /default 0\.66 since 5\.1\.17/);
  assert.match(client, /memory-rule-cue-tau/);
  assert.match(client, /memory-rule-cue-delta/);
  assert.doesNotMatch(client, /Five independent values|Enter five finite numbers/);
  // 5.1.15: Fact hits carry their own references, and the ranked list is opt-in (memory_recall
  // showMatches); the cue never carries it.
  assert.match(recallTool.help, /showMatches=true/);
  assert.doesNotMatch(recallTool.help, /等权融合|TOP 5/);
  assert.match(readme, /showMatches: true/);
  // 5.1.20: one Topic, one hit — a band slot that repeats a shown Topic is merged into that hit, so
  // no Fact is written twice and there is no pointer line for a repeat (the 5.1.15 rule for Fact hits
  // of different keys that carry the same Topic text stays).
  assert.match(readme, /One Topic is one hit/);
  assert.match(readme, /Fact hits of different Topic keys that carry the same Topic text still write that text once/);
  assert.match(recallTool.help, /一个 Topic 只出现一次/);
  assert.match(recallTool.help, /没有“同…，不重复。”的占位行/);
  assert.match(presentation, /const sameTopic = /);
  assert.doesNotMatch(presentation, /Fact 同 /);
  assert.match(api, /showMatches\?: boolean/);
  assert.match(install, /showMatches: true/);
  assert.doesNotMatch(`${readme}${api}${install}`, /TOP 5 evidence list|citationExpand: 1\|3/);
  assert.match(presentation, /Topic 同 \$\{first\}，不重复。/);
  // The rendered block header is gone from the formatter (a code comment may still name it).
  assert.doesNotMatch(presentation, /TOP 5 \(evidence and scores/);
  // 5.1.16 moved the Cue τ default to 0.68; 5.1.20 sets τ 0.66 / w 0.78, the values the maintainer
  // runs in the panel. The per-turn chunk-summary worker stays retired.
  assert.equal(DEFAULT_CITATION_THRESHOLDS.cueTau, 0.66);
  assert.equal(DEFAULT_CITATION_THRESHOLDS.cueHybridWeight, 0.78);
  assert.match(readme, /Cue τ: automatic cue minimum score, for the best hit and for the second alike, starting at `0\.66` since 5\.1\.20/);
  assert.match(readme, /Cue hybrid w: cosine share for automatic cue, starting at `0\.78` since 5\.1\.20/);
  const runtimeSource = read('src/citation/runtime.mjs');
  assert.match(runtimeSource, /hybridWeight: settings\.cueHybridWeight \?\? DEFAULT_CITATION_THRESHOLDS\.cueHybridWeight/);
  assert.match(readme, /No per-turn provider calls/);
  assert.match(portability, /0\.55 \/ 0\.66` and the hybrid weights \(recall `0\.65`, cue `0\.78`\)/);
  assert.doesNotMatch(`${readme}${install}${portability}`, /"delta": 0\.03|"tau": 0\.68/);
  assert.doesNotMatch(`${readme}${install}${portability}`, /"tau": 0\.7[,\s]/);
  // 5.1.17: session_log is registered again and named in the guidance; a cue is withheld only
  // while the same memory is still in the context, never because of when it was last injected.
  const sessionLogTool = read('src/session-log-tool.mjs');
  assert.doesNotMatch(sessionLogTool, /legacyAbcK/);
  assert.match(sessionLogTool, /grep：query 是至少 2 个字符的字面文本/);
  const cue = read('src/citation/cue.mjs');
  assert.match(cue, /already-in-context/);
  assert.match(cue, /keptInContext/);
  // 5.1.20: the margin gate is gone from the code, not only from the documents. Comments may still name it.
  const cueCode = cue.replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(cueCode, /ambiguous-margin/);
  // δ survives in one place: the decision row logs it as stored (`delta: calibration?.delta ?? null`).
  assert.equal(cueCode.split('delta').length - 1, 2, 'Cue δ is logged as stored and read nowhere else');
  assert.match(cueCode, /slotFloor: calibrated \? calibration\.tau : null/);
  assert.doesNotMatch(`${cue}${read('src/citation/runtime.mjs')}`,
    /recent-duplicate|recentCitationUnitIds|historyWindowMs|1_800_000/);
  assert.match(read('src/turn-ping/pre-step.mjs'), /visibleCueTexts: visibleCues\.map\(item => item\.text\)/);
  // A cue is kept only while live delivery is allowed; the legacy path keeps its cue when the best
  // memory is already in the context, so no runner-up swaps places with it turn by turn.
  const preStep = read('src/turn-ping/pre-step.mjs');
  assert.match(preStep, /citationDecision\?\.keptInContext === true && citationLiveInjection === true/);
  assert.match(preStep, /result\?\.enabled && result\?\.withheldTop === true/);
  assert.match(read('src/turn-ping/host.mjs'), /withheldTop/);
  assert.match(read('src/turn-ping/retrieval.mjs'), /withheldTop/);
  assert.doesNotMatch(`${read('src/turn-ping/quiet.mjs')}${read('src/turn-ping/host.mjs')}${read('src/turn-ping/config.mjs')}`,
    /recentCueIds|markCueHistory|historyWindowMs/);
  // Rule Cue: the 30-minute repeat window is gone too; relevance alone decides, at τ 0.66.
  const ruleCueModule = read('src/rule-cue.mjs');
  assert.equal(ruleCueNamespace.DEFAULT_RULE_CUE.tau, 0.66);
  assert.equal('recentRuleCueIds' in ruleCueNamespace, false);
  assert.equal('markRuleCueHistory' in ruleCueNamespace, false);
  assert.doesNotMatch(preStep, /recentRuleCueIds|markRuleCueHistory|historyWindowMs/);
  assert.doesNotMatch(preStep, /recentRuleIds/);
  assert.match(readme, /starting at `0\.66` \(0\.56 before 5\.1\.17\)/);
  assert.doesNotMatch(`${readme}${install}${portability}${panel}`, /keeps its own 30-minute repeat window/);
  assert.match(readme, /session_log.*keyword/i);
  const retired = [
    'src/fullseed/runtime.mjs', 'src/fullseed/worker.mjs',
    'src/turn-ping/backfill/audit.mjs', 'src/turn-ping/backfill/staging.mjs',
    'src/turn-ping/coverage/audit.mjs', 'src/turn-ping/coverage/host-wire.mjs', 'src/turn-ping/coverage/index.mjs', 'src/turn-ping/coverage/journal.mjs',
    'src/turn-ping/coverage/lifecycle.mjs', 'src/turn-ping/coverage/planner.mjs', 'src/turn-ping/coverage/runner.mjs', 'src/turn-ping/coverage/staging.mjs',
    'src/turn-ping/coverage/verify.mjs',
    // 5.1.21: threads and tags, the A/B/C/K tools and B+C recall, facets, extraction, the 4.13
    // mechanical note, the history map and the experiments — every path the cleanup removed.
    ...[
    'src/threads.mjs', 'src/threads-tool.mjs', 'src/threads-core.mjs', 'src/threads-store.mjs',
    'src/threads-backend.mjs', 'src/backfill.mjs', 'src/deadend.mjs', 'src/deleted-store.mjs',
    'src/preflight.mjs', 'src/save-start.mjs', 'src/split-range.mjs', 'src/t0.mjs',
    'src/tags.mjs', 'src/tags-store.mjs', 'src/tag-maintenance.mjs', 'src/tag-confirm.mjs',
    'src/tag-detect.mjs', 'src/tag-reject.mjs', 'src/turn-tag.mjs', 'src/recheck.mjs',
    'src/topic.mjs', 'src/groups.mjs', 'src/learning.mjs', 'src/training.mjs',
    'src/memory/mechanical-note.mjs', 'src/memory/history-map.mjs', 'src/memory/summary-index.mjs', 'src/recall-tool.mjs',
    'src/recall-exact-tool.mjs', 'src/memory/memory-repair-tool.mjs', 'src/memory/concept-trial-tool.mjs', 'src/memory/concept-propose-tool.mjs',
    'src/memory/query-aliases.mjs', 'src/memory/bc-audit.mjs', 'src/memory/bc-calibration.mjs', 'src/memory/bc-index-updater.mjs',
    'src/memory/bc-index.mjs', 'src/memory/bc-label.mjs', 'src/memory/bc-panel-state.mjs', 'src/memory/bc-pre-step.mjs',
    'src/memory/bc-recall.mjs', 'src/memory/bc-store.mjs', 'src/memory/relabel-migrate.mjs', 'src/memory/onboarding.mjs',
    'src/memory/cmap-file.mjs', 'src/memory/concepts-file.mjs', 'src/memory/special-keywords.mjs', 'src/memory/recall-cue.mjs',
    'src/memory/chatter.mjs', 'src/memory/extraction-pre-step.mjs', 'src/memory/extraction-provider.mjs', 'src/memory/extraction-adapter.mjs',
    'src/memory/extraction-core.mjs', 'src/memory/extraction-composite.mjs', 'src/memory/language-router.mjs', 'src/memory/event-model.mjs',
    'src/memory/coref-slots.mjs', 'src/memory/structured-adapters.mjs', 'src/memory/recall.mjs', 'src/memory/event-log.mjs',
    'src/memory/event-summary-tree.mjs', 'src/memory/summary-tree.mjs', 'src/memory/term-extractor.mjs', 'src/memory/referent-ledger.mjs',
    'src/memory/referent-candidates.mjs', 'src/memory/relik-adapter.mjs', 'src/memory/extraction-score.mjs', 'src/memory/calibration.mjs',
    'src/memory/pre-turn.mjs', 'src/memory/load-gate.mjs', 'src/memory/planner.mjs', 'src/memory/vector-index.mjs',
    'src/facets/schema.mjs', 'src/facets/extract.mjs', 'src/facets/index.mjs', 'src/facets/scanner.mjs',
    'src/facets/classifier.mjs', 'src/facets/hybrid.mjs', 'src/facets/service.mjs', 'src/facets/store.mjs',
    'src/facets/load.mjs', 'src/facets/embedding.mjs', 'src/facets/random.mjs', 'src/facets/sensitivity.mjs',
    'src/facets/fold-plan.mjs', 'src/facets/panel-state.mjs', 'src/facets/worker.mjs', 'templates/cmap.md',
    'templates/concepts.md', 'templates/keywords.md',
    ],
  ];
  const manifestPaths = new Set(JSON.parse(read('MANIFEST-v5.json')).files.map(entry => entry.path));
  for (const file of retired) {
    assert.equal(manifestPaths.has(file), false, `${file} is still packed`);
    assert.equal(fs.existsSync(new URL(`../${file}`, import.meta.url)), false, `${file} still exists in the work copy`);
  }
  // 5.1.21: the retired mechanisms are out of the code, the preset and the exports table, not only
  // out of the manifest; the per-step context carrier stays under its own name and switch.
  const patch = read('cordis.patch.yml');
  for (const gone of ['legacyAbcK', 'safeMode', 'extraction:', 'bcRecall', 'mechanicalNote', 'threads-tool', 'threads:', 'history-map']) {
    assert.equal(patch.includes(gone), false, `cordis.patch.yml still names ${gone}`);
  }
  assert.equal(patch.split('injection:').length - 1, 2, 'both presets switch the context carrier');
  assert.match(patch, /injection:\r?\n\s+enabled: true\r?\n/);
  assert.doesNotMatch(host, /legacyAbcK|safeMode|installBCPreStep|installExtractionPreStep|threads-tool|history-map|facets|concept-(trial|propose)|recall-exact/);
  const engineSource = read('src/engine.mjs');
  assert.match(engineSource, /async injectContext\(agent\)/);
  assert.match(engineSource, /if \(this\.injection\.enabled\) \{/);
  assert.doesNotMatch(engineSource, /injectThreadContext|ensureHistoryMap|mechanicalNote|facetFold|this\.threads\b|probe\.json/);
  assert.match(read('src/context-carrier.mjs'), /kind: 'runtime-context'/);
  assert.match(read('src/rules-store.mjs'), /export async function readRules/);
  assert.equal(Object.keys(pkg.exports).length, 46);
  assert.equal('./memory/pre-turn' in pkg.exports, false);
  for (const [key, value] of Object.entries(pkg.exports)) {
    const target = typeof value === 'string' ? value : value?.default ?? value?.import;
    if (typeof target === 'string' && !target.includes('*')) {
      assert.equal(fs.existsSync(new URL(`../${target.replace(/^\.\//, '')}`, import.meta.url)), true, `${key} does not resolve to a file`);
    }
  }
  assert.match(readme, /## Per-step context carrier/);
  assert.match(readme, /## Retired mechanisms/);
  assert.match(readme, /injection\.enabled/);
  assert.doesNotMatch(`${readme}${install}${portability}`, /ensureHistoryMap|history-map, and onboarding/);
  assert.match(api, /## Package exports/);
  assert.doesNotMatch(api, /^GET \/dsh-continuity\/(bc|facets)\.json/m);
  assert.match(panel, /their code left the package in 5\.1\.21/);
  const entry = read('src/index.mjs');
  assert.doesNotMatch(entry, /installEngineTurnStopping|createFullseedWorker|wireCoverageHost|turn-ping\/coverage\/|turn-ping\/backfill\//);
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.equal('check:coverage' in scripts, false);
  assert.equal('check:backfill' in scripts, false);
  assert.equal(JSON.stringify(scripts).includes('turn-ping/coverage'), false);
  const relatedTool = createMemoryRelatedTool();
  assert.match(relatedTool.help, /原始自然轮/);
  assert.match(relatedTool.help, /0–20/);
  const restoreTool = createMemoryRestoreTool();
  assert.match(restoreTool.help, /两阶段恢复软遗忘内容/);
  assert.match(restoreTool.help, /forgotten=false/);
  assert.deepEqual(restoreTool.parameters.properties.action.enum, ['help', 'search', 'restore']);
  assert.deepEqual(restoreTool.parameters.required, ['action']);

  assert.match(client, /tool\.help/);
  assert.doesNotMatch(client, /TOOL_NOTES/);
  assert.doesNotMatch(host, /PANEL_TOOL_NAMES/);
  assert.match(host, /observedToolHelp/);
  assert.match(presentation, /CITATION_TOOLS_GUIDANCE = 'Tools: memory_rebuild, memory_recall, memory_related, read_seq_range, session_log, memory_correction, memory_forget, memory_restore；调用工具时传 action="help" 查看该工具说明。已知准确关键词、要找它在会话原文里的其他出现位置时，用 session_log（action=grep）。'/);
  assert.match(presentation, /回忆了 \$\{\(elapsedMs \/ 1000\)\.toFixed\(2\)\} 秒/);
  assert.match(notes, /Release notes — 5\.1\.4/);
  assert.ok(pkg.files.includes('guides/*.md'), 'package ships guides/*.md');
  for (const guide of ['INSTALL-AND-UPGRADE', 'TOOLS-AND-RUNTIME-SELFCHECK', 'MEMORY-REBUILD-OPERATIONS', 'VERIFICATION-REPORT']) {
    const text = read(`guides/${guide}.md`);
    assert.ok(text.includes('5.1.25'), `${guide} names 5.1.25`);
    assert.doesNotMatch(text, /\{\{[A-Z_]+\}\}/, `${guide} has no unrendered placeholder`);
  }
  assert.doesNotMatch(client, /hybrid 0\.90|（cosine）/, 'panel hints are current');
  assert.match(notes, /Release notes — 5\.1\.3/);
});

