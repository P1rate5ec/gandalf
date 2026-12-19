# 2026-12-19, lane `chathold`: a held web chat survives silence and a brain restart

Branch `lane/chathold`. Ranges: FL-342 to FL-349, D-175, D-176. No migration (0030 not used).
Goal: close FL-338 (a held chat ended by the 15-minute idle sweep) and FL-261 (who holds a web chat
is lost at a brain restart). Simulation only: no real chat, browser, phone or deployed brain.

## Log

- Opened; read `docs/limitations.md` (FL-260 to FL-269, the 2026-12-15 hardening section), the two
  session logs, `live_calls.ts`, `text_conversations.ts`, `app.ts`, `chat_takeover.test.ts`.
- The previous agent's failing proofs (8c6b974) and uncommitted source were kept. Reviewed and finished:
  `src/receptionist/chat_hold.ts` (resume/suspend a held chat), `src/domain/shared/chat_hold.ts`
  (`HELD_CHAT_IDLE_MS`), `src/services/live_requests.ts` (`heldWebChats`, port `held`),
  `src/http/brain/live_calls.ts` (held idle limit in the sweep, `resume`, `suspendHeld` at shutdown),
  `src/http/brain/text_conversations.ts` (`restoreHeld`), `app.ts` (`onReady` restores),
  `capture_work.ts`, `text_routes.ts`, `live_types.ts`, `call_session.ts`, `types.ts`,
  `src/services/office/live_feed.ts` (held chat uses the hold limit in the owner's view).
- Test edits: the proofs got `clock.advance(1000)` between a take-over and a hand-back, because two
  requests carried out in the same millisecond have no order (FL-345).
- Incident: a `git stash` here was popped by another lane sharing the repo's stash list (and theirs by
  me); both worktrees were restored exactly and checked by diff. Never use `git stash` across lanes.

## Proof

- `npx vitest run tests/integration/livecalls/chat_takeover.test.ts`: 14 passed; with the source changes
  removed, the 5 FL proofs that need them fail (5 failed, 9 passed).
- Related: `npx vitest run tests/integration/livecalls/ tests/integration/http/{brain_sweep_races,
  sbd1_start_stream_closed,w2_15r_startup_ended,brain_restart_pending,admin_live,brain_orphan_age,
  text_channel_http,sb1r2_release_upstream_quiet_http,brain_spoken_end_sweep}.test.ts tests/security/`:
  1034 passed, 1 skipped, 2 failed (BR-9 and BC-9, root-only, as expected).
- `pnpm typecheck` clean, `pnpm boundaries` ok, biome clean on the changed files.

## Left

FL-342 to FL-347 (docs/limitations.md, 2026-12-19 chathold section). Simulation only.
