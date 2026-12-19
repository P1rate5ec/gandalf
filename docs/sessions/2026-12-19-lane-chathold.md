# 2026-12-19, lane `chathold`: a held web chat survives silence and a brain restart

Branch `lane/chathold`. Ranges: FL-342 to FL-349, D-175, D-176. No migration (0030 not used).
Goal: close FL-338 (a held chat ended by the 15-minute idle sweep) and FL-261 (who holds a web chat
is lost at a brain restart). Simulation only: no real chat, browser, phone or deployed brain.

## Log

- Opened; read `docs/limitations.md` (FL-260 to FL-269, the 2026-12-15 hardening section), the two
  session logs, `live_calls.ts`, `text_conversations.ts`, `app.ts`, `chat_takeover.test.ts`.
