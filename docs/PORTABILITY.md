# Local-only configuration overlay

The published package contains no real session IDs, user home paths, credential paths, private overlays, raw state, or model weights. Local installations use unpublished files under the continuity home:

```text
~/.dsh/continuity/local/memory-resonance.json
~/.dsh/continuity/local/unified-fold.json
```

They control separate paths:

- `memory-resonance.json`: retrieval, citation runtime, cue, rebuild, correction, optional legacy fullseed compatibility, and injection boundaries.
- `unified-fold.json`: completed-fold observation and subsequent citation Topic / Fact vectors.

Public defaults are off. A missing overlay disables the feature; malformed JSON is an error; an enabled overlay with omitted or empty `sessionIds` must not expand to all sessions.

## Current citation minimum: record-only

The following is the recommended starting point for a new citation-only installation. Merge fields into an existing local file rather than overwriting unrelated settings:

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
  "sessionIds": ["<local-session-id>"],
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

`provider` and `model` select the existing DSH Host route. No `credentials`, endpoint, direct-provider flag, or plugin-specific API key is read. Authentication remains in DSH. `fullseedEnqueue` and `fullseedWorker`, present in overlays written before 5.1.16, are accepted and ignored: the per-turn chunk-summary worker they enabled no longer exists. In a unified-fold or `citationShadow` overlay the route is named `providerId`; from 5.1.17 a string `provider` there is read the same way (until 5.1.16 it was ignored and the default route was used). An injected provider function keeps the `provider` key in engine-internal configuration.

The absolute local model directory must provide the required `Xenova/bge-small-zh-v1.5` files, including `config.json`, tokenizer files, and `onnx/model_quantized.onnx`. Model weights are never bundled and the memory chain does not download them: each machine needs the four files downloaded once and verified by SHA-256, with `embeddingModel` naming that absolute directory. See [MODEL.md](MODEL.md).

The thresholds `0.55 / 0.66` and the hybrid weights (recall `0.65`, cue `0.78`) are validation starting points since 5.1.20 (Cue τ / cue weight were 0.68 / 0.8 from 5.1.16 to 5.1.19, τ 0.70 in 5.1.13–5.1.15). Facts and Topics are ranked in one list (since 5.1.20) and the same rule fills the first two slots of recall and of the cue: the best hit, then the next row of either kind that clears τ outside the best hit's Topic. Recall τ gates both recall hits alike (the band-bounded earliest/latest slots need not clear it); Cue τ gates the best automatic-cue hit and its second hit clears the same τ; Cue δ is no longer a setting since 5.1.20 (a stored `calibration.delta` is left untouched); the weights set the cosine share of each path's hybrid score. They are independent and are not universal quality guarantees. Rule Cue (opt-in `ruleCue` at the top level of the same overlay) uses pure cosine with its own gates, `ruleCue.tau = 0.66` (0.56 before 5.1.17) and `ruleCue.delta = 0.02` (0.06 before 5.1.15); both are editable from the panel alongside the four citation values, while `ruleCue.mode` and `ruleCue.liveSessionIds` stay hand-edited. Rule Cue has no repeat window: whether a rule applies to the turn is the only question, so a rule shown on an earlier turn is shown again on the next turn it applies to. `ruleCue.historyWindowMs` (the 30-minute window until 5.1.16) is accepted and ignored.

`record-only` logs hypothetical cue decisions with no automatic context delivery. It is the required mode for initial rebuild, retrieval, and cue-sample acceptance.

## Automatic enrollment on Continuity preset selection

Selecting Continuity through the Host switch endpoint automatically merges the current session into both overlays' `sessionIds`. This is the normal enrollment path; no extra confirmation dialog and no manual JSON editing are required. Empty arrays are supported for first use, and repeated selection is idempotent.

Enrollment changes only the allowlist and its live runtime objects. Provider/model settings, thresholds, cue mode, calibration, and all other fields are preserved. Both overlays must already be `enabled: true`; missing/disabled overlays or `autoEnroll: false` remain off. If the second overlay write fails, the first is rolled back and live state is unchanged.

The agent-side `memory_settings` tool (5.1.17) reaches the same two functions for its own session only: `enroll` is this enrollment without the preset switch, `release` removes the session from both lists and refuses when it is the last listed session of either (an empty memory-resonance list admits every session). The tool reports the switches and the session's membership and never changes a global switch, a threshold, the injection boundary or a live-session list.

This is per-session enablement, not cross-session memory sharing. The newly enrolled session still reads only its own citation state, and it has no Topic/Fact memory until its first completed fold.

## First-surface protected-head guard

Continuity's per-step context carrier waits until the first **surface** event is a `system/message`. Structural events such as `step/start` may come first in the raw log. If no protected head exists, the carrier is skipped and retried later rather than writing a potentially unrestorable session.

The guard applies only to plugin-derived `user/message` writes. It does not change the real user, Host output, citation state, recall, related, correction, BGE, or automatic enrollment.

## Live citation delivery: separate explicit step

Only after rebuild, raw-evidence readback, and record-only sample acceptance, merge the following for a specifically authorized session:

```json
{
  "boundaries": {
    "allowLiveInjection": true
  },
  "citationShadow": {
    "cueMode": "live",
    "liveSessionIds": ["<local-session-id>"],
    "calibration": {
      "status": "ready",
      "tau": 0.66
    }
  }
}
```

Actual delivery also requires citation and cue enablement, a best hit that clears Cue τ, duplicate suppression, and other runtime gates. `wouldInject`, `injected`, and `injectionMode` describe different stages; a decision record alone is not proof of provider-request delivery.

## Unified fold observer

To let later completed folds enter citation memory, configure the same authorized session and local embedding model:

```json
{
  "enabled": true,
  "sessionIds": ["<local-session-id>"],
  "providerId": "deepseek-official",
  "model": "deepseek-flash",
  "embeddingModel": "<absolute-local-model-directory>",
  "citationShadow": {
    "enabled": true,
    "embeddingModel": "<absolute-local-model-directory>"
  }
}
```

The observer consumes a summary already returned by Host compaction and makes no extra LLM call for retrieval. It computes and validates both Fact and Topic vectors. Missing or invalid Topic / reference structure is recorded as a gap rather than silently converted into a valid citation result.

## Legacy fullseed compatibility

The older fullseed fields remain for installations that intentionally retain legacy behavior; they are not the Topic / Fact main chain:

```json
{
  "fullseedEnqueue": true,
  "fullseedWorker": true,
  "retrieval": {
    "prototype": {
      "enabled": false
    }
  },
  "autoRecall": {
    "mode": "quiet"
  }
}
```

`fullseedEnqueue` records completed turns with stable queue IDs; `fullseedWorker` consumes that queue. Legacy retrieval can use signed `window`, summary chunks, cursor pagination, and quiet automatic recall. Those parameters do not belong to citation `memory_related`, and citation cursor input is rejected.

For a new citation-only installation, keep both legacy worker switches false. Preserve any existing legacy base for rollback even when its worker is disabled. When citation runtime and state are available, recall is citation-only and citation errors are explicit rather than hidden by a legacy fallback.

## DSH 0.3 Host boundary

5.1.23 declares DSH peers `>=0.3.0-rc.3 <0.4.0`. The Host tool catalog is read through `getAll(scope)` on rc3 (with a defensive `schemas(scope)` fallback), and the preset names `@deepseek-ai/dsh-tool-registry-ptc`; the native registry comes from `dsh-base`. Compaction continues to inherit the Host's answered-route, request-header, and agent-option routing plus its initial-system protection. These are code/package compatibility changes only: they do not alter the overlay schema or move any overlay value.

## Rebuild and storage boundary

A 5.0.x fullseed summary cannot be used directly as a 5.1.25 Topic / Fact. Enabling the new memory requires one explicit Host `memory_rebuild` from completed folds and raw natural turns. Routine code or threshold changes do not automatically require another rebuild.

5.1.25 keeps the overlay schema, thresholds, `citation-shadow/v2` storage format, `citation-unit/v3` schema, `alignment-v2` alignment, and `citation-fold-shadow-v31-identity` prompt unchanged; 5.1.23 or 5.1.24 → 5.1.25 requires no rebuild and no migration. One optional rebuild key is honored: `citationShadow.probeTimeoutMs` (positive integer milliseconds, default `600_000`) sets the internal probe budget inside the 15-minute tool timeout ceiling (`timeoutMs = 900_000`). It never affects background `start`/`resume` jobs. A failed, cancelled or interrupted v31 job written by 5.1.23 or 5.1.24 can be resumed on 5.1.25 under the same `jobId`; staged folds whose cache key still matches are reused without provider calls, and `originModel` / `mixedProviders` / `lastResumedWith` record any model change honestly.

The rebuild writes only beneath the authorized session's `turn-ping/citation-shadow` area and preserves raw events and legacy bases. After complete verification it enables the independent citation state for recall and cue; it does not activate a legacy fullseed base.

## Disable and recover

```text
remove or rename the relevant local overlay
cold-start -> public default disabled again
change only the local file; never edit the public package
restore a known-good profile/package backup for code rollback
preserve raw logs, old bases, citation state, jobs, attempts, and diagnostics
```

Do not hand-edit state or job JSON as a migration interface. Deterministic early citation schema migration and a 5.0.x fullseed format upgrade are different operations; the latter requires the Host rebuild flow.
