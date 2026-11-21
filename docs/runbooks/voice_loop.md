# The voice loop: a text robot caller and latency harness

**Status (2026-11-21): implemented and tested in simulation only.** Every test drives a brain
built in the test process with a scripted model and the embedded database, over a loopback
socket, or a small hostile server on loopback. `pnpm voice:loop` has never been pointed at a
brain started with `pnpm brain`, because that command needs a real model key and none exists
here. No audio, no speech vendor, no carrier and no real model has been anywhere near it.

Source: `src/voice_loop/`, `src/cli/voice_loop.ts` and `src/cli/voice_loop_args.ts`. Contract
driven: `src/http/brain/app.ts` (the route comment) and the Brain API section of `README.md`.
Plan it serves: `docs/runbooks/staging_call.md` sections 4 to 6 and
`docs/decisions/0001-voice-stack.md`. Independent review, with its probes and the findings about
the brain: `stages/07_review/output/2026-11-21-voice-loop-review.md`.

## What it is

The first thing that drives the brain the way a voice transport will: over HTTP, one streamed
turn at a time, reporting what the caller heard. Its parts are kept apart so that a real audio
transport can reuse the first two unchanged:

| Part | Files | What it knows |
|---|---|---|
| What a transport does over HTTP | `transport.ts` (the port), `brain_client.ts`, `exchange.ts`, `ndjson_reader.ts`, `strict_json.ts`, `wire.ts`, `errors.ts` | The five POST routes and two health routes; every documented line, body and refusal; time and size bounds. Nothing about callers |
| What was measured | `latency_recorder.ts`, `latency_report.ts`, `report_checks.ts`, `report_table.ts` | Samples and counts in, percentiles and a verdict out. No clock and no I/O of its own |
| Who plays the caller | `robot_caller.ts`, `robot_reports.ts`, `robot_types.ts`, `turn_listener.ts`, `utterance.ts`, `script.ts`, `scripts/`, `run_plan.ts`, `plan_check.ts`, `call_limit.ts`, `word_prefix.ts`, `speech_channel.ts`, `seeded_random.ts` | A script of caller steps, played in the order the contract demands. `turn_listener.ts` (the order of one streamed turn) is the piece an audio transport would also want |

The folder imports nothing else of the project and only `src/cli/voice_loop.ts` imports it
(import rule `voice-loop-isolated`). `wire.ts` is the harness's own copy of the contract, as a
transport in another process would have. Two tests hold the copy to the brain:
`tests/unit/voice_loop/wire.test.ts` compares the keys of every shape exactly at type level (a
field added on either side, an optional one included, fails `pnpm typecheck`), and
`tests/integration/voice_loop/` passes the brain's real lines through the client.

## Run it

```sh
BRAIN_API_TOKEN=... pnpm voice:loop --base-url http://127.0.0.1:4300 --brain-model live --repeat 10
pnpm voice:loop --list
```

| Flag | Meaning | Default |
|---|---|---|
| `--base-url URL` | The brain's origin. `https`, or plain `http` to this machine only (the token travels with every request) | required |
| `--brain-model scripted\|live` | What model the brain under test runs. The command cannot see it and cannot check it (`/readyz` says only that a model is configured). A run that does not declare it **does not pass** | undeclared (exit 1) |
| `--script NAME` (repeatable) | Which scripts to play | all seven |
| `--repeat N` | Play the scripts N times, each time as new calls with the seed one higher, to collect samples | 1 |
| `--seed S` | Seeds the speech-channel stub | 1 |
| `--report-via spoken\|input` | Send each report as its own `/spoken` request, or inside the next input. A cut-in or hang-up while a turn is streaming always goes by `/spoken` | `spoken` |
| `--letter-z zee\|zed` | How the caller's region says Z. As "zee" it is one of the letters confused with B, C and D; as "zed" (Canada, Britain) it is confused with nothing. Set it for the client's region | `zee` |
| `--max-first-say-p95-ms N` | Bar: caller input sent to first sentence read, 95th percentile | 1500 |
| `--max-barge-in-report-idle-p95-ms N` | Bar: the round trip of an interrupted report sent when nothing is streaming, 95th percentile. **Not** the time for audio to stop. Not judged with `--report-via input` (a carried report makes no round trip) | 500 |
| `--max-barge-in-mid-stream-wait-p95-ms N` | Limit for the other barge-in measure: an interrupted report sent mid-stream until the cut turn's `turn_end`, 95th percentile. Reported always, judged only with the next flag | 500 |
| `--judge-mid-stream-wait` | Judge the mid-stream wait against its limit. Off by default: against a live model it is the rest of the model's turn and is expected over its limit until the brain's interrupted-turn fix lands (BR-1) | off |
| `--max-first-say-p50-ms N` | Optional median bar (the direction council asks for 800) | none |
| `--min-samples N` | The fewest samples a judged latency bar stands on. With fewer the bar is `no_data` and the run does not pass | 20 |
| `--withheld-limit N` | **Must match the brain's `limits.max_withheld_calls_per_day`.** A plan with more calls with no caller id than this is refused before anything is sent (exit 2). The command cannot read the brain's configuration | 50 (the brain's default) |
| `--calls-per-day-limit N` | **Must match the brain's `limits.max_calls_per_day`** (calls with a caller id, every number together). A plan with more calls with a number than this is refused (exit 2) | 500 (the brain's default) |
| `--calls-per-number-limit N` | **Must match the brain's `limits.max_calls_per_number_per_day`.** A plan that calls one number more often than this is refused (exit 2); the fictional pool gives each number once per run, so only earlier runs can bring a number to its limit | 20 (the brain's default) |
| `--allow-over-limit` | Start although the plan is over one of the three limits; a NOTE under the plan names which. The calls past the brain's limit are then not played and fail the run as `brain_call_limit_reached` | off |
| `--caller-id-base E164` | Start the calls with a number at this id of the fictional pool instead of its first (for example to keep a second run of the day on other numbers). It must be one of the pool's ids (`+1`, one of its area codes, `555`, `0100` to `0199`), or the command exits 2; counting past `0199` goes on at `0100` of the pool's next area code, and a plan that would run past the pool's last id is refused, so no number outside the block reserved for fiction is ever used. Never echoed | the pool's first id |
| `--timeout-ms N` | One request, from sending it to its last byte | 30000 |
| `--out FILE` | Also write the report as JSON (`schema_version` 4), with the plan, the three limits it was checked against, what the scripts had to reach (`expected`) and, per call, its pass, seed, whether it carried a caller id (`caller_id`: `withheld` or `numbered`), its outcome, the steps played and required, and for a call cut short the reason the robot ended it. No transcript and no caller id is written | none |

The bearer token is read from `BRAIN_API_TOKEN`, in the command only, and is never printed.
After ten wrong tokens from one address the brain answers 429 to that address for five minutes,
with the right token too; on one machine the harness shares `127.0.0.1` with everything else.

Exit codes: 0 every check holds; 1 a check failed or had no data, a call failed or was cut
short, a call was answered on the brain's call-limit path, or the model was not declared; 2
usage, a plan over one of the three limits included; 3 BLOCKED (no URL, no token, the brain did not answer, refused the
token or is not ready: nothing was measured).

The seven scripts (`src/voice_loop/scripts/index.ts`; every name and number is fictional):
`plain_enquiry` (the one caller who withholds the number), `barge_in_long_answer` (two cut-ins,
each after the answer has streamed), `barge_in_mid_stream` (two cut-ins, each while the answer
is still streaming), `phone_number_corrected`, `silence`, `dtmf_answer`, `hangup_mid_turn`.
They are the caller's half only and hold no expected wording. Against a scripted brain the
tests supply the other half (`tests/integration/voice_loop/scripted_brain.ts`).

### Samples: why ten passes

A judged latency bar needs `--min-samples` samples (20). Nearest-rank percentiles are always one
of the samples: below twenty a "p95" is simply the largest one. One pass over the seven scripts
gives:

| Measure | Per pass, `--report-via spoken` | Per pass, `--report-via input` | At `--repeat 10` |
|---|---|---|---|
| First sentence (`first_say_p95_ms`) | 20 with the tests' scripted brain; it varies with how the brain answers the read-back and silence scripts | the same | 200 or so |
| Idle report (`barge_in_report_idle_p95_ms`) | 2 (the two cut-ins of `barge_in_long_answer`) | 0: a carried report has no round trip of its own, so the bar is **not judged** in this mode | 20, or not judged |
| Mid-stream wait (`barge_in_mid_stream_wait_p95_ms`) | 2 (the two cut-ins of `barge_in_mid_stream`; a mid-stream report always goes by `/spoken`) | 2 | 20 |

So **one pass cannot pass a live run with the defaults** (two idle samples: `no_data`), and
`--repeat 10` is the documented run for both modes. `--repeat 5` gives ten samples and is
`no_data`. The report prints the sample count beside every bar.

### Calls, caller ids and the brain's daily limits

Every call the harness makes is a real call to the brain: it is stored, and it counts against
the brain's call limits (`limits` in the business configuration, `src/config/business.ts`),
each over a rolling 24 hours. A call over a limit is still answered, but by code alone, with no
model: the brain's call-limit path (O-6, D-030).

A run makes **scripts x passes** calls: 7 with `--repeat 1`, **70 with `--repeat 10`**. Per
pass, one call (`plain_enquiry`) sends no caller id and six each carry a number of their own
from the block reserved for fiction: `+1`, one of twenty area codes, `555`, `0100` to `0199`
(`src/voice_loop/run_plan.ts`; 2,000 numbers, so a run may make at most 2,000 calls with a
number; area code 416 is left out because the scripts dictate numbers in it). The numbers are
the same in every run, in play order. Against the brain's defaults, the documented run:

| Brain limit (default) | What counts against it | `--repeat 10` reaches | Runs in 24 hours before it is reached |
|---|---|---|---|
| `max_withheld_calls_per_day` (50) | Calls with no usable caller id | 10 | 5; the sixth run's first withheld call is capped |
| `max_calls_per_day` (500) | Calls with a caller id | 60 | 8; the ninth is capped from its 21st call with a number |
| `max_calls_per_number_per_day` (20) | Calls from one number | 1 per number, 60 numbers | 20 |
| `max_call_minutes` (15), `max_turns` (80), `max_model_calls_per_call` (120), `max_tool_calls_per_call` (200) | One call | The longest script is four steps, a handful of turns | never; a brain whose per-call limit closes a call before its script's last step fails the run as `scripts_cut_short` |
| 20 live calls at once (`DEFAULT_MAX_ACTIVE_CALLS`, the brain process) | Calls not yet ended | 1: one call at a time, each ended | never |

`tests/integration/voice_loop/voice_loop_limits_cli.test.ts` runs the command above, read from
this file, against the in-process brain at its default limits, twice over, and counts the rows
the brain stored.

The command prints the plan before its first call ("plan: 70 call(s) in 10 pass(es): 10 with no
caller id, 60 each with a fictional caller id of its own; --withheld-limit 50,
--calls-per-day-limit 500, --calls-per-number-limit 20 (each must match the brain's
configuration)", then what the scripts must reach) and refuses to start, exit 2, when the plan
alone is over one of the three: more calls with no caller id than `--withheld-limit`, more calls
with a number than `--calls-per-day-limit`, or more calls from one number than
`--calls-per-number-limit`. A plan exactly at a limit is within it (the brain caps a call when as
many are already counted as its limit). Those three options are all it knows of the brain's
limits: it cannot see the brain's configuration, and it cannot see calls made earlier in the same
24 hours, by an earlier run or by anyone else.

**On a shared staging brain a run spends that day's allowance.** Ten of the fifty calls a day
allowed to callers who withhold their number, and sixty of the five hundred allowed to everyone
else, are gone for 24 hours after a run; five runs in a day use up the withheld allowance
entirely, and every real caller who withholds their number is then answered by the call-limit
path until the window moves on. A call that crosses a limit also raises the owner's spend-cap
alert (D-030). The calls are stored as ordinary calls with fictional numbers, not marked
simulated. Never point the harness at production; on staging, say so before you run it, and
run it no more than the table allows.

When a limit is reached the report says so under its own name. The brain's call-limit path is
recognised by its one fixed sentence in the greeting ("I can take a message so the team can
call you back.", copied in `src/voice_loop/call_limit.ts` and held to the brain's own line by a
test: nothing else on the wire marks it). The robot reports the greeting, ends the call and
plays none of the script; the call is printed as `NOT PLAYED`, counted as `call_limited` (not
`failed`), and the check `brain_call_limit_reached` fails the run. It is never reported as a
read-back that did not recover or a hang-up that was not mid-turn. The same sentence is spoken
when the brain could not check its limits at all (`spend_cap_check_failed`); the harness cannot
tell the two apart.

### The checks of the verdict

Every check is named in the table and in the JSON (`verdict.checks`); the verdict line and
`verdict.model_kind` carry the model kind, so a PASS is never read without it.

| Check | Holds when | Why it is there |
|---|---|---|
| `model_undeclared` | `--brain-model` was given | Latency figures about no particular model are evidence of nothing |
| `first_say_p95_ms` (and `first_say_p50_ms` when asked) | the percentile is **under** its limit, on at least `--min-samples` samples | The staging bar says "under 1.5 seconds": a value equal to the limit does not pass |
| `barge_in_report_idle_p95_ms` | the same, for an interrupted report sent when nothing is streaming | See "What a run does not prove". `not_judged` with `--report-via input` |
| `barge_in_mid_stream_wait_p95_ms` | the same, for a report sent mid-stream until the cut turn's `turn_end`; **`not_judged` unless `--judge-mid-stream-wait`** | Expected over its limit against a live model until BR-1 is fixed; a bar that is known to fail would hide every other result |
| `contract_errors` | none | Any answer outside the documented contract |
| `failed_calls` | none | A call that broke: a contract error, a request that got no usable answer, a resumed call |
| `scripts_cut_short` | no call ended before every step of its script was played; when it fails, the scripts are named with their counts | A call the brain, a limit, a transfer or the transport ended early did not exercise what its script is for (below) |
| `brain_call_limit_reached` | no call was answered on the brain's call-limit path | The run, or an earlier one, used up a daily call limit of the brain under test: the scripts of those calls were not played |
| `read_backs_unrecovered` | none | A value dictated through a distortion and never read back right means the script's point did not happen |
| `distortions_skipped` | none; otherwise `no_data` | A distortion that found nowhere to apply measured nothing |
| `barge_ins_not_interrupted` | none | A "barge-in" that had heard the whole turn is reported as not interrupted and tested no interruption |
| `hangups_not_mid_turn` | none | A hang-up that found the turn already over was not mid-turn |
| `caller_turns_sent` | at least the plan's number of steps, less those of capped calls | The floor of caller inputs the scripts send. Only a floor: a corrected read-back sends more, so it can hide a missing step; `scripts_cut_short` does not |
| `read_backs_checked` | at least one per `confirm_read_back` step planned, less those of capped calls | A PASS never stands on zero read-backs the plan asked for |
| `barge_ins_made` | at least one per cut-in step planned (`barge_in`, `barge_in_mid_stream`), the same | Likewise for barge-ins |
| `hangups_made` | at least one per `hangup_mid_turn` step planned, the same | Likewise for mid-turn hang-ups |

A check is `pass`, `fail`, `no_data` (too little was measured: never a pass) or `not_judged`.
A `not_judged` bar is printed with its numbers and its reason and counts neither for nor against
the verdict; the verdict line names what was not judged, so a PASS is never read as covering it.
A total the plan asks nothing of (a run of `--script plain_enquiry` checks no read-back) is
`not_judged`, never "0 of 0" read as a pass, and the verdict line names it ("not in the plan:
read_backs_checked, ...").

**A pass means every script reached its point.** A script's point is all of its steps: each
sends a caller input, and the read-back, the cut-ins and the mid-turn hang-up it holds are what
it exists to exercise (`pointOf` in `src/voice_loop/script.ts`). A call that ends before its
script's last step was played, whoever ended it (the brain's hang-up or voicemail, a connected
transfer, a per-call limit, a hang-up step that comes before the end), is recorded as
`cut_short`, printed as `CUT SHORT after N of M step(s)` with the reason the robot ended it and
the brain's own end reason (closed codes, never server text), and fails `scripts_cut_short`. A
hang-up by the brain on the last step is not cut short: every step was played. Behind it, as a
second line of defence, the plan's totals (`expectedTotals` in `src/voice_loop/run_plan.ts`, a
function of the scripts and passes alone, printed under the plan line) must be reached: caller
turns sent, read-backs checked, barge-ins made and mid-turn hang-ups made, each less what the
calls answered on the call-limit path would have made (those keep their own check,
`brain_call_limit_reached`, and are not counted twice). A failed call is not excused: it fails
`failed_calls` and the totals it left short as well.

**With `--brain-model scripted` no latency bar is judged** ("latency not judged: scripted
model" on the verdict line). The figures then measure Fastify, the session code and the
embedded database on this machine: a loaded machine could fail them and a quiet one pass them,
and neither would say anything. A scripted verdict rests on the count checks alone, which are
decided by sentence counts and not by time. With `live` (and with no declaration, which fails
anyway) the first-sentence and idle bars are judged.

## What a run proves

At the layer "text over HTTP to the brain API", for the brain it was pointed at:

- **The transport contract holds from the outside.** Every line of every stream and every body
  matched the documented shapes, checked strictly: an unknown line, an unknown field, a
  malformed or oversized line, a line cut in the middle, a byte-order mark, a key named twice,
  or a status and code the contract does not hold is a contract error.
- **Every turn stream is whole and in order.** One stream is one turn: its sentences and actions,
  then exactly one `turn_end` for that turn (or the brain's `error` line), and nothing after.
  A stream that ends without `turn_end`, even cleanly at a line boundary, is
  `missing_turn_end`; a second turn, a `turn_end` for another turn, anything after the end, or
  a `spoken_report_refused` line on an input that carried no report (or anywhere but first) is
  `unexpected_event`. Each fails its call, is counted, and fails the verdict.
- **The order the contract demands is playable.** Each turn's stream is read to its end, the
  report of what was heard is sent before the next input (or inside it), and a turn the caller
  cut in on is reported as its first words with `was_interrupted: true`. A read-back can be
  confirmed only after it was reported as heard, so the report's `recovered` and
  `right_first_time` counts (and `read_backs_unrecovered` holding at zero) are the evidence
  that the reports arrived in order; the run itself does not look into the brain's database.
- **A wrong digit is caught at read-back.** The speech-channel stub changes "fifty" to
  "fifteen" in the dictated number; the brain reads the wrong number back; the robot hears the
  difference, corrects it, and confirms only the right one. The report counts digit errors,
  read-backs right first time, recovered and unrecovered, and an unrecovered one fails the run.
- **A cut-in while the brain is still producing the turn works the only way it can today:**
  the words heard are reported at once, the stream is read on to `turn_end`, and only then are
  the caller's words sent (`barge_in_mid_stream`; the next section).
- **The brain's share of latency, on this machine.** Per caller-input turn: the client's time
  from sending the input to reading the first sentence and to `turn_end`, beside the brain's own
  `turn_end.metrics`; p50, p95 and max, each with its sample count.

## What a run does not prove

- **Nothing about a real model unless the brain ran one.** With the scripted model the latency
  figures measure Fastify, the session code and the embedded database on a loopback socket. The
  report says so in its first line ("scripted model: latency figures are not evidence about a
  real model") and on its verdict line. `--brain-model live` is a declaration nobody checks.
- **Nothing about speech.** No audio is recorded, recognised or synthesised. The pass bars in
  `staging_call.md` section 6 are about what a caller hears; the figures here are the part of
  that budget the brain spends, which must fit inside it and is far from the whole of it.
- **Not the barge-in stop time.** Two measures, never pooled. `barge_in_report_idle_ms` is the
  round trip of an interrupted report sent after the turn had streamed, with the call lock
  free: the best case. `barge_in_mid_stream_wait_ms` runs from an interrupted report sent
  mid-stream until the cut turn's `turn_end`, when the caller's words may at last be sent: it
  is the wait for the rest of the model's turn, the real cost today, and against a live model
  it is **expected to exceed its limit until the brain's interrupted-turn fix lands (BR-1)**.
  It is reported in every run and judged only with `--judge-mid-stream-wait`; turn that on when
  BR-1 is fixed. When the audio stops is the transport's own doing and is measured in the
  bake-off from recordings. The staging bar's 0.5 seconds is about audio; it is borrowed here
  as the default limit for two different quantities, each under its own name.
- **Not what the brain stored for an interrupted turn.** The harness is a black box: it proves
  that the interrupted report was accepted, not what was written. A brain that answered 204 to
  the report and stored the whole sentence anyway would look the same on the wire and would
  pass. That property is held by the brain's own tests, which look into the database:
  `tests/integration/http/brain_spoken.test.ts` ("a report sent while the turn is streaming is
  applied after the turn ends": the stored turn is the prefix, `was_interrupted` true) and
  `tests/integration/http/brain_spoken_embedded.test.ts` ("an input carrying the previous
  turn's report applies the report first"); and, with the harness's own client and scripts
  against the in-process brain, `tests/integration/voice_loop/robot_caller_http.test.ts`, which
  reads the stored turns and the model's next request. None of them runs against a deployed
  brain: on staging, check a stored transcript by hand.
- **Not a brain's limits.** `--withheld-limit`, `--calls-per-day-limit` and
  `--calls-per-number-limit` are numbers you give; the command checks its own plan against them
  and nothing else.
- **No false interruptions.** The recorder has a counter (`recordFalseInterruption`) for an
  audio transport to use; the text robot has no noise to mistake for speech, so it reports 0.
- **No real recogniser's errors.** The speech-channel stub applies five known confusions (a
  dropped digit, a doubled digit, "oh" for zero, fifteen and fifty, letters that sound alike) at
  a place chosen by the seed. It does not model how often a vendor makes them, noise, accents or
  names; names are covered only as spelled letters. Word errors are measured in the bake-off.
- **Not task completion.** A script holds no expected end state beyond its read-back. The
  conversation fixtures (`tests/e2e/fixtures/`) and `pnpm eval:callers` judge behaviour; this
  harness judges the seam.
- **Not load.** One call at a time, in sequence.
- **Not that the brain ever sends a `voicemail` action.** No code in the brain emits one today;
  the test that reads one through the client substitutes the kind inside the brain's own writer.

## What a transport must do today

What the harness learnt by driving the brain, confirmed by the independent review (BR-1 to
BR-5 there, each reproduced against the real brain app). These are rules for whoever writes the
transport adapter, as the brain stands on 2026-11-21. BR-1, BR-3 and BR-5 are with the brain's
own lane; when they change, the rules marked "today" change with them.

1. **Never abandon a turn's stream, except to abandon the call** (BR-1). Dropping the
   connection of a streaming turn does not stop the turn: the model is not cancelled, the call
   stays locked (every input answers 409 `turn_in_progress`, and `/spoken` for the turn does not
   answer) until the model's next complete sentence or its timeout (8 seconds by default), and
   then the turn is not stored at all: what the caller heard of it can no longer be reported
   (404 `turn_not_found`). If you must walk away, call `/end`, which takes no lock.
2. **On a barge-in: stop the audio locally, report the prefix, keep reading** (BR-1). Stop
   playing at once, on the transport's own side. Send `/spoken` for the turn with the words the
   caller heard and `was_interrupted: true` straight away; it queues behind the turn and
   answers 204 when the turn ends. Keep reading the stream to `turn_end`. Only then send the
   caller's words. The brain's share of a barge-in is therefore the rest of the model's turn.
3. **Report every turn before the next input, and before the end** (the K-07 order; BR-3, BR-5).
   The report of what was heard of a turn goes before the next `/input` (or inside it, as
   `spoken`). A turn that is never reported is recorded as heard in full, so a caller who hangs
   up mid-turn must be reported too: **report, then end**. After `/end`, `/spoken` and
   `/transfer-result` answer 404 `call_not_found` (only `/input` has a grace period), so a
   report that loses the race with the carrier's hang-up event is lost.
4. **A started call that answers `resumed: true` may be a dead one** (BR-2). Starting an ended
   call again answers exactly as for a live one, with no greeting. The transport learns the
   call is over only from its next input (202 `call_ended`, then 410). Use a provider call id
   that is new for every call.
5. **A start that fails before its `call` line leaves a call behind.** If `POST /v1/calls`
   times out or breaks after the brain created the call, the transport has no id to end it
   with; the call lives until the brain's idle sweep. Twenty of those at once reach 429
   `too_many_calls`.
6. **Know every refusal** (BR-4). No other document lists them all in one place. A call over
   one of the brain's daily call limits is **not** a refusal: it is answered 200 with a
   greeting, by code alone ("Calls, caller ids and the brain's daily limits" above). A transport
   must send the carrier's caller id as `from_e164` (and nothing when it is withheld), or every
   call lands in the small withheld allowance.

| Status | Code | Where | What a transport does |
|---|---|---|---|
| 202 | `call_ended` | `/input` | The call had ended; the input was screened and kept, nothing will be spoken. Stop sending |
| 400 | `invalid_request`, `invalid_json` | any | A bug in the transport: fix the request, do not retry it |
| 401 | `unauthorized` | any but `/healthz` | Wrong or missing bearer token. Stop: ten of these block the address |
| 404 | `call_not_found` | any call route | No such call, or it has ended (`/spoken`, `/transfer-result`), or the brain restarted. `/end` still works after a restart |
| 404 | `not_found` | any path the brain has no route for | A bug in the transport, or a brain of another version: fix the path, do not retry |
| 404 | `turn_not_found` | `/spoken` | The turn is not one the brain emitted and stored. Not retryable |
| 409 | `turn_in_progress` | `/input`, `/transfer-result` | A turn is still streaming. Read it to its end first (rule 1) |
| 410 | `call_ended` | `/input` | The call ended longer ago than the grace (60 seconds); the input was refused |
| 413 | `payload_too_large` | any | As 400 |
| 415 | `unsupported_media_type` | any | As 400 |
| 422 | `spoken_not_a_prefix` | `/spoken` | The text is not a word-prefix of what the turn said. A bug in the transport's bookkeeping |
| 422 | `spoken_not_shorter` | `/spoken` | A second report may only shorten the first |
| 429 | `rate_limited` | any but `/healthz` | Too many bad tokens from this address; `retry-after` says how long |
| 429 | `too_many_calls` | `POST /v1/calls` | The brain holds its maximum of live calls. Fall back (voicemail, callback) |
| 500 | `internal_error` | any | The brain failed before the stream began. Fall back |
| 503 | `database_unavailable` | any | As 500 |
| 503 | `llm_not_configured` | any call route | The brain has no model or no reply judge: it cannot take calls |

   Inside a stream that has begun there is no status left to send: a turn that fails ends with
   the line `{"type":"error","code":"internal_error"}`, and an input whose carried report was
   dropped begins with `{"type":"spoken_report_refused","code":...}` (`unknown_turn`,
   `not_a_prefix`, `not_shorter` or `error`). `src/voice_loop/wire.ts` holds this table as
   code (`REFUSALS`); a code that is not in it is never printed by the harness, only
   `unknown_code`.

What the brain's lane has been asked for (the review has the detail): cancel the model and
keep the sentences already emitted when a stream is closed, or an explicit interrupt (BR-1); a
late `/spoken` within the same grace as a late input (BR-3); a mark on a turn that was never
reported (BR-5); `ended: true` on the resumed line (BR-2); this table in the route comment and
in `staging_call.md` (BR-4).

## How strictly it reads

Decisions, each pinned by a test in `tests/unit/voice_loop/`:

- **A line ends with a line feed alone.** A line ending in a carriage return (CRLF) is
  `malformed_json`: the brain never writes one, so it means something in between rewrote the
  stream.
- **No byte-order mark, no invalid UTF-8, no key named twice**, in a line or in a JSON body
  (`duplicate_key` for a line; a body that fails any of these is "not the documented body").
- **Nothing the server chose is printed or written.** A refusal's code appears in a message
  only when it is one of the codes in the table above; an `error` line's code only when it is
  `internal_error`; anything else is `unknown_code`. A token echoed back by a proxy or a wrong
  server therefore cannot reach the output, the failure message or the `--out` file.
- **A broken clock is refused where it is recorded:** a negative or non-finite duration is a
  `RangeError`, not a sample.

## When the bake-off comes

An audio transport implements nothing new on the brain side: it builds a `BrainClient`, feeds
its own measurements (first audio out, audio stopped, false interruptions) to a
`LatencyRecorder` on its own clock, and `buildReport` gives the same report with the same
checks, provided it is given the run's `plan` (`expectedTotals`): without one no total is judged
and the report's `expected` is null. It should add its own named bar for the audio stop time rather than reuse
`barge_in_report_idle_p95_ms` or `barge_in_mid_stream_wait_p95_ms`. The robot caller's scripts
become the text of the ten scripted calls in `staging_call.md` section 5 only where they overlap; the remaining scenarios (emergency
phrase, transfer, product price, address correction) are not written as harness scripts.
