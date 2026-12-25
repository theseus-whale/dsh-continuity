# @theseus-whale/dsh-continuity 5.1.25

Continuity is a DSH Host plugin for explicit, session-scoped continuity memory. Public defaults are **off**. A local overlay must name every authorized session; installing the package does not enable retrieval, injection, archival, or rebuilding.

## License

Version 5.1.25 is source-available under [MIT + NO CLAUDE (MITNC-1.0)](LICENSE)
(LicenseRef-MITNC-1.0). Section 2 excludes Anthropic and the other parties
defined there. Redistributors must retain the notices and the exclusion.
See [prior and third-party notices](THIRD-PARTY-NOTICES.md) for the rights
that continue to apply to earlier MIT-licensed code, dependencies and model weights.

## Current memory chain

```text
completed Host compaction fold
→ raw natural turns from that fold
→ Facts with validated seq / turn references
→ Topic assignment and Topic update
→ separate local-BGE Fact and Topic vectors
→ memory_recall hybrid retrieval (cosine and BM25; cosine share 0.65 by default since 5.1.12)
→ memory_related raw-natural-turn neighbors
→ read_seq_range exact raw evidence
```

The persisted format is `citation-shadow/v2`; the production generation prompt is `citation-fold-shadow-v31-identity`. Topics and Facts are locators, not substitutes for the original conversation. `citationShadow`, `citation-shadow`, and related log fields remain stable compatibility names.

Normal generation uses `01 Facts → 02 Topic Assignment → 03 Topic Update`, followed by one fold-local forgotten-mapping Host call only when forgotten records exist. A malformed Facts response is retried within `maxAttempts` (default 3) with the previous error and output; from attempt 2 a clean `[Facts]` section of bare fact lines (one line, or multiple lines each ending with sentence punctuation and free of headings/labels/placeholders) is deterministically renumbered `[Fact 1]…[Fact N]` verbatim and recorded as `fact-prefix-normalized` review, and a non-truncation attempt 3 switches to a pure format-repair prompt on the previous output. Retries are hashed on `(prompt, chunk, maxTokens)` and never resend byte-identical input. A Facts soft-budget overflow receives one bounded review, and an invalid review keeps the original Facts (`fact-budget-review-invalid`); a remaining overflow is recorded as `fact-budget-exceeded` review evidence rather than silently hidden. A Topic assignment over the limit is retried once and then preserved with `topic-budget-exceeded`. A rebuild validates every fold in memory and commits the active state once, atomically.

## Tools

| Tool | Current purpose |
|---|---|
| `memory_recall` | Hybrid Topic / Fact retrieval (cosine and BM25 lexical evidence, cosine share `0.65` by default; a Fact's Topic text counts toward its lexical evidence). Keep the query as the full original sentence. Citation mode is citation-only and reports errors explicitly. |
| `memory_related` | From a `turnId` or `seq`, rank neighboring **raw natural turns** with independent `before` / `after` bounds. |
| `read_seq_range` | Read exact raw event text in an inclusive seq range, with an explicit byte limit. |
| `memory_rebuild` | Probe, start, inspect, cancel, or resume an explicit Host rebuild for the current session. `probe` is read-only, uses production `maxAttempts`, has a 600s internal budget (overlay `citationShadow.probeTimeoutMs`) under a 900s tool ceiling, aborts its model stream on timeout/cancel, and is single-flight per session (refused as `rebuild-in-progress` or `probe-in-progress`). `resume` leaves a finished job as it is, reuses matching staged folds, never overwrites older attempt files, and reports `originModel` / `mixedProviders` / `lastResumedWith`; `catchup` adds the folds that stored compaction summaries lack in citation state, from the summary text and without a provider call. |
| `memory_correction` | Correct one active `bu-*` Fact after reading its evidence; it does not implicitly forget or restore. |
| `memory_forget` | Soft-forget one Fact, or one Topic and all member Facts, with explicit cascade provenance. |
| `memory_restore` | Search one best forgotten candidate, then confirm its `forgottenId` to restore it and recompute vectors. |
| `read_raw_chunk` | Read legacy fullseed raw chunks; this is not the primary citation readback path. |
| `session_log` | Read-only keyword search over the current session's own raw events: `action: "grep"` takes a literal, case-insensitive text of at least 2 characters and searches the conversation — what the user sent, the assistant's replies and tool calls, and tool results — while skipping system prompts and injected context (runtime snapshots, rule and memory cues). Hits inside one model step count as one place, and each place is one row with seq, role, local time and a snippet, oldest first; from 5.1.18 `order: "newest"`, `afterSeq` / `beforeSeq` and `roles` narrow or page the list, and a cut list ends with how to continue. `index`, `get` and `stats` read folds, a seq range and the context breakdown. It searches the session original text, not the Topic / Fact memory chain, and does not replace `memory_recall`. |
| `memory_settings` | Read-only view of the plugin switches (memory resonance, citation shadow, Rule Cue, unified fold), their thresholds, and whether each applies to the calling session, plus that session's own allowlist membership; `enroll` and `release` add or remove only the calling session in the two overlay allowlists. Global switches, thresholds, the injection boundary and the live-session lists are reported and never changed. |

Every registered Continuity tool owns one Chinese help text in its implementation module. Call any of them with `{ action: "help" }` to receive that same text without reading a session, calling Host/provider or the embedder, or writing state. The panel's tool catalog is generated from actual observed Host schemas rather than a handwritten name list or separate usage notes; if no Continuity schema is observed, the catalog is empty instead of showing stale placeholders. On DSH 0.3 the catalog reads `ToolsService.getAll(scope)`; a defensive `schemas(scope)` fallback remains for older callers. Under PTC only the model-direct `run_code` appears in that scope's direct catalog—Continuity program bindings are not invented as additional direct tools.

Citation recall and cue end with only a short tool index: `memory_rebuild`, `memory_recall`, `memory_related`, `read_seq_range`, `session_log`, `memory_correction`, `memory_forget`, and `memory_restore`, plus the `action="help"` instruction and one pointer — when the exact keyword is known and its other occurrences in the session original text are wanted, use `session_log` with `action="grep"`. The long operating tutorial lives in each tool's help, not in every retrieval result. `session_log` was absent from the shipped preset from 5.0.0 to 5.1.16 (it was registered only under `legacyAbcK: true`; the switch itself left the package in 5.1.21), so the preset had no keyword search of its own; 5.1.17 registers it unconditionally and it appears in the panel's tool catalog. `memory_settings` (5.1.17) is registered with them; it is not a retrieval tool and is not named in the footer.

`memory_search` is not provided by this package. Legacy `window`, `chunkId`, and `chunkIndex` arguments belong to fullseed compatibility behavior, not citation `memory_related` calls.

### Soft forgetting and forgotten memory

`memory_correction` requires the complete `bu-*` unitId, full replacement text, and raw natural turnIds read inside that Fact's fold. It preserves Topic identity, recomputes the Fact vector, and invalidates the affected Topic bundle. It cannot correct a forgotten Fact or act as an implicit restore.

Use `memory_forget({ targetType: "fact", unitId })` for one unwanted Fact, or `memory_forget({ targetType: "topic", topicKey })` for an entire Topic. Targets retain projection text but become `forgotten: true` with `vector: null`. A Fact operation that leaves its parent Topic without active Facts also soft-forgets that Topic. Topic operations cascade to every member Fact while preserving `explicit` versus `topic-cascade` provenance and `cascadeFromTopicKey` for audit.

The session-local `forgotten.json` uses `memory-forgotten/v2` and stores operation identity, target, fold, cause, and time without duplicating soft-forgotten text. When content-derived Fact or Topic ids change during rebuild, the next rebuild rebinds the original journal id through the previous fold's `forgottenMappings` and hydrates projection text only in memory. Each mapped fold also persists `forgottenTexts[forgottenId]` as a fold-local source-text snapshot, so a legitimate empty or partial mapping whose old target disappeared cannot make the following rebuild fail for lack of source text. Legacy v1 physical-deletion records remain readable as audit and mapping input, but physically deleted Facts are not restorable. Raw sessions, backups, logs, and exact `read_seq_range` evidence remain unchanged: forgetting is not privacy erasure.

Restore is deliberately two-stage. `memory_restore({ action: "search", query })` uses BM25 over currently restorable forgotten projection text and returns only the highest-scoring Fact or Topic candidate. If it is wrong, refine the query; if it is right, call `memory_restore({ action: "restore", forgottenId })` with that candidate's original journal id. Search does not call the embedder or expose the whole forgotten pool.

Fact restore revives the Fact and its parent Topic. Topic restore revives the Topic and every member Fact, including a Fact explicitly forgotten before a later Topic cascade. Every restored target becomes `forgotten: false`, receives a freshly computed and validated vector, and has its affected Topic bundle invalidated after commit. All historical journal records for the restored intentions are removed, and their fold-local mapping/snapshot entries are cleaned up, so later rebuilds do not reapply them. Restore itself requires no rebuild. Legacy physical deletions and intentions without a currently forgotten projection equivalent are not restorable.

Forgotten entries are excluded from cosine, BM25, hybrid, cue, recall, Topic member presentation, bundles, related auxiliary queries, and previous-Topic context for subsequent folds. Rebuild and probe generate normally first, then make one additional fold-local Host call only when forgotten records exist. The Host returns strict JSON mappings with `newUnitId` or `newTopicKey`, `matchedForgottenId`, and `forgotten: true`; the program validates identities and reapplies flags before computing new vectors or committing state. Invalid or ambiguous mappings fail closed without activating that fold. Mapping output budgets scale with the forgotten-record count up to 8192 tokens, and success/failure evidence retains the attempt, budget, usage, and finish reason. This is stronger than generation-time advice but still not an absolute semantic guarantee.

A surviving parent Topic summary may independently retain the meaning of a forgotten Fact. Fact-level filtering removes that Fact from member results but does not rewrite the parent summary; use Topic-level forgetting or a separately reviewed correction when that residual meaning is unacceptable.

### Recall presentation

Citation recall puts Facts and Topics in one bounded pool of 48 candidates ranked in the same score order and displays at most four hits; each hit keeps its kind — a Topic hit brings its member Facts, a Fact hit its parent Topic and its own references. Until 5.1.19 the two families were ranked apart and the one with the higher best score was shown alone. The best hit comes first, then its second — after the score order, the first candidate of either kind that clears Recall τ and sits in another Topic, the slot the automatic cue uses as well — followed by the earliest and latest identities of either kind inside the inclusive `[best − 0.04, best]` score band. The band bounds those two temporal slots only: they need not clear Recall τ, and it plays no part in choosing the first two. One Topic is one hit: a temporal slot that shows a Topic the result already shows is merged into that hit instead of being listed again — dropped when it says no more, or, when it is the Topic row and has another member Fact, it takes the Fact hit's place. A merged or missing slot is never backfilled with a lower-scoring filler, so it never displaces the first two.

Topic hits include their member Facts, either inline or through a `topic-bundle/v2` JSON path. Fact hits include the parent Topic, `TopicKey`, and the hit's own raw references. One Topic is one hit: no Topic and no Fact of another hit is written twice, so a result carries no pointer line for them (until 5.1.19 a band slot could repeat the Topic of the first two and the second copy was a pointer line). Fact hits of different Topic keys that carry the same Topic text still write that text once, and a later one points back. Recall τ (`0.55` as the starting value) gates the best candidate and the second alike (until 5.1.19 it gated only the best and the second of the two highest scores came with it regardless); the earliest and latest identities in the band are shown without clearing it. No ranked-candidate list is printed: the TOP 5 block that used to follow every Fact presentation was removed in 5.1.15 — on the maintainer's live log it was 37% of a Fact cue's text and was never used after a cue, and in manual recall it only served as the place where a Fact's raw coordinates happened to appear. `memory_recall({ query, showMatches: true })` appends the ranked list of both kinds (score, cosine, bm25, raw references, text excerpt; `T` / `F` mark a Topic and a Fact row) for threshold tuning; the automatic cue never carries it. `beforeSeq` can impose a historical boundary. Legacy `cursor` pagination is rejected in citation mode.

`citationExpand` remains a compatibility input: since the four-slot presentation it does not change what is displayed, and it is accepted so existing callers keep working.

### Related and exact evidence

Citation `memory_related` accepts `before` and `after` from 0 through 20, defaulting to 5 each; they cannot both be zero. Raw text, anchor-linked Fact and Topic queries, BM25, local-BGE cosine, RRF, shared-Fact and shared-Topic bonuses assist ranking. Candidates remain raw natural turns. `nav.prev` and `nav.next` are chronological navigation, not a guarantee of narrative continuation.

## Per-step context carrier

With the Continuity preset active the engine appends, before each model step, at most one runtime-context message per turn: a `user/message` whose `source.kind` is `runtime-context`, so the Host and the model can tell it from what the user typed and `session_log` skips it. One carrier is reused while nothing changes. It carries:

- the `##` summaries of the session's `rules.md` and `habits.md` with each file's path, and their full text when the carrier is first appended, when either file has changed since, and again after a fold has taken the carrier out of the context;
- the bodies of the skills that the last user message selects by keyword (`skills/index.json`, `byKeyword`), when the selected skills change or after a fold;
- a fork hint once three turns in a row brought only tool results whose text the engine had already seen, and on every further such turn;
- a size warning when `rules.md` exceeds 200 lines or 20 KB, once per size.

The two files live under `<continuity home>/sessions/<sessionId>/` (`~/.dsh/continuity` unless `DSH_CONTINUITY_HOME` is set) and are seeded from the package templates when a session has none; the plugin reads them and never edits them. The switch is the engine's `injection.enabled` (preset default on; until 5.1.20 it was `threads.inject`) and is not an overlay key. Every step writes one row to `~/.dsh/continuity/inject-log.jsonl` — what was appended, why (`unchanged-visible`, `content-changed`, `carrier-folded`, `missing-carrier`, …) and whether the previous carrier was reused — and schedules a local backup when due. The default interval is 60 minutes per home. A worker copies the active v4 JSONL zstd log and verifies every frame. Rotation keeps the latest two verified copies per session. A failed check leaves a separate `.partial` copy and preserves the previous archives.

## Automatic cue and thresholds

Automatic citation cue evaluates real user input without requiring explicit “remember” wording. The default `record-only` mode records decisions but does not inject context.

Live delivery requires all of the following: citation runtime enabled, cue enabled, `cueMode: live`, the session in `liveSessionIds`, `boundaries.allowLiveInjection: true`, ready calibration, a best hit that clears Cue τ, and the context gate described below. `wouldInject` is the quality decision; `injected` is the actual hook delivery. Neither alone proves the downstream provider request contained the message.

The cue takes the best hit when it clears Cue τ — one Topic with its member Facts, or one Fact with its parent Topic — never the four-slot recall presentation; the earliest/latest slots belong to manual recall only. By default (`cueMaxHits` unset or `2`) a second hit joins: after the score order, the next candidate of either kind that clears Cue τ on its own and belongs to a different Topic than the best hit — a Fact best hit may be followed by a Topic hit with all its member Facts, or the other way round. `cueMaxHits: 1` keeps the cue to the best hit. No margin is involved: until 5.1.19 a runner-up within Cue δ of the best hit withheld the whole cue (`ambiguous-margin`), and Cue δ is no longer a setting at all: the panel has no slider for it, and a `calibration.delta` that an older overlay stores is neither read nor changed. **Cue τ `0.66` and Cue hybrid w `0.78` are the package defaults since 5.1.20** (0.68 and 0.8 until 5.1.19), by decision of the maintainer, who runs these two values in the panel. On a replay of the maintainer's log — 28 inputs that carry evidence (fourteen questions, each a short and a long form) and 18 that should stay silent — τ 0.66 / w 0.78 answers 18 of 28 with 1 false alarm, where τ 0.68 / w 0.80 answers 12 with none: τ decides whether a question crosses the line, the weight how many unrelated inputs do (the long forms alone: 7 false alarms at w 0.70, none at w 0.78, both at τ 0.66). Earlier history: 5.1.16 chose 0.68 for a 0.8 cue weight because τ 0.70 — the 5.1.13 default — kept relevant input out as well (about 5 of 10 relevant queries; in live use a clearly relevant turn scored 0.686 and was dropped). Tune τ before touching the weight.

**A cue stays while it is the same memory; there is no time window.** The previous cue sits on the session surface as a user-role memory-cue message. On every real user turn the decision sees the cues still on the surface and asks whether the best hit is one of them. Identity follows the kind of hit: a Fact hit is the same memory as a visible cue that was a Fact hit for that Fact, and a Topic hit is the same memory as a visible cue that was a Topic hit for that Topic. When it is, the cue is kept where it is and nothing new is injected (`keptInContext`, reason `already-in-context`); when the best hit is a different memory of that kind, or nothing clears Cue τ, the old cue is retired and the new decision applies. A Topic cue lists its member Facts and a Fact cue names its parent Topic, but neither counts as the other kind of hit: after a Topic cue for a Topic, a Fact hit for one of its Facts is still a new cue, and after a Fact cue, a Topic hit for its parent is still a new cue. Each decision row records what the cue presented (`presented`), so a cue on the surface is identified by its logged text; a Topic cue also carries its `TopicKey` line. Until 5.1.16 the pre-step retired the previous cue at every turn while the decision log withheld the same memory for 30 minutes after an injection (`recent-duplicate`), so a memory cued shortly before a fold was neither in the context nor allowed back until the window expired. From 5.1.17 a cue that has left the context — folded away, or replaced by another memory — can be injected again on the very next turn, however recent it was. The session-less legacy resonance path follows the same rule: it withholds only pointers still visible in the context, and when the best memory is already there it keeps that cue (`withheldTop`) rather than showing the runner-up in its place.

**Rule Cue has no time window either.** Its pings last one turn — the next real user turn retires the previous rule cue — and until 5.1.16 a rule that had been shown was then held back for 30 minutes (`ruleCue.historyWindowMs`). From 5.1.17 whether a rule applies to the turn is the only question: a rule shown on an earlier turn is scored again on the next turn like any other and is shown whenever it is within the band. The old overlay key is accepted and ignored. With no window left, how well a rule matches the turn is the only thing that keeps it from coming back every turn, so the default Rule cue τ rises from `0.56` to `0.66` with it (replay below); the installer moves an overlay's `ruleCue.tau` to 0.66 while it still says 0.56 (the default until 5.1.16) or 0.62 (the value the maintainer ran in the panel before this release); any other value is kept.

The panel exposes six independent values:

- Recall τ: minimum score for the two best manual-recall hits (the band-bounded earliest/latest hits need not reach it), starting at `0.55`.
- Cue τ: automatic cue minimum score, for the best hit and for the second alike, starting at `0.66` since 5.1.20 (0.68 in 5.1.16–5.1.19, 0.70 in 5.1.13–5.1.15).
- Recall hybrid w: cosine share of the hybrid score for manual recall, starting at `0.65` (1 = cosine only, 0 = BM25 only). Sentence queries rank the same from 0.3 to 0.9; keyword-list queries need the lexical half and start losing display from 0.70.
- Cue hybrid w: cosine share for automatic cue, starting at `0.78` since 5.1.20 (`0.8` from 5.1.12 to 5.1.19).
- Rule cue τ: minimum cosine between the user turn and a `rules.md` / `habits.md` block, starting at `0.66` (0.56 before 5.1.17).
- Rule cue δ: band width below the best rule. Every rule within δ of the top score is injected together, so this value sets how many entries one turn carries; starting at `0.02` (slider track 0–0.2). 5.1.14 shipped 0.06.

Cue δ has no control since 5.1.20: until 5.1.19 it was the minimum lead of the best hit over the runner-up and a smaller lead withheld the whole cue.

These are validation starting points, not universal optima. Saving writes only the values that changed, applies them to the running process, and does not start a rebuild, call a provider, or write raw history.

Rule Cue has no weight slider, and a hybrid blend would not help: the BM25 half is max-normalized per query, so every message has a rule at 1.0 and the score floor becomes `1 − w`. On a replay of 237 live turns against the full rule corpus of each turn, w = 0.8 raised the trigger rate at τ 0.56 from 66% to 81% of turns and made the lexical winner the top rule in 136 turns. An independent lexical trigger (the share of a rule's distinctive tokens present in the message) does pick the right rule, but only on long messages the cosine gate already admits, so it is not part of the package. What the cosine gate mostly measures is message length: the best-rule cosine correlates with length (Spearman 0.84; median 0.67 for messages of 300+ characters against 0.46 for 10–25), and one rule ("改 rules.md 前先备份") was the top match in 80 of the 237 turns regardless of topic. So τ decides how often Rule Cue fires — 66% of turns at 0.56, 52% at 0.62, 31% at 0.66 — and δ decides how many entries a trigger carries: at δ 0.06 a trigger carried 4.35 entries on average and 66% carried four or more; at δ 0.02, 1.88 and 15%. Those trigger rates were measured with the 30-minute repeat window still in place. 5.1.17 removes the window, so the same log was replayed without it (240 turns at δ 0.02): τ 0.56 fires on 67% of turns with 1.30 rules per turn, 0.60 on 58% (1.10), 0.62 on 52% (0.98), 0.64 on 45% (0.73), 0.66 on 30% (0.43); with the window at 0.56 it fired on 34% (0.63). The window had suppressed 44 turns whose best rule scored between 0.60 and 0.70 (median 0.665); without the window the best rule still clears τ on 39 of them at 0.62 and on 24 at 0.66. **The default is 0.66.** With no window, the score alone decides whether a rule returns on the next turn, so the bar is set by the quality of the match rather than by how many rules survive it: losing some rules is accepted, the same information coming back every turn is not. At 0.66 a turn carries 0.43 rules — about what the windowed cue carried at 0.62 (0.40) — against 0.98 at 0.62 without the window.

**A fold is no longer lost to a checkpoint.** A rebuild leaves the state checkpoint at the session end of its run, so the first compaction inside the then-uncompacted tail carries a lower checkpoint than the state; until 5.1.16 the observer refused it and its summary never reached recall. From 5.1.17 the fold is written and the state checkpoint stays where it was. Every observed, skipped or failed fold is recorded in `citation-shadow/fold-observations.jsonl` (and logged with session, fold and range), and `memory_rebuild` has `catchup` to add a fold for a stored compaction summary that state lacks — from the summary text, with local embedding only. `resume` on a finished job returns its status instead of running again, and a staged fold whose cache identity went stale is generated again instead of failing the job.

The Cue weight is deliberately not 0.5. The BM25 half of the hybrid score is max-normalized per query, so every input has a score floor of `1 − w`; at `cueHybridWeight = 0.5` unrelated input such as “今天天气怎么样” or “继续” scored 0.66–0.75 on a frozen-snapshot sweep and passed the Cue τ 0.64 / δ 0.02 gates (4 of 5 unrelated queries), while at 0.8 none did and 7 of 10 relevant queries still triggered. Manual recall uses `0.65` (`rankBy: hybrid`, `topicWeight: 0.35`, `cueRankBy: hybrid`): On the same frozen snapshot, w = 0.65 kept all nine real targets displayed (one sentence query rose from rank 2 to 1; one keyword-list query fell from rank 3 to 4) while the BM25 floor dropped from 0.50 to 0.35; from 0.70 on, keyword-list queries start to lose display. An overlay written for 5.1.7 or earlier keeps its explicit cosine / 0.9 values until those five fields are migrated, and one migrated by 5.1.8–5.1.11 carries `hybridWeight: 0.5` and `cueHybridWeight: 0.5`, which the installer moves to 0.65 and 0.78 (the cue weight default since 5.1.20; 0.8 from 5.1.12 to 5.1.19); see [INSTALL.md](INSTALL.md).

**No per-turn provider calls.** From 5.1.16 the plugin no longer runs the legacy chunk-summary worker, which wrote one LLM summary and one vector per raw chunk into the fullseed base after every turn, nor the coverage/backfill subsystem that maintained that base. Nothing on the citation path read those summaries (citation recall, cue, `memory_related`, `read_seq_range` and `read_raw_chunk` use `citation-shadow/state.json` and the raw index), so they cost one provider call per turn for nothing. `fullseedEnqueue` and `fullseedWorker` are accepted and ignored. The legacy resonance fallback — used only by a session that has no citation state — still reads summaries written before the upgrade and no longer grows; rolling back to 5.0.x resumes that version's own worker.

Upgrading does not delete what earlier versions left behind, so the install guide ends its enablement section with a cleanup note: mood files (mechanism removed in 5.1.9) can be archived unconditionally; the legacy fullseed base, staging directories and queue (removed in 5.1.16) can be archived only for a session that already has a citation state, and `active.json` with `bases/` must go together. The files of the mechanisms removed in 5.1.21 (thread, tag, A/B/C/K, facets, history map) are not read by 5.1.21 and can be archived unconditionally. The panel's existing-vector count now comes from the citation state — one vector per Fact and per Topic — and counts the legacy index only for a session that has no citation state, so archiving the legacy base no longer makes the panel report that no vectors were observed.

## Install and upgrade

```text
npm install <path-to-theseus-whale-dsh-continuity-5.1.25.tgz> --ignore-scripts --no-audit --no-fund
```

Use only the scoped package `@theseus-whale/dsh-continuity`, with one Host bundle and one client entry. See [INSTALL.md](INSTALL.md) for backup, identity checks, cold-start acceptance, configuration, and rollback.

A 5.0.x legacy fullseed summary is not a 5.1.25 Topic / Fact memory. Enabling the new memory after a 5.0.x upgrade requires one explicit full `memory_rebuild` from completed folds and their raw natural turns. Memory generated by 5.1.1–5.1.4 (prompt v28) also needs one rebuild to obtain v31 Topic / Fact content; 5.1.5 and later share the v31 prompt, and routine code upgrades from there (including 5.1.23 or 5.1.24 → 5.1.25) do not require another rebuild or overlay migration. A failed, cancelled or interrupted v31 job from 5.1.23 or 5.1.24 can be resumed in place on 5.1.25 with the same `jobId`, reusing its staged fold prefix. A rebuild preserves the legacy fullseed base for rollback; after complete validation it writes and enables the independent `citation-shadow/state.json` used by citation recall and cue.

## Automatic session enrollment on preset selection

Selecting the Continuity preset through the Host switch endpoint also authorizes that session for citation memory. The Host merges the current `sessionId` into both `memory-resonance.json` and `unified-fold.json`, updates the running allowlists, and returns an `enrolled` or `already-authorized` result. No second confirmation dialog or manual JSON edit is required.

This is session-scoped enablement, not cross-session memory sharing. Enrollment changes only `sessionIds`; provider, model, thresholds, cue mode, and unrelated configuration are preserved. Both overlays must already be `enabled: true` (empty `sessionIds` arrays are allowed). Missing or disabled overlays, or `autoEnroll: false`, keep the feature off. The two writes are atomic as a pair: if the second write fails, the first overlay is restored and live state is not changed.

Installing or cold-starting with disabled overlays still preserves public default-off behavior. A newly enrolled empty session has no memory until its first completed fold; enrollment alone is not a recall result.

## Session-format protected-head guard

The first **surface** event must be a `system/message`, not necessarily the first event in the raw log. Structural events such as `step/start` may precede it. Continuity's per-step context carrier waits instead of appending its own `user/message` before that protected head exists. A later legal step retries the injection; no pending bootstrap is marked complete.

This is a per-session ordering guard, not a global feature switch and not a requirement that every message be a system message. It applies only to plugin-derived injections, not the actual user or Host events. It does not change recall, related, rebuild, correction, BGE, or the auto-enrollment behavior above.

## Retired mechanisms

The package keeps one memory chain, the one above. Earlier designs were switched off first and left the package later: mood in 5.1.9, the per-turn chunk-summary worker with its coverage and backfill maintenance in 5.1.16. 5.1.21 removes what was left of the thread and tag era and of the designs behind default-off switches:

- **Threads and tags.** The thread tool (`continuity`, twelve actions) and the tag system never ran under a stock install: the tool required `legacyAbcK: true`, the shipped preset set it to `false`, and no thread could be created since 5.0.0. Their modules, the `threads-tool` preset row, the tag store with every write path, the reminders that presumed a thread to save and the per-turn tag diagnostics are gone. What the era gave every install — the per-step rules carrier — stays under its own name (previous section); the name of its section on the wire, `continuity:threads`, is a persisted format name and is kept so that session logs written by earlier versions still read.
- **A/B/C/K recall with its tools** (`recall`, `recall_exact`, `memory_repair`, `concept_trial`, `concept_propose`), **B+C recall** (`bcRecall`), **facets**, the **extraction pre-step**, the **mechanical note** of 4.13, the **history map** and the **learning and training experiments**. Their modules, the `/dsh-continuity/bc.json` and `/dsh-continuity/facets.json` routes, the preset keys `legacyAbcK`, `safeMode`, `extraction`, `bcRecall` and `mechanicalNote`, and the three templates they owned are gone with them.

The 38 `exports` subpaths that pointed at these modules are removed as well (see the release notes). Files that earlier versions wrote under the continuity home — on a stock 5.1.20 install `probe.json`, `probe2.json`, `probe3.json`, `projection-state.json` and the per-session `history-map-probe.json`; on an install that goes back further also `tags.json`, `tags.md`, `threads.json`, `turn-tags.jsonl`, the `bc-index*` family, `concepts.md` / `cmap.md` / `keywords.md`, `bootstrap.json`, `training.json`, `audit-state.json` and the like — are no longer read and are not deleted; the install guide's cleanup note says how to archive them.

## Guides

Four Chinese guides ship inside the package under `guides/`:

- [Install and upgrade](guides/INSTALL-AND-UPGRADE.md): cold install, identity checks, overlay migration (the five hybrid fields), rollback.
- [Tools and runtime self-check](guides/TOOLS-AND-RUNTIME-SELFCHECK.md): what the loaded 5.1.25 toolchain should look like.
- [Memory rebuild operations](guides/MEMORY-REBUILD-OPERATIONS.md): probe, start, watch, accept; cancellation and recovery.
- [Verification report](guides/VERIFICATION-REPORT.md): what was and was not verified for this release.

[RELEASE-NOTES.md](RELEASE-NOTES.md) lists every change since 5.1.0. 5.0.x users should read the 5.1.0, 5.1.5, and 5.1.8 entries before upgrading.

## Host-only generation and storage boundary

All generation uses DSH Host `ctx.llm` and its configured provider/model. The calling LLM controls a job; it does not write fold summaries, spawn subagents, or supply an API key. This package contains no Node CLI, independent provider transport, credentials, real session IDs, private overlays, test logs, or model weights.

Rebuild reads only the authorized current session and writes staging, attempts, jobs, Topic bundles, and the independent citation state below that session's `turn-ping/citation-shadow` directory. Raw history and legacy bases are not deleted. Generation failures normally leave active state untouched; a failure during final activation still requires direct state inspection.

Local BGE embeddings run locally with `Xenova/bge-small-zh-v1.5`. **The package does not include that model and the memory chain does not download it: download four files (about 24.5 MB) once per machine, verify their SHA-256, and point `embeddingModel` at the directory, as described in [docs/MODEL.md](docs/MODEL.md). Without it there are no vectors — the plugin still loads and its tools are listed, but recall, the cue and rebuild fail at their first vector computation.** Local overlay examples and record-only/live boundaries are in [docs/PORTABILITY.md](docs/PORTABILITY.md).

## Requirements and verification baseline

```text
Node.js >=22
npm >=11
DSH Host supplies the declared peer packages
Local copy of Xenova/bge-small-zh-v1.5 when memory is enabled (not in the package: download it once per machine, docs/MODEL.md)
```

5.1.25 was tested with DSH `0.3.0-rc.4` in Electron Node mode with ASAR enabled. The declared DSH peer range remains `>=0.3.0-rc.3 <0.4.0`. The tests exercise the real session store, session query, and compaction base. Synthetic histories and stub model responses cover long-session rebuild and interrupted resume. See [verification](guides/VERIFICATION-REPORT.md) for the limits of these tests.
