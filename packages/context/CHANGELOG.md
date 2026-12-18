# Changelog

## 0.2.0

### Minor Changes

- Use Pi token estimates, protect key results, and add opt-in apply mode masking via context_edit

### Patch Changes

- Fix compaction epoch state on resume/tree, projected token measurement, failing-test protection and batch selection. Mask oldest results first and make duplicate detection input-order independent.

## 0.1.1

### Patch Changes

- First release through npm trusted publishing, with provenance. No code changes.

## 0.1.0

- Shadow mode: decide at every turn whether trimming old tool results would be worth it, record it, change nothing.
