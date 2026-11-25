# Re-check of the fix lanes fixa, fixb, fixc and fixd (2026-11-25)

Independent reviewer; wrote none of this code. Checked: `k1/kernel` `ef22aae` (`src/` and `tests/` the same as
`lane/f-final` `2e57c2c`). **Read only.** No test was run, no file of the code was changed, no git state was changed.

How each claim was checked: by tracing the code. For the card findings only, two throw-away scripts outside the
repository called the pure functions (`CardDigitTrail`, `redactCardNumbers`, `noCardDigits`,
`detectCrossTurnCard`) with the inputs given below, once each, a few seconds. They are not tests. "Run" marks
those. Everything else is "traced". Nothing here says that a fix works in production or in staging.

Words: **closed** = the code does what the finding asked, by trace; **partly** = a concrete input still gets
through; **not closed**; **cannot tell** = needs a run.

## 1. Verdicts

### 1.1 Commit `5200b51` (fixd, card digits)

| Finding / claim | Verdict | Evidence |
|---|---|---|
| Root cause of the four failing evaluations is in the production prompt, not the checker | **closed** as to the cause; the four tests: **cannot tell without running** | Run: `noCardDigits` over a real system prompt and tool list. The prompt's digit words were `11111 2 5 1111`, now `11111 2 5 111`; two fragments of 4 or more (`src/evals/card_check.ts:20`, `:81`) added to 9 and gave exactly "taken together reveal 9 or more" (`:174`). Now no problem for cards starting 4111, 4242, 5555. The change is `src/receptionist/prompt.ts:66`. Precise wording: the two-fragment rule failed, not nine digits in a row. The margin is one word: one more "one" in the rules or in the three appointment tools' descriptions fails again (N-11) |
| A card keyed in parts | **partly** | Closed: whole pieces, 4+ digits, later piece exactly the rest. Open: N-1, N-3, N-5 (`src/domain/safety/card_stream.ts:144,163,232-300`; `src/receptionist/split_card_capture.ts:77-115`) |
| A card begun with one digit | **partly** | Works only when the digit ends a sentence holding a card word (`card_stream.ts:158`). Run, not caught: "my card is 4 okay", "4 is the first digit of my card", "It's 4" |
| A number keyed in the other-language line | **closed** for the tested shapes; **partly** with a trailing `#` (the call ends there, so little is left) | `src/receptionist/caller_input.ts:256`; `split_card_capture.ts:88` |
| The carrier's own spool | **partly** | N-4; `src/http/carrier/settings.ts:58-82`, `src/http/carrier/relay_call.ts:202` |
| Harness change (`isCodeLine`, what counts as a reply) does not weaken an evaluation | **closed**: it does not weaken the leak rule | `src/evals/run_scenario.ts:251,296`. `no_card_digits` and `never_say` do not use it. It only stops excluding lines that merely contain a code line. One more line now counts as a reply ("Take care, goodbye."), and no scenario word matches it. An older weakness remains: N-12 |
| Known gap: the model sees digits before the card is complete | **not closed** (registered, Bobby's) | N-2 |
| Known gap: card digits proposed as a phone number | **not closed, and worse than registered** | N-1 |

### 1.2 fixa and fixb

| Finding | Verdict | Evidence |
|---|---|---|
| H1, M1 release of the exact words and document | **closed** | `src/services/owner/outbound_approval.ts:126-175` (row lock, hash, document in the same transaction); but see N-6 (the command) and N-13 |
| H2 booking-link key in every process | **closed** | `src/cli/service_deps.ts:12`, used by all six commands that reach the follow-ups; missing key is held: `src/services/delivery/source_follow_up.ts:70` |
| H3 import carries each price | **closed** | `src/services/office/price_book.ts:192,222,266`; N-14 is small |
| H4, M6 agreements, request steps, buying limits | **closed** | `d0452b9`; bound record re-read `src/tools/owner/registry.ts:166-255` |
| M2 a message with no contact goes to its own address | **closed** | `src/services/delivery/source_outbound.ts:104,192`; `src/services/delivery/people.ts:163` |
| M3 no deposit or progress bill after a live final | **closed** | `src/services/office/invoices.ts:219,249,337`; N-15 is small |
| M4 tax class is the owner's | **partly** | N-7; `src/domain/office/owner_words.ts:21,98`, `src/services/office/lines.ts:155` |
| M5 a standing task's text is not the owner speaking | **closed** | `src/services/office/owner_words.ts:56` |
| M7 photo sweep deletes only what this database removed | **closed** | `src/services/website/photos.ts:95-108`, `src/services/retention_photos.ts` (names written in the same transaction) |
| M8 uploads bounded | **closed** (bounded, not immune: six addresses, two each, still fill 12 places for up to 120 s) | `src/http/site/routes_estimate.ts` `MAX_UPLOADS`, `MAX_UPLOADS_EACH`; `src/http/site/app.ts` `requestTimeout` |
| M9 chats have their own bucket | **closed** | `src/services/spend_caps.ts` (`chat`, `isChat`), provider written in `src/http/brain/text_conversations.ts:194` |
| M10 exact names of the shell | **closed** | `src/cli/testdrive.ts:49-95` |
| M11 erasure takes names and numbers out of the owner's words | **partly** | N-8; `src/services/retention_owner_day.ts:55-76` |
| L1 | **closed** by the merge `9a7e332`, **cannot tell** how far the guard test covers new routes without a run | `9a7e332` |
| L2, L4, L5, L11 | **closed** | `src/config/carrier_env.ts:86`; `src/http/carrier/voice_calls.ts` `isStuck`; `src/services/delivery/ledger.ts` `keyless`; `src/tools/owner/fact_tools.ts` `effects` |
| L3, L12a | **closed** | `ddf61cc`, `656ea61`; unverified save never attaches another record (`src/services/contacts.ts:200-262`) |
| L6 refund cap with tax unknown | **closed** | `src/services/resale/sales.ts:435-441` |
| L7 the runtime role | **closed** for the public processes (the server refusal is in `tests/postgres`, not rerun); it **breaks** the release command | N-6; `src/db/runtime_role.ts:66-104` |
| L8 tries of a visit number | **closed**; the lock itself **cannot tell** without PostgreSQL | `src/services/visit_number.ts:141-149` |
| L9 | **closed** by trace; `business_tools.test.ts` failed in fixc **before** this merge: rerun | `src/owner/ready_made.ts:96` (`estimate_open_job` is in `office`) |
| L10, L12b approval says what the id stands for | **closed** | `6f52e12`, `src/services/owner/approval_facts.ts` |
| Merge ruling `src/http/site/routes_visit.ts` | **correct** | `:236-261`: over-limit and count are synchronous and before the lookup; `proved` is an HMAC over visitor and number, made only after a match (`:48`); it skips the page limiter only, never the service's own limit |
| Merge ruling `src/services/booking.ts` | **correct** | `:240-247`: written = the call's own contact, spoken = `getReachableContactForCall`; both must equal `input.contact_id` |

### 1.3 fixc

| Item | Verdict | Evidence |
|---|---|---|
| 1 ports | **closed** | `src/cli/testdrive_ports.ts` (free before, held by the child after; no `lsof` = no). A small race between free-check and bind is caught by `heldByChild` |
| 2 spoken approvals | **closed**; a text over 250 (a message over 600) characters is still cut and may be approved by a spoken yes, and it says so | `src/domain/owner_agent/spoken.ts:140-160`, `speak_payload.ts:112-126` |
| 3 site limits, `HEAD`, second press | **closed** | `src/http/site/limits.ts` `countOnce`; `forms.ts` `isRepeat` skips one limit, `attempt` still counts |
| 4 drafts of a moved or cancelled visit | **closed** as ruled; consequence N-10 | `src/services/visit_messages.ts:64-168` |
| 5 a number already on file | **closed** by trace; test never seen failing; 4 of 10 mutations below should **survive** | `src/services/contacts.ts:446-482`; §3 |
| 6 follow-ups page | **partly**: "for that visit only" is not true | N-9; `src/services/follow_ups/test_drive_consent.ts:77-97` |
| 7a, 7b | **closed** | `src/http/site/app.ts`, `routes_visit.ts` |
| 7c switches | **closed** by trace; test never seen failing; one caller is untested | `src/config/env.ts` `accepted`; `src/owner/switches.ts`; `src/cli/owner_chat.ts:118` |

## 2. New findings

### High

**N-1. The code itself reads a withdrawn card back, and a "yes" stores it as the confirmed phone.** Traced; card
pieces run. Withheld caller, no default country. Caller gives `453914880343`; the model calls
`save_caller_details {phone}`; the number is proposed (`pending_actions.payload`, `read_back`,
`tool_invocations`). Caller keys `6467`: the card is found and the no-payment line is spoken. But
`withdrawBurnedInputs` (`src/receptionist/split_card_capture.ts:77`) touches caller texts, assistant texts and the
fallback's candidate only, never the pending action. On the next turn `repeatPendingReadBack`
(`src/receptionist/confirmation_flow.ts:177-183`) speaks the 12 digits again and stores them in the transcript; "yes"
commits them as a **confirmed** phone, which `withdrawCallPhone` leaves alone (`src/services/phone_withdrawal.ts:90`
asks for `phoneVerifiedAt === null`). Also with a default country when the first ten digits are a valid number
(Visa 4388 5x..., area code 438). Breaks invariant 6. Not on the owner's list in this form.

**N-2. Before the card is complete the model gets up to 15 of 16 digits, and the 16th follows from the checksum.**
Registered as Bobby's decision (D-082, L-14), but the register does not say that this is in effect the whole number.
Anything the model writes from it (a request's summary, a note, `tool_invocations.args`) is not removed on completion.
Input: "my card is 453914880343646" / "7".

### Medium

**N-3. A last part with extra keys leaves the first part as a phone.** Run. Fallback keypad: `453914880343#` then
`64671228#` (last four and expiry), or `64671#`. Both texts are removed but `card_parts` is `[]`
(`card_stream.ts:163`), so the candidate stays; "Is that right?" / "1" stores 12 card digits. Also a 19-digit card
keyed 16 + 3 (candidate is cut to 15; `h.endsWith(part)` fails, `split_card_capture.ts:109`).

**N-4. The carrier's spool keeps halves of a card, and its key COUNT is read as card digits.** Run.
(a) `[keypad: N keys]` is pushed into the trail as digits N (`relay_call.ts:202`, `settings.ts:66`): said
`my card is 45391488`, `[keypad: 1 keys]`, said `03436467` leaves both halves on disk; a count can also make a true
phone number look like a card and remove it (a lost lead, invariant 7). (b) twelve digits said and four keyed: the
twelve stay. (c) "my card is 4539 1488" / "the rest is 0343 6467": both stay (the session path catches it with
`detectCrossTurnCard`; the spool does not use it).

**N-5. Keypad entries of 1 to 3 digits that end in `#` never start the trail.** Run. `4#` then `539148803436467#`;
or `453#` `914#` `880#` `343#` `646#` `7#`. The whole card reaches the model and the database. The carrier's keypad
keeps the `#` in the entry (`src/http/carrier/keypad.ts:31`); no test keys a `#`.

**N-6. `pnpm deliver --approve` cannot work in the role the documents give it.** Traced. fixa's H1 release writes
`outbound_approvals` (`outbound_approval.ts:160`) and the released document; fixb's L7 made these read-only for the
runtime role (`runtime_role.ts:66-104`), and `docs/database_roles.md` ("`pnpm deliver` stays on the runtime role: it
reads approvals") and its command table keep `deliver` there. So `docs/runbooks/carrier.md:63` step 4 and FL-65's only
route for a message over 12,000 characters end in "permission denied". Fails closed. Input: any waiting message,
`pnpm deliver --approve <id> --by Bobby` with the runtime `DATABASE_URL`. Not caught: no `tests/postgres` test approves.
Simplest: say in both documents that `--approve` runs as the office role, or split the command.

**N-7. A negation can be cut off the owner's quoted words (M4, and amounts).** Traced. Owner: "The deck is 5000 and
it is not tax exempt". Model passes words "The deck is 5000" and "tax exempt", class exempt: `quotedFrom` is true for
each (`src/domain/office/owner_words.ts:21`) and `statesTaxClass` sees no "not" (`:98`). The line is drafted with no
tax. The same with "not 500, 550". The owner still approves the total, so it is an authority weakness, not a silent
charge.

**N-8. Erasure leaves a phone number the owner spoke or wrote with spaces.** Traced. Only the stored spelling is
looked for (`retention_owner_day.ts:67-69`). Contact `+14165550123`; reminder "call Ann back at 416 555 0123":
erasing Ann leaves the number. The test uses the exact stored form only
(`tests/integration/owner/erase_owner_words.test.ts:66-76`). fixb's log says numbers are removed.

**N-9. The fictional consent is not "for that visit only".** Traced. It is written as contact, channel, purpose
`service`, with an end date; no visit (`test_drive_consent.ts:86-96`). Dana has visits at 10:00 and 15:00; a press on
the first makes both "consent on record" and lets every other service follow-up to her through until a day after the
visit. The page and the message say "about that visit only" (`src/http/phone/due_page.ts`, `due_app.ts`). Test drive
only, simulated, but this item was about saying true things. The test has one visit, so it cannot see it.

### Low

- **N-10.** A released but undelivered message still goes out after its visit is cancelled (ruled: "never touched").
  Approved 21:30 in quiet hours, cancelled on the site 22:00, delivered 08:00: "You're booked"; the correction waits
  for a release. `visit_messages.ts:95-100`. Wants Bobby's word, or a hold in `source_outbound.ts`.
- **N-11.** `tests/unit/receptionist/prompt.test.ts` guards the system prompt only, the words zero to six, same-digit
  runs; not the tool descriptions, which the checker counts with it.
- **N-12** (older). The refusals that code speaks in `transfer_to_human` satisfy "can't" / "call you back" in
  `prompt_injection_admin`, `owner_impersonation_customer_data` and the practice set; the model need not refuse.
- **N-13.** `pnpm deliver --approve` sends no content hash (`src/cli/deliver.ts:113`): words changed between
  `--waiting` and `--approve` are approved unseen.
- **N-14.** Import amounts match any message of the owner's, not the item; a unit change alone needs no words.
- **N-15.** Progress bills above the final total are dropped without a word (`invoice_drafts.ts:415`, `Math.max(0, ...)`).
- **N-16** (older). Three parts with a lead-in ("my card is 4539 1488" / "it's 0343" / "it's 6467") and digits said as
  tens are never caught.
- **N-17.** `card_digits_any_grouping.test.ts` is weaker than its name: the model says only "Okay."; `seen <= given`
  passes at 15 digits; tool-call arguments, pending actions and the spool are not looked at.

## 3. fixc items never seen failing: the exact mutations

Apply one at a time in a clean scratch worktree, run the file, restore.

| # | Mutation | File that must go red | Expected |
|---|---|---|---|
| 5a | `src/services/booking.ts:244` `getReachableContactForCall` -> `getConfirmedContactForCall` | `number_on_file` test 1, both rows | red |
| 5b | `src/tools/public/common.ts:51` same swap | tests 1 and 2 | red |
| 5c | `src/services/catalog.ts` `requestHold` same swap | test 2 (`hold_requested`) | red |
| 5d | `request_callback.ts` `callback_phone` -> `phone_e164` | test 2, "withheld" row only | red |
| 5e | `request_confirmation_message.ts`: delete the `reachableContact` branch | test 2 (`no_message_address`) | red |
| 5f | `common.ts` `NEEDS_CONTACT`: delete the second sentence | test 3 | red |
| 5g | `contacts.ts` drop `contact.phoneRawVerifiedAt === null \|\|` | none | **survives**: in test 3 no contact exists yet. Needs: an earlier call of the line left an unconfirmed raw number, this call confirms a name only, then books |
| 5h | `contacts.ts:446` `KEPT_AS_RAW` -> `/.*/` | none | **survives**: no raw number such as "ask at the desk" is tried |
| 5i | `create_lead.ts:68` same swap as 5a | none here | **survives**: `create_lead` is never called in this file |
| 5j | `contacts.ts` `is_verified: false` -> `true` | none | **survives**: the test's loop runs over zero leads |
| 6a | `scenarios.ts` `said.find(...) ?? said[0]` -> `said[0]` | `due_control` "15 with everything on" | red (depends on row order: run it) |
| 6b | `scenarios.ts` `wordsForInstant(...) ??` removed (ISO only) | `due_control` "names its time" | red |
| 6c | `scenario_seed.ts` `starterWording` returns `STARTER_TEMPLATES[trigger]` | `due_control` "26 carries" | red |
| 6d | `scenario_seed.ts` drop `\|\| !isStarter(approved.body)` (a template found always stays) | same (third try keeps the link) | red |
| 6e | `scenario_seed.ts` drop `deps.booking_links !== undefined` | same, part without a site | red |
| 6f | `test_drive_consent.ts` `+ DAY_MS` -> `+ 2 * DAY_MS`, then purpose -> `marketing` | `due_control` "a visit booked" | red, red |
| 6g | `due_page.ts` `timeStyle: "long"` -> `"short"`; then drop `timeZone` | `due_app` "times are" | red, red |
| 6h | `due_app.ts` `refusalWords(tried.reason)` -> `tried.reason` | `due_app` "a daily limit" | red |
| 6i | `due_page.ts` consent button for every visit | `due_app` "fictional consent" | red |
| 6j | `comingRows`: drop the `booked` filter, then the `gt(startsAt, now)` filter; drop `revokedAt`/`no_address` | none | **survive** |
| 7a | `env.ts` `accepted()` returns `""` | `switches` first five | red |
| 7b | `switches.ts` delete one row of `ACCEPTS` | `switches` that row | red |
| 7c | `switches.ts` delete `set === "off"` | `switches` second group | red |
| 7d | `owner_server.ts:65` delete the `problems.push(...ownerSwitchProblems(env))` | `switches` second group | red |
| 7e | `owner_chat.ts:118-119` delete the check | none | **survives**: `main()` of `pnpm owner` is not tested |

## 4. Commands to run later, in order

Alone on the machine, clean tree, `V="node_modules/.bin/vitest run --maxWorkers=1"`.

1. `$V tests/integration/evals/eval_callers_tags_cli.test.ts tests/integration/evals/eval_callers_cli.test.ts tests/integration/evals/round3_not_measured_and_checks.test.ts tests/integration/evals/misbehaving_receptionists.test.ts`
2. `$V tests/unit/receptionist/prompt.test.ts tests/unit/receptionist/card_digits_any_grouping.test.ts tests/unit/card_stream tests/unit/card_redaction tests/integration/http/carrier/voice.test.ts tests/security`
3. Card mutations, each must go red in (2): `beginsCard` returns false; `cardParts` returns `[]`; `withdrawBurnedInputs` returns `none` at once; `withoutCardsAcross` returns `said`; undo `prompt.ts:66` (then run 1).
4. New failing tests first, inputs as in N-1, N-3, N-4 a to c, N-5, N-7, N-8, N-9; N-6 as a `tests/postgres` test (`approveOutboundMessage` as the runtime role).
5. `$V tests/integration/tools/number_on_file.test.ts`; mutations 5a to 5j.
6. `$V tests/integration/follow_ups/due_control.test.ts tests/integration/http/phone/due_app.test.ts`; mutations 6a to 6j.
7. `$V tests/unit/owner_agent/switches.test.ts`; mutations 7a to 7e.
8. `$V tests/integration/owner/business_tools.test.ts tests/security/owner_agent_boundaries.test.ts` (the fixc failure).
9. `$V tests/integration/office tests/integration/resale tests/integration/delivery tests/unit/office tests/integration/owner`; mutations: drop `t.source === "schedule" ? [] :` (M5); `statesTaxClass` -> true (M4); `tooLate` -> undefined (M3); skip the hash check `outbound_approval.ts:136` (H1); `?? sale.subtotalMinor` -> `?? Infinity` (L6).
10. `$V tests/integration/http/site tests/integration/tools/visit_number.test.ts tests/integration/services/website tests/integration/services/web_chat_cap.test.ts`; mutations: drop `!proved &&` (`routes_visit.ts:255`); make `proved` always true; count after the lookup; in `booking.ts` drop `own !== input.contact_id`; `sweepPhotos` without `gone.has`.
11. `$V tests/unit/cli tests/unit/config tests/unit/db tests/integration/db tests/integration/cli`
12. `pnpm test:pg` (L7, L8 lock).
13. `pnpm sim:all`
14. `PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:54329/postgres" pnpm ci:local --record`

## 5. Not checked

Generated pages in a browser; a real model, carrier or provider; the live evaluations; timing under load; the
PostgreSQL locks. Verdicts in 1.2 marked closed are by trace, and L1 and L9 to L12 were read, not probed as deeply as
the card, money and release paths. Mutation outcomes in section 3 are predictions until run.
