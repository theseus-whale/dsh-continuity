import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createMemoryRebuildTool } from '../src/fullseed/host-rebuild-tool.mjs';
import { createMemoryRecallTool } from '../src/turn-ping/memory-recall-tool.mjs';
import { createMemoryRelatedTool } from '../src/fullseed/memory-related-tool.mjs';
import { createMemoryCorrectionTool } from '../src/citation/memory-correction-tool.mjs';
import { createMemoryForgetTool } from '../src/citation/memory-forget-tool.mjs';
import { createMemoryRestoreTool } from '../src/citation/memory-restore-tool.mjs';
import { createReadSeqRangeTool } from '../src/turn-ping/read-tool.mjs';
import { createCanonicalReadRawChunkTool } from '../src/fullseed/read-raw-chunk-canonical.mjs';
import { createSessionLogTool } from '../src/session-log-tool.mjs';
import { createSessionAssetTool, createChildAssetTool } from '../src/asset-tool.mjs';
import { createHandoffTool } from '../src/handoff-tool.mjs';
import { continuityToolDescription } from '../src/tool-help.mjs';
import { buildGlobalPanelExtras } from '../src/index.mjs';

const forbidden = () => { throw new Error('help attempted to use a Host/session dependency'); };

function tools() {
  return [
    createMemoryRebuildTool({ resolveService: forbidden, resolveUnavailableReason: forbidden }),
    createMemoryRecallTool({ beforeAnswer: forbidden, resolveSessionQuery: forbidden, citation: forbidden }),
    createMemoryRelatedTool({ resolveRoot: forbidden, citation: forbidden }),
    createMemoryCorrectionTool({ citation: forbidden }),
    createMemoryForgetTool({ citation: forbidden }),
    createMemoryRestoreTool({ citation: forbidden }),
    createReadSeqRangeTool({ resolveSessionQuery: forbidden }),
    createCanonicalReadRawChunkTool({ resolveSessionQuery: forbidden, resolveRoot: forbidden }),
    createSessionLogTool({ sessionQuery: { readSession: forbidden }, tokenMeter: { measure: forbidden } }),
    createSessionAssetTool({ sessionQuery: { readSession: forbidden } }),
    createChildAssetTool({ sessionQuery: { readSession: forbidden } }),
    createHandoffTool(),
  ];
}

test('every registered Continuity tool returns its own help without session, Host, embedder, or writes', async () => {
  const rows = tools();
  assert.deepEqual(rows.map(tool => tool.name), [
    'memory_rebuild', 'memory_recall', 'memory_related', 'memory_correction',
    'memory_forget', 'memory_restore', 'read_seq_range', 'read_raw_chunk',
    'session_log', 'session_asset', 'child_asset', 'ptc_handoff',
  ]);
  for (const tool of rows) {
    assert.equal(typeof tool.help, 'string');
    assert.ok(tool.help.includes('action=help'));
    assert.equal(tool.description, continuityToolDescription(tool.help));
    assert.equal(await tool.execute({ action: 'help' }), tool.help, tool.name);
    const action = tool.parameters.properties?.action
      ?? tool.parameters.oneOf?.[0]?.properties?.action;
    assert.equal(action?.const === 'help' || action?.enum?.includes('help'), true, tool.name);
  }
});

test('help schemas preserve operation requirements and reject help mixed with operation fields', () => {
  const recall = createMemoryRecallTool();
  assert.equal(recall.parameters.type, undefined);
  assert.equal(recall.parameters.properties, undefined);
  assert.deepEqual(recall.parameters.oneOf.map(branch => branch.required), [['action'], ['query']]);
  assert.equal(recall.parameters.oneOf[0].additionalProperties, false);
  assert.deepEqual(Object.keys(recall.parameters.oneOf[0].properties), ['action']);
  assert.equal(recall.parameters.oneOf[1].properties.action, undefined);
  assert.equal(recall.parameters.oneOf[1].additionalProperties, false);
  assert.equal(recall.parameters.required, undefined);
  const correction = createMemoryCorrectionTool();
  assert.deepEqual(correction.parameters.oneOf[1].required, ['unitId', 'text', 'turnIds']);
  const related = createMemoryRelatedTool();
  assert.deepEqual(related.parameters.oneOf.slice(1).map(branch => branch.required), [
    ['turnId'], ['seq'], ['chunkId'],
  ]);
  const rebuild = createMemoryRebuildTool();
  assert.deepEqual(rebuild.parameters.required, ['action']);
  const restore = createMemoryRestoreTool();
  assert.deepEqual(restore.parameters.required, ['action']);
});

test('all twelve tool schemas stay inside the real Host enforced JSON Schema subset', () => {
  const constraintKeys = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const']);
  const annotationKeys = new Set(['description', 'title', 'default', 'examples']);
  const siblingsOfOneOf = ['properties', 'required', 'additionalProperties', 'items', 'enum', 'const'];
  const visit = (node, at) => {
    assert.ok(node && typeof node === 'object' && !Array.isArray(node), `${at} must be an object`);
    for (const key of Object.keys(node)) {
      assert.ok(constraintKeys.has(key) || annotationKeys.has(key), `${at}.${key} is unsupported by Host`);
    }
    if (Object.hasOwn(node, 'oneOf')) {
      assert.equal(Object.hasOwn(node, 'type'), false, `${at} combines type with oneOf`);
      for (const key of siblingsOfOneOf) assert.equal(Object.hasOwn(node, key), false, `${at}.${key} beside oneOf`);
      assert.ok(Array.isArray(node.oneOf) && node.oneOf.length >= 2, `${at}.oneOf needs two branches`);
      node.oneOf.forEach((branch, index) => visit(branch, `${at}.oneOf[${index}]`));
      return;
    }
    if (node.properties) {
      for (const [key, child] of Object.entries(node.properties)) visit(child, `${at}.properties.${key}`);
    }
    if (node.items) visit(node.items, `${at}.items`);
  };
  for (const tool of tools()) visit(tool.parameters, tool.name);
});

test('panel enumerates observed tool metadata dynamically, including a future tool and description-only fallback', () => {
  const correction = createMemoryCorrectionTool({ citation: forbidden });
  const future = {
    name: 'future_continuity_tool',
    help: '未来工具自己的说明。\n参数：action=help 返回本说明。',
    description: continuityToolDescription('未来工具自己的说明。\n参数：action=help 返回本说明。'),
    parameters: { type: 'object', properties: { action: { const: 'help' } } },
  };
  const fallback = {
    name: 'fallback_continuity_tool',
    description: continuityToolDescription('只保留描述时仍能恢复同一份说明。'),
    parameters: null,
  };
  const external = { name: 'unrelated_host_tool', description: 'not owned by continuity', parameters: null };
  const panel = buildGlobalPanelExtras(null, [{
    sessionId: 's1', toolDetailsObserved: true,
    toolDetails: [correction, future, fallback, external],
  }], null);
  assert.equal(panel.toolCatalog.observed, true);
  assert.deepEqual(panel.toolCatalog.tools.map(tool => tool.name), [
    'fallback_continuity_tool', 'future_continuity_tool', 'memory_correction',
  ]);
  assert.equal(panel.toolCatalog.tools.find(tool => tool.name === 'memory_correction').help, correction.help);
  assert.equal(panel.toolCatalog.tools.find(tool => tool.name === 'future_continuity_tool').help, future.help);
  assert.equal(panel.toolCatalog.tools.find(tool => tool.name === 'fallback_continuity_tool').help,
    '只保留描述时仍能恢复同一份说明。');
  assert.ok(panel.toolCatalog.tools.every(tool => tool.visibleSessions === 1));
  assert.deepEqual(buildGlobalPanelExtras(null, [], null).toolCatalog.tools, []);

  const client = fs.readFileSync(path.resolve('client.js'), 'utf8');
  const host = fs.readFileSync(path.resolve('src/index.mjs'), 'utf8');
  assert.doesNotMatch(client, /TOOL_NOTES/);
  assert.match(client, /tool\.help/);
  assert.doesNotMatch(host, /PANEL_TOOL_NAMES/);
});
