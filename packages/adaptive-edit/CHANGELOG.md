# Changelog

## 0.3.0

### Minor Changes

- Use the guarded replace format by default; format native (or enabled false) keeps Pi's own edit and write

## 0.2.0

### Minor Changes

- Breaking: settings now live in ~/.pi/agent/epicy/adaptive-edit.json (and .pi/epicy/adaptive-edit.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.adaptive-edit into that file.

## 0.1.1

### Patch Changes

- First release through npm trusted publishing, with provenance. No code changes.

## 0.1.0

- `native` and `replace` formats; `replace` refuses edits and overwrites of files that changed since they were read.
