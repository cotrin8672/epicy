---
"@epicy/adaptive-edit": minor
---

Breaking: settings now live in ~/.pi/agent/epicy/adaptive-edit.json (and .pi/epicy/adaptive-edit.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.adaptive-edit into that file.
