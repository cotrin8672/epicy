<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/search

A smarter `grep` for Pi. It **replaces** Pi's `grep` tool with the same parameters, backed by
ripgrep, so one busy file cannot fill the result: every file gets one line before any file gets a
second.

```sh
pi install npm:@epicy/search
```

- Parameters are Pi's: `pattern`, `path`, `glob`, `ignoreCase`, `literal`, `context`, `limit`.
  Pi does not enable `grep` by default; this plugin turns it on.
- At most `limit` matches (default 50), `perFile` per file (default 5); long lines are shortened.
  Context lines are printed with `-` (matches with `:`), separated by `--`.
- When rg stopped early or a file hit `perFile`, the result says "more may exist" instead of a total.
- "No matches" is a normal result; a broken regex or missing path is an error with rg's message.
- Respects `.gitignore`. Hidden files are searched, except `.git` and secrets (`.env*`, `.ssh`,
  `*.pem`, `*.key`, `id_rsa*`), which are never searched through a directory walk.
- `rg` gets an argument array, never a shell string, so `-foo`, spaces and Japanese just work.
- Uses `rg` from PATH, or the copy Pi downloaded to `~/.pi/agent/bin`. Without rg, Pi's own `grep`
  stays in place. `"enabled": false` also leaves it alone.
- File names stay with Pi's built-in `find`.

`~/.pi/agent/epicy/search.json`:

```json
{ "enabled": true, "limit": 50, "perFile": 5 }
```

MIT
