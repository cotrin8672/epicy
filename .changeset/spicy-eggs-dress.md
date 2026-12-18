---
"@epicy/telemetry": minor
---

Breaking: settings now live in ~/.pi/agent/epicy/telemetry.json (and .pi/epicy/telemetry.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.telemetry into that file.
