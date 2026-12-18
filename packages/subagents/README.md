<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/subagents

`spawn_subagent({ agent, task, model?, thinking? })` hands one job to a persona running **in-process**
with an isolated context and returns its report. The child never sees this conversation — only the
task — so exploration and research do not fill the parent's context.

```sh
pi install npm:@epicy/subagents
```

| Persona        | Tools                                                     | Reports              |
| -------------- | --------------------------------------------------------- | -------------------- |
| `explorer`     | `read`, `grep`, `find`, `ls` (+ `search`)                 | files and symbols    |
| `reviewer`     | the same, read-only                                       | file, line, severity |
| `web_searcher` | web search + fetch tools (e.g. `web_search`, `web_fetch`) | URL, version, date   |

- The child runs on Pi's Agent Core with the parent's model, auth and tool pipeline
  (`ctx.executeTool()`), so Guard, validation and caches apply to every child tool call.
- A persona only narrows the parent's active tools: never `bash`, `write`, `edit` or
  `spawn_subagent`. Nested spawns are denied by the allowlist and by Guard.
- `web_searcher` is available only when both a search-capability and a fetch-capability tool are
  usable; it gets no project AGENTS.md and no local tools.
- Local personas inherit project AGENTS.md once. Same model and thinking level as the parent unless
  the call says otherwise (provider must stay the same).
- At most `parallel` children run at once (default 2, max 4). Budgets: `maxTurns` (20), `maxSeconds`
  (180), final report 16 KiB. When a budget is hit the collected report is returned as `partial`.
- Cancelling the parent aborts in-flight model requests and web fetches; queued children never
  start, and nothing is retried after cancellation.
- `/hagents` shows which personas are usable right now and the queue.
- Events on `pi.events`: `harness.v1.child` (report metrics) and `harness.v1.agents` (running/queued).

```json
{
  "plugins": {
    "subagents": {
      "enabled": true,
      "parallel": 2,
      "maxTurns": 20,
      "maxSeconds": 180,
      "inheritAgents": true,
      "personas": ["explorer", "reviewer"],
      "webTools": ["web_search", "web_fetch", "web_find"]
    }
  }
}
```

## Limits

- Children run in the parent process and share its event loop; there is no separate OS-level
  isolation. Recursive spawning, writable workers and persistent background agents are not
  supported in this version.

MIT
