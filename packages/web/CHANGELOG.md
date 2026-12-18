# Changelog

## 0.5.0

### Minor Changes

- Real auth source in /web status and honest /web logout; per-query partial search results, 2 at a time, dedup, 429 cooldown; tagged ref ids that never resolve after /web clear; redirects checked by Guard

## 0.4.1

### Patch Changes

- Argument completion for the slash command

## 0.4.0

### Minor Changes

- Enabled by default: installing the package is enough

## 0.3.0

### Minor Changes

- Breaking: settings now live in ~/.pi/agent/epicy/web.json (and .pi/epicy/web.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.web into that file.

## 0.2.0

### Minor Changes

- Add Exa-backed web_search, reference ids, web_find, cache, settings commands, Readability extraction and DNS pinning

### Patch Changes

- Fix config overwrite safety, credential parsing, API key priority, cache aliases, null-body fetch, view refetch and content sanitization. Enforce Guard fetch hosts across redirects, normalize cache URLs, and keep auth/config writes safe.

## 0.1.1

### Patch Changes

- First release through npm trusted publishing, with provenance. No code changes.

## 0.1.0

- `web_fetch`: HTTPS only, private addresses and redirects checked, HTML to Markdown.
