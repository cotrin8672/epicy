# Changelog

## 0.6.0

### Minor Changes

- providerPolicy (same-provider default, allowlist, any-authenticated): a persona can no longer move a child to another provider on its own; tool filtering asks Guard

## 0.5.0

### Minor Changes

- Custom personas: ~/.pi/agent/epicy/personas/<name>.md (and .pi/epicy/personas of a trusted project) with tools, description, model and thinking; a file is enabled by existing and can replace a built-in. A child may use any provider/id (call model, else persona model, else the parent's); a --models list is the allowlist. grep, find and ls are turned on so children are not left with read only.

## 0.4.2

### Patch Changes

- Fix subagents failing at once on providers that route by session id (OpenCode: 400 MissingSessionID): each child now has its own session id. A failed child now shows the provider's error text.

## 0.4.1

### Patch Changes

- explorer and reviewer use grep (the "search" tool name is gone)

## 0.4.0

### Minor Changes

- Offer web_searcher by default; it stays unavailable until search and fetch tools exist

## 0.3.0

### Minor Changes

- Breaking: settings now live in ~/.pi/agent/epicy/subagents.json (and .pi/epicy/subagents.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.subagents into that file.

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
