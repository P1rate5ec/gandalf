# Pins: HR-1 lane, after fix round 1 (R06, R03, R04, R12), 2026-11-18

Branch `rebuild/hr1`, worktree `var/wt/hr1`, at `0174a35` (frozen proofs `018a0a5`, fix `c951aab`, the
reviewer's check). Test author only: nothing under `src/` changed, no existing test edited, no git
state changed. Source: `stages/07_review/output/2026-11-17-w2-hr1-round1-check.md` (decision 8, H1C-2
and the mutation table). I read the reviewer's scratch tests Q1, Q10, Q11 and A10 for their shapes;
nothing of theirs is imported.

All four pins pass on the code as it is. Each fails under its named mutation, applied alone in a real
copy (`scratchpad/ta2-hr1/copy`: a `cp -R` of the worktree at `0174a35` without `.git`). After each
run the mutated file was restored from the worktree, and `diff -rq` of `src` against the worktree came
back clean. The runner is `scratchpad/ta2-hr1/mutate.py`; the logs are `mut_R06.log`, `mut_R03.log`,
`mut_R04.log` and `mut_R12.log`. There is no new finding.

## The pins

The three PostgreSQL pins are in `tests/postgres/w2_hr1r2_pins_races.pgtest.ts`.

Each scenario is set up the same way:
- It runs both sequential orders first, each on its own scratch database. These establish the
  legitimate end states: A's and B's phone columns with exact timestamps, both results, and every
  audit row (action, entity and data).
- The concurrent run is then ordered by held locks only:
  1. An owner session holds A's row.
  2. The first operation starts, and the gate waits until it waits on a lock or has settled.
  3. The second operation starts, and the gate waits for both.
  4. The holder commits.

| Pin | Today | Mutation | Red line under the mutation |
|---|---|---|---|
| PIN (R06), decision 8, the reviewer's Q1 with a case-4 A (raw `6475550166` unconfirmed, N confirmed). The move waits on A's row; then `withdrawCallPhone(aCall, [RAW])` waits; the holder commits. A keeps N as a confirmed raw number, and the end state equals one of the two sequential orders. | pass | `withdrawCallPhone`: the `.for("update")` on the call's contact dropped | "A keeps N as its raw number: expected null to be '+14165550101'"; "A's raw number keeps N's confirmation: expected null to be '2030-01-07T15:01:00.000Z'"; "the concurrent end state is one of the sequential ones: expected [ …(2) ] to deep equally contain { a: { e164: null, …(4) }, …(3) }" |
| PIN (R03), Q10 with a case-1 A. A's own unverified save of N on A's call waits on A's row; then the move. Both succeed (no 40P01), and the end state is a sequential one. | pass | `writeCallerDetails`: `lockPhone` taken after `resolveCallContact(tx, call, true)` | "expected [ 'ok', 'failed: 40P01' ] to deeply equal [ 'ok', 'ok' ]"; "the concurrent end state is one of the sequential ones: … to deep equally contain { …(4) }" |
| PIN (R04), Q11. A holds N stated and unconfirmed, and a proposed `save_caller_details` of N stands on A's call. The settle (`closeUnfinishedActions`, reaching `storeGiven`) waits on A's row; then the move. Both succeed, the confirmed line-owner save is not the deadlock victim, and the end state is a sequential one. | pass | `storeGiven`: its `lockPhone` dropped | "the line owner's confirmed save: expected 'failed: 40P01' to be 'saved'"; "the concurrent end state is one of the sequential ones: … to deep equally contain { …(4) }" |

The R12 pin is in `tests/integration/services/w2_hr1r2_pins_attempt_order.test.ts` and runs on PGlite.
It uses the reviewer's A10 shape, built from HR-4's spooled sequence with the name answer "4":
- Attempt 1 is the earlier record with nothing captured and its first three turns.
- Attempt 2 is the earlier record, which holds the twelve digits.
- Attempt 3 is the later record, which withdrew them.

They are replayed in the order 1, 3, 2.

Two preconditions are checked: the session wrote attempts [1, 2], and the earlier one holds the twelve
digits. The assertions are:
- no card-digit run on any contact;
- no card-digit run anywhere in the database (tasks, audit payloads and transcript rows included);
- the withdrawn sentence appears exactly once.

| Pin | Today | Mutation | Red line under the mutation |
|---|---|---|---|
| PIN (R12), shipped config, no default country | pass | `appliedAttempt`: `attempt > highest` changed to `attempt < highest` (keeps the lowest) | "card digits on a contact: expected [ 'contact phoneRaw', …(1) ] to deeply equal []"; "card digits stored: expected [ 'contacts: 411111111111' ] to deeply equal []" |
| PIN (R12), with a default country | pass | same | **still passes under R12.** With a default country the twelve digits do not parse as a number, so they are never stored by any attempt order. The shipped-config test is the one that kills R12. |

## Notes

- **R03's victim:** with the mutation, the second operation (the line owner's move) was the 40P01
  victim in my runs. The reviewer saw A's own save fail. PostgreSQL picks the victim by which backend
  detects the cycle first. The pin asserts that both succeed, so either victim makes it red.
- **R04 under the mutation:** the settle itself succeeded; only the move failed, as the review says.
- **Nothing is unprovable.** The only part that cannot kill its mutation is the default-country R12
  variant, for the reason given in its row.

## Commands (from the worktree unless marked; exit codes)

- `PG_TEST_ADMIN_URL="postgres://$(id -un)@127.0.0.1:54329/postgres" pnpm exec vitest run --config vitest.pg.config.ts tests/postgres/w2_hr1r2_pins_races.pgtest.ts`: exit 0 (3 passed).
- `pnpm exec vitest run tests/integration/services/w2_hr1r2_pins_attempt_order.test.ts`: exit 0 (2 passed).
- The same PostgreSQL command with the new file beside the lane's `w2_hr1r1_racing_unverified_save`, `w2_hr1r1_aborted_save` and `w2_hr1r1_pins_erase_race`: exit 0 (4 files, 13 passed).
- `pnpm lint`: exit 0. The first run exited 1 on Biome formatting of the new PostgreSQL file; I ran `pnpm exec biome check --write` on the two new files only (whitespace), then reran.
- `pnpm typecheck`: exit 0.
- In the copy, `python3 -I mutate.py` ran `vitest run [--config vitest.pg.config.ts] <pin file> -t <R..>` once per mutation. Every run exited 1, with only the named pin failing; each mutated file was restored and `src` checked equal. I ran it a second time after the formatting fix, with the same red lines.
- Every scratch database was dropped by the harness (`afterEach`). Every run completed; none was interrupted.

## Files for the commit

- `tests/postgres/w2_hr1r2_pins_races.pgtest.ts`
- `tests/integration/services/w2_hr1r2_pins_attempt_order.test.ts`
- `stages/04_failing_proof/output/2026-11-18-w2-hr1-round2-pins.md` (this record)
