<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/pi-subagents

`spawn_subagent({ agent, task, model?, thinking? })` hands one job to a persona running in a
**separate Pi process** and returns its report. The child never sees this conversation — only the
task — so exploration and research do not fill the parent's context.

```sh
pi install npm:@epicy/pi-subagents
```

| Persona        | Tools                                                   | Reports              |
| -------------- | ------------------------------------------------------- | -------------------- |
| `explorer`     | `read`, `grep`, `find`, `ls` (+ `search`)               | files and symbols    |
| `reviewer`     | the same, read-only                                     | file, line, severity |
| `web_searcher` | only `webTools` (e.g. `web_fetch` from `@epicy/pi-web`) | URL, version, date   |

- A persona only narrows the parent's active tools: never `bash`, `write`, `edit` or
  `spawn_subagent`. A child cannot start another child.
- The child runs in the same directory, so it follows the same AGENTS.md.
- Same model and thinking level as the parent unless the call says otherwise.
- At most `parallel` children run at once (default 2, max 4); stopping the parent stops them and
  never starts the queued ones.
- The answer (≤ 16 KiB) starts with `completed`, `partial`, `cancelled` or `failed`.
- `/hagents` shows which personas are usable right now and the queue.

```json
{
  "plugins": {
    "subagents": {
      "enabled": true,
      "parallel": 2,
      "inheritAgents": true,
      "personas": ["explorer", "reviewer"],
      "webTools": ["web_search", "web_fetch"]
    }
  }
}
```

## Limits

- The child is started as `node <pi cli> --mode json -p`; Pi hosts that do not run from the pi CLI
  are not supported yet.
- A failed child reports its exit code, not its error output.

MIT
