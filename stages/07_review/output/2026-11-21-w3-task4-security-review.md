# Wave 3 task 4 ("confirmed on this call", K-08): security review

Date: 2026-11-21. Role: security reviewer (third of three; wrote none of the tests or code).
Under review: implementation commit `7e38934` (parent: RED commit `6ed7ca6`), branch `w3/policy`.
All probes ran in a real copy of `7e38934` (`git archive`), not in the lane. The lane was not
changed; its status at the end equals its status at the start.

## Verdict: APPROVED WITH FIXES

The change does what task 4 asks. Booking, holds, confirmation messages and the lead flag now
decide only on this call's own confirmed `save_caller_details` actions. I could not make any of
those four act on caller ID, on a stored value or on a verified mark, and I could not make them
tell a caller whether a record exists.

The rule K-08 as a whole is not yet true, and the commit subject reads as if it were:

- One High hole stays open until task 3a (T4-1). It is older than this task and this task does
  not touch it.
- One Medium stays open until task 5c, and part of it needs task 5e (T4-2).
- Seven Low findings: three are test pins, four are small fixes with a named task.

Nothing below needs a change to `7e38934` before the lane moves on to task 3a.

## What was run (layer: tested in simulation, in a copy)

| Check | Result |
|---|---|
| `git diff 6ed7ca6 7e38934 -- tests evals config scripts` | empty |
| Test cases in the twelve rewritten files, before and after the RED commit | equal counts in all twelve; setups only, no case deleted |
| Test-only branch or behaviour keyed on test data in the eight changed source files | none found (read, and searched for environment reads and fixture values) |
| `grep -rn getConfirmedContactForCall src` | empty |
| `pnpm lint` | exit 0 (1001 files) |
| `pnpm typecheck` | exit 0 |
| Three new files, the twelve rewritten tests' files that run under vitest, `tests/e2e/fixtures.test.ts` | 14 files, 228 tests passed |
| Simulator, by name: `cancel`, `reschedule`, `other_customers_appointment`, `book_estimate_visit`, `request_product_hold`, `stated_phone_of_another_customer`, `happy_construction_lead` | each `1 passed, 0 failed` |
| PostgreSQL, `tests/postgres/booking_race.pgtest.ts` and `runtime_role.pgtest.ts` (vitest with `vitest.pg.config.ts`, `PG_TEST_ADMIN_URL` set) | `Test Files 2 passed (2)`, `Tests 19 passed (19)` |
| My probes (three files, 16 tests) | all ran; outputs quoted below |
| My mutations | 45; 34 killed, 11 survived (table at the end) |

`tests/e2e/fixtures.test.ts` runs every one of the 65 fixtures through the same runner as
`pnpm sim:all`, and it passed, so I expect `pnpm sim:all` to pass. I did not run that command.

Probe files (in the copy only):
`/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/secrev-t4-rNcMZB/repo/tests/integration/services/zz_secrev_probe_a.test.ts`,
`zz_secrev_probe_b.test.ts` and `zz_secrev_probe_c.test.ts` in the same folder. Run one with
`node_modules/.bin/vitest run <file> --reporter=verbose --silent=false`.

## Findings

### T4-1 (High; older than this task; carried by task 3a) A spoofed caller ID that confirmed nothing lists, moves and cancels a customer's appointment

`callerOwnsContact` (`src/services/appointment_changes.ts:36-43`) still decides by caller ID,
`phone_ownership = 'caller_id'` and `phone_verified_at`. `scheduling.self_service_changes`
defaults to `caller_id_match`.

Reproduction (probe A, P1). A marked contact on the line holds one booked appointment. A call
from that line confirms nothing (`getConfirmedDetailsForCall` is undefined before and after):

- `get_my_appointments` returns the appointment's id and time and speaks "I see Wednesday,
  January 9th at 10:00 AM."
- `reschedule_appointment`, read back and agreed: "Done. Your appointment is now Tuesday,
  January 8th at 10:00 AM."
- `cancel_appointment`, read back and agreed: "Your appointment is cancelled."
- Both appointment rows end `cancelled`.

Fix: task 3a as planned (the three tools become owner tasks, with no commit and no disclosure).
No extra code now. Two things for the coordinator:

1. Until 3a lands, no record may say K-08 holds. `docs/limitations.md` should carry this as open,
   with P1 as its proving case.
2. I did not check whether task 2a's start-up refusal (scheduling enabled) also keeps these three
   tools out of reach. They read `self_service_changes`, and I saw no scheduling check in the
   cancel path.

### T4-2 (Medium; the write is older than this task; carried by 5c, the owner's view by 5e) A spoofed line that confirms its own details acts under the victim's record, and today rewrites it

This is the case the test author flagged. Reproduction (probe A, P2): a marked contact
("Stored Name", `stored@example.com`) holds the line. A call from that line confirms
`{ full_name: "Mal Vane", email: "mal@example.com" }`.

- The call is linked to the victim's contact (caller-ID rule 2 in `resolveCallContact`).
- The victim's row now reads `["Mal Vane", "mal@example.com", "+14165550101"]`, with the name and
  email stamped verified. This is the confirmed save's overwrite, not task 4's code.
- `book_appointment` commits; the appointment's `contact_id` is the victim's.
- `request_confirmation_message` (email) queues a message with `contact_id` = the victim and
  `to_address` = `mal@example.com`. The text request is refused (no phone confirmed on the call).
- The lead is under the victim and `is_verified = true`.
- P2b: with a name-only confirmation nothing can be booked or sent (correct), but the victim's
  name is still rewritten and the lead under the victim still shows `is_verified = true`.

What the owner sees today: a pending email for a known customer whose record already shows the
attacker's name and address with "verified" pills. Nothing on the page says the record was changed
by this call, except a `contact_fields_changed` audit row holding field names.

What task 4 improved: the message can only go to an address agreed on this call. The victim's
stored email is never used (pinned by W3P-6 and killed mutants M28 to M30, M40).

Does 5c close it? Partly.

- 5c stops the overwrite, makes the lead "unverified" (rule 7) and raises the "details differ"
  review task.
- 5c deliberately keeps the message and the booking under the linked contact, with the call's own
  address (its case "a message goes to the address confirmed on this call, not to the stored
  one"; D-076 for bookings).
- So after 5c the owner is asked to approve a message filed under the victim, addressed to an
  address that is not on the victim's record.

Fix, by task:

- 5c: as planned.
- 5e: add an acceptance case. The pending-message row and the appointment row of a call that did
  not create its contact show "address given on this call; differs from the contact on record".
- For Bobby (same class as D-076): whether such a message should carry `contact_id = NULL` (it
  stays tied to the call). `QueueMessageInput.contact_id` already allows null. I did not check the
  erase path for a null contact; it must be checked before this is chosen.

### T4-3 (Low; older than this task; carry in 5c) A corrected address on the same call is not what the queued message holds

`queueMessage` (`src/services/outbox.ts`) keys on call, template and channel and does nothing on
conflict. Reproduction (probe A, P3): the call confirms `wrong@example.com` and requests an email;
it then confirms `right@example.com` (the read returns `right@example.com`) and requests the email
again. Both answers are `queued_for_approval`. The one stored row still holds `wrong@example.com`,
`pending_approval`.

The read's rule "a later confirmation replaces an earlier one" is undone at the outbox. The body
is fixed text, so what leaks is that someone called.

Fix: on conflict, when the existing row is still `pending_approval` and the address differs,
update `to_address` (and `contact_id`) and write an audit row. A row already approved or sent is
left alone. Pin: "a second request after a correction holds the corrected address".

### T4-4 (Low; pin in 5a or 5c) The read uses the call's current `calls.contact_id`, not the contact at confirmation time

By hand, a call that confirmed its details and is then relinked acts for the new contact
(probe A, P8: the read returns the victim's `contact_id` with the call's email, and a booking
lands on the victim).

I found no real path that relinks:

- The only writer of `calls.contact_id` outside seeds is `src/services/contacts.ts:299-302`.
- `resolveCallContact` returns the call's own live contact first, so the link changes only from
  null to a contact, or after the linked contact was erased.
- No merge exists, and the line-owner move in `phone_plan.ts` writes contact rows, never a call.
- Probe C1: a call on its own contact then saves the victim's number, the victim's email and a
  direct confirmed and unverified save of the victim's number. The link does not move, the victim
  row is untouched, and the booking is the call's own.
- Probe C2: a second call on the victim's line changes nothing on the first call, and neither
  reads the other's confirmation.
- Erase (probe A, P7): `deleteContactData` empties the payloads of the contact's calls; a later
  save on the same call makes a new contact and the read returns nothing of the erased details.
- P7b (hypothetical, row marked deleted without the scrub): the call's earlier confirmations
  follow it to the new contact. They are the same call's own confirmations.

Fix: no code now. Tasks 5a and 5c rewrite this write path, so pin it there: "once set, a call's
`contact_id` changes only when that contact was erased", with the three C1 saves as cases.

### T4-5 (Low; test author, now) The 50-row window is right, and nothing pins which 50

The code is correct. Probe A, P5:

- 51 rows: the oldest (name and old email) is dropped; the read keeps the corrected email and the
  phone.
- 52 rows: the correction falls out and the email is absent. The old email does not return.

Dropping the oldest can only remove a field: every row kept is newer than every row dropped, so no
older value can win. A caller cannot push a correction out in favour of an older value.

Mutant M41 (keep the oldest 50 with the right merge, so a correction after the 50th is ignored)
survives, as does M11 (no bound). Pins are in the list at the end.

### T4-6 (Low; now or 5c) The read trusts the shape of a stored payload

A confirmed row whose payload holds `phone_e164: "call me maybe"` is returned as `phone_e164`
(probe A, P9). Today only `save_caller_details.normalize` writes these payloads, and the hash is
checked at confirmation, not at read.

Fix (defence in depth, about three lines in `call_details.ts`): take `phone_e164` only when
`callerIdOrNull(value) !== null` (`src/services/caller_id.ts`), and an email only when it has the
form the normaliser produces. Pin: "a payload whose phone is not E.164 gives no phone".

### T4-7 (Low; inherent in design 5.5; 5e) "Confirmed on this call" is the caller's agreement, not proof they hold the number or address

- Probe A, P4: a call from line X agrees to the read-back of a customer's number. The read returns
  that number, and a text is queued to it under the caller's own new contact. The number is kept
  as raw on that contact and a duplicate task is raised.
- Probe A, P4b: on a spoofed line, `use_caller_id_as_phone: true` puts the caller ID in the
  payload; once agreed it is "confirmed on this call", and a text to the victim's number is queued
  under the victim's contact.
- Probe C1: the same for a customer's email.

The owner's approval is the control and the body is fixed text. No code now. In 5e the approval
row should say when the address is held by another contact.

### T4-8 (Low, quality; 5a) New import cycle `contacts.ts -> call_details.ts -> settle_details.ts -> contacts.ts`

Safe at load today. I imported each of the three modules as the entry (and `booking.ts`) under
`tsx`; all loaded and `getConfirmedDetailsForCall` was a function. It holds only because no module
in the cycle uses another's binding at top level.

Fix: move `DETAILS` and `detailsSchema` to a leaf module (for example
`src/services/details_payload.ts`) imported by `settle_details.ts`, `call_details.ts` and the
tool. The cycle goes, and the tool's own copy of the payload schema
(`save_caller_details.ts:60-67`) can become the same object.

### T4-9 (Low, performance; 5b) No index on `pending_actions(call_id)`

No migration `0000` to `0006` creates one; the only later indexes are on `calls`. The new read is
one more scan of `pending_actions` by `call_id` per call of the four tools: one in the tool, one
again in `bookAppointment` and `requestHold`, so three across a booking's propose and commit.
`propose` and `newestPending` already scan the same way every turn.

Fix: `CREATE INDEX pending_actions_call_id_idx ON pending_actions (call_id)` in migration `0007`.

### T4-10 (Low; when 3a or 7 edit the descriptions) Model-facing text does not say "on this call"

`book_appointment.ts:47`, `request_product_hold.ts:23`, `request_confirmation_message.ts:15` and
`create_lead.ts:38-39` say "confirmed contact details". The model is never told a stored record
exists and the refusal guidance carries the rule, so I see no security effect and no need to
change it in this task.

For the records (task 9): the plan pins `NEEDS_CONTACT.data.guidance` as "Details from an earlier
call do not count. ..."; the frozen tests pin three other sentences, by channel. The tests are
what the code matches; the plan's sentence is stale.

### Checked and found sound

- **Status and forgery.** Statuses are `proposed`, `confirmed`, `superseded`, `expired`,
  `declined`, `failed`; only `confirmed` counts (M03, M04 killed; probe P9 for all five others).
  - A row becomes `confirmed` only in `confirmAndRun` (`action_commit.ts`): under the call's lock,
    after `canConfirm` (still proposed, not expired, hash unchanged, read-back reported spoken, a
    caller turn after it), by a guarded update from `proposed`.
  - A commit that does not end `ok` turns the row `failed` in the same transaction.
  - No tool reaches `confirmAndCommit`; its only callers are `confirmation_flow.ts:286` and
    `keypad_flow.ts:62`.
  - A replay is refused and stamps nothing (frozen test). Nothing else writes `resolved_at` on a
    confirmed row.
- **Filters.** Call (M01), tool (M02), `deleted_at` (M05), and the contact joined by
  `calls.contact_id`, not by line (M38): all killed.
- **Edges.** A non-UUID or unknown call id gives undefined. A null `resolved_at`, an empty `{}`
  payload (it moves `confirmed_at` only, which nothing reads yet), empty strings and an extra key
  give no authority (P9).
- **Existence oracle** (probe B). For `book_appointment`, `request_product_hold` and
  `request_confirmation_message` (text and email), the refusal is byte-identical and the SQL
  statement list is identical (6 statements each) across no record, a marked record on the line,
  and a marked record linked to the call. `create_lead`'s result is identical in all three; it
  issues one more SELECT when the call already has a contact, which is true of any call after a
  save, record or not. The guidance is fixed text.
- **Two worlds.** `call_details.ts` imports only `db`, `services` and drizzle; no public file
  gained an owner import. Judged by reading the rules; `pnpm boundaries` was not run in the copy.

## Mutations (45; tests run: the three new files, `public_tools`, `booking`, `catalog_negotiation`, `public_scope`)

| # | Mutation | Result |
|---|---|---|
| M01 | `call_details`: no call filter | killed |
| M02 | no tool filter | killed |
| M03 | no status filter | killed |
| M04 | status `confirmed` or `failed` | killed |
| M05 | no `deleted_at` filter | killed |
| M06 | no `resolved_at IS NOT NULL` in SQL (loop guard kept) | survived (redundant with M43) |
| M07 | no reverse: the oldest wins | killed |
| M08 | no id tie-break | **survived** |
| M09 | tie-break reversed | killed |
| M10 | window of 1 | killed |
| M11 | window unbounded | **survived** |
| M12 | an empty string counts as a value | **survived** |
| M13 | one unparsable payload voids the call | killed |
| M14 | no `isUuid` guard | **survived** |
| M15 | needs a phone and an email | killed |
| M16 | a name alone is enough | killed |
| M17 | `phone_raw` as the phone | killed |
| M18 | `confirmed_at` is the earliest | killed |
| M19 | an absent name erases an earlier one | killed |
| M20 | an absent email erases an earlier one | killed |
| M21 | an absent phone erases an earlier one | killed |
| M22 | payload not parsed | killed |
| M23 | ascending order, reverse kept (the oldest wins) | killed |
| M24 | `booking`: no `contact_id` comparison | killed |
| M25 | `booking`: no guard | killed |
| M26 | `catalog`: no `contact_id` comparison | killed |
| M27 | `catalog`: no guard | killed |
| M28 | text falls back to caller ID | killed |
| M29 | email falls back to the phone | killed |
| M30 | text falls back to the email address | killed |
| M31 | phone and email refusals swapped | killed |
| M32 | `book_appointment`: no check at propose | killed |
| M33 | `request_product_hold`: no check at propose | killed |
| M34 | `create_lead`: flag always true | killed |
| M35 | `create_lead`: flag also from `lead.is_verified` | killed |
| M36 | message stored with `contact_id` null | **survived** |
| M37 | refusal objects not frozen | **survived** |
| M38 | contact joined by caller-ID line | killed |
| M39 | `confirmed_at` off by 1 ms | killed |
| M40 | one address for both channels (phone, else email) | killed |
| M41 | keeps the OLDEST 50, merge correct | **survived** |
| M42 | a confirmed row with null `resolved_at` counts (both guards gone) | **survived** |
| M43 | loop guard on null `resolved_at` gone (SQL kept) | survived (redundant with M06) |
| M44 | booking guidance loses "on this call" | killed |
| M45 | `create_lead`: flag also true for a qualified lead | **survived** |

### Pins for the test author (survivors)

1. M41, M11: with 51 confirmed rows the 51st-newest is not read (a field only it holds is absent);
   with a correction as the newest of 51 rows, the correction wins. Either order of the window
   then fails.
2. M08: the equal-instant case with both insertion orders. The present case inserts the greater id
   first, which is also the order the table returns without any tie-break.
3. M42: a `confirmed` row with a null `resolved_at` and a full payload gives undefined.
4. M12: a payload `{ phone_e164: "", email: "" }` after a full one erases nothing; alone it gives
   undefined.
5. M14: a non-UUID call id returns undefined and does not throw.
6. M36: the queued message's `contact_id` is asserted. Decide the expected value with T4-2's
   question first.
7. M37: writing to `NEEDS_CONTACT.data.guidance` throws or changes nothing.
8. M45: a qualified construction lead on a call that confirmed nothing reports
   `contact_details_confirmed: false`.
9. From the findings: T4-3 (the corrected address), T4-4 (the link invariant), T4-6 (a phone not
   in E.164).

## Not checked

- The whole suite, `pnpm check`, `pnpm sim:all` as a command, `pnpm boundaries`, `pnpm test:pg`
  beyond the two named files.
- The session layer above the registry (`confirmation_flow.ts`, the reply judge, the keypad
  flow): I took "the caller agreed" as given once `canConfirm` passes.
- Real concurrency of the new read on PostgreSQL (two confirmations racing, an erase racing a
  commit) beyond the two proofs run; the age-based erase (`before` set) racing a live call.
- Wall-clock timing. The oracle check compares statement lists, not durations.
- `save_caller_details`' own answers and writes on a spoofed line (the oracle of task 5c).
- Task 2a's uncommitted work in the lane, and whether its start-up refusal covers T4-1.
- `evals/scenarios` (one seeds a verified contact; it needs a live model).
- Any deployed or staging instance. Everything here is "tested in simulation".
