# Local embedding model: download it once per machine

Continuity computes every memory vector with a local copy of `Xenova/bge-small-zh-v1.5`: Fact and Topic vectors, the query vector of `memory_recall`, the automatic cue's match, `memory_rebuild` and `catchup`, correction, restore, and the projection of a completed fold.

**The npm package does not include that model, and the memory chain does not download it.** Until the four files below exist on the machine and `embeddingModel` points at them, there are no vectors and memory does not work — although the plugin loads, its tools are listed, and cold-start acceptance passes. Installing the package is the first step, not the last: each machine downloads the model once, before memory is enabled on it. One copy can serve several DSH profiles.

"Default off" says whether memory is enabled for a session. The model is a prerequisite that comes before that.

## What happens without the model

The embedder is checked at its first use, never at startup, so nothing in a cold start reveals that the model is absent. The first vector computation — a `memory_recall`, the cue, a rebuild, `catchup`, a correction, a restore or a fold projection — fails instead:

- `embeddingModel` not set in the overlay: the preset's default is `./models/Xenova/bge-small-zh-v1.5`, a directory inside the installed package, and the package ships nothing there. The error is `memory embedder: local Xenova model is incomplete; obtain Xenova/bge-small-zh-v1.5 before enabling memory features (missing: config.json, tokenizer.json, tokenizer_config.json, onnx/model_quantized.onnx)`.
- `embeddingModel` set to an absolute directory that lacks a file: the same message, naming only what is missing, for example `memory embedder: local Xenova model is incomplete; obtain Xenova/bge-small-zh-v1.5 before enabling memory features (missing: onnx/model_quantized.onnx)`. A truncated download ends here too: the check is by existence, so verify the hashes below.
- `embeddingModel` relative but not package-relative (no leading `./`): `memory embedder: provide an absolute local directory for Xenova/bge-small-zh-v1.5; see INSTALL.md`.

Every case has the same result: no vectors, so recall, the cue, rebuild and fold projection cannot run. `read_seq_range`, `read_raw_chunk` and `session_log` read the session original text and need no model.

## Where to put it

Any absolute directory works, except two places: inside the profile's `node_modules`, which every install or upgrade replaces, and under `~/.dsh/continuity`, where Continuity's session guard refuses the agent's file tools, so an agent cannot download into it. This document uses `%LOCALAPPDATA%\dsh-models\Xenova\bge-small-zh-v1.5`. A path with spaces or non-ASCII characters is fine.

## Download four files (24,451,050 bytes in total)

Repository `Xenova/bge-small-zh-v1.5`, pinned to revision `75c43b069aac4d136ba6bc1122f995fedcfd2781`. Each file is at `https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/<revision>/<path>`. Where that host is unreachable, `https://hf-mirror.com/Xenova/bge-small-zh-v1.5/resolve/<revision>/<path>` serves the same paths. A mirror only relays the files; the SHA-256 check below is what makes either host safe to use.

| File | Bytes | SHA-256 |
|---|---:|---|
| `config.json` | 716 | `d4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f` |
| `tokenizer.json` | 439125 | `48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26` |
| `tokenizer_config.json` | 367 | `e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a` |
| `onnx/model_quantized.onnx` | 24010842 | `15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc` |

Keep the layout: `onnx/model_quantized.onnx` sits in an `onnx` subdirectory of the model directory.

Windows PowerShell (download, then verify):

```powershell
$ModelRoot = Join-Path $env:LOCALAPPDATA 'dsh-models\Xenova\bge-small-zh-v1.5'
$Revision = '75c43b069aac4d136ba6bc1122f995fedcfd2781'
$Base = "https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/$Revision"  # unreachable: use https://hf-mirror.com instead
$ProgressPreference = 'SilentlyContinue'
New-Item -ItemType Directory -Force -Path (Join-Path $ModelRoot 'onnx') | Out-Null
foreach ($File in @('config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx')) {
  Invoke-WebRequest -Uri "$Base/$File" -OutFile (Join-Path $ModelRoot ($File -replace '/', '\')) -UseBasicParsing -ErrorAction Stop
}

$Expected = [ordered]@{
  'config.json' = 'd4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f'
  'tokenizer.json' = '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26'
  'tokenizer_config.json' = 'e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a'
  'onnx/model_quantized.onnx' = '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc'
}
foreach ($File in $Expected.Keys) {
  $Actual = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $ModelRoot ($File -replace '/', '\'))).Hash.ToLower()
  if ($Actual -ne $Expected[$File]) { throw "model file hash mismatch, delete it and download again: $File ($Actual)" }
}
Get-ChildItem -LiteralPath $ModelRoot -Recurse -File | Select-Object Name, Length
```

macOS / Linux (sh):

```sh
ModelRoot="$HOME/.local/share/dsh-models/Xenova/bge-small-zh-v1.5"
Revision=75c43b069aac4d136ba6bc1122f995fedcfd2781
Base="https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/$Revision"  # unreachable: use https://hf-mirror.com instead
mkdir -p "$ModelRoot/onnx"
for File in config.json tokenizer.json tokenizer_config.json onnx/model_quantized.onnx; do
  curl -fL --retry 3 -o "$ModelRoot/$File" "$Base/$File"
done
cd "$ModelRoot" && printf '%s\n' \
  'd4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f  config.json' \
  '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26  tokenizer.json' \
  'e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a  tokenizer_config.json' \
  '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc  onnx/model_quantized.onnx' | shasum -a 256 -c -
```

A hash that does not match means an incomplete or altered file: delete it and download again, and do not point `embeddingModel` at the directory until all four match. The revision is pinned, so these addresses return these bytes as long as the repository keeps the revision.

## Point the overlays at it

Set `embeddingModel` in `memory-resonance.json`, and in `unified-fold.json` or its `citationShadow` block, to the absolute model directory (the value of `$ModelRoot` above). Without that key the preset's package-relative default is used, where nothing is shipped.

## Check it

After the package is installed, one call through the package's own embedder shows whether the four files load in this profile. `$ProfileRoot` is the DSH profile directory and `$ModelRoot` the directory from above. It runs in its own Node process and does not touch DSH.

```powershell
$env:CONTINUITY_PKG = Join-Path $ProfileRoot 'node_modules\@theseus-whale\dsh-continuity'
$env:MODEL_DIR = $ModelRoot
node --input-type=module -e "const { pathToFileURL } = await import('node:url'); try { const { createBgeEmbedder } = await import(pathToFileURL(process.env.CONTINUITY_PKG + '/src/turn-ping/host-adapters.mjs').href); const vector = await createBgeEmbedder({ model: process.env.MODEL_DIR })('model check', 'query'); if (vector.length !== 512) throw new Error('dimensions: ' + vector.length); console.log('BGE check OK: 512 dimensions') } catch (error) { console.error('BGE check failed: ' + error.message); process.exit(1) }"
```

`BGE check OK: 512 dimensions` means the model loads. It proves the files and this profile's runtime; the first `memory_recall` on a session with citation state is the end-to-end proof. A failure prints `BGE check failed:` followed by one of the messages above.

## Verified

The four hashes are those of `models/CHECKSUMS.txt` in the source repository, read from the official metadata on 2026-11-18. On 2026-12-03 the four files were downloaded again from the pinned revision through `hf-mirror.com` — the official host was unreachable from that network — matched the hashes, and produced 512-dimensional unit vectors through `createBgeEmbedder`, also from a path containing spaces and non-ASCII characters. The three error messages above were produced by the shipped embedder, and the two PowerShell blocks were run as written.

## Why the model is not bundled

The upstream FlagEmbedding/BAAI MIT evidence is preserved in the source workspace, but the Xenova conversion repository's model card does not declare a license and its official API metadata has no license tag. That is insufficient conversion-specific redistribution evidence for this package. This is a conservative distribution choice, not a claim that redistribution is known to be unlawful.

## Verified artifact identity

Official model metadata was read through the Hugging Face API mirror on 2026-11-18:

```text
repository: Xenova/bge-small-zh-v1.5
revision: 75c43b069aac4d136ba6bc1122f995fedcfd2781
lastModified: 2025-07-22T16:45:56.000Z
model_quantized.onnx bytes: 24010842
model_quantized.onnx SHA-256: 15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc
```

That SHA-256 exactly matches the artifact previously used in the local installation. Source: https://huggingface.co/api/models/Xenova/bge-small-zh-v1.5?blobs=true

Users remain responsible for reviewing the model's upstream terms when obtaining their own copy.
