# Follow-up engine and job record: what the 30 automation functions hang on

Dated 2026-11-15. Written on the council's direction (D-050, step 3 of
`docs/council/2026-11-15-direction/README.md`). **Status: a specification draft, not approved.**
Nothing here is built, switched on or scheduled. Where it recommends something that is Bobby's to
decide, it says so and the safe default stands until he does.

The 30 functions themselves are data in `src/domain/automations/registry.ts`, counted and checked
by `tests/unit/automations/registry.test.ts`. That registry is the checkable source for each
function's trigger, fields, consent, stops, caps, switch, dry run and proving scenario. This
document specifies the three things the registry shows most functions waiting for: the job
record, the "quote sent" event, and the follow-up engine.

## 1. The job record

**Why.** Twelve of the 30 read a job and its completion: 3, 9, 20, 28 (reviews), 15 (referral),
22 (check-in and maintenance), 23 (anniversary), 18 (status updates), and the campaigns 5, 7, 29
and 25, whose audience is past customers with a finished job. The registry lists `jobs.id` as
missing for exactly these. No table exists. The nearest facts today are a lead's `won` status
(owner-only), `job_sites` (an address per contact) and `appointments.status = 'completed'`, which
is a finished visit, not a finished job.

**Entity.** One new table, `jobs`, and one append-only table, `job_events`.

| Field | Meaning |
|---|---|
| `jobs.id`, `contact_id`, `lead_id` (nullable), `job_site_id` (nullable) | Whose job, from which lead, where |
| `jobs.service_id` | A key of the configured service list (Q-02); nullable until that list exists |
| `jobs.status` | `scheduled`, `in_progress`, `completed`, `cancelled` |
| `jobs.started_at`, `completed_at`, `cancelled_at` | Set by the action that enters the status, in UTC |
| `jobs.completed_by` | The actor who marked it complete (always the owner, see below) |
| `job_events.job_id`, `kind`, `at`, `recorded_by` | `arrival`, `milestone`, `delay`, `note`; the source of function 18 |

**States.** `scheduled` to `in_progress` to `completed`; `scheduled` or `in_progress` to
`cancelled`. `completed` and `cancelled` are final; an owner correction is a separate, audited
edge to be settled when this is reviewed. The status machine lives with the other machines
(`src/domain/lead/machines.ts` pattern), with owner-only edges.

**Who creates a job.** The owner, from a lead (typically when it is `won`) or directly. Whether a
lead moving to `won` creates the job automatically is for Bobby (proposed question).

**"Mark complete" and who performs it.** Only the owner, through an owner tool (`mark_job_complete`)
on the owner's side of the registry (invariant 1). The receptionist and the model never mark a
job complete, and code never infers it from dates or visits, exactly as a no-show is never
inferred (Q-36). The action writes `jobs.status`, `completed_at`, `completed_by` and an audit event
in one transaction. Every completion-triggered function reads `completed_at`; none reads the
model's words.

**Which phase builds it: recommend phase 3** (for Bobby to confirm; `CONTEXT.md` records it as
undecided). Reasons: "mark complete" is an owner action and phase 3 is where the owner first gets
a surface to act from (the tool server and approvals inbox the council chose); every 4a function
that needs it comes after phase 3; and the design's phase 6 (back office) is too late, since 4a
reviews and 18 would wait behind the website. The table, the machine and the service can be
specified and proven in simulation earlier; only the owner's real use needs phase 3.

## 2. The "quote or estimate sent" event

Functions 8 (estimate day 2, 5, 10), 27 (product quote) and 12 (hold about to lapse) start from a
moment the system does not record today.

- **Construction estimate (8).** Today the only possible trace is the audit row written when a
  lead enters `quoted` (`lead_status_changed`, `data.to = 'quoted'`), an edge only the owner may
  take, and nothing in the code takes it. **Specified:** an owner tool `record_quote_sent`
  (phase 3) moves the lead to `quoted` and writes a quote-sent event with its time, channel and,
  when stated, the amount in integer minor units with a currency decided in
  `src/domain/pricing/` (invariant 4). Function 8 counts days from that event, never from
  `leads.updated_at`.
- **Product quote (27).** `product_requests` rows of kind `quote` exist and the owner approves
  them. **Specified:** `product_requests.quote_sent_at`, set when the approved quote leaves (by
  the outbox, or by the owner recording that he sent it).
- **Product hold (12).** A hold (`request_product_hold`, kind `hold`) has no end.
  **Specified:** `product_requests.hold_expires_at`, set when the owner approves the hold, from a
  length he configures (proposed question). No end date, no lapse message.

## 3. The follow-up engine

One engine serves every outbound function. It is code that decides; a model may draft wording
for the owner's approval and never chooses a recipient, a time or an offer. Each requirement
names the test that proves it; none of those tests exists yet. Test files would live under
`tests/unit/automations/engine/` and `tests/integration/automations/`.

### 3.1 The plan's twelve rules, as requirements

| Id | Requirement | Proving test |
|---|---|---|
| E-01 | **Off until switched on.** One setting per function, default off; unset or unreadable means off | `engine_switch_fail_closed` |
| E-02 | **Code decides who, when and whether.** The audience is a deterministic query over the database and the clock; the model never selects a recipient or a time | `engine_audience_is_query_only` |
| E-03 | **Facts from data.** Any time, price, link or name in a message comes from configuration or the database; a missing fact means no send for that recipient, audited as a skip | `engine_missing_fact_skips` |
| E-04 | **Consent and opt-out on every send.** Transactional and service messages go only to the person the record is about; marketing only with a marketing consent record; a stop word ends everything to that address at once and for good; no record, no send | `engine_consent_checked_per_send` |
| E-05 | **Owner approval.** Transactional functions run on an approved template and cadence; every campaign run is previewed with audience count, text and cost and sends only on his approval of that run | `engine_campaign_needs_run_approval` |
| E-06 | **Money stays where it is decided.** Any offer, reward, discount, deposit or amount owed is tier 4: from an active owner-approved policy version, and approved per send, or not sent | `engine_tier4_needs_each_send_approval` |
| E-07 | **Exactly once.** Idempotency key per (trigger id, recipient, trigger instance); the schedule is the queue table of E-20; a crash or re-run sends nothing twice | `engine_rerun_sends_nothing_twice` |
| E-08 | **Bounded.** Per-trigger and per-day send caps (the registry's `caps` on each trigger), a spend cap, an allowlist for any destination that is not a customer's own address, and a stop of the build when the provider fails | `engine_caps_and_provider_stop` |
| E-09 | **Texts before calls.** Every function starts as a text or email; an outbound call by the agent is a separate later decision (Q-22, Q-32) | `engine_no_outbound_call_channel` |
| E-10 | **A reply comes back to the same kernel**, with the same tools, tiers and read-backs as a call | `engine_reply_routes_to_kernel` |
| E-11 | **Everything on the record.** Each send, skip, stop and failure is an audit event naming the function, the `trigger_id`, the switch key that allowed it (or the safety path that runs without one), the approval and the consent record; no message text or personal data in logs | `engine_audit_every_decision` |
| E-12 | **Testable without sending.** A dry run lists what would be sent to whom and why, and why each other candidate was skipped | `engine_dry_run_lists_sends_and_skips` |

**Triggers and switches in a shared build** (ruling, 2026-11-16; the plan's merge groups make 18
builds). A build runs triggers, not functions. Each trigger runs only when the switch of a
function that owns it is on (rule E-01), so switching on 13 never sends 2's visit reminders and
switching on 12 never sends 8's or 27's quote messages. Functions own the same trigger only when
their trigger is identical; that trigger runs when any of their switches is on and has one
idempotency key, so 3 and 28 both on still send one review request per job. The identical ones are
1 and 26; 2 and 24 (the no-show rebook, which the plan calls "the second half of 2"; so 24 off
does not stop rebook messages while 2 is on, marked for Bobby); 3, 9, 20 and 28; 7 and 29. A test
checks that no other trigger is shared. The plan's "12 is 8 and 27" is recorded as 12's
`covered_by: [8, 27]`: 12's switch runs only its own two hold triggers.
**Stops and caps belong to the trigger**, so a shared trigger has one set of each and a
function's stops are the union of its triggers'. Every outbound trigger that messages a customer
about a lead, quote, hold, job, campaign or invoice stops on `complaint_open` (tested). Whether a merged group keeps one
switch per function or one per build is for Bobby (proposed question); the registry keeps one
per function, all off.

### Ruling for Bobby to check: tiers of outbound messages

The design's tier table (section 5.2) classes tools; this rule classes what an automation sends.
It is applied to all 30 and checked by the registry test.

- **(a) Tier 1.** A message on an owner-approved template to the contact on record, or to the
  number or address that has just contacted the business, including one
  that states that contact's own appointment time or their own approved quote. This is the
  design's "recap text" case.
- **(b) Tier 3, as an owner task only.** A reply that asks to move or cancel. The change itself is
  tier 3; the automation never performs it, it writes an owner task. The registry records this
  as the function's `reply_tier`, separate from the tier of the send.
- **(c) Tier 4, each send approved.** Anything that offers or states money beyond an already
  approved quote: a reward, a discount, an amount owed. It comes from an active owner-approved
  policy version (invariant 4) and waits for his approval of that send.

Inbound functions (answering a call) keep the tier of the tool the call uses.

### 3.2 Gaps the council found, as requirements

| Id | Requirement | Proving test |
|---|---|---|
| E-13 | **Frequency cap across functions.** At most a set number of messages to one contact in 24 hours across all builds (proposed default: one), before per-function caps. Not counted: replies inside a conversation the person started, the STOP and HELP answers, and alerts to the owner's own number. A blocked send is rescheduled or skipped, never doubled later | `engine_cross_function_cap` |
| E-14 | **STOP and HELP are inbound events, handled by code before the kernel sees the text.** STOP (and the synonyms counsel lists) writes an opt-out for the address, cancels every queued send to it, and gets one confirmation; HELP gets the business's identity and how to stop. Neither reaches the model as an instruction | `engine_stop_and_help_inbound` |
| E-15 | **Delivery receipts and bounces.** Provider callbacks update the outbound record (delivered, failed with a code); an invalid number or hard bounce marks the address unusable and stops every function to it; repeated provider failures stop the build (E-08) | `engine_receipts_and_bounces` |
| E-16 | **Sender identification.** The first message in any thread names the business (`business.name`; unset means no send) and says how to stop; the wording is approved with counsel's answer (Q-18, Q-21) | `engine_first_message_identifies_sender` |
| E-17 | **An outcome measure per function.** Each build declares the event that counts as its outcome (a reply, a booking, the lead won, the invoice paid) and the window after a send in which it counts; the dry-run report shows sends, stops and outcomes per function, with no personal data | `engine_outcome_per_function` |
| E-18 | **A marketing kind of consent record** (below) | `engine_marketing_needs_marketing_consent` |
| E-19 | **Quiet hours in the recipient's time zone.** Sends wait for the recipient's local window. When the recipient's time zone is unknown, a marketing send does not go and a service message uses the business time zone; counsel may tighten this. **One exception** (ruling for Bobby and counsel to check): a direct first reply to a message the contact has just sent may go at once, within a configured number of minutes of their message (function 16); everything else waits | `engine_recipient_quiet_hours` |
| E-20 | **A leased jobs table in PostgreSQL, no workflow framework** (below) | `engine_queue_lease_and_dead_letter` |

**E-18, what `consent_records` holds today and what is missing.** Today: `id`, `call_id`,
`contact_id`, `kind` (`ai_disclosure`, `recording`, `sms`, `email`), `status` (`given`,
`declined`, `disclosed`), `wording_version`, `created_at` (`src/db/schema.ts`). Missing for the
engine: a marketing purpose (the kind mixes channel and purpose: `sms` says nothing about whether
marketing was agreed); the address the consent covers (it is tied to a contact, not a number);
the source (on a call, a web form, paper); withdrawal (`revoked_at` and how); and an opt-out
record that outlives the contact (`message_opt_outs`), since `status` cannot express "withdrawn".
The registry lists these as missing fields. Counsel decides what a valid marketing consent must
contain in the client's jurisdiction (Q-38); until then no marketing message is sent.

**E-20, the queue.** One table, `follow_up_queue`: `id`, `build`, `function_number`, `trigger_id`,
`switch_key` (the switch that allowed the row; re-checked at claim), `idempotency_key` (unique), `contact_id`, `address`, `due_at`, `state` (`queued`, `leased`,
`sent`, `skipped`, `failed`, `dead`), `leased_until`, `lease_owner`, `attempts`,
`last_error_code`, `created_at`, `updated_at`. A worker claims due rows with
`FOR UPDATE SKIP LOCKED`, sets a lease, and re-checks switch, consent, opt-out, caps, quiet hours
and stop conditions at claim time, not only at queue time. An expired lease returns the row to
`queued`; a row past its retry limit goes to `dead` and raises an owner task. This queue is
deliberately not called "jobs": that name belongs to the construction job record of section 1.

### 3.3 What the engine reads that exists today

`outbound_messages` (status `pending_approval`, `approved`, `sent`, `failed`, `cancelled`; a
unique `idempotency_key`; channel `sms` or `email`); `audit_events` (append-only); the K1 call
caps (`limits.max_calls_per_number_per_day`, `limits.max_calls_per_day`) as the model for send
caps; `messaging.enabled` (default false); `locale.timezone`; the messaging port
(`src/adapters/messaging/port.ts`). Missing on `outbound_messages`: the build or function that
sent it, the provider's message id, and delivery or bounce fields.

## 4. Order inside phase 4, by value to this business

From the council member who ranked the functions by revenue for a construction company that also
resells (README, "What this council did not do"), read with the dependencies above:

1. The engine itself (E-01 to E-20), in dry run only.
2. Missed-call text-back (1, 26) is K2 but is the first value; it is the engine's first client
   if the engine is ready, otherwise K2 builds it on the same queue.
3. Estimate and quote follow-up (8, 27) and the hold lapse (12), once the quote-sent event exists.
4. Reminders and no-show rebook (2, 13, 24).
5. New-lead follow-up (4) and the written first reply (16, text and email).
6. Invoice reminders (outside the 30), once invoice records exist; no payment by voice or text.
7. After the job record: job status updates (18), review requests (3, 9, 20, 28).
8. Phase 4b: check-in and maintenance (22), referral (15, tier 4).
9. Phase 4c last, and off until counsel answers: reactivation (5, 11), seasonal (7, 29),
   announcements (25), anniversary (23, tier 4).

The emergency alert (10) is not in this list: it belongs to the first live slice in K2 and does
not wait for the engine, though it may use the same queue.

## 5. What can be proven without the owner, and what cannot

**Provable now, in simulation, with no account:** every function's logic. The manual clock
(`src/adapters/clock/manual.ts`) moves time to each trigger, wait and quiet-hour edge; the
disabled sender (`src/adapters/messaging/disabled.ts`) refuses every send, which proves that a
send attempted with sending disabled fails closed and is audited. A recording fake sender kept in
`tests/support/` (never in `src/`) proves what would have been sent. With these and the PGlite
database: triggers as queries, audiences, stops, STOP and HELP handling, consent refusal,
idempotency under a re-run and a crashed lease, caps across functions, dry-run lists, and the
owner's approval gate (as a recorded approval in a test). Each registry entry names its scenario
(`proofs`); only `book_estimate_visit`, `double_booking_attempt`, `happy_construction_lead` and
`emergency_language` exist today.

**Not provable without him:** real delivery (a messaging account, a registered sending number,
carrier registration), real calls (a voice account and test numbers), the reply conversation
with a real model (a key), the legal basis and the wording of consent, STOP and sender
identification (counsel), template texts, the review link, his alert number, the business facts
(services, seasons, intervals, hold length), and his approval of each campaign run.

## 6. New questions this raises (not yet in the register)

Proposed to the coordinating session for `docs/decisions/open_questions.md`; each default stands.

1. Which phase builds the job record (recommended: 3), and does a lead moving to `won` create a
   job? Default: no job record; every function that needs one stays off.
2. Is every construction estimate recorded in the system when sent, and by whom? Default:
   nothing counts as sent; 8 does not run.
3. How long a product hold lasts, how long before its end the customer is told, and how long
   after approval a hold with no end date is followed up. Default: no hold message is sent.
4. The cross-function frequency cap (proposed one message per contact per day). Default: one.
5. One switch per function or one per merged build. Default: one per function, all off.
6. Whether intake qualification (19) can be switched off at all, given the emergency screen (10)
   never is. Default: unchanged; it runs whenever the receptionist runs (simulation only today).
7. The emergency alert's retries and escalation order. Default: Q-29 (a task, no alert).
8. How many minutes after a missed call the text goes, and who starts carrier registration.
   Default: no text.
9. What a reply to a reminder may do. Default: a confirmation is recorded; anything else becomes
   an owner task.
10. How fast a written first reply must be, and whether it waits for quiet hours. Default: no
    written reply.
11. Invoice reminders: wanted, at which steps, and where invoices are recorded. Default: none.
12. Warranties (22): does he give them, of what length per service, and does he want a check
    before one ends; does he want to record a second phase a customer mentions. Default: neither
    message is sent.

## Added 2026-11-16 from the security review of the decision rules (binding on the queue and sender task)

The decision rules (`src/domain/automations/engine/`) are pure: they decide from what they are
given. These decisions are safe only if the task that builds the queue and the sender guarantees:

- **E-21** It decides again at claim time and at `not_before`, with fresh events, consents and
  history, and leaves the candidate's own queue row and approval row out of `history` (otherwise
  every claim is `already_sent` or counts against its own cap, and the owner alert never goes).
- **E-22** For the owner alert it always passes the full events and history (with neither, the
  attempt limit cannot be enforced and a console opt-out cannot be seen).
- **E-23** Only the owner console writes the event kinds `owner_console_opt_out` and
  `owner_cleared_opt_out` and consent records. No inbound path writes those kinds, or `opt_in`,
  from free text.
- **E-24** Events are scoped to the contact across all of its addresses before they reach the
  engine; the engine does not filter by contact.
- **E-25** Inputs are normalised first: phone numbers to E.164, emails to lower case, instants to
  strict ISO, inbound text to a string bounded to a few thousand characters.
- **E-26** An `opt_out_uncertain` hold, and every skip of the owner alert, raises an owner task
  at once (or the urgent-task fallback); one confirmation is sent for a STOP.
- **E-27** A tier-4 send transmits exactly the payload that was hashed (message, address,
  channel, sender, template version), under an idempotency key that is unique in the database.
  The payload hash moves to SHA-256 before any tier-4 send goes live.

**For Bobby and counsel, from the same review (not decided):** which words opt a customer out
(today STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE, OPTOUT as a whole message); a short
message that merely contains one of them holds all follow-up to that customer until the owner
clears it, which also catches ordinary replies ("cancel my appointment", "can you stop by
Friday?", "when does the job end?": an estimated few percent of short replies), while longer
sentences ("please stop texting me, I am not interested") and phrases with no keyword ("remove me
from your list") are not caught at all. Whether to hold more or less is his decision; the cost of
each direction is stated here. Also his: a limit on owner alerts across many emergencies, and
ceilings on the caps he may set.
