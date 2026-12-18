# Changelog

## 0.2.0

### Minor Changes

- Run personas in-process on Agent Core via ctx.executeTool with capability checks, budgets and cancellation

### Patch Changes

- Fix web capability detection, Guard policy filtering, partial reports at budget limits, UTF-8 truncation and extra post-abort requests. Emit queued agent state immediately and validate configured web tools.

## 0.1.1

### Patch Changes

- First release through npm trusted publishing, with provenance. No code changes.

## 0.1.0

- `spawn_subagent` with read-only explorer, reviewer and web_searcher personas in a separate Pi process; `/hagents`; `harness.v1.child`.
