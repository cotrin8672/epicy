# Changelog

## 0.4.0

### Minor Changes

- Judge web_fetch({ref}) by the URL behind it; answer guard.check/guard.usable queries so other plugins never re-read guard.json

## 0.3.1

### Patch Changes

- No longer treats a tool named "search" as a filesystem read

## 0.3.0

### Minor Changes

- Breaking: settings now live in ~/.pi/agent/epicy/guard.json (and .pi/epicy/guard.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.guard into that file.

## 0.2.0

### Minor Changes

- Classify tools by capability, enforce web access rules, and keep readOnlyHint advisory only

### Patch Changes

- Fix web allowlist bypasses for allowTools, ref fetches, trailing-dot hosts and unregistered MCP fetch tools. Reject dummy-ref bypasses, block additional private/NAT64 ranges, and enforce restricted fetch hosts across redirects.

## 0.1.1

### Patch Changes

- First release through npm trusted publishing, with provenance. No code changes.

## 0.1.0

- `tool_call` gate with `trusted` / `restricted` modes, sensitive paths, destructive shell commands
  and the same rules for nested calls. `/hguard`.
