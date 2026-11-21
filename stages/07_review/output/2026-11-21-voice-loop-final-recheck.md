# Final re-check of the voice harness after fix round 2 (2026-11-21)

Round under check: `git diff 36bb6c3 HEAD` on `lane/voice`, HEAD `abfdbe8` (31 files,
+2260/-258; `32270ff..abfdbe8` changes only `docs/runbooks/voice_loop.md`). An independent
reviewer, who wrote none of the harness and none of the brain. The lane was only read (git
status clean before and after). Every probe ran in real copies of HEAD (`git archive HEAD | tar
-x`) in `mktemp -d` directories under the session scratchpad, `node_modules` symlinked from the
lane. No `.env*` opened, no process signalled, no brain process started: "the real brain" is
`buildBrainApp` built inside the test process with the scripted model and the embedded database,
on `127.0.0.1` port 0, exactly as `tests/integration/voice_loop/cli_run.ts` does. "Hostile" is a
small HTTP server on loopback. No conclusion below rests on wall-clock time; where milliseconds
appear they only show that the figure was reported.

## Verdict

**NOT APPROVED for the gate.** Every ruling of the round is met, and met carefully (VLR-14 to
VLR-20, table below). One new finding is High and is a false PASS, which the brief names the
worst defect a harness can have: **a call that the brain ends before the script reaches its
point is counted as completed, and no check notices that the point was never reached**
(VLR-21). The runbook's exact command passes, exit 0, against a brain that hangs up before every
read-back and every mid-turn hang-up ("read-backs checked 0", "hang-ups mid-turn 0 of 0"); with
`--brain-model scripted`, a brain that hangs up in the greeting of all 70 calls passes with
zero caller turns. It predates the round, but the round's VLR-16 change removed the one thing
that partly hid it in scripted runs (the sample floor of the latency bars). Why it must stop
the merge, and the smallest fix, are under VLR-21. If the coordinator and Bobby rule to merge
regardless, the limit wording for `docs/limitations.md` is given there; I do not recommend it.

## Gates

| Command | Where | Result |
|---|---|---|
| `pnpm lint` | copy | 0 (1040 files, no fixes) |
| `pnpm typecheck` | copy | 0 |
| `pnpm boundaries` | lane, read-only | `import boundaries: ok` |
| `vitest run tests/unit/voice_loop tests/integration/voice_loop`, three times | copy | 312 passed in 17 files, each time |
| `vitest run tests/security/import_boundaries` | lane, read-only | 622 passed in 7 files |
| the same | copy | 1 failed (`real source tree > has no violations`): 640 `public-no-code-loading` hits inside `node_modules/.pnpm/@anthropic-ai+sdk...` reached through the symlink. The copy artefact the brief warns of for `pnpm boundaries` (`node_modules` resolves outside the copy); it passes in the lane, so it is not a finding |

The implementer's counts (312 tests in 17 files; 622) are confirmed.

## Status of VLR-14 to VLR-20 and the eight rulings

| Ruling | Status | My evidence |
|---|---|---|
| 1. VLR-14 caller ids, plan, refusal, default limits, own check, runbooks | **Met** | See "VLR-14 in detail" |
| 2. VLR-16 scripted bars `not_judged`, live judged | **Met** | Real clock, scripted, `--repeat 10`, 6 runs: every latency bar `NOT_JUDGED ... (not judged: scripted model)`, verdict line "latency not judged: scripted model", exit 0. Same brain with a 30 ms model delay and every bar set to 1 ms: `scripted` exit 0 (nothing judged), `live` exit 1 with `first_say_p95_ms` and `barge_in_report_idle_p95_ms` FAIL. Mutants I19, R6, R19 killed |
| 3. VLR-17 two bars, mid-stream judged only on request | **Met** | `live` without the flag: `barge_in_mid_stream_wait_p95_ms` NOT_JUDGED with its reason, 20 samples; with `--judge-mid-stream-wait` (and `--max-first-say-p50-ms 1`) all four bars FAIL at 1 ms, verdict line "(live model, as declared)" with nothing left unjudged. The two measures are recorded with `when` and never pooled (`latency_report.ts` `reportMs`). Mutants I25, R15 killed |
| 4. VLR-15 sample arithmetic | **Met** | Runbook "Samples: why ten passes" matches what I observed at `--repeat 10`: first sentence 200, idle 20, mid-stream 20 (`spoken`); idle 0 and `not_judged` with reason "carried", mid-stream 20 (`input`). Pinned in `voice_loop_limits_cli.test.ts`. Mutant I29 killed |
| 5. VLR-18 four sentences, 404 `not_found` | **Met** | 503 `llm_not_configured` "any call route" (one `calls()` guard, `app.ts:269`); 429 "any but `/healthz`"; the 404 `not_found` row (`app.ts:247-248`, body code `not_found`) and `"404 not_found": "route_not_found"` in `REFUSALS` with a wire test; the "ten passes" sentence rewritten. Mutant R13 below |
| 6. VLR-20 per-round seed asserted | **Met** | `--out` seeds `[1, 2, 3]` asserted in `voice_loop_cli.test.ts`; my run with `--seed 4294967295 --repeat 3` wrote `[[1,4294967295],[2,0],[3,1]]` (wraps, as `>>> 0` intends). Mutant R12 below |
| 7. `docs/limitations.md` untouched | **Met** | `git diff --stat 36bb6c3 HEAD -- docs/limitations.md src/http src/receptionist src/config` is empty. VLR-19 stays open for the coordinator |
| 8. The undetectable case stated | **Met** | Runbook "What a run does not prove", "Not what the brain stored for an interrupted turn": the 204-and-store-the-whole-sentence brain would pass, and the brain's own tests that hold it are named |
| VLR-19 | **Open by design** | The coordinator adds the row (text at the end, completed and amended for VLR-21 to VLR-23) |

### VLR-14 in detail

- **The runbook's exact command passes at default limits.** Read from the runbook
  (`--base-url <brain> --brain-model live --repeat 10`), step clock, twice on one brain: exit 0
  both times; plan line first ("plan: 70 call(s) in 10 pass(es): 10 with no caller id, 60 each
  with a fictional caller id of its own; --withheld-limit 50 ..."); 70 completed, 40 barge-ins
  accepted, 10 read-backs recovered, 10 hang-ups mid-turn. With the real clock and `scripted`,
  three more runs on the same brain, exit 0, identical counts (and three more later under heavy
  machine load from a parallel full test suite: identical). The sixth run on that brain (60
  withheld calls stored) exits 1 with `brain_call_limit_reached` 10, all ten `plain_enquiry`
  calls `NOT PLAYED`, every other check passing: exactly the runbook's "5; the sixth run's first
  withheld call is capped".
- **Limits exhausted on purpose, read in the report.** Brain `max_withheld_calls_per_day 3`, the
  runbook command: exit 1, `brain_call_limit_reached` 7, read-backs and hang-ups pass. Brain
  `max_calls_per_day 25`: exit 1, `brain_call_limit_reached` 35 (plus `barge_in_report_idle`
  `no_data`, a consequence, not a misnaming). Brain `max_calls_per_number_per_day 1`, two runs
  of `--repeat 2`: the first passes, the second has 12 of 12 numbered calls capped and names
  only `brain_call_limit_reached` (the pool is the same every run, as documented). Never an
  unrecovered read-back or a hang-up that was not mid-turn.
- **Plan refusals.** `--withheld-limit 9 --repeat 10` and `--repeat 51`: exit 2 with the counts,
  nothing sent. `--allow-over-limit` and exactly-at-limit pinned by the lane and by mutants I10
  sample and the implementer's 5 to 7.
- **Every default limit a 70-call run touches** (`src/config/business.ts:189-206`,
  `src/domain/spend_caps/index.ts` `decideSpendCaps`, which caps when the count of *other* calls
  is `>=` the limit): withheld 50 (10 per run, capped at run 6), per-day 500 (60 per run, the
  ninth run capped from its 21st numbered call), per-number 20 (1 per number per run, run 21);
  per-call limits (`max_call_minutes` 15, `max_turns` 80, model calls 120, tool calls 200,
  `silence_reprompts` 2, `pending_action_ttl_seconds` 180, the keypad and unheard-prompt
  counts) are per call and a script is at most four steps. The runbook's table and arithmetic
  are right.
- **The caller ids.** `+1`, twenty NANP area codes 201 to 228, `555`, `0100` to `0199`: the block
  NANPA reserves for fiction in every area code, so none can be a subscriber's number. All
  2,000 pass the brain's own `callerIdOrNull` (`run_plan.test.ts` runs every one through it) and
  were stored unchanged in my runs (`from_e164` non-null for all 60 per run). 416 is excluded
  and pinned (mutant R8 killed).
- **A brain whose limits differ from `--withheld-limit`.** Lower than the flag: the capped calls
  are named correctly (above). Higher: the harness refuses a plan the brain would take; the
  override exists. The harness cannot read the brain, and says so.
- **Recognising a capped call by its sentence.** Tied to the brain: `CALL_LIMIT_INTRO` is held to
  `LINES.spend_cap_intro` by a test, and real capped calls are recognised in the lane's tests
  and in mine. A reworded sentence (simulating a brain change without the test) makes the call
  play on and fail under the old wrong names (exit 1, not a false pass). The match is whole and
  per sentence (mutants R1, R2 killed): the sentence inside a longer `say` is not taken for a
  cap. The greeting is built by code (`call_session.ts` `buildGreeting` from configuration; no
  model speaks in it), so a normal call can only contain the sentence if the business
  configures a greeting line to be exactly that sentence: a false FAIL under the right name,
  fail closed; negligible. A brain that sends the capped greeting and would then play normally
  fails `brain_call_limit_reached` (7 of 7 not played): correct, the harness cannot know better.
  A brain that caps every call: exit 1, `brain_call_limit_reached` 7. A capped call that then
  breaks the contract is a failed call (the implementer's mutant 18 and my reading of
  `robot_caller.ts:110`).

## Can the verdict pass falsely?

| Wrong brain | Model declared | Exit | Checks that failed |
|---|---|---|---|
| One unrelated sentence to every input (hostile), `--repeat 10` | scripted | 1 | `read_backs_unrecovered` 10, `barge_ins_not_interrupted` 40, `hangups_not_mid_turn` 10 |
| Real app whose model says one short goodbye sentence to every input (never reads digits back, never long enough to be cut), `--repeat 10` | scripted / live | 1 / 1 | `read_backs_unrecovered` 10, `barge_ins_not_interrupted` 20, `hangups_not_mid_turn` 10 (+ idle `no_data` live) |
| 409 `turn_in_progress` to the input after a mid-stream barge-in | scripted | 1 | `contract_errors`, `failed_calls` |
| Always capped | scripted | 1 | `brain_call_limit_reached` 7 |
| Capped greeting, then would play normally | scripted | 1 | `brain_call_limit_reached` 7 |
| Every call hung up at its first input (plausible fake) | scripted / live | 1 / 1 | `barge_ins_not_interrupted` 10 (+ idle `no_data` live) |
| **Hangs up at the first input of `phone_number_corrected` and `hangup_mid_turn` only** | **live, the runbook's command** | **0** | **none: read-backs checked 0, hang-ups 0 of 0** |
| **Hangs up in the greeting of every call** | **scripted, `--repeat 10`** | **0** | **none: 70 calls, 0 caller turns** |
| The same | live | 1 | `first_say_p95_ms` and `barge_in_report_idle_p95_ms` `no_data` (right result, wrong names) |
| Real app, `max_turns 2` (the brain's own limit close) | live, the runbook's command | 0 | none, while `silence` ended `limit_reached` at step 3 of 4 in all ten passes |

The last four rows are VLR-21.

## Can the verdict fail falsely?

Six real-clock runs of `--repeat 10 --brain-model scripted` against the real in-process brain
at default limits (two with `--report-via input`), three of them while another session ran a
full test suite on the machine: all exit 0 with identical counts. The three full voice suites
passed. With a scripted model nothing in the verdict depends on the clock: every latency bar is
`not_judged`, the cut and mid-turn decisions are sentence counts (`robot_reports.ts`
`settle`), and the only time-bound left is the 30-second request timeout, which turns a stall
into a failed call. No finding.

## Can `not_judged` hide a failure that should be judged?

- With `live`, the first-sentence and idle bars are judged, and with `--judge-mid-stream-wait`
  the mid-stream bar too; with `--report-via input` the idle bar is `not_judged` because it has
  no samples, said on its line and on the verdict line. Correct.
- `--brain-model scripted` against a brain that is not scripted: the harness cannot tell
  (`/readyz` says only that a model is configured). The run passes with every bar at 1 ms
  `not_judged`, and the verdict line says plainly "PASS (scripted model; latency not judged:
  scripted model)". The runbook says the declaration is unchecked. That is a registered limit
  (wording below), not a defect: a transport's acceptance must be read with its verdict line.
- The bigger hole is not `not_judged` itself but that, in scripted runs, it removed the only
  floor on how much was exercised: VLR-21.

## New findings

### VLR-21 (High, blocker) A script the brain cuts short counts as completed, and nothing checks that its point happened

`robot_caller.ts:81-84` stops playing when `endReason` is set (the brain sent `hangup`,
`voicemail`, or a connected transfer) and the call is then `completed`. Each count check counts
only events that occurred: `read_backs_unrecovered` counts read-backs checked and not
confirmed (`latency_report.ts` `unrecovered = read_backs.length - confirmed.length`), so zero
read-backs is a pass; `hangups_not_mid_turn` likewise; `barge_ins_not_interrupted` counts only
cut-ins that were played. Nothing compares what was played with what the scripts hold. In live
runs the latency bars' `--min-samples` catches the crude case (every call ended early) under
the wrong names; in scripted runs, since VLR-16, nothing does.

Reproduced:
- The runbook's command, `live`, against a plausible fake that answers normally but hangs up on
  the first input of the read-back and hang-up scripts: **exit 0, "verdict: PASS"**, "read-backs
  checked 0", "hang-ups mid-turn 0 of 0"; the per-script lines show "phone_number_corrected:
  completed (end: assistant_hangup, 1 step(s) played)" ten times.
- `scripted`, `--repeat 10`, a hostile brain that hangs up in every greeting: **exit 0**, "calls
  70 (completed 70 ...); turns 70 (caller input 0 ...)".
- The real brain app with `limits.max_turns: 2`: the runbook's command exits 0 while `silence`
  ends `limit_reached` after three of its four steps in every pass.

Why it must stop the merge: this harness is to be the acceptance check for every voice
transport, and the scripts are the only thing it judges a conversation by. A transport that
ends calls early (misreads a stream, treats a sentence as end of call, reports a carrier
hang-up too soon) or a brain change that closes calls early would pass, and the script it would
hide first is the read-back: the path of invariant 3, where a consequential detail is committed
only after a read-back and a confirmation. A PASS that can stand on zero read-backs is not
evidence of the property the runbook says it proves ("A wrong digit is caught at read-back").
Registering it as a limit would leave every future transport PASS to be checked by hand.

Smallest fix (one check, no design change): record per call whether the script played to its
end, and add a count check `scripts_cut_short` (at most 0) for calls that are `completed` with
`steps_played < steps.length`, except a script whose last step the brain is meant to end
(`silence`: an `assistant_hangup` on or after its last silence step). Tests: the three
reproductions above, through the command, each exit 1 naming `scripts_cut_short`. Optionally
also fail when `read_backs.checked`, `hangups.total` or the barge-in total is below the number
the played scripts ask for.

If it is nonetheless merged, the wording for `docs/limitations.md`: "`pnpm voice:loop` does not
check that a script reached its point: a call the brain or the transport ends before the
script's read-back, cut-in or hang-up is counted as completed, and the verdict can PASS with no
read-back checked (reproduced 2026-11-21 in the final re-check). Read the per-script lines
('N step(s) played', end reason) and the read-back, barge-in and hang-up counts of every run
before taking a PASS."

### VLR-22 (Low, limit) The plan check knows only the withheld bucket

`checkPlan` (`src/cli/voice_loop.ts`) refuses only withheld calls over `--withheld-limit` and
numbered calls over the 2,000-number pool. A run of the numbered scripts alone, repeated, can
use up the brain's `max_calls_per_day` (500), the cap shared by every caller with a number,
with no refusal and no NOTE: `--script silence --script dtmf_answer --repeat 300` (600 numbered
calls) gets past the plan (exit 3 against nothing, i.e. it would have run). The documented run
cannot (at most 300 numbered calls under the default withheld limit), and the over-limit calls
would be named `brain_call_limit_reached`. Wording: "The plan check of `pnpm voice:loop` covers
only the withheld-caller limit: a run of the scripts that carry a number, repeated, can use up
the brain's `max_calls_per_day` (500 by default) for 24 hours without warning."

### VLR-23 (Low, limit) `--caller-id-base` leaves the fictional block

The ids count up from the base by one per call with no bound but the digit count
(`run_plan.ts` `countedFrom`): `+12025550199` gives `+12025550200` next, a number outside the
555-01xx block; any base is accepted. The calls are stored on the brain with those numbers as
caller ids, and the plan counts them as numbered even if the brain discards them (the runbook
says a discarded one counts as withheld). Wording: "`--caller-id-base` is not kept inside the
555-0100 to 0199 block: the numbers it counts up to may be real subscribers' numbers and are
stored on the brain as caller ids; use it only with a block you control."

### VLR-24 (Low, record) The hand-over was not brought up to date

`stages/05_implement/output/2026-11-21-voice-fix2-handover.md` still says "stopped ... before
completion", "mutants 11 to 34 not run", and its limitations text has `[N]` placeholders; the
completion is recorded only in the commit message of `abfdbe8`. The coordinator should not copy
the row from it as it stands: the filled row is below.

### VLR-25 (Low) Two outputs of the round are not pinned

Mutants R10 and R11 survive the 312 tests: the per-call `caller_id` field of the `--out` file,
and the NOTE printed under the plan when `--allow-over-limit` starts a plan over the limit.
Neither changes a verdict. If VLR-21 is fixed, assert both in the same commit; otherwise no
limit row is needed.

## Mutations

26 mutants in a third copy, each run against the whole voice unit and integration suite (312
tests); a mutant is killed when the suite fails. 21 are mine on the round's changes; 5 are the
implementer's (from `var/handover/voice-fix2/mut2.py` in the main repository, read only, exact
strings), to check the reported "35 of 35 killed".

**23 killed, 3 survived** (all 3 mine; all 5 of the implementer's sample killed). The copy's
sources were compared with the lane's afterwards: identical.

| Mutant | Result |
|---|---|
| R1 cap sentence matched inside any sentence; R2 only when it is the first sentence | killed (1; 5 tests) |
| R3 a capped call's outcome printed as `completed`; R4 `completed` count includes capped calls; R5 the call-limit notice never added | killed (2; 3; 2) |
| R6 a `not_judged` bar with too few samples becomes `no_data` | killed (20) |
| R7 numbered count ignores the withheld calls; R8 area code 416 in the pool; R9 base ids skip every other number | killed (6; 1; 2) |
| R12 the seed one higher from the first round (VLR-20) | killed (1) |
| R13 `404 not_found` unmapped (VLR-18) | killed (2) |
| R14 `--allow-over-limit` always on; R17 `--withheld-limit` accepts 0 and fractions | killed (2; 1) |
| R15 the mid-stream sample 1 ms short | killed (9) |
| R16 every call carries the first number; R21 the robot never sends `from_e164` | killed (4; 6) |
| R19 an undeclared model's bars `not_judged` like scripted | killed (3) |
| R20 a capped call throws instead of being ended | killed (5) |
| **R10 the `--out` file says every call carried a number** (`caller_id` always `numbered`) | **survived**: the per-call `caller_id` field of the run file is written and documented but not asserted. Low; the plan counts beside it are pinned |
| **R11 the over-limit NOTE line is never printed** (with `--allow-over-limit`) | **survived**: the NOTE under the plan line is not asserted. Low; the run still fails as `brain_call_limit_reached` |
| **R18 with `scripted` and `--report-via input` the idle bar's reason is "carried", not "scripted"** | **survived**, near-equivalent: the verdict is the same; only the verdict-line wording changes from "latency not judged: scripted model" to "not judged: <three bar names>" |
| I10 a capped call is played on; I11 a capped call counted as failed; I19 a scripted model's latency judged; I25 `--judge-mid-stream-wait` does not reach the report; I29 the idle bar judged with carried reports | killed (4; 4; 8; 3; 2): the implementer's reported results hold for this sample |

The VLR-21 hole is not a surviving mutant: no code exists to mutate. The probes found it.

## Text for `docs/limitations.md` (VLR-19; the coordinator adds it)

Row: `pnpm voice:loop`, the text-level robot caller and latency harness (`src/voice_loop/`,
`src/cli/voice_loop.ts`; `docs/runbooks/voice_loop.md`): 2026-11-21: implemented and tested in
simulation only. Text over HTTP against the brain app built inside the test process (scripted
model, embedded database, loopback port 0) and against hostile servers on loopback. Never run
against a brain process started with `pnpm brain`, a live model, audio, a speech vendor or a
carrier. With a scripted model no latency bar is judged; the mid-stream barge-in wait is
reported and not judged until the brain's interrupted-turn fix (BR-1); the model kind is a
declaration the command cannot check, so a run declared `scripted` judges no latency whatever
the brain runs. Each run makes real stored calls that count against the brain's daily call
limits (70 for `--repeat 10`: 10 with no caller id, 60 with fictional numbers); the plan check
covers only the withheld-caller limit. A black-box harness cannot see what the brain stored for
an interrupted turn. [VLR-21 wording above, if merged without the fix.] Proving commands:
`pnpm vitest run tests/unit/voice_loop tests/integration/voice_loop` (312 tests in 17 files)
and `pnpm vitest run tests/security/import_boundaries` (622 tests in 7 files). Next: a model
key and a brain started with `pnpm brain`, then a transport adapter and the bake-off (K2).

Line 1412, as the hand-over proposes: "Measured voice latency, interruption quality, recognition
accuracy. The only timings are text-level and brain-only with a scripted model: the in-process
tests of `pnpm voice:loop` (row dated 2026-11-21), which judge no latency bar for a scripted
model. No timing of a live model, of audio or of a carrier exists."

## Not checked

- Any brain process, any live model, any audio, a staging brain; any figure from a quiet
  machine.
- BR-1 to BR-5 not reproduced again (the brain's code is unchanged since the last re-check).
- The implementer's other 30 mutants (5 sampled); whether the brain itself can send a
  `voicemail` action (it cannot today, as the runbook says).
- Whether the real brain's `end_call` tool reaches a `hangup` action from a scripted model in a
  single model step (my real-app hang-up model did not end the calls; the hostile and plausible
  fakes and the real app's `max_turns` close stand in for it).
- `README.md` beyond its one changed row.
