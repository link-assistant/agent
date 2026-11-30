---
'@link-assistant/agent': patch
---

Let OpenAI-compatible gateways opt in to the native Agent session ID on conversation turns with `provider.<id>.options.sendSessionId`. The `x-opencode-session-id` header stays stable across turns and when resuming the same session.
