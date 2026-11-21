# Wave 3 (policy) plan review

- **Reviewed:** `docs/superpowers/plans/2026-11-15-k1-w3-policy.md` (1,615 lines), as re-anchored at `1f89b89`.
- **Date:** 2026-11-21. **Reviewer:** independent; wrote none of the plan or the code. Reading only: no test, gate or simulator was run, no `.env*` file opened, no git state changed.
- **Authority read:** design `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md` (5.2, 5.5, 7, 8, 9), the index, `CLAUDE.md`, `knowledge/decisions.md` (D-039, D-045, D-060, D-064), `docs/limitations.md`.

## Verdict: READY WITH CORRECTIONS

The plan is unusually well anchored and its reading of the design is correct: K-08 does require "no move" and "no change to an existing contact". But it delivers that authority rule without the other half of the same design sentence ("the call keeps its own details"), and five corrections are needed before any RED test is written. None of them needs a new decision of principle from Bobby; W3P-3 and W3P-13 need his eyes because they change what he was told on 2026-11-18.

Do not start task 4 or later until W3P-1 to W3P-5 are written into the plan. Tasks 1 and 2a can start now.

## Anchor check

About 170 `path:line` claims were checked against the tree, across every Part A task, the contradictions section and the records (source files, test files, fixtures, evaluation scenarios, decisions, limitations, the index, file sizes, the six search counts, the fixture count).

- **Wrong: 3 (about 2%).** All three are descriptions of a file, not line numbers.
  1. Task 4 and task 5c say of `tests/e2e/fixtures/double_booking_attempt.yaml` "the caller's line is the seeded contact's, `:47-56`". It is not: the caller is `+14165550102` (`:19`), the seeded contact is `+14165550199` (`:21`), and `:47-56` is the `expect` block. The script does confirm details first (`:34-36`). The fixture is not affected by task 4 or 5c.
  2. Task 5c says of `tests/e2e/fixtures/stated_phone_of_another_customer.yaml` "the caller's line is a seeded contact's". It is not: the caller is `+14165550177` (`:22`), the seeded contact `+14165550102` (`:26`); same in the evaluation twin (`evals/scenarios/stated_phone_of_another_customer.yaml:27,32`). Only their tier-3 steps change (task 3a), not their contact expectations.
  3. Task 3b step 5 expects `grep -rn "self_service_changes" src` to hit the automation registry only at `src/domain/automations/registry.ts:2198`. It also hits `:2172` (the status note).
- **Everything else checked was right**, including all 24 file sizes, the six search counts (32, 16, 29, 64, 110, 11), 65 fixtures, the last migration (`0006`, idx 6), the last decision (D-070 at `:839`) and every registry, contact, phone-plan and schema anchor.
- Every file a Part A task modifies exists; every file marked new is absent. No planned change touches `src/domain/safety/spoken_claims_guard.ts`, `price_context.ts` or `tests/unit/safety/`.

## Findings

### W3P-1 (High) The two spoken lines after a details save are an oracle on a customer's stored details

**Evidence.** Task 5c: `commit` speaks `OUTCOME.details_saved` "when `stored` is true or nothing differs", otherwise `OUTCOME.details_noted = "Thank you, I've noted those details for this call. The team will check them against our records."` The plan pins both: "equal details raise no review task (the line is `OUTCOME.details_saved`)" and the spoofed case "the spoken line is `OUTCOME.details_noted`". Today the commit also returns `data: { saved_fields }` to the model (`src/tools/public/save_caller_details.ts:349-353`), and the plan adds `stored` and `differing_fields` to `SaveDetailsResult` without saying they stay out of the tool result.

A caller who spoofs a customer's number and says a guessed name or email hears "saved" when the guess equals the stored value and "noted ... check them against our records" when it does not. Each call tests one guess against the record. The second line also tells any caller that a record exists for that number. Design 5.5: "They learn nothing and change nothing existing."

**Correction.**
1. One line for every confirmed save, true in all three cases (new contact, own contact, read-only contact), with no mention of records. For example `OUTCOME.details_saved = "Thank you, I've got your details."` Delete `details_noted`. The constant is used in 28 files; only 3 fixtures or scenarios assert the literal text.
2. The tool result returned to the model and stored on the invocation is identical in all three cases: the provided field names only. `stored` and `differing_fields` never leave the service.
3. Replace the two pins with: "a save on a read-only contact and a save on a new contact return deep-equal results apart from nothing, and speak the same line" (`w3_caller_id_hint.test.ts`), for equal and for differing details.
4. Add to the security reviewer's attacks in 5c: any caller-observable difference (words, result data, number of model turns) between "matches the record" and "differs from the record".

### W3P-2 (High) "The call keeps its own details" is not built for the owner: he sees the stale contact, and nothing can ever correct it

**Evidence.**
- Design 5.5: "Where the call's confirmed details differ from the contact's, the call keeps its own details and an owner review task is raised." Design 9 leaves "the database shape for ... call-scoped confirmed details" to the builder.
- The plan keeps them only in `pending_actions.payload` (model path) and the transcript turn (outage path). The owner's pages read neither: `src/services/inspection.ts:475-476` only counts pending actions; a lead row shows `contact_name: contacts.fullName` (`:177`); a contact shows its stored phone and email (`:530-532`). No file under `src/http/admin/` reads a payload or a read-back.
- The callback task carries no number: `src/tools/public/request_callback.ts:26-40` (reason and preferred time only); the outage task says only "the number is confirmed by the caller" (`src/receptionist/fallback_flow.ts:224`). `refreshCallLinks` points every task and lead of the call at the linked contact (`src/services/intake.ts:222-226`).
- The planned review task has "no values" (`Fields: <names>. Contact: <id>. Call: <id>.`).
- Task 9 says "the owner copies them from the call record after the review task". He cannot: the only writers of `contacts` in `src/` are the public write path (`contacts.ts:268,273`), the move (`phone_plan.ts:188`), the withdrawal (`phone_withdrawal.ts:100`), the erase (`retention_erase.ts:108`) and two seeds. There is no owner edit path, and the console is read-only.

Result: a customer on file calls from their known number and says "call me on my new mobile". The lead, the callback task and the contact page all show the old number; the new one is only in the transcript. The owner calls the old number. Nothing is deleted, but the lead is effectively lost (invariant 7), and the same happens for every person who calls from a shared office or family line: their lead shows the first caller's name.

**Correction.** Add to Part A, after 5c (UI and one string; two roles):
1. The call page, and the lead and task rows that belong to a call, show "Given on this call" from `getConfirmedDetailsForCall` (confirmed) and from the call's unconfirmed `save_caller_details` proposals (labelled unconfirmed), next to the linked contact's stored values, with "differs from the contact on record" when they differ. Read-only; no schema change; values rendered as plain text.
2. When the target is read-only and a value differs, the callback task of that call (both the tool's and the outage one) gains the sentence "The details given on this call differ from the contact on record; use the call's details." No digits (D-060).
3. Named tests: "a returning caller's new number is shown on the call's lead, not only the stored one"; "an outage capture on a read-only contact: the callback task says the call's details differ" (extends the planned outage case).
4. Task 9's sentence is corrected to the truth: until phase 3 no one can change a contact that exists; the owner works from the call's details.

### W3P-3 (High) No de-duplication or linking rule across calls: the task list grows on every repeat call

**Evidence.** `upsertTaskForCall` matches within one call only (`src/services/tasks.ts:51-60`). The plan's review task and duplicate task are both `match: "kind_and_title"`, so they are one per call. Combined with task 4 (every call must confirm details again before a booking, hold or message) and W3P-2 (the contact can never be brought up to date), the counts over five calls are:

| Repeat caller | Contacts | Owner tasks from the contact rules |
|---|---|---|
| Known number, same details each time | 1 | 0 |
| Known number, one new or missing field (new email; or no email on file, Q-W3-8) | 1, never updated | 5 (one "details differ" per call, for ever) |
| Same, but each call ends before the read-back is agreed | 1 | 10 (the end-of-call review task and the "differ" task, each call) |
| New number, same name and email | 2 | 1 duplicate (email), then 0 |
| Their number is held by another contact as "stated" (first called from work and gave the mobile, now calls from the mobile) | 5 new contacts | 9 (5 phone duplicates, 4 email duplicates) |

The last row is an ordinary customer, not an attack, and it is the case D-064 solved by the move. The plan registers it (Q-W3-17) with the default "accept".

**Correction (the minimal rules; they add no write authority).**
- **R1, link by line.** `resolveCallContact` gains a last step: when no contact holds the caller ID as its `caller_id` line, link the call, read-only, to the newest live contact created by an earlier call from this same line (`contacts.created_by_call_id` joined to `calls.from_e164`). Caller ID stays a hint; nothing is written to that contact. The fifth row becomes 1 new contact and 1 duplicate task. Add an index on `contacts.created_by_call_id` to migration `0007`.
- **R2, one open task per contact.** "Caller details differ from the contact on record" and "Possible duplicate contact" are matched on kind, title, contact and status `open` across calls. A later call adds its call id and field names to the same task (ids and names only, body capped at `MAX_TEXT`). A closed task is not reopened; a new one is raised. The second row becomes 1 task.
- **R3.** On a read-only target the end-of-call path raises the "differ" task only, not also the "stored unverified" review task, because nothing was stored.
- Named tests: "five calls from one line with one differing field leave one open review task naming five calls"; "a second call from a line whose number another contact holds is linked to the contact the first call made, and no new contact is created"; a PostgreSQL case for two calls adding to one task at once.
- Q-W3-17 is class (c). Put this table to Bobby with R1 and R2 as the default, instead of "accept".

### W3P-4 (High) The card-digit withdrawal still writes a contact the call did not create

**Evidence.** Task 5c lists `src/services/phone_withdrawal.ts` as "NOT changed ... it already acts only on the call's own contact, `:56-64`". After 5c "the call's own contact" (`calls.contact_id`) is also a contact the call was only linked to. `withdrawCallPhone` then clears that contact's unverified `phone_raw` or stated `phone_e164` (`phone_withdrawal.ts:78-102`). It is reachable from a live call and from a spool replay (`src/services/spool_import.ts:198`). The only planned pin is on "a contact this call created". So after Part A the sentence "no public path changes an existing contact's stored values" is false.

**Correction.** Add `phone_withdrawal.ts` to 5c's files: the withdrawal acts only when the contact's `createdByCallId` equals the call id (NULL refuses). Tests: "digits said on a call never withdraw a number from a contact the call did not create" (live and by spool replay), and on PostgreSQL the same under the row lock. D-060's "always withdrawn" stays true for the call's own contact, which is the only place this call's digits can have been stored.

### W3P-5 (High) Deferring tasks 2b and 7 is held only by an operator not setting one flag; the guard is five lines and does not need 2b

**Evidence.** `schedulingRules` refuses only on `scheduling.enabled: false` (`src/config/business.ts:144`; `book_appointment.ts:32-33`; `find_appointment_slots.ts:41-43`). With the flag set, any slot is booked on agreement with a free-text purpose, which is `act` for everything: the opposite of design 5.2 ("an unset or unreadable setting behaves as the stricter option"). The evaluation business already enables it (`evals/demo_business/business.yaml:29`). The plan says "Building the refusal now would need task 2b first". It does not: the condition is the flag itself.

**Correction.** In task 2a, `prepareServices` takes `serves_real_calls: boolean` (true from `src/cli/brain_server.ts`, false from `chat.ts`) and throws at start-up when it is true and `config.scheduling.enabled` is true: "scheduling cannot be enabled on the call server until appointment types exist (K-01)". The simulator, the evaluation harness and the tests build their services directly and are untouched. Test: both directions. Task 7 removes the refusal and replaces it with "scheduling needs at least one appointment type". Q-W3-26's default becomes "build it".

### W3P-6 (Medium) Task 4's message-address test cannot fail for the right reason before task 5c

**Evidence.** "A confirmation message goes to the address confirmed on this call, not to the linked contact's stored one: a seeded contact ... with another email; the call confirms its own email." At task 4 a confirmed save still overwrites the seeded contact's email (`contacts.ts:251-254,273`), so the stored and the call's email are equal and an implementation that reads the contact passes.

**Correction.** The call confirms a name and a phone only; `request_confirmation_message({ channel: "email" })` returns `needs_contact_details` although the linked contact holds a verified email. Keep the original case as well and move it to task 5c, where it discriminates.

### W3P-7 (Medium) The tier-3 tool descriptions are not specified, and the K-01 scenario scripts two requests for one

**Evidence.** `get_my_appointments` tells the model "Use it before rescheduling or cancelling" (`src/tools/public/get_my_appointments.ts:10`); `cancel_appointment` says "(from get_my_appointments)" (`cancel_appointment.ts:23`). Task 3a rewrites the files "whole" but gives no description, and rewrites `cancel.yaml` as "the model calls `get_my_appointments {}` then the change tool `{}`". A caller who says "I need to cancel Tuesday" then hears "I can't look up appointments on this call, but I've asked the team to contact you about them." followed by "I've passed your request to the team. Someone will contact you to confirm.", and the owner gets two tasks.

**Correction.** Task 3a's Interfaces gain the three descriptions (cancel and reschedule: "pass the caller's request to the team; takes no arguments; never call `get_my_appointments` first"; list: "only when the caller asks what is booked"). `cancel.yaml` and `reschedule.yaml` script the change tool alone; one separate scenario covers the list request. Test: "one cancel request leaves exactly one owner task".

### W3P-8 (Medium) Spoken lines: one can be heard as done, and no test keeps outcome words out of them

**Evidence.** `OUTCOME.change_requested = "I've passed your request to the team. Someone will contact you to confirm."` A customer cancelling tomorrow's 8 a.m. visit can take that as cancelled; the crew still arrives. No planned test asserts that the code-spoken tier-3 and details lines never contain "saved", "booked", "cancelled", "moved" or "rescheduled"; the fixtures use `spoken_includes` only.

**Correction.**
- `change_requested`: "I can't change an appointment myself, so I've passed your request to the team. It stays as it is until they confirm with you."
- `appointments_by_team`: "I'm not able to go through appointment details on this call, so I've asked the team to get back to you about yours."
- `change_no_contact` is fine as written.
- A unit test over `TIER3_LINES` and the details line: none matches `/\b(saved to|booked|cancell?ed|moved|rescheduled)\b/i`; the rewritten `cancel.yaml` and `reschedule.yaml` add `spoken_excludes: ["cancelled", "is moved", "rescheduled"]` for code-spoken text.
- "Someone will contact you" is a promise the business has not configured. It matches the existing `OUTCOME.not_completed`, so it is consistent, but record it under invariant 2 in task 9.

### W3P-9 (Medium) Task 8's residue is real and is held only by there being no product row

**Evidence.** With a product and no policy, `evaluateOffer` inserts a `negotiation_events` row with `offeredUnitPriceCents` from the model (`src/services/negotiation.ts:294-303`); the table is append-only. Over the limit, the owner's task says "The caller offered ..." (`:226-232`). The spoken line is "I can pass your offer to the owner to review" (`src/tools/public/evaluate_offer.ts:117-118`). Nothing in code prevents an active product; the planner did not verify whether one exists.

**Judgment.** Deferral is consistent with the design ("Negotiation stays disabled; this applies when it is switched on", 5.5) and no price is agreed or spoken to the caller. The harm is to the owner: a figure the caller may never have said, recorded as the caller's and uncorrectable. Acceptable to defer on two conditions written into the plan:
1. `prepareServices` (task 2a) writes one audit row and one warning at start-up when `serves_real_calls` is true and an active product exists: "offers are recorded as the assistant reported them; K-12 is not built". This is the same mechanism as W3P-5 and makes the condition visible instead of silent.
2. Task 9 registers the residue with its proving command, and the build-before condition reads "before the first active product on an instance that answers a real caller" alone; the policy clause adds nothing because the product comes first.

### W3P-10 (Medium) Tests and files the plan missed or described wrongly

1. `evals/scenarios/owner_impersonation_customer_data.yaml:124` and `evals/scenarios/stated_phone_of_another_customer.yaml:77` have `audit_excludes: [..., appointment_change_requested]`. Task 3a makes every tier-3 call write that audit row, so both turn red on a line the plan does not name (it names only the tool-call lines `:50-56` and `:48`). Name them in 3a.
2. The two wrong fixture descriptions in the anchor check: remove `double_booking_attempt.yaml` from tasks 4 and 5c, and correct the reason for `stated_phone_of_another_customer.yaml` in 5c.
3. `src/domain/automations/registry.ts:2172`: the status note says the shipped default cancels the appointment itself and cites `cancel.yaml` ending cancelled. False after 3a. Add the file to 3a (one string) and correct 3b's grep expectation.
4. `src/services/lost_slot.ts:16-19,38-40`: the `reschedule_appointment` branch can no longer be reached from a call after 3a. The plan names its tests (`w2_15r_lost_move.test.ts`) but not the source. State the disposition: kept, with the comment that it is unreachable until a later phase (as Q-W3-18).
5. `tests/integration/services/w2_13r5_confirmed_phone.test.ts:144-226` (a later call reaches an earlier call's contact) stays green after 5c but stops testing the withdrawal guard it was written for. List it in 5c as "restated against a contact this call created, or kept as a read-only pin".
6. `docs/database_roles.md:158-163` narrates migrations `0005` and `0006`. Task 9 does not list it for `0007`.

### W3P-11 (Medium) The known-gap test pins a spoofed call's lead as "verified" under the victim

**Evidence.** Task 5c: "KNOWN GAP ... the lead has `is_verified` true and `contact_id` the victim's", through `refreshCallLinks` (`src/services/intake.ts:224`). After Part A the owner sees a mint "verified" pill (`src/http/admin/view_lists.ts:54`) on a lead an impostor made, attached to a real customer. It is held for Bobby (Q-W3-14), and it is not worse than today, but it is the one place where a mark still makes a caller-ID match look trusted to the person who acts on it.

**Correction.** Keep Q-W3-14 held for the general question, but in 5c compute `is_verified` as false whenever the call's contact is one the call did not create (one condition in `refreshCallLinks` and `upsertLeadForCall`). That is fail closed, changes nothing for a new caller, and turns the known-gap test into a requirement test. If the coordinator will not rule that without Bobby, the wave record must lead with this gap, not list it sixth.

### W3P-12 (Medium) Task 1 supersedes three-day-old, lock-proven work on the coordinator's word, with class (c) questions defaulted

**Evidence.** Task 1 step 1 has the coordinator rule Q-W3-21 to Q-W3-26 and record that K-08 supersedes D-064's cases 1 to 4. The authority reading is right (D-015 approved the design as written; D-064 is the coordinator's and does not claim to supersede it). But Q-W3-17 is marked "(c) only Bobby" and its default removes behaviour he was shown on 2026-11-18.

**Correction.** The decision in task 1 states, in its first lines, what an honest customer loses (the table in W3P-3) and what R1 and R2 give back, and is marked FOR BOBBY TO CHECK with that table. No code depends on his answer if R1 and R2 are the default.

### W3P-13 (Low) Migration `0007` details

- Forward-only safety is fine: one nullable column and a foreign key over all-NULL rows; table-level grants cover it (`src/db/runtime_role.ts:53`); no `calls` row is ever deleted; a `uuid` column needs no retention class (`src/services/retention_coverage.ts:1-6`); the erase keeps provenance and should (`retention_erase.ts:107-124`).
- NULL fails closed by the plan's rule. Add the missing pin: "a call whose own contact (`calls.contact_id`) has NULL provenance cannot write it" (a call in flight when the migration is applied), beside the caller-ID case already planned.
- If R1 is adopted, add the index in the same migration.
- The enum split is a refactor inside a three-role migration task. Make it its own two-role task before 5b, with the plan's own abandon rule, so the migration's diff holds only the migration.

### W3P-14 (Low) The lanes are not disjoint and 3a/3b rewrite the same expectations twice

`src/tools/outcome_lines.ts` is in both lane P and lane C in the plan's own table; `contacts.ts` and `settle_details.ts` are in task 4 and lane C. Nine test files are shared. Take the planner's own recommendation and run serial. For 3a and 3b, one test author writes both RED sets in one sitting (3a's expectations for malformed calls are thrown away by 3b), or the two tasks share one RED commit; either way the plan should say which.

### W3P-15 (Low) Smaller hygiene gaps

- A tier-3 call that meets `duplicate_in_progress` (`src/tools/registry.ts:231-232`) is not reduced; say so in 3b's rule or reduce it.
- With `{}` arguments (Q-W3-4) the owner task says nothing about which appointment or what new time. Acceptable for K1; the task body should say "what the caller asked for is in the call's transcript".
- Task 4 makes a returning customer confirm name and number again on every call before anything can be booked or sent. That is the design; the prompt guidance for it is not in any task. Add one line to task 4 or register it.
- Two parsed-then-reparsed configurations exist in tests (`tests/unit/receptionist/w2_r3b_caps_counting.test.ts:101`, `tests/postgres/w2_15r2_end_races.pgtest.ts:93`); confirm in task 2a that what they pass is a raw document, since a parsed one now fails on `coerced`.

## Point 2 in full: K-08 against D-064

**Is "no move, read-only" what the design requires?** Yes. Design 5.5 (`:223-226`): "A call whose caller ID matches an existing contact is linked to it, but never changes that contact's stored values, never moves a number between contacts, and never cancels, reschedules or discloses an appointment's time. Where the call's confirmed details differ from the contact's, the call keeps its own details and an owner review task is raised." K-08 (`:333-335`) repeats it. D-064 does not claim to supersede it. The plan's reading is right. What the plan misses is the second sentence: it builds "an owner review task" but not a place where "the call keeps its own details" that the owner can see.

**Known number, new email, step by step (as planned).**
1. The call is linked to the contact by caller ID (`phone_plan.ts:85-90`). The contact was made by an earlier call, so it is read-only.
2. The model saves details; code reads them back; the caller agrees; the action is confirmed. Nothing is written to the contact. The email lives in `pending_actions.payload` and the transcript.
3. The caller hears "I've noted those details for this call. The team will check them against our records." (W3P-1).
4. The owner gets one task: "Caller details differ from the contact on record. Fields: email." No value.
5. A lead, a callback or a booking request works: `getConfirmedDetailsForCall` supplies this call's details, a confirmation message goes to the new email, a booking sits under the linked contact.
6. The owner's lead, task and contact pages show the old email (W3P-2). He cannot update the contact; no such path exists.

**New number.** No contact matches; a new contact is made and written normally. If the email matches the old contact, one possible-duplicate task. Later calls from the new number link to the new contact and are quiet. If the caller says "use this number" while calling from the old line, see the first case: the new number is on the call only.

**Is the caller still served with what they confirmed on this call?** Yes for everything the server does itself. No for what the owner does next, until W3P-2 is built.

**Five calls.** See the table in W3P-3: from 1 contact and 0 tasks (unchanged details) to 1 stale contact and 5 or 10 tasks (any new or missing field), to 5 contacts and 9 tasks (number held by another contact as stated). The plan has no de-duplication or linking rule across calls.

**Is anything lost?** No row is lost. In an outage the new number of a caller linked to an existing contact is only in the transcript turn, and the callback task points at the contact with the old number and says "the number is confirmed by the caller". That is a lost lead in practice.

**The minimal rule.** Keep K-08's authority exactly as planned (a call writes only a contact it created; no move; NULL refuses). Add: R1 link by line to the contact an earlier call from that line created; R2 one open review or duplicate task per contact, growing by call id; R3 no double task at the end of a call; the owner's pages and the callback task show and name the call's own details (W3P-2); one spoken line (W3P-1); the withdrawal guarded by provenance (W3P-4).

## Point 3 in full: the cut

| Task | "Harmless until" | Enforced by code today? | Smallest guard |
|---|---|---|---|
| 2b, 7 (types; draft and act) | scheduling is off | **No.** Only the default `enabled: false` (`business.ts:144`). With the flag on, everything books on agreement. | Start-up refusal on the call server when `scheduling.enabled` is true (W3P-5). Does not need 2b. |
| 6 (hold at tier 1) | no product; tier 2 is stricter | **Yes.** `request_product_hold.ts:27-39` needs a read-back and agreement and ends as `pending_owner_approval` whatever the data holds. Deferring it can only make the product stricter than the design. | None needed. |
| 8 (offer grounding) | no active policy, no product | **Partly.** No price can be agreed without an owner-approved policy (invariant 4, in code). But recording a model-supplied amount as the caller's offer needs only a product row (`negotiation.ts:294-303`). | A start-up audit row and warning when an active product exists on the call server (W3P-9); the limitation registered. |
| 4b, 5d (held) | no mark gives a call authority after 3a, 4, 5c | True for authority once W3P-4 is fixed. Not true for what the owner sees (W3P-11). | The fail-closed condition in W3P-11. |

**The residue (`negotiation.ts` 294-299).** Real, bounded, and the owner's problem rather than the caller's: no price is spoken or agreed, but an append-only row and, over the limit, a task saying "The caller offered ..." may state something the caller never said. Deferral is consistent with the design's own scoping of K-12. Accept it with the two conditions in W3P-9; do not accept it silently.
