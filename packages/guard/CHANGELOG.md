# Changelog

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
