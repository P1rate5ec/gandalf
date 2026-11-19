# Failing proofs: HR-1 lane, fix round 1 (H1R-1 to H1R-6, and the review's surviving mutations), 2026-11-17

Branch `rebuild/hr1`, worktree `var/wt/hr1`, at `8f6f510` (the coordinator's `766b585` added only the
final review file). Test author only: nothing under `src/` changed; no existing test edited; no git
state changed. Findings: `stages/07_review/output/2026-11-17-w2-hr1-review.md` (H1R-1 to H1R-8 and
its mutation table). Rulings F1 to F6 and the pin list are the coordinator's.

**Totals.** 69 tests in 11 new files (10 test files and one helper): 23 fail today for the reason
their name gives; 46 pass today (pins, controls, and the pins for the review's surviving mutations,
each shown to fail under its mutation). `pnpm lint` and `pnpm typecheck` exit 0.

| File | Tests | Red today | Pass today |
|---|---|---|---|
| `tests/integration/services/w2_hr1r1_support.ts` | helper | | |
| `tests/postgres/w2_hr1r1_racing_unverified_save.pgtest.ts` (F1) | 5 | 2 | 3 PIN |
| `tests/integration/services/w2_hr1r1_replay_orders.test.ts` (F2) | 6 | 3 | 3 PIN |
| `tests/integration/services/w2_hr1r1_not_a_digit_word.test.ts` (F3, and M31) | 24 | 15 | 2 controls, 7 PIN |
| `tests/integration/services/w2_hr1r1_candidate_not_withdrawn.test.ts` (F4) | 4 | 2 | 2 PIN |
| `tests/integration/services/w2_hr1r1_need_line_bound.test.ts` (F5) | 7 | 1 | 6 PIN |
| `tests/postgres/w2_hr1r1_aborted_save.pgtest.ts` (F6) | 4 | 0 | 4 PIN |
| `tests/postgres/w2_hr1r1_pins_erase_race.pgtest.ts` (M10) | 1 | 0 | 1 PIN |
| `tests/unit/adapters/spool/w2_hr1r1_pins_spool_merge.test.ts` (M19, M20) | 4 | 0 | 4 PIN |
| `tests/integration/services/w2_hr1r1_pins_withdrawn_line.test.ts` (M23, M24) | 4 | 0 | 4 PIN |
| `tests/unit/services/w2_hr1r1_pins_units.test.ts` (M27, M30, M34) | 10 | 0 | 10 PIN |

## F1 (H1R-1): an unverified save racing the line-owner move never replaces a confirmed number

PostgreSQL, the reviewer's P1 shape. Contact A holds N (`+14165550101`, stated, confirmed; case 1). B's
call from line N saves N (confirmed, then unverified: both move); A's own call saves raw `6475550199`
unverified. Each run is on its own scratch database: the two sequential orders first (they establish
the legitimate end states: A's and B's phone columns with exact timestamps, both saves' return values,
every audit row as action, entity and payload), then the concurrent run: an owner session holds A's
row; the move starts and the gate waits until it waits for a lock or settled; A's own save starts and
the gate waits for both; the holder commits. Ordered by `pg_stat_activity` lock waits only. A save that
waits is legitimate; both must settle and succeed.

| Test | Today |
|---|---|
| F1 PIN, the confirmed / unverified move, each order alone: A holds N as its confirmed raw (x2) | PIN |
| F1, the confirmed / unverified move at once with A's own unverified save: the end state is a sequential one (x2) | RED: "A's raw number: expected '6475550199' to be '+14165550101'"; "A's raw number keeps N's confirmation: expected null to be '2030-01-07T15:00:00.000Z'"; "the concurrent end state is one of the sequential ones: expected [ …(2) ] to deep equally contain { a: { e164: null, …(4) }, …(3) }" |
| F1 PIN, the mirror for B (case 5): B's own call saves N while a second save on the same call confirms B's own raw | PIN |

**The mirror for B (`keepConfirmedRaw`'s read of B's `phone_raw_verified_at`) cannot be reached as a
race.** The only writers of a contact's `phone_raw` are `writeCallerDetails` (which takes the call row
with `lockCall` before it reads the call's contact) and the clearing writers (withdrawal, erase). A
racing confirmed save of B's own raw number must therefore come through a call whose contact is B.
`calls.contact_id` is set only by `writeCallerDetails` (rules 1 to 3) and the demo seed. B's own call
from N is serialized with the line owner's save by the call lock, so the second save reads B after the
first commits. A second call attaches to B only by rule 2, which needs B to hold that call's line as its
`caller_id` E.164 number; but then `planPhone` returns early ("never replace a line-verified number")
before `keepConfirmedRaw` is consulted, and B cannot hold N as `caller_id` while A holds N (unique). So
the stale read exists but no second writer can reach it. The PIN above runs the one interleaving the
server allows (the second save waits on the call row) and shows B keeps its confirmed raw number.

## F2 (H1R-2): after any replay order no card digits are stored, and the withdrawn sentence is true

The reviewer's sequence (name answer "4", so no contact after the first import; "no"; five unclear
answers; the twelve card digits taken by the bounded close; the last group), spooled from the start,
replayed (a) in reverse, (b) the latest only then all, (c) one at a time with the latest first; each
under the shipped configuration and a default country. Asserted: no card-digit run (the twelve digits,
the full card, or eight consecutive card digits) in any contact field, nor anywhere in the database
(every table, call turns included, as OP-31a scans); the call's callback tasks carry
`WITHDRAWN_PHONE_LINE` exactly once.

| Test | Today |
|---|---|
| F2 shipped config, (a), (b), (c) (x3) | RED: "card digits on a contact: expected [ 'contact phoneRaw', …(1) ] to deeply equal []"; "card digits stored: expected [ 'contacts: 411111111111' ] to deeply equal []" (the sentence is there once today: it is false) |
| F2 PIN a default country, (a), (b), (c) (x3) | PIN (the twelve digits do not parse and are never stored) |

## F3 (H1R-3): a word that is not a digit word is never read as digits

`extractDigits` is exported and tested directly; then real fallback calls with a default country in
both modes (spool then replayed; database up, model down), each against a control run. A run is the
assistant's spoken lines and stored turns, the spool records' captured fields, the contacts (name,
numbers, confirmations), the tasks, the audit payloads and the leads; the run must deep-equal its
control (with the word replaced by a placeholder only where it is part of the captured name). Every run
is also checked for "function" / "native code" anywhere stored or spoken, for "I have ." with nothing
read back, and (when no contact holds a phone) for a task line saying a number is confirmed.

| Test | Today |
|---|---|
| F3 (control) "hello there"; (control) "four one six hello five five five" -> 416555 | pass (controls) |
| F3 "constructor", "Constructor", "I am a constructor" hold no digit (x3) | RED: "expected 'function Object() { [native code] }' to be ''" |
| F3 "four one six constructor five five five" reads 416555 | RED: "expected '416function Object() { [native code] …' to be '416555'" |
| F3 every result of the parser is digits only | RED: "constructor: expected 'function Object() { [native code] }' to match /^\d*$/" |
| F3 PIN toString, valueOf, hasOwnProperty, __proto__ alone and between digit words (x4) | PIN |
| F3 PIN (M31) the name cut reads only digit words: "Ana constructor nine Lopez" keeps its whole name | PIN (see the mutation table) |
| F3 spool / database up: the number answer "constructor" alone vs "hello there" (x2) | RED: '"constructor": "function" or "native code" stored'; the run has "I have . Is that right? ..." where the control asks for the number again |
| F3 spool / database up: "four one six constructor five five five" vs "... hello ..." (x2) | RED: the run reads back "I have 4 1 6. Is that right?" where the control asks for the number again |
| F3 spool / database up: name answer "Juan, I'm a constructor" vs "Juan, I'm a builder" (x2) | RED: "I have . Is that right?" where the control asks the caller-ID question |
| F3 spool / database up: caller-ID choice answer "constructor" vs "hello there" (x2) | RED: "I have . Is that right?" where the control repeats the caller-ID question |
| F3 spool / database up: the name answer alone captures the name "Juan, I'm a constructor" and no phone (x2) | RED: spool 'name answer: "function" or "native code" stored'; database up "no phone from the name answer: expected [ [ null, 'function Object' ] ] to deeply equal [ [ null, null ] ]" |
| F3 PIN spool / database up: the four other inherited names as the number answer, each equal to the "hello there" run (x2) | PIN |

The "between digit words" scripts put one unclear turn ("hmm let me think") before the real number:
without it, "416555" and "4165550188" in two consecutive turns hold a Luhn-valid 13-19 digit window, the
cross-turn card check drops the real number as card digits, and the control itself never reads the
number back (existing fail-closed behaviour, not this round's subject).

## F4 (H1R-4): the withdrawn sentence is for a captured number, not a read-back candidate

The reviewer's sequence (name; "no"; the twelve card digits read back as a candidate, precondition
checked on the spoken "I have 4 1 1, 1 1 1, 1 1 1, 1 1 1."; the last group; "416 555 0188"; "yes"),
in spool mode (replayed) and with the database up, under both configurations.

| Test | Today |
|---|---|
| F4 shipped config / a default country: no withdrawn sentence in either mode; the same phone lines (x2) | RED: "spool mode: the withdrawn sentence: expected [ Array(1) ] to deeply equal []"; "phone lines, spool mode vs. database up: expected [ Array(1) ] to deeply equal []" |
| F4 PIN, database up: no withdrawn sentence; the real number is on the contact (x2) | PIN |

"Phone lines" are HR-4's: callback-task body lines naming a "phone number". The database-up task's
"the number is confirmed by the caller" is not one, and spool mode has no counterpart line; see
question Q1. HR-4's proofs (`w2_hr4_withdrawn_number.test.ts`) are untouched and do not conflict:
their number is CAPTURED by the bounded close (no read-back) before it is withdrawn.

## F5 (H1R-5): the need line's input is bounded

**Bound pinned: 8,192 characters** (four times the 2,000-character task text). The visible text is
exact for any summary whose number sequences do not shrink it below a quarter. I first pinned 65,536,
then measured card redaction (below, finding N1): it grows with the square of a spaced digit run, and
the ruling has redaction run on what is kept, so 64 Ki of hostile input would still cost about a minute
of CPU; 8 Ki costs about a second today.

Bounded work is proved structurally, with no clock: the two rules' own modules
(`src/domain/safety/mask_long_numbers.ts`, `src/domain/safety/redact_card_numbers.ts`; every importer,
the safety index included, reaches the functions through them) are wrapped by pass-through `vi.mock`
spies, and the longest text either is handed during the import must be at most 8,192 characters. This
uses the existing module exports as the seam: no new export is required. A fix that clips inside
`maskLongNumbers` instead of before it would fail this test; the ruling says the prefix is cut first
and redaction runs on what is kept, so I asserted that. Card redaction's bound follows from the ruling's
words "card redaction first, on what is kept".

| Test | Today |
|---|---|
| F5 neither rule is handed more than 8,192 characters (ordinary text + 1 MiB) | RED: "the longest text handed to the long-number rule: expected 1051619 to be less than or equal to 8192"; the same for card redaction |
| F5 PIN ordinary text + 1 MiB of prose / digits and separators / spaces: body equals the body for the summary cut at 8,192 and for the ordinary text alone (x3) | PIN |
| F5 PIN a phone number straddling the 2,000-character cut, offsets 1980 to 2000: no digit visible | PIN |
| F5 PIN a number sequence running on past the bound: no digit visible, "Need: call [number removed]" | PIN |
| F5 PIN a phone number straddling the bound itself (2, 6, 10 characters before it): no digit visible | PIN |

## F6 (H1R-6): an aborted save loses nothing and loses no lead (all PIN)

PostgreSQL. The crossing saves are the reviewer's P3 (A's call from M `+16475550177` confirmed N stated;
B's call from N confirmed M stated; then each call saves its own line, each a move off the other).
Every legitimate end state (neither, each alone, both in either order) is run first on its own scratch
database. The lock timeout is `set lock_timeout = '300ms'` on the test's own session only.

| Test | Today |
|---|---|
| F6 PIN (a) two crossing saves at once: each failure is 40P01 or 55P03; the contacts, every audit row and the surviving save's result equal the matching sequential state; no number digits in audits or tasks | PIN; observed today: "saved, 40P01" |
| F6 PIN (a) a line-owner save aborted by the lock timeout: 55P03, both contacts and the audit trail exactly as before | PIN |
| F6 PIN (b) the caller's agreed save of their line through `registry.confirmAndCommit` fails at the lock timeout: the caller hears `OUTCOME.not_completed`, a callback task for the call, contacts as before | PIN; observed: `error/internal`, task "A request did not go through on the call" |
| F6 PIN (b) two crossing agreed saves committed at once through the registry: each call saved or has a callback/review task, its caller hears which, contacts in a sequential state | PIN; observed: one `ok`, one `error/internal` with its callback task |

(b) passes today, so there is no new finding there. The commit runs in a savepoint, so a 40P01 or 55P03
rolls back only the savepoint, and the outer transaction writes the failure, the action's `failed`
status and the callback task.

## The review's surviving mutations: pins (each passes today, each fails under its mutation)

Each mutation was applied one at a time in a real copy (`scratchpad/ta-hr1/copy`, rsync of the worktree
without `.git` and `var`), the pin file run, and `src/` restored from the worktree and checked equal.

| Mutation | Pin | Red line under the mutation |
|---|---|---|
| M10 `findByPhone(tx, phone, false)` in `planPhone` | `w2_hr1r1_pins_erase_race.pgtest.ts`: A erased while the move waits on A's row (the erase's UPDATE held open, then committed; ordered by locks) | "the erased A stays blank": `raw: "+14165550101", raw_at: "2030-01-07T15:00:00.000Z"` written back onto the erased A; "no release audit: expected 1 to be +0" |
| M19 `covers` ignores `phone_withdrawn` | `w2_hr1r1_pins_spool_merge.test.ts` PIN (M19) | "expected true to be false" |
| M20 `supersedes` ignores `phone_withdrawn` | same file, PIN (M20) | "expected true to be false" |
| M23 the line also on done or cancelled tasks | `w2_hr1r1_pins_withdrawn_line.test.ts` PIN (M23) done / cancelled | "the done task's body: expected 'Captured during an outage (database_u…' to be …" (x2) |
| M24 no clip room (`room = MAX_TEXT`) | same file, PIN (M24) | "within the cap: expected 2111 to be less than or equal to 2000" |
| M27 `more >= 0` | `w2_hr1r1_pins_units.test.ts` PIN (M27) | received "... (missing: contacts.phone_raw_verified_at, enum pending_action_status.declined and 0 more)" |
| M30 name cut at ASCII `\d` only | same file, PIN (M30) x3 | "expected 'Ana ٤١ Lopez' to be 'Ana'"; full-width and Devanagari likewise |
| M31 name cut by plain lookup | `w2_hr1r1_not_a_digit_word.test.ts` F3 PIN (M31) | "expected 'Ana' to be 'Ana constructor nine Lopez'" |
| M34 one leading mark only (`if` for `while`) | `w2_hr1r1_pins_units.test.ts` PIN (M34) x3 | "expected 'call +[number removed] today' to be 'call [number removed] today'"; "call ([number removed] today" |

M31 is pinned at the name cut itself, so it still fails under the mutation after `extractDigits` is
fixed: "constructor" next to ONE digit word is a run of two only if the cut reads inherited keys. M07,
M08, M15 and M25 are not pinned (the coordinator's ruling).

## New finding (not ruled; reported, not tested)

**N1 (suggest Low to Medium; availability): `redactCardNumbers` grows with the square of a long spaced
digit run.** CPU time (`process.cpuUsage`, `tsx`, machine load about 90) on `"4 "` repeated:

| Length | Card redaction | Long-number rule |
|---|---|---|
| 2,048 | 125 ms | 8 ms |
| 4,096 | 275 ms | 5 ms |
| 8,192 | 981 ms | 4 ms |
| 16,384 | 3,841 ms | 20 ms |

A 128 Ki run did not finish in several minutes. By extrapolation, 1 MiB takes hours. Likely cause, by
reading only: the Luhn-window search "longest first, then earliest; recurse on both sides"
(`redact_card_numbers.ts:114`). The callers that are not length-bounded:
- `spool_import.ts` `redactedCapture` (every captured string of a spool record, up to the 16 MiB line
  cap; a hand-made line would hold `pnpm spool:replay` for hours);
- `finalize.ts:146` (transcript turns);
- `caller_input.ts:68` (raw caller text, bounded only by what the transport delivers).

The turn paths in `spool_turns.ts` and `turn_redaction.ts` slice to `MAX_TURN_TEXT` (8,000), about
one second of CPU at worst. F5's structural test bounds the need summary's redaction only. A proof of
the general bound would need a timing assertion or a seam; I recommend a ruling (a bound on every
captured field before redaction, and/or a linear window search).

## Questions for the coordinator (I proceeded on my recommendation)

- **Q1 (F4, "the same phone lines").** The database-up task says "the number is confirmed by the
  caller". Spool mode has no line about the number. Counting that line as a "phone line" would make
  F4 unfixable without changing either mode's fixed text. **Recommended, and done:** HR-4's definition
  (lines naming a "phone number").
- **Q2 (F5, bound).** I pinned 8,192 for the reason above. If you want the 65,536 of my first draft, or
  a bound tied to `MAX_TEXT` by name, change `BOUND` in the test. No other assertion depends on its
  value. **Recommended:** 8,192, and register N1.
- **Q3 (F2, default country).** The default-country runs already pass, so they are labelled PIN. No
  ruling is needed unless you want them to also assert the same phone lines in both configurations,
  as HR-4a does. I did not add that, because F2 does not ask for it.

## Commands (from the worktree; exit codes today)

- `pnpm exec vitest run tests/integration/services/w2_hr1r1_not_a_digit_word.test.ts tests/integration/services/w2_hr1r1_replay_orders.test.ts tests/integration/services/w2_hr1r1_candidate_not_withdrawn.test.ts tests/integration/services/w2_hr1r1_need_line_bound.test.ts tests/integration/services/w2_hr1r1_pins_withdrawn_line.test.ts tests/unit/services/w2_hr1r1_pins_units.test.ts tests/unit/adapters/spool/w2_hr1r1_pins_spool_merge.test.ts`:
  exit 1 (21 failed, 38 passed; 7 files).
- `PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:54329/postgres" pnpm exec vitest run --config vitest.pg.config.ts tests/postgres/w2_hr1r1_racing_unverified_save.pgtest.ts tests/postgres/w2_hr1r1_aborted_save.pgtest.ts tests/postgres/w2_hr1r1_pins_erase_race.pgtest.ts`:
  exit 1 (2 failed, 8 passed). Every scratch database was dropped by the harness; no run was
  interrupted while a PostgreSQL proof was running.
- `pnpm lint`: exit 0. `pnpm typecheck`: exit 0.

## Files for the RED commit

- `tests/integration/services/w2_hr1r1_support.ts`
- `tests/integration/services/w2_hr1r1_not_a_digit_word.test.ts`
- `tests/integration/services/w2_hr1r1_replay_orders.test.ts`
- `tests/integration/services/w2_hr1r1_candidate_not_withdrawn.test.ts`
- `tests/integration/services/w2_hr1r1_need_line_bound.test.ts`
- `tests/integration/services/w2_hr1r1_pins_withdrawn_line.test.ts`
- `tests/postgres/w2_hr1r1_racing_unverified_save.pgtest.ts`
- `tests/postgres/w2_hr1r1_aborted_save.pgtest.ts`
- `tests/postgres/w2_hr1r1_pins_erase_race.pgtest.ts`
- `tests/unit/adapters/spool/w2_hr1r1_pins_spool_merge.test.ts`
- `tests/unit/services/w2_hr1r1_pins_units.test.ts`
- `stages/04_failing_proof/output/2026-11-17-w2-hr1-round1-fix-proofs.md` (this record)
