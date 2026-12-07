# Continuity panel

Runtime indicators are read-only and read `/dsh-continuity/state.json` from the Host.
The only panel write operation is saving the six memory values below. The
panel never writes indexes or raw records, calls a provider, or approves a migration.

## Memory thresholds

`/dsh-continuity/memory-settings.json` exposes independent slider + numeric-input
controls for Recall τ (minimum score for the two best manual-recall hits; the band-bounded earliest/latest hits need not reach it), Cue τ
(automatic injection minimum score, for the best hit and the second alike;
default 0.66 since 5.1.20, 0.68 in 5.1.16–5.1.19), Recall hybrid w (cosine
share of the manual-recall hybrid score, default 0.65), Cue hybrid w (cosine
share of the automatic-cue hybrid score, default 0.78 since 5.1.20, 0.8 before), Rule cue τ (minimum cosine
between the user turn and a rules/habits block, default 0.66 since 5.1.17, 0.56
before), and Rule cue δ
(band width below the best rule; every rule within δ of the top is injected
together; slider track 0–0.2, step 0.005; default 0.02 since 5.1.15, 0.06 in 5.1.14). Recall has no δ control.
The panel has no Cue δ slider since 5.1.20: until 5.1.19 it was the minimum lead
of the best hit over the runner-up, the automatic cue does not read δ, and a
`calibration.delta` that an older overlay stores is left as it is.
Cue's internal 0.55 presentation prefilter is fixed and does not follow Recall τ.
Both weight sliders show a "Cosine x% · BM25 y%" readout and only take effect while
the corresponding `rankBy` / `cueRankBy` is `hybrid`. Rule Cue is pure cosine and
has no weight row.

Saving posts only the values that changed and writes just those fields —
`citationShadow.recallTau`, `citationShadow.calibration.tau`,
`citationShadow.hybridWeight`,
`citationShadow.cueHybridWeight`, `ruleCue.tau`, and `ruleCue.delta` (the
`ruleCue` object is created when the overlay has none) — to the configured
local JSON overlay using a temporary file and rename, then mutates the
already-resolved runtime object so the current Host observes the values without
a restart; Rule Cue re-reads its gates on every turn. Other configuration,
including calibration status, `rankBy`, `ruleCue.mode`, `ruleCue.liveSessionIds`,
and injection enablement, is preserved. The panel shows save errors and whether
the running process accepted the update. A `calibration.delta` that an older
overlay stores is carried along unchanged; a save never writes one.
Values are loaded on mount and on explicit reload/save, not polled over
in-progress edits.

## Preserved working sections

### Compaction waterlines

The existing waterline bar and policy values remain: setpoint, high, low,
emergency, protect, maximum per pass, and minimum action. Values come from the
mounted engine policy.

### Current model window

The projection uses the active model route and current compaction policy. It is
a diagnostic projection, not a claim that a fold occurred.

### Runtime status

Shows the resolved model route, the configured BGE model and existing vector
count, write-time index record/reconcile counts, authorized session count, and
recent errors. Since 5.1.16 the vector count comes from the citation state — one
vector per Fact and per Topic of the session's folds — because the legacy fullseed
index it used to count is no longer maintained; that index is counted only for a
session that has no citation state yet. Model metadata resolution is not presented as a successful model
call; existing vectors are not presented as a fresh embedding probe.

### Tool catalog

Lists only Continuity tools actually observed in Host schemas. Each row reads
its Chinese `help`, description, and parameter names from that registered tool;
there is no handwritten tool-name list or parallel usage-note table. If the Host
omits the custom `help` field, the same text is recovered from the standardized
`[dsh-continuity]` description prefix. With no observed Continuity schema the
catalog is intentionally empty rather than displaying stale placeholder tools.
Every listed tool also accepts `action="help"` and returns the same help text
without reading a session, calling a provider/embedder, or writing state.

The catalog cannot list a tool the preset does not register. From 5.0.0 to
5.1.16 `session_log` was registered only under `legacyAbcK: true`, so a stock
install never showed it; from 5.1.17 it is registered unconditionally and its
row — keyword search over the session's own raw text — appears with the other
Continuity tools, as does `memory_settings` (5.1.17), the session's own view of
the switches and its allowlist entry. The catalog lists thirteen tools on a
stock 5.1.17 install once each has been observed. The six legacy tools (`continuity`, `recall`, `recall_exact`,
`memory_repair`, `concept_trial`, `concept_propose`) were never registered by the shipped preset; their code left the package in 5.1.21, and
`legacyAbcK`, the switch that once registered them, went with it.

## Session-local history stays out of the global panel

Fold records belong to their individual sessions. The global plugin panel does
not show a cross-session "recent folds" card or imply that sessions share a fold
history.

## Removed obsolete UI

The old A/B/C/K cards, right-sidebar registrations, old instructional copy, and
historical runtime-version notes are not part of this panel. Removing those
obsolete sections must not remove the waterline or projection.

The client requires only `slots` and `locale`; it does not wait for obsolete
right-sidebar services before mounting the main panel.

## Errors and refresh

Host route failures show the actual error and a reload action. Refreshing the
panel never starts a provider, migration, index write, or raw-record write.
