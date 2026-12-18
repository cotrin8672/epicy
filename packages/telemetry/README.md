<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/telemetry

Local, anonymous usage records for comparing harness setups: how long tools take, how they end, and
how many tokens each model request used. It never records prompts, arguments, file contents, paths,
commands or URLs, and it does not change what the model receives.

```sh
pi install npm:@epicy/telemetry
```

- One JSONL file per session runtime in `~/.pi/agent/epicy/telemetry/<random id>.jsonl`.
- Tool records: name, `direct` or `nested` (called by another tool), duration, `ok` / `error` /
  `blocked` / `aborted`. Usage records: input, output, cache read/write tokens (`null` when unknown).
- Guard records: allow / ask / deny and direct / nested. Web records: op, latency, outcome, cache
  hit, rate limit and byte sizes. Context records: decision, candidate, mask mode, saved tokens and
  estimate error, plus compaction start/success/failure. Subagent records: role, requests, startup
  and total time, outcome and tokens (kept separate from parent tokens to avoid double counting).
- Written in the background at the end of each turn; if the disk fails, totals stay in memory.
- Totals are updated incrementally; detailed in-memory history is a 1000-record ring buffer and the
  complete history stays in the JSONL file.
- Files older than `retentionDays` are deleted at session start.

## Commands

- `/hstats` — this session's summary.
- `/hstats clear` — delete this session's file.

## Configuration

`~/.pi/agent/epicy/telemetry.json`:

```json
{ "enabled": true, "retentionDays": 14 }
```

## Limits

- Parallel tool times are summed, not merged.
- Detail records older than the ring buffer are only on disk, not in `/hstats`.

MIT
