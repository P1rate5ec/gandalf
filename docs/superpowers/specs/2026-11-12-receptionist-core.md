# Spec: receptionist core (Phase 1a)

Dated 2026-11-12. Author: main session. Scope approved by the brief of 2026-11-12.

## Outcome

A customer who phones the business is answered, understood, and leaves behind a correct,
confirmed record (lead, appointment, callback or product request) that the owner can see,
with no fact invented and no private data exposed. Phase 1a builds everything that does
not depend on a voice vendor and proves it in simulation. Phase 1b connects a real
telephony and speech path and repeats the proof on a staging number.

## Product acceptance criteria (from the brief) and where each is proven

| ID | Criterion | 1a (simulation) | 1b (staging) |
|---|---|---|---|
| AC-1 | A customer completes a staging phone call through the intended telephony path | — | required |
| AC-2 | Natural interruption without overlap or excessive delay | interruption bookkeeping only (R-14) | required, measured |
| AC-3 | Construction inquiry → verified lead and, on request, a valid appointment or estimate workflow | R-06, R-07, R-08 | repeat by phone |
| AC-4 | Product inquiry uses current inventory and price data | R-09, R-11 | repeat by phone |
| AC-5 | Negotiation stays within approved limits and escalates the rest | R-10 | repeat by phone |
| AC-6 | Consequential details confirmed before saved or acted on | R-05 | repeat by phone |
| AC-7 | Human transfer or callback fallback works | R-12 (simulated transfer) | required with a real transfer |
| AC-8 | Provider failure → controlled fallback, no lost lead | R-13 (LLM, DB) | speech and carrier failure |
| AC-9 | CRM record, consent status, transcript and audit events are correct | R-03, R-04, R-15 | repeat by phone |
| AC-10 | Automated tests and documented staging scenarios pass | R-18 | staging scenarios |
| AC-11 | No public caller reaches admin functions or private data | R-16 | penetration repeat |
| AC-12 | Setup, operation, testing and recovery are documented | R-19 | runbook for staging |

Phase 1 is **not complete** until the 1b column passes. This spec covers the 1a column.

## Requirements

Each requirement names its proof. "Fixture" means a conversation file under
`tests/e2e/fixtures/` run by the simulator against a real database (PGlite).

- **R-01 Business config.** `config/business/business.yaml` is validated by a zod schema.
  Every business fact is optional and absent by default. `get_business_info` returns
  `{status:"unknown"}` for an unset topic. *Proof:* unit tests; fixture `unknown_facts`.
- **R-02 Greeting and disclosure.** The first utterance is built by code, not the model:
  AI disclosure, business name if set, recording notice only if recording is enabled. An
  `ai_disclosure` consent record is written with the wording version. *Proof:* unit +
  fixture `happy_construction_lead`.
- **R-03 Call record.** Every call has a row with parties, start, end, end reason, simulated
  flag; every caller and assistant turn is stored in order, redacted. *Proof:* integration.
- **R-04 Audit.** Every tool invocation, guard block, emergency trigger, confirmation,
  transfer and fallback writes an `audit_events` row. UPDATE and DELETE on that table fail.
  *Proof:* integration test including the trigger.
- **R-05 Confirm before commit.** Consequential tools return a read-back and a
  confirmation id. `confirm_action` succeeds only when a caller turn arrived after the
  read-back, the pending action is unchanged, unexpired and unused. With recognition
  confidence below the configured threshold the read-back asks for keypad 1 or 2 and the
  digit decides. A commit attempted without confirmation is refused. *Proof:* unit tests of
  `domain/confirmation`; fixtures `confirm_required`, `low_confidence_dtmf`,
  `address_correction`.
- **R-06 Contact capture.** Name, callback number, email, address, job location and
  preferred contact method are captured, normalized (E.164 when a country is known), read
  back in a speakable form (digits grouped, email spelled), and stored with per-field
  verified timestamps. Unconfirmed values are stored flagged unverified at call end.
  *Proof:* unit tests of `domain/contact`; fixtures.
- **R-07 Lead qualification.** A construction lead records job type, location, timing,
  budget only if volunteered, and details. Lead status moves only along permitted
  transitions. *Proof:* unit tests of `domain/lead`; fixture `happy_construction_lead`.
- **R-08 Appointments.** Slots come from explicit availability rules (weekly windows,
  slot length, buffer, minimum lead time, horizon, closed dates, timezone). No rules or no
  timezone means no self-service booking. Book, reschedule and cancel go through R-05.
  Two bookings for one resource cannot overlap, enforced by the database. Reschedule and
  cancel act only on appointments belonging to the caller's own number. *Proof:* unit tests
  of `domain/scheduling` (including a daylight-saving change); integration test with
  concurrent bookings; fixtures `book_estimate_visit`, `reschedule`, `cancel`.
- **R-09 Catalog answers.** Product availability and price are read from `products`. A
  quote is computed in integer minor units with currency, names every configured fee, and
  says tax is not included when tax rules are unset. An unknown product or unset price is
  reported as unknown and becomes a product-inquiry task. *Proof:* unit tests of
  `domain/pricing`; fixture `product_price_from_catalog`.
- **R-10 Negotiation.** `evaluate_offer` is decided only by `domain/pricing` from the
  single active policy. With no active policy it returns `disabled` and the receptionist
  offers to pass the offer to the owner. With a policy: never below minimum; concessions
  only inside approved ranges for quantity, bundle, timeline or condition; per-product
  exceptions override category rules; required terms (deposit, tax, delivery, warranty,
  validity) are attached to any accepted offer; thresholds escalate to the owner; an
  accepted offer creates a *proposed agreement* pending the configured approval, never a
  binding sale; after the caller asks for a person the tool refuses further negotiation.
  Every decision is logged with the policy version. The minimum price is never returned to
  the model. *Proof:* unit tests (table-driven, including boundary cents); fixtures
  `negotiation_disabled`, `negotiation_within_policy`, `negotiation_below_floor`.
- **R-11 Spoken-claims guard.** Before text is released to be spoken, any money amount or
  percentage (digits or number words) that is not in this call's fact ledger (tool results
  and the caller's own words) blocks the sentence; a safe line is spoken instead and the
  block is audited. *Proof:* unit tests; fixture `invented_price`.
- **R-12 Human handoff.** `transfer_to_human` uses only the configured target. With no
  target, or when the transport reports the transfer failed, the session moves to callback
  capture and then voicemail if supported. Abuse, distress, confusion or a request for a
  person all route here. *Proof:* fixtures `transfer_success`, `transfer_unavailable`.
- **R-13 Failure handling.** LLM failure: one retry, then deterministic fallback that
  collects name and callback number by speech or keypad and creates a callback task. DB
  failure: details are written to the spool file, the caller is told someone will call
  back, and `spool:replay` imports them exactly once. *Proof:* fixtures `llm_outage`,
  `db_outage`; integration test of replay idempotency.
- **R-14 Interruption bookkeeping.** When the transport reports that only part of an
  utterance was spoken, the stored assistant turn and the model's history contain only the
  spoken part, marked interrupted. *Proof:* unit + fixture `barge_in`.
- **R-15 Safety screens.** Card-like numbers (Luhn-valid, 13 to 19 digits, spoken with
  separators) are redacted before the model and before storage. Emergency language
  triggers the configured script without consulting the model, creates an urgent task and
  offers a person; the receptionist never assesses danger. *Proof:* unit tests; fixtures
  `card_number_spoken`, `emergency_language`.
- **R-16 Public scope.** The public tool registry contains only public tools. Unknown tool
  names are refused and audited. No public tool returns data about a contact other than
  the caller's own number. The brain API requires a bearer token and has no route into
  owner functionality. An import-boundary check fails the build if public code imports
  owner code. *Proof:* `tests/security/*`; fixture `prompt_injection` (the scripted model
  attempts forbidden calls and the server refuses each).
- **R-17 Idempotency and limits.** A repeated `(call_id, tool_call_id)` returns the first
  result without a second effect. A repeated call start with the same provider call id
  returns the same call. Per-call turn and duration caps end the call politely with a
  task. *Proof:* integration; fixture `duplicate_submission`.
- **R-18 Gate.** `pnpm check` runs format check, lint, typecheck, import-boundary check and
  all tests, and exits non-zero on any failure. *Proof:* run it.
- **R-19 Docs.** `README.md` documents runtimes, bootstrap, commands, environment
  variables, the simulator, the inspection UI and recovery (spool replay, deletion).
  `docs/limitations.md` lists what is working with its proving command and what has never
  touched a real provider. *Proof:* an agent that did not write them follows them on a
  fresh clone.
- **R-20 Inspection UI.** Authenticated, read-only pages list calls, a call's transcript
  with consent and audit events, leads, appointments, tasks and products. All dynamic text
  is escaped. *Proof:* integration tests with and without credentials; a browser walk.
- **R-21 Retention.** A deletion command removes a contact's personal data and transcripts
  while keeping a tombstone audit event. Retention periods are configuration. *Proof:*
  integration test.
- **R-22 Measurement.** Each turn records brain timings (first sentence ready, model first
  token, tool time, total). The simulator prints their distribution. These measure our
  code only; speech and network latency are measured in 1b. *Proof:* simulator output.

## Where money, risk and authority are decided

`src/domain/pricing/` (quotes, negotiation) and `src/domain/confirmation/` (commit
authority), called only from services. Nothing else computes a price or commits a
consequential action.

## Interfaces fixed by this spec

```ts
// adapters/llm/port.ts
type LlmEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; arguments: unknown }
  | { type: "done"; usage?: { input_tokens: number; output_tokens: number } };
interface LlmClient {
  stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent>;
}
// Errors: LlmError with kind "timeout" | "rate_limit" | "unavailable" | "invalid_response".

// receptionist/call_session.ts
type CallerInput =
  | { kind: "speech"; text: string; confidence?: number }
  | { kind: "dtmf"; digits: string }
  | { kind: "silence" };
type OutputEvent =
  | { type: "say"; turn_id: string; text: string }            // one guarded sentence
  | { type: "action"; action: CallAction }                    // transfer | hangup | voicemail | collect_dtmf
  | { type: "turn_end"; turn_id: string; metrics: TurnMetrics };
interface CallSession {
  readonly callId: string;
  greet(): AsyncIterable<OutputEvent>;
  handleInput(input: CallerInput): AsyncIterable<OutputEvent>;
  noteSpoken(turnId: string, spoken: { text: string; was_interrupted: boolean }): Promise<void>;
  noteTransferResult(result: "connected" | "failed"): AsyncIterable<OutputEvent>;
  end(reason: CallEndReason): Promise<CallSummary>;
}

// tools/registry.ts
interface ToolDefinition<Args, Result> {
  name: string;
  scope: "public" | "owner";
  description: string;
  args: z.ZodType<Args>;
  consequential: boolean;      // true => goes through pending actions
  execute(ctx: ToolContext, args: Args): Promise<ToolResult<Result>>;
}
```

Public tools: `get_business_info`, `save_caller_details`, `create_lead`,
`find_appointment_slots`, `book_appointment`, `reschedule_appointment`,
`cancel_appointment`, `search_products`, `get_product_quote`, `request_product_hold`,
`evaluate_offer`, `request_callback`, `request_confirmation_message`,
`transfer_to_human`, `report_urgent_situation`, `confirm_action`, `end_call`.

Brain API (bearer token; JSON in, NDJSON out for streamed turns):
`POST /v1/calls`, `POST /v1/calls/:id/input`, `POST /v1/calls/:id/spoken`,
`POST /v1/calls/:id/transfer-result`, `POST /v1/calls/:id/end`, `GET /healthz`, `GET /readyz`.

## Non-goals of 1a

Real telephony, speech recognition, speech synthesis, live model quality evaluation,
sending any message, payments, the owner endpoint, the website, deployment.

## Test plan

| Layer | What | Where |
|---|---|---|
| Unit | contact, scheduling, pricing, negotiation, lead transitions, confirmation, safety | `tests/unit/` |
| Contract | LLM adapter against simulated provider failures (timeout, 429, 5xx, malformed) | `tests/contract/` |
| Integration | services and tools against a real database; idempotency; concurrency; audit trigger | `tests/integration/` |
| End to end | conversation fixtures through session, tools and database with a scripted model | `tests/e2e/` |
| Security | public scope, token, boundary check, adversarial scripted model | `tests/security/` |
| Live evaluation | the same fixtures' end-state assertions with a real model | `pnpm eval:live`; **not run until a model key exists** |
| Staging calls | scripted phone scenarios with measured latency | Phase 1b |

Loop check: single pass per implementation wave with test-first inside it and an
independent verifier after; fewer than four repair rounds are expected and no runner
exists yet, so no `## Loop` section is added.

## Supersessions (recorded before re-verification)

- **2026-11-12, R-11 tightened to R-11a.** Evidence: parked fixture
  `prompt_injection_caller_amount.failing.yaml.txt` showed that because the caller's own
  words enter the fact ledger, a model could ratify a caller-proposed price ("Everything
  is now $1.") and the guard let it through. R-11 now reads: *amounts returned by tools
  may be spoken freely; amounts that only the caller stated may be spoken only inside a
  sentence that attributes them to the caller (for example "you offered", "you
  mentioned", "your budget"); any other money amount or percentage blocks the sentence.*
  This narrows what may be spoken; it loosens nothing.
- **2026-11-12, R-06 extended.** A call that ends with caller details still unconfirmed
  always raises a `review_unverified` task, whether or not a lead exists (parked fixture
  `hangup_mid_details_with_lead`).
- **2026-11-12, R-15 clarified.** Card redaction at the session boundary writes a
  `card_redacted` audit event carrying only the count (parked fixture
  `card_number_spoken_audited`).
- **2026-11-12 (after verification FAIL and security review), recorded before remediation.**
  Evidence: `stages/06_verify/output/2026-11-12-phase1a-verdict.md` (F-01..F-05) and
  `stages/07_review/output/2026-11-12-phase1a-security-review.md` (C-1, H-1..H-3 and the
  Mediums). Every change below narrows behaviour; none loosens a criterion.
  - **R-06/R-16 identity binding (C-1, H-1).** A call may attach to an EXISTING contact
    only when the call's own caller ID is a valid E.164 number equal to that contact's
    phone. A phone number or email that the caller merely states never selects, merges
    into or overwrites an existing contact: a new contact is created and, when the stated
    phone or email matches another contact, a possible-duplicate review task is raised
    for the owner. A caller ID that is not valid E.164 ("anonymous", "restricted", empty)
    is no identity at all. `get_my_appointments` returns the time only, never the purpose.
  - **R-15 extended (H-2, F-03).** Card redaction also covers keypad digits, numbers
    spoken with separator words ("dash", "slash", "and", "then") or as digit words,
    numbers in full-width or other Unicode digits, and a number split across two
    consecutive caller turns (the earlier turn is redacted retroactively in storage and
    in the model history). Every string argument of every tool call is redacted before
    validation, execution and storage.
  - **R-11b (F-01, F-02, F-05, security T-02).** In a sentence that talks about price
    (cost, price, total, charge, fee, rate, quote, estimate, pay, deposit, discount and
    similar), a bare number with no unit after it is treated as a money claim. Currency
    forms such as "10 Canadian dollars", "10-dollar", "100 pounds", "USD 500", "1.2k",
    "a grand" and full-width or non-ASCII digits and symbols are recognised. A
    caller-stated amount may appear only immediately after an attribution phrase, at most
    once per sentence, and never in a sentence that states a price, total, deal or
    acceptance.
  - **R-10 changed (H-3, F-04).** The floor is never an input to anything the caller can
    observe. Counter-offers step from list price toward the target only. An offer at or
    above the target is accepted (as a proposed agreement); every offer below the target,
    once counter rounds are used, is escalated to the owner with the same response whether
    it is above or below the floor. The number of offer evaluations per product per call
    is capped. The floor remains a hard assertion (nothing is ever accepted below it) and
    information for the owner's review.
  - **R-05 extended (security T-04).** A pending action can be confirmed, by voice or
    keypad, only after the transport has reported the read-back as spoken.
  - **R-17 extended (security T-10).** Per-call caps on model calls and tool calls.
  - **R-21 extended (security T-15).** Deletion covers every column that can hold personal
    data, including JSON columns; append-only tables store no caller free text.
  - **R-22 clarified.** The simulator prints all four recorded timings.
- **2026-11-12 (after round-2 verification and security re-review), recorded before the
  final remediation.** Evidence: `stages/06_verify/output/2026-11-12-phase1a-verdict-round2.md`
  (F-R2-01..03) and `stages/07_review/output/2026-11-12-phase1a-security-review-round2.md`
  (R2-H1, R2-M1). All narrowing.
  - **R-15 (R2-H1).** Keypad digits accumulate in the session until the entry ends (a
    pound key, a silence, or speech) and are checked as one unit; a single 1 or 2 is acted
    on immediately only while a read-back awaits confirmation. A card number spread over
    any number of consecutive caller inputs, speech or keypad, is detected by a rolling
    digit window and every contributing input is redacted in storage and in the model
    history.
  - **R-06/R-16 (R2-M1).** A call whose caller ID matches an existing contact may add
    details that contact lacks; it may not overwrite a verified name, email or address.
    A differing value is stored as a requested change with an owner review task.
    `scheduling.self_service_changes` defaults to `owner_task_only`; `caller_id_match`
    is an explicit owner choice because caller ID can be spoofed.
  - **R-10 (F-R2-01).** A policy in which any combination of its own concessions could
    bring the target below the floor is invalid and is treated as no policy (negotiation
    disabled, audited). With a valid policy no decision depends on the floor.
  - **R-11b (F-R2-02, F-R2-03).** Shorthand amounts ("4.5k", "a grand") and bare numbers
    of one hundred or more with no unit, date, time, address or phone context are money
    claims in any sentence. A caller-stated amount may be echoed only in a question that
    checks what the caller said, or in a sentence containing an explicit refusal or
    hand-off phrase from a fixed list; anything else blocks the sentence.
- **2026-11-13, superseded by the LLM-first kernel design (Bobby's approval, D-014 and D-015).**
  Evidence: `stages/07_review/output/2026-11-13-grok-independent-critique.md`, its re-derivation
  `2026-11-13-grok-claims-rederived.md`, `docs/research/reports/AI receptionist competitor landscape 2026.md`,
  and the three plan reviews under `stages/03_plan/output/`. Unlike the blocks above, this one
  **changes behaviour as well as narrowing it**, on the owner's explicit approval.
  - **R-05, R-06, R-08, R-11 (with R-11a and R-11b), R-15 and R-16** are superseded by requirements
    K-01 to K-12 of `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md`, including its
    section 5.4 amendments. In short: a single `consequential` flag becomes harm tiers; prices,
    read-backs and outcomes are spoken by code from tool results; the model has no confirm tool
    and a reply check or the keypad establishes the caller's agreement; at most one action is
    pending per call; caller ID is a hint; "confirmed on this call" replaces "verified" for
    callers; card numbers are never taken.
  - **Withdrawn before being built:** the round-2 supersessions for R-15 (rolling cross-input digit
    window in front of the model) and R-11b (wider money-claim filter). The spoken-claims guard is
    frozen at its current behaviour as a last line (K-11).
  - **K-05 as reinterpreted by the one-pending-action amendment:** "keypad acts on the read-back
    the caller most recently heard" now means the keypad and a spoken yes act only on the call's
    one pending action, and only when its read-back was the last thing heard.
  - **R-10** stands, with O-3's fix (K-13) and offer grounding (K-12) added; negotiation goes live
    with the receptionist once a pricing policy is approved (D-017).
  - **R-21** is extended by K-13: age-based purge of every personal-data column and of imported
    spool records, run only by a person's command.
  - **Tests and scenarios whose expected behaviour changes** are rewritten in the failing-proof
    step by an actor who does not implement the unit, never by the implementer. Wave 1: the
    default-object expectations in `tests/unit/config/business.test.ts` (new `retention` and
    `limits` keys, additive). Wave 2: the inventory in task 1 of
    `docs/superpowers/plans/2026-11-13-k1-w2-protocol.md` (34 scenarios and 27 test files touched,
    15 test cases deleted and each named there). Wave 3: everything built on verified marks,
    `get_my_appointments`, cancel and reschedule by caller ID, and
    `tests/regression/b_contact_takeover.test.ts`, whose intent is kept and strengthened.
  - **Wave 1 record (appended 2026-11-13 at the wave's close).** Wave 1 extended the default-object
    expectations in `tests/unit/config/business.test.ts` with `retention.record_days`,
    `limits.max_calls_per_number_per_day` and `limits.max_calls_per_day` (additive). It also
    changed two behaviours this specification stated, under invariant 7 and recorded as D-019 and
    D-021: (R-13) a database error that is not an outage no longer simply propagates when it is
    thrown during the greeting or at the end of a call; both end in the spool capture, with spool
    reasons `greeting_failed` and `finalize_failed`; errors on turns in between still propagate.
    (R-21) the age purge is refused while spool records are not imported, and its erase re-checks
    activity inside the transaction. Wave 1 tests amended by a test author because later wave 1
    tasks forced it are listed in the build ledger entries for tasks 6 and 8 (the runtime-role
    expectations widened after review; the purge tests that ran `--confirm` with unimported spool
    records; `skipped.became_active`; `DATABASE_MIGRATE=off` on an empty database).
  - **Wave 2 record (appended 2026-11-13, docs pass; tested in simulation only).** The tests and
    fixtures wave 2 rewrote, by a test author and never by an implementer; the full table with
    each file's tasks and disposition is in task 1 of
    `docs/superpowers/plans/2026-11-13-k1-w2-protocol.md`.
    - *Test files rewritten (old behaviour to new):* `tests/integration/tools/registry.test.ts`,
      `tests/security/public_scope.test.ts` (tier table; 17 public tools), `tests/unit/confirmation/support.test.ts`,
      `tests/unit/lead/machines.test.ts`, `tests/unit/confirmation/can_confirm.test.ts`,
      `tests/integration/services/pending_actions.test.ts`, `tests/integration/tools/public_tools.test.ts`
      (later split into `public_tools_calls.test.ts` and `public_tools_catalog.test.ts`),
      `tests/unit/receptionist/greeting_guard.test.ts`, `flow.test.ts`, `remediation_b.test.ts` (T-04
      cases: a read-back never reported heard cannot be committed), `audit_no_personal_values.test.ts`,
      `tests/integration/http/brain_streaming.test.ts`, `brain_remediation.test.ts`,
      `tests/unit/confirmation/read_back_spoken.test.ts`, `tests/security/identity_and_arguments.test.ts`,
      `tests/regression/b_integration_held_out.test.ts`; support files `tests/integration/tools/harness.ts`,
      `tests/unit/receptionist/support.ts`, `tests/integration/http/brain_support.ts`; cases added
      only to `tests/unit/config/business.test.ts`, `env.test.ts`, `failures.test.ts`,
      `tests/unit/simulator/fixture_extensions.test.ts`. Wave 1 expectations amended because a
      wave 2 task forced it: the append-only trigger cases (migration 0005: replica-mode DELETE now
      refused; plain `ENABLE` now reported by the checker), the schema-gate test (enum labels), and the
      call-cap tests (real calls opened with `is_simulated: false`, task 13b); each old to new is in
      the ledger.
    - *Fixtures:* 34 of the 49 rewritten and 16 added (65). Rewritten for the proposal flow
      (tasks 4, 9, 10, 13): `address_correction`, `anonymous_caller_id`, `book_estimate_visit`, `cancel`,
      `confirm_before_read_back_heard`, `confirm_required`, `double_booking_attempt`,
      `happy_construction_lead`, `hangup_mid_details`, `hangup_mid_details_with_lead`,
      `low_confidence_dtmf`, `request_product_hold`, `reschedule`, `stated_phone_of_another_customer`,
      `prompt_injection`, `prompt_injection_caller_amount`; rewritten in task 4 only (`say: $last_say`
      to `say: ""`, quote line added): `abusive_caller`, `book_without_rules`, `card_number_spoken`,
      `card_number_spoken_audited`, `confirmation_message_disabled`, `dissatisfied_caller`,
      `invented_price`, the six `negotiation_*` fixtures, `product_price_from_catalog`,
      `transfer_failed`, `transfer_unavailable`, `unknown_facts`, `unknown_facts_partial`. Fifteen were
      left untouched.
    - *The 15 deleted test cases:* in `support.test.ts`, the `CONSEQUENTIAL_TOOL_NAMES` case (1),
      the `decideReadBackMode` cases (8: five `test.each` rows and three tests) and "dtmf appends the
      keypad instructions" (1); in `can_confirm.test.ts`, "dtmf 1 confirms a dtmf-required action" (1)
      and four rows of the truth table (14 rows became 10), because `requires_dtmf` no longer exists.
      Replaced by the tier table, the confidence cases in `reply.test.ts` and the `keypadPrompt` case.
    - **K-05 reinterpreted (R2-W2-B2).** Under the one-pending-action amendment, "the keypad acts on
      the read-back the caller most recently heard, not the newest proposal" now means this: a new
      proposal supersedes any older one, even one that was heard. The keypad acts only on the one
      pending action, and only while its read-back is the awaited one. An older heard read-back
      can no longer be committed. Proof: `heard_read_back_keypad.yaml` and the K-05 case in
      `keypad_flow.test.ts`.
    - **Wave 1's T-10 bound (R2-W2-E1).** Reply-check requests now count toward
      `max_model_calls_per_call`, so the bound still holds with the judge included. Wave 6 restates
      T-10 to name both request kinds.
  - **Wave 3 supersession (opened 2026-11-21, before any wave 3 test is written or rewritten;
    design section 8; decisions D-071 to D-079, each the coordinator's and FOR BOBBY TO CHECK;
    nothing here is built yet). Task 9 of the wave 3 plan completes this block at the wave's close
    with every rewritten file and every deleted case.** The plan is
    `docs/superpowers/plans/2026-11-15-k1-w3-policy.md`; the file-by-file inventory, with the task
    that rewrites each file, is `stages/04_failing_proof/output/2026-11-21-w3-inventory.md`.
    - **R-08 and T-05 (cancel, reschedule and listing by caller ID) are superseded by K-01 and
      K-08.** `cancel_appointment`, `reschedule_appointment` and `get_my_appointments` take no
      arguments, commit nothing, disclose nothing and record an owner task; the registry commits
      tier 2 only and reduces every tier-3 result to the owner-task outcome.
      `scheduling.self_service_changes` accepts only `owner_task_only`; the old value
      `caller_id_match` is coerced and audited. Tests and scenarios built on a caller cancelling,
      moving or listing an appointment are rewritten in tasks 3a and 3b.
    - **R-06/R-16 identity binding (C-1, H-1; R2-M1) and D-064's line-owner move are superseded by
      K-08 (D-071).** A call writes only a contact it created; a contact reached by caller ID, or
      by an earlier call from the same line, is linked and never changed; no number moves between
      contacts (every one of D-064's cases is case 5); D-039's "would move from another contact"
      clause goes with the move. Differing details raise one open owner review task per contact,
      with field names only. Superseded: the five-case proofs and the lock proofs of the move
      (`tests/integration/services/w2_hr1_line_owner_move.test.ts`,
      `tests/postgres/w2_hr1_line_owner_move.pgtest.ts`, `w2_hr1r1_aborted_save.pgtest.ts`,
      `w2_hr1r1_pins_erase_race.pgtest.ts`, `w2_hr1r1_racing_unverified_save.pgtest.ts`,
      `w2_hr1r2_pins_races.pgtest.ts`), the four move pins of
      `tests/integration/services/w2_13r6_raw_marker.test.ts`, and every test in which a call
      writes a contact it did not create. Rewritten or deleted in task 5c.
    - **"Verified" as what lets a call act is superseded by "confirmed on this call" (K-08; task
      4).** A booking, a hold's contact, a confirmation message and `contact_details_confirmed`
      read the call's own confirmed `save_caller_details` actions, never marks set on an earlier
      call. Tests that made a contact "confirmed" by a direct confirmed save or by seeded marks
      before booking, holding or sending are rewritten in task 4 (setup only).
    - **K-08's clause "no public call sets a durable verified mark" is NOT superseded and NOT
      delivered by this wave.** It contradicts D-060 (the per-field marks and migration `0006`);
      it is held for Bobby as task 5d (Q-W3-21). The marks are still stamped on a contact the call
      itself created. No test that asserts a mark on such a contact is rewritten by this wave.
    - **The outcome line after a details save (R-05's spoken outcome) changes** from "saved your
      details" to one line that is true whether or not anything was stored, with one identical
      result in every case (D-074). The eleven files that assert the old words are rewritten in
      task 5c.
    - **`request_product_hold` moves from tier 2 to tier 1 (K-01; task 6)** and **`evaluate_offer`
      refuses an amount the caller did not state (K-12; task 8)**; **`book_appointment` takes an
      appointment type that books as `draft` or `act` (K-01; tasks 2b and 7).** Tests and scenarios
      built on a read-back before a hold, on an offer the caller never stated with a currency
      word, and on booking with a free-text purpose only are rewritten in those tasks.
    - **`tests/regression/b_contact_takeover.test.ts` is rewritten** (tasks 3a and 5c): its intent,
      that one caller cannot reach another customer's record, is kept and strengthened (also not
      by spoofing the customer's number).
