---
"@epicy/meter": minor
---

Breaking: settings now live in ~/.pi/agent/epicy/meter.json (and .pi/epicy/meter.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.meter into that file.
