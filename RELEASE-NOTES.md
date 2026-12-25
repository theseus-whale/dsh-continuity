# Release notes — 5.1.25

## License change

This release adopts [MITNC-1.0](LICENSE), the frozen
[MIT + NO CLAUDE license](https://github.com/the-shop/mitnc/blob/v1.1/versions/MITNC-1.0/LICENSE).
Earlier MIT grants remain in effect for the code they cover.
The npm archive includes [prior and third-party notices](THIRD-PARTY-NOTICES.md).

## Memory optimization for the local 5.1.25 build

This revision streams the hashes for staged fold verification and request history. It builds alignment documents only for folds needing generation. Alignment embeds the query first and keeps a maximum score per query and turn, releasing document vectors as they arrive. Custom embedding adapters must return stable vectors for the same text and mode regardless of call order. Existing v31 jobs remain compatible. The plugin does not change the Host heap limit or force garbage collection.

## Long sessions on DSH 0.3.0-rc.4

- **Upgrade.** Existing 5.1.23 and 5.1.24 citation state, v31 jobs, raw-index-v1 files, ranking, peer ranges and overlays remain compatible. No rebuild is required. Resume an unfinished compatible job with its original job ID.
- **Chat.** Ordinary text and inline images skip the tool-call history scan. Backup copy and full zstd verification run in a worker, with one in-flight task per home and a default interval of 60 minutes. A torn copy is kept separately. Rotation removes only this session's older archive files.
- **Citation state.** The latest verified state is cached by path and revision. Readers get an immutable snapshot. Writers use separate drafts, invalidate on commit and verify the result. Session and embedding checks still run on cache hits.
- **Rebuild.** Citation readers use the Host's immutable observation at a fixed cursor when available. Turn boundaries and sequence numbers are indexed once per pass. The v31 generator materializes one fold at a time. Resume reuses a matching staged prefix and the final pass revalidates every fold. Concurrent starts share a pending read. Probe, catchup and rebuild exclude each other for one session.
- **Facts.** Strict rows take priority. Clean unnumbered lines under either `[Facts]` or `Facts` can be numbered verbatim with a review warning. Recovery starts at attempt two, or the sole attempt if configured. Ambiguous wrapped lines, truncation, duplicate IDs and placeholders remain ineligible. Structural Facts retries use temperature 0.2. The default probe budget stays at 600 seconds inside the 900-second tool timeout.
- **Raw index.** The Host loads and reconciles JSONL in batches. The index holds sequence metadata and weak references to immutable live data. Detached rows require a disk scan for lexical fallback. The panel displays loading progress without forcing a synchronous cold read.

Validation used the installed rc.4 Electron runtime, synthetic logs and stub providers. The original session and live model were unavailable. WebSocket settings, DSH projections and third-party plugins are unchanged. See [verification](guides/VERIFICATION-REPORT.md).

# Release notes — 5.1.24

## Unnumbered Facts fallback, unique retry input, cooperative probe timeout, and resumable failure jobs

- **Incident evidence behind this release.** Two separate failures on DSH 0.3.0-rc.4 / 5.1.23 (`deepseek-official` / `deepseek-flash`, prompt `citation-fold-shadow-v31-identity`, schema `citation-unit/v3`, alignment `alignment-v2`) motivated this release, and they have different mechanisms:
  1. **Rebuild job failure (2026-12-22, job `citation-1797961942875-b1be9f69`).** At fold 26 (`b8c79b2d-…`, 25/102 folds already staged), `01-facts` returned the same 216-character block three times: `[Facts]` followed by 6 bare, sentence-terminated lines (Qwen-Image-2.1 INT8/BF16 sizes, Qwen3-VL encoder variants, license, 8GB VRAM offload, three-step migration, next step) with no `[Fact N]` prefixes and `finish: stop`. Attempt inputs had 3303 → 3530 → 202 fresh input tokens with ~3328 cache-read tokens on attempt 3 — i.e., temperature 0 plus repeated input prefixes drove the model back to the same bare-line layout, and prefix caching made the repeat cheap to reproduce. Strict parsing rejected all three and failed the job at 25/102. Live `state.json` was never written.
  2. **Probe stalls and host 4GB heap OOM (2026-12-23, exit code 134).** Two probes hit the 120s tool timeout without returning a result, and later the DSH host process died with `FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory` after ~44.5 minutes of uptime, with Mark-Compact at 4087–4091 MB and `mu ≈ 0.33`. In V8, repeatedly cloning/parsing large event and state objects expands shared strings into separate heap strings (measured locally: cloning shared backing strings expanded their retained heap several-fold; one full snapshot's plans + events + chunks text footprint retained several times the raw source size). Holding full snapshots across LLM awaits plus repeated full-state parse/normalize passes creates multi-hundred-MB to GB-scale peaks on 100+ fold sessions.
- **`01-facts` deterministic prefix fallback (no text rewriting).** `normalizeUnnumberedFacts` runs only after strict `parseTopicFacts` fails. It requires an exact `[Facts]` section line and stops at the next `[` line; it rejects headings (`#`), code fences (`\`\`\`), block quotes (`>`), bold labels (`**`), field labels (`Activity:` / `Current:` / `Next:` / `Name:` / `Extends:` / `Facts:`, with half- or full-width colon), Chinese notes (`注：` / `备注：` / `说明：`), and empty placeholders (`(none)`, `无`, `暂无`, `无事实`, `无相关事实`, `无内容`). A single non-empty line is accepted as `single-line`; two or more lines are accepted only when every line ends in sentence-final punctuation (`。！？` plus optional closing quote/bracket) as `terminated-lines`. Fact text is byte-for-byte the model's line — never paraphrased. Recovery is attempted from stage attempt 2 onward on non-truncation parse failures; it records `projection.factPrefixNormalization = { mode, count, fromError }`, a `fact-prefix-normalized` warning, and review reason `fact-prefix-normalized` (so the fold/job ends `complete-with-review`), while `responseText` keeps the raw model text.
- **Attempt-3 pure format repair and unique retry input.** On non-truncation attempt ≥3 of `01-facts`, the request switches to a dedicated format-repair prompt (convert the previous invalid output to `[Fact 1]…[Fact N]` lines verbatim, do not re-summarize the raw source) and its chunk is `[待格式转换的上一次输出]\n<previousText>`. Attempt-2 feedback remains the previous error plus a multi-line `[Fact 1]……\n[Fact 2]……\n...\n[Fact N]……` template; attempt ≥3 feedback adds an explicit instruction not to repeat the previous invalid format. Across **every** stage (`01-facts`, `01r`, `02-topic-assignment`, `03-topic-update`), `callStage` tracks `sha256(JSON.stringify([attemptPrompt, attemptChunk, attemptTokens]))`; a collision appends a `[重试去重：…]` notice with a salt loop until unique, so byte-identical requests are never resent into the host prefix cache. Non-prefix structural failures still retry with feedback and fail closed after `maxAttempts` — no silent dropping of Facts.
- **Prompt override, `maxAttempts`, and probe timeout/cancellation alignment.** `generateTopicCitationSummary` now honors `promptOverride` for the `01-facts` base prompt (budget placeholders substituted exactly as production) and accepts `signal`. `probe` runs with the service's `maxAttempts` (default 3, reported in probe output) and prompt instead of hardcoded single-attempt behavior. Its internal budget defaults to `600_000` ms, configurable as a positive integer via overlay `citationShadow.probeTimeoutMs`, and is combined via `AbortSignal.any` with caller `exec.signal` (passed only for `action: "probe"` by the tool). The `memory_rebuild` tool `timeoutMs` is now **`900_000` ms (15 min)** so the internal budget always fires before the outer tool timeout and can cancel cleanly. `llm-adapter` forwards `signal` to `ctx.llm.stream` and checks abort before streaming, on every event, and after the stream; forgotten-mapping Host calls and turn-step loops also receive `signal`. Timeout or cancellation returns `{ status: "failed", aborted: true, timeout, budgetMs, probeTimeoutMs, maxAttempts, attempts }` (`timeout: true` only for internal budget expiry) and terminates the model stream rather than leaving an orphan request running.
- **Probe single-flight and rebuild mutual exclusion; start idempotence.** Before any session read, `probe` refuses immediately with `writes: 0` when a rebuild for the session is in `queued/running/cancelling` (`code: "rebuild-in-progress"`) or when another probe for that session is already in flight (`code: "probe-in-progress"`). The per-session in-flight probe slot is held in a closure set and always released in `finally` (success, failure, timeout, or exception). Duplicate `start`/`resume` calls for a session with an active job return that job's `publicState` before `sessionQuery.readSession` (already the 5.1.23 ordering, now locked by regression tests). Background rebuild `cancel` remains cooperative between folds so an in-flight fold finishes and stages cleanly; it is intentionally not turned into a mid-fold abort that would discard partial work.
- **Heap-residency reductions on rebuild, probe, commit, and panel polling.**
  - The v31 generator (`generateTopicCitationSummary`, identified by function identity or `promptVersion === TOPIC_CITATION_PROMPT_VERSION`) never receives session-wide `events`/`chunks` properties in `projectPlan` or `prepareFold` — only the fold's own `turnDocs` and `sourceView`. Legacy generator paths still receive `events`/`chunks` unchanged.
  - `probe` moves snapshot reading, plan building and fold selection into a dedicated `selectProbePlan` helper that returns only the chosen `plan` (plus `events`/`chunks` for legacy generators only). The full snapshot, all fold plans, and the chunks array leave scope before the first LLM request instead of being pinned by the `try` block closure for the whole generation.
  - `execute` nulls `initial.plans/events/chunks` right after the first `runPlans` pass (before reading the log again for the tail pass), nulls `latest.plans/events/chunks` and `latestSnapshot.events` before serializing state, and reuses the verified payload already returned by `replaceCitationFoldProjections` (which itself returns `readCitationShadow`) instead of calling `readCitationShadow` a second time on the freshly written multi-MB file.
  - `runPlans` no longer eagerly calls `readCitationShadow` and pins the parsed/normalized state object across the entire fold loop when forgotten is empty or every forgotten entry already carries its inline text; `state.json` is loaded at most once and only when a forgotten entry actually needs text resolution.
  - The panel diagnostic `probeSessionQuery` uses live `session.snapshotEvents()` (a reference-array copy) when available, falling back to `sessionQuery.readSession` only if `snapshotEvents` is missing — avoiding a full-history `structuredClone` on a 30-second panel cache poll.
- **Resumable failed jobs with immutable evidence and honest model provenance.** Resuming a `failed`, `cancelled`, or `interrupted` v31 job reuses matching consecutive staged folds by cache identity with zero provider calls for those folds and leaves their staging files byte-identical. Attempt filenames include the run's `executionId` (`<foldSha>-<executionId>-<attempt>.json`), so attempts from a resumed run never overwrite earlier attempt files. `publicState` now exposes `originProvider`/`originModel`, `mixedProviders`, and `lastResumedWith` alongside `provider`/`model`: resuming on the same model keeps `mixedProviders: false`; switching provider or model sets `mixedProviders: true` and records the switch time rather than mislabeling a mixed-model state as pure. `start` resume now also recomputes `shadowRoot` from the current home (matching `workRoot`), so copying a job directory to another home to resume cannot write back into the old home's state. Finished jobs (`complete` / `complete-with-review`) still refuse to rerun (`resumed: false`), and incompatible `schemaVersion` / `alignmentVersion` / `promptVersion` still return `incompatible-job` without executing.
- **Explicitly unchanged.** The production v31 prompt text itself, `promptVersion` (`citation-fold-shadow-v31-identity`), `schemaVersion` (`citation-unit/v3`), `alignmentVersion` (`alignment-v2`), the fold cache key formula, `citation-shadow/v2` state envelope and hash format, DSH peer ranges (`>=0.3.0-rc.3 <0.4.0`), retrieval/ranking/thresholds, and every existing overlay key are unchanged. 5.1.23 → 5.1.24 needs no rebuild and no overlay migration; a failed or interrupted 5.1.23 v31 job (including the 25/102 report job) can be resumed in place on 5.1.24.
- **Validation.** On the installed DSH 0.3.0-rc.3 Electron Node runtime with ASAR enabled: `npm run check` PASS, `check:citation` PASS, `check:turn-ping` PASS; citation suite **270 tests / 270 pass / 0 fail / 0 skipped**; serial full suite **323 tests / 323 pass / 0 fail / 0 skipped** (the optional format-doctor test executes and passes in this checkout rather than skipping). Sixteen new tests in `test/citation-retry-and-probe-5.1.24.test.mjs` (not shipped in the tarball) cover: `normalizeUnnumberedFacts` acceptance/rejection boundaries; verbatim 6-line report reproduction recovering on attempt 2; single-line recovery; non-terminated multi-line rejection on attempt 2 followed by pure format repair on attempt 3; attempt-3 format repair falling back to normalization; non-prefix retry dedupe producing 3 pairwise-distinct `(prompt, chunk, maxTokens)` tuples with the dedupe notice; `promptOverride` substitution; `llm-adapter` forwarding the exact `signal` and closing the stream on abort; tool `timeoutMs === 900_000` and probe-only `exec.signal` binding; end-to-end probe internal timeout (150ms budget) and external `exec.signal` abort through `createFullseedLlmProvider` both terminating the underlying stream with `streamSettled` and zero `state.json` writes; probe honoring `maxAttempts` and `promptOverride`; v31 probe and rebuild omitting `events`/`chunks` from generator args; duplicate `start`/`resume` not re-reading the session; probe single-flight and `rebuild-in-progress` refusal releasing slots afterwards; and failed-job resume reusing fold-1 staging with zero provider calls, keeping old attempt bytes immutable, flagging `fact-prefix-normalized`, and marking `mixedProviders` / `originModel` on a model-switch resume.
- **Boundaries.** All new tests run in isolated synthetic homes with stub providers (plus the real `llm-adapter` and `createHostRebuildService` transport glue and mocked `llm.stream` for abort/timeout tests). The 4GB heap figures and structuredClone expansion ratios cited above are local synthetic measurements of the mechanism, not a before/after heap profile of the reporter's 102-fold session. This release was not live-installed on the maintainer's machine and was not run against the reporter's real session, and no claim is made that `fact-prefix-normalized` guarantees content quality beyond verbatim text preservation. No npm publish, git push, or master merge was performed as part of producing the local release candidate.

# Release notes — 5.1.23

## DSH 0.3.0-rc.3 Host compatibility; no memory rebuild or overlay migration

- **Peer baseline.** The seven DSH peer ranges now require `>=0.3.0-rc.3 <0.4.0`; Cordis remains `>=4.1.0 <5`. This release does not claim continued support for the 0.2 Host line.
- **Compaction inheritance stays inherited.** rc3 adds `sessionProjections`, registers `compactionAnsweredRoute`, and provides asynchronous `Service.init` in `BasicCompactionEngine.inject`. Continuity already copies the base engine's injected dependencies and delegates `summarize(...)` to `super.summarize(...)`, so no duplicate Host routing or compaction algorithm is added. New tests exercise the real rc3 base engine: the session projection is present, the answered route outranks request-header and agent-option routes, and the initial system surface remains protected.
- **Tool catalog API.** The dynamic panel reads `ToolsService.getAll(scope)` on rc3 and retains a defensive `schemas(scope)` fallback for older callers. Observed help, descriptions, and parameters still come from the Host rather than a handwritten catalog. A PTC scope directly exposes only `run_code`; Continuity's program bindings are not misrepresented as model-direct tools.
- **Preset package rename.** `cordis.patch.yml` mounts `@deepseek-ai/dsh-tool-registry-ptc` instead of the removed `@deepseek-ai/dsh-tool-executor-ptc`. The native registry is already inherited from `dsh-base`; no duplicate native preset row is added.
- **Memory behavior is unchanged.** No citation generation, storage, ranking, presentation, threshold, or overlay code changes. No rebuild, data migration, or overlay edit is required by this Host adaptation.
- Validation uses the installed DSH 0.3.0-rc.3 Electron Node runtime with ASAR enabled: `npm run check` PASS, `check:citation` PASS, `check:turn-ping` PASS, citation suite **254 tests / 253 pass / 0 fail / 1 skipped**, serial full suite **307 tests / 306 pass / 0 fail / 1 skipped**. Six new Host-contract tests cover engine injection and route precedence, initial-system protection, `getAll` and the catalog fallback, the PTC package name, and the `agent/pre-step` payload/decision shape. The skip is the pre-existing optional format-doctor case. Package integrity is recorded in `guides/VERIFICATION-REPORT.md`.
- A live 5.1.22 → 5.1.23 cold install passed on 2026-12-17 without changing overlays or citation state. Native cold start exposed 13 unique Continuity tools, all 10 requested `action=help` checks passed, and the desktop panel showed the engine mounted on Host 5.1.23. No probe, rebuild, provider call, or memory write was performed. A PTC-session direct catalog, a real session compaction, and the unavailable primary startup log remain explicit validation boundaries.

# Release notes — 5.1.22

## Fix: on 5.1.21 the inherited summary threw before it ran, so a compaction outside a successful citation fold never succeeded

- **Why.** The 5.1.21 cleanup removed the 4.13 mechanical note from `summarize()` together with the line right above it, `const header = this.headers.get(agent);`. The three uses of `header` further down stayed. From then on `summarize()` threw `ReferenceError: header is not defined` whenever it reached the inherited one-shot call, before it called anything: the compaction failed, nothing was compressed, and the next attempt failed the same way. The session kept growing until the provider refused the request (reported on 2026-12-08 with a session of about 794k tokens on a one-million-token model; the panel lists the error under `compact`).
- **Who was hit.** Every install in which a compaction came to the inherited summary: the citation fold off (the public default), a session it does not cover, a range in which it finds nothing to use, and a fold that fails and hands over to the inherited summary. Where the citation fold was on and succeeded each time, nothing showed. That is also why the 5.1.21 validation passed: no test case called `summarize()` (the test file added here is the first), and no compaction took place on the maintainer's machine between the 5.1.21 install and this package.
- **What changes — one line.** `const header = this.headers.get(agent);` is back in front of the preview of the summarization input. What follows is the 5.1.20 code again: long tool results are previewed with a line that points at this fold, the inherited summary is made, and the provenance header (`[gist · log:<session>#seq=A-B …]`) is put on top of it.
- **Nothing else changes.** No source file besides `src/engine.mjs`; no storage format, prompt, setting, panel route or tool. No overlay value moves, nothing is migrated, no rebuild is needed.
- **What such a session went through.** Nothing was lost. A failed compaction writes its opening marker and a closing marker that carries the error, and replaces nothing, so the session is as it was — only not compressed. After the upgrade the next compaction runs as before. A session that outgrew the provider's limit on 5.1.21 is compressed at the next compaction check, provided the provider accepts the summarization call, whose input is only the preview of the compacted range; that last step was checked on a synthetic session, not against a real provider.
- **No second case.** Every module of 5.1.20 and of 5.1.21 was read with the TypeScript checker for names that are used but never declared: these three uses are the only ones 5.1.21 added. The one such name 5.1.20 carried, in the thread module, left with that module.
- Validation in the real DSH Electron Node environment (ASAR enabled): `npm run check` PASS, `check:citation` PASS, `check:turn-ping` PASS, citation suite **248/248 PASS**, serial full suite **301/301 PASS**. New coverage, one test file (`engine-summarize.test.mjs`, not shipped): `summarize()` with no citation fold for the agent, with a range the fold cannot use, and with a fold that fails — each makes one inherited call, points the preview at this fold and puts the header on the result; without a header for the agent the result is not annotated; a summary that is not a list of blocks is not annotated; an agent in a unified batch is answered by the batch. Run against the 5.1.21 engine, five of the six fail with `ReferenceError: header is not defined`. With the installed DSH's own compaction module, on one synthetic session (the summarization call answered by a fixed reply), the 5.1.21 engine's compaction transaction twice left only an opening marker and a closing marker carrying the error and replaced nothing; this engine's transaction then committed on that same session.

## 5.1.21, unchanged by this release: Retired mechanisms leave the package; the per-step rules carrier stays

- **Why.** 5.1.9 removed the modules that nothing could reach and left two groups "for a separate compatibility decision": the exported-but-unreachable modules and the modules behind the default-off switches. 5.1.16 retired the per-turn chunk-summary worker. The thread tool and the tag system were not touched at all; they had been in every package. An audit of the 5.1.20 package — an import graph from every runtime entry (`src/index.mjs`, `client.js`, and every tool and engine row of `cordis.patch.yml`), read against the code and against the shipped preset — found 87 modules (14,365 lines) and three templates that a stock install could not execute, and config keys that no document names. The maintainer's decision: the thread and tag era is over, and the outdated code goes.
- **What leaves — threads and tags: 22 modules, 5,837 lines.** The `/threads-tool` preset row has registered nothing since 5.0.0: `apply()` required `legacyAbcK === true` and the shipped preset set it to `false`, so for a stock install the `continuity` tool (twelve actions) and the legacy `recall` tool did not exist and no thread could be created. With the row go `threads-core`, its gate and backfill modules, the thread store, the tag store and every tag write path, and the reminders that presumed a thread to save (split, save, rebuild, handoff). The tag *read* side — the per-turn projection diagnostics and the startup maintenance — goes too: with no write path it could only record `no-tag`.
- **What leaves — A/B/C/K recall with its tools, and B+C recall: 22 modules, 4,563 lines.** `recall_exact`, `memory_repair`, `concept_trial` and `concept_propose`, the B+C index with its updater, calibration, label and audit modules, the onboarding bootstrap, and `concepts.md` / `cmap.md` / `keywords.md` with their templates. `memory_repair` called `bin/bc-relabel.mjs`, a script that is not in the package. The `/dsh-continuity/bc.json` route goes with them.
- **What leaves — facets, the extraction pre-step and five leftovers: 43 modules, 3,965 lines.** Facets (15 modules) were gated by a hand-made `facet-fold.json`; the extraction pre-step (23 modules) shipped `extraction.mode: off`; the learning and training modules, the 4.13 mechanical note, the history map — whose index no shipped code writes — and the summary index (5 modules) were experiments. The `/dsh-continuity/facets.json` route goes.
- **What stays — the context carrier, under its own name.** Before each model step the engine appends at most one runtime-context message per turn: the `##` summaries of the session's `rules.md` and `habits.md`, their full text when the carrier is new, changed or folded out, the bodies of the skills the last user message selects by keyword, a fork hint after three turns of tool results without new content, and a size warning for an oversized `rules.md`. Until 5.1.20 it lived inside `injectThreadContext`, behind `threads.inject`. It is now `injectContext`, with `context-carrier.mjs` and `rules-store.mjs` beside the engine, and is switched by `injection.enabled` (default on) in the engine's preset config; `threads.inject`, `threads.pin` and `threads.pointersOnly` are no longer read. Its section name on the wire, `continuity:threads`, is a persisted format name and stays, so session logs written by earlier versions still read. `README.md` describes the carrier for the first time.
- **Public interface.** 38 `exports` subpaths leave with their modules (84 → 46). The twelve the preset rows name stay, and so do the client entry and 33 others that were already there; none of them is documented as an API. No shipped document, test or panel used a removed one, and 5.1.9 kept its own cleanup at zero interface change for exactly this reason, leaving these modules for a later decision — this is that decision. A local script that imports one of the removed subpaths from this package stops working with 5.1.21; the 5.1.20 package keeps them. The tools `continuity`, `recall`, `recall_exact`, `memory_repair`, `concept_trial` and `concept_propose` were never registered by the shipped preset, so a stock installation loses no tool. An installation that had set `legacyAbcK: true` in its own patch loses them and must stay on 5.1.20 to keep them. The ten registered tools, their schemas and help texts, the routes the panel uses, the overlay keys, the stored formats and the generation prompt are unchanged.
- **Behavior under the shipped preset.** The memory chain does not change: recall, the automatic cue, Rule Cue, the unified fold and rebuild are the same code, and no rebuild is needed. One difference is a fix. With a `probe.json` already in the continuity home, 5.1.20 skipped the context carrier on the first step after every engine start — an early `return` in a leftover probe that ran before the turn check — and 5.1.21 injects on that step. Otherwise the two engines were run side by side on seven scenarios (a fresh session, rules and habits with an edit and a fold, skills selected by keyword that come and go, five turns of the same tool output, an oversized `rules.md`, a home with a leftover `probe.json` and a tag, and the history map on auto): the appended carriers were the same bytes in all seven, and so were the `inject-log.jsonl` rows in the six without that skip. The differences left are in what is written, not in what the model sees: `probe.json`, `probe2.json`, `probe3.json`, `projection-state.json` and `history-map-probe.json` are no longer written; the `news` field of an `inject-log.jsonl` row is a boolean (until 5.1.20 an object); the error key of a failed carrier write is `context-inject` (until 5.1.20 `thread-inject`). One wording: a skill body's header says that skills load by keyword and change when the keywords change; it no longer names threads.
- **Leftover files.** What the retired mechanisms wrote under the continuity home — on a stock 5.1.20 install the five files just named; on an install that goes back further also `tags.json`, `tags.md`, `threads.json`, `turn-tags.jsonl`, the `bc-index*` family, `concepts.md` / `cmap.md` / `keywords.md`, `bootstrap.json`, `training.json`, `audit-state.json` and the like — is no longer read. Nothing deletes them. The Chinese install guide's cleanup section lists them with the rule that they are archived, never deleted.
- **Documents.** `README.md` gains "Per-step context carrier" and "Retired mechanisms" and drops the history-map and onboarding mentions; `PANEL.md`, `docs/API-NOTES.md` (with a new "Package exports" section), `docs/PORTABILITY.md` and `INSTALL.md` say what left; the Chinese guides gain the 5.1.21 row and the leftover-file list.
- **Left for a separate decision.** The read side that the legacy resonance fallback still shares with the old per-turn chain (`pre-step.mjs`), `read_raw_chunk`, the old parameters of `session_log`, `./citation/turn-align` and `./citation/migrate-v2`, and the history of the source repository outside the package.
- Validation in the real DSH Electron Node environment (ASAR enabled): `npm run check` PASS, `check:citation` PASS, `check:turn-ping` PASS, citation suite **248/248 PASS**, serial full suite **295/295 PASS**. New coverage, two test files (not shipped). `citation-protected-head` is rewritten around the carrier: the head rule itself, no carrier before a protected head, one carrier per turn once it exists, and the format doctor accepting a real step → system → carrier sequence. `context-carrier` is new: the full text with summaries and paths on a new session, seeding from the templates, an edit replacing the carrier in place, a folded carrier coming back with the full text, a selected skill with its body, the fork hint, one size reminder, and the `inject-log.jsonl` row. The release test lists all 90 removed paths and asserts that the code, the preset and the `exports` table no longer name them.

## 5.1.20, unchanged by this release: Facts and Topics share one ranking; a close runner-up no longer withholds the cue; τ gates the second hit alike; Cue δ leaves and the cue defaults become τ 0.66 / w 0.78; one Topic is one hit

- **Why.** The automatic cue read Cue δ as a minimum lead: when the runner-up of the same family was within δ of the best hit, the whole cue was withheld as `ambiguous-margin`, even when the best hit was well above Cue τ. The maintainer's design never had a margin there: Cue τ decides whether the best hit is shown, and the second hit is chosen after the score order as the best candidate that belongs to a different Topic. The gate had been in the citation cue since the 5.1.0 shadow builds and no record calls it a decision. On the maintainer's log 142 of 228 scored decisions passed Cue τ and were dropped for this reason alone (44 were injected); in one live case the relevant Topic was the runner-up, 0.0135 behind an unrelated one, and nothing was shown. Manual recall had the opposite gap: Recall τ gated the best candidate only, so the second of the two highest-scoring hits was shown even below Recall τ. And Facts and Topics were never ranked together: each family was ranked apart and the one with the higher best score was shown alone, so a Fact best hit could not be followed by a Topic hit that outscored every other Fact. The maintainer's rules for both paths: Facts and Topics compete in one ranking; τ is required of the first two hits; the second is the next row of either kind outside the best hit's Topic; the score band has nothing to do with them and only bounds the earliest and the latest slot.
- **What changes — one ranking.** `recallCitationShadow` returns `ranked`, one list of Facts and Topics in score order, each row with its `kind`. Recall and the cue both select from it: the best hit is the best row of either kind, the second slot is the next qualifying row of either kind (a Topic hit brings all its member Facts), and the temporal slots come from the same list. A presentation renders each hit in its own format, in slot order. `matchKind` of a recall result or a cue decision is now the kind of its best row (`presented` names the kind of every hit); `rankedCandidates` and `rankedTopicCandidates` keep the two families on their own. The `memory_recall({ showMatches: true })` list marks a row `T` or `F`.
- **What changes — the cue.** `decideCitationCue` no longer records `ambiguous-margin` and no longer reads Cue δ. Cue τ alone decides whether the best hit is shown. `citationShadow.cueMaxHits` defaults to `2` (it was `1`): after the score order, a second hit joins when it clears Cue τ on its own and belongs to a different Topic than the best hit — same-Topic siblings are skipped in favour of the next qualifying candidate, and nothing is backfilled below Cue τ. `1` keeps the cue to the best hit. The decision record is unchanged (`candidate.margin` is still logged). An overlay without `cueMaxHits` gets the new default and an explicit `1` is kept.
- **What changes — manual recall.** The second slot is chosen exactly as the cue's: after the score order, the first candidate of either kind that clears Recall τ and sits in another Topic than the best hit (until 5.1.19 it was simply the second of the two highest scores of the winning family, shown whatever its score). Nothing is backfilled into its place. The temporal slots keep their rule — the earliest and the latest identity inside `[best − 0.04, best]` are shown without clearing Recall τ — and now look at Facts and Topics alike; the cue never carries them. One Topic is one hit (next bullet). The `memory_recall` help says the same.
- **What changes — Cue δ leaves; the two cue defaults become τ `0.66` and w `0.78`** (the maintainer's decision after the sweep below; until 5.1.19 they were 0.68 and 0.8). The margin the value stood for is gone, so the value goes with it: the panel's Cue δ slider is removed, the settings route refuses `cueDelta`, `memory_settings` reports six thresholds, and `citationShadow.calibration.delta` is neither read nor written — a value that an older overlay stores stays as it is, and a save never creates one. **Installer moves**, by the precedent of 5.1.12 and 5.1.16 and limited to values that still equal a previous default: the five hybrid fields are written as before, with `cueHybridWeight = 0.78` now (the 5.1.12 step wrote 0.8); `calibration.tau` moves to 0.66 only while it is 0.64, 0.68 or 0.70 — the defaults of 5.1.12, 5.1.16 and 5.1.13 — with `calibration.status` preserved; any other value, such as one chosen in the panel, is kept; `calibration.delta` is no longer written. For the maintainer's own overlay nothing moves: it already ran τ 0.66 and w 0.78. No rebuild is needed.
- **What changes — one Topic, one hit** (the maintainer's rule: dedupe by `topicKey`; of one Topic keep the hit that says more; when no other Topic is found there is one hit; no placeholder line). Until 5.1.19 a temporal slot could repeat the Topic of the first two: a Fact best hit followed by the Topic row of the same Topic whenever that row was the earliest or the latest inside the band — on a replay of 46 inputs at the recall settings, 10 of the 43 results with a hit did — and the Topic text appeared twice, as the Fact hit's `[Topic]` block and again as the `[Topic Match]` block. From 5.1.20 a temporal slot that shows a Topic the result already shows is merged into that hit: a later Fact of a shown Topic, or a Topic row with that Fact alone, is dropped; a Topic row with another member Fact takes the Fact hit's place, since the Topic block carries every member. Identity is the Topic key; a Topic row that lists a Fact the result shows counts as the same Topic as well. The merged slot is not backfilled. No Topic and no Fact is written twice; the 5.1.15 rule stays for Fact hits of different keys that carry the same Topic text. The cue never had the case — its two hits sit in different Topics by rule — and its second hit skips a Topic row that lists the best Fact. Not handled, by the maintainer's decision: a unit whose `displayText` carries both the Topic text and the token form of the Fact (the parser-direct units of older stores); the fix for that is a rebuild.
- **Documents and panel.** `README.md`, `PANEL.md`, `docs/API-NOTES.md`, `docs/PORTABILITY.md` and `INSTALL.md` describe the rules, the six panel values and the two new defaults; the guides gain the 5.1.20 row and drop the margin rule from their gate lists. The panel has six sliders — Recall τ, Cue τ, Recall hybrid w, Cue hybrid w, Rule cue τ and Rule cue δ — and no Cue δ slider; the Cue τ hints say that the best hit and the second both need it, and the Cue w hints name 0.78 as the starting point.
- Validation in the real DSH Electron Node environment (ASAR enabled): `npm run check` PASS, `check:citation` PASS, `check:turn-ping` PASS, citation suite **250/250 PASS**, serial full suite **289/289 PASS**. New coverage, nine test files (none shipped; one rewritten, eight adjusted): the cue takes the best hit and, by default, the best candidate in another Topic, while manual recall keeps all four slots; a close runner-up never silences the best hit, with δ wide, zero or absent; the maintainer's five-hit example above τ 0.68; a second cue hit must clear Cue τ on its own and belong to a different Topic, and nothing else limits it; the cue never carries the earliest/latest slots; recall's second hit needs Recall τ while the band hits below it stay (best 0.57, τ 0.55, band 0.04); a Topic cue with its member Facts, and a runner-up Topic that clears Cue τ; one mixed ranking for the second hit and for the temporal slots — a Fact best hit followed by a Topic hit that brings every member Fact, with exact text, references and kinds; `cueMaxHits` read from config (2 by default, 1 alone, anything else falls back to 2); one Topic, one hit — the best Fact with the Topic row of its Topic as the band's earliest and latest gives one hit, written once; the same with a second member Fact gives the Topic block in the Fact hit's place; a sibling Fact in the band takes no slot while a band row of another Topic still does, with no backfill and no pointer line; a Topic hit first with a member Fact in the band, inline and bundled; and the cue's second hit skipping a Topic row that lists the best Fact; in the threshold settings file the defaults τ `0.66` / w `0.78`, no `cueDelta` in the settings model (a request body that carries it is refused; a stored `calibration.delta` is carried along and never created), the panel without the Cue δ control or its hints, and the cue weight's runtime fallback following the package default.
- Offline replay of the maintainer's log: 953 design cells (Cue τ 0.60–0.70 × w 0.70–0.80, six values each) through the real `recallCitationShadow` and `decideCitationCue`, 0 mismatches against the independent grading. The sweep uses the same 46 inputs as the 5.1.19 sweep: 28 that carry evidence (fourteen pairs, short and long) and 18 that should stay silent. At the maintainer's live values (τ 0.66 / w 0.78) the new rule answers 18 of 28 (5.1.19 rule at δ 0.03: 16) and fires on 1 of 18 (5.1.19 rule: 1); at the default until 5.1.19 (τ 0.68 / w 0.80) it answers 12 of 28 (5.1.19 rule: 10) and fires on 0 of 18 (5.1.19 rule: 0). Input by input the two rules differ in exactly two places at those values, both inputs whose runner-up in the leading family sat within δ of the best hit; nothing else moves — no hit is lost and no false alarm is added. τ decides whether a question crosses the line; w decides how many unrelated inputs do (the long inputs alone: 7 false alarms at w 0.70, none at w 0.78, both at τ 0.66). **τ 0.66 and w 0.78 — the values the maintainer runs in the panel — are the package default from this release, by the maintainer's decision**; the previous default (τ 0.68 / w 0.80) answers 12 of 28 under the same rule and fires on 0 of 18.

## 5.1.19, unchanged by this release: documentation only — the local model is a download, and without it there are no vectors

- **Why.** The memory chain computes every vector with a local copy of `Xenova/bge-small-zh-v1.5`: Fact and Topic vectors, the query vector of `memory_recall`, the automatic cue's match, `memory_rebuild` and `catchup`, correction, restore, and the projection of a completed fold. The npm package does not include that model and the memory chain does not download it. The 5.1.18 documents said that the weights are "not bundled" and listed the four required files, but no document said where to download them, how big they are, how to verify them, what happens without them, or that every machine needs its own copy before memory can be enabled. The failure was easy to miss: the embedder is checked at its first use, never at startup, so the plugin loads, its tools are listed and cold-start acceptance passes with no model on the machine; the first vector computation fails instead. The maintainer's position: "default off" is about whether memory is enabled for a session; the model is a prerequisite that comes before that, and without it there are no vectors to use.
- **What changes — documents only.** `docs/MODEL.md` is rewritten around the download: the pinned repository and revision, the four files with byte counts and SHA-256, the official and the mirror address, where to put the directory, how to point `embeddingModel` at it, a one-call model check, and the three errors the embedder really throws. `README.md`, `INSTALL.md` and `docs/PORTABILITY.md` say the same in short form. The Chinese install guide gains rule 12 ("installed is not the same as memory working"), section 3.5 (download and verify), item 9 of cold-start acceptance (the model check), a troubleshooting entry and the 5.1.19 row of the version table; the rebuild guide's precondition and the self-check guide point at it. One more correction: the README's chain diagram still called the hybrid retrieval "equal-weight"; both weights have been 0.65 and 0.8 since 5.1.12.
- **Nothing else changes.** No source file, no shipped configuration, no change to the `package.json` file list. No overlay value moves, nothing is migrated, no rebuild is needed. A machine whose memory already works has the model and needs nothing.
- **The identity.** Repository `Xenova/bge-small-zh-v1.5`, revision `75c43b069aac4d136ba6bc1122f995fedcfd2781`. `config.json`, `tokenizer.json`, `tokenizer_config.json` and `onnx/model_quantized.onnx` (24,451,050 bytes in total); byte counts and SHA-256 of each are in `docs/MODEL.md`. The hashes are those of the source repository's `models/CHECKSUMS.txt`.
- **Verified on 2026-12-03.** The official host was unreachable from the maintainer's network. All four files were downloaded from the pinned revision through `hf-mirror.com` and matched the hashes byte for byte. They produced 512-dimensional unit vectors through the package's `createBgeEmbedder`, also from a path containing spaces and non-ASCII characters. The three documented error messages were produced by the shipped embedder. The PowerShell blocks in the guides were run as written under Windows PowerShell 5.1: the download and hash check pass against the mirror, the model check prints `BGE check OK: 512 dimensions`, and against a directory without the onnx file it prints `BGE check failed: memory embedder: local Xenova model is incomplete; …` and exits 1. Against the official host the download stopped at once with a connection error on that network; the guides name the mirror for this case.
- **Boundaries.** Not tested: the download on the official host or on another network, and the model check under Node 22 or 23 (it ran under Node 24.21 on Windows). The model check proves the files and the profile's runtime; the first real `memory_recall` on a rebuilt session remains the end-to-end proof.
- Validation in the real DSH Electron Node environment (ASAR enabled): `npm run check` PASS, `check:citation` PASS, `check:turn-ping` PASS, citation suite **245/245 PASS**, serial full suite **284/284 PASS**. New coverage, one test file (`citation-model-docs`, not shipped): `docs/MODEL.md` pins the repository, the revision, the four byte counts and hashes and both hosts; the Chinese install guide carries the same identity and the same two commands; no model file is packed; every entry document names the model as a separate download; the two documented error messages are the ones the embedder throws.

# Release notes — 5.1.18

## `session_log grep` reads quieter

### One row per place, conversation only, newest first on request

- **Why.** 5.1.17 put `session_log` back in the preset. Its first live use on the maintainer's main session (2026-12-02 22:12, `grep` with `context: 1, limit: 10` for a number the user had pasted many turns earlier) came back usable but noisy: 25 matches, 10 of them shown, each with a `before` / `after` line. Most neighbour lines were bookkeeping (`session-log-deepseek/delivery-accepted`, `job/registered`, step markers) or the tool call repeated by the next row; a term the model repeats in its reasoning and again in the command it writes appeared twice in a row; the header carried the full session id and every row a millisecond UTC time; and the ten rows were the oldest, so the latest occurrences were cut off and the footer could only ask for a finer query. The maintainer's verdict: it works, the output is too mixed. The `grep` code had not changed since the tool was written — 5.1.17 only registered it and rewrote its help.
- **What changes — output only.** The parameters of `index`, `get` and `stats` are untouched; no prompt, schema-of-record, alignment or storage format changes.
  - **One row per place.** Hits inside one model step — the assistant message, the tool calls it issued and their results — form one place and one row, `seq=77915,77916 [assistant→tool-call] 11-04 14:29: …`; a run of more than three is written as a span, `seq=20…24 (5 hits)`. A user message, a fold summary or anything without a step stands alone. Replayed on the log window of the call above — taken once that turn had ended, so it holds two later mentions of the term as well — the 5.1.17 code reports 27 matches where 5.1.18 reports 21 hits in 16 places.
  - **Conversation only.** Searched: what the user sent, the assistant's replies and tool calls, and tool results. Skipped: injected context that arrives as user messages (runtime snapshots, time, rule and memory cues), system prompts, bookkeeping events, and the tool's own earlier greps — their call, arguments and result — so a search no longer finds its own query in every earlier search for it. Fold summaries (`gist`) and developer messages are searched only with `roles=gist` / `roles=developer`.
  - **Short and local.** `MM-DD HH:MM` in the host's local time (the year is added only when the hits span years), and a header without the session id: `session_log grep · query="…" · 21 hits in 16 places · times are local`.
  - **Newest first, and paging.** `order: "newest"` lists the latest places first; `afterSeq` / `beforeSeq` bound the seq range. When the list is cut, the last line says how to continue: `[showing 10 places, oldest first; 6 newer places not shown: raise limit (max 100), order=newest, or afterSeq=137177]`. A `roles` or seq filter that hides every hit says so instead of a bare `no matches`.
  - **`roles`.** A comma-separated subset of `user, assistant, tool-call, tool, gist, developer`; default the first four. An unknown name, like a bad `order` or a non-integer bound, is refused with a message naming the valid values.
  - **`context`** now adds conversational events around a place and skips bookkeeping events; the default stays 0, and the help asks for 0 first and `get` for the whole event.
- **Size on the window of that call.** With the same arguments (`context: 1, limit: 10`) the block is 32 lines before and after, because `context: 1` asks for two neighbour lines per place — but the neighbours are now conversation, not delivery receipts and job registrations. With the default (`context` 0): 16 rows in 17 lines, about 4.0k characters. `order: "newest", limit: 5`: 7 lines, about 1.4k characters, ending with `beforeSeq=137187` to page back. `roles=user`: one hit, the user's own message.
- **First live call on 5.1.18** (maintainer's main session, 2026-12-02 23:20, the turn after the cold install): the model chose `limit: 8` and no `context`; the result was 22 hits in 17 places in 10 lines, about 2.1k characters, ending `[showing 8 places, oldest first; 9 newer places not shown: raise limit (max 100), order=newest, or afterSeq=80074]`. Both live calls, on 5.1.17 and on 5.1.18, took 11.6 s — the time to load a 115 MB session log, not the search.
- No overlay value moves and nothing is migrated; no rebuild is needed.
- Validation in the real DSH Electron Node environment (ASAR enabled): `npm run check` PASS, `check:citation` PASS, `check:turn-ping` PASS, citation suite **241/241 PASS**, serial full suite **280/280 PASS**. New coverage: a header without the session id and one row per place; hits of one model step merged and a long run written as a span; injected context and bookkeeping events not searched; `context` neighbours are conversation only; `order`, `afterSeq` / `beforeSeq` paging hints, the `roles` filter with its no-match hints, and the three validation errors; a search does not find its own earlier grep calls; a first row longer than the character limit is shown cut, not dropped.
- Tool inventory is unchanged: 19 tool definitions in `src`, 13 registered by the preset. The 5.1.17 note "`grep` lists matches oldest first … a reverse order or an `afterSeq` parameter is a possible later addition" is lifted by this release.

# Release notes — 5.1.17

## `session_log` is registered again; a cue is withheld only by what is still in the context; Rule Cue loses its window; `memory_settings`; the missed-fold fix

### `session_log` is back in the Continuity preset

- **`session_log` is back in the Continuity preset.** The tool has shipped in the package all along, but the 5.0.0 release commit (2026-11-18) put its registration behind `legacyAbcK === true` while the shipped preset patch sets `legacyAbcK: false`. From 5.0.0 to 5.1.16 every release carried that gate, so the preset had no keyword search over its own original text: `read_seq_range` reads by seq, `memory_recall` is semantic, and the Host's file grep cannot read a session log that is stored as zstd frames. The panel's tool catalog lists only observed Continuity schemas, so `session_log` never appeared in it. On the maintainer's main session the last `session_log` call is at 2026-11-18 04:16 (seq 99715) and none follows.
- 5.1.17 registers `session_log` unconditionally and rewrites its help. It searches the session original text, not Topic / Fact memory, and does not replace `memory_recall`; it is for a wording that is already known — a name, a file, an error, a term — and the question of where else it occurs in this session. `action: "grep"` takes a literal, case-insensitive `query` of at least 2 characters (not a regular expression), searches user, assistant, tool-call and tool-result text while skipping system prompts, and returns seq, role, time and a snippet for every occurrence, with `context` 0–10 for a one-line preview of the neighbouring events. `get` reads one event or an inclusive seq range, `index` lists the folds, `stats` shows the context breakdown; `session` defaults to the calling session. The recall and cue footer and the `memory_recall` help point to it.
- Tool inventory after this change: 19 tool definitions in `src`. The preset registers 13 — `session_log`, `session_asset`, `child_asset`, `ptc_handoff`, `read_seq_range`, `read_raw_chunk`, `memory_recall`, `memory_related`, `memory_rebuild`, `memory_correction`, `memory_forget`, `memory_restore`, and `memory_settings` (new). The other 6 (`continuity`, `recall`, `recall_exact`, `memory_repair`, `concept_trial`, `concept_propose`) are legacy tools that 5.0.0 deliberately stopped registering; their modules stay in the source, and because they are not registered they do not enter the catalog.
- Known limitation at 5.1.17: `grep` lists matches oldest first (default 20, at most 100), so for a frequent term the latest occurrences may be cut off. The help says so and asks for a specific query; a reverse order or an `afterSeq` parameter is a possible later addition. (5.1.18 adds `order: "newest"`, `afterSeq` / `beforeSeq` and `roles`, merges the hits of one model step into one row and searches conversation only.)

### A cue is withheld only while the same Fact or the same Topic is still in the context

- **A cue stays while it is the same memory; there is no time window.** Until 5.1.16 two mechanisms stacked: the pre-step retired the previous cue at the start of every real user turn, and the decision log then withheld the same memory for 30 minutes after an injection (`recent-duplicate`). Neither looked at whether the cue was still in the context. On the maintainer's main session the log holds 196 `memory-cue` events and 197 `memory-cue-retired` events — nearly every cue was retired once, and its lifetime was the time until the next user turn (seq 136763 injected, retired 64 s later at seq 136774; seq 136735, retired 137 s later); of 249 decisions between 2026-11-27 and 2026-12-02, 3 were blocked by `recent-duplicate` (2 by the window alone). The maintainer's objection: a memory cued shortly before a fold was then neither in the context nor allowed back.
- From 5.1.17 the decision sees the cues still on the session surface (`visibleCueTexts` → `visibleCitationCues`). **Identity follows the kind of hit** (the maintainer's correction of the first draft, which compared Topics only): a Fact hit is withheld by a visible cue that presented that Fact as a Fact hit, and a Topic hit by a visible cue that presented that Topic as a Topic hit; the two are alternatives (same Fact–Fact, or same Topic–Topic). A Topic cue's member list does not count as having shown its Facts, and a Fact cue does not count as having shown its parent Topic — after a Topic cue, a Fact hit for one of its members is a new cue, and after a Fact cue, a Topic hit for its parent is a new cue. Each decision row records what it presented (`presented`); a row from before that field names its best hit, and a Topic cue also carries its `TopicKey` line. When the best hit is already in the context the cue is kept where it is and nothing is injected (`keptInContext: true`, the only reason `already-in-context`). A different best hit of that kind, or nothing that clears Cue τ and δ, retires the old cue as before. A cue that has left the context — folded away, or replaced by another memory — can be injected again on the very next turn. `keptInContext` keeps a cue only while live delivery is allowed; with `boundaries.allowLiveInjection` off, the next turn retires it as before. `recent-duplicate`, `recentCitationUnitIds` and `autoRecall.historyWindowMs` are gone; an old overlay's `historyWindowMs` is accepted and ignored.
- The legacy resonance path (a session without citation state) follows the same rule: it withholds only pointers still visible in the context, and when its best memory is one of them it reports `withheldTop`, so the pre-step keeps that cue instead of showing the runner-up — which would only have swapped the two cues on alternate turns.
- **Rule Cue loses its 30-minute repeat window too** (the maintainer's decision; the first draft left it alone). Its pings last one turn, and until 5.1.16 a rule that had been shown was then held back for 30 minutes (`ruleCue.historyWindowMs`, now accepted and ignored). From 5.1.17 whether a rule applies to the turn is the only question; a rule shown on an earlier turn is scored again on the next turn like any other.
- **Rule cue τ default 0.56 → 0.66**, the counterpart of removing the window. The maintainer's Rule Cue log was replayed without the window (240 turns, δ 0.02): τ 0.56 fires on 66.7% of turns with 1.30 rules per turn (10.4% of turns carry four or more rules), 0.58 on 60.4% (1.18), 0.60 on 58.3% (1.10), 0.62 on 52.1% (0.98, 7.5%), 0.64 on 44.6% (0.73, 4.6%), 0.66 on 30.4% (0.43, 1.7%), 0.68 on 17.1% (0.21); with the window in place at 0.56 it fired on 34.2% (0.63). The window had suppressed 44 turns whose best rule scored between 0.60 and 0.70 (median 0.665); without the window the best rule still clears τ on 39 of them at 0.62 and on 24 at 0.66. **0.66 is the default** (the maintainer's decision; an earlier draft of this release had 0.62): with no window, the score alone decides whether a rule returns on the next turn, so the bar is set by the quality of the match rather than by how many rules survive it — losing some rules is accepted, the same information coming back every turn is not. At 0.66 a turn carries 0.43 rules, about what the windowed cue carried at 0.62 (0.40; windowed 0.56: 0.63), against 0.98 at 0.62 without the window. The installer moves an overlay's `ruleCue.tau` to 0.66 while it still says 0.56 (the default until 5.1.16) or 0.62 (the maintainer's panel value before this release, moved at the maintainer's decision); any other value is kept, and an overlay without the key follows the default.
- Also corrected in the self-check guide and the README tool row: the chain diagram and the `memory_recall` row still said "equal-weight hybrid", while the defaults have been weighted 0.65 / 0.8 since 5.1.12.

### `memory_settings`: a session's own view of the plugin switches

- **Why.** The session guard keeps the model's file tools out of `~/.dsh/continuity` except for the session's own directory — by design, so that one session cannot touch another's continuity files. The two overlays (`memory-resonance.json`, `unified-fold.json`) live at the root, so an agent could not read whether memory was on for its own session; a tester's agent hit exactly this ("a session may not touch another session's continuity files") while trying to confirm the switches.
- **What.** `memory_settings` is registered by the Continuity preset (the panel's tool catalog lists it once observed). It has no session argument: it always describes and changes the calling session. `show` is read-only and returns, for that session: memory resonance (`enabled`, `mode`, whether recall and the memory tools are allowed for it, allowlist count, `allowLiveInjection`, provider and model), citation shadow (`enabled`, `cueEnabled`, `cueMode`, whether live delivery is on for this session, calibration, whether a citation state exists, the seven thresholds), Rule Cue (`mode`, live for this session, τ, δ), unified fold (allowed for this session; citation fold allowed), the two allowlists (file name, status, listed, count) and `can` — whether `enroll` and `release` would act now, with reasons. `enroll` runs the same pair write as selecting the Continuity preset and takes effect from the next turn; `release` removes only this session from both overlays — this session's recall, cues and fold stop from the next turn, other sessions are untouched, and `enroll` brings them back.
- **Boundaries.** Global switches, thresholds, the injection boundary and the live-session lists (`citationShadow.liveSessionIds`, `ruleCue.liveSessionIds`) are reported and never changed: they govern every session, and the panel route is kept from the last two for the same reason. Other sessions appear only as counts; no overlay path is returned. `release` refuses when this is the last listed session of either overlay — an empty memory-resonance list admits every session. `enroll` does nothing when an overlay is missing, disabled or carries `autoEnroll: false`; that is the owner's hand to edit.
- The two readers of the memory-resonance allowlist disagree on an empty list (the pre-step's recall check treats it as every session, the memory tools' authorization as none); `show` reports both as they are rather than picking one.

### A compaction after a rebuild no longer loses its fold; `resume` leaves a finished job alone

- **Report** (a tester's session, 2026-12-02, with the job file, the state and three compaction markers): a rebuild completed at 18:49 with 264 folds. A compaction at 19:10 (marker seq 195453, range 194867–195052, a citation-format summary) wrote its summary into the session but no fold appeared in the citation state; the next compaction at 19:49 did produce a fold. At 19:57 `memory_rebuild resume` was called on the finished job; it ended `failed` with `memory_rebuild: citation staging missing for 9773df53-…` at 263/264.
- **Cause 1 — the missed fold.** A rebuild activates its state with `checkpoint` = the session end of that run (195342 here), while a live compaction's fold carries its own end as checkpoint (195053). `writeFoldProjection` refused any fold whose checkpoint was below the state's ("checkpoint cannot move backwards"), so the first compaction inside the then-uncompacted tail was dropped with one warn line that named neither session nor fold; the 19:49 compaction (checkpoint 195980) was above 195342 and went through. The reporter's other hypotheses do not hold: the LLM was called — the citation summary is the compaction summary itself — and the provider route was right (`router`, recorded on the marker).
- **Fix 1.** The fold is accepted; the fold keeps its own checkpoint and the state checkpoint stays at the highest checkpoint ever written (consumers gate on each fold's `availableCutoff`). Every compaction the observer sees for an allowed session is now recorded in `citation-shadow/fold-observations.jsonl` — `projected` with its unit count, `skipped` with a reason, `error` with the message — and logged with session, fold id and range. **New `memory_rebuild` action `catchup`** repairs a state that already missed folds: for each `compaction/summary` marker the state lacks it writes the fold from the stored summary text, with local embedding only and no provider call; markers without a range or raw text are reported, not guessed. It is refused while a rebuild of the session runs.
- **Cause 2 — the failed resume.** `resume` accepted a `complete-with-review` job and relaunched it. The resume walk computed each fold's cache key without the forgotten digest while the run included it; that digest — and the forgotten Topics it removes from the inherited context — is the only difference between the two keys, so the session's forgotten journal must have gained an entry for that fold, or the one before it, between completion (18:49) and the resume (19:57) — a `memory_forget` after the rebuild (the pack does not include the journal, so this is read from the code, not from the data). The first fold then looked reusable in the walk (263) and missing in the run; a missing staged fold below the resume point was fatal.
- **Fix 2.** `resume` on `complete` or `complete-with-review` returns that status (`resumed: false`) with a hint to `catchup` and runs nothing. One helper computes the cache key for both the walk and the run. A staged fold that is gone or stale below the resume point is generated again like any other — at most the folds from that point on, and only the stale one when the next folds' inherited context is unchanged. Counts (`acceptedUnits`, `invalidReferences`, review) are recomputed from the final staged projections. With the old behaviour temporarily restored, the two regression tests for this report fail; with the fix they pass.
- **Also.** "276 compaction events against 265 folds" in the report is mostly `compaction/summary` markers without a range or without raw text; they yield no plan and `catchup` lists them as `no-range` / `no-raw-text`. A unified-fold or `citationShadow` overlay that spelled the provider route `provider` (the memory-resonance overlay's spelling) was silently given the default route; from 5.1.17 a string `provider` is read as `providerId`.
- No prompt, schema, alignment or storage-format change; no rebuild is needed. One overlay value may move: `ruleCue.tau` 0.56 or 0.62 → 0.66 (installer, only while it still equals one of them).
- Validation in the real DSH Electron Node environment (ASAR enabled): `npm run check` PASS, `check:citation` PASS, `check:turn-ping` PASS, citation suite **241/241 PASS**, serial full suite **276/276 PASS**. New coverage: the preset registers `session_log` under `legacyAbcK: false` and `memory_settings` in both presets; `grep` is literal, case-insensitive and skips system messages; identity follows the kind of hit (the same Fact is withheld by a Fact cue and not by a Topic cue, the same Topic by a Topic cue and not by a Fact cue, a sibling Fact replaces the cue); the pre-step keeps, retires and replaces cues and keeps nothing when live delivery is off; the legacy path reports `withheldTop`; no time-window identifier remains in cue, runtime, quiet, host, config or Rule Cue, and the Rule Cue helpers are gone from the module; Rule cue τ defaults to 0.66 while an explicit value and `ruleCue.historyWindowMs` are handled; `memory_settings` reports switches without another session's id, enrolls and releases only the calling session on disk and in the running process, refuses the last session, rolls back a failed second write, and does nothing on `autoEnroll: false`; a fold below the state checkpoint is written and the state checkpoint stays; the observer records projected, skipped and failed folds and logs their ids; `resume` on a finished job runs nothing (also after a Fact was forgotten); a stale staged fold is regenerated instead of "staging missing"; `catchup` adds the missed fold with no provider call and reports what it skips, and is refused while a rebuild runs; a string `provider` on an overlay is read as a route.

# Release notes — 5.1.16

## Cue τ default 0.68; the per-turn chunk-summary worker is retired

- **Cue τ default 0.70 → 0.68** (Cue δ stays `0.03`). Why: on the frozen snapshot τ 0.70 kept unrelated input out but triggered only about 5 of 10 relevant queries, and live use matched that — a clearly relevant turn (the maintainer's RES-patent question) scored 0.686 with a 0.0397 margin and was dropped for being 0.014 short. The maintainer compared 0.68 against 0.70 in daily use and settled on 0.68. The installer moves `calibration.tau` to 0.68 only while it still equals a previous default (0.64 or 0.70); a value chosen in the panel is kept, and `calibration.status` is preserved.
- **The legacy per-turn chunk-summary worker no longer exists.** Until 5.1.15, when `fullseedEnqueue` and `fullseedWorker` were `true` (the maintainer's overlay, written in the 5.0.x era, had both), the plugin ran a background job after every turn: one provider call per raw chunk to write a single-line summary, one embedding, and a delta into the fullseed base; the coverage subsystem audited that base and could run provider calls to backfill gaps. Nothing on the citation path ever read those summaries — citation recall, cue, `memory_related`, `read_seq_range` and `read_raw_chunk` use `citation-shadow/state.json` and the raw index. The only readers were the legacy resonance retrieval for sessions without a citation state, the `memory_recall` legacy fallback, and two index counters in the panel state route. Thirteen modules are removed (`src/fullseed/runtime.mjs`, `src/fullseed/worker.mjs`, `src/turn-ping/coverage/*`, `src/turn-ping/backfill/*`); a reachability audit showed `src/index.mjs` as their only entry and no test referenced them. The raw index that `memory_related` and the read tools use is written by a different component and is untouched.
- Effect: no provider call per turn. On the maintainer's machine the worker made one call of about 3K input tokens per turn (five around a single fold). `fullseedEnqueue`, `fullseedWorker` and the `coverage` block are accepted and ignored, so an old overlay needs no edit. The legacy fullseed base stops growing: the legacy resonance fallback still reads what earlier versions wrote, and rolling back to 5.0.x resumes that version's own worker. `memory_rebuild` (the citation rebuild) shares the staging and prompt-hash helpers of that code (`fullseed/seed.mjs`, `summary.mjs`, `storage.mjs`, `chunks.mjs`) and is unchanged.
- Not removed: the read side of the legacy resonance (`turn-ping/host.mjs` and its query/cache modules). It is still the fallback for a session that has no citation state and is wired into the turn-ping install, so taking it out is a separate change.
- **The panel's existing-vector count now comes from the citation state** (one vector per Fact and per Topic), counting the legacy fullseed index only for a session that has no citation state. Without this, archiving the legacy base would have made the panel report that no vectors were observed while the citation memory held more than a thousand. The count is cached by state-file size and mtime; a corrupt state file is reported in the panel's recent errors rather than thrown.
- **Cleanup guidance in the install guide.** An upgrade does not delete what earlier versions left behind. The guide's enablement section now ends with a table of what removed mechanisms leave on disk and when it may be archived: mood files (5.1.9) unconditionally; the legacy fullseed base, worker staging and queue (5.1.16) only for a session that already has a citation state, with `active.json` and `bases/` moved together; `raw-index/`, `citation-shadow/` and `host-rebuild-jobs/` stay. Archive with a checksum manifest rather than delete.
- Note on fold review: a fold's review record still lists `coverage-incomplete` whenever some raw turns are not referenced by a Fact. Per the maintainer that is the intended behaviour of the Host summary — it distils what matters and does not turn every turn into a Fact — so the flag is informational in practice. Whether it should stop counting toward `review.required` is an open decision and is not changed here.
- Validation in the real DSH Electron Node environment (ASAR enabled): `npm run check` PASS, `check:citation` PASS, citation suite **226/226 PASS**, serial full suite **248/248 PASS**. New coverage: the Cue τ default; the thirteen retired modules are neither in the work copy nor in the manifest, the plugin entry imports none of them, and the `check:coverage` / `check:backfill` scripts are gone; the panel vector count from a citation state, its zero without one, and a corrupt state file reported rather than thrown.

# Release notes — 5.1.15

## Quieter recall and cue: no ranked list by default, each Fact carries its references, a shared Topic is written once; Rule cue δ default 0.02

- **Rule cue δ default 0.06 → 0.02.** Right after installing 5.1.15 the maintainer's first turn (a 66-character message about panel defaults) injected 12 of 15 rules: the best cosine was 0.618, so the τ 0.56 floor, not the band, decided, and everything above 0.56 rode along. On a replay of 237 live turns against the full rule corpus in force at each turn (the 5.1.14 replay only saw candidates that had passed the gate, which understated the count), a trigger carried 4.35 entries at δ 0.06 with 66% carrying four or more, and 1.88 at δ 0.02 with 15%. The trigger rate is unchanged (66% of turns at τ 0.56); τ is the gate that decides how often Rule Cue fires, and its default is left alone for the maintainer to tune from the panel.
- What that replay also showed, so that nobody re-tries it: the best-rule cosine tracks message length rather than topic (Spearman 0.84; median 0.67 for messages of 300+ characters against 0.46 for 10–25), and scoring the message sentence by sentence does not remove that (0.79). A hybrid blend with the citation path's per-query max-normalized BM25 makes Rule Cue noisier — at τ 0.56 the trigger rate goes from 66% of turns to 81% at w = 0.8 and 90% at w = 0.65, because every message has some rule at BM25 1.0. An independent lexical trigger (IDF-weighted share of a rule's own tokens present in the message) does select the right rule, but only on long messages the cosine gate already admits (rule coverage ≥ 0.25 in 10 of 237 turns, all cosine-triggered), so Rule Cue stays pure cosine and no weight or lexical channel is added.
- The TOP 5 block that followed every Fact presentation in both manual recall and the automatic cue is gone by default. Each Fact hit now ends with its own raw references (`[seq a-b｜turn-…]`), as the Facts inside a Topic hit already did. When several hits share a Topic, the `[Topic]` block is written once; later hits keep their `TopicKey` and say which hit carries the Topic text instead of repeating it.
- `memory_recall` gains `showMatches` (boolean, default `false`): when `true`, the ranked candidate list is appended after the hits — at most 10 rows of score, cosine, bm25, raw references, and a text excerpt, with `*` marking a displayed hit. This replaces the old block, which listed five bare coordinates with scores, no text, and no way to tell which entry was a displayed hit. The automatic cue never prints the list.
- Why: on the maintainer's live log (main session, 2026-12-02) the block was 37% of every Fact cue's text (13 injections) and none of the raw reads that followed a cue touched a listed range. In manual recall it was used — 5 of 16 follow-up reads after a Fact recall opened a displayed range and 7 opened an undisplayed one — but only because Fact hits carried no references of their own, so the block was the one place their raw coordinates appeared. Moving the references onto the hits keeps the useful part; the undisplayed candidates stay reachable through `showMatches: true`, now with text.
- `citationExpand` is now documented as what it already was: a legacy input that no longer changes the display (the four-slot presentation does not read it). It is still accepted so existing callers keep working. The `memory_recall` help also said "equal-weight hybrid" after the 5.1.12 weight change; it now names the weighted default.
- Validation in the real DSH Electron Node environment (ASAR enabled): `npm run check` PASS, `check:citation` PASS, citation suite **225/225 PASS**, serial full suite **247/247 PASS**. New coverage: references on Fact hits and none on undisplayed candidates; one `[Topic]` block per Topic with a back-pointer on later hits (including hits without a `TopicKey`); the ranked list only under `showMatches === true`, with the star, scores, references, excerpt, and the 10-row limit; Topic-kind list; the cue carries references but never the list; the tool schema and help; the Rule Cue default band of 0.02 keeps only the best rule unless an overlay names a wider δ.

# Release notes — 5.1.14

## Rule Cue gates in the panel; Rule Cue stays pure cosine

- The memory-settings route and panel now carry seven independent values: the five citation gates and the two Rule Cue gates, Rule cue τ (`ruleCue.tau`, default `0.56`) and Rule cue δ (`ruleCue.delta`, default `0.06`), stored in the top-level `ruleCue` object of the same overlay. Saving writes only the values that changed, creates the `ruleCue` object when the overlay has none, preserves `ruleCue.mode` and `ruleCue.liveSessionIds`, and applies to the running process without a restart: the pre-step re-reads its gates on every turn, while `mode` and the live session list stay install-time values. No default changes and no installer migration. `rule-cue-log.jsonl` rows now record the `tau` and `delta` in force.
- Why: on a replay of the maintainer's live Rule Cue log (234 evaluated turns), τ 0.56 let 67.5% of turns past the gate (0.62: 53.4%, 0.66: 31.2%) and one generic rule was selected at 0.565–0.614 on unrelated turns; at δ 0.06 an injection carried 3.16 entries on average and 42% carried four or more (up to 8), against 2.17 and 18% at δ 0.03. Rule Cue injects the whole band, so τ decides how often it fires and δ decides how many entries it carries; both belong in the panel.
- No Rule Cue weight. Rule Cue ranks `rules.md` / `habits.md` blocks by pure cosine, which is the right primitive for "does this behavioural rule apply to the current task": the BM25 half is max-normalized per query (a `1 − w` floor for every rule), the corpus is a few dozen blocks, and lexical overlap between a task message and a rule would decide the top of a band that injects every member. The live data points at the band width, not at the ranking function.
- Validation in the real DSH Electron Node environment (ASAR enabled): `npm run check` PASS, `check:citation` PASS, citation suite **218/218 PASS**, serial full suite **240/240 PASS**. New coverage: gates saved to `ruleCue` with `mode` / `liveSessionIds` preserved, object created when absent, live object identity kept while the cosine band widens, τ-only save leaves δ, a patch without Rule Cue values adds no `ruleCue` object, a non-object `ruleCue` is refused, per-turn gate re-read with install-time `mode`, panel control ids.

# Release notes — 5.1.13

## Cue injects one hit; Cue τ 0.70 and Cue δ 0.03

- Automatic cue no longer reuses the four-slot recall presentation. It injects the best hit alone — one Topic with its member Facts, or one Fact with its parent Topic — and never includes the earliest/latest slots. The new `citationShadow.cueMaxHits` (default `1`, allowed `2`) admits a second hit only when that hit clears Cue τ on its own and brings a Topic identity different from the best hit; same-Topic siblings are skipped in favour of the next qualifying Fact, and nothing is backfilled below Cue τ. Manual recall keeps all four slots unchanged. Cue decision logs now record `cueMaxHits` and `presentationHits`.
- Why: the cue is an interruption, not a request. Under the previous coupling the runner-up joined whenever the best hit passed τ, without passing any gate itself — a 2026-12-01 live injection carried two Topic Matches for that reason. Ranking and presentation are now separate decisions over the same candidate list.
- Cue τ default 0.64 → **0.70**, Cue δ default 0.02 → **0.03** (the panel defaults and all documented examples). On the frozen-snapshot sweep at cue weight 0.8, unrelated input already failed at τ 0.64 (0 of 5) while 7 of 10 relevant queries triggered (scores 0.61–0.75); at τ 0.70 about 5 of 10 trigger. This is a deliberately conservative starting point for the 0.8 weight; tune Cue τ / δ first and leave the weight alone.
- The installer writes `calibration.tau = 0.70` and `calibration.delta = 0.03` when the overlay already has a `calibration` object (its `status` is preserved), in addition to the five hybrid fields.
- Validation in the real DSH Electron Node environment (ASAR enabled): `npm run check` PASS, `check:citation` PASS, citation suite **217/217 PASS**, serial full suite **239/239 PASS**. New coverage: one hit by default while manual recall keeps four; second hit needs Cue τ and a new Topic identity; no temporal slots in the cue; one Topic per Topic cue; runtime `cueMaxHits` handling.

# Release notes — 5.1.12

## Panel: separate Recall and Cue hybrid weights, usable Cue δ range; weight defaults 0.65 / 0.8

- The memory-settings route and panel now carry five independent values: Recall τ, Cue τ, Cue δ, Recall hybrid w (`hybridWeight`), and Cue hybrid w (`cueHybridWeight`). Saving writes only the values that changed and applies them to the running process without a restart; a τ-only save leaves both weights untouched, and each slider writes only its own field.
- Cue δ's slider track is 0–0.2 with step 0.005 (the numeric input still accepts [0, 1]); 0.02 was unusable on the former 0–1 track. Both weight sliders show a "Cosine x% · BM25 y%" readout.
- **Cue hybrid weight default 0.5 → 0.8.** On a frozen live snapshot (1358 Facts, real local BGE, 16 queries × 8 weights) the BM25 half — max-normalized per query, so every input has a score floor of 1 − w — let 4 of 5 unrelated inputs pass the Cue τ 0.64 / δ 0.02 gates at w = 0.5 (scores 0.66–0.75), while at 0.8 none did and 7 of 10 relevant queries still triggered (6 of 10 at 0.9). Sentence queries rank the same across 0.3–0.9; keyword queries need w ≤ 0.6.
- **Recall hybrid weight default 0.5 → 0.65.** On the same frozen snapshot, w = 0.65 kept all nine real targets displayed (one sentence query rose from rank 2 to 1; one keyword-list query fell from rank 3 to 4) while the BM25 floor dropped from 0.50 to 0.35; from 0.70 on, keyword-list queries start to lose display. Unrelated input still produced displayed hits on the recall side for 4 of 5 noise queries up to 0.65 and 3 of 5 from 0.70; the remaining ones are semantic near-misses that no weight removes. The installer migrates `hybridWeight` to 0.65 and `cueHybridWeight` to 0.8; overlays written by 5.1.8–5.1.11 carry 0.5 for both and should move, by installer or by the panel sliders.
- `memory_recall` help now asks for a complete sentence that states the relation or meaning to find (who did what, with what result), noting that keyword-style queries are only reliable at a low cosine weight.
- Validation in the real DSH Electron Node environment (ASAR enabled): `npm run check` PASS, `check:citation` PASS, citation suite **212/212 PASS**, serial full suite **234/234 PASS**. New coverage: five-field route, τ-only save leaves weights alone, independent weight saves with live effect, a cue weight change flips the injection decision, cue fallback 0.8 when unset, panel control ids and ranges, help sentence requirement.

# Release notes — 5.1.11

## Documentation refresh and bundled guides; no memory-chain behavior change

- Refresh the documents that still described 5.1.4: the README and INSTALL now name 5.1.11, the v31 generation prompt (`citation-fold-shadow-v31-identity`), equal-weight hybrid recall with Recall τ applied to the best candidate only, the 5.1.7 rebuild semantics, the five-field overlay migration for 5.1.7-or-earlier overlays, and the rebuild matrix for 5.0.x, 5.1.1–5.1.4 (prompt v28), and 5.1.5-or-later installations. API notes and PORTABILITY say the same about Recall τ and hybrid ranking.
- Ship four Chinese guides under `guides/` (`INSTALL-AND-UPGRADE.md`, `TOOLS-AND-RUNTIME-SELFCHECK.md`, `MEMORY-REBUILD-OPERATIONS.md`, `VERIFICATION-REPORT.md`). They are the community guides, re-based on 5.0.x as the previous community release; the report inside the package refers to the published `SHA256SUMS.txt` for the tarball's own bytes and hash.
- Fix the three panel threshold hints in `client.js` that still said "(hybrid 0.90)" and "(cosine)"; the cue hint now points at `cueHybridWeight`. No other code changed: `src/` is byte-identical to 5.1.10.
- Validation in the real DSH Electron Node environment (ASAR enabled): `npm run check` PASS, `check:citation` PASS, citation suite **210/210 PASS**, serial full suite **232/232 PASS**; the release test now pins the bundled guides and the corrected hints.

# Release notes — 5.1.10

## Restored the `./memory/pre-turn` export

- 5.1.9 removed the public export `./memory/pre-turn` together with its only dependency `src/memory/load-gate.mjs`. An independent review flagged it as the only public-interface change in the cleanup line: the module is unreachable from runtime entries and has no known consumer, but a published subpath is a promise. Both files are restored byte-identical to their 5.1.8 content (SHA-256 `fec279e614f9ace318a4ea55ffed4276e99679cef78035d0b83396f64d0253cd` and `2055b37b92ea957eab1dc62ac5ac6a823d29225973c41ab9fd540e0de12eaf97`), the export is back at its original position in `package.json`, and the `check` script lists the module again. The cleanup line now has no public-interface change; the two files join the sixteen other exported-but-unreachable modules that remain for a separate compatibility decision.
- Nothing else changes: 199 modules, the same 180 runtime-reachable modules as 5.1.9, the mood runtime path stays removed, no configuration or data change.
- Validation in the real DSH Electron Node environment (ASAR enabled): `npm run check` PASS, `check:citation` PASS, citation suite **210/210 PASS**, serial full suite **232/232 PASS**; `import('./src/memory/pre-turn.mjs')` loads in that environment and exports `PreTurnController`.

# Release notes — 5.1.9

## Dead-code cleanup; no change to the memory chain

- Removed 37 modules that were unreachable from every runtime entry (`src/index.mjs`, `client.js`, and the tool and engine entries declared in `cordis.patch.yml`) and had no public export: the facets embedding, MLP, online and panel experiments; the superseded `fullseed` seed, index, increment and read-raw-chunk path; early memory experiment modules; the superseded `turn-ping` index, adapter, manifest, provider and shadow path together with its retired backfill and coverage helpers; the legacy cue audit; and the peer pair. One of them, `src/memory/load-gate.mjs`, was removed together with its only importer `src/memory/pre-turn.mjs` and that module's `./memory/pre-turn` export — the single public-interface change. The remaining exported experimental modules and the default-off ABCK, extraction and B+C branches are unchanged. `src/facets/worker.mjs` is kept deliberately because the still-exported `./facets/service` references it.
- Removed the mood runtime path (`src/mood.mjs`, the engine's `scanMood`, and the pre-step mood block). That block had already stopped broadcasting: its announce branch was empty and it only appended bookkeeping records to `mood.jsonl`, `mood-scan-state.json`, and `mood-last-inject.json`, which nothing in the package or in co-installed plugins read. Existing `~/.dsh/continuity/mood*` data files are left untouched; the engine simply stops appending.
- Removed the unused `lastUserText` import from `src/index.mjs`. Pruned `package.json` scripts whose targets do not exist in this package: sixteen `test:*` entries pointing at absent test files, and the commands in `check`, `check:backfill`, and `check:coverage` that referenced absent `bin/` scripts or removed modules. `check` is runnable again.
- Reachability was audited with the 5.1.7 method, re-validated against that audit's results before applying anything: 236 modules with 181 reachable and 55 unreachable before cleanup; 197 modules with 180 reachable after, the only unreachable module without an export being the deliberately kept `src/facets/worker.mjs`. Sixteen exported modules remain unreachable from runtime entries and are left for a separate compatibility decision, as are the 28 modules exclusive to the default-off branches.
- Validation in the real DSH Electron Node environment (ASAR enabled) on the cleaned package: `npm run check` PASS, `check:citation` PASS, citation suite **210/210 PASS**, serial full suite **232/232 PASS**. No test imported a removed module, so the suite counts are unchanged from 5.1.8.

# Release notes — 5.1.8

## Effective hybrid recall and threshold-aware four-slot presentation

- Default manual Recall and automatic Cue to equal-weight hybrid ranking (`0.5` cosine + `0.5` lexical evidence), with `topicWeight = 0.35`. Explicit live `rankBy`, `hybridWeight`, and Cue values must be migrated during installation; changing package defaults alone cannot override an existing configuration file.
- Repair the v3 Fact lexical channel by resolving Topic text through `topicKey`; the previous `unit.topicText` lookup produced an empty Topic BM25 index for v3 Facts. Chinese tokenization now respects spaces, digits, and punctuation boundaries, and concrete/unknown layer quantities share normalized terms without duplicate tokens.
- Apply Recall τ only to the best candidate. Once it is usable, present the top two plus earliest/latest identities in the inclusive `[best − 0.04, best]` band; zero-score and out-of-band candidates never backfill empty slots.
- `memory_recall` help now requires the complete original sentence rather than isolated keywords. Frozen live-state verification covers nine short and long queries: all use hybrid, the formerly missed floor-40 death Fact is displayed by all five tower queries, and `记忆 重建` no longer returns `no-selection`.
- This is a query-side release. It does not change the v31 generation prompt and does not require a rebuild. A rebuild completed after the frozen state's checkpoint cannot appear in that snapshot until a later incremental fold incorporates it.
- Validation in the real DSH Electron Node environment (ASAR enabled): protected-head **6/6 PASS**, citation suite **210/210 PASS**, serial full suite **232/232 PASS**, and `check:citation` PASS. Frozen-state hybrid verification: **9/9 queries completed**, report SHA-256 `0d9d1e621ededfdec26bc821cd911b8ad1ec9cb986602ba2d986f003a4066f5c`.

# Release notes — 5.1.7

## Facts structure retry and budget-review fallback

- The `01-facts` stage now uses stage-local retry feedback: a malformed Facts response is retried with the prior validation error and prior output, plus a multiline `[Facts]` / `[Fact 1]` / `[Fact 2]` / `[Fact N]` example while preserving every fact's meaning and count. Unparseable prose is never accepted as valid Fact data.
- `01r-budget-review` gets a bounded retry with JSON-only feedback. Review may merge facts under the original rules but every reviewed id must belong to the candidate set; invented ids are rejected. If both review attempts are malformed, the fold keeps the original complete Facts, records `factBudgetReview.reviewInvalid` with `attempts = 1 + actual review calls`, and adds the `fact-budget-review-invalid` review warning instead of failing or dropping facts.
- A first over-limit Topic assignment is retried with the exact `Topics limit: N > limit` error, the complete prior invalid output, and an instruction to merge within the limit without losing, duplicating, or inventing Facts. If the second valid assignment still exceeds the limit, every Topic and Fact is preserved and the fold finishes `complete-with-review` with `topic-budget-exceeded`. Structural errors remain retryable; the v31 generation prompt is unchanged.
- Commit atomicity: rebuild validates every generated fold in memory first and then calls `replaceCitationFoldProjections` once, which sorts, validates, and performs a single atomic state write. A failure on a later fold leaves the old state byte-identical; no per-fold live writes during the generation loop.
- Audit of Host stages: `03-topic-update` keeps its existing missing-field fallback and gets no new hard failure.
- All citation-local JSON and snapshot replacements now share one atomic-file implementation: state, forgotten journal and rollback snapshots, rebuild jobs and staging, Topic bundles, settings, and v1→v2 migration. Windows `EPERM`/`EBUSY` renames retry up to five times with 10–40 ms increasing delays; other errors throw immediately, persistent failures leave old files untouched, and temporary files are cleaned up.
- Regression includes the real prose Facts response from the failed 5.1.6 job, a malformed budget-review case that preserves 18 original Facts, an invented-id review case, and a second-invalid-fold state-unchanged case. Topic coverage includes 6→5 correction with exact retry evidence and persistent 7→7 preservation with all 11 Facts. Atomic-write coverage includes transient and persistent state failures plus the previously uncovered forgotten-journal transient `EPERM` path.
- Validation after the shared atomic-file and Topic-retry fixes: citation suite **207/207 PASS**, serial full suite **229/229 PASS**, concurrent full suite **229/229 PASS**, targeted store/forget/rebuild/migration suite **67/67 PASS**, and `check:citation` PASS. Serial execution is not claimed as the fix.

# Release notes — 5.1.6

## Topic budget is a review target, not a parse failure

- Stop treating `assignments.length > topicLimit` as invalid. The parser now preserves every returned Topic and Fact, records `topicBudgetReview` (`exceeded`, `attempts`, `initialCount`, `finalCount`), adds the `topic-budget-exceeded` review reason, and still completes with review.
- Quantity over budget no longer triggers an assignment retry or fails the fold. Structural errors remain fail-closed/retryable: missing fields, invalid extends, lost/duplicate/unknown Facts still go through the existing bounded retry with stage-local feedback.
- Use the real 11-Fact / 6-Topic response as a regression fixture: one assignment call, all six Topics retained, all eleven Facts covered exactly once, no assignment failure, and `topic-budget-exceeded` in the review. A persistent seven-Topic case also completes with review rather than failing.
- Validation: citation suite **201/201 PASS**, full suite **223/223 PASS**, `check:citation` PASS.

# Release notes — 5.1.5

## Four-slot recall presentation

- Extend temporal selection from three to four slots: the two highest-scoring hits always come first, followed by the earliest and latest identities inside the inclusive `[best − 0.04, best]` band. Duplicate Fact unitIds or Topic topicKeys collapse; missing or duplicate early/late slots are not backfilled with weaker candidates.
- Keep the 48-candidate pool, Recall τ `0.55`, the `0.04` band, and Fact/Topic/cue parity unchanged. `citationExpand` still expands one or three ranked Fact candidates before presentation; it is not the number of displayed hits.
- Update `memory_recall` help, README, and the release regression that pins the help text. Add four-slot coverage for top-two retention, early/late ordering, identity deduplication, forgotten filtering, no low-score backfill, Topic and Fact routes, and cue packaging.
- Validation: citation suite **199/199 PASS**, full suite **221/221 PASS**, `check:citation` PASS. This is a presentation-only release; no memory-generation, forgetting/restoration, storage, or live-state migration is implied.

# Release notes — 5.1.4

## Co-located tool help, dynamic catalog, and measured recall presentation

- Give every registered Continuity tool one Chinese `HELP` text in its own implementation module. The standardized Host description, `action="help"` response, and panel catalog all use that same text; help returns before resolving session, rebuild, provider, embedder, or storage dependencies and performs no writes.
- Preserve normal operation requirements in tool schemas. Tools with several operation shapes use complete, mutually exclusive `oneOf` object branches supported by the real Host rather than deleting required fields or using unsupported `anyOf`; every tool named by the short citation footer supports `action="help"`.
- Replace the handwritten panel tool-name allowlist and `TOOL_NOTES` whiteboard with dynamic enumeration of actual observed Host schemas. Parameter names come from each schema, with description-only fallback when the Host drops custom `help`; no observation means an intentionally empty catalog instead of stale placeholders.
- Add real `performance.now()` elapsed time to citation recall and cue presentation and decision audit. Hit and no-hit output now use the same header; missing timing is reported as unrecorded rather than fabricated as zero.
- Replace the long citation Tools tutorial with a compact index for `memory_rebuild`, `memory_recall`, `memory_related`, `read_seq_range`, `memory_correction`, `memory_forget`, and `memory_restore`, directing callers to `action="help"` for authoritative instructions. Memory generation, retrieval ranking, forgetting/restoration semantics, and live defaults are unchanged; no rebuild is required for this read-side release.

# Release notes — 5.1.3

## Two-stage forgotten-memory search and restore

- Add `memory_restore({ action: "search", query })`. The program ranks currently restorable soft-forgotten Facts and Topics with BM25 over their resolved projection text and returns only the highest-scoring candidate, not the whole `forgotten.json` pool. A wrong candidate is rejected by refining the query; search does not call the embedder or mutate state.
- Add `memory_restore({ action: "restore", forgottenId })` only after the caller confirms the returned candidate. Fact restore revives that Fact and its parent Topic. Topic restore revives the Topic and every member Fact, including members explicitly forgotten before a later Topic cascade.
- Restore preserves projection text and raw history, sets every restored target to `forgotten: false`, recomputes and validates its vector, refreshes active counts, and invalidates affected Topic bundles only after state commit. No rebuild is required for the restoration itself.
- Remove every journal record matching each restored intention from `memory-forgotten/v2`; do not append a restore tombstone. Resolved content-derived ids are mapped back to their original journal identities before removal, and stale candidates fail closed. Later rebuilds therefore do not map removed intentions.
- Search skips legacy physical-deletion records and intentions with no currently forgotten projection equivalent. Embedder, identity, or state-commit failures preserve the prior state and journal; post-commit bundle invalidation follows the same transaction boundary as forgetting.
- Add the tool to both Continuity presets, runtime/registry dispatch, panel “工具汇总”, shared retrieval guidance, API notes, and operating rules. Validation uses isolated synthetic homes and includes Fact/parent restore, Topic/member restore, id-changing rebuilds, restore→rebuild, restore→forget, rollback, and tool-schema coverage; no live restore, forget, correction, rebuild, or probe is performed by development tests.
- Real-Host hardening: when a forgotten Topic has a valid new equivalent, redundant mappings from its cascade Facts to merged members of that same new Topic are absorbed by the Topic cascade instead of being rejected as independent identity conflicts. Moved-elsewhere links remain intact, and many-to-one mappings between independent explicit Facts still fail closed. Rebuild acceptance permits the Host to change member counts by merging or splitting Facts.

# Release notes — 5.1.2

## Soft forgetting, Topic cascades, and post-generation mapping

- Split responsibilities: `memory_correction` now only corrects one active Fact and requires `unitId`, full replacement `text`, and evidence `turnIds`. Its former `action: delete` is removed; `memory_forget` is the explicit forgetting tool.
- Add `memory_forget({ targetType: "fact", unitId })` and `memory_forget({ targetType: "topic", topicKey })`, with optional `expectedFoldId`. Targets retain projection text but become `forgotten: true` with `vector: null`; raw history is unchanged. Fact operations never call the embedder, and a Topic left without active Facts is soft-forgotten automatically.
- Topic forgetting cascades to all member Facts. `explicit`, `topic-cascade`, and `no-active-facts` provenance is retained, including `cascadeFromTopicKey`, so a future restore can avoid reviving Facts explicitly forgotten before the cascade. Restore is not implicitly performed by correction or forgetting.
- Filter forgotten identities from cosine, BM25, hybrid, cue, recall, Topic member presentation, bundles, related auxiliary queries, and previous-Topic context for later folds. Raw natural turns remain readable through `read_seq_range`; this is not privacy erasure.
- Replace generation-time semantic exclusions with normal generation followed by one fold-local Host mapping call only when forgotten records exist. Strict JSON rows use `newUnitId` or `newTopicKey`, `matchedForgottenId`, and `forgotten: true`. Program-side validation and cascade rules run before new vectors or final state writes; invalid JSON, unknown/mismatched ids, duplicate target claims, multiple targets for one forgotten identity, or `unresolved` entries fail the fold without activating it. Mapping budgets scale with entry count up to 8192 tokens, with success/failure attempt evidence.
- Upgrade the operation journal to `memory-forgotten/v2`. Soft-forget records store identity and provenance without duplicating sensitive text; rebuild hydrates text from the previous projection or its persisted `forgottenMappings` when content-derived ids changed, only in memory. A fold-local `forgottenTexts[forgottenId]` snapshot preserves the last hydrated source text for legitimate empty or partial mappings whose old target disappeared, preventing the following rebuild from failing closed merely because no current target exists. Successive wording changes therefore do not strand the original journal identity. Legacy v1 physical-deletion records remain readable as audit/mapping input but do not make physically deleted Facts restorable.
- Review hardening: an already-forgotten explicit Topic is never relabelled `no-active-facts` by a later member operation; repeated forgets report unchanged state without deleting caches; bundle invalidation occurs only after state commit; persisted running/cancelling jobs without an in-memory execution body become `interrupted` instead of blocking correction/forget forever; recall and related defensively exclude members of a forgotten Topic even in inconsistent imported state.
- Validation uses isolated synthetic homes only. The citation suite covers Fact/Topic forgetting, mixed explicit/cascade provenance, all retrieval rankings, related filtering, state/journal/bundle transaction rollback, stale-job recovery, repeated-operation idempotence, successive id-changing rebuilds with successful, empty, and partial mappings, tool dispatch, Topic rebuild cascades, production post-generation mapping, fail-closed invalid/ambiguous mapping, and legacy journal reads. No live delete, probe, rebuild, or state write is performed by development tests.
- Semantic boundary: forgetting a Fact does not automatically rewrite a surviving parent Topic summary. If that summary independently contains the same unwanted meaning, Topic-level forgetting or a separate reviewed correction is required; Host semantic mapping is not an absolute guarantee.

# Release notes — 5.1.1

## Explicit Fact deletion and semantic forgotten exclusions

- Extend `memory_correction` with `action: correct | delete`. Existing calls remain `correct` by default and still require full replacement text. Delete requires the complete `bu-*` id and previously read raw `turnIds`, and rejects `text`.
- Delete the current Fact and its vector without calling the embedder. Remove only Topics with zero remaining Facts; preserve surviving Topic text/vectors, raw history, fold coordinates, and checkpoints. Invalidate affected Topic bundles and rebuild BM25 on the next read.
- Persist deleted Fact text and automatically emptied Topic text in the session-local `forgotten.json`. Writes share the citation state lock, with ordinary-failure rollback when the Fact remains present. The file intentionally retains deleted text even though active-state Fact versions are not retained.
- Production rebuild and probe pass forgotten records only to their matching fold as data-only semantic exclusions across Facts extraction, Topic assignment, and Topic update. Hashes are used only for integrity, record deduplication, and cache isolation—not semantic equality.
- Include the forgotten digest in the fold cache key only when entries exist, preserving legacy cache identity otherwise. Record exclusion ids/digests in attempts and fold evidence.
- Permit the explicit `(none after forgotten exclusions)` result only through the narrow forgotten-empty path. Keep a reviewed empty fold, skip Host Topic stages and all vector work, and retain `forgotten-empty-fold` evidence. Ordinary empty output remains invalid.
- Document the boundary: raw history, backups, and logs are unchanged; Host semantic exclusion is advisory and recreation remains possible. No real deletion acceptance is claimed.
- Validation: citation suite **175/175 PASS**, full suite **193/193 PASS**, and `check:citation` PASS. Eight dedicated deletion/forgotten tests cover transactions, empty Topics/folds, tool compatibility, runtime dispatch, production rebuild stages, cache identity, and fold isolation.

# Release notes — 5.1.0

## Formal Topic / Fact release

- Guard early carrier, history-map, and onboarding injections until the first **surface** event is a `system/message`. Structural events such as `step/start` are allowed before it. Missing protected heads now skip and retry instead of risking an unrestorable session; the real user and Host are not gated.
- Automatically enroll the current session when the Host switch endpoint selects Continuity: atomically merge its id into both local overlays, update live allowlists, preserve all other settings, and roll back the first write if the second fails. Empty initial allowlists are supported; disabled/missing overlays and `autoEnroll: false` remain off. Already-started sessions whose current preset is Continuity skip Host reselection, avoiding `This session has already started`; repeat selection returns `already-authorized` without rewriting either overlay. This is per-session enablement, not cross-session memory sharing.
- Promote the validated `5.1.0-shadow.44.9` candidate to formal package identity `@theseus-whale/dsh-continuity@5.1.0`, tarball `theseus-whale-dsh-continuity-5.1.0.tgz`. Keep `citationShadow`, `citation-shadow`, and related log fields as compatibility names.
- Current memory is `citation-shadow/v2`: completed-fold raw natural turns → Facts with validated references → Topic assignment/update → separate local-BGE Fact and Topic vectors → recall → raw-turn related → exact seq readback. Production generation remains `citation-fold-shadow-v28-topic-steps`.
- Rewrite README, installation, portability, and rebuild guidance for the current Topic / Fact chain, one-time 5.0.x format rebuild, record-only/live boundary, current tool arguments, cancellation/interruption handling, and independent structural versus content-quality acceptance. Remove the obsolete CLI/A/C/K rebuild procedure.
- Clarify that citation rebuild does not activate or replace the legacy fullseed base, but does write and enable the independent `citation-shadow/state.json` after complete validation for citation recall and cue.
- Update recall schema and Chinese panel guidance for Topic / Fact presentation and best-first temporal selection; update related guidance for raw natural turns with citation `before` / `after` and legacy-only chunk/window compatibility. Add read-only `session_log` to the panel catalog without making it part of the memory chain.
- Formal-source validation: citation suite **167/167 PASS**, full suite **185/185 PASS**, and `check:citation` PASS. Package, manifest, unpack, isolation-smoke, and archive hashes are recorded in the accompanying formal release verification report.
- Known quality boundary: package integrity, structural acceptance, retrieval functionality, and answer/injection quality are separate gates. Earlier frozen-sample results and correction experiments do not prove universal retrieval quality.

The entries below are historical development notes. Where their experimental shadow semantics, tool arguments, thresholds, activation wording, or test counts differ from this formal 5.1.0 summary and the current README/INSTALL documents, the formal summary and current documents govern.

# Release notes — 5.1.0-shadow.44.9

## Best-first temporal hits and wrong-hit correction guidance

- Display the global best-scoring hit first, then the earliest and latest hits inside the inclusive `[best − 0.04, best]` score band. The existing τ and 48-candidate pool remain unchanged; identity duplicates collapse without backfilling weaker hits.
- Apply the same ordering to Fact and Topic presentations, keeping cue's scoring candidate aligned with its first displayed hit.
- Append shared Tools guidance to citation recall and cue: semantic recall, raw-turn neighbors, exact raw readback, and directional wrong-hit correction. The correction instructions preserve approximate Fact meaning and length while reducing wording similarity to the triggering user/recall query.
- Document the ordering and correction direction in the Continuity panel's “工具汇总”. Citation tests: 151/151; full suite: 169/169.

# Release notes — 5.1.0-shadow.44.8.1

## Preserve observed schemas in the panel tool catalog

- Merge live tool details into predeclared panel entries instead of letting the placeholder name suppress the observed description and parameter schema. The Chinese “工具汇总” notes remain unchanged.
- Add a runtime regression for `memory_correction` covering description, parameters, and visible-session aggregation. Citation tests: 151/151; full suite: 169/169.

# Release notes — 5.1.0-shadow.44.8

## Explicit single-Fact memory correction

- Add preset-scoped `memory_correction` for one complete `bu-*` Fact id, full replacement text, and raw natural `turnIds` read inside that Fact's fold. Topic identity, raw history, source provenance hashes, and Fact counts remain unchanged; no old Fact text versions are retained.
- Store declared and program-aligned references separately, recompute and validate the Fact vector, invalidate the corresponding Topic bundle, and let the next recall rebuild BM25 from the corrected state. Reference disagreement is explicit review evidence.
- Serialize correction with the citation state lock, reject writes while a rebuild is queued/running/cancelling, coordinate rebuild launch with the same lock, and verify the atomic readback. Invalid targets, evidence, vectors, and immutable-field tampering leave the original state untouched.
- Add the tool and its Chinese usage/parameter notes to the Continuity panel's “工具汇总”. Citation tests: 151/151; full suite: 169/169.

# Release notes — 5.1.0-shadow.44.7

## Independent memory threshold controls

- Add slider + numeric-input controls for Recall τ, Cue τ, and Cue δ. Manual recall and automatic cue injection retain separate scoring paths and thresholds; Cue's internal 0.55 presentation prefilter remains fixed.
- Save only the three corresponding local-overlay fields with atomic JSON replacement, preserve all other configuration and calibration status, and apply the update to the mounted runtime without another restart.
- Reject unknown, non-numeric, non-finite, or out-of-range fields. The panel reports persistence/runtime errors and never writes raw history or starts provider/rebuild work.

# Release notes — 5.1.0-shadow.44.6.3

## Apply Topic identity during duplicate checks

- `recent-duplicate` now tests `candidate.topicKey ?? candidate.unitId`, matching the identity collected by `recentCitationUnitIds`; Topic hits cannot bypass deduplication when `unitId` is null.
- Add a regression that records a Topic decision and proves the next identical hit is rejected by `topicKey`.

# Release notes — 5.1.0-shadow.44.6.2

## Keep Topic and Fact identities distinct

- Topic-matched cue candidates now use `unitId: null`; only Fact-matched candidates retain a Fact `unitId`. `topicKey` remains the Topic identity.
- Recent-duplicate suppression uses `topicKey` first, so Topic injections remain deduplicated even without a Fact unit id.

# Release notes — 5.1.0-shadow.44.6.1

## Expose topicKey in recall and cue

- Topic and Fact presentations now include `TopicKey` so callers can verify identity without opening state or a bundle.
- cue candidates expose `topicKey` explicitly alongside the existing Fact `unitId`, `topicText`, and `topicHeader`; no state migration is required.

# Release notes — 5.1.0-shadow.44.6

## citation-shadow/v2: Topic storage and deterministic migration

- Upgrade the persisted shadow envelope to `citation-shadow/v2` with `topics`, `topicKey`, and `topicSlot`; legacy v1 is normalized at read time without changing Facts, references, vectors, or raw history.
- recall, cue, related and topic bundles use Topic identifiers and match kinds throughout; Topic bundles use `topic-bundle/v2`.
- Add an atomic migration utility that verifies the source payload hash, writes a byte-identical backup, validates all normalized folds and invariants, then renames the v2 state into place. Failed validation leaves the original state untouched and never calls a Host.
- Add migration and recall regression coverage, including idempotent repeat runs and source-hash failure preservation.

# Release notes — 5.1.0-shadow.44.5.1

## Report the actual Topic count

- Probe and projection statistics now report the number of materialized Topics instead of the legacy disabled topic-block count of zero; the storage-only `projection.topics=[]` compatibility gate is unchanged.

# Release notes — 5.1.0-shadow.44.5

## Materialize Topic instead of Background

- Convert the three-step generator's final compaction and probe output from `[Background N]` to `[Topic N]`; the internal citation-unit/v3 `backgrounds` field remains only a storage compatibility detail.
- Teach the fold observer to consume materialized Topic summaries by normalizing them only at the parser boundary, then computing Fact and Topic vectors normally.
- Add regression coverage proving that generated text and re-consumed summaries both use Topic without losing projections.

# Release notes — 5.1.0-shadow.44.4

## Topic bundle threshold and cue metadata

- Limit inline Topic-plus-Facts presentation to 1500 characters by default; longer Topics now return their full member Facts through the deterministic JSON bundle instead of remaining inline.
- cue decisions expose `matchKind: topic | fact` and populate `topicText` and `topicHeader` consistently with the displayed parent Topic.

# Release notes — 5.1.0-shadow.44.3

## Topic-native recall, cue and related presentation

- Incremental fold observers now compute and validate vectors for both Facts and Topics; a new Topic cannot silently disappear from retrieval candidates.
- recall and cue share one presentation builder. Topic hits show `[Topic Match]` and either all member Facts or a deterministic JSON bundle path; Fact hits show their parent Topic and retain legacy topic headers.
- Candidate admission uses `score >= 0.55`, then a pool of 48. Display selection is earliest / highest / latest with identity deduplication and no backfill; at most 3 hits are shown.
- related ranks raw turns using raw, Fact and Topic channels with RRF, then applies a 30% shared-Fact and 15% shared-Topic relation bonus while preserving chronological navigation.
- No generation prompt, citation-unit/v3 storage schema, raw history or full rebuild is changed. Existing full rebuild state remains usable.

# Release notes — 5.1.0-shadow.44.2

## Accept structured budget-review Facts

- Accept a JSON array in `01r-budget-review` only when every row has `id`, `status: PASS`, and non-empty `evidence`; use `evidence` as the reviewed Fact text and preserve numeric order. Other statuses and malformed rows remain invalid.
- Keep the prompt and `citation-fold-shadow-v28-topic-steps` unchanged so the same v28 job can resume with its existing staging.

# Release notes — 5.1.0-shadow.44.1

## Accept Markdown Facts lists

- Accept `- `, `* `, or `+ ` Fact rows only inside an explicit `[Facts]` section, assigning stable sequential ids. Unsectioned Markdown lists remain invalid.
- Keep the three-step prompt and `citation-fold-shadow-v28-topic-steps` unchanged so the interrupted v28 job can resume after the parser-only fix.

# Release notes — 5.1.0-shadow.44

## Three-step Topic generation with soft Facts budget

- Replace the production fold generator with `01 Facts → 02 Topic Assignment → 03 Topic Update`; normal folds use three Host calls and retain bounded structural retries.
- Use logarithmic caps: `B_F(N)=round(4+2.4 ln N)` and `B_T(N)=round(1+1.5 ln N)`; zero raw turns yields zero. Facts overage triggers one budget review, and a second overage is accepted with `fact-budget-exceeded` review evidence instead of failing the rebuild.
- Assemble the three-step result into the existing citation-unit/v3 Background/Facts projection, then reuse alignment-v2, vector persistence, staging, resume, verification and atomic shadow activation. No correction tool or experimental declared-reference path is enabled.
- Production rebuild and incremental citation folds default to `citation-fold-shadow-v28-topic-steps`. The legacy generator remains available only as an explicit compatibility option for older fixtures.

# Release notes — 5.1.0-shadow.43

## Fact identity is content-based, not punctuation-based

- Allow one Fact line to contain complementary sentences, such as a stopgap procedure followed by its limitation. Splitting on every full stop would detach that meaning.
- Preserve complete-sentence termination checks and all coordinate validation. The actual failed fold 9b320199 line is now a regression fixture.
- Guidelines v27 and alignment-v2 remain unchanged; this is a parser fix discovered by the final rebuild.

# Release notes — 5.1.0-shadow.42

## Best measured Guidelines become the production prompt

- Adopt prompt v27 from the frozen ten-fold laboratory's v2 candidate, the only reviewed round to satisfy all 20 target mappings.
- Use a concise positive `[Guidelines]` section without examples, prohibition-heavy wording, or an `[Output]` marker that could be echoed as content.
- Preserve isolated probe options and all existing parser/alignment behavior. The final rebuild still requires fresh target acceptance; the laboratory result is not treated as a guarantee.

# Release notes — 5.1.0-shadow.41

## Isolated guideline laboratory

- `memory_rebuild(action=probe)` optionally accepts `foldId`, `snapshotPath`, and `promptOverride` for a single-fold, read-only experiment.
- Snapshot probes use the saved sourceView/turnDocs without reading the current session, and never write citation state or activate a live index.
- Existing probe/start/resume behavior and production prompts remain unchanged when the optional fields are omitted.

# Release notes — 5.1.0-shadow.40

## Keep searchable claims out of Background

- Prompt v26 limits Current to phase/state and forbids placing new insights, root causes, conclusions, parameters or discoveries only in Activity/Current/Next.
- Every independently retrievable claim must enter `[Facts]`; the fish-fold real rebuild showed why the earlier `Current: 新形成的关键认识` wording was counterproductive.
- No wire marker, parser, retrieval, threshold, or active-recall changes are intended.

# Release notes — 5.1.0-shadow.39

## Facts include progress, not only conclusions

- Replace the sole Host fact-section marker with `[Facts]`; both `[Conclusion]` and the former Chinese markers fail as legacy formats.
- Prompt v25 explicitly preserves facts, progress, conclusions, decisions, failure causes, blockers and pending work. Unfinished and observed-only findings must not be omitted merely because no final conclusion exists.
- Add a regression fixture from the real fish-style fold that shadow.37 generated without its prior causal finding. The fixture must pass before any real rebuild.
- No retrieval, cue threshold, or active-recall path changes are intended.

# Release notes — 5.1.0-shadow.38

## Citation-only active recall

- When citation shadow is available, `memory_recall` returns citation results only and never invokes legacy `beforeAnswer`; this removes the previous dual-path output.
- Citation errors are returned explicitly and never hidden by a legacy fallback. Legacy remains only when citation runtime/state is absent.
- Legacy cursor input is rejected explicitly in citation mode. Citation `beforeSeq` and `citationExpand` remain supported.
- Read-side only: no Host prompt, stored projection, calibration, or rebuild change.

# Release notes — 5.1.0-shadow.37

## Single ASCII structural format

- Use only `[Background N]`, `[Conclusion]`, and `Activity / Current / Next` for newly generated Host summaries. The former Chinese markers fail with `legacy-format-forbidden`; there is no dual-format parser.
- Materialize the same English structure after mechanical coordinate alignment, and use English labels in retry guidance and previous-background context.
- Inject automatic recall with the plain instruction outside `[Candidate 1]`, one `- Evidence:` line per reference, and a compact `Tools:` footer naming `memory_recall`, `memory_related`, and `read_seq_range`.
- Prompt version is `citation-fold-shadow-v24`. A fresh full C0 rebuild is required to replace the stored Chinese-format summaries; no threshold or retrieval changes are intended.

# Release notes — 5.1.0-shadow.36

## Concise automatic-cue guidance

- Shorten the injected explanation: the system retrieved automatically and the candidate is a locator, not a current fact.
- State the follow-up tool division directly: `memory_recall` for semantic retrieval, `memory_related` for turn neighbors, and `read_seq_range` for seq-based raw evidence; conflicts resolve against raw evidence.
- Retrieval, calibration, session allowlists and injection control flow are unchanged. No rebuild is required.

# Release notes — 5.1.0-shadow.35

## Explicit opt-in citation automatic cue

- Preserve record-only as the default. Actual pre-step delivery requires `citationShadow.cueMode = live`, a matching `liveSessionIds` entry, `boundaries.allowLiveInjection = true`, ready calibration, score/margin acceptance and duplicate suppression.
- Append an accepted historical candidate as `source.kind = memory-cue`; retire it on the next real user input and keep it across tool follow-ups. A citation-live session never falls through to legacy automatic recall on either a hit or a miss.
- Log `wouldInject`, `injected` and `injectionMode` independently. Hook diagnostics do not claim coverage of the downstream provider request.
- Score background matches from the ranked background rather than an undefined member-unit score. Static citation validation covers 104 tests; real Host delivery remains a separate acceptance step.

# Release notes — 5.1.0-shadow.5

## Guided retries for genuine Host citation mistakes

- Keep strict coordinate validation: do not auto-correct an unknown turn or chunk and do not accept partial output. Retry feedback now includes the previous failure and up to 20 structured citation errors, while requiring a fresh complete summary.
- Strengthen the citation prompt: copy `turnId` verbatim from the actual source block instead of deriving it from seq; do not add chunk selectors unless a split source block explicitly supplies both values.
- Raise the default bounded rebuild budget from two to three Host attempts per fold. Existing clean staged folds remain reusable and failed folds still write all attempt evidence.
- Real shadow.4 evidence: ten clean folds completed with 228 units, then a fold produced three `unknown-chunk` errors and, on an unguided retry, one `unknown-turn`; the job failed closed without live activation.

# Release notes — 5.1.0-shadow.4

## Real-rebuild citation compatibility and fail-closed staging

- Accept the Host's singleton `[seq N｜…]` notation by normalizing it to `seqStart = seqEnd = N`, and accept `chunkIndex` together with `chunk` in either order when both selectors identify the same source chunk.
- Reject and retry every response containing any invalid citation, even when other units are valid. A partial success is never staged or counted as a completed fold; probe applies the same validity rule.
- Preserve the last precise failure in `status.failure`, and rewind `resume` to the earliest staged fold with rejected units. Existing clean folds remain reusable.
- Replay of all three real Host failure/partial summaries now produces 36, 9 and 8 valid units with zero parse errors. Citation recall, record-only cue boundaries and existing raw/fullseed data are unchanged.

# Release notes — 5.1.0-shadow.3

## Rebuild format-failure recovery

- Retry non-empty but structurally invalid citation summaries within the existing bounded `maxAttempts` budget instead of failing the whole job after the first malformed response.
- Persist each attempt's summary text, finish reason, usage and citation diagnostics under the rebuild job, and expose the failed fold and attempt metadata through `status`.
- Keep fail-closed behavior after the final attempt: incomplete or invalid folds never enter the verified shadow, while previously staged folds remain reusable by `resume`.
- Discovered by the first real 132-fold rebuild: fold 1 completed with 23 units, then fold 2 stopped the job with `no valid citation units`; no live activation occurred.

# Release notes — 5.1.0-shadow.2

## 5.0.11 cue parity

- Quiet automatic recall now evaluates ordinary user content by relevance even without explicit retrospective wording. Empty input, tool follow-ups, `off`, `legacy` and manual recall retain their existing control flow.
- Ordinary content uses `autoRecall.contentTau`, inheriting `autoRecall.tau` by default, and is capped by `autoRecall.maxContentHits` (default `1`) after relevance, history and novelty processing.
- Cue decisions record `memoryIntent`, allowing explicit-recall and ordinary-content triggers to be audited separately.
- Automatic cue and manual recall share the concise `memory_recall` / `memory_related` / seq-readback guide introduced in 5.0.11.
- Citation-shadow generation, citation-only observation and its non-injecting boundary are unchanged. These cue changes alone require no rebuild; enabling citation format still requires its separate explicit rebuild.

# Release notes — 5.1.0-shadow.1

## Probe-discovered output integrity fix

- Give citation-fold rebuilds an independent 4096-token default output budget instead of reusing the per-turn 800-token cap; `citationShadow.maxTokens` can override it locally.
- Preserve provider finish reasons and fail probe/rebuild on length truncation or unclosed references. Partial output is never staged as a valid citation shadow.
- Expose incomplete-reference and unreferenced-block diagnostics in `probe`; ordinary per-turn summary generation keeps its existing 800-token default.
- Real `5.1.0-shadow.0` probe evidence: Host generation succeeded with `writes: 0`, but output stopped at 800 tokens in an unclosed reference; that result is rejected rather than counted as clean acceptance.

# Release notes — 5.1.0-shadow.0

## Citation-fold shadow experiment

- Add an independent `citation-shadow/v1` projection of citation-style fold summaries. Atomic conclusion sentences may carry multiple validated seq/turn references while sharing one embedding; raw tails, inherited references and split chunks are supported.
- `memory_rebuild` can explicitly rebuild this format from complete raw fold inputs with probe, background start, status, cancel and resume. It never treats mixed old summaries as the source of truth and never activates the citation result as live. Enabling the format for real use requires one full rebuild, not recurring maintenance.
- `memory_recall` keeps five scored citation candidates and expands one or three atomic sentences. Citation cue records decisions only and never injects context; no production threshold is claimed.
- Fold observation reuses an already returned Host summary with zero additional LLM calls. It does not modify the compaction prompt; summaries without citations are recorded as uncovered rather than regenerated.
- Public Host and engine configuration remain disabled. Local overlays and session allowlists are required for experiments. Raw history and existing live indexes are preserved.
- Offline validation: 24/24 citation tests, four real fold-range checks, and a 92-unit/137-reference snapshot replay pass. Real DSH installation, Host generation quality, production calibration and live acceptance remain unverified.

# Release notes — 5.0.10

## Ranked semantic neighbors with chronological anchor navigation

- `memory_related` accepts `turnId`, `seq`, `chunkId` or `chunkIndex` anchors and a signed `window` from -20 through -1 or 1 through 20. Positive windows search later chunks; negative windows search earlier chunks; zero is invalid.
- Return up to three `candidates`, sorted by cosine descending and ordinal distance ascending. Preserve `selected` as the strongest candidate with its full summary; other candidate entries contain only coordinates, cosine and ordinal distance, without repeated summaries or raw text.
- Return `nav: { prev, next }` for the resolved anchor alongside semantic candidates. Each direction contains coordinate-only `chunkId`, `turnId`, `chunkIndex`, `seqStart` and `seqEnd`, or `null` at a timeline boundary.
- Chronological `nav` answers what comes immediately before or after; ranked candidates answer what is semantically similar within the chosen window. Neither substitutes for the other. Split chunks sharing one seq remain distinguishable by chunk identity.
- Empty windows return `selected: null` and `candidates: []`. Tool guidance prefers `turnId` or `seq` for ordinary anchoring and reserves `chunkIndex` or `chunkId` for disambiguating split chunks.

## Duplicate active-chunk repair

- Collapse exact physical copies left by overlapping deltas before building the related-chunk timeline. A repeated `chunkId` with conflicting coordinates, summary hash or vector still fails explicitly instead of silently choosing one version.
- Fullseed unified-fold commits skip generated chunks already active with the same summary hash, append only genuinely new chunks, and reject conflicting content before writing or activating a delta.
- Existing indexes are read without mutation. Recall, recall pagination, chronological navigation, summaries, vectors and stored indexes otherwise remain unchanged; no `memory_rebuild` is required.

## 5.0.9 Compact chronological chunk navigation

- Add `prev` and `next` seq ranges to each fullseed HIT, pointing to adjacent readable chunks in the same active index snapshot rather than guessing `seq ± 1`.
- Show only existing directions and no neighbor summaries or raw text; a middle HIT uses one compact line such as `nav: prev 32910-32920 · next 32941-32948`.
- Automatic cue and manual `memory_recall` share the same fullseed rendering. Navigation respects the active cutoff and the caller's historical `beforeSeq` view.
- Add regression coverage for unsorted input, middle/first/last/single chunks, unavailable future chunks and bounded historical views.
- Display-only upgrade: summaries, vectors, chunk identities and stored indexes are unchanged; no `memory_rebuild` is required.

## 5.0.8 Actionable shared recall guidance

- Replace the passive clue warning with concise next-step guidance in both fullseed and legacy ping builders: read by `seq` for verification; use original wording and `beforeSeq` for earlier tracing; no hit does not prove absence.
- Automatic memory cue and manual `memory_recall` share the same note, with no additional footer or mandatory retrieval chain.
- Add regression coverage asserting identical guidance in both ping builders, automatic cue assembly and the manual recall tool response.
- Includes the 5.0.7 `beforeSeq` boundary repair. This display-only upgrade does not change summaries, vectors or indexes; no `memory_rebuild` is required.

## 5.0.7 Historical `beforeSeq` boundary repair

- Separate the active snapshot's availability cutoff from the historical `beforeSeq` content bound. Fullseed summaries keep their activation checkpoint while `beforeSeq` filters only `summary.seqEnd`.
- Fix old summaries disappearing when their fullseed activation checkpoint is later than the requested historical boundary, including ranges whose `seqEnd` is strictly before `beforeSeq`.
- Preserve cursor snapshot stability when `beforeSeq` and pagination are used together. Ordinary recall and automatic quiet cue behavior are unchanged.
- Add regression coverage for `beforeSeq=10500 / 10504 / 12000`, fullseed activation checkpoints and cursor pagination.
- This retrieval-only upgrade does not regenerate raw history, summaries, vectors or indexes; no `memory_rebuild` is required.

## 5.0.6 Shared full-library retrieval

- Add opt-in `retrieval.prototype.enabled` full-library ranking for an active fullseed index. The old top-12 candidate cutoff no longer determines what manual recall can find.
- Manual `memory_recall` keeps bounded pages with v2 cursors, `beforeSeq`, vector-novel deduplication and temporal exploration. Pagination stops when every remaining candidate is below `tau`.
- Quiet automatic cue uses the same full-library ranking, deduplication and temporal exploration while preserving its own `tau`, `delta`, novelty threshold, visible/recent-history suppression, output limits and intent gate. It never receives a pagination cursor.
- The existing configuration key remains `retrieval.prototype` for compatibility; it is opt-in and defaults to `false`. Enable it only for sessions with an active fullseed index; installations that leave it disabled keep the previous retrieval path.
- Raw history, stored summaries and indexes are not regenerated by this package upgrade. No `memory_rebuild` is required solely to upgrade retrieval code.

## 5.0.5

## Visible installation failures

- Persist `turn-ping` installation and rebuild-prerequisite failures to `gate-errors.jsonl`; when pre-step diagnostics are enabled, write the same root cause to `turn-ping-prestep-debug.jsonl` as `install-error`.
- Surface the failure in the panel's recent-error state instead of leaving it only in the Host console.
- When the rebuild service was never registered, `memory_rebuild` now reports the original error code and message, plus the diagnostic location. `probe` cannot succeed before the turn-ping Host and rebuild prerequisites are installed.
- Public defaults, session allowlists, live-injection boundaries and rebuild storage behavior are unchanged.

## 5.0.4

## Scoped Host module resolution

- Resolve the Host panel through `@theseus-whale/dsh-continuity`, the same package used by both preset engines and their tools.
- Keep the Host row id and state route unchanged. This prevents an installed legacy unscoped package from being loaded as a second module instance with stale version and isolated state.
- Add regression coverage for the scoped Host reference and quoted YAML package names.

## Relevant Rule Cue

- Add opt-in `ruleCue` matching for individual `rules.md` and `habits.md` blocks, using the local BGE embedder and the current user input.
- Preserve the existing full-text carrier lifecycle. Turns that inject the full carrier skip the local cue; unrelated input injects nothing.
- Default to `shadow`; `live` additionally requires Host live-injection permission and an explicit `liveSessionIds` allowlist. Other sessions remain unaffected.
- Select all sufficiently relevant, vector-novel blocks rather than imposing a one-rule cap, with a 0.56 confidence gate and recent-history cooldown.
- Keep a live cue across tool follow-up steps, then retire it on the next real user input so cues do not accumulate across turns.
- Record candidate, selection, injection and lifecycle diagnostics for replay. Regression and real Host checks cover injection, no-hit retirement, session isolation and tool-step persistence.

## 5.0.3 Quiet automatic recall

- Add `autoRecall.mode`: `quiet` by default, `off` for no automatic cues, and `legacy` for the previous behavior.
- Quiet mode retrieves only when the current input expresses retrospective intent; raw fallback cannot bypass this gate.
- Deduplicate currently visible and recently injected memories, then select candidates by vector novelty against visible/recent/already-selected vectors.
- Do not impose a one-hit limit; multiple distinct relevant memories can remain. Manual `memory_recall` is unchanged.
- Persist local cue history and decision logs for replay and diagnosis without creating another memory source.
- Regression tests cover intent, switches, fullseed novelty/dedup, pre-step behavior and unchanged manual recall.

## 5.0.2 Host-only full rebuild

- Add `memory_rebuild({ action: 'probe' | 'start' | 'status' | 'cancel' | 'resume', jobId? })` to both Continuity presets.
- The calling LLM only submits or controls a job; DSH Host writes summaries through configured `ctx.llm` and local BGE.
- Remove the fullseed and migration Node CLIs, independent DeepSeek transports, external provider module boundary and plugin-specific API-key path.
- No CLI process, separate API-key input, subagent or additional conversation session is used.
- Jobs start at the first eligible raw turn, checkpoint shadow progress, catch up to the latest session checkpoint, and activate only complete verified coverage.
- Incremental work for the affected session pauses during rebuild; cancellation preserves the previous live index.
- Final progress counts follow the activated snapshot rather than stale staging entries.

## Vector-L summary contract

- Prompts request one line, one Chinese sentence, a target of about 100 characters and a maximum of 256 characters, with semicolons allowed.
- Summary requests explicitly use `reasoningEffort: 'off'`; task instructions are separated from historical raw material so the model summarizes rather than answers it.
- Soft ingestion is unchanged: overlong, multiline and multi-sentence outputs remain accepted with warnings and are not retried or rejected.
- Resonance rendering is unchanged; this release does not truncate or disguise historical long summaries.
- Existing raw history and stored summaries are preserved. Regeneration is an explicit per-session rebuild operation.

## Real Host verification

- A real Continuity session completed Host rebuild and activated a new verified base with 3951 summaries and 3951 vectors.
- Independent multi-frame raw replay verified every chunk ID, raw-text/raw-record hash, seq range and vector record at the activated checkpoint.
- A second allowlisted session retained an unchanged active hash throughout the rebuild.
- Related regression tests cover Host prompts, non-reasoning requests, soft ingestion, authorization, cancellation, session isolation, activation and final counters.

## 5.0.1 active semantic recall

- Add `memory_recall({ query })` to both Continuity presets, using the same memory-resonance path as automatic memory cue.
- Respect current-session enablement and cutoff; report disabled and no-hit states without fabricating memories.
- Exclude derived recall tool results from future summary source views and raw fallback indexing.
- Include `memory_recall` in the panel tool catalog with its purpose and `query` parameter notes.
- No BM25, RRF, exact-search substitution, or second retrieval index.

## Scoped UI repair

- Keep panel state routing stable for scoped and unscoped package names.
- Quote scoped `name` scalars in `cordis.patch.yml` and register the client factory as `@theseus-whale/dsh-continuity`.
- Treat unavailable optional Host locale/slot injections as diagnostics rather than failing current state.

## Local model prerequisite

The production package does not include Xenova model files. Embedding-enabled features require a user-supplied local model directory and fail before execution when required files are absent. See `docs/MODEL.md`.
