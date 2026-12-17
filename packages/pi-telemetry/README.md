<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/pi-telemetry

Local, anonymous usage records for comparing harness setups: how long tools take, how they end, and
how many tokens each model request used. It never records prompts, arguments, file contents, paths,
commands or URLs, and it does not change what the model receives.

```sh
pi install npm:@epicy/pi-telemetry
```

- One JSONL file per session runtime in `~/.pi/agent/epicy/telemetry/<random id>.jsonl`.
- Tool records: name, `direct` or `nested` (called by another tool), duration, `ok` / `error` /
  `blocked` / `aborted`. Usage records: input, output, cache read/write tokens (`null` when unknown).
- Written in the background at the end of each turn; if the disk fails, the summary stays in memory.
- Files older than `retentionDays` are deleted at session start.

## Commands

- `/hstats` — this session's summary.
- `/hstats clear` — delete this session's file.

## Configuration

```json
{ "plugins": { "telemetry": { "enabled": true, "retentionDays": 14 } } }
```

## Limits

- Parallel tool times are summed, not merged.
- Records stay in memory for the whole session (no cap yet).

MIT
