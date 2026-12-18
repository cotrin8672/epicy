---
"@epicy/subagents": minor
---

Breaking: settings now live in ~/.pi/agent/epicy/subagents.json (and .pi/epicy/subagents.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.subagents into that file.
