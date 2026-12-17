<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/pi-context

Measures, in long sessions, when trimming old tool results would usefully delay Pi's compaction.
This release is **shadow mode only**: it decides and records, and never changes what the model sees.

```sh
pi install npm:@epicy/pi-context
```

At the end of every turn (W = context window, R = reserve tokens, U = tokens used, G = recent
growth per turn, S = tokens old tool results could free):

| Condition                                             | Decision                                        |
| ----------------------------------------------------- | ----------------------------------------------- |
| window or usage unknown, compaction off or running    | none                                            |
| U ≥ W − R                                             | left to Pi's compaction                         |
| threshold more than ~3 turns away (H > min(3G, 0.2T)) | none                                            |
| S < max(2G, 0.05T)                                    | insufficient                                    |
| otherwise                                             | candidate (recorded, `harness.v1.mask` emitted) |

Each decision is stored as a session entry that is never sent to the model. `/hcontext` shows the
last one with its numbers.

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

`"apply"` mode (actually trimming) is a later release. Per-model compaction overrides are not read.

MIT
