# Install and operate 5.1.24

This guide covers the scoped `@theseus-whale/dsh-continuity` package. The goal is one Continuity package, one Host bundle, and one client entry, with code installation and memory-format upgrade accepted separately.

## 1. Requirements and safety boundary

- DSH desktop with the declared Host peer packages.
- Node.js >=22 and npm >=11 for installation and validation.
- A local copy of `Xenova/bge-small-zh-v1.5` in an **absolute** directory, for embedding-enabled features. **The package does not include the model and the memory chain does not download it: download four files (about 24.5 MB) once per machine and verify their SHA-256 as described in [docs/MODEL.md](docs/MODEL.md).** Without it there are no vectors and memory does not work, although the plugin loads and cold-start acceptance passes.
- A reviewed local `theseus-whale-dsh-continuity-5.1.24.tgz` and its matching `SHA256SUMS.txt`.

Before changing an installation:

1. Check existing rebuild jobs. Do not upgrade while a job is `queued`, `running`, or `cancelling`.
2. Fully close every DSH / Harness / Host process using the same profile or `.dsh` data directory.
3. Back up the DSH profile and `~/.dsh/continuity`; preserve raw sessions, old indexes, rules, habits, jobs, attempts, and diagnostic logs.
4. Verify the tarball SHA-256. A shadow candidate's hash is not the formal package hash.
5. Change only one layer at a time. Do not combine the package upgrade with provider, model, credential, or threshold changes.

There is no `dsh-continuity` command to run. The package has no Node CLI, plugin-specific API-key input, independent DeepSeek transport, or external provider module.

## 2. Install one scoped package

Remove obsolete unscoped dependency and bundle references, then install without forcing peers:

```text
npm uninstall dsh-continuity --ignore-scripts --no-audit --no-fund
npm install <path-to-theseus-whale-dsh-continuity-5.1.24.tgz> --ignore-scripts --no-audit --no-fund
```

Do not use `npm update`, `latest`, `--force`, or `--legacy-peer-deps` to bypass an error. Keep a Cordis patch row whose stable `id` is `dsh-continuity` when its `name` is `@theseus-whale/dsh-continuity`; that id is not a second package reference.

After installation, inspect the profile dependency, lockfile, `dsh.profile.bundles`, nested dependencies, and browser requests. Acceptance requires:

- exactly one `@theseus-whale/dsh-continuity` dependency and bundle reference;
- no unscoped `dsh-continuity` dependency or bundle reference;
- installed `package.json` name `@theseus-whale/dsh-continuity` and version `5.1.24`;
- no duplicate factory registration or bundle execution;
- only `@theseus-whale/dsh-continuity/client.js` requested by the client.

Keep any obsolete directory in a backup until the profile and lockfile are clean; do not delete memory data to solve duplicate loading.

## 3. Cold-start acceptance

Cold-start DSH before enabling memory or running a probe. Verify:

1. One Continuity plugin, version `5.1.24`, with the engine mounted.
2. One visible schema each for `memory_recall`, `memory_related`, `memory_rebuild`, `memory_correction`, `memory_forget`, `memory_restore`, `read_seq_range`, `read_raw_chunk`, `session_log`, and `memory_settings` where the Continuity preset is active.
3. The panel opens and shows the tool catalog plus Recall τ, Cue τ, Recall hybrid w, and Cue hybrid w (no Cue δ control since 5.1.20).
4. Call each visible Continuity tool with `{ action: "help" }`; it returns the tool module's Chinese usage text without session/provider/embedder access or writes. Confirm the panel catalog is generated from observed schemas and shows the same help and actual parameter names.
5. No duplicate registration errors, missing Host rebuild prerequisites, 401, or recent gate error.
6. Unauthorized sessions receive no Continuity memory cue, Rule Cue, or rules/habits carrier.

**Cold-start acceptance does not notice a missing model.** The embedder is checked at its first use, never at startup. With `embeddingModel` unset the preset's default points inside the installed package, where nothing is shipped; with the directory incomplete the first `memory_recall`, cue, rebuild, `catchup`, correction, restore or fold projection fails. Either way the error is `memory embedder: local Xenova model is incomplete; obtain Xenova/bge-small-zh-v1.5 before enabling memory features (missing: …)`. Before enabling memory, run the model check from [docs/MODEL.md](docs/MODEL.md): it loads the four files through the package's own embedder and prints `BGE check OK: 512 dimensions`.

`session_log` is registered again from 5.1.17; from 5.0.0 to 5.1.16 it was registered only under `legacyAbcK: true` (the switch itself left the package in 5.1.21), so the shipped preset did not have it and the panel's tool catalog could not list it. `{ action: "grep", query }` is a literal, case-insensitive keyword search over the current session's conversation (user, assistant, tool-call and tool-result text; system prompts, injected context and the tool's own earlier greps are skipped). From 5.1.18 hits of one model step share a row with seq, role, local time and a snippet; rows are listed oldest first (or `order: "newest"`) with at most 100 places, and a cut list ends with the `afterSeq` / `beforeSeq` that continues it; `roles` narrows the event kinds searched. It searches the session original text, not the Topic / Fact memory chain, and does not replace `memory_recall`. `memory_search` is not supplied by this package; identify and isolate another plugin if it interferes with recall acceptance.

An upgrade does not start a rebuild or call a provider. **5.1.24 fixes Facts prefix fallback, retry deduplication, probe timeout/cancellation/mutual exclusion, and rebuild/probe heap residency; it needs no rebuild and no overlay change.** The generation prompt (`citation-fold-shadow-v31-identity`), schema (`citation-unit/v3`), alignment (`alignment-v2`) and storage format (`citation-shadow/v2`) are unchanged. A failed or interrupted v31 job left by 5.1.23 can be resumed with `memory_rebuild({ action: "resume", jobId: "<failed-job-id>" })` on 5.1.24 — do not start a new job and do not switch models unless you accept `mixedProviders: true`. Resumed staging is reused for the matching consecutive prefix, old attempt evidence files are never overwritten, and a `fact-prefix-normalized` review reason is expected (and non-fatal) if a fold's Facts were deterministically numbered. **5.1.23 adapts the package to DSH 0.3.0-rc.3.** The DSH peer ranges are now `>=0.3.0-rc.3 <0.4.0`; the panel reads `ToolsService.getAll(scope)` with a defensive legacy `schemas(scope)` fallback; the preset mounts `@deepseek-ai/dsh-tool-registry-ptc` instead of the removed executor package. The native registry remains inherited from `dsh-base`. The compaction engine continues to inherit the Host's answered-route → request-header → agent-option routing and the initial-system protection; no second router or compaction implementation is introduced. No overlay value moves, nothing is migrated, and no rebuild is needed. **5.1.22 is a fix: on 5.1.21 a compaction outside a successful citation fold never succeeded.** The line that reads the provenance header for the inherited summary was deleted with the 4.13 mechanical note in 5.1.21, so every inherited summary threw `header is not defined` before it called anything — with the citation fold off (the public default), that was every compaction. The line is back. Nothing was lost in such a session (a failed compaction replaces nothing), only it was not compressed; after the upgrade the next compaction runs as before. No overlay value moves, nothing is migrated, and no rebuild is needed. **5.1.21 is a cleanup release: retired code leaves the package and nothing in memory changes.** The thread tool and the tag system, A/B/C/K recall with its tools, B+C recall, facets, the extraction pre-step, the mechanical note, the history map and the learning experiments are gone — none of them ran under the shipped preset — and 38 `exports` subpaths go with their modules, so a local script that imported one of them must change. The per-step rules/habits carrier stays as it was; its switch is the engine's `injection.enabled` (until 5.1.20 `threads.inject`), and the files the old mechanisms wrote are left in place (the Chinese install guide lists them). No overlay value moves, nothing is migrated, and no rebuild is needed. 5.1.20 changes how recall and the automatic cue choose what to show, moves the two cue defaults and retires the Cue δ slider: Facts and Topics are ranked in one list; the second hit must clear τ on its own and sit in another Topic than the best hit, in cue and recall alike; a close runner-up no longer withholds the cue; one Topic is one hit — a band slot that repeats a shown Topic is merged into that hit, so no Topic or Fact is written twice; Cue δ is no longer read and has no slider; `cueMaxHits` defaults to `2`; and the two cue defaults become Cue τ `0.66` and Cue hybrid w `0.78` (0.68 and 0.8 until 5.1.19). An explicit `cueMaxHits: 1` is kept. The installer writes the five hybrid fields as before, with `cueHybridWeight = 0.78` now, and moves `calibration.tau` to 0.66 only while it still equals a previous default — 0.64, 0.68 or 0.70; a value chosen in the panel is kept, `calibration.status` is preserved, and `calibration.delta` is neither written nor changed. No rebuild is needed. 5.1.19 changed documents only: no source file, no overlay value moves and nothing was migrated. 5.1.18 changed only what `session_log` `grep` prints — one row per place, local time, and `order` / `afterSeq` / `beforeSeq` / `roles` to narrow or page the list. What 5.1.17 changed without an overlay edit still applies: a memory cue is kept while the same Fact, or the same Topic, is still the best hit (`already-in-context`); the 30-minute `recent-duplicate` window no longer exists; Rule Cue loses its 30-minute repeat window, so a rule that still applies is shown again on the next turn; and `resume` no longer reruns a finished rebuild. One threshold moves with it: the Rule cue τ default from `0.56` to `0.66` (the installer moves an overlay's `ruleCue.tau` only while it still says 0.56 or 0.62; an overlay without the key follows the default). `autoRecall.historyWindowMs` and `ruleCue.historyWindowMs` in an old overlay are accepted and ignored. `memory_settings` shows the agent these switches for its own session; it needs no file access.

Installation acceptance alone does not mean memory has been upgraded, nor that vectors can be computed: the model check is a separate step.

## 4. Local citation configuration

Public defaults remain off. Merge these fields into an unpublished local `memory-resonance.json`; do not overwrite unrelated settings and never publish real session IDs or model paths.

This is the recommended initial **record-only** configuration:

```json
{
  "enabled": true,
  "mode": "opt-in",
  "boundaries": {
    "allowDefaultEnable": true,
    "allowLiveInjection": false
  },
  "provider": "deepseek-official",
  "model": "deepseek-flash",
  "embeddingModel": "<absolute-local-model-directory>",
  "sessionIds": ["<current-session-id>"],
  "citationShadow": {
    "enabled": true,
    "cueEnabled": true,
    "cueMode": "record-only",
    "rankBy": "hybrid",
    "hybridWeight": 0.65,
    "topicWeight": 0.35,
    "cueRankBy": "hybrid",
    "cueHybridWeight": 0.78,
    "recallTau": 0.55,
    "calibration": {
      "status": "un-calibrated",
      "tau": 0.66
    }
  }
}
```

Existing explicit values take precedence over new package defaults. When upgrading an existing live installation from 5.1.7 or earlier, migrate only `citationShadow.rankBy = "hybrid"`, `hybridWeight = 0.65`, `topicWeight = 0.35`, `cueRankBy = "hybrid"`, and `cueHybridWeight = 0.78`; preserve every unrelated setting and keep a rollback copy. This query-side migration does not require rebuild. 5.1.9–5.1.11 are dead-code and documentation releases with no configuration change. **5.1.12 moves both weights.** The cue's BM25 half is max-normalized per query, so at `cueHybridWeight = 0.5` unrelated input passed the Cue τ 0.64 / δ 0.02 gates on a frozen-snapshot sweep (4 of 5 unrelated queries) while 0.8 admitted none. Manual recall moves from 0.5 to 0.65: on the same frozen snapshot, w = 0.65 kept all nine real targets displayed (one sentence query rose from rank 2 to 1; one keyword-list query fell from rank 3 to 4) while the BM25 floor dropped from 0.50 to 0.35; from 0.70 on, keyword-list queries start to lose display. An overlay migrated by 5.1.8–5.1.11 carries 0.5 for both and should move to 0.65 / 0.78 — the installer does it, or the panel's two weight sliders apply it live. **5.1.13 re-bases the cue gates and presentation:** Cue τ `0.70`, Cue δ `0.03` (the installer writes them when the overlay already has a `calibration` object, keeping its `status`), and the cue injects only the best hit (`cueMaxHits`, default `1`; `2` admits a second hit that clears Cue τ with a new Topic identity). See the 5.1.13 release notes. **5.1.14 adds the Rule Cue gates to the panel:** `ruleCue.tau` (`0.56`) and `ruleCue.delta` (`0.06` in 5.1.14) at the top level of the overlay, next to `citationShadow`. No installer migration is involved — an overlay without them simply uses the defaults, and the two sliders write them when moved; `ruleCue.mode` and `ruleCue.liveSessionIds` remain hand-edited. **5.1.15 narrows the Rule Cue band:** the `ruleCue.delta` default becomes `0.02` (on the maintainer's 237-turn log a trigger carried 4.35 entries at 0.06 and 1.88 at 0.02). An overlay that already names `ruleCue.delta` keeps its value; nothing is migrated. **5.1.16 moves the Cue τ default to `0.68`** (the installer moves `calibration.tau` to 0.68 only while it still equals a previous default — 0.64 or 0.70; a value chosen in the panel, such as 0.66, is kept, and `calibration.status` is preserved). **5.1.16 also retires the per-turn chunk-summary worker:** `fullseedEnqueue` and `fullseedWorker` are accepted and ignored, the legacy fullseed base is no longer extended, and the `coverage` block has no effect. **5.1.17 moves the Rule cue τ default to `0.66`:** with Rule Cue's 30-minute repeat window removed, the installer moves `ruleCue.tau` to 0.66 only while it still equals 0.56 (the default until 5.1.16) or 0.62 (the value the maintainer had chosen in the panel before this release) — an overlay without `ruleCue.tau` follows the default and is not written, any other value chosen in the panel is kept. The release also registers `session_log` in the preset, withholds a memory cue only while the same Fact or the same Topic is still in the context, and ignores an old overlay's `autoRecall.historyWindowMs` and `ruleCue.historyWindowMs`. **5.1.18 changes only `session_log` `grep` output** (one row per place, local time, and `order` / `afterSeq` / `beforeSeq` / `roles`); no overlay value moves and nothing is migrated. **5.1.19 changes documents only:** no source file, no overlay value moves and nothing is migrated; it writes down that the local model is a separate download that each machine needs before memory can be enabled ([MODEL.md](MODEL.md)). **5.1.20 drops the margin gate and ranks Facts and Topics together:** a close runner-up no longer withholds the cue and Cue δ is no longer read; `cueMaxHits` defaults to `2` (it was `1` since 5.1.13) — the second hit is the next candidate of either kind in score order that clears Cue τ and sits in another Topic — and `1` keeps the best hit alone. Manual recall uses the same rule for its second hit (Recall τ now applies to it as well); the band-bounded earliest/latest slots keep their rule, and one Topic is one hit — a band slot that repeats a shown Topic is merged into that hit, so no Topic or Fact is written twice — and, like the cue, recall draws both from one ranking of Facts and Topics (until 5.1.19 the family with the higher best score was shown alone). **5.1.20 also moves the two cue defaults:** Cue τ `0.66` and Cue hybrid w `0.78` (0.68 / 0.8 until 5.1.19), by decision of the maintainer — on a replay of the maintainer's log τ 0.66 / w 0.78 answers 18 of 28 evidence-bearing inputs with 1 false alarm in 18, where τ 0.68 / w 0.80 answers 12 with none (RELEASE-NOTES). The installer writes `cueHybridWeight = 0.78` with the other hybrid fields and moves `calibration.tau` to 0.66 only while it still equals a previous default — 0.64, 0.68 or 0.70; a value chosen in the panel is kept and `calibration.status` is preserved. **Cue δ is no longer a setting:** until 5.1.19 it was the minimum lead of the best hit over the runner-up; the automatic cue does not read it, the panel has no slider for it, the settings route does not accept it, and a stored `calibration.delta` is left untouched (the installer no longer writes it).

The local model directory must contain the four pinned files (`config.json`, `tokenizer.json`, `tokenizer_config.json`, and `onnx/model_quantized.onnx`; download and SHA-256 in [MODEL.md](MODEL.md)), and `memory-resonance.json` must name it in `embeddingModel`: without that key the preset's default points inside the installed package, where nothing is shipped. Provider authentication remains in DSH; do not add credentials or endpoints to this overlay.

For subsequent completed folds to enter citation memory, configure the same session and model in `unified-fold.json`:

```json
{
  "enabled": true,
  "sessionIds": ["<current-session-id>"],
  "providerId": "deepseek-official",
  "model": "deepseek-flash",
  "embeddingModel": "<absolute-local-model-directory>",
  "citationShadow": {
    "enabled": true,
    "embeddingModel": "<absolute-local-model-directory>"
  }
}
```

The observer consumes a summary already returned by Host compaction and makes no additional LLM call for retrieval. It computes and validates Fact and Topic vectors. Invalid or missing Topic / reference structure is recorded as a gap, not silently rewritten into a valid result.

Cold-start after overlay changes and inspect panel recent errors, `gate-errors.jsonl`, and pre-step diagnostics. Resolve provider, embedder, sessionQuery, or Host rebuild prerequisites before probing.

### Automatic session enrollment when selecting Continuity

When the Host switch endpoint selects the Continuity preset for a session, it also merges that `sessionId` into both local overlays. The running Host and engine allowlists are updated in the same operation, so no manual JSON edit or second restart is needed just for enrollment. The response reports `enrolled` or `already-authorized`.

Both overlays must already be `enabled: true`. Empty `sessionIds` arrays are valid and enroll on first use. Missing/disabled overlays and `autoEnroll: false` preserve default-off behavior. Only `sessionIds` changes; all other settings and citation state are preserved. Dual writes are idempotent, and a second-write failure restores the first overlay and leaves live state unchanged.

This does not share memory between sessions: recall still reads only the current session's citation state. A newly enrolled session has no Topic/Fact memory until its first completed fold. The first package installation and overlay/provider/BGE readiness checks still require the normal cold-start acceptance above.

### First-surface protected-head guard

The first **surface** event must be a `system/message`; structural records such as `step/start` can precede it. Continuity's per-step context carrier checks this before appending its derived `user/message`. If the protected head is absent, the carrier waits and retries on a later step instead of writing a session that the restore validator could reject.

This guard covers only plugin-derived messages and does not gate the real user or Host. It does not disable rules, habits, recall, related, correction, BGE, or automatic enrollment. It does not prove every possible session is valid; existing corrupt sessions still need a separate, evidence-based repair path.

## 5. When a full rebuild is required

| Starting point | New-memory action |
|---|---|
| 5.0.x or older, enabling 5.1.24 citation memory | One explicit full rebuild from completed folds and raw natural turns. |
| 5.1.1–5.1.4 memory (generation prompt v28) | One explicit full rebuild to obtain v31 Topic / Fact content; older jobs report `incompatible-job` and must not be resumed. |
| 5.1.5 or later on compatible `citation-shadow/v2` | Normally no rebuild; follow that release's notes. |
| Installing code without enabling new memory | No rebuild; stop after cold-start acceptance. |
| Changing recall / cue thresholds only | No rebuild. |
| Routine read-side patch on compatible `citation-shadow/v2` | Normally no rebuild; follow that patch's release notes. |
| Experimental shadow job or state | Check schema, alignment, and prompt compatibility; never blindly resume or hand-edit JSON. |

The rebuild source is bounded by `compaction/summary` markers and consists of completed folds plus their original natural turns. Old mixed summaries are not rewritten into Facts. If no completed fold exists, the result is `no-completed-folds`; do not fabricate a fold.

## 6. Probe and rebuild

Use the Host tool only:

```text
memory_rebuild({ action: "status" })
memory_rebuild({ action: "probe" })
memory_rebuild({ action: "start" })
memory_rebuild({ action: "status", jobId: "<saved-job-id>" })
memory_rebuild({ action: "catchup" })
```

`catchup` is for a session whose citation state already exists: it lists every `compaction/summary` marker, adds a fold for each one that state lacks and that has a range, raw text and a stored summary, and reports the rest by reason (`already-present`, `no-range`, `no-raw-text`, `empty-summary`). It calls no provider; it only embeds with the local model. It is refused while a rebuild of the same session is running. A finished job is never resumed: `resume` on `complete` or `complete-with-review` returns that status and points at `catchup`.

Normal order:

1. Inspect the previous job. Continue monitoring an active job; never start a duplicate.
2. Run `probe` once. It executes the current production generator on the first completed fold with `writes = 0` and production `maxAttempts` (default 3). Its internal budget is `600_000` ms by default (overlay `citationShadow.probeTimeoutMs` accepts a positive integer in ms) and the tool timeout ceiling is `900_000` ms (15 min). On timeout or caller cancellation it aborts the underlying model stream and returns `status: "failed"` with `aborted: true` (`timeout: true` for internal budget expiry, `timeout: false` for external cancellation). A probe is refused without reading the session or calling the model when a rebuild is active (`code: "rebuild-in-progress"`) or another probe for the same session is already running (`code: "probe-in-progress"`).
3. Require a terminal `complete` or `complete-with-review`, accepted Facts, at least one Topic, valid references, non-empty materialized Topic text, and no truncation or parse failure.
4. Record review reasons and warnings. `complete-with-review` is structural completion with review evidence, not full content-quality approval.
5. Run `start` once and save the jobId. Normal folds use `01 Facts → 02 Topic Assignment → 03 Topic Update`, with bounded retries and a possible single Facts budget review.
6. Monitor the same jobId without tight polling. No new `updatedAt` during one Host await is not sufficient proof of deadlock.
7. Accept only `complete` or `complete-with-review` with equal completed/total folds, positive accepted units, zero invalid references, a checkpoint and completion time, and no error/failure.
8. Inspect active citation state: `citation-shadow/v2`, matching payload hash and checkpoint, expected fold count, unique fold ids, Fact `unitId`, and Topic `topicKey`.
9. Complete `memory_recall → memory_related → read_seq_range` evidence readback and record-only cue samples before considering live injection.

A citation rebuild does not activate or replace the legacy fullseed base. After full validation it writes and enables the independent `citation-shadow/state.json` for citation recall and cue. Once that runtime/state is available, recall is citation-only and errors do not silently fall back to legacy.

### Cancellation and interruption

- `cancel` writes a cooperative request between folds; `cancelling` is not `cancelled`, and an in-flight fold finishes (or fails) before the loop stops so its staging remains reusable.
- Do not repeat cancel, start, probe, or resume to escape a stuck await. Preserve the job, folds, attempts, and active-state evidence.
- Restarting affects every in-memory task and requires an external/user decision. After restart, inspect the original job; an active persisted job may reconcile to `interrupted`.
- Resume only after the cause and schema/alignment/prompt compatibility are understood, with the same jobId, once. Never force an incompatible job or edit its JSON.
- `resume` on a `complete` or `complete-with-review` job does nothing and returns that status; use `catchup` for a compaction that left no fold. A staged fold whose cache identity went stale (for example after a Fact was forgotten) is generated again on resume instead of failing the job.
- Generation-stage failures normally do not touch active state. A final write/validation failure requires reading the actual state and hash rather than assuming preservation.

## 7. Recall, related, correction, forgetting, restore, and cue

`memory_recall({ query, beforeSeq?, showMatches? })` returns Topic / Fact locators, each Fact with its own raw references; one Topic is one hit — a band slot that repeats a shown Topic is merged into that hit, so no Topic or Fact is written twice. Citation mode rejects legacy cursor pagination. Final display uses best-first temporal selection and at most four hits, with no ranked-candidate list. `showMatches: true` appends that list for threshold tuning (score, cosine, bm25, raw references, text excerpt); `citationExpand` is a legacy input that is still accepted but no longer changes the display.

Use a returned raw-turn anchor:

```text
memory_related({ turnId: "<turn-id>", before: 2, after: 2 })
```

or:

```text
memory_related({ seq: 12345, before: 5, after: 5 })
```

Citation `before` / `after` range from 0 through 20, default to 5 each, and cannot both be zero. Candidates are raw natural turns. Legacy signed `window` and summary-chunk parameters are compatibility-only and must not be mixed into citation calls.

`memory_correction` is an explicit single-Fact repair after evidence readback. The complete `bu-*` unitId, supporting raw natural turnIds from that Fact's fold, and complete replacement `text` are required. It preserves Topic identity, stores declared and aligned references separately, recomputes the Fact vector, and invalidates the affected Topic bundle. It does not accept `action: delete`; forgotten Facts cannot be corrected or implicitly restored.

Use `memory_forget({ targetType: "fact", unitId: "<complete-bu-id>" })` for one unwanted Fact, or `memory_forget({ targetType: "topic", topicKey: "<64-hex-topic-key>" })` for a Topic and every member Fact. `expectedFoldId` is an optional identity guard. Forgetting retains projection text, sets `forgotten: true` and `vector: null`, does not call the embedder, and records `memory-forgotten/v2` operations without duplicating soft-forgotten text. A parent Topic with no active Facts is forgotten automatically; Topic cascades retain separate `explicit` / `topic-cascade` provenance for audit.

Restore soft-forgotten memory only through the two-stage tool:

```text
memory_restore({ action: "search", query: "<words from the unwanted memory>" })
memory_restore({ action: "restore", forgottenId: "<candidate.forgottenId>" })
```

Search uses BM25 over resolved forgotten projection text and returns only the highest-scoring candidate. Inspect its `targetType`, current `unitId` or `topicKey`, fold, cause, and text. If it is not the intended memory, do not restore it; adjust `query` and search again. Search calls no embedder and writes nothing.

Fact restore revives that Fact and its parent Topic. Topic restore revives the Topic and every member Fact, including members explicitly forgotten before a later Topic cascade. Restore sets the restored targets to `forgotten: false`, recomputes and validates all their vectors, refreshes active counts, and invalidates affected bundles after commit. It removes every matching historical record for those intentions from `forgotten.json` and cleans their fold-local mappings/snapshots; no restore tombstone is appended. Later rebuilds therefore do not reapply the restored intentions. Restoration itself does not require rebuild.

Do not restore a stale candidate or an intention whose current projection equivalent disappeared. Legacy physical-deletion records are audit data, not restorable soft memories. Embedder or commit failure leaves state and journal unchanged. Do not run correction, forgetting, or restoration concurrently with rebuild. A surviving parent Topic summary can still contain a forgotten Fact's meaning and requires separate Topic-level handling.

Forgotten targets are excluded from every citation retrieval and presentation path, but raw history and `read_seq_range` remain unchanged. Rebuild and probe generate normally, then use one fold-local post-generation Host mapping call only when forgotten records remain. Strict JSON mappings are validated and applied before new vectors or final state writes; invalid or unresolved mappings fail without activating the fold.

Live cue requires `cueMode: live`, the current session in `liveSessionIds`, `allowLiveInjection: true`, ready calibration, Cue τ acceptance, and all other gates. Start with `record-only`; distinguish `wouldInject`, `injected`, and `injectionMode` in decisions.

## 8. Rollback and quality reporting

For code rollback, close the relevant processes, preserve diagnostics, and restore the known-good profile dependency, lockfile, and installed package from backup. Keep raw history, legacy fullseed, and citation state. Code rollback and citation-state recovery are separate operations; do not hand-edit state JSON.

Report four acceptance layers separately:

1. package integrity and unique installation;
2. structural state and references;
3. recall / related / raw-readback functionality;
4. retrieval and automatic-injection content quality.

Passing the first three does not prove answer quality. Preserve review counts, known semantic mismatches, cue false positives/negatives, and frozen-sample results rather than reporting an undifferentiated “all passed”.
