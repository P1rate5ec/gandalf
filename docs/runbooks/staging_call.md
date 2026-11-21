# Staging call plan (Phase 1b)

**Status: not executed. Blocked on accounts and approvals.** This is a plan. Nothing in it
has been run, no account exists, no provider credential exists on the machine where this
repository was written, and no real or test phone call has ever reached this code. The
approval rules in `CLAUDE.md` (invariant 8) apply to every step: nothing here may be done
without Bobby's explicit word in the session.

Sources: `docs/decisions/0001-voice-stack.md` (voice architecture, candidates, bake-off,
costs), `docs/superpowers/specs/2026-11-12-receptionist-core.md` (acceptance criteria
AC-1 to AC-12 and the brain API), `docs/architecture.md` (failure policy, environments),
`docs/decisions/open_questions.md` (Q-13, Q-14, A-05). Vendor names and prices in the ADR
are research notes dated 2026-11-12 and must be re-confirmed before signing up. This plan
contains no vendor-specific commands; use each vendor's own current documentation.

## 1. Prerequisites

Each item creates an account or a cost and needs the owner's (Bobby's) approval first.
Record the approval, the unit cost and the cheapest alternative before creating it
(rulebook principle 15).

| Prerequisite | Notes | Status |
|---|---|---|
| Carrier account and a **new** test phone number | Never the client's number (A-05). Must support inbound calls to the transport and a configurable failover destination | not requested |
| Speech-to-text and text-to-speech accounts, or a voice-framework cloud account that bundles them | Depends on the transport candidate chosen below | not requested |
| A language model provider key | The only adapter in this repository is Anthropic (`src/adapters/llm/anthropic.ts`); `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, `LLM_MODEL` are required. Never run against a real model so far; run `pnpm chat` and `pnpm eval:live` first (section 3) | not requested |
| A transport adapter | Does not exist. `src/adapters/` has no voice or telephony code; the `VoiceTransport` seam in `docs/architecture.md` is not implemented. It must be written, behind the adapter rules (vendor SDKs only under `src/adapters/`) | not started |
| A separate staging database | Separate from any local database. Managed Postgres via `DATABASE_URL`; the Postgres driver has never been run against a real server here | not started |
| A host for the brain reachable from the transport | `pnpm brain` binds to `127.0.0.1` by default; exposing it needs authentication (it has a bearer token, rate limiting) and a reviewed threat model. Nothing is deployed | not started |
| Business facts approved by the client | At minimum Q-01 (name), Q-04 (hours and time zone), Q-12 (transfer target); until answered the receptionist says it does not know | open |
| A transfer target number and a voicemail or owner-line failover | Q-12; target is configuration (`handoff.transfer_target_e164`), never caller-supplied | open |
| A recording device or provider recording for measurement | Recording of staging calls needs the consent wording decided (Q-18 to Q-20); audio recording is off by default | open |
| Spend limits at each vendor | The threat model (T-10) lists provider-side limits as not yet configured | not done |

## 2. Transport candidates and bake-off protocol

Decided already: the brain speaks text and sits behind one transport seam (ADR 0001,
Decision 1). Which vendor carries the audio is not decided; it is decided by the bake-off.

Candidates (ADR 0001, Decision 2):

1. **Primary candidate, cascaded pipeline on an open voice framework** (the ADR names
   LiveKit Agents for Node with a telephony-tuned streaming speech-to-text, a low-latency
   text-to-speech and a SIP trunk from a carrier). The brain is called in-process or over
   the brain API as the language-model step.
2. **Comparator, carrier-hosted speech relay** (the ADR names Twilio ConversationRelay):
   a text WebSocket whose message shape maps closely to the session's events.
3. **Reference only, speech-to-speech model over SIP:** run the same scripts to hear and
   time it; it cannot gate text before it is spoken, so it is not a candidate for the
   brain (ADR table, row "Gate text before it is spoken").

Protocol (ADR 0001, "Bake-off protocol"):

- The same ten scripted calls for each candidate, from a real mobile phone, half with
  recorded job-site noise (section 5 lists the ten).
- Measure from recordings and transport metrics, not impressions:
  - time from end of caller speech to first assistant audio, p50 and p95;
  - time for assistant audio to stop after barge-in;
  - count of false interruptions and of talk-over;
  - word errors on a fixed list of names, street names and digit strings;
  - task completion against each fixture's end-state assertions.
- Naturalness: Bobby ranks blind recordings in forced order and writes the reason down
  (TRACE). That ranking plus the measurements selects the vendor.
- Each candidate is judged with the same business configuration, the same model and the
  same staging database state.

## 3. Before any call: prove the model path

Not done. In order, each needing a model key and the owner's approval for the spend:

1. `pnpm chat` against the local database: talk to it in text. Record what happened.
2. `pnpm eval:live`: runs the fixtures' caller scripts against the real model (spends
   tokens). Hard failures are end reason, records, audit events, spool records and the
   exclusion checks; wording and model-call counts are informational only. Fixtures that
   inject a provider failure are skipped. Exit 0 all passed, 1 a failure, 2 not run.
3. `pnpm brain` with the key, then exercise the five routes below with `curl`.

## 4. How a transport connects to the brain

The brain API (`src/http/brain/app.ts`) is the seam. A transport sends the caller's
recognised speech as text and speaks the returned sentences. Every route except
`/healthz` needs `Authorization: Bearer <BRAIN_API_TOKEN>`. The five POST routes, in call
order:

1. `POST /v1/calls` with `{provider, provider_call_id, from_e164?, to_e164?}`: starts the
   call (idempotent on provider plus call id) and streams NDJSON: a `call` line with the
   `call_id`, then the greeting as `say` events (AI disclosure first).
2. `POST /v1/calls/:id/input` with a speech, DTMF or silence input, repeated for each
   caller turn: streams `say`, `action` and `turn_end` events. Speak each `say` as it
   arrives. Actions: `transfer` (with a configured target), `hangup`, `voicemail`,
   `collect_dtmf`.
3. `POST /v1/calls/:id/spoken` with `{turn_id, text, was_interrupted}`: report what was
   actually spoken after each assistant turn, so an interrupted turn is stored as only the
   words the caller heard.
4. `POST /v1/calls/:id/transfer-result` with `connected` or `failed`: the answer to a
   `transfer` action. A failure moves the session to callback capture.
5. `POST /v1/calls/:id/end` with an end reason: finalizes the call. Safe to repeat.

A text-level robot caller already drives these routes in this order, with a scripted model
and no audio: `pnpm voice:loop` (`docs/runbooks/voice_loop.md`, which also says what that proves
and what it does not). Its client and its latency recorder are meant to be reused by the
transport adapter when one is written. Before writing that adapter read the section "What a
transport must do today" there: never abandon a turn's stream except to abandon the call; on a
barge-in stop the audio locally, report the prefix heard and keep reading to `turn_end`; report
every turn before the next input and before `/end`; and the table of every refusal code.

Rules the transport must respect: one brain process only (sessions are in memory); a
brain restart loses live sessions; input for a call the brain no longer holds returns 404;
if the brain is unreachable the transport itself must fail over (section 7). The speech
recognition confidence, when the vendor provides it, goes in `confidence` (0 to 1); below
the configured threshold the session asks the caller to press 1 or 2.

## 5. The ten scripted call scenarios

From ADR 0001. Each is to be scripted in advance with expected end state, run on each
candidate from a real mobile phone, half with recorded job-site noise:

1. Greeting (AI disclosure heard, business name correct).
2. Interruption mid-sentence (barge-in).
3. Long pause.
4. Address with a correction.
5. Phone number read-back.
6. Product price (from the catalog; no price spoken that the catalog does not hold).
7. Emergency phrase (fixed script spoken without the model, urgent task raised).
8. Transfer (to a real configured target, and the failure path).
9. Silence (re-prompts, then polite close).
10. Hang-up mid-booking.

The existing fixtures under `tests/e2e/fixtures/` (for example `barge_in`,
`address_correction`, `product_price_from_catalog`, `emergency_language`,
`transfer_success`, `transfer_failed`, `silence_then_close`, `hangup_mid_details`) already
describe end states in simulation and are the starting point for the expected results; the
real scripts are not written.

## 6. What will be measured, and the proposed pass bar

Measured (ADR 0001): response delay p50 and p95, barge-in stop time, false interruptions,
talk-over, word errors on names, street names and digits, task completion. The brain also
reports its own per-turn timings in `turn_end` (`first_sentence_ms`, model first token,
tool time, total), which exclude speech and network.

Proposed pass bar for AC-2 (from the ADR, to be confirmed against the first measurements,
not yet a requirement): p95 response under 1.5 seconds, and assistant audio stops within
0.5 seconds of barge-in.

How `pnpm voice:loop` reads these at the text layer (decided 2026-11-21): "under" is strict, so
a p95 equal to the limit does not pass; a bar is judged on at least 20 samples (below that a
nearest-rank p95 is only the largest sample); and the 0.5 seconds for audio to stop is not
measured there at all. Its two barge-in measures are different quantities that borrow the same
number as a default limit: `barge_in_report_idle_p95_ms` (the round trip of an interrupted
report when nothing is streaming) and `barge_in_mid_stream_wait_p95_ms` (a report sent
mid-stream until the cut turn ends; reported, and not judged until the brain's interrupted-turn
fix lands, because until then it is the rest of the model's turn). With a scripted model no
latency bar is judged at all.

**What a harness run costs a staging brain.** Each run makes real, stored calls: seven scripts
times the passes, 70 for the documented `--repeat 10`. Ten of them send no caller id and count
against `limits.max_withheld_calls_per_day` (50 by default, rolling 24 hours); sixty carry a
fictional number each (`+1` area code `555-01xx`) and count against `limits.max_calls_per_day`
(500) and, once each, `limits.max_calls_per_number_per_day` (20). So five runs in 24 hours use
up the whole allowance of callers who withhold their number, and a real caller who does is then
answered by the call-limit path (callback capture, no model) until the window moves on; a call
that crosses a limit also raises the owner's spend-cap alert (D-030). The command prints its
plan first and refuses a plan with more withheld calls than `--withheld-limit` (default 50; set
it to what the staging brain really allows), but it cannot see calls made earlier that day. If
a limit is reached the report fails under the name `brain_call_limit_reached`. Agree the run
with whoever else uses the staging brain that day, and never point it at production. The table
of limits and counts is in `docs/runbooks/voice_loop.md`, "Calls, caller ids and the brain's
daily limits".

Also required to pass Phase 1 (spec, "1b" column): a customer completes a staging call
through the intended telephony path (AC-1); the construction and product flows repeat by
phone (AC-3, AC-4); negotiation limits hold (AC-5); confirmation precedes saving (AC-6); a
real transfer and the callback fallback work (AC-7); speech and carrier failure fall back
with no lost lead (AC-8); CRM record, consent, transcript and audit are correct (AC-9);
no public caller reaches admin functions (AC-11, penetration repeat). Verification is done
by someone who did not write the code, with exact commands and exit status (rulebook).

## 7. Carrier fallback configuration

Set at the carrier, so it works when the brain, the transport or a speech vendor is down:

- Inbound failover on the staging number: if the transport or brain is unreachable or
  does not answer, route the call to carrier voicemail, or to the owner's line (the number
  decided in Q-12). Which is possible depends on the carrier; confirm in its documentation
  and test it by taking the brain down on purpose.
- The brain's own failure behaviour (`docs/architecture.md`, failure policy) covers model,
  tool and database failures; it does not cover the transport or carrier being down.
- Existing-cell-number findings that matter before any use with the client's number
  (ADR 0001, Q-13 and Q-14): forward-on-no-answer adds the carrier's ring delay and may
  displace carrier voicemail; forward-all prevents transferring back to the same cell
  number; caller ID may not survive forwarding on every carrier and must be tested on the
  client's carrier. None of that is part of staging, which uses a new number.

## 8. Rollback

Staging uses a new number, so the client's number is not touched. If it is ever pointed
at (only with Bobby's and the client's approval):

1. On the client's handset, cancel call forwarding using the carrier's cancellation
   procedure for that carrier (the ADR describes forwarding as reversible from the
   handset in seconds; the exact key sequence or menu is carrier-specific and not
   recorded here).
2. Place a test call to the client's number from another phone and confirm it rings the
   handset normally.
3. Disable or release the staging number at the carrier, remove the transport's access
   to the brain (rotate `BRAIN_API_TOKEN`, see `docs/runbooks/operations.md` section 8),
   and stop the brain process.
4. Review staging data in the inspection UI and delete personal data per
   `docs/runbooks/operations.md` section 4.

## 9. Evidence to record

For every staged call: scenario number, candidate, date, the call id from the brain, the
recording reference, measured values, the fixture end-state assertion result, and who
verified it. A claim that a staging scenario "works" is made only with that evidence and
only for the layer observed; `docs/limitations.md` is where it is recorded.
