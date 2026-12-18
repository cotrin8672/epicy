# Changelog

## 0.2.0

### Minor Changes

- Record guard, web, context, compaction and subagent metrics with bounded detail memory

### Patch Changes

- Fix post-compaction epoch events, bounded queue memory and fetch/subagent summary metrics. Show subagent outcomes even when zero requests were made.

## 0.1.1

### Patch Changes

- First release through npm trusted publishing, with provenance. No code changes.

## 0.1.0

- Record tool executions (name, origin, duration, outcome) and token usage as local JSONL.
- `/hstats` and `/hstats clear`.
