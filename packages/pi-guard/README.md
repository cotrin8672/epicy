<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/pi-guard

Checks every tool call before it runs — including calls made by other tools (Code Mode) — and
allows, asks or denies it.

```sh
pi install npm:@epicy/pi-guard
```

| Call                                                    | trusted                                   | restricted |
| ------------------------------------------------------- | ----------------------------------------- | ---------- |
| `read`, `grep`, `find`, `ls`, `search` inside the roots | allow                                     | allow      |
| `write`, `edit`, `apply_patch` inside the roots         | allow                                     | allow      |
| any of them outside the roots                           | ask                                       | deny       |
| `.env*`, `.ssh/`, `.git/`, `*.pem`, `*.key`, `id_rsa*`  | ask                                       | deny       |
| `bash` / `powershell`                                   | ask only for clearly destructive commands | deny       |
| tools declaring `readOnlyHint`, tools in `allowTools`   | allow                                     | allow      |
| any other tool                                          | ask                                       | deny       |

- Settings are read from `~/.pi/agent/harness.json` only: a project file can never relax the guard.
- An invalid `plugins.guard` section denies every tool call instead of turning the guard off.
- Paths are resolved through symlinks/junctions; comparison ignores case on Windows. A path that
  cannot be resolved is denied.
- Without a UI (print/JSON mode) every "ask" is a deny. An approval covers one call only.
- `/hguard` shows the effective settings.

```json
{
  "plugins": {
    "guard": {
      "enabled": true,
      "mode": "trusted",
      "nonInteractive": "denyOnAsk",
      "roots": [],
      "allowTools": []
    }
  }
}
```

## Limits

Guard protects Pi's tool path. It cannot see what a shell command, an MCP server or another
extension does on its own, so `restricted` is not a sandbox.

MIT
