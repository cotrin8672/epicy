---
"@epicy/search": minor
---

Breaking: settings now live in ~/.pi/agent/epicy/search.json (and .pi/epicy/search.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.search into that file.
