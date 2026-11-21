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
| What was measured | `latency_recorder.ts`, `latency_report.ts` | Samples and counts in, percentiles and a verdict out. No clock and no I/O of its own |
| Who plays the caller | `robot_caller.ts`, `robot_reports.ts`, `turn_listener.ts`, `utterance.ts`, `script.ts`, `scripts/`, `word_prefix.ts`, `speech_channel.ts`, `seeded_random.ts` | A script of caller steps, played in the order the contract demands. `turn_listener.ts` (the order of one streamed turn) is the piece an audio transport would also want |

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
| `--max-barge-in-report-p95-ms N` | Bar: the interrupted report sent until the caller's words may be sent, 95th percentile. **Not** the time for audio to stop | 500 |
| `--max-first-say-p50-ms N` | Optional median bar (the direction council asks for 800) | none |
| `--min-samples N` | The fewest samples a latency bar is judged on. With fewer the bar is `no_data` and the run does not pass | 20 |
| `--timeout-ms N` | One request, from sending it to its last byte | 30000 |
| `--out FILE` | Also write the report as JSON (`schema_version` 2). No transcript is written | none |

The bearer token is read from `BRAIN_API_TOKEN`, in the command only, and is never printed.
After ten wrong tokens from one address the brain answers 429 to that address for five minutes,
with the right token too; on one machine the harness shares `127.0.0.1` with everything else.

Exit codes: 0 every check holds; 1 a check failed or had no data, a call failed, or the model
was not declared; 2 usage; 3 BLOCKED (no URL, no token, the brain did not answer, refused the
token or is not ready: nothing was measured).

**One pass over the scripts cannot pass with the defaults.** It gives fewer than twenty
first-sentence samples and two barge-in samples, and a bar needs twenty. Nearest-rank percentiles are always
one of the samples: below twenty samples a "p95" is simply the largest one. Use `--repeat` (ten
passes give twenty barge-in samples), or lower `--min-samples` knowingly; the report prints the
sample count beside every bar either way.

The seven scripts (`src/voice_loop/scripts/index.ts`; every name and number is fictional):
`plain_enquiry`, `barge_in_long_answer` (a cut-in after the answer has streamed),
`barge_in_mid_stream` (a cut-in while it is still streaming), `phone_number_corrected`,
`silence`, `dtmf_answer`, `hangup_mid_turn`. They are the caller's half only and hold no expected
wording. Against a scripted brain the tests supply the other half
(`tests/integration/voice_loop/scripted_brain.ts`).

### The checks of the verdict

Every check is named in the table and in the JSON (`verdict.checks`); the verdict line and
`verdict.model_kind` carry the model kind, so a PASS is never read without it.

| Check | Holds when | Why it is there |
|---|---|---|
| `model_undeclared` | `--brain-model` was given | Latency figures about no particular model are evidence of nothing |
| `first_say_p95_ms` (and `first_say_p50_ms` when asked) | the percentile is **under** its limit, on at least `--min-samples` samples | The staging bar says "under 1.5 seconds": a value equal to the limit does not pass |
| `barge_in_report_p95_ms` | the same, for the barge-in report | See "What a run does not prove" |
| `contract_errors` | none | Any answer outside the documented contract |
| `failed_calls` | none | A call that did not play to its end |
| `read_backs_unrecovered` | none | A value dictated through a distortion and never read back right means the script's point did not happen |
| `distortions_skipped` | none; otherwise `no_data` | A distortion that found nowhere to apply measured nothing |
| `barge_ins_not_interrupted` | none | A "barge-in" that had heard the whole turn is reported as not interrupted and tested no interruption |
| `hangups_not_mid_turn` | none | A hang-up that found the turn already over was not mid-turn |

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
- **Not the barge-in stop time.** `barge_in_report_ms` runs from sending the interrupted report
  until the transport may send the caller's words: the report answered **and** the interrupted
  turn's stream read to its end. For a cut-in after the turn had streamed it is one round trip
  with the call lock free, the best case. For a cut-in mid-stream it includes the wait for the
  rest of the model's turn, which is the real cost today. When the audio stops is the
  transport's own doing and is measured in the bake-off from recordings. The staging bar's
  0.5 seconds is about audio; it is borrowed here as the default limit for a different quantity,
  under a different name.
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
6. **Know every refusal** (BR-4). No other document lists them all in one place:

| Status | Code | Where | What a transport does |
|---|---|---|---|
| 202 | `call_ended` | `/input` | The call had ended; the input was screened and kept, nothing will be spoken. Stop sending |
| 400 | `invalid_request`, `invalid_json` | any | A bug in the transport: fix the request, do not retry it |
| 401 | `unauthorized` | any but `/healthz` | Wrong or missing bearer token. Stop: ten of these block the address |
| 404 | `call_not_found` | any call route | No such call, or it has ended (`/spoken`, `/transfer-result`), or the brain restarted. `/end` still works after a restart |
| 404 | `turn_not_found` | `/spoken` | The turn is not one the brain emitted and stored. Not retryable |
| 409 | `turn_in_progress` | `/input`, `/transfer-result` | A turn is still streaming. Read it to its end first (rule 1) |
| 410 | `call_ended` | `/input` | The call ended longer ago than the grace (60 seconds); the input was refused |
| 413 | `payload_too_large` | any | As 400 |
| 415 | `unsupported_media_type` | any | As 400 |
| 422 | `spoken_not_a_prefix` | `/spoken` | The text is not a word-prefix of what the turn said. A bug in the transport's bookkeeping |
| 422 | `spoken_not_shorter` | `/spoken` | A second report may only shorten the first |
| 429 | `rate_limited` | any | Too many bad tokens from this address; `retry-after` says how long |
| 429 | `too_many_calls` | `POST /v1/calls` | The brain holds its maximum of live calls. Fall back (voicemail, callback) |
| 500 | `internal_error` | any | The brain failed before the stream began. Fall back |
| 503 | `database_unavailable` | any | As 500 |
| 503 | `llm_not_configured` | `POST /v1/calls` | The brain has no model or no reply judge: it cannot take calls |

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
checks. It should add its own named bar for the audio stop time rather than reuse
`barge_in_report_p95_ms`. The robot caller's scripts become the text of the ten scripted calls
in `staging_call.md` section 5 only where they overlap; the remaining scenarios (emergency
phrase, transfer, product price, address correction) are not written as harness scripts.
