# Review: `pnpm voice:loop` (lane/voice, commit 7462a42)

Date: 2026-11-21. Reviewer: an independent agent that wrote none of the lane. Base: `7462a42~1`.
Layer of this review: read of the diff, plus probes and mutations run in a copy of the lane outside
any checkout (no `.git`), against a brain app built in the test process (scripted model, embedded
database, loopback, port 0) and against small hostile HTTP servers on loopback. Nothing in the lane
was changed except this file. No brain process was started and no real model was involved.

## Verdict: APPROVED WITH FIXES

The boundary change is clean and may merge as it is. The client, robot, recorder and CLI are well
built and well tested (38 of 42 of my mutants killed, 2 of the 4 survivors equivalent). But as a
measuring instrument it has one defect that must be fixed before anyone reads a PASS from it:
**it exits 0 with "contract errors 0" against a brain whose every turn stream is cut before
`turn_end`** (VLR-1). VLR-1, VLR-2 and VLR-3 are required before the harness is used for the
bake-off; VLR-4 and VLR-5 before its numbers are quoted. The rest are small.

Gates run in the copy on the unchanged lane: `pnpm lint` exit 0 (1,023 files), `pnpm typecheck`
exit 0, `pnpm boundaries` "import boundaries: ok", and
`vitest run tests/unit/voice_loop tests/integration/voice_loop tests/security/import_boundaries`
17 files, 784 tests passed.

## 1. The boundary change (reviewed separately)

No finding against the rule. Evidence:

- **The two edited security tests are purely additive.** `import_boundaries_fix1.test.ts` +2 adds
  one key (`voice_loop: ["zod"]`) to a `toEqual` that pins the whole allow-list; every other row is
  unchanged, and the test would have failed without the edit. `import_boundaries_rules.test.ts` +15
  adds one `FIXTURES` entry; that file asserts `Object.keys(FIXTURES)` equals the rule ids, so a new
  rule cannot exist without it. No assertion was removed or loosened. The implementer's reason
  (operations runbook 9a: a rule-table edit is "pinned by a test") is correct.
- **No existing rule changed.** `direct.ts` adds one independent `if`; `rules.ts` adds one rule, one
  layout folder, two constants and one allow-list row. Verdicts: lane checker on the base tree
  "ok"; base checker on the base tree "ok"; base checker on the lane tree exactly three findings
  (`src-layout src/voice_loop`, `package-not-allowed` for `zod` in `brain_client.ts` and
  `wire.ts`); lane checker on the lane tree "ok". The six existing boundary test files pass.
- **The rule holds in both directions** (128 planted cases through `checkImportBoundaries`).
  Outbound from `src/voice_loop` to receptionist, tools, services, db, evals, adapters (a
  `port.ts` included), config, domain, owner, simulator, http/shared and `src/index.ts`: refused
  as `voice-loop-isolated` in every form tried (plain, `import type`, inline `type`, dynamic
  `import()`, a template-literal `import()`, `export *`, `export {x} from`, `export type`,
  `require`, `import x = require`, an `import("...").T` type, `../voice_loop/../receptionist`,
  `./scripts/../../receptionist`, `../../src/receptionist`, `.ts` and extension-less
  specifiers, and back into `src/cli/voice_loop.ts`). Inbound from domain, receptionist,
  http/brain, http/admin, tools/public, tools/owner, services, evals, the evals CLI, adapters,
  db, `src/index.ts`, another CLI file, `src/cli/voice_loop/x.ts`, `src/cli/voice_loop.test.ts`
  and `src/cli/voice_loop.mts`: refused in all five forms (import, type-only, dynamic,
  re-export, require). `src/voice_loop_x/` and `src/voice_loop.ts` are layout findings; a
  wrong-case path is still caught.
- **Packages:** `zod` (and `zod/v4`) only; `fastify`, `undici`, `yaml`, `pino`, `vitest` are
  `package-not-allowed`, `drizzle-orm` is refused by the database rule. The harness itself
  imports `zod` in two files and nothing else; it uses the globals `fetch`, `setTimeout`,
  `Buffer`, `TextDecoder`, `AbortController` and no `node:` module.
- Not seen by the checker, by its stated limit: `new URL("../receptionist/r.js", import.meta.url)`
  from the harness (a path, not an import). Any Node built-in is allowed to the folder, as to
  every folder.

One maintainability note is VLR-13 (`rules.ts` is now 411 lines).

## 2. Findings

### VLR-1 (High) The turn sequence is not checked: a truncated or mis-sequenced stream passes

`brain_client.ts` checks each line's shape and only two positions (`call` first; `spoken_report_refused`
first, and my mutant removing even that survived). `turn_listener.ts` accepts whatever order arrives
and `robot_caller.ts` `turn()` returns `false` for a stream that ended without `turn_end` and carries on.

Evidence (hostile server on loopback, `runVoiceLoopCli`, all six scripts, `--brain-model live`):

| What every `/input` stream did | Exit | Report |
|---|---|---|
| one `say`, then a clean end, no `turn_end` | **0** | `client_turn_ms` count 0, "contract errors 0: none", "verdict: PASS" |
| `say`, `turn_end` for another turn id, then a `say` after it | **0** | "contract errors 0", PASS |
| `spoken_report_refused` first although no report was carried | **0** | "contract errors 0", PASS |

A stream with no lines at all is also "completed" with no contract error (it fails only because
nothing was measured). The brain emits exactly one turn per stream and always ends it with
`turn_end` or an `error` line (`src/receptionist/call_session.ts:223-245`,
`src/http/brain/ndjson.ts:60-70`), so each of these is a contract violation, and a brain or proxy
that cuts streams at a line boundary is exactly what the instrument exists to catch.
`docs/runbooks/voice_loop.md` ("a truncated stream ... is a contract error ... Nothing is skipped")
is true only for a cut inside a line.

Fix (trialled in a copy: the three cases above then exit 1 with `missing_turn_end 6` /
`unexpected_event 6`; typecheck clean): in `listen()` (`src/voice_loop/turn_listener.ts`)

1. keep `let ended = false`; any event after `turn_end` throws
   `BrainContractError("unexpected_event", "after turn_end")`;
2. at `turn_end`, when a `say` was heard and its `turn_id` differs, throw
   `BrainContractError("unexpected_event", "turn_end for another turn")`;
3. `spoken_report_refused` when the input carried no report (a new option `carried_report`,
   set from `extra.carried !== undefined` in `RobotCall.turn`) throws `unexpected_event`;
4. after the loop, when the stream ended without `turn_end` and was not given up by
   `stop_after_says`, throw `BrainContractError("missing_turn_end")` (new `ContractReason`).

Two unit fixtures in `tests/unit/voice_loop/robot_caller.test.ts` then fail and must change, because
they feed streams the brain cannot emit: "a stream holding two turns" (line 357; the multi-turn
support in `HeardTurn[]` and `reportPending` can then be reduced to one turn) and the voicemail
fixture (line 382, no `turn_end`). Add tests for the four cases. Correct the runbook sentence.

### VLR-2 (Medium) Server-chosen text reaches stdout, the transcript and the report: a token echo leaks

`BrainClient.#refusal` puts any body `code` matching `^[a-z][a-z0-9_]{0,63}$` into
`BrainContractError("unexpected_status", "<status> <code>")`, and the `error` line's `code` is any
string and goes verbatim into `BrainStreamFailed`'s message. Both messages are printed by the CLI.

Evidence, bearer token `s3ntineltokenabcdef0123456789` (it matches the code pattern, as a hex or
base32 token starting with a letter does): a 401 with body `{"code":"<the token>"}` gives
`voice:loop: plain_enquiry: FAILED at step 1: BrainContractError: brain contract: unexpected_status (401 <the token>)`
on stdout and in `failure.message` of the `--out` file; an `error` line with the token as its code
leaks the same way. Every other path held: a thrown fetch error whose message carries the URL and
the header, a 401 body with the token in other fields, an unknown field named after the token,
HTML, a 5 MB 500 body, a 10 MB line (no leak in result, report, stdout, stderr or `--out`).
The brain in this repository never echoes the header; a proxy or a wrong server might.

Fix: in `#refusal` put the code in the detail only when it is one of the codes in `REFUSALS`
(otherwise the status alone); in `wire.ts` make the error line `code: z.enum(["internal_error"])`
(the only code `ndjson.ts:68` emits) or bound it by the same pattern and print it only when known.
Add the two sentinel tests.

### VLR-3 (Medium) The verdict passes runs in which the script's point did not happen

The verdict has four checks (two latency bars, contract errors, failed calls). It does not look at:

- **an unconfirmed read-back.** Against a fake brain that answers every input with one unrelated
  sentence, all six scripts "completed", the report says
  `read_backs: checked 1, right_first_time 0, recovered 0, unrecovered 1`, and the exit is **0**.
  `buildReport` on a snapshot with `recordReadBack({mismatches: 3, confirmed: false})` gives
  `verdict.pass: true`. The runbook's "completing with saved, verified details is the proof" is
  not something a run checks.
- **a distortion that found nowhere to apply** (`ChannelResult.skipped` is never recorded).
- **a barge-in that was not one.** With `heard_words` at or above the turn's word count the robot
  reports the whole turn with `was_interrupted: true`, the brain stores it as interrupted, and it
  is counted `accepted` (probe: 50 words on a 15-word turn). Against a live model a five-word
  cut-in on a short answer does this.
- **a hang-up that was not mid-turn** (`mid_turn: false` is only in the transcript).

Fix: add checks `read_backs_unrecovered` (limit 0) and `distortions_skipped` (limit 0, recorded
from `utterance.channel.skipped`); when `wordPrefix(...).heard >= total`, report in full with
`was_interrupted: false` and record the barge-in outcome as `"not_interrupted"`, which is not a
sample for the bar; count hang-ups that were not mid-turn. Reword the runbook sentence to "the
report's `recovered` count".

### VLR-4 (Medium) The barge-in bar carries the staging bar's name and number for a different, best-case quantity

`barge_in_p95_ms` (limit 500, from `staging_call.md` section 6 "assistant audio stops within 0.5
seconds of barge-in") is the round trip of `/spoken` sent **after the turn's stream has ended**, when
the call lock is free. The report's notice and the runbook say it is not the audio stop time, but
the PASS line reads `PASS barge_in_p95_ms: observed 10.0, limit 500`. Worse, the cost a real
barge-in has today (BR-1: the report waits for the rest of the model's turn) is exactly what the
robot never exercises. And the "p95" of the default run is the single barge-in sample (n = 1); the
first-say p95 is the maximum of 14 samples (nearest rank: below 20 samples p95 is the max).

Percentile arithmetic itself is right: n=1 gives the sample, n=2 p50 the lower, n=19 the 19th,
n=20 the 19th, n=21 the 20th, n=100 the 95th, ties and unsorted input correct, empty gives null
and `no_data`, which never passes (zero completed turns, every turn a contract error, a brain that
hangs up in the greeting, a subset without a barge-in, `--report-via input`: all exit 1). Equality
passes (limit 10, observed 10.0: exit 0; limit 9.999: exit 1), while the staging bar says "under
1.5 seconds".

Fix: rename the check and flag to `barge_in_report_p95_ms`; put `count` in every latency `Check`
and in its table line; add a `min_samples` (20 by default for a p95 bar) below which the result is
`insufficient_data` and does not pass, or drop "p95" from the name when n < 20; add a script or
option that sends the interrupted report while the stream is still open and keeps reading (the
BR-1 "what a transport can do today" path), so the figure includes the wait; decide `<` or `<=`
for the 1.5 s bar and say so in `staging_call.md`.

### VLR-5 (Medium) Drift between `wire.ts` and the brain is only half detected

Field by field `wire.ts` matches today's brain: the three `OutputEvent` kinds, the four actions,
`TurnMetrics`, `CallSummary` (plus `session_lost`), the `call` line (`resumed` only when true), the
`error` line, the four dropped-report codes, readiness, health, and every refusal the brain can
answer (`grep BrainHttpError`: 202/410 `call_ended`, 400, 404 `call_not_found`, 409, 429
`too_many_calls`, 503 `llm_not_configured`; plus the handler's 401, 429 `rate_limited`, 404
`turn_not_found`, 422 x2, 413, 415, 500, 503 `database_unavailable`). I found no line the real
brain emits that the client rejects (database-down start and end included) and, shape for shape,
no malformed line it accepts beyond VLR-1 and VLR-10.

But the test that "holds the copy to the brain's types" is a compile-time assignability check, and
TypeScript assigns a type with an extra optional property both ways. In a copy:

| Change to `src/receptionist/types.ts` | `tsc` | `wire.test.ts` |
|---|---|---|
| `say` gains `voice?: string` | 0 errors | 9 passed |
| `TurnMetrics` gains `judge_ms?: number` | 0 errors | 9 passed |
| `CallSummary` gains `spooled?: boolean` | 0 errors | 9 passed |
| `say` gains a required field / a new action kind / a new event type / a new dropped code | fails | 9 passed |

Each undetected case makes the strict client reject real lines the day the brain emits the field.
The `call`, `error` and `spoken_report_refused` lines, readiness and `session_lost` have no brain
type at all and are held by hand-written literals; no integration test passes a real `error` line,
a `voicemail` action or a `session_lost` summary through the client.

Smallest fix: in `wire.test.ts` replace the four assignability functions by an exact-key check per
shape (`type Keys<T> = T extends unknown ? keyof T : never`; assert `Keys<OutputEvent>` equals
`Keys<Exclude<WireEvent, ...>>`, and the same for `TurnMetrics`, each `CallAction` variant and
`Omit<CallSummary, "session_lost">`), and add one integration test that drives a real
`buildBrainApp` through the client for the kinds not yet seen there: an `error` line (a
persist failure, as `brain_spoken_failures.test.ts` injects), a `voicemail` action, and `/end`
on a second app instance (`session_lost`).

### VLR-6 (Low) A transport failure is counted as a contract error when the report rides in the input

With `--report-via input`, an input that fails for any reason (socket reset, 409) settles its
carried report as `"failed"`, and `noteReport` records `contract_errors: report_refused 1`. Probe:
`{"failure":"BrainTransportError ... network","contract":{"report_refused":1}}`. With `/spoken`
the same failure records none. Fix: in `noteReport` record the contract error only for the three
refusal results, not for `"failed"`.

### VLR-7 (Low) Negative and non-finite samples

`percentile([-5, 1], 0.5)` is `-5`, and a snapshot with `client_first_say_ms: -100` and
`report_ms: -1` gives `verdict.pass: true`. A NaN sample makes `buildReport` throw a `RangeError`,
which the CLI does not catch. `performance.now()` does not go backwards, so this needs a bad
injected clock, but an audio transport will bring its own. Fix: `recordTurn` and `recordBargeIn`
reject a duration that is not finite or is negative (a `RangeError` at the recording site).

### VLR-8 (Low) The exit code alone cannot tell a scripted or undeclared model from a live one

There is no `--json` flag. The notice survives everywhere it can: first line of the table, and
`model_kind` plus `notices[0]` in the `--out` file (checked). But a run without `--brain-model`
exits 0 with "verdict: PASS", and `--brain-model live` is a declaration nobody can check
(`/readyz` says only `llm_configured`). Fix: put the model kind on the verdict line
("verdict: PASS (scripted model)"); make `undeclared` a failing check or require the flag; ask
the brain lane for a model kind in `/readyz` so the declaration can be verified.

### VLR-9 (Low) `playScript` can throw

"It does not throw" holds for `BrainClient` under everything tried: socket reset mid-stream
(`network`), HTML with and without the NDJSON type, a 5 MB 500 body (`response_too_large`), a
10 MB line (`line_too_long`, refused at 64 KiB), a stream that never ends (the injected deadline
fires: `timeout`; four timers set, four cleared), a start with no `call` line, a transport that
throws a string. No unhandled rejection was seen in any probe. It does throw when a transport's
`end` throws synchronously in the failure path (`THREW Error: sync end`). Fix:
`await Promise.resolve().then(() => this.deps.transport.end(...)).catch(() => null)`.

The resumed-call case is right: `call_id` stays null and no `/end` is sent (also against a real
ended call). A start that fails after the brain created the call but before the client has its
id (no `call` line, a timeout) leaves a live call until the brain's idle sweep; twenty of those
reach `too_many_calls`. Worth one line in the runbook.

### VLR-10 (Low) The reader is a little more lenient than "fails closed"

A line ending in CRLF, a leading byte-order mark and duplicate keys (last wins) are accepted;
JSON bodies are decoded non-fatally (`exchange.ts:107`) while NDJSON is decoded fatally. Fix: build
the decoder with `ignoreBOM: true`, refuse a line ending in `\r`, use the fatal decoder for bodies;
or say so in `ndjson_reader.ts`.

### VLR-11 (Low) A hang-up mid-turn reports nothing, and the brain then records the whole turn as spoken

The robot's transcript is truthful (it claims no report). The brain's row is not: with a model that
answers at once, the abandoned turn is stored as ordinary speech, `was_interrupted: false`, in
full. Reports otherwise match the stored rows: for 0, 1, 2, 3, 7, 9 and 50 heard words, by `/spoken`
and inside the input, on a turn of three `say` lines with a no-break space, an em dash, a tab, a
line feed, curly quotes, an ellipsis and a hyphenated number, the brain accepted every report and
stored the same words (it normalises "—" to "-" and "…" to "..." and drops a trailing dash-only
token, as `spoken_prefix.ts` documents). The robot never reported more than it heard. See BR-5.

### VLR-12 (Low) Small things

- `percentile`'s `- 1e-9`: for 0.5, 0.9, 0.95 and 0.99 it changes no result for any n up to 100,000
  (mutant M27 survived, equivalent), and its comment ("0.95 * 20 landing a hair over 19") is wrong:
  the product is exactly 19. Remove it or test a quantile where it matters.
- `stepSeed` is untested (M26 survived: the same seed for every step passes).
- `confirm_read_back` reads `pending.at(-1)`; nothing distinguishes it from `at(0)` (M19 survived).
- `LETTER_GROUPS` has Z with B, C, D: true for "zee", not for the "zed" of a Canadian caller.
- The speech channel is deterministic by construction (mulberry32 on 32-bit integer operations, no
  `Math.random`, no locale call) and its test holds 50 values for five seeds, a negative one
  included, equal to `src/evals/seeded_random.ts`. Checked on this machine only.

### VLR-13 (Low) Size and records

- `scripts/import_boundaries/rules.ts` went from 393 to 411 lines and is now the only file of the
  checker over 400. Move the two voice constants and the comment into fewer lines, or the
  allow-list into its own file.
- `robot_caller.ts` (384) is one cohesive class; after VLR-1 the multi-turn code goes and it
  shrinks. `src/cli/voice_loop.ts` (381): argument parsing (about 130 lines) is separable into
  `voice_loop_args.ts` when it next grows. Neither needs a split today.
- `docs/limitations.md`, "Implemented, never run against the real thing", has no row for
  `pnpm voice:loop` (README has one). Invariant 9 names that file as the dated record.
- The runbook's layer claim is honest: "implemented and tested in simulation only", never run
  against `pnpm brain`. The two sentences that overclaim are named in VLR-1 and VLR-3.

## 3. The brain, as a transport meets it

All reproduced against `buildBrainApp` on loopback through `BrainClient`. None is the lane's defect.

### BR-1 (High for a live call) A turn the transport walks away from stays locked until the model next speaks or times out, and what the caller heard of it is lost

Reproduction (model says "Sure thing." then is held; the client reads that line and gives the
stream up; the server sees the socket close):

- the model's abort signal is **not** fired and its stream is not closed (`aborted: false`,
  generator `finally` not run) while it is held; with a model that keeps streaming words and no
  sentence end, 221 deltas had been read at socket close and 273 by release;
- the next `/input` is refused `409 turn_in_progress`; `/spoken` for the turn does not answer;
- when the model goes on: `/spoken` answers `404 turn_not_found`, the next input is accepted,
  and `call_turns` holds greeting, "I need a quote", "Hello again?", "Okay then." with **no
  assistant row for "Sure thing."** (the refused "Hello?" is not stored either);
- with the model's own timeout as the only release (`llm_timeout_ms` 300 in the probe; the
  default `LLM_TIMEOUT_MS` is 8,000): after it, the next input is answered by the callback
  fallback ("What's the best number to call you back on?" plus `collect_dtmf`) and the model is
  not called again, the ordinary consequence of a model timeout;
- `/end` during the hold answers at once (it takes no lock).

Cause. `ndjsonStream` reacts to the closed socket by calling `events.return()`
(`src/http/brain/ndjson.ts:48-56`, `:78`). An async generator that is running (awaiting, not
suspended at a `yield`) queues a `return()` until its next `yield`. The chain
`LiveCalls.turn` (`src/http/brain/live_calls.ts:227` `yield* run(live.session)`, lock released
only in the `finally` at `:229`) -> `runTurn` (`src/receptionist/call_session.ts:229`) ->
`streamOnce` is awaiting `deps.llm.stream(...)` at `src/receptionist/dialogue_loop.ts:201`, whose
`AbortController` (`:188`) is local and aborted only by the timeout (`:192`); nothing connects
the HTTP close to it. So the lock is held until the model's next complete sentence or the timeout.
When the `return()` is finally honoured the generators unwind through their `finally` blocks, so
`persistTurn` (`call_session.ts:236`) never runs: no turn row, and `emittedTurns`
(`src/receptionist/session_core.ts:309`) never learns the turn, hence `unknown_turn`
(`src/receptionist/spoken_report.ts:46`). The brain's own test
(`tests/integration/http/brain_spoken_failures.test.ts:121`) opens the model's gate before
asserting and accepts `[204, 404]`, so it does not see this.

Severity for a real phone call: high. A caller who cuts in while the model is generating is the
normal barge-in. Abandoning the stream then costs up to 8 s of 409s per model call and loses the
record of what was said (a read-back cut this way can never be reported as heard).

What a transport can do today (reproduced): stop the audio locally, send `/spoken` with the
prefix and `was_interrupted: true`, and **keep reading the stream to `turn_end`**. The report
queues behind the turn, then answers 204 and the row is stored as "Sure thing.", interrupted. The
caller's next words can be sent only after `turn_end`, so the brain's share of a barge-in is the
rest of the model's turn. Never abandon a stream except to hang up, and then call `/end`.

Recommended change in the brain: give each turn an `AbortSignal`; on the response stream's
`close` before its end, abort it; thread it into `streamOnce`'s controller so the model request is
cancelled; and on that path still run `persistTurn` with the sentences already emitted (so the
turn exists and a prefix can be reported) before releasing the lock. Better for latency: an
explicit interrupt, either `POST /v1/calls/:id/interrupt` or letting an `/input` that carries a
`spoken` report with `was_interrupted: true` pre-empt the running turn instead of answering 409.
Add a test that asserts, with the model still held, that the lock is free after the socket closes.

### BR-2 (Low; working as designed, undocumented in effect) Starting an ended call again answers `resumed: true`

Reproduced: after `/end`, `POST /v1/calls` with the same provider and id returns
`{"type":"call","call_id":<same>,"resumed":true}` and no greeting, with `activeCalls` 0
(`src/http/brain/live_calls.ts:105-106`, the tombstone). This is the idempotent start doing its
job for a duplicate provider webhook. The gap is that a transport cannot tell a live call from a
dead one until its next input (202, then 410). Recommend `ended: true` on that line, or one
sentence in the route comment and `staging_call.md` section 4.

### BR-3 (Low to medium) After `/end`, `/spoken` and `/transfer-result` answer 404 while `/input` answers 202 then 410

Reproduced: `/spoken` 404 `call_not_found`, `/transfer-result` 404 `call_not_found`, `/input` 202
`call_ended` (the words are stored as a caller row), and 410 after the grace
(`live_calls.ts:196` refuses anything `ending`; only `beginInput` has the late path, `:245-249`).
On a real call the carrier's hang-up event and the last turn's report race; the loser is the
report, and the last turn then stays recorded as spoken in full (BR-5). Recommend accepting a
late `/spoken` within the same grace when it can only shorten a record, or stating the order
("report, then end") in the contract; a transport should send the final report before `/end`.

### BR-4 (Low; documentation gap) Refusals the contract does not list

Confirmed by search: `turn_in_progress`, `too_many_calls`, `llm_not_configured`,
`call_not_found`, `rate_limited` appear in neither the route comment
(`src/http/brain/app.ts:41-101`), `README.md` nor `staging_call.md`; `call_ended` appears once in
the README; `database_unavailable` only in the operations runbook. `staging_call.md` section 4
also omits that `/spoken` is required before a read-back can be confirmed and that it must
precede the next input. Recommend one table of status, code and what a transport does, in the
route comment and section 4; `REFUSALS` in `src/voice_loop/wire.ts` is that table already.

### BR-5 (Low to medium; found in this review) A turn that is never reported is recorded as spoken in full

Reproduced with the `hangup_mid_turn` script and a model that answers at once: the row is
`kind: speech`, the whole text, `was_interrupted: false`, though the caller left. The brain's
default for an unreported turn is "heard in full". With BR-1 and BR-3 a transport often cannot
report the turn the caller hung up on. Recommend marking a turn with no accepted report at call
end as unconfirmed (a flag on the row), so the transcript does not state as heard what may not
have been.

## 4. Mutations (42 of my own; `tests/unit/voice_loop` and `tests/integration/voice_loop`, 162 tests)

| # | File | Mutation | Result |
|---|---|---|---|
| M1 | brain_client | send the token to `/healthz` too | killed |
| M2 | brain_client | skip the content-type check | killed |
| M3 | brain_client | allow `spoken_report_refused` at any position | **survived** (VLR-1) |
| M4 | brain_client | `return()` does not close the exchange | killed |
| M5 | exchange | never clear the deadline | killed |
| M6 | exchange | ignore an already aborted signal | killed |
| M7 | ndjson_reader | line limit `>` to `>=` | killed |
| M8 | ndjson_reader | drop the truncated-line check | killed |
| M9 | ndjson_reader | count the trimmed chunk in the total | survived (equivalent: it throws either way) |
| M10 | wire | `resumed` any boolean | killed |
| M11 | wire | 202 `call_ended` mapped to `call_ended` | killed |
| M12 | wire | durations may be negative | killed |
| M13 | exchange | no bound on a JSON body | killed |
| M14 | robot_caller | barge-in reported as not interrupted | killed |
| M15 | robot_caller | report the turn the caller left | killed |
| M16 | robot_caller | failure path ends as `caller_hangup` | killed |
| M17 | robot_caller | keep playing after the brain hung up | killed |
| M18 | robot_caller | one correction fewer | killed |
| M19 | robot_caller | read-back checked on the first pending turn | **survived** (VLR-12) |
| M20 | robot_caller | no report before the transfer result | killed |
| M21 | robot_caller | take a resumed call's id (so it would be ended) | killed |
| M22 | robot_caller | a refused report is not a contract error | killed |
| M23 | turn_listener | first-say time overwritten by each `say` | killed |
| M24 | turn_listener | hang up one sentence late | killed |
| M25 | word_prefix | one word too many | killed |
| M26 | utterance | the same seed for every step | **survived** (VLR-12) |
| M27 | latency_recorder | remove the `1e-9` | survived (equivalent, VLR-12) |
| M28 | latency_report | `<=` to `<` | killed |
| M29 | latency_report | greetings counted in the metrics | killed |
| M30 | latency_report | `no_data` passes | killed |
| M31 | latency_report | no scripted-model notice | killed |
| M32 | latency_report | failed calls ignored | killed |
| M33 | cli | always exit 0 | killed |
| M34 | cli | plain http to any host | killed |
| M35 | cli | undeclared model called live | killed |
| M36 | cli | readiness ignored | killed |
| M37 | speech_channel | zero-as-oh spacing flipped | killed |
| M38 | exchange | error message instead of class name in the cause | killed |
| M39 | robot_caller | barge-in clock starts at 0 | killed |
| M40 | robot_caller | first-say figure taken from the turn time | killed |
| M41 | turn_listener | an `error` line is ignored | killed |
| M42 | robot_caller | contract errors not recorded | killed |

38 killed, 4 survived, of which 2 are equivalent. The three test files written after their code
(`wire.test.ts`, `brain_client_http.test.ts`, `robot_caller.test.ts`) each killed mutants here,
so they can fail; `wire.test.ts`'s type block cannot fail at run time and misses optional
fields (VLR-5). No voice test uses a real timer as synchronisation: none calls `setTimeout`,
`sleep` or fake timers; waits are `until(condition)` with the test timeout as the only deadline,
which is why a mutant that breaks a wait runs to the 90 s guard instead of failing fast. That is
slow, not load-sensitive.

## 5. Not checked

- `pnpm voice:loop` against a separate `pnpm brain` process. Starting a brain needs a bearer token
  for a running instance, which invariant 12 leaves to Bobby, and a model key that does not exist.
  The CLI was run in-process only, against the brain app built in the test and against fake servers.
- The whole test suite, `pnpm check`, `pnpm test:pg`; only the focused files named above.
- Any wall-clock figure, any real model, any audio.
- Determinism on another platform or Node version; leaked sockets at handle level (only timers
  set and cleared, and unhandled rejections, were counted).
- Whether my 42 mutants overlap the implementer's 13 (theirs are not listed in the lane).
- The README's Brain API section line by line against `wire.ts`.

---

# Re-check of fix round 1 (2026-11-21)

Commit `8dbcc19` on `lane/voice`, diffed against its parent `b41e7e3` (40 files, +3586/-864).
Same reviewer, who wrote none of the code. Everything below was run on real copies of the lane
in a private `mktemp -d` directory under the scratchpad (no `.git`, no `.env*`); the lane itself
was only read, and this section is the only change to it. No real brain process was started
(invariant 12): "real brain" below means `buildBrainApp` inside the test process on
`127.0.0.1` port 0 with the scripted model. No wall-clock conclusion is drawn; where a
millisecond figure appears it is to show a margin, not a result.

## Verdict

**APPROVED WITH FIXES (one last round).** All thirteen findings of the first review are closed
except one part of VLR-13. The fix round is careful work: no server-chosen text reached any
output in 38 hostile runs, every malformed stream fails the run under the right name, and
29 of 32 new mutants are killed (the 3 survivors are 2 equivalents and 1 Low). One new finding
is High and blocks the gate as it stands: **the run the runbook prescribes (`--repeat 10`)
cannot pass against a brain with default limits, and fails under the wrong names** (VLR-14).

## Gates on the copy

| Command | Result |
|---|---|
| `pnpm lint` | 0 (1033 files) |
| `pnpm typecheck` | 0 |
| `pnpm boundaries` | `import boundaries: ok` |
| `vitest run tests/unit/voice_loop tests/integration/voice_loop`, three times | 252 passed in 14 files, each time |
| `vitest run tests/security/import_boundaries` | 622 passed in 7 files |

252 + 622 = 874 tests in 21 files, as the implementer states.

## Status of VLR-1 to VLR-13

| Id | Status | Evidence |
|---|---|---|
| VLR-1 | **Closed** | Through the CLI against a hostile server: stream with no `turn_end`, empty stream, `turn_end` for another turn, a line after `turn_end`, a second `turn_end`, a second turn id, a stray `spoken_report_refused`: each exit 1 with `missing_turn_end` or `unexpected_event` counted 7 of 7 and `failed_calls` failing. Mutants on each of the six order checks killed (M3, M3b, N1 to N5). Residue, not a finding: a `turn_end` whose turn said nothing is accepted under any turn id (there is no sentence to compare it with) |
| VLR-2 | **Closed** | The bearer token was a sentinel in 38 hostile runs (18 stream shapes, 20 refusals and bodies), and in 27 of them the server sent it back as text of its own choosing (401 body code at `/calls`, `/input`, `/spoken`, `/end`, `/readyz`; 503 and 200 readiness bodies and an extra readiness key; health body; error-line code; action kind; refused-line code; unknown event type; unknown key; metrics key; duplicated key name and value; summary reason, ids and an extra key; `call` line id; content type; `retry-after`; an HTML 500 body): absent from stdout, stderr and the `--out` file every time. Unlisted codes print `unknown_code`; `duplicate_key` and `malformed_json` carry a byte count only. Mutants N9 (`namedCode`) and N10 (error-line code) killed |
| VLR-3 | **Closed** | Wrong brains are caught under the right names (table below) |
| VLR-4 | **Closed** | Renamed `barge_in_report_p95_ms`; strict `under`; `no_data` below `--min-samples`; the runbook says what it is not. See VLR-17 for what the one bar now pools |
| VLR-5 | **Closed** | An optional field added to the brain's `say`, to `hangup`, to the summary, and a new action kind: each fails `pnpm typecheck` in `wire.test.ts` and nowhere else (4 of 4). `error`, `voicemail` and `session_lost` go through the client from a real brain app (deviation 1 below) |
| VLR-6 | **Closed** | A carried report that got no answer is a failed barge-in, not `report_refused` (N14 killed; N12 equivalent) |
| VLR-7 | **Closed** | Negative and non-finite durations are refused at the recorder (N22 killed) |
| VLR-8 | **Closed** as ruled | The exit code is still 0 for scripted and for live; the verdict line and `verdict.model_kind` carry the kind, and an undeclared model exits 1 |
| VLR-9 | **Closed** | `Promise.resolve().then(() => transport.end(...)).catch(...)` |
| VLR-10 | **Closed** | CRLF, BOM, duplicate keys and invalid UTF-8 refused for lines and bodies alike (N15 to N20 killed). Judged in "The strict reader" below |
| VLR-11 | **Closed** | Against the real brain app the hang-up script now sends the interrupted prefix (accepted) before `/end`, in all 10 rounds |
| VLR-12 | **Closed** | The `1e-9` is gone; `stepSeed` is pinned (M26, M26b killed); the read-back (deviation 2); `--letter-z` |
| VLR-13 | **Part open** | `rules.ts` is 361 lines; the largest harness file is 377. `docs/limitations.md` is not in the commit: line 1412 still reads "The only timings are brain-only with a scripted model" and there is no dated row for `pnpm voice:loop` (what it is, the layer it claims, its proving command). Fix: add the row (Low; carried on as VLR-19) |

Round-0 survivors: M3 killed (two tests in `turn_listener.test.ts`); M19 killed in both
expressible forms (M19 the empty read-back, M19b the correction limit); M26 killed. M9 and M27
were equivalent and remain so.

## Can the verdict pass falsely?

Wrong brains, through `runVoiceLoopCli --brain-model live --min-samples 1` with a step clock:

| Brain | Exit | Checks that failed |
|---|---|---|
| Plausible fake (baseline) | 0 | none |
| One short unrelated sentence to every input (fake, and the real app with such a model) | 1 | `read_backs_unrecovered`, `barge_ins_not_interrupted`, `hangups_not_mid_turn`, `barge_in_report_p95_ms` no_data |
| Never reads the number back (fake, and real app whose model never proposes the details) | 1 | `read_backs_unrecovered` |
| Always reads back the first, wrong number (fake, and real app with the judge always "changed") | 1 | `read_backs_unrecovered` |
| 409 `turn_in_progress` to the input after a mid-stream barge-in (BR-1 with no workaround in the brain's favour) | 1 | `failed_calls`, with "FAILED at step 2: brain refused: turn_in_progress (409 turn_in_progress)" |
| 404 `turn_not_found` to the mid-stream report | 1 | `contract_errors` (outcome `turn_not_found`) |
| 409 or 422 to the mid-stream report | 1 | `failed_calls` (and `contract_errors` for the 422) |
| A turn of one sentence only at the hang-up | 1 | `hangups_not_mid_turn` |

Not detectable, and the runbook should not be read as covering it: **a brain that accepts the
interrupted report and stores the whole sentence anyway.** Nothing on the wire differs (the
baseline fake does exactly this and passes). That property is the brain's own tests' to hold
(K-07); the harness proves the report was accepted, not what was stored.

## Can the verdict fail falsely?

Real brain app, scripted model, the **real** clock, `--repeat 10`, default bars, default
`--min-samples 20`:

- Default limits: 6 runs of 6 exit **1**, identically: `read_backs_unrecovered` 3,
  `hangups_not_mid_turn` 3. Not a flake: VLR-14.
- With `limits.max_withheld_calls_per_day` raised: `--report-via spoken` 5 runs of 5 exit 0 with
  identical counts (180 first-sentence samples, 20 barge-ins accepted, 10 read-backs recovered,
  10 hang-ups mid-turn); `--report-via input` 5 of 5 exit 1 on `barge_in_report_p95_ms` no_data
  with 10 samples (VLR-15).

What in the verdict depends on wall-clock time: only `first_say_p95_ms`, `first_say_p50_ms`
and `barge_in_report_p95_ms`, plus the 30-second request timeout, which turns a stall into a
failed call. Every count check was identical from run to run within each configuration (16 real-clock runs, 1,120 calls).
Whether a barge-in was cut and whether a hang-up was mid-turn are decided by sentence counts,
not by timing. The latency bars cannot today be `no_data` because the model is scripted: they
are judged, and observed p95 ranged 17 to 102 ms against 1500 and 5 to 60 ms against 500 on a
loaded machine. The margin is wide, but by the repository's rule it is a verdict that machine
load alone can fail (VLR-16).

## The strict reader

- **CRLF and BOM refused: right.** `src/http/brain/ndjson.ts` writes
  `JSON.stringify(value)` with U+2028/2029 escaped, then one `\n`; it can emit neither a
  carriage return nor a byte-order mark. A transport that sees one is reading something that
  was rewritten in between, and for a contract reader failing closed is the correct answer. A
  JSON body (not a line) with trailing whitespace including `\r` is still accepted, which is
  plain JSON and fine.
- **Duplicate-key scan: linear.** Counted on a copy of the function with counters, at 256 KiB,
  512 KiB and 1 MiB, nine hostile shapes (200,000 distinct keys, one 1 MiB key, a key of
  backslashes, unicode-escaped keys, a megabyte of spaces after a string, 524,288 nested arrays,
  5,000 nested objects, a duplicate at the very end): character reads plus bytes sliced are
  between 1.0 and 2.0 per input character at every size, and the ratio does not move with size.
  One `Set` lookup and insert per key. Lines are capped at 64 KiB before the scan runs, bodies
  at 1 MiB.
- Edge cases read correctly: `"a"` against `"a"` is a duplicate; an escaped surrogate
  pair against the literal character is a duplicate; `__proto__` twice and the empty key twice
  are duplicates; the same key in sibling or nested objects is not; a string value that ends in
  `\":` is not taken for a key. Keys that differ only in Unicode normalisation are different
  keys, as in JSON.

## The boundary change

- The five tables moved to `rules_packages.ts` are byte-for-byte what `b41e7e3` had in
  `rules.ts` (compared after whitespace folding) and are defined nowhere else. Every checker
  module and four boundary test files still import them from `rules.js`; `tests/security/` is
  unchanged in the commit; 622 tests pass.
- Planted in the copy and removed again: `src/receptionist`, `src/tools/public`,
  `src/http/brain` (dynamic import) and a new `src/cli` file importing the harness; the harness
  importing `src/http/brain/ndjson.js`, a type from `src/receptionist/types.js`,
  `src/cli/voice_loop_args.js`, `src/domain/pricing` by `export *`, and `fastify`. All ten are
  refused (`voice-loop-isolated`, and `package-not-allowed` for fastify).
- `src/cli/voice_loop_args.ts` imports `node:util` only; an import of the harness planted in
  it is refused.

## The runbook section "What a transport must do today"

Confirmed against the brain's code at this commit (`src/http/` and `src/receptionist/` are
untouched by the round, so the round-0 reproductions of BR-1 to BR-5 stand): rules 1 to 5; the
8-second model timeout; the 60-second grace (`DEFAULT_LATE_INPUT_GRACE_MS`); twenty live calls
and the idle sweep (`DEFAULT_MAX_ACTIVE_CALLS`, `DEFAULT_IDLE_SESSION_MS`); ten bad tokens,
five minutes, `retry-after: 300`; the 202, 400, 401, 404, 409, 410, 413, 415, 422, 500 and
503 `database_unavailable` rows; the two stream lines. Rule 2 was also seen on the real app: a
`/spoken` sent mid-stream is accepted and the stream is read to `turn_end` in every round.

Sentences I could not confirm as written (VLR-18):

1. Row 503 `llm_not_configured`, "Where: `POST /v1/calls`". Every call route goes through the
   same `calls()` guard (`app.ts` lines 275, 327, 342, 355, 364), so `/input`, `/spoken`,
   `/transfer-result` and `/end` answer it too.
2. Row 429 `rate_limited`, "Where: any". `/healthz` is a public route and returns before the
   limiter (`app.ts` hook, `config.public`); the 401 row already says "any but `/healthz`".
3. "No other document lists them all in one place" followed by a table that omits 404
   `not_found` (an unknown route, `app.ts:248`). It is also absent from `REFUSALS`, so the
   harness prints it as `unknown_code`.
4. "ten passes give twenty barge-in samples" (in "Run it"): true only for `--report-via
   spoken` (VLR-15), and unreachable with default limits (VLR-14).

## The three deviations

1. **`voicemail` substituted in the brain's own NDJSON writer: accepted.** No brain code emits
   the action, so no honest test could provoke it. The routes, the writer and the client are
   real; the test's title and comment say the kind is substituted and that this does not prove
   the brain sends it. The type-level check is what guards drift here, and it does (a new
   action kind fails the typecheck).
2. **M19 replaced by "after a correction the newest read-back is checked": accepted.** With a
   single pending turn the old mutant has no place to live. The nearest mutant
   (`this.pending ??= heard.turn`) survives only because it is equivalent: `pending` is always
   null there. The new test pins the heard digits of both checks in order.
3. **Strict bars (`<`): accepted.** It matches "under 1.5 seconds" in `staging_call.md`, is
   stated there and in the runbook, and is pinned at unit and CLI level (the `<=` mutant fails
   two tests).

The additions not asked for (`--repeat`, `schema_version` 2, `--letter-z`, `--min-samples`,
the seventh script, `strict_json.ts`, the three file splits) are each tested and documented; I
have no objection to any. `--repeat` is what exposed VLR-14.

## New findings

### VLR-14 (High) The prescribed run cannot pass against a brain with default limits, and fails under the wrong names

The harness sends no caller id, so every call counts in the brain's withheld-caller bucket:
`limits.max_withheld_calls_per_day`, default 50 in the 24 hours before a call
(`src/config/business.ts:206`). The runbook's command is `--repeat 10`: 7 scripts x 10 = 70
calls. From round 8 the brain answers on its capped path ("Could I have your name, please?",
then the callback-number prompt), and the report says `read_backs_unrecovered` 3 and
`hangups_not_mid_turn` 3, which names the brain's conversation as the fault. Reproduced 6 runs
of 6 with the real app and default limits; with the limit raised, 5 of 5 pass. No test in the
lane plays more than 3 rounds, so the suite cannot see it. A second run within 24 hours fails
from its first call.

On a staging brain it is worse than a false FAIL: the run uses up the withheld bucket for real
callers who withhold their number for the next 24 hours, and crossing the cap raises the
owner's spend-cap alert (D-030).

Fix, all three parts:
1. Runbook "Run it" and `staging_call.md`: state that a run makes scripts x repeat calls with
   no caller id, that they count against `max_withheld_calls_per_day` (50 by default, rolling
   24 hours), what the capped path looks like in the report, that the cap raises an owner
   alert, and that the brain under test needs that limit set above the planned calls (staging
   business configuration, never production).
2. CLI: print the number of calls the run will make in its first line, and when it is above
   50 print one more line naming the limit. The harness cannot see the brain's configuration,
   so this is a warning, not a refusal.
3. A test: the real brain app with default limits and the runbook's exact command (step
   clock) pinned to what it does today, and the same with the limit raised pinned to exit 0,
   so the prescribed run is exercised by the suite from now on.
For the coordinator's ruling, an alternative to raising the limit: give each barge-in script a
second cut-in so that `--repeat 5` (35 calls) yields 20 samples. It fits one run under the
default cap but not two in a day, so part 1 is needed either way.

### VLR-15 (Low) `--report-via input` cannot reach twenty barge-in samples in ten passes

A carried report has no round trip of its own (`noteReport(result, mark, null)`), so only the
mid-stream script yields a sample: 10 at `--repeat 10`, `no_data`, exit 1 (5 runs of 5).
Fix: say so in the option's row and in "Run it" (twenty passes, or the bar is not judged in
this mode), and pin it in a CLI test.

### VLR-16 (Low) With a scripted model and the real clock, the latency bars are judged

They then measure Fastify and the embedded database on loopback, as the runbook says, yet a
loaded machine can fail the verdict on them and a quiet one passes them, and neither says
anything. Fix: when `--brain-model scripted`, report both figures with result `not_judged`
(printed, counted in neither direction), so a scripted verdict rests on the count checks
alone, which are deterministic; keep the first line's notice. If the coordinator prefers to
keep them judged, the runbook must say that a scripted FAIL on a latency bar is a statement
about the machine.

### VLR-17 (Low) One bar over two different quantities

`barge_in_report_ms` pools the after-stream report (one idle round trip) with the mid-stream
report (the wait for the rest of the model's turn). The runbook says so honestly, but a p95
over a half-and-half mix is the p90 of the slower half and nothing in particular; and against
a live model the mid-stream half will be the rest of a model turn, so the default 500 ms bar
will fail until BR-1 is fixed, without the report saying which half failed it. Fix: record
the two kinds apart and report `barge_in_report_idle_p95_ms` and
`barge_in_report_mid_stream_p95_ms` (each with its own count and `--min-samples`), and say in
the runbook that the second is expected to fail against a live model while BR-1 stands.

### VLR-18 (Low) Four runbook sentences are not true as written

Listed above under the runbook section. Fix: 503 `llm_not_configured` "any call route"; 429
`rate_limited` "any but `/healthz`"; add the 404 `not_found` row (and the key
`"404 not_found"` to `REFUSALS` with its wire test); correct the "ten passes" sentence with
VLR-14 and VLR-15.

### VLR-19 (Low) `docs/limitations.md` has no row for the harness (the open part of VLR-13)

Fix: a dated row: `pnpm voice:loop` implemented and tested in simulation (text over HTTP
against the in-process brain app with a scripted model); never run against a brain process,
a live model or audio; the proving commands; and amend line 1412, which now understates what
exists.

### VLR-20 (Low) "a new seed each round" is not pinned

Mutant N21 (`seed: args.seed` for every round) survives the 252 tests: the `--repeat` test
checks rounds and call ids, not seeds. Fix: assert in that test that the per-script seed
written to `--out` differs by round (write it there if it is not), or that two rounds of a
script with a seeded distortion differ.

## Mutations this round

32 mutants in a second copy (voice unit and integration tests, `tests/unit/cli`, and
`tsc --noEmit` after each): 29 killed, 3 survived.

| Mutant | Result |
|---|---|
| M3 refused line not first; M3b refused line with no report carried | killed |
| N1 line after `turn_end`; N2 second turn; N3 `turn_end` for another turn; N4 missing `turn_end`; N5 `call` inside a turn; N6 interrupt one sentence late | killed |
| M19 empty read-back not a stop; M19b correction limit off by one | killed |
| M19c `pending ??=` | survived, equivalent (always null there) |
| M26 step seed without the step; M26b without the seed | killed |
| N7 minimum samples off by one; N8 `<=` for `under` | killed |
| N9 `namedCode` returns the code; N10 error-line code kept | killed |
| N11 heard-all counted as cut; N13 whole turn counted as accepted; N14 refusal not a contract error | killed |
| N12 failed carried report through the general branch | survived, equivalent (same value: `report_ms` is null there) |
| N15 duplicate keys allowed; N16 non-fatal UTF-8; N17 BOM skipped; N18 CR allowed; N19 keys compared undecoded; N20 nested objects not scanned | killed |
| N21 same seed every round | **survived** (VLR-20) |
| N22 negative duration allowed; N23 hang-up always mid-turn; N24 skipped-distortion check renamed | killed |
| N25 `in` for `Object.hasOwn` | survived, equivalent for keys of the form "status code" |

## Not checked

- Any brain process, any live model, any audio; any figure from a quiet machine.
- BR-1 to BR-5 were not reproduced again: the brain's code is unchanged by this commit.
- The implementer's own 34 mutants (not listed in the lane), and whether mine overlap them.
- `README.md` and `operations.md` beyond reading their diffs.
