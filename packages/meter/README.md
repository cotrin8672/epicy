<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/meter

Lets the model see how much room it has left. After every turn that continues with tool results,
one hidden line is added for the next model request:

```text
Context 42% · 8m12s · 23 turns
Context 42% · 8m12s · 23 turns · Agents 2/2
Context 86% · ~3 turns remaining
```

- `turns` and `elapsed` count from the start of the current request.
- `Agents` appears only while `@epicy/subagents` reports running/queued children; `Jobs` only when
  `@epicy/shell` reports background jobs.
- Near Pi's compaction threshold the meter switches to the estimated remaining turns.
- Unknown values are left out, never guessed. The system prompt is never changed for the display,
  and it never starts an extra model request.

```sh
pi install npm:@epicy/meter
```

## Commands

`/hmeter model` (default), `/hmeter tui` (status bar only), `/hmeter off` — for the current session.

## Configuration

`~/.pi/agent/harness.json` (or `.pi/harness.json` in a trusted project):

```json
{ "plugins": { "meter": { "enabled": true, "delivery": "model", "showJobs": true } } }
```

MIT
