# 2026-12-19, lane phoneroutes

Branch `lane/phoneroutes` (worktree `/home/user/lanes/phoneroutes`). Ranges: FL-350 to FL-359, D-177 to
D-178, migration 0033 (not used). Goal: close FL-301, FL-307 and, if cheap, FL-302 from the 2026-12-14
redesign section of `docs/limitations.md`. Nothing pushed, merged or deployed.

## What was missing

- FL-301: the drawer's Recent chats lived in the app's memory; the computer had no route listing them.
- FL-302: an answer that came while another chat was open never showed in its chat.
- FL-307: Home's "Job note" only pre-filled the assistant's box. The direct route
  (`POST /jobs/:id/notes`, with a replay key) already existed since lane field; Home did not use it.

## What was built

Server (owner world, read only, no migration):

- `src/services/owner/agent_conversations.ts`: `listPhoneConversations` (grouped by `conversation_id`,
  only chats with an `owner_phone` task, newest activity first, marker paging) and `phoneConversation`.
- `src/owner/phone_api/routes_ask.ts`: `GET /ask/conversations`, `GET /ask/conversations/:id`;
  `ASK_STATES` moved here from `routes_v1.ts` (same values). Registered in `src/owner/phone_api/app.ts`.
- `tests/integration/phone_api/conversations.test.ts`.

Phone:

- `mobile/src/api/chats.ts` (types, `ChatsApi`), `client.ts`, `mock.ts` (the practice computer lists and
  opens its chats), `types.ts` (`GandalfApi` extends `ChatsApi`).
- `mobile/src/session/ChatContext.tsx`: the computer's list merged with the session's chats; `refresh`,
  `older`; `answerMsg` and `chatOfTurns` (the words of a finished turn, shared with Home).
- `mobile/src/ui/Drawer.tsx`: reads the list on each open; "Show older chats".
- `mobile/src/screens/HomeScreen.tsx`: opening a chat reads it from the computer and watches a live turn;
  "Job note" opens `mobile/src/screens/parts/JobNoteSheet.tsx` (job picker, note box, the queued
  `job_note` action). `JOB_NOTE_START` removed.
- `mobile/src/__tests__/phoneroutes.test.tsx`; `redesign.test.tsx` (one test changed for the new sheet).

Docs: `docs/mobile/api-contract.md` (section "chats"), `docs/limitations.md` (section 2026-12-19 lane
phoneroutes), `knowledge/decisions.md` (D-177, D-178).

## Proof (simulation only)

- `npx vitest run tests/integration/phone_api/conversations.test.ts`: 5 passed. With `registerAsk` taken
  out of the route table: 3 failed, 2 passed (the 404 and 401 tests pass either way).
- `npx vitest run tests/integration/phone_api/ask.test.ts tests/integration/phone_api/v1.test.ts`: 34 passed.
- `pnpm typecheck`: clean. `pnpm boundaries`: ok. `npx biome check` on the changed root files: clean.
- `cd mobile && npx tsc --noEmit`: clean.
- `cd mobile && npx jest --runInBand src/__tests__/phoneroutes.test.tsx src/__tests__/redesign.test.tsx src/__tests__/field.test.tsx`: 54 passed.
- `cd mobile && npx jest --runInBand src/__tests__/a11y.test.tsx src/__tests__/motion.test.tsx src/__tests__/render_budget.test.tsx`: 58 passed.
- Resumed (second agent, same day), all re-run on the committed code plus the docs edits:
  `npx vitest run tests/integration/phone_api/`: 19 files, 203 passed. `cd mobile && npx tsc --noEmit`:
  clean. `npx jest --runInBand src/__tests__/phoneroutes.test.tsx src/__tests__/redesign.test.tsx
  src/__tests__/field.test.tsx`: 54 passed. The other 18 jest suites that use `HomeScreen`, the drawer,
  `ChatContext` or `MockGandalf`: 243 passed. `pnpm typecheck` clean (the first run was killed for memory on
  the shared machine; rerun with `NODE_OPTIONS=--max-old-space-size=3072`), `pnpm boundaries` ok, biome
  clean on the five root files.
- Against the old code: with the base branch's `HomeScreen.tsx` put back, `phoneroutes.test.tsx` had 7 of
  11 failing (all FL-307 and FL-302 tests, two of four FL-301); see FL-356 for the rest.
- Not run: `pnpm check`, the full vitest and jest suites (the lane rule), anything on a phone or against
  a running server.

## Left open

FL-350 to FL-356 (`docs/limitations.md`). Not verified by an independent actor yet (invariant 10): the
review is the coordinator's next step.

## Notes

- The first two commits (bf8e321, 4e1cb63) carry a `Claude Fable 5.2` trailer, not the
  `Claude Opus 5.5` one named in `briefs/common.md`; the docs commit of the resumed session carries the
  brief's trailer. The coordinator can rewrite the first two at integration if it wants.
- No file on the do-not-touch list was changed.
