<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/search

A short `search({ pattern, path?, glob? })` tool backed by ripgrep. One busy file cannot fill the
result: every file gets one line before any file gets a second.

```sh
pi install npm:@epicy/search
```

- Content search only; file names stay with Pi's built-in `find`.
- At most `limit` matches, `perFile` per file; long lines are shortened.
- "No matches" is a normal result; a broken regex or unreadable path is an error with rg's message.
- When rg stopped early or a file hit `perFile`, the result says "more may exist" instead of a total.
- `rg` gets an argument array, never a shell string, so `-foo`, spaces and Japanese just work.
- The tool appears only with `"expose": "direct"` and when `rg` is installed.

```json
{ "enabled": true, "expose": "direct", "limit": 50, "perFile": 5 }
```

in `~/.pi/agent/epicy/search.json`.

MIT
