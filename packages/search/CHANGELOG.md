# Changelog

## 0.3.0

### Minor Changes

- Expose the search tool by default (expose: off hides it)

## 0.2.0

### Minor Changes

- Breaking: settings now live in ~/.pi/agent/epicy/search.json (and .pi/epicy/search.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.search into that file.

## 0.1.1

### Patch Changes

- First release through npm trusted publishing, with provenance. No code changes.

## 0.1.0

- `search` tool: ripgrep content search that spreads matches across files.
