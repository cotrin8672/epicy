<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/adaptive-edit

One edit format per model, and no edits on top of changes the model has not seen.

```sh
pi install npm:@epicy/adaptive-edit
```

- Default: `edit({ path, old_string, new_string, replace_all? })` — a flat string replacement many
  models handle well — and a guarded `write({ path, content })`.
- `"format": "native"` (or `"enabled": false`) keeps Pi's own `edit` and `write`, e.g. for one model
  via `profiles`.

By default (not `native`):

- An edit needs a previous `read` of that file, and the file must not have changed since
  (another editor, a script). Otherwise it fails with `stale` and the model reads again.
- Overwriting an existing file needs a _full_ read. New files are created freely.
- CRLF files stay CRLF, a UTF-8 BOM is kept, no trailing newline is added. UTF-16, binary and
  invalid UTF-8 files are refused, not converted.
- Reads made inside another tool (Code Mode) never allow a write.

Pick the format per model with profiles:

`~/.pi/agent/epicy/adaptive-edit.json`:

```json
{
  "enabled": true,
  "format": "replace",
  "fuzzy": false,
  "profiles": { "anthropic/claude-sonnet-5": { "format": "native" } }
}
```

`/edit-mode` shows the format in effect. Switching format needs `/reload`.

## Limits

`patch` and `hashline` formats come later. Editors outside Pi do not take Pi's file lock; the
version check right before writing is the only protection against them.

MIT
