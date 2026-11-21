# Voice harness, fix round 2: hand-over, completed 2026-11-21

**Status: completed on 2026-11-21** (`abfdbe8`, superseding the WIP mark of `32270ff`): 35 of 35
mutants killed; 312 tests in 17 files, three times; the runbook proofread. Those counts are
before the third round (below). The round was first stopped mid-way on Bobby's instruction
(session pause) and committed as WIP; the "what remains" list below is kept as it was then and is
done. The final re-check (`stages/07_review/output/2026-11-21-voice-loop-final-recheck.md`)
confirmed the counts and found VLR-21 to VLR-25, which the third round answers.

Rulings being applied: the re-check section "Re-check of fix round 1 (2026-11-21)" in
`stages/07_review/output/2026-11-21-voice-loop-review.md` (VLR-14 High, VLR-15 to VLR-20), as
ruled by the coordinator (session log, 2026-11-21).

## State per ruling (code, tests and documents written for all; all 35 mutants killed)

1. VLR-14 caller ids, planned call count, refusal over the limit, default-limits test, runbooks:
   written. Mutants 0 to 18 killed.
2. VLR-16 scripted latency `not_judged`: written; mutants killed.
3. VLR-17 two bars (`barge_in_report_idle_p95_ms`, `barge_in_mid_stream_wait_p95_ms`),
   `--judge-mid-stream-wait`: written; mutants killed.
4. VLR-15 sample arithmetic: runbook section "Samples: why ten passes" and pins; mutants killed.
5. VLR-18 four runbook sentences, 404 `not_found`: done with tests; mutant killed.
6. VLR-20 per-round seed asserted `[1, 2, 3]`: mutants killed.
7. VLR-19: `docs/limitations.md` NOT edited (the coordinator does at the merge); row text below.
8. The undetectable case: in the runbook under "What a run does not prove".

Design choices: `plain_enquiry` is the one script that withholds its number; each barge-in script
has a second cut-in (so `--repeat 10` gives 20 idle and 20 mid-stream samples); with
`--report-via input` the idle bar is `not_judged`; a capped call is recognised by the greeting
sentence "I can take a message so the team can call you back." and fails the check
`brain_call_limit_reached`; report `schema_version` 3; `--max-barge-in-report-p95-ms` replaced
by `--max-barge-in-report-idle-p95-ms` and `--max-barge-in-mid-stream-wait-p95-ms`. Caller ids:
`+1`, one of 20 area codes (416 excluded), `555`, `0100` to `0199` (2,000 ids; first
`+12015550100`).

## What remained when the round was paused (all done in `abfdbe8`)

1. Finish the mutation run: mutants 11 to 34 of `mut2.py` (copied to the git-ignored
   `var/handover/voice-fix2/` in the main repository, with `bak/` = the reference sources and
   `mut2.log`). Run from the worktree, in the foreground or in chunks: the runner restores a file
   only if it exits normally. After any interruption, diff `src/voice_loop` and the two CLI files
   against `bak/`.
2. Run the voice unit and integration tests three times and `tests/security/import_boundaries*`
   on the final tree (never yet run together after the last edits; last full run mid-edit was
   14 failed, 298 passed; each failing file was fixed and passed alone afterwards).
3. `pnpm lint`, `pnpm typecheck`, `pnpm boundaries` again (all three were clean after the last
   source edit).
4. Proofread `docs/runbooks/voice_loop.md` whole (edited by patch). Do not change the first
   command line under "Run it": a test reads it.
5. The final report per ruling with `path:line`; then the reviewer's final re-check (no third
   round: anything left is a blocker or a registered limit), the whole gate alone, the merge.
   The merge with `w3/policy` conflicts in `docs/architecture.md` on one sentence (keep both rule
   names) and both lanes edit `scripts/import_boundaries/rules.ts` and `direct.ts`.

## Limits a run touches (`--repeat 10` = 70 calls; arithmetic, except where "observed")

| Brain limit (default) | Run reaches | Runs per rolling 24 h |
|---|---|---|
| `max_withheld_calls_per_day` (50) | 10 | 5 |
| `max_calls_per_day` (500) | 60 | 8 |
| `max_calls_per_number_per_day` (20) | 1 per number | 20 |

Observed: the runbook's command passed twice against the in-process brain at default limits.

## Text for `docs/limitations.md` (ruling 7; as of round 2, superseded by the third round's below)

Row: `pnpm voice:loop`, the text-level robot caller and latency harness (`src/voice_loop/`,
`src/cli/voice_loop.ts`; `docs/runbooks/voice_loop.md`): 2026-11-21: implemented and tested in
simulation only. Text over HTTP against the brain app built inside the test process (scripted
model, embedded database, loopback port 0) and against a hostile server on loopback. Never run
against a brain process started with `pnpm brain`, a live model, audio, a speech vendor or a
carrier. With a scripted model no latency bar is judged; the mid-stream barge-in wait is
reported and not judged until the brain's interrupted-turn fix (BR-1). Each run makes real
stored calls that count against the brain's daily call limits (70 for `--repeat 10`: 10 with no
caller id, 60 with fictional numbers). A black-box harness cannot see what the brain stored for
an interrupted turn. Proving commands: `pnpm vitest run tests/unit/voice_loop
tests/integration/voice_loop` (312 tests in 17 files) and `pnpm vitest run
tests/security/import_boundaries`. Next: a model key and a brain started with `pnpm brain`, then
a transport adapter and the bake-off (K2).

Amend line 1412 to: Measured voice latency, interruption quality, recognition accuracy. The only
timings are text-level and brain-only with a scripted model: the in-process tests of
`pnpm voice:loop` (row dated 2026-11-21), which judge no latency bar for a scripted model. No
timing of a live model, of audio or of a carrier exists.

## Fix round 3 (2026-11-21): VLR-21 to VLR-25

Authorised by the coordinator after the final re-check, limited to its five findings. The
implementer's account; the independent reviewer verifies it.

- **VLR-21 (High): a pass means every script reached its point.** A script's point is all of its
  steps (`pointOf`, `src/voice_loop/script.ts`). A call that ends before its last step, whoever
  ended it, is `cut_short` (steps played, steps in the script, the robot's closed end reason) and
  fails the new check `scripts_cut_short`, which names the scripts (`src/voice_loop/robot_caller.ts`,
  `src/voice_loop/report_checks.ts`). Second line: `expectedTotals` (`src/voice_loop/run_plan.ts`)
  computes from the plan alone the caller turns, read-backs, barge-ins and mid-turn hang-ups the
  run must produce; four `at_least` checks compare them with what was recorded, less what capped
  calls would have made; a total the plan asks nothing of is `not_judged` ("not in the plan" on
  the verdict line), never "0 of 0" as a pass. The plan prints the totals. The reviewer's three
  reproductions now exit 1 naming `scripts_cut_short`
  (`tests/integration/voice_loop/voice_loop_point_cli.test.ts`); the runbook's command at default
  limits still passes with every total met.
- **VLR-23:** `--caller-id-base` must be one of the 2,000 fictional ids; counting wraps to the
  pool's next area code and a plan that would run past the pool's end is refused (exit 2).
- **VLR-22:** `--calls-per-day-limit` (500) and `--calls-per-number-limit` (20), "must match the
  brain's configuration", checked with `--withheld-limit` by `src/voice_loop/plan_check.ts` and
  printed in the plan; `--allow-over-limit` overrides all three, with a NOTE naming them.
- **VLR-25:** the NOTE and each call's `caller_id` in the `--out` file are asserted.
- Report `schema_version` 4 (`calls.cut_short`, `expected`, `at_least` checks, `scripts` on
  `scripts_cut_short`); the `--out` file has `limits` in place of `withheld_limit`, and per call
  `steps_required` and `cut_short`.
- Evidence (the implementer's): every new test seen failing before its fix; 34 mutants of this
  round, each in a scratch copy, all killed (two first survived, M18 and M28, and were killed by
  tightening their tests); after the last edit `vitest run tests/unit/voice_loop
  tests/integration/voice_loop` three times, 351 tests in 21 files each time;
  `tests/security/import_boundaries` 622 in 7; `pnpm lint`, `pnpm typecheck`, `pnpm boundaries`
  clean.
- Known weakness, written in the runbook: `caller_turns_sent` is only a floor (a corrected
  read-back sends an extra turn, which hid the missing `silence` step in the `max_turns 2`
  reproduction); `scripts_cut_short` is what catches a short script.
