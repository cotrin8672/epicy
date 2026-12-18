# Changelog

## 0.3.1

### Patch Changes

- Argument completion for the slash command

## 0.3.0

### Minor Changes

- Breaking: settings now live in ~/.pi/agent/epicy/meter.json (and .pi/epicy/meter.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.meter into that file.

## 0.2.0

### Minor Changes

- Show context percent, agent count and compaction remaining turns

### Patch Changes

- Show agents in real runs with live TUI updates, per-model compaction overrides and growth reset. Keep TUI agent status live without retaining it after completion.

## 0.1.1

### Patch Changes

- First release through npm trusted publishing, with provenance. No code changes.

## 0.1.0

- Initial release: one hidden meter per continuing turn, `/hmeter model|tui|off`, optional job count.
