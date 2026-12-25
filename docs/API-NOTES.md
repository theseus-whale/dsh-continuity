# API notes — 5.1.25

## Web routes

```text
GET /dsh-continuity/current.json
GET /dsh-continuity/state.json        diagnostic state
GET|HEAD|POST /dsh-continuity/memory-settings.json
```

The current panel uses `/dsh-continuity/state.json` for read-only runtime state. The
`/dsh-continuity/bc.json` and `/dsh-continuity/facets.json` routes, which no panel used,
were removed in 5.1.21.
The memory-settings route is the sole threshold editor and never starts provider
work. `POST` accepts a JSON object containing only finite `[0,1]` numbers under
`recallTau`, `cueTau`, `hybridWeight`, `cueHybridWeight`, `ruleCueTau`, and
`ruleCueDelta` (one or more fields). `cueDelta` was removed in 5.1.20 — the
automatic cue does not read it — and is refused as an unsupported field. It preserves every other
local-overlay field — including a weight or Rule Cue gate the patch did not name —
writes the JSON atomically, and applies the patched values to the mounted
runtime. The two Rule Cue gates are stored in the top-level `ruleCue` object
(`tau`, `delta`; created when absent) and are re-read by the pre-step on every
turn. It cannot enable injection, alter calibration status, change
`ruleCue.mode` or `ruleCue.liveSessionIds`, select a provider or `rankBy`,
rebuild memory, or modify raw history.

## Package exports

`package.json` `exports` names 46 subpaths. Twelve are what `cordis.patch.yml` names (the entry, the engine and the ten tool modules) and one is the client entry; the rest were already there, and none of them is documented as an API. 5.1.21 removed 38 subpaths together with their modules — the thread tool and the thread and tag stores, `tag-reject`, `deleted-store`, the facets, and the extraction and A/B/C/K modules (see RELEASE-NOTES). A local script that imports one of them from this package stops working with 5.1.21; the 5.1.20 package keeps them.

## Host tools

Every registered Continuity tool accepts:

```text
{ action: "help" }
```

It returns the Chinese `HELP` text owned by that tool's implementation module before resolving session, rebuild, provider, embedder, or storage dependencies. Help performs no Host generation, embedding, session read, or state write. The standardized Host description and the dynamic panel catalog use the same text. Normal operation schemas retain their own required fields; complete, mutually exclusive `oneOf` object branches add help without making ordinary arguments optional. The schemas use only the Host-enforced JSON Schema subset; range and identity details remain documented and are enforced by tool implementations where necessary.

On DSH 0.3.0-rc.3 the panel obtains observed tool definitions through `ToolsService.getAll(scope)`; the former `schemas(scope)` call remains only as a defensive fallback. The preset uses `@deepseek-ai/dsh-tool-registry-ptc`, while the native registry is inherited from `dsh-base`. PTC's direct catalog contains `run_code`; other Continuity tools exposed to PTC as program bindings are not listed as model-direct tools.

```text
memory_recall({ query, beforeSeq?, showMatches?: boolean })
memory_related({ turnId | seq, before: 0..20, after: 0..20 })
memory_correction({ unitId, text, turnIds })
memory_forget({ targetType: "fact", unitId, expectedFoldId? })
memory_forget({ targetType: "topic", topicKey, expectedFoldId? })
memory_restore({ action: "search", query })
memory_restore({ action: "restore", forgottenId })
memory_rebuild({ action: "probe" })
memory_rebuild({ action: "start" })
memory_rebuild({ action: "status", jobId? })
memory_rebuild({ action: "cancel", jobId? })
memory_rebuild({ action: "resume", jobId? })
memory_rebuild({ action: "catchup" })
read_seq_range({ fromSeq, toSeq })
read_raw_chunk({ chunkId, byteOffset?, maxBytes? })
session_log({ action: "grep", query, limit?, context?, order?, afterSeq?, beforeSeq?, roles? })
session_log({ action: "get", seq | start, end, context? })
session_log({ action: "index" })
session_log({ action: "stats", scope?: "surface" | "raw" })
memory_settings({ action: "show" })
memory_settings({ action: "enroll" })
memory_settings({ action: "release" })
```

`read_seq_range` byte limits are factory/runtime configuration, not a tool input. `read_raw_chunk` retains its shown compatibility inputs. `session_log` is registered by the Continuity preset unconditionally from 5.1.17 (5.0.0–5.1.16: only under `legacyAbcK: true`; the switch itself was removed in 5.1.21). `grep` takes a literal, case-insensitive `query` of at least 2 characters — not a regular expression — and searches the conversation of the current session: user text, assistant replies and tool calls, and tool results. System prompts, injected context that arrives as user messages (runtime snapshots, time, rule and memory cues), bookkeeping events and the tool's own earlier greps are skipped; fold summaries (`gist`) and developer messages are searched only when `roles` names them. From 5.1.18 hits inside one model step form one place, and a place is one row `seq=<seqs> [<roles>] MM-DD HH:MM: snippet` in the host's local time (the header no longer carries the session id). Places are listed oldest first or, with `order: "newest"`, latest first, capped by `limit` (default 20, max 100 places); `afterSeq` / `beforeSeq` bound the seq range; `roles` is a comma-separated subset of `user, assistant, tool-call, tool, gist, developer` (default the first four). When the list is cut, the last line names the `afterSeq` / `beforeSeq` that continues it. `context` adds up to 10 conversational events around each place. `get` reads one event by `seq` or an inclusive `start`–`end` range. All actions accept `session` (an id or a `log:<id>#seq=A-B` pointer; default the calling session). It reads the session original text only: no Host generation, no embedding, no state write, and no replacement for `memory_recall`. `session_asset`, `child_asset`, and `ptc_handoff` also support help; consult their own returned text and actual schemas for operation-specific fields.

`memory_rebuild` is scoped to the calling session and delegates all summary generation to Host `ctx.llm`. Its tool `timeoutMs` is `900_000` ms (15 min). `probe` writes nothing, runs with the production `maxAttempts` (default 3) and prompt (unless the experimental `promptOverride` is passed), and has an internal timeout budget of `600_000` ms by default (positive integer override via overlay `citationShadow.probeTimeoutMs`). Only `probe` binds to the tool call's `exec.signal`; `start`/`resume` never inherit the tool call lifetime. Timeout or caller cancellation aborts the underlying model stream through `llm.stream({ ..., signal })` (including forgotten-mapping calls and turn-step loops) and returns `{ status: "failed", mode: "citation-shadow", writes: 0, aborted: true, timeout, budgetMs, probeTimeoutMs, maxAttempts, attempts }`, where `timeout` is `true` only for internal budget expiry. Probe mutual exclusion is enforced before any session read: while a rebuild for that session is active, `probe` immediately returns `{ status: "failed", code: "rebuild-in-progress", writes: 0 }`; while another probe for that session is in flight, a second `probe` immediately returns `{ status: "failed", code: "probe-in-progress", writes: 0 }`. In-flight probe slots are released in `finally` on every exit path. `start` creates one shadow job; after complete catch-up coverage, it writes and enables the independent `citation-shadow/state.json` without replacing the legacy fullseed base. There is no Node CLI or external provider module boundary. `resume` continues a `failed`, `cancelled` or `interrupted` job; on `complete` or `complete-with-review` it returns that status with `resumed: false` and a `hint` and runs nothing. `catchup` (5.1.17) takes no job: it reads every `compaction/summary` marker of the session and, for each one that citation state lacks, writes the fold from the stored summary text with the same checkpoint and cutoff the live observer would have used — local embedding only, `providerCalls: 0`, existing folds untouched. The report lists `filled` and `skipped` (`already-present`, `no-range`, `no-raw-text`, `empty-summary`) and `failed`; `status` is `complete`, `partial`, `failed`, `nothing-to-do`, or `not-authorized`. It is refused with `rebuild-in-progress` while a rebuild of the session runs, and with `no-citation-state` before the first rebuild. Duplicate `start` or `resume` calls while a job for the session is active return that active job's public state before `sessionQuery.readSession` is called. `resume` reuses the matching consecutive staged prefix by cache identity, never overwrites earlier attempt evidence files (attempt filenames include the run's `executionId`), and returns `originProvider`, `originModel`, `mixedProviders`, and `lastResumedWith` alongside `provider`/`model` (the current run's routing): resuming with a different provider or model sets `mixedProviders: true` instead of silently mixing outputs. On the legacy fullseed service the tool answers that catchup applies to the citation shadow only.

Generation-stage fallback and rebuild heap bounds (5.1.25): in `01-facts`, when strict parsing fails on attempt ≥2 (or the only attempt when `maxAttempts = 1`, excluding truncation), the program deterministically checks `normalizeUnnumberedFacts` — a standalone `[Facts]` or `Facts` section followed only by bare non-empty fact lines (a single line, or multiple lines each ending in sentence-final punctuation `。` / `！` / `？`, stopping at any `[` section header, and rejecting headings, code fences, `Activity:`/`Current:`/`Next:`/`Name:`/`Extends:`/`Facts:`/`注：`/`备注：` labels, or `(none)`/`无` placeholders). Accepted lines are numbered `[Fact 1]…[Fact N]` verbatim without rewriting; the projection records `factPrefixNormalization` (`mode` `single-line` or `terminated-lines`, `count`, `fromError`), a warning `fact-prefix-normalized`, and review reason `fact-prefix-normalized` (`complete-with-review`), while `responseText` stays the raw model output. A non-truncation attempt 3 switches to a pure format-repair prompt whose chunk is only the previous invalid output (`[待格式转换的上一次输出]`), never a fresh summary of the raw source; all stages dedupe on `sha256([prompt, chunk, maxTokens])` with a salt loop so no byte-identical request is ever sent. For memory residency, the v31 generator never receives session-wide `events`/`chunks` arrays (only the fold's `turnDocs`/`sourceView`); `probe` resolves one fold plan inside a helper scope so the full snapshot and plans are out of scope before the first LLM call; rebuild drops the first pass's `initial` plans/events/chunks before the tail pass, drops the second pass's plans/events/chunks before writing state, and reuses the verified payload already returned by `replaceCitationFoldProjections` instead of re-parsing `state.json`; `runPlans` only reads and normalizes existing `state.json` for forgotten hydration when a forgotten entry actually lacks inline text; and the panel diagnostic `probeSessionQuery` prefers `session.readEvents()` or `session.snapshotEvents()` when available instead of `sessionQuery.readSession`'s full `structuredClone` every 30 seconds.

`memory_settings` (5.1.17) has no session argument: it always describes and changes the calling session. `show` returns `memoryResonance` (`enabled`, `mode`, `recallAllowedForThisSession`, `toolsAllowedForThisSession`, `allowlistCount`, `liveInjectionAllowed`, provider and model), `citationShadow` (`enabled`, `cueEnabled`, `cueMode`, `liveForThisSession`, `allowedForThisSession`, `calibration`, `statePresent`, the six `thresholds`), `ruleCue` (`mode`, `liveForThisSession`, `tau`, `delta`), `unifiedFold` (`enabled`, `allowedForThisSession`, `citationFoldAllowedForThisSession`), the two `allowlists` (file name, status, whether this session is listed, count) and `can` with reasons. Other sessions appear only as counts; no overlay path is returned. `enroll` is the same pair write as selecting the Continuity preset (`enrolled` / `already-authorized` / `skipped-local-disabled`); `release` removes only this session from both overlays (`released` / `not-listed`) and throws when this is the last listed session of either, because an empty memory-resonance list admits every session. Both update the live objects (`sessionIds`, `allowedSessions`, the engine's unified-fold set) for the next turn. Global switches, thresholds, `boundaries.allowLiveInjection`, `citationShadow.liveSessionIds` and `ruleCue.liveSessionIds` are read-only here; the last two also stay closed to the panel route.

## Recall/cue presentation

Citation recall and cue headers include measured `performance.now()` elapsed time in seconds with two decimals; if timing is unavailable they say it was not recorded rather than displaying zero. Cue decisions also persist `elapsedMs`. Hit and no-hit recall output use the same header and short footer. The footer names only `memory_rebuild`, `memory_recall`, `memory_related`, `read_seq_range`, `session_log`, `memory_correction`, `memory_forget`, and `memory_restore`, directs the caller to `action="help"`, and points at `session_log` (`action=grep`) for the other occurrences of a known keyword; full tutorials are not repeated after every retrieval. Recall and cue rank Facts and Topics in one list (`ranked`; each row carries `kind: 'fact'` or `'topic'`) by hybrid by default (`rankBy: hybrid`, `hybridWeight: 0.65`, `topicWeight: 0.35`; cue uses `cueRankBy` / `cueHybridWeight: 0.78`, the default since 5.1.20; 0.8 before). Until 5.1.19 the two families were ranked apart and the family with the higher best score was shown alone; `matchKind` is now the kind of the best row, and `rankedCandidates` / `rankedTopicCandidates` keep the two families on their own. Recall τ applies to the best candidate and to the second alike (until 5.1.19 the second of the two highest scores came with the best regardless), and the second slot follows the cue's rule — after the score order, the first candidate of either kind that clears Recall τ outside the best hit's Topic; the earliest/latest slots are bounded by the score band only, not by τ. One Topic is one hit: a temporal slot that shows a Topic the result already shows is merged into that hit — dropped, or, as the Topic row with another member Fact, in place of the Fact hit — and the slot is not backfilled. Each Fact hit ends with its own raw references (`[seq a-b｜turn-…]`); no Topic or Fact of another hit is written twice, so there is no pointer line (until 5.1.19 the second copy was one). No ranked-candidate list is printed by default; `memory_recall({ query, showMatches: true })` appends one (at most 10 rows: score, cosine, bm25, raw references, text excerpt, `*` marks a displayed hit, `T` / `F` a Topic and a Fact row) and the automatic cue never carries it. `citationExpand` is a legacy input that is still accepted but no longer changes the display. Automatic cue shares the ranking but not the presentation: one hit is the best hit alone, and with `citationShadow.cueMaxHits` not `1` (default `2`) a second joins — after the score order, the next candidate of either kind that clears Cue τ on its own and carries a Topic identity different from the best hit (a Fact best hit may be followed by a Topic hit with all its member Facts, or the reverse); the cue never includes the earliest/latest slots. Cue τ (default `0.66` since 5.1.20, 0.68 in 5.1.16–5.1.19) gates the best hit and its second hit alike, and no margin is involved (until 5.1.19 a runner-up within Cue δ withheld the whole cue as `ambiguous-margin`; since 5.1.20 Cue δ is no longer a setting — not read, no slider, refused by the settings route — and a stored `calibration.delta` is left untouched). Cue decision logs record `cueMaxHits` and `presentationHits`; `matchKind` is the kind of the best hit and `presented` names the kind of every hit, so a cue that mixes a Fact hit and a Topic hit is read kind by kind. From 5.1.17 a cue decision receives the memory-cue texts still on the session surface (`visibleCueTexts` → `visibleCitationCues`, two sets: Facts and Topics). Identity follows the kind of hit: a Fact hit is withheld by a visible cue that presented that Fact as a Fact hit, a Topic hit by a visible cue that presented that Topic as a Topic hit; a Topic cue's member list and a Fact cue's parent Topic do not count as the other kind. Each decision row carries `presented` (the hits it showed, by kind), and a row from before that field names its best hit. When the best hit is already in the context it is the only reason not to inject (`already-in-context`), the decision carries `keptInContext: true`, and the pre-step keeps that cue on the surface instead of retiring it. Any other reason (`below-tau`, …) or a different best hit retires the cue. There is no time window; `recent-duplicate`, `recentCitationUnitIds` and `autoRecall.historyWindowMs` are gone, and an old overlay's `historyWindowMs` is ignored. A cue is kept only while live delivery is allowed. The legacy resonance path (a session without citation state) reports `withheldTop` when its best memory is a pointer still visible in the context; the pre-step then keeps that cue and injects nothing, so no runner-up takes its place. Rule Cue has no repeat window either: `ruleCue.historyWindowMs` is accepted and ignored, a rule is scored again on every real user turn, and the default `ruleCue.tau` is `0.66` (0.56 before 5.1.17).

## Citation-shadow storage and forgetting flags

Each session stores its projected Topics and Facts in `sessions/<sessionId>/turn-ping/citation-shadow/state.json` under the configured DSH home. Inside the versioned payload, each fold has `topics[]` for Topic text, identity, vectors, and membership accounting, and `units[]` for Fact text, identity, source references, parent TopicKey, and vectors. The adjacent `forgotten.json` is the intention journal used by restore and rebuild; `topic-bundles/` contains disposable presentation caches. Neither is the primary Topic/Fact store. `fold-observations.jsonl` (5.1.17) is diagnosis only: one row per compaction the observer saw for an allowed session — `projected` with its unit count, `skipped` with a reason (`no-embedder`, `no-compaction-result`), or `error` with the message — always with session, fold id and range. A fold's own `checkpoint` may be below the state checkpoint (the first compaction after a rebuild); the state checkpoint is the highest checkpoint ever written and consumers gate on each fold's `availableCutoff`.

For both Topics and Facts, an omitted `forgotten` field and `forgotten: false` mean active. Normal incremental observation and newly generated rebuild projections may omit the flag; writers do not need to add `false` to every entry. A forgotten target must have `forgotten: true` and `vector: null`. Restore explicitly writes `forgotten: false`, recomputes the vector, and removes the selected intention history so later rebuilds do not reapply it. Explicitly filling every active flag is valid but has no retrieval benefit and needlessly rewrites and enlarges the state file.

## Host state fields

```text
plugin.version / packageHash
session.id / preset / engineMounted / lastError
memoryResonance.enabled / summaries / vectors / checkpoint / availableCutoff
memoryResonance.latestCue / retrieval / rawRead
unifiedFold.enabled / sessionAllowed / lastFold / reinjection / pending
diagnostics.version / packageHash / node / hostServices / errors
```

These are diagnostics, not policy claims. The panel does not expose migration approval or provider actions.

### Long-session reads in 5.1.25

For the active rc.4 session, `memory_recall` takes its cutoff from the log end. Only the legacy fallback needs events. `read_seq_range` reads the requested inclusive range through the Host's half-open range API. `session_log` reads immutable live events for the current session and keeps the detached query path for other sessions.

On DSH 0.3.0-rc.4, citation rebuild, probe, related and correction request an observation with `projectionMode: 'none'`. They read the immutable range from zero through the captured cursor and release the observation in `finally`. Hosts without this read interface use `readSession`. Concurrent starts for one session share the pending read. Probe, catchup and rebuild exclude each other. A structural retry of `01-facts` uses temperature 0.2. The first attempt, truncation retries and other stages retain temperature 0.

`readCitationShadow` returns a deeply frozen snapshot. Use `updateCitationShadow` to edit a draft. One verified state is cached by absolute path and file revision. Every hit checks the requested session and embedding. Writes invalidate the cache and verify the persisted envelope. The panel reports `writeIndex.loadingSessions` while raw records load in batches.
