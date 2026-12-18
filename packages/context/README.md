<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/context

Predicts when trimming old tool results will usefully delay Pi's compaction, records what it would
save, and — when enabled — masks those results in the model-visible context.

```sh
pi install npm:@epicy/context
```

At the end of every turn (W = context window, R = reserve tokens, U = tokens used, G = recent
growth per turn, S = tokens old tool results could free):

| Condition                                             | Decision                                         |
| ----------------------------------------------------- | ------------------------------------------------ |
| window or usage unknown, compaction off or running    | none                                             |
| U ≥ W − R                                             | left to Pi's compaction                          |
| threshold more than ~3 turns away (H > min(3G, 0.2T)) | none                                             |
| S < max(2G, 0.05T)                                    | insufficient                                     |
| otherwise                                             | candidate (`shadow`: record only; `apply`: mask) |

- Token sizes use Pi's own `estimateTokens`, including images and the actual stub size; the gap to
  reported usage is recorded as `estimatedError`. Per-model `compaction.modelOverrides` are read.
- Rule-based protection: current turn, subagent reports, unresolved errors, recent test results,
  the read that grounds an edit and the newest `keepRecentTokens` of output. Old reads, search
  results, logs, web pages and duplicates are candidates (duplicates first).
- `mode: "apply"` appends `context_edit` entries for the next request only; the raw session stays
  untouched, tool-call/result pairing is kept, and at most `maxBatchesPerEpoch` batch is applied
  until the next successful compaction. A failed compaction does not trigger a retry batch.
- Each decision is stored as a session entry that is never sent to the model, and emitted as
  `harness.v1.context` / `harness.v1.mask` for telemetry and meter. `/hcontext` shows the last one.

```json
{
  "plugins": {
    "context": {
      "enabled": true,
      "mode": "shadow",
      "lookback": 8,
      "leadTurns": 3,
      "minSavedTurns": 2,
      "maxBatchesPerEpoch": 1
    }
  }
}
```

## Limits

`apply` is opt-in and replaces message content only (tool-result metadata stays in the raw session).
Manual LLM summarization is left to Pi's standard compaction.

MIT
