---
"@epicy/subagents": patch
---

Fix subagents failing at once on providers that route by session id (OpenCode: 400 MissingSessionID): each child now has its own session id. A failed child now shows the provider's error text.
