// 5.1.19: the local embedding model is a download, not a bundled file. The shipped documents must say
// so with one pinned identity, carry the same download and check commands, and quote the errors the
// embedder really throws. The identity below was generated from models/CHECKSUMS.txt of the source
// repository and matched a download from the pinned revision on 2026-12-03.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBgeEmbedder } from '../src/turn-ping/host-adapters.mjs';

const REPOSITORY = 'Xenova/bge-small-zh-v1.5';
const REVISION = '75c43b069aac4d136ba6bc1122f995fedcfd2781';
const FILES = [
  { path: 'config.json', bytes: 716, sha256: 'd4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f' },
  { path: 'tokenizer.json', bytes: 439125, sha256: '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26' },
  { path: 'tokenizer_config.json', bytes: 367, sha256: 'e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a' },
  { path: 'onnx/model_quantized.onnx', bytes: 24010842, sha256: '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc' },
];
const HOSTS = ['https://huggingface.co', 'https://hf-mirror.com'];
const INCOMPLETE = 'memory embedder: local Xenova model is incomplete; obtain Xenova/bge-small-zh-v1.5 before enabling memory features (missing: ';
const ABSOLUTE = 'memory embedder: provide an absolute local directory for Xenova/bge-small-zh-v1.5; see INSTALL.md';
const OK = 'BGE check OK: 512 dimensions';

const read = name => fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8').split('\r\n').join('\n');
const modelDoc = read('docs/MODEL.md');
const installGuide = read('guides/INSTALL-AND-UPGRADE.md');
// Fenced blocks of one language with every line trimmed, so a block nested in a list item compares equal.
const blocks = (text, language) => [...text.matchAll(new RegExp('^[ \\t]*```' + language + '\\n([\\s\\S]*?)^[ \\t]*```', 'gm'))]
  .map(match => match[1].split('\n').map(line => line.trim()).join('\n'));
const withLine = (text, needle) => blocks(text, 'powershell').filter(block => block.split('\n').some(line => line.includes(needle)));

test('5.1.19 docs: MODEL.md pins the model identity and both download hosts', () => {
  assert.ok(modelDoc.includes(`Repository \`${REPOSITORY}\`, pinned to revision \`${REVISION}\``));
  for (const file of FILES) {
    assert.ok(modelDoc.includes(`| \`${file.path}\` | ${file.bytes} | \`${file.sha256}\` |`), `table row: ${file.path}`);
    assert.ok(modelDoc.includes(`'${file.path}' = '${file.sha256}'`), `PowerShell block: ${file.path}`);
    assert.ok(modelDoc.includes(`${file.sha256}  ${file.path}`), `sh block: ${file.path}`);
  }
  for (const host of HOSTS) assert.ok(modelDoc.includes(`${host}/${REPOSITORY}/resolve/<revision>/<path>`), host);
  const total = FILES.reduce((sum, file) => sum + file.bytes, 0);
  const totalComma = String(total).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  assert.ok(modelDoc.includes(`## Download four files (${totalComma} bytes in total)`), 'heading with the total size');
  // No other hash is presented in MODEL.md: every 64-hex literal is one of the four pinned files.
  const pinned = new Set(FILES.map(file => file.sha256));
  for (const match of modelDoc.matchAll(/\b[0-9a-f]{64}\b/g)) assert.ok(pinned.has(match[0]), `unexpected hash in MODEL.md: ${match[0]}`);
});

test('5.1.19 docs: the Chinese install guide carries the same identity and the same two commands', () => {
  const download = withLine(modelDoc, '$Expected = [ordered]@{');
  const check = withLine(modelDoc, 'createBgeEmbedder');
  assert.equal(download.length, 1);
  assert.equal(check.length, 1);
  assert.equal(withLine(installGuide, '$Expected = [ordered]@{')[0], download[0]);
  assert.equal(withLine(installGuide, 'createBgeEmbedder')[0], check[0]);
  assert.ok(check[0].includes(OK));
  assert.ok(installGuide.includes('### 3.5 准备本地小模型'));
  for (const file of FILES) assert.ok(installGuide.includes(`'${file.sha256}'`), file.path);
  assert.ok(installGuide.includes('hf-mirror.com'));
});

test('5.1.19 docs: no model file is packed and every entry document names the model as a separate download', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.files.some(entry => entry.replace(/^!/, '').startsWith('models')), false);
  const manifest = JSON.parse(read('MANIFEST-v5.json'));
  assert.equal(manifest.files.some(entry => entry.path.startsWith('models/')), false);
  const entryDocuments = [
    ['README.md', '[docs/MODEL.md](docs/MODEL.md)'],
    ['INSTALL.md', '[docs/MODEL.md](docs/MODEL.md)'],
    ['docs/PORTABILITY.md', '[MODEL.md](MODEL.md)'],
  ];
  for (const [name, link] of entryDocuments) {
    const text = read(name);
    assert.ok(text.includes(link), `${name} links MODEL.md`);
    assert.match(text, /download/i);
    assert.ok(text.includes(REPOSITORY), `${name} names the model`);
  }
  assert.match(read('RELEASE-NOTES.md'), /Release notes — 5\.1\.21[\s\S]*docs\/MODEL\.md[\s\S]*download/);
});

test('5.1.19 docs: the documented errors are the ones the embedder throws', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-continuity-model-docs-'));
  try {
    for (const name of ['config.json', 'tokenizer.json', 'tokenizer_config.json']) fs.writeFileSync(path.join(dir, name), '{}\n');
    await assert.rejects(createBgeEmbedder({ model: dir })('model check', 'query'), { message: `${INCOMPLETE}onnx/model_quantized.onnx)` });
    await assert.rejects(createBgeEmbedder({ model: `models/${REPOSITORY}` })('model check', 'query'), { message: ABSOLUTE });
    assert.ok(modelDoc.includes(`\`${INCOMPLETE}onnx/model_quantized.onnx)\``));
    assert.ok(modelDoc.includes(`\`${ABSOLUTE}\``));
    assert.ok(installGuide.includes(`${INCOMPLETE}onnx/model_quantized.onnx)`));
    assert.ok(installGuide.includes(ABSOLUTE));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
