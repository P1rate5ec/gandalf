# Failing proofs: HR-1 to HR-5 (the line-owner move, and four Lows), 2026-11-17

Branch `rebuild/hr1`, worktree `var/wt/hr1`, at `051762b`. Test author only; nothing under `src/`
changed. Findings and rulings: `stages/07_review/output/2026-11-16-w2-13r-outage-review.md`, last
section (round 5), and the coordinator's rulings in the task brief.

117 tests in nine new files (eight test files and a helper): 81 fail today for the reason their
name gives, 36 pass today (pins and one precondition). Seven existing tests in three files were
rewritten by the test author on the coordinator's supersession ruling (below); all seven fail today
for the superseding reason. `pnpm lint` and `pnpm typecheck` pass. Revised once on the coordinator's
rulings of 2026-11-17 (HR-2 cap of 10 and `missing_total`, HR-3c/d dropped, HR-5 leading "(" and
"+", the supersessions).

| File | Tests | Red today | Pass today |
|---|---|---|---|
| `tests/integration/services/w2_hr1_support.ts` | helper | | |
| `tests/integration/services/w2_hr1_line_owner_move.test.ts` | 25 | 11 | 14 pins |
| `tests/postgres/w2_hr1_line_owner_move.pgtest.ts` | 6 | 6 | |
| `tests/integration/cli/w2_hr2_schema_refusal.test.ts` | 4 | 4 | |
| `tests/postgres/w2_hr2_schema_refusal.pgtest.ts` | 1 | 1 | |
| `tests/integration/services/w2_hr3_fallback_name.test.ts` | 17 | 14 | 2 pins, 1 precondition |
| `tests/integration/services/w2_hr4_withdrawn_number.test.ts` | 5 | 5 | |
| `tests/unit/services/w2_hr5_mask_long_numbers.test.ts` | 54 | 36 | 18 pins |
| `tests/integration/services/w2_hr5_need_line.test.ts` | 5 | 4 | 1 pin |

## HR-1: the line-owner move never drops a confirmed number

Through the two public entry points (`saveConfirmedCallerDetails`, `saveUnverifiedCallerDetails`).
Contact A (its own call, no caller ID) holds N as a stated E.164 number; a call from line N saves
N for contact B. Every A shape of the ruling, each under a confirmed and an unverified save by B
(the move is taken on ownership). Each test checks A's phone columns with exact timestamps (case 2:
confirmed or not), that every confirmed number A held is still on A, A unchanged in full in case 5,
B's phone columns, the call row's caller ID, one "Possible duplicate contact (phone)" task, the
release audit (A's id in cases 1 to 4, none in case 5) and no digit run of N or R (full national
number or last seven digits) in any task title, body or audit payload. Cases 4 and 5 are also run
with B already holding a confirmed raw number of its own (it must stay).

| Test | Today |
|---|---|
| case 1, no raw, N confirmed / unconfirmed (x2 saves) | pins |
| case 2, raw equals N: both confirmed, only raw, neither (x2) | pins |
| case 2, raw equals N, only N's E.164 confirmed (x2) | RED: `raw_at: "unconfirmed"` expected `"confirmed"` (the raw's own null marker is kept) |
| case 3, R unconfirmed / confirmed, N unconfirmed (x2) | pins |
| case 4, R unconfirmed, N confirmed, with and without B's own raw (x4) | RED: A ends `raw: "6475550166", raw_at: null`; "A's confirmed number N is still on A: expected [ null, '6475550166' ] to include '+14165550101'" |
| case 5, both confirmed, with and without B's own raw (x4) | RED: "contact A: expected { e164: null, ... } to deeply equal { e164: '+14165550101', ... }" (the move happens) |
| case 5, then a second call from N saves it confirmed | RED: the contacts holding N as `phone_e164` are `[B1]`, expected `[A]` |

PostgreSQL (`w2_hr1_line_owner_move.pgtest.ts`, a scratch database per test, saves as the runtime
role after the production grants): case 4 and case 5, each under both saves (4 RED, same failures
as above), and two calls from N saving N confirmed at once, each on its own server session (2 RED).
The concurrent proofs are ordered by a lock, never by time: an owner session holds A's row
(`select ... for update`); the gate opens once every save is waiting for a lock or already settled
(polled from `pg_stat_activity`; a correct implementation that never touches A's row, as case 5
may, is not held). Both saves must succeed; A as ruled; exactly one contact holds N as
`phone_e164` (B in case 4, A in case 5); each line owner keeps N (E.164 or raw); at most one
release audit. RED today: "both saves succeed: expected [ 'failed: 23505', 'saved' ]" (the second
save meets `contacts_phone_e164_key`, A has lost N). `phone_e164` has the uniqueness rule
`contacts_phone_e164_key`; case 5 is tested against it in both files.

## HR-2: the start-up refusal names what is missing

The coordinator's ruling: `SchemaBehindError` keeps its fixed `message` and its `missing` list
capped at 10, and carries the total in a new numeric field `missing_total`; the printed line adds
the names of `missing`, sorted, then "and N more" with N = `missing_total` minus the names printed.
The real `pnpm retention:purge` entry point, `DATABASE_MIGRATE=off`. Each printed-line test checks
exit 1, no stack, nothing on stdout, exactly one stderr line, the advice "run pnpm db:migrate as
the owner role", and that nothing of the database's location is printed.

| Test | Today |
|---|---|
| HR-2a PGlite at migration 0005: the line names exactly `contacts.phone_raw_verified_at` | RED: "expected 'retention:purge: database schema is b…' to contain 'contacts.phone_raw_verified_at'" |
| HR-2b empty database: the error's names (at most 10), sorted, each one the check reports, then "and N more" with N the rest of the total | RED: "at least one name: expected 0 to be greater than 0" |
| HR-2e the error keeps its fixed message and at most 10 names, and `missing_total` equals the check's full count | RED: "missing_total: expected undefined to be 268" |
| HR-2c one column and one enum label missing: both listed, sorted, no "and N more" | RED: names `[]` |
| HR-2d PostgreSQL, the column dropped, as the runtime role: the line names it; no URL, user, host, port, database or role name printed | RED: same as HR-2a |

## HR-3: a fallback name does not carry spoken digits

A real fallback session with a default country: spool mode (then replayed) and database up with
the model down. Checks the record's captured name (spool), the contact's name, that the cut-off
text is in no contact, task, audit payload or lead, and that the transcript keeps the answer.
Number words are the fallback parser's own (`extractDigits`: zero, oh, one to nine); a precondition
test pins that list.

| Answer | Stored name | Today |
|---|---|---|
| "Ana four one one one one" (the reviewer's) | Ana | RED x2: "expected 'Ana four one one one one' to be 'Ana'" |
| "my name is Ana Lopez oh two" | Ana Lopez | RED x2 |
| "Ana Nine Lopez" | Ana Nine Lopez | pins x2 |
| "Ana Nine Lopez zero seven" | Ana Nine Lopez | RED x2 |
| "Ana Nine Nine Lopez" | Ana | RED x2 |
| "Ana 41 Lopez" | Ana | RED x2: no name stored today (the whole name is refused) |
| "Ana Lopez four one six five five five zero one eight eight" (also read back as the number) | Ana Lopez | RED x2 |
| "four one" | none (handled as today: no name captured) | RED x2: stored as "Four One" |

HR-3c and HR-3d (the callback task describing a fallback name with nothing left) were DROPPED on
the coordinator's ruling: an unreadable name in the fallback is handled as today; only "stored
nowhere" is asserted. The import path's description of an unreadable captured name stays pinned
by OP-37 (`w2_13r6_unreadable_fields.test.ts`, unchanged).

## HR-4: a withdrawn number is mentioned in the callback task

The reviewer's sequence (as OP-31a): the bounded close takes twelve card digits as the phone, then
the last group. Each test runs the shipped configuration and a default country and requires, in
each, exactly one callback-task line naming a phone number, "withdrawn", card, and the transcript,
with no digit; no card digits in tasks or audit payloads; and the same phone lines in both
configurations.

| Test | Today |
|---|---|
| HR-4a spool mode, replayed mid-call then after (twice) | RED: "one withdrawn sentence: expected +0 to be 1"; with a default country the task says "could not be read" instead |
| HR-4a spool mode, all attempts after the call, then the same records again | RED, as above |
| HR-4b database up, the last group said once / twice (a repeated turn) | RED x2 |
| HR-4c the sentence is the same in spool mode and with the database up | RED |

## HR-5: the need line's long-number rule (added by the coordinator)

`maskLongNumbers`, then the need line through the import. Ruling: digit groups separated by any run
of spaces and/or punctuation (comma, slash, backslash, semicolon, colon, dot, any dash,
parentheses, plus, underscore, pipe) and/or the standalone word "and" (any case) are one
sequence; seven or more digits hide the whole sequence (inner separators included, and a "(" or "+"
directly before the first group; punctuation after the last group stays outside); six or fewer
stay as written; any other word ends the sequence. Today's spoken joiners stay as OP-34 pins them.

| Test | Today |
|---|---|
| HR-5a, per joiner (17 new: comma, comma+space, slash, spaced slash, backslash, semicolon, colon, colon+space, `) `, `(`, plus, underscore, spaced pipe, "and", "AND", ", And ", " ,; "): `123<j>456` kept as written, `123<j>4567` hidden, `call 123<j>4567 today` -> `call [number removed] today` | RED x17: e.g. "\"123,4567\": expected '123,4567' to be '[number removed]'" |
| HR-5a, joiners of today (dot, dash, spaced dash, en dash, em dash, minus sign, space) | pins x7 |
| HR-5b mixed joiners and digit words, a leading "(" or "+" inside, trailing punctuation outside, "and" joins while "or" ends (19 cases, among them `(416) 555-0101` and `+1 416 555 0101` -> `[number removed]`, `call +1 (416) 555-0101.` -> `call [number removed].`, `numbers 416 555 0101 and 647 555 0199` -> one mark, `1234, 567 or 89` -> `[number removed] or 89`) | RED x19 |
| HR-5c the ordinary phrases ("2 bathrooms and 3 bedrooms", "3/4 inch", "1,200 square feet", "at 5:30", "12/25", "2 bathrooms 3 bedrooms 15 windows", "between 123456 or 7", "on 12/25, 3/4 inch pipe", empty) and another word ending a sequence | pins x10 |
| HR-5d masking twice equals masking once | pin |
| HR-5e need line: twelve card digits with commas hidden (KL-5 closed) | RED: "card digits in the task: expected [ Array(1) ] to deeply equal []" |
| HR-5e need line: numbers with slashes and semicolons hidden beside ordinary numbers kept | RED |
| HR-5e need line: two numbers joined by "and" give one mark | RED |
| HR-5e need line: a number in parentheses with a colon, the parenthesis inside the mark | RED |
| HR-5e need line: ordinary numbers only, kept as given | pin |

A scratch sketch of the rule (outside the repository) gives every expected output of HR-5b, HR-5c
and HR-5e.

## Supersessions (ruled by the coordinator, 2026-11-17; edited by the test author)

Only the named assertions changed; each title keeps its name and ends "(superseded by HR-n,
2026-11-17)". All seven fail today for the superseding reason.

| File, test | Was | Now | Today |
|---|---|---|---|
| `tests/integration/services/w2_13r6_raw_marker.test.ts`, OP-36 pin "the old contact's own UNCONFIRMED raw number (its stated E.164 confirmed) ..." (HR-1 case 4) | A keeps `raw: KEPT_DIGITS` unconfirmed, withdrawable | A holds `raw: N` confirmed (V); a withdrawal of N's digits is refused | RED: A ends with the old raw number |
| `tests/unit/services/w2_13r6_mask_long_numbers.test.ts`, OP-34 pins "kept: unit 1234, 567 King St", "kept: 1,000,000 dollars", "kept: 12 and 34567", "kept: 1998/2005" (HR-5) | kept as written | one mark each (`unit [number removed] King St`, `[number removed] dollars`) | RED x4: "expected '1998/2005' to be '[number removed]'" |
| same file, OP-34 pin "hidden: my numbers are 416 555 0101 and 647 555 0199" (HR-5) | two marks | one mark | RED |
| `tests/integration/services/w2_13r6_need_line.test.ts`, KL-5 (HR-5) | the card digits stay in the need line | `Need: my card is [number removed]`, no card digits | RED: "expected 'Need: my card is 4111, 1111, 1111' to be 'Need: my card is [number removed]'" |

The over-masking HR-5 brings (amounts of a million or more written with commas, year ranges, a unit
number next to a street number) is accepted by the coordinator and registered: it fails closed and
the transcript keeps the words. `tests/integration/cli/w1_schema_gate.test.ts` is not edited and
passes (12 of 12): HR-2 was changed so that it does not conflict.

## Registered readings (the coordinator's rulings, 2026-11-17)

- HR-1, case 5 with B already holding a confirmed raw number: B keeps it and N stays only on the
  call row, for a confirmed and an unverified save alike.
- HR-1, case 2 is the same text only; the same number in another written form is a different
  number.
- HR-1, two concurrent saves must both succeed.
- HR-3, number words are the fallback parser's digit words only (zero, oh, one to nine); "double",
  "triple", teens and tens are not counted.
- HR-4, "the same sentence" means identical phone lines in both configurations.
- HR-5, the spoken joiners stay as OP-34 pins them; a leading "(" or "+" is inside the mark.

## Not tested, not provable here

- HR-4, the order "the latest attempt first": that attempt's record no longer holds the number and
  nothing in it says one was withdrawn.
- Two separate processes (the concurrent proofs use two server sessions in one process); deadlock
  detection timing (the proofs require success, not a bounded time).

## Commands (from the worktree; exit codes today)

- `pnpm exec vitest run tests/integration/services/w2_hr1_line_owner_move.test.ts tests/integration/cli/w2_hr2_schema_refusal.test.ts tests/integration/services/w2_hr3_fallback_name.test.ts tests/integration/services/w2_hr4_withdrawn_number.test.ts tests/unit/services/w2_hr5_mask_long_numbers.test.ts tests/integration/services/w2_hr5_need_line.test.ts`:
  exit 1 (74 failed, 36 passed).
- `PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:54329/postgres" pnpm exec vitest run --config vitest.pg.config.ts tests/postgres/w2_hr1_line_owner_move.pgtest.ts tests/postgres/w2_hr2_schema_refusal.pgtest.ts`:
  exit 1 (7 failed). `pnpm test:pg` runs every proof file (it forwards no file arguments).
- `pnpm lint && pnpm typecheck`: exit 0.
- The edited and conflicting existing files: `pnpm exec vitest run tests/integration/services/w2_13r6_raw_marker.test.ts tests/unit/services/w2_13r6_mask_long_numbers.test.ts tests/integration/services/w2_13r6_need_line.test.ts tests/integration/cli/w1_schema_gate.test.ts`:
  exit 1 (7 failed: the seven superseded tests; 50 passed, w1_schema_gate 12 of 12).
