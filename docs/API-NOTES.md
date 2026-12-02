# API notes — 5.1.15

## Web routes

```text
GET /dsh-continuity/current.json
GET /dsh-continuity/state.json        diagnostic state
GET /dsh-continuity/bc.json           legacy, not used by panel
GET /dsh-continuity/facets.json       legacy, not used by panel
GET|HEAD|POST /dsh-continuity/memory-settings.json
```

The current panel uses `/dsh-continuity/state.json` for read-only runtime state.
The memory-settings route is the sole threshold editor and never starts provider
work. `POST` accepts a JSON object containing only finite `[0,1]` numbers under
`recallTau`, `cueTau`, `cueDelta`, `hybridWeight`, `cueHybridWeight`,
`ruleCueTau`, and `ruleCueDelta` (one or more fields). It preserves every other
local-overlay field — including a weight or Rule Cue gate the patch did not name —
writes the JSON atomically, and applies the patched values to the mounted
runtime. The two Rule Cue gates are stored in the top-level `ruleCue` object
(`tau`, `delta`; created when absent) and are re-read by the pre-step on every
turn. It cannot enable injection, alter calibration status, change
`ruleCue.mode` or `ruleCue.liveSessionIds`, select a provider or `rankBy`,
rebuild memory, or modify raw history.

## Host tools

Every registered Continuity tool accepts:

```text
{ action: "help" }
```

It returns the Chinese `HELP` text owned by that tool's implementation module before resolving session, rebuild, provider, embedder, or storage dependencies. Help performs no Host generation, embedding, session read, or state write. The standardized Host description and the dynamic panel catalog use the same text. Normal operation schemas retain their own required fields; complete, mutually exclusive `oneOf` object branches add help without making ordinary arguments optional. The schemas use only the Host-enforced JSON Schema subset; range and identity details remain documented and are enforced by tool implementations where necessary.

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
read_seq_range({ fromSeq, toSeq })
read_raw_chunk({ chunkId, byteOffset?, maxBytes? })
```

`read_seq_range` byte limits are factory/runtime configuration, not a tool input. `read_raw_chunk` retains its shown compatibility inputs. `session_log`, `session_asset`, `child_asset`, and `ptc_handoff` also support help; consult their own returned text and actual schemas for operation-specific fields.

`memory_rebuild` is scoped to the calling session and delegates all summary generation to Host `ctx.llm`. `probe` writes nothing. `start` creates one shadow job; after complete catch-up coverage, it writes and enables the independent `citation-shadow/state.json` without replacing the legacy fullseed base. There is no Node CLI or external provider module boundary.

## Recall/cue presentation

Citation recall and cue headers include measured `performance.now()` elapsed time in seconds with two decimals; if timing is unavailable they say it was not recorded rather than displaying zero. Cue decisions also persist `elapsedMs`. Hit and no-hit recall output use the same header and short footer. The footer names only `memory_rebuild`, `memory_recall`, `memory_related`, `read_seq_range`, `memory_correction`, `memory_forget`, and `memory_restore`, and directs the caller to `action="help"`; full tutorials are not repeated after every retrieval. Recall and cue rank by hybrid by default (`rankBy: hybrid`, `hybridWeight: 0.65`, `topicWeight: 0.35`; cue uses `cueRankBy` / `cueHybridWeight: 0.8`); Recall τ applies to the best candidate only. Each Fact hit ends with its own raw references (`[seq a-b｜turn-…]`), and a Topic shared by several hits is written once. No ranked-candidate list is printed by default; `memory_recall({ query, showMatches: true })` appends one (at most 10 rows: score, cosine, bm25, raw references, text excerpt, `*` marks a displayed hit) and the automatic cue never carries it. `citationExpand` is a legacy input that is still accepted but no longer changes the display. Automatic cue shares the ranking but not the presentation: it injects only the best hit (`citationShadow.cueMaxHits`, default `1`, allowed `2`); a second hit must clear Cue τ on its own and carry a Topic identity different from the best hit, and the cue never includes the earliest/latest slots. Cue decision logs record `cueMaxHits` and `presentationHits`.

## Citation-shadow storage and forgetting flags

Each session stores its projected Topics and Facts in `sessions/<sessionId>/turn-ping/citation-shadow/state.json` under the configured DSH home. Inside the versioned payload, each fold has `topics[]` for Topic text, identity, vectors, and membership accounting, and `units[]` for Fact text, identity, source references, parent TopicKey, and vectors. The adjacent `forgotten.json` is the intention journal used by restore and rebuild; `topic-bundles/` contains disposable presentation caches. Neither is the primary Topic/Fact store.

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
