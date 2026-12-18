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
| `explorer`     | `read`, `grep`, `find`, `ls`                              | files and symbols    |
| `reviewer`     | the same, read-only                                       | file, line, severity |
| `web_searcher` | web search + fetch tools (e.g. `web_search`, `web_fetch`) | URL, version, date   |

- Add your own personas as Markdown files (see "Custom personas" below).
- The child runs on Pi's Agent Core with the parent's model, auth and tool pipeline
  (`ctx.executeTool()`), so Guard, validation and caches apply to every child tool call.
- A persona only narrows the parent's active tools: never `bash`, `write`, `edit` or
  `spawn_subagent`. Nested spawns are denied by the allowlist and by Guard.
- With `@epicy/guard` installed, a child is only given tools Guard could allow (Guard answers over
  `pi.events`; its rules are not copied here). Guard still checks every child call.
- `web_searcher` is available only when both a search-capability and a fetch-capability tool are
  usable; it gets no project AGENTS.md and no local tools.
- Local personas inherit project AGENTS.md once. The child uses the parent's model and thinking
  level unless the call (`model`, `thinking`) or the persona file says otherwise.
- `model` may name any model of the parent's provider. Another provider receives the task, project
  instructions and file contents, so that is your choice in `subagents.json` (user file only),
  never a persona's: `"providerPolicy": "allowlist"` with `"allowedModels": ["openrouter",
  "anthropic/claude-haiku-4-5", "groq/*"]`, or `"any-authenticated"` for any provider you are
  logged in to. The default is `"same-provider"`. With `--models` only those models (and the
  parent's) are allowed. A missing login shows up as the child's error text.
- At most `parallel` children run at once (default 2, max 4). Budgets: `maxTurns` (20), `maxSeconds`
  (180), final report 16 KiB. When a budget is hit the collected report is returned as `partial`.
- Cancelling the parent aborts in-flight model requests and web fetches; queued children never
  start, and nothing is retried after cancellation.
- `/hagents` shows which personas are usable right now and the queue.
- Events on `pi.events`: `harness.v1.child` (report metrics) and `harness.v1.agents` (running/queued).

`~/.pi/agent/epicy/subagents.json`:

```json
{
  "enabled": true,
  "parallel": 2,
  "maxTurns": 20,
  "maxSeconds": 180,
  "inheritAgents": true,
  "personas": ["explorer", "reviewer", "web_searcher"],
  "webTools": ["web_search", "web_fetch", "web_find"],
  "providerPolicy": "same-provider"
}
```

## Custom personas

Put a Markdown file in `~/.pi/agent/epicy/personas/<name>.md` (or `.pi/epicy/personas/<name>.md`
of a trusted project; the project file wins on the same name). A file is enabled by existing; a
file named `explorer`, `reviewer` or `web_searcher` replaces that built-in.

```markdown
---
tools: read, grep, ls
description: checks docs for claims the code does not support
model: openrouter/vendor/some-model
thinking: low
---

You check documentation against the code. Quote the line you checked.
```

- `tools` is required: some of `read`, `grep`, `find`, `ls`, or `web` (the web search and fetch
  tools, never mixed with local ones). A file can narrow what a child may do, never widen it: a
  child only gets what the parent has active and Guard allows.
- `description` is shown to the model next to the name. `model` and `thinking` are optional
  defaults for this persona. The body is the persona's instructions.
- Invalid files are reported at start and skipped. `/hagents` shows each persona's origin.

## Limits

- Children run in the parent process and share its event loop; there is no separate OS-level
  isolation. Recursive spawning, writable workers and persistent background agents are not
  supported in this version.

MIT
