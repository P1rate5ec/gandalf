# Check of the voice harness's fix round 3 (2026-11-21)

Commit `57e91d8` on `lane/voice`, diffed against its parent `93e850e` (the filed final
re-check): 25 files, +1729/-208. Same independent reviewer, who wrote none of the harness and
none of the brain. The lane was only read (git status clean before and after; HEAD unchanged).
Probes ran in real copies of HEAD (`git archive HEAD | tar -x`) in new `mktemp -d` directories
under the session scratchpad, `node_modules` symlinked from the lane. No `.env*` opened, no
process signalled, no brain process started: "the real brain" is `buildBrainApp` built inside
the test process with the scripted model and the embedded database on `127.0.0.1` port 0 (as
`tests/integration/voice_loop/cli_run.ts` does). "Hostile" and "plausible" brains are small
HTTP servers on loopback. No conclusion rests on wall-clock time.

## Verdict

**APPROVED for the gate**, with the registered limits below. VLR-21 is closed: all three of my
reproductions now exit 1 and name `scripts_cut_short`. Cut-short calls never shrink what the
run must reach, and only capped calls are excused, which fail their own check. The runbook's
command still passes at default limits. VLR-22, VLR-23 and VLR-25 are closed. No id outside
555-0100..0199 came out of any of 7,936 accepted plans. I wrote 20 mutants of my own and all
20 are killed. One new finding (VLR-26) is Low wording on a verdict line that has already
failed. The rest are limits of what a black-box text harness can know, each with wording for
`docs/limitations.md`. None of them lets a PASS stand on a script that was cut short or that
skipped its read-back, cut-ins or hang-up.

## Gates

| Command | Where | Result |
|---|---|---|
| `pnpm lint` | copy | 0 (1046 files, no fixes) |
| `pnpm typecheck` | copy | 0 |
| `pnpm boundaries` | lane, read-only | `import boundaries: ok` |
| `vitest run tests/unit/voice_loop tests/integration/voice_loop`, three times | copy | 351 passed in 21 files, each time |
| `vitest run tests/security/import_boundaries` | lane, read-only | 622 passed in 7 files |

The implementer's counts are confirmed.

## Status

| Id | Status | Evidence |
|---|---|---|
| VLR-21 (High) | **Closed** | Below |
| VLR-22 (Low) | **Closed** | `--script silence --script dtmf_answer --repeat 300` (600 numbered calls) is now refused with exit 2: "over --calls-per-day-limit 500 (the brain's max_calls_per_day)". `--repeat 250` (500 numbered calls, exactly at the limit) is allowed, which matches the brain's `>=` cap on the count of *other* calls. `--calls-per-number-limit 0` is a usage error. My mutants N13 to N16 are all killed |
| VLR-23 (Low) | **Closed** | Checked through the command: `+12025559990` and `+14165550100` are refused ("must be one of the fictional caller ids"); `+12285550199` (the last id) is accepted for one numbered call and refused for two; `+12015550199` with two calls wraps to `+12025550100`; the base `+12015550101` with 2,000 calls is refused. Exhaustive check with my own script over every one of the 2,000 bases and five plans (pool-end exactly, pool-end plus one, one call, the seven scripts once, the seven scripts ten times): 7,936 accepted plans, 2,064 refused, **0 ids outside +1 / pool area code / 555 / 01xx, 0 ids the brain's own `callerIdOrNull` would discard, 0 duplicates in a run**. Mutants N17 and N18 are killed |
| VLR-24 (Low, record) | **Closed in part** | The hand-over now says "completed" and records rounds 2 and 3. Its row for `docs/limitations.md` is still the round-2 text (see the end): **not true as written** |
| VLR-25 (Low) | **Closed** | The NOTE and the per-call `caller_id` in `--out` are asserted (`voice_loop_plan_cli.test.ts`). The round-2 survivors R10 and R11 have new tests that would kill them. I did not re-run those two mutants |

### VLR-21 in detail

- **My three reproductions, re-run unchanged against the new code:**
  - The runbook's command, live, against a brain that hangs up before every read-back and every
    mid-turn hang-up: exit 1. It fails `scripts_cut_short` 20 (phone_number_corrected 10,
    hangup_mid_turn 10), and also `read_backs_checked` 0 of 10, `hangups_made` 0 of 10 and
    `caller_turns_sent` 170 of at least 190. Each call is printed as "CUT SHORT after 1 of 2
    step(s): the call ended (assistant_hangup; the brain's end reason: assistant_hangup)".
  - Scripted, `--repeat 10`, a brain that hangs up in every greeting: exit 1. It fails
    `scripts_cut_short` 70 (all seven scripts named) and all four totals.
  - The real brain with `limits.max_turns: 2`, the runbook's command: exit 1 with
    `scripts_cut_short` 10 (silence 10, "after 3 of 4 step(s) ... the brain's end reason:
    limit_reached"). With `max_turns` 3 or 4 it passes.
- **The runbook's command still passes at default limits.**
  - Step clock, twice on one brain: exit 0, 70 completed, all four totals met: caller turns
    200 of at least 190, read-backs 10 of 10, barge-ins 40 of 40, hang-ups 10 of 10.
  - Real clock, `scripted`, three more runs (one with `--report-via input`): exit 0 with
    identical counts.
  - The sixth run on that brain is capped on its 10 withheld calls. It fails only
    `brain_call_limit_reached`, as before.

### Can a pass still rest on a script that did not do its job?

| Case | Result | Judgement |
|---|---|---|
| Every call capped (hostile) | exit 1, `brain_call_limit_reached` 7. All four totals `not_judged` ("every call that would make one was answered on the brain's call-limit path") | Right. The excuse applies only to calls that fail their own check |
| Every other call capped | exit 1, `brain_call_limit_reached` 7 plus the played calls' own failures | Right |
| Capped and cut in the same greeting (cap sentence plus a `hangup` action) | `call_limited` wins, so it is not cut. Exit 1, `brain_call_limit_reached` 7 | Right: one failing name, not two |
| **Can the subtraction shrink the totals until a run passes?** | No. Only `call_limited` calls are subtracted (`report_checks.ts` `expectedOf`), and any such call fails `brain_call_limit_reached` (at most 0), so a run with any subtraction cannot pass. Cut-short and failed calls are never subtracted. My mutant N4 (subtract cut-short calls too) is killed by three tests | **No hole** |
| Every step completed but every read-back wrong | exit 1, `read_backs_unrecovered` 10 | Right |
| The brain hangs up on `dtmf_answer`'s last step | exit 0, not cut short | Right: every step was played |
| The same, one step early | exit 1, `scripts_cut_short` (dtmf_answer 10, "after 2 of 3") | Right |
| A connected transfer before the last step | No harness script asks for `connected`. The unit test (`robot_cut_short.test.ts`) and `robot_caller_http.test.ts` give `cut_short` with end reason `transferred`, and my N1 kills it | Right |
| A failed transfer at `plain_enquiry`'s first step | exit 0 (the robot reports `failed`, the brain answers, and the script plays on) | Right: the script reached its point |
| **`caller_turns_sent` is only a floor** | Correct as the implementer states: a corrected read-back sends extra turns. But it is the second line of defence. Every played step sends input, and the one step that can end without sending (`confirm_read_back` with no digits heard) records an unrecovered read-back, which fails. `scripts_cut_short` is judged per call, so extra turns in one call cannot cover a short call elsewhere. My N8 (no caller turns expected) is killed | **Registered limit, not a blocker**. Already stated in the runbook's checks table, so no row is needed |
| **A brain that never closes a silent call** | exit 0 against a plausible brain that never hangs up: the robot plays the three silences and ends the call itself | **Registered limit**. The scripts are the caller's half and expect no brain behaviour (runbook: "Not task completion"). The same holds for `dtmf_answer` (nothing checks that the brain asked for the keypad). Wording below |
| **`buildReport` without a plan** | `expected: null`, no totals judged. `scripts_cut_short` still works whenever the robot played the calls. The command always gives the plan; my N12 (it does not) is killed by five tests | **Registered limit** for a future transport that builds its own report. The runbook says it must pass the plan. Wording below |

### A false FAIL: `limits.silence_reprompts`

On the real brain, `silence_reprompts: 1` closes `silence` after 3 of 4 steps. The run exits 1
and names only `scripts_cut_short` (silence 10, "the brain's end reason: assistant_hangup").
With 3 re-prompts it passes, because the brain does not close the call and the robot ends it,
which is the limit above. **Acceptable:** the run fails closed, under the right name, and the
line says how many steps were played and who ended the call. The harness cannot read the
brain's configuration and should not guess it. The runbook does not mention it yet, so it is a
registered limit (wording below).

## New findings

### VLR-26 (Low) The verdict line says "not in the plan" for totals excused by capped calls

`report_table.ts` `notJudgedWords` gives every `not_judged` total the words "not in the plan",
including those `not_judged` because every call that would make one was capped (reason
`all_capped`). Seen in my every-call-capped run and in the per-number exhaustion run: "verdict:
FAIL (...; not in the plan: caller_turns_sent, read_backs_checked, ...)", when the plan did hold
them. The check lines above it give the right reason, and this can only appear on a run that
already fails `brain_call_limit_reached`, so no verdict is affected. The runbook says the same
thing ("the verdict line names it ('not in the plan: ...')"). Registered limit wording: "On a run
that has calls answered on the brain's call-limit path, the verdict line of `pnpm voice:loop`
lists the totals those calls excused as 'not in the plan'. The check lines give the true
reason."

### VLR-27 (Low) The same `--script` given twice makes a false FAIL

`--script plain_enquiry --script plain_enquiry` gives both calls of a pass the same provider call
id (`name:run:round`). The brain resumes the second one, and the run fails `failed_calls`
("CallResumed: the brain already knew this provider call id"). It fails closed, under an honest
message, and predates this round (the id format is from round 1). Wording: "`pnpm voice:loop`
gives repeated `--script` names the same provider call id within a pass; the second call is
resumed by the brain and fails the run. Name each script once and use `--repeat`."

## Mutations

Twenty mutants of my own on this round, in a separate copy. Each ran against the whole voice
unit and integration suite (351 tests), and a mutant is killed when the suite fails. **20
killed, 0 survived.** After the run the copy's sources were identical to the lane's.

| Mutant | Tests failing |
|---|---|
| N1 the last step may go unplayed (`stepsPlayed < steps - 1`) | 6 |
| N2 a capped call is also cut short | 5 |
| N3 a failed call is also cut short | 12 |
| N4 cut-short calls excused from the totals like capped ones | 3 |
| N5 a total of one is not judged (`limit > 1`) | 7 |
| N6 totals may fall one short | 1 |
| N7 one cut-short call allowed | 7 |
| N8 no caller turns expected | 18 |
| N9 mid-stream cut-ins not counted in the expected barge-ins | 4 |
| N10 read-backs expected once, not per pass | 3 |
| N11 a cut-short call also counted as failed | 3 |
| N12 the command gives the report no plan | 5 |
| N13 the per-day limit refuses a plan exactly at the limit | 3 |
| N14 the per-number limit never checked | 1 |
| N15 the default per-day limit 5000 | 5 |
| N16 most calls per number always 0 | 1 |
| N17 the command's pool-end check one too generous | 1 |
| N18 an unknown area code accepted as a base | 3 |
| N19 the CUT SHORT line never printed | 3 |
| N20 a cut call's robot end reason always `caller_hangup` | 6 |

N6, N14, N16 and N17 are each killed by one test only. They are pinned, thinly. I did not re-run
the implementer's 34.

## `docs/limitations.md`

**The implementer's proposed row is not true as written.** The only row in the hand-over is the
round-2 text. Its heading says "superseded by the third round's below", but no third-round row
follows. It gives "312 tests in 17 files" (now 351 in 21). And it says nothing of what round 3
changed or of the limits above. The row I propose, true at `57e91d8`:

Row: `pnpm voice:loop`, the text-level robot caller and latency harness (`src/voice_loop/`,
`src/cli/voice_loop.ts`; `docs/runbooks/voice_loop.md`): 2026-11-21: implemented and tested in
simulation only. Text over HTTP against the brain app built inside the test process (scripted
model, embedded database, loopback port 0) and against hostile servers on loopback. Never run
against a brain process started with `pnpm brain`, a live model, audio, a speech vendor or a
carrier. A pass requires every script to play all of its steps (`scripts_cut_short`) and the
plan's totals of caller turns, read-backs, barge-ins and mid-turn hang-ups to be reached. The
scripts are the caller's half only: nothing checks that the brain closed a silent call or asked
for the keypad, and a brain configured with fewer silence re-prompts than the default fails
`silence` as cut short. With a scripted model no latency bar is judged. The model kind is a
declaration the command cannot check, so a run declared `scripted` judges no latency whatever
the brain runs. The mid-stream barge-in wait is reported and not judged until the brain's
interrupted-turn fix (BR-1). Each run makes real stored calls that count against the brain's
daily call limits (70 for `--repeat 10`: 10 with no caller id, 60 with numbers from the 555-0100
to 0199 fictional block). The plan is checked against `--withheld-limit`,
`--calls-per-day-limit` and `--calls-per-number-limit`, which must match the brain's
configuration and cannot see earlier calls that day. A report built without the run's plan
judges no totals. A black-box harness cannot see what the brain stored for an interrupted turn.
Proving commands: `pnpm vitest run tests/unit/voice_loop tests/integration/voice_loop` (351
tests in 21 files) and `pnpm vitest run tests/security/import_boundaries` (622 tests in 7
files). Next: a model key and a brain started with `pnpm brain`, then a transport adapter and the
bake-off (K2).

The two Low wording items (VLR-26, VLR-27) may go in the row or stay in this report. The line
1412 amendment proposed in the hand-over is still true as written.

## Not checked

- Any brain process, live model, audio or staging brain; any figure from a quiet machine.
- The implementer's 34 mutants (none sampled this time; my 20 cover the same code).
- Re-running round-2 mutants R10 and R11 against the new pins (the tests that would kill them
  were read, not run against the mutants).
- Whether a real brain can emit `voicemail` or a connected transfer before a script's last step
  (the harness scripts never ask for `connected`; the unit and integration tests cover the
  robot's side).
- BR-1 to BR-5 (the brain's code is unchanged).
