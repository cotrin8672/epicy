---
"@epicy/web": minor
---

Breaking: settings now live in ~/.pi/agent/epicy/web.json (and .pi/epicy/web.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.web into that file.
