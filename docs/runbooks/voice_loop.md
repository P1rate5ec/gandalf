# The voice loop: a text robot caller and latency harness

**Status (2026-11-21): implemented and tested in simulation only.** Every test drives a brain
built in the test process with a scripted model and the embedded database, over a loopback
socket. `pnpm voice:loop` has never been pointed at a brain started with `pnpm brain`, because
that command needs a real model key and none exists here. No audio, no speech vendor, no carrier
and no real model has been anywhere near it.

Source: `src/voice_loop/` and `src/cli/voice_loop.ts`. Contract driven: `src/http/brain/app.ts`
(the route comment) and the Brain API section of `README.md`. Plan it serves:
`docs/runbooks/staging_call.md` sections 4 to 6 and `docs/decisions/0001-voice-stack.md`.

## What it is

The first thing that drives the brain the way a voice transport will: over HTTP, one streamed
turn at a time, reporting what the caller heard. It has two halves that are kept apart so that
a real audio transport can reuse the first unchanged:

| Half | Files | What it knows |
|---|---|---|
| What a transport does over HTTP | `transport.ts` (the port), `brain_client.ts`, `exchange.ts`, `ndjson_reader.ts`, `wire.ts`, `errors.ts` | The five POST routes and two health routes; every documented line, body and refusal; time and size bounds. Nothing about callers |
| What was measured | `latency_recorder.ts`, `latency_report.ts` | Samples and counts in, percentiles and a verdict out. No clock and no I/O of its own |
| Who plays the caller | `robot_caller.ts`, `turn_listener.ts`, `utterance.ts`, `script.ts`, `scripts/`, `word_prefix.ts`, `speech_channel.ts`, `seeded_random.ts` | A script of caller steps, played in the order the contract demands |

The folder imports nothing else of the project and only `src/cli/voice_loop.ts` imports it
(import rule `voice-loop-isolated`). `wire.ts` is the harness's own copy of the contract, as a
transport in another process would have; `tests/unit/voice_loop/wire.test.ts` holds it to the
brain's types.

## Run it

```sh
BRAIN_API_TOKEN=... pnpm voice:loop --base-url http://127.0.0.1:4300 --brain-model live
pnpm voice:loop --list
```

| Flag | Meaning | Default |
|---|---|---|
| `--base-url URL` | The brain's origin. `https`, or plain `http` to this machine only (the token travels with every request) | required |
| `--script NAME` (repeatable) | Which scripts to play | all six |
| `--seed S` | Seeds the speech-channel stub | 1 |
| `--brain-model scripted\|live` | What model the brain under test runs. The command cannot see it; undeclared, the report says so | undeclared |
| `--report-via spoken\|input` | Send each report as its own `/spoken` request, or inside the next input | `spoken` |
| `--max-first-say-p95-ms N` | Bar: caller input sent to first sentence read, 95th percentile | 1500 |
| `--max-barge-in-p95-ms N` | Bar: interrupted report sent to its answer, 95th percentile | 500 |
| `--max-first-say-p50-ms N` | Optional median bar (the direction council asks for 800) | none |
| `--timeout-ms N` | One request, from sending it to its last byte | 30000 |
| `--out FILE` | Also write the report as JSON (`schema_version` 1). No transcript is written | none |

The bearer token is read from `BRAIN_API_TOKEN`, in the command only, and is never printed.
After ten wrong tokens from one address the brain answers 429 to that address for five minutes,
with the right token too; on one machine the harness shares `127.0.0.1` with everything else.

Exit codes: 0 every bar holds; 1 a bar failed, a bar had nothing to measure, or a call failed;
2 usage; 3 BLOCKED (no URL, no token, the brain did not answer, refused the token or is not
ready: nothing was measured).

The six scripts (`src/voice_loop/scripts/index.ts`; every name and number is fictional):
`plain_enquiry`, `barge_in_long_answer`, `phone_number_corrected`, `silence`, `dtmf_answer`,
`hangup_mid_turn`. They are the caller's half only and hold no expected wording. Against a
scripted brain the tests supply the other half (`tests/integration/voice_loop/scripted_brain.ts`).

## What a run proves

At the layer "text over HTTP to the brain API", for the brain it was pointed at:

- **The transport contract holds from the outside.** Every line of every stream and every body
  matched the documented shapes, checked strictly: an unknown line, an unknown field, a
  malformed or oversized line, a truncated stream, or a status and code the contract does not
  hold is a contract error, counted in the report, and fails the verdict. Nothing is skipped.
- **The order the contract demands is playable.** Each turn's stream is read to its end, the
  report of what was heard is sent before the next input (or inside it), and a turn the caller
  cut in on is reported as its first words with `was_interrupted: true`. Because a read-back
  can be confirmed only after it was reported as heard in full, the `phone_number_corrected`
  and `dtmf_answer` scripts completing with saved, verified details is the proof that the
  reports arrived in order.
- **A wrong digit is caught at read-back.** The speech-channel stub changes "fifty" to
  "fifteen" in the dictated number; the brain reads the wrong number back; the robot hears the
  difference, corrects it, and confirms only the right one. The report counts digit errors,
  read-backs right first time, recovered and unrecovered.
- **The brain's share of latency, on this machine.** Per caller-input turn: the client's time
  from sending the input to reading the first sentence and to `turn_end`, beside the brain's own
  `turn_end.metrics`; p50, p95 and max (nearest rank: always one of the samples).

## What a run does not prove

- **Nothing about a real model unless the brain ran one.** With the scripted model the latency
  figures measure Fastify, the session code and the embedded database on a loopback socket. The
  report says so in its first line ("scripted model: latency figures are not evidence about a
  real model"), and says the model was not declared when `--brain-model` is absent.
- **Nothing about speech.** No audio is recorded, recognised or synthesised. The pass bars in
  `staging_call.md` section 6 are about what a caller hears; the figures here are the part of
  that budget the brain spends, which must fit inside it and is far from the whole of it.
- **Not the barge-in stop time.** `barge_in_report_ms` is the time from sending the interrupted
  report to its answer. When audio stops is the transport's own doing and is measured in the
  bake-off from recordings. The robot also cuts in only after a turn's stream has ended, as the
  contract requires of a transport that wants to report; a barge-in while the model is still
  generating is not exercised (see "Found while building it").
- **No false interruptions.** The recorder has a counter (`recordFalseInterruption`) for an
  audio transport to use; the text robot has no noise to mistake for speech, so it reports 0.
- **No real recogniser's errors.** The speech-channel stub applies five known confusions (a
  dropped digit, a doubled digit, "oh" for zero, fifteen and fifty, letters that sound alike) at
  a place chosen by the seed. It does not model how often a vendor makes them, noise, accents or
  names; names are covered only as spelled letters. Word errors are measured in the bake-off.
- **Not task completion.** A script holds no expected end state. The conversation fixtures
  (`tests/e2e/fixtures/`) and `pnpm eval:callers` judge behaviour; this harness judges the seam.
- **Not load.** One call at a time, in sequence.

## Found while building it

Observed on 2026-11-21 against the brain in this repository (scripted model). Each is
reproduced by a test in `tests/integration/voice_loop/` or by the snippet in the lane's report.
None was changed: the brain belongs to another lane.

1. **A turn the transport walks away from stays locked.** After the client drops the
   connection of a streaming turn and the server has seen the socket close, the model's abort
   signal is not fired, the next input is refused 409 `turn_in_progress`, and a `/spoken` for
   that turn does not answer. Observed with a model that had stalled after its first sentence
   (locked until the model went on) and with a model that kept streaming words without ending a
   sentence (still locked, and still being read, 3,790 deltas later). Once the turn was let
   finish, the sentence the caller had heard was not reportable (404 `turn_not_found`) and no
   assistant turn was stored for it. A transport therefore cannot shorten a barge-in by
   abandoning the stream: it must keep reading to `turn_end`, so the brain's share of a barge-in
   during generation is the rest of the model's turn. `/end` is not affected (it takes no lock).
2. **Starting an ended call again answers `resumed: true`** with the ended call's id, exactly as
   for a live one. The transport learns the call is dead only from the next input (202
   `call_ended`, then 410).
3. **After `/end`, `/spoken` and `/transfer-result` answer 404 `call_not_found`** while `/input`
   answers 202 then 410. A report of the last turn must be sent before `/end`.
4. **Refusals no document lists for a transport:** 409 `turn_in_progress` (a second turn while
   one streams), 429 `too_many_calls`, 503 `llm_not_configured`, 404 `call_not_found`.
   `staging_call.md` section 4 also does not say that `/spoken` is required before a read-back
   can be confirmed, nor the order rule; `README.md` and the route comment do.

## When the bake-off comes

An audio transport implements nothing new on the brain side: it builds a `BrainClient`, feeds
its own measurements (first audio out, audio stopped, false interruptions) to a
`LatencyRecorder` on its own clock, and `buildReport` gives the same report with the same bars.
The robot caller's scripts become the text of the ten scripted calls in `staging_call.md`
section 5 only where they overlap; the remaining scenarios (emergency phrase, transfer, product
price, address correction) are not written as harness scripts.
