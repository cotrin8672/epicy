---
"@epicy/shell": minor
---

Breaking: settings now live in ~/.pi/agent/epicy/shell.json (and .pi/epicy/shell.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.shell into that file.
