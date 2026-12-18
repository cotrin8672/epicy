---
"@epicy/guard": minor
---

Breaking: settings now live in ~/.pi/agent/epicy/guard.json (and .pi/epicy/guard.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.guard into that file.
