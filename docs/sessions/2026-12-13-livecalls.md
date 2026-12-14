# 2026-12-13 — lane livecalls (D-165, migration 0026, FL-260 to FL-269)

Branch `claude/livecalls-r2` (worktree `/home/claude/wt/livecalls`), based on `df07954f`. The lane left
no session log; this one was written at integration on 2026-12-14 from its commits, its decision entry and
the tests run then. Nothing below was run against a real carrier, phone, browser or customer.

## Goal (competitor parity)

Watch a call or web chat in progress and put a word in or take it over; missed-call text-back by approval;
reply by text from a thread.

## What was built (commits, oldest first)

- 858c8ee1 livecalls: the owner's word into a live call, missed-call text-back by approval, reply by text (D-165, migration 0026)
- 03c0bd68 livecalls: web chat polls for the owner's word; tests for take-over, text-back, reply, boundary
- bbf2dd4b livecalls: test drive brain reads the owner's word; test phone drives a live call to the owner line
- bd155442 livecalls: Live now on the computer's pages (read along, send a line, call back, take a chat over); feed moved to services/office
- 79b3a317 livecalls: phone screens for Live now, one live call, missed-call text-back and reply by text; mock and tests
- 4ad57091 wip(livecalls): checkpoint at the night's wrap-up (lane unfinished; not reviewed)

In short (D-165): the phone (`GET /live`, `GET /live/:id?after=`) and the computer's page Live now
(`/live`, under Inbox) show calls and chats in progress with the words so far (card numbers masked) and what
the caller seems to want, read by code. The owner's word is a typed row in `live_call_requests` (`say` at
most 300 characters, `wrap_up`, `take_over`, `hand_back`), written by `src/services/office/live_feed.ts`
after the spoken-claims guard; the brain reads pending rows at the call's next turn
(`src/receptionist/owner_requests.ts`), checks the line again with the call's ledger, says it as "a message
from the team" and records the outcome in `live_call_request_outcomes` (the one new table the public role
may write). A web chat can be taken over (the visitor's page polls `/chat/updates`, which asks the brain's
`POST /v1/text/updates`). Missed-call text-back is function 1 of the follow-up engine with
`missed_call_text_back_sending` (`owner_approves_each` by default, or `automatic`). Reply by text
(`POST /inbox/:contact_id/reply`) drafts into the outbox, refused after STOP, and waits in Approve. Phone
screens: Live now, one live call, Missed-call text-back (More), reply by text in a thread. Contract section
"livecalls".

## Commands (2026-12-14, on `claude/round2-integration`, Node 26)

| Command | Exit | Result |
|---|---|---|
| `npx vitest run --maxWorkers=4` on the lane's 14 test files (`tests/integration/livecalls/`, `admin_live`, `livecalls_boundary`, `owner_line`, and the shared files it changed) | 0 | 14 files, 96 passed |
| `npx jest` in `mobile/` | 0 | 21 suites, 368 passed; `livecalls.test.tsx` 14 |

At integration the brain's route table test (`tests/integration/http/brain_security.test.ts`) did not list
`POST /v1/text/updates`; it does now (D-169). The full gate is in
`docs/sessions/2026-12-14-round2-integration.md`.

## What's left

FL-260 to FL-269 (`docs/limitations.md`); FL-268 (journal and snapshot chain) closed at integration. Counsel
on the consent basis for texting a caller who never spoke (FL-265) before a real line is used. No independent
review yet.
