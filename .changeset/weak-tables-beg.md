---
"@epicy/context": minor
---

Breaking: settings now live in ~/.pi/agent/epicy/context.json (and .pi/epicy/context.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.context into that file.
