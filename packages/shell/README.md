<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/shell

The model keeps one `bash` tool, and long builds (cargo, Julia, test suites) no longer block it.

```sh
pi install npm:@epicy/shell
```

`bash({ command, wait_s?, cwd? })` waits up to `wait_s` seconds (default `waitSeconds`, 120). A
command that is still running then **keeps running** as a background job, and the tool returns
`running` with a `jobId`. Quiet commands are never killed for being quiet.

Manage jobs with exact commands, handled by the plugin before any shell starts:

- `pi-job wait <jobId> [seconds]` — wait for the result.
- `pi-job stop <jobId>` — stop it (Pi's own process-tree kill).

When a background job finishes, the model is told **once**: at the next turn boundary, or — if Pi is
idle — in the TUI and with the next message. It never starts a model turn by itself.

- Runs through Pi's own shell backend and honours `shellPath`.
- Sets `GIT_TERMINAL_PROMPT=0`, `PAGER=cat`, `GIT_PAGER=cat`, `NO_COLOR=1`.
- Keeps the head and tail of each job's output within `maxLogMiB` and writes it to
  `~/.pi/agent/epicy/shell/<session>/<jobId>.log`.
- `/hjobs` lists the jobs. `@epicy/meter` shows the running count.

`~/.pi/agent/epicy/shell.json` (or `.pi/epicy/shell.json` in a trusted project):

```json
{ "enabled": true, "waitSeconds": 120, "earlyServerReturn": false, "maxLogMiB": 32 }
```

## Limits

- Jobs live in the Pi process: after a restart they are unknown, never killed by PID.
- Stopping a process tree on Windows is best effort.
- `earlyServerReturn: true` (returning early for dev servers) is not implemented yet.

MIT
