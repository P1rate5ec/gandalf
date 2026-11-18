# HR-1..HR-5, fix round 1 check (766b585..c951aab)

Reviewer: independent security reviewer (role 3 of 3), same as the phase-1 review (`review-hr1.md`).
Date: 2026-11-18. Code under check: `c951aab` (fixes) over `018a0a5` (frozen proofs), base `766b585`.
All runs were in real copies under the scratchpad: `rv2-hr1` (c951aab, used for scratch tests and the
mutation sweep), `rv2-reg` (a second real copy of the worktree at c951aab, used for the regression runs)
and `rv2-base` (the round's changed `src` files put back at 766b585). The worktree was only read
(`git status` clean at the end). After each mutation the file was restored from the worktree by
absolute-path `cp`, and `diff -rq` of `src` against the worktree came back clean.

## Verdict

**Approved with fixes.** All three High findings (H1R-1, H1R-2, H1R-3) and H1R-4 and H1R-5 are closed for
the records and calls the code produces. The decision-8 race is real at the base and closed. I found no
new way to leave card digits on a contact, put an unverified value over a confirmed one, or reach a
non-sequential end state with shipped records.

The fixes: proofs are missing for three locks that matter (decision 8's `FOR UPDATE`, and the order of
the number lock in `writeCallerDetails` and `storeGiven`) and for highest-attempt selection (H1C-2,
mutations R06, R03/R04, R12). The round's new lock adds one new deadlock (H1C-1, Low). Nothing here
blocks a merge on safety grounds. The missing proofs should be added before the lane closes, because
without them a later edit can bring back H1R-1 or H1R-2 with every test still green.

## H1R-1..H1R-8

| ID | Status | Evidence |
|---|---|---|
| H1R-1 (High, stale read: an unverified raw over confirmed N) | **Closed** | P1 (`zz_rv_hr1.pgtest.ts`) on PostgreSQL: at the base, A ends with raw `6475550199`, unverified, over the confirmed N. At c951aab, A ends with raw `+14165550101`, confirmed (15:00). The same race through a spool replay (Q2) and through A's own E.164 save (Q5) is also closed: Q2 at the base gave an unverified raw over N, the new code keeps N confirmed; Q5 at the new code equals the sequential move-first order. Mutations R01 and R02 (no lock, or a lock only after the checks) are killed by `w2_hr1r1_racing_unverified_save`. |
| H1R-2 (High, latest-first replay leaves twelve card digits) | **Closed for shipped records** | `zz_rv_hr4_orders` and `zz_rv2_f2` A0 (PGlite): in every latest-first order, in both configurations, with name `4` or `Ana Lopez`: no card digits on any contact or in any table, and the withdrawn sentence appears once. Two sessions of one call (A9, five orders) are clean. A lead is never lost (A8: name and number kept in four orders). Digits still stay only for records the writer does not produce, or for import rows written by older code (see the F2 attacks and H1C-3). |
| H1R-3 (High, "constructor" gives "function Object" and a lost lead) | **Closed** | `extractDigits("constructor")` gives `""`; `"four one six constructor five five five"` gives `416555`. As a phone answer, "constructor" asks again, and "yes" after it asks again (bounded by MAX_FALLBACK_TURNS = 8, so no endless loop). Next to digit words it gives +14165550188. A name answer "Juan, I'm a constructor" asks for the number and offers no read-back. R14 (plain lookup) is killed by 8 tests. |
| H1R-4 (Low, modes mismatch) | **Closed per F4** | `zz_rv_hr4_modes`: spool mode no longer adds the sentence for a withdrawal of a read-back candidate only, which matches the database-up mode. The record's `phone_withdrawn` is absent. R16 is killed (9 tests). |
| H1R-5 (Low, mask cost; 16 MiB need line) | **Closed per F5** | The F5 proofs pass, and R18, R19, R20 and R22 are killed. CPU time for a 16 MiB need: 8 ms (digits and separators) and 1 ms (prose). Spaced digits take 431 ms, which is N1 (card redaction is quadratic within the 8,192 prefix), registered. No 7-digit or longer run is ever visible (see F5 below). |
| H1R-6 (Low, crossing-save deadlock 40P01) | **Pinned (F6), still present** | P3 gives 40P01 and ok on both the base and the new code. The F6 pins pass in `test:pg`: nothing is half-written, and a task stands for the call. The erase-against-save cycle (Q6) is the same at the base and the new code. The round adds one cycle (H1C-1). |
| H1R-7 (Low, a confirmed save replaces a confirmed number) | **Registered, unchanged** | The code path is not touched by c951aab. |
| H1R-8 (Low, audit reason `line_owner_confirmed` on unverified saves) | **Registered, unchanged** | `src/services/phone_plan.ts:197` still reads `reason: "line_owner_confirmed"`. |

## Decision 8 (`withdrawCallPhone` row lock): judged correct; the race is real

**Reproduced at the base (Q1).** A is in case 4: raw `6475550166` unconfirmed, N confirmed. A holder holds
A's row. The line owner's confirmed save of N on B's call starts and waits on A. Then a card-digit withdrawal
on A's call, with digits `6475550166`, starts and waits. The holder commits.

- Base: A ends with `e164 null, raw null`. The move had given A N as its confirmed raw. The withdrawal had
  read A before the move, so it took the slot. The confirmed N is lost from A and is on B only.
- c951aab: A ends with `raw +14165550101, raw_at 15:01` (confirmed), the same as both sequential orders.

**No proof in the round.** Mutation R06 (drop the `FOR UPDATE`) survives every test.

**Proof shape (PostgreSQL):** a case-4 A; the holder holds A's row; start the move (wait until it waits);
start `withdrawCallPhone(aCall, [R's digits])` (wait until it waits); the holder commits; assert that A keeps
N as a confirmed raw number and that the end state equals one of the two sequential orders. The scratch
code is `rv2-hr1/tests/postgres/zz_rv2_hr1.pgtest.ts`, test Q1.

## New findings

### H1C-1 (Low): the round's new lock in `withdrawCallPhone` adds an erase-against-withdrawal deadlock

- **Where:** `src/services/phone_withdrawal.ts:58-63`. The call is locked, then its contact `FOR UPDATE`.
  An erase (`deleteContactData` and the age purge) locks the contact, then the contact's calls.
- **Reproduction (Q7a):** a holder holds A's row; the erase of A starts and waits; a withdrawal on A's call
  with digits that match nothing on A starts and waits; the holder commits.
  - c951aab: erase ok, withdrawal `40P01`.
  - Base: both ok. At the base a withdrawal that matched nothing never touched the contact.
  - A withdrawal that does match (Q7b) deadlocks at both.
- In every case nothing is half-written and the erased contact stays blank.
- **Effect:** the aborted withdrawal raises a database error on the live path (`persistCallerInput`), and the
  turn is handled as a database failure. If the erase is the victim instead, the owner's erase fails and has
  to be retried.
- **Smallest fix:** none needed now; register it with H1R-6. A real fix needs one lock order for erase and the
  call path, either call before contact in the erase, or contact before call in the withdrawal. With a fix, a
  PostgreSQL proof of the Q7a shape is needed first.
- **Test first:** only if it is fixed.

### H1C-2 (Low, proof gaps): mutations that bring back a fixed race or a fixed leak survive

**R03 and R04 (lock order).** Take the number lock after the own-contact lock in `writeCallerDetails` (R03), or
drop the number lock in `storeGiven` (R04). Each gives a new 40P01 against the line-owner move:

- **Q10:** A's own unverified save of N on A's call waits on A; then the move. The shipped code gives ok/ok;
  with R03, A's save fails with 40P01.
- **Q11:** a settle of N on A's call, where A holds N unconfirmed, waits on A; then the move. The shipped code
  gives ok/ok; with R04, the line owner's confirmed save is the victim (40P01).

**Smallest fix:** add Q10 and Q11 as PostgreSQL pins that both saves succeed.

**R12 (`appliedAttempt` keeps the lowest).** It survives, and it brings back H1R-2's leak (A10).

- **Records:** three attempts. Attempt 1 is an early record with no capture, as the model-turn spool write
  can produce. Attempt 2 holds the twelve digits as the phone. Attempt 3 withdrew them.
- **Order:** replayed 1, 3, 2.
- **Shipped code:** clean.
- **R12:** `411111111111` is stored on a contact, and the task still carries the withdrawn sentence.

**Smallest fix:** add A10 as an F2 proof.

**R06** is the decision-8 gap above.

**Test first:** these are tests only; no code changes.

### H1C-3 (Low, registered limit): F2 trusts the attempt numbers; old rows and hand-made lines are not covered

With latest-first replay, the twelve digits still stay on a contact, and the task says they were withdrawn, in
these cases:

- A1: records with no `attempt`, as in lines written before 6c023cb.
- A2: equal attempts.
- A3: attempts above the 999,999 cap, which both clamp to 999,999.
- A4: a latest import written by code before c951aab, whose audit row has no `attempt`, followed by an earlier
  attempt replayed by the new code.

The writer (`finalize.ts:151`, `++core.spoolAttempts`) never produces A1, A2 or A3. A4 only exists across an
upgrade, and nothing is deployed, so no such rows exist today.

Hostile values are refused at the schema: 0, -1, 1.5, "2", null, 1e20, 2^53 and 1e308 all make the line corrupt.
`Number.MAX_SAFE_INTEGER` parses and is recorded as 999,999. A hand-made line with attempt 999,999 can make the
real later attempts stale (A6), but writing to the spool directory is already full control of the record.

**Smallest fix:** a `docs/limitations.md` entry, no code.

### H1C-4 (Low, pre-existing, outside the diff): `normalizeEmail` reads inherited keys

- **Where:** `src/domain/contact/email.ts:30,37`. `SPOKEN_TOKENS[token]` is a plain lookup.
- **Effect:** "constructor at gmail dot com", "ana at constructor dot com" and "__proto__ at gmail dot com" all
  give `invalid_email`, because the token maps to `function Object()` or `[object Object]`. It fails closed: no
  wrong address is ever stored. Only a spoken address with such a word is refused. The written forms
  `constructor@gmail.com` and `ana.constructor@gmail.com` are accepted.
- **Smallest fix:** `Object.hasOwn(SPOKEN_TOKENS, key) ? SPOKEN_TOKENS[key] : undefined`, with a unit test first.

### Informational (no finding)

- **`number_words.ts:189`** has the same plain lookup (`WORD_TABLE[item.word]`). The function value spreads to
  no class, so "constructor" acts exactly like any other word. I compared 8 phrases and 3 guard sentences with
  "banana" in its place: the spelled numbers, the masks and the violations are identical. No effect.
- **The F3 read-back guard** (`fallback_mode.ts:322`) cannot be reached once `digitOfWord` uses own keys (R15
  survives as an equivalent). It cannot loop: it re-asks, and MAX_FALLBACK_TURNS bounds it.
- **`clipText`** (`tasks.ts:23`, pre-existing) cuts at 2,000 UTF-16 units. An emoji split there is stored as
  U+FFFD (S1). It is cosmetic, and the import does not fail. The 8,192 cut drops the half surrogate correctly
  (S2). R21 (keep the half) survives as cosmetic, because the driver stores U+FFFD either way.

## Attacks run

### F1 on PostgreSQL

Results, new code (c951aab) against the base where it was run:

- **Q1 (decision 8):** closed at the new code; real at the base (above).
- **Q2 (spool replay racing the move):** the base gives an unverified raw over N; the new code keeps N confirmed.
- **Q3/Q4 (settle racing the move, both orders):** fine on both.
- **Q5 (A's own E.164 save of M racing the move):** the new code equals the sequential order; the base lost M.
- **Q8 (settle of an E.164 M after the move):** dropped, as in the sequential orders.
- **Q10/Q11:** ok/ok on the new code.
- **P2:** fine on both.
- **P4:** 23505 on both (pre-existing).

Across all of these I found no non-sequential end state, no dropped confirmed number, and no unverified value
over a confirmed one.

Deadlock cycles:

- crossing saves (P3, pre-existing);
- erase against a save on the erased contact's call (Q6, pre-existing);
- erase against a second-line save (Q9, pre-existing: the save is the victim, nothing written);
- **new:** erase against a withdrawal that matches nothing (Q7a, H1C-1).

I found no other new cycle. The held lock set per save is unchanged; only the inner order moved, and it is the
same order in `writeCallerDetails` and `storeGiven`. For every cycle, the aborted transaction leaves both
contacts as they were and the erased contact blank. The F6 pins show a task stands for the call.

### F2 (PGlite, `zz_rv2_f2.test.ts`)

- A0 (the shipped records) is clean.
- A1 to A4 are covered under H1C-3.
- A6 (a hostile 999,999 attempt) and A7 (`MAX_SAFE_INTEGER`, clamped) are covered above.
- A8: no lead lost.
- A9: two sessions of one call, five orders, all clean.
- A10: clean (the R12 proof shape).
- A replay cannot be cut between the import and its audit row: both are in one transaction
  (`applyRecord`, `inTransaction`).
- Audit payloads hold only integers and booleans:
  - imported: `turns`, `attempt`, `turns_added`, `call_created`;
  - merged: `attempt`, `turns_added`, `turns_redacted`, `urgent_raised`.
- The extra merge row is harmless. `attempt` is capped at six digits, so no digit rule fires on it.

### F3

See H1R-3, H1C-4 and the informational notes.

### F4/F5

- **Modes:** the modes sequence was run in both modes and both configurations (H1R-4).
- **The 2,000 cut:** a number straddling it is masked whole (the F5 pins pass).
- **The 8,192 bound, after the need shrank:** I built a need whose 8 KiB of digits and separators collapse to
  one mark, so the text around 8,192 becomes visible. A phone number cut by the bound then shows at most 6
  digits (`416 555` at back=5; `416 555 0`, 7 digits, is masked).
- **A card cut the same way** shows at most `4111`.
- So no run of 7 or more digits is ever visible. A fragment of up to 6 digits can show only when the summary
  shrank by more than three quarters, which is the exception the F5 proof's header states.
- **Surrogates:** S1 to S3 above.

## Mutation sweep of the new code (22 mutations, `mutations2.log`)

PG = the round's PostgreSQL proofs plus `w2_hr1_line_owner_move.pgtest.ts`; lite = the PGlite and unit sets
named in `mutate2.mjs`.

| # | Mutation | Result |
|---|---|---|
| R01 | writeCallerDetails: own contact read without FOR UPDATE | killed (2 PG) |
| R02 | own contact locked only after the checks | killed (2 PG) |
| R03 | number lock taken after the own-contact lock | **survived, matters** (Q10: new 40P01) |
| R04 | storeGiven: no number lock | **survived, matters** (Q11: the confirmed move is the 40P01 victim) |
| R05 | storeGiven: held contact read without FOR UPDATE | survived, equivalent (writeCallerDetails locks and checks again; Q8 is identical) |
| R06 | withdrawCallPhone: no FOR UPDATE | **survived, matters** (Q1: decision 8 race back) |
| R07 | rule 2: line contact not read again under lock | survived, not shown to matter (Q9 deadlocks with or without it) |
| R08 | stale compares with `<=` | survived, equivalent (an equal attempt is the same record again) |
| R09 | the import's audit row carries no attempt | killed (3) |
| R10 | the lower attempt applied anyway | killed (3) |
| R11 | merge row only on content (drop `newer`) | survived, equivalent in practice (a later attempt always brings later turns) |
| R12 | appliedAttempt keeps the lowest | **survived, matters** (A10: card digits on a contact) |
| R13 | attempt cap removed | survived; only a hand-made attempt over 999,999 shows (a 7+ digit integer in an audit payload) |
| R14 | extractDigits plain lookup | killed (8) |
| R15 | readBack guard dropped | survived, equivalent (cannot be reached after R14's fix) |
| R16 | withdrawn flag for a candidate | killed (9) |
| R17 | withdrawn flag whenever rows were masked | survived, not shown to matter |
| R18 | need summary not cut | killed (1) |
| R19 | cut after redaction | killed (1) |
| R20 | bound 8,193 | killed (1) |
| R21 | half surrogate kept at the cut | survived, cosmetic |
| R22 | bound 1,000 | killed (3) |

10 killed, 12 survived. Four survivors matter (R03, R04, R06, R12); all four are proof gaps and are listed in
H1C-2 and decision 8.

## Regression (did the fix weaken round 0?)

| Run (in `rv2-reg`) | Result |
|---|---|
| The lane's HR-1..HR-5 PGlite proofs, the superseded pins (`w2_13r6_raw_marker`, `w2_13r6_mask_long_numbers`, `w2_13r6_need_line`, `w1_schema_gate`), and every `w2_hr1r1_*` PGlite and unit file: 17 files | exit 0, 226 passed |
| `tests/integration/services/w2_13r*` and `tests/e2e`: 35 files | exit 0, 254 passed |
| `pnpm test:pg` (all PostgreSQL proofs; my scratch PG file was moved out of the copy first): 24 files | exit 0, 107 passed in 141 s. CAP-7 and CAP-12(b) passed, so there was no load-only failure this time. |

## Changes for `docs/limitations.md`

- **H1C-1:** an owner or age erase of a contact during a live split-card withdrawal on that contact's call can
  abort one of the two with 40P01. Nothing is half-written; the erase is retried, or the turn takes the
  database-failure path. This joins H1R-6.
- **H1C-3:** stale-attempt detection trusts the attempt numbers. Spool lines with no attempt (written before
  6c023cb), and import audit rows written before c951aab, are applied as before, so H1R-2's leak can return for
  them. Nothing is deployed, so no such rows exist.
- **F5:** when a need summary's first 8,192 characters shrink by more than three quarters under the long-number
  rule, the task may show up to 6 digits of a number that the bound cut. A run of 7 or more digits is never
  shown.
- **N1** (registered): card redaction is quadratic in a spaced digit run, up to about 1 s of CPU at 8,192
  characters. I measured 0.43 s under load.
- **Pre-existing:** `clipText` can store U+FFFD for an emoji split at 2,000 characters, and `normalizeEmail`
  refuses a spoken address containing an inherited key word (H1C-4).

## Commands and exit codes

| Command | Exit |
|---|---|
| `tsx r2_probe.ts`: attempt parsing, `normalizeEmail` | 0 |
| `tsx r2_nw.ts`, `tsx r2_nw2.ts`: number words with "constructor" | 0, 0 |
| `vitest run zz_rv2_f2.test.ts` (A0-A7), then with `--silent=false` | 0, 0 |
| `vitest run zz_rv2_f2.test.ts -t A8`, `-t A9`, `-t A10` (shipped) | 0, 0, 0 |
| `vitest run zz_rv2_f5.test.ts` | 0 |
| `node mutate2.mjs` (22 mutations; per-run exits in `mutations2.log`) | 0 |
| `vitest run` of the lane PGlite and unit set (17 files) in rv2-reg | 0 |
| `vitest run tests/integration/services/w2_13r tests/e2e` in rv2-reg | 0 |
| `vitest --config vitest.pg.config.ts zz_rv2_hr1.pgtest.ts -t Q7` in rv2-reg, rv2-base | 0, 0 |
| `... -t Q8` in rv2-reg, then with R05 applied and restored | 0, 0 |
| `... -t Q9` in rv2-reg, rv2-base, rv2-reg with R07 applied and restored | 0, 0, 0 |
| `... -t "Q1[01]"` in rv2-hr1; `-t Q10` with R03; `-t Q11` with R04 (each restored) | 0, 0, 0 |
| `vitest run zz_rv2_f2.test.ts -t A10` with R12 applied and restored | 0 |
| `tsx r2_cpu.ts` (CPU time, 16 MiB need) | 0 |
| `PG_TEST_ADMIN_URL=... pnpm test:pg` in rv2-reg | 0 |
| `node dbcheck2.mjs` (a read-only `pg_database` lookup of the 33 scratch database names printed in my logs) | 0 (0 left) |
| Earlier in this check: the PGlite scratch (`rv2_scratch1.log`, 28 tests) and the PG scratch Q1-Q6, P1-P4 in rv2-hr1 and rv2-base | 0, 0, 0 |
| `git -C <worktree> status --short` (empty), `diff -rq` of src against the worktree after every restore (clean) | 0 |

Scratch databases: every scratch test drops its database in `afterEach` (`createScratchPg`).
All 33 names printed by my scratch runs were looked up afterwards, and none is left. The databases made by the
harness-run proofs during the mutation sweep and `test:pg` are not printed by name; they drop their own. I
dropped, altered and stopped nothing myself.

Files: the scratch tests are `rv2-hr1/tests/postgres/zz_rv2_hr1.pgtest.ts`,
`rv2-hr1/tests/integration/services/zz_rv2_f2.test.ts` and `rv2-hr1/tests/integration/services/zz_rv2_f5.test.ts`;
the mutation runner is `mutate2.mjs`; the logs are `*.log` in this scratchpad.
