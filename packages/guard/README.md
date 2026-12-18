<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/guard

Checks every tool call before it runs — including calls made by other tools (Code Mode, subagents,
extensions) — and allows, asks or denies it by capability.

```sh
pi install npm:@epicy/guard
```

| Capability         | Tools                                    | trusted                   | restricted                        |
| ------------------ | ---------------------------------------- | ------------------------- | --------------------------------- |
| `filesystem.read`  | `read`, `grep`, `find`, `ls`             | allow inside roots        | allow inside roots                |
| `filesystem.write` | `write`, `edit`, `apply_patch`           | allow inside roots        | allow inside roots                |
| `shell.execute`    | `bash`, `powershell`                     | allow, ask if destructive | deny                              |
| `network.search`   | `web_search`, approved Exa MCP search    | allow                     | only configured `web.searchHosts` |
| `network.fetch`    | `web_fetch`, `web_find`, MCP fetch/crawl | allow public HTTPS        | only configured `web.fetchHosts`  |
| `agent.spawn`      | `spawn_subagent`                         | allow (never nested)      | allow (never nested)              |
| unknown            | any other tool                           | ask                       | deny                              |

- `.env*`, `.ssh/`, `.git/`, `*.pem`, `*.key`, `id_rsa*` are sensitive: ask in trusted, deny in
  restricted. Paths outside the roots ask/deny the same way.
- `web_fetch({ ref })` is judged by the URL the ref points to (asked from `@epicy/web`), so a ref
  to a listed host passes in restricted mode and any other ref is denied like that URL.
- Other plugins never read `guard.json`: they ask Guard over `pi.events`
  (`harness.v1.guard.check` for web redirects, `harness.v1.guard.usable` for subagent tools).
- `readOnlyHint` is unverified auxiliary metadata: it never allows an unknown tool. Use
  `allowTools` to register a specific tool.
- `network.fetch` denies local network, local hostnames and cloud metadata in both modes; only
  public HTTPS URLs without credentials pass. DNS results are checked again by `@epicy/web` before
  each connection.
- Settings are read from `~/.pi/agent/epicy/guard.json` only: a project file can never relax the guard.
- An invalid `guard.json` denies every tool call instead of turning the guard off.
- Paths are resolved through symlinks/junctions; comparison ignores case on Windows. A path that
  cannot be resolved is denied.
- Without a UI (print/JSON mode) every "ask" is a deny. An approval covers one call only.
- `/hguard` shows the effective settings.

`~/.pi/agent/epicy/guard.json`:

```json
{
  "enabled": true,
  "mode": "trusted",
  "nonInteractive": "denyOnAsk",
  "roots": [],
  "allowTools": [],
  "web": { "searchHosts": [], "fetchHosts": [] }
}
```

## Limits

Guard protects Pi's tool path. It cannot see what a shell command, an MCP server or another
extension does on its own, so `restricted` is not a sandbox. A subagent's tools are the
intersection of the parent's active tools, the persona allowlist and these rules, and every child
call is re-checked with its real path or URL.

MIT
