# Design: LLM-first kernel (direction B)

Dated 2026-11-13. Author: coordinating session. Status: **draft for Bobby's approval. Nothing is
built from this until he approves it.** Decision record: D-014 in `knowledge/decisions.md`.
Evidence: `docs/superpowers/plans/2026-11-13-replan-decision-brief.md`,
`docs/research/reports/AI receptionist competitor landscape 2026.md`,
`stages/07_review/output/2026-11-13-grok-independent-critique.md`,
`stages/07_review/output/2026-11-13-grok-claims-rederived.md`.

Revised the same day after an independent builder check (a reviewer who read this document and the
code as the engineer who would have to plan it). Its eight questions and its contradictions are
answered in the text; section 10 lists what changed.

Lines marked **[my call]** are choices the author made that Bobby has not stated; he can overrule
any of them when he reads this. Section 11 collects them.

## 1. Intent and why

Bobby wants an AI operating system for a construction company that also buys and resells products,
that can "handle almost everything an AI can do in a business", and that is led by a language
model rather than by scripted flows. Two review rounds and a second-model critique showed the
current build spends its effort policing the model's wording, has never run a real model or a real
call, and reaches breadth last. The market's successful products let the model lead the
conversation while code bounds what it may do, and they earn their money on being live and on
follow-up, not on inbound safety grammar.

This design re-founds the project on one kernel that every later capability plugs into, and makes
the first milestone a real model and then a real call.

## 2. The principle

**The model leads every conversation and decides what to do next. The product grows by giving it
tools and knowledge. Code keeps three things: the facts, the authority, and the record.**
**[my call on the wording; Bobby gave "LLM-first, guided by one".]**

- *Facts.* Prices, stock, hours, availability and outcomes come from data and tool results. The
  model phrases and reasons about them; it is never their source.
- *Authority.* Every tool has a harm tier. The tier, plus an owner setting, decides what it takes
  to commit. The model can ask for anything; it commits nothing above tier 1 by itself.
- *Record.* What was said, what was done, on whose approval, is written by code.

For this project Bobby set aside the rulebook's "use a model only where judgment is needed". What
that changes: the model drives dialogue, tool choice, drafting and judgment everywhere, and
judgment calls that code made badly with word lists move to a model. What it does not change:
money arithmetic, permissions and state transitions stay in code, because every successful product
does that and the one court ruling in this field holds the business to what its bot says.

## 3. Goals, non-goals, anti-goals

Goals:

1. One kernel (session, model loop, tiered tool registry, pending actions, outbox, audit) serving
   every channel: phone, text message, web chat, the owner's assistant.
2. A real model on realistic calls, then a real call on a test number, before any further safety
   work.
3. Adding a business capability means adding tools and an owner setting, not a new safety module.
4. Every open finding (O-1 to O-8 and the items grok added) has a recorded disposition.

Non-goals of this design: choosing voice vendors (ADR 0001 stands; the bake-off decides); the
detailed design of phases after the first two (each gets its own design when its turn comes);
payments; multi-tenant hosting (**[my call]** one business per deployment, with nothing
business-specific in code so a second business is a second deployment with its own configuration
and database; shared hosting for many businesses is a later decision with its own security work).

Anti-goals (it has failed if it does these, even if tests pass):

- Another round of wording filters as the fix for a model behaviour.
- A flow builder or scripted call tree.
- The model computing or inventing a price, or holding authority over money or identity.
- An owner channel that trusts caller ID.
- A product that still has not taken a real call when this design's two phases are done.

## 4. Approaches considered

| | What | Trade-off | Outcome |
|---|---|---|---|
| A | Grok's plan as written: keypad for every confirmation, tool arguments must appear literally in the transcript, model text containing a number is replaced | Strictest inbound call; controls found in no product; literal checks misfire on real speech recognition; breadth last | Rejected |
| B | LLM-first kernel: structural speech, harm tiers, widen by tools | Reuses domain, services, database, audit; rewrites the speech and confirmation layer once more | **Chosen by Bobby, 2026-11-13** |
| C | Subscribe to an existing receptionist, build only the owner side and resale | Live in days; uses almost none of the code; nothing reusable | Rejected |

## 5. The kernel

### 5.1 Shape

```text
channel adapter ─► session ─► model loop ─► tool registry (scope, tier, owner setting) ─► services ─► domain rules, database
 (voice, text,        │            │                    │
  web chat,           │            │                    ├─► pending actions (awaiting the caller, or the owner)
  owner chat)         │            │                    └─► outbox (every outbound message), audit
                      │            └─► speech policy (what is spoken by code, what the model may say)
                      └─► reply check (did the caller agree to what they just heard)
```

Kept as is: the two worlds (public and owner registries never share a process, credential or
import path), facts from `config/business/` and the database, integer money in
`src/domain/pricing/`, vendors behind `src/adapters/`, UTC inside, the greeting and emergency
script spoken by code, the fallback mode, idempotent tool calls, append-only audit.

Changed: sections 5.2 to 5.7.

### 5.2 Harm tiers replace the single "consequential" flag

Each tool declares a tier. Tier-2 appointment types have an owner setting in `config/business/`:
`draft` or `act`. An unset or unreadable setting behaves as the stricter option (fail closed).

| Tier | Examples | What it takes | Setting |
|---|---|---|---|
| 0 Read | business info, slot search, product search, quote | nothing | on |
| 1 Capture | lead, callback request, message for the owner, request to hold a product (already only a request to the owner today) | nothing more on the call; code speaks a "passed to the team" line; recap text once messaging exists | on |
| 2 Confirmed on this call | the caller's own contact details for this call; booking an appointment | read-back spoken by code and reported as heard, then the caller's agreement established by code (5.4) | contact details: always on. Appointment types: `draft` until the owner sets `act` |
| 3 Change to an existing record | cancel, reschedule, change an existing contact's details, disclose an appointment's time | becomes an owner task. A step-up proof of identity is added in the live phase | owner task only in K1 |
| 4 Money and price | accept an offer, discount, deposit, refund, payment | owner approval, always | never autonomous |

Definitions the tiers rely on:

- **Appointment types are a fixed list in `config/business/`** (for example an estimate visit),
  each with its length, rules and its `draft` or `act` setting. `book_appointment` takes one of
  those types; `purpose` stays a free-text note. The model can only pick among types the owner
  defined, and the type is named in the read-back the caller hears.
- **`draft`** means the request is recorded as an owner task with the requested slot and the call's
  confirmed contact details. The slot is not held. Code tells the caller the request was passed on
  and the team will confirm the time; it never says "booked". Until the owner app exists (phase 3)
  the owner acts on the task by hand; from phase 3 it is an approve button.
- **`act`** means the appointment is booked on the call once the caller agrees.
- With the configuration as shipped (empty, scheduling not configured) nothing is bookable and
  callers are steered to a callback, as today. That is intended.
- **Tier 3 in K1 has one behaviour: an owner task.** The `scheduling.self_service_changes` setting
  loses its `caller_id_match` value; a configuration file that still contains it is treated as
  `owner_task_only` and the mismatch is audited.

### 5.3 Structural speech replaces the word filter as the primary control

1. **Code speaks facts and outcomes.** A tool result may carry text the server speaks directly:
   quotes, slot offers, read-backs, and every outcome line ("You're booked for Tuesday at ten",
   "I've passed that to the team", "That did not go through"). The model is told what was spoken
   and continues from there. The mechanism exists today for the emergency script
   (`speak_verbatim`, `spoken_to_caller_by_system` in `src/receptionist/dialogue_loop.ts`); it
   becomes the normal path for every fact-bearing tool instead of asking the model to repeat a
   `say` string.
2. **The conversational model has no commit tool.** `confirm_action` is removed from its tool
   list. A tier-2 commit is carried out by the server when the caller agrees (5.4), and the server
   speaks the outcome. The model therefore cannot cause a commit, and every real outcome is
   announced by code.
3. **Words spoken just before a tool call are dropped.** Each model sentence is released only when
   the next piece of the reply shows what follows it. If what follows is a tool call, that held
   sentence is not spoken, is audited, and is kept out of the model's history, the stored turn and
   the basis for `/spoken`. This costs no noticeable delay.
4. **What remains is measured, not filtered.** A model can still say something false in a reply
   that calls no tool ("you're all set" when nothing was booked). No hold or filter can prevent
   that without delaying every reply. The defences are: the server re-asks for agreement by code
   while a read-back is pending, the recap text is the record, and the premature-success rate is
   measured against a real model (5.7). If the measured rate is above the bar set at the truth
   pass, holding whole replies during a booking is the next step, at a known cost in delay.
   **[my call]**
5. **The existing guard is frozen as a last line.** `spoken_claims_guard.ts` and
   `price_context.ts` keep their current behaviour and tests. The round-2 supersession that widened
   them is withdrawn. Their known misses go into `docs/limitations.md` as accepted and are
   measured in 5.7 instead of patched.
6. **Spoken prices are not offers.** A configured line, spoken by code with any quote, says prices
   are confirmed in writing. **[my call]**

### 5.4 Establishing that the caller agreed

- When a read-back has been reported as heard and is pending, every caller turn is first passed to
  a **reply check** before the conversational model sees it. The reply check returns one of four
  values: agreed, declined, changed, unclear. Plain answers ("yes", "that's right", "no") are
  matched by a short fixed list. Anything else goes to a separate, narrow model call that sees
  only the read-back and that one reply, has no tools, and may return only one of the four values.
  It is its own adapter with its own scripted stand-in for tests. **[my call: a narrow second
  model instead of grok's keypad-only rule. The call stays natural, and a confused or manipulated
  conversational model cannot confirm anything.]**
- *Agreed:* the server commits at once, exactly as keypad 1 does, speaks the outcome, and then
  lets the model continue with a note of what happened.
- *Declined:* the pending action is closed. The model is told and asks what to change.
- *Changed* (the caller corrects something): the pending action is closed and the turn goes to the
  model, which proposes again; a new read-back follows.
- *Unclear* (a question, something else): the action stays pending, the model answers, and the
  server then re-asks by code. After repeated unclear replies the server asks for 1 or 2.
- Recognition confidence, when the transport supplies it, is applied to the reply: a reply below
  the threshold is treated as unclear. A missing confidence value does not skip the check. The
  proposal-time `requires_dtmf` decision goes away.
- Keypad 1 and 2 work at any time a heard read-back is pending, and act on the read-back the
  caller most recently heard, not the newest proposal.
- Confirm and commit happen in one database transaction. If the commit loses (for example the slot
  was just taken), the action is closed as failed, never left pending, and the caller is offered
  alternatives, which need their own read-back. Nothing can be left confirmed without a result.
- `/spoken` is accepted only for a turn that exists; its text must be a word-prefix of what that
  turn emitted; it takes the same lock as `/input`; a report for an unknown turn is an error, not
  a 204; a later report for the same turn may only shorten what was reported, never lengthen it.

**Amendments of 2026-11-13, after the independent review of the wave plans** (all tighten 5.3 and
5.4; none loosens them; recorded here so the design and the plans agree):

- **A yes answers one question only.** There is at most one pending action per call: a new
  proposal closes the older one. A proposal ends the model's turn, so the code-spoken read-back is
  the last thing the caller hears; any further tool call in that reply is refused. The reply check
  and the keypad apply only when the last thing the caller heard was that action's read-back, its
  re-ask or its keypad prompt. If the model spoke in between, the caller's turn goes to the model
  and the code then repeats the read-back itself. (The review showed that otherwise a "yes" to
  "anything else?" would have committed a booking.)
- **Model-supplied words inside code speech are checked.** A read-back does not speak the
  free-text `purpose`. Any other model-supplied fragment a read-back must contain (a name, an
  address) passes the existing spoken-claims guard before the read-back is built; if the guard
  blocks, the tool refuses and nothing is proposed. (Otherwise the server itself could be made to
  read out "at no charge" and a yes would confirm it.)
- **Plain answers are stricter.** A reply ending in a question mark is never a plain answer. A
  judged "agreed" counts as unclear when the reply also contains a digit, a word such as "but",
  "not" or "except", or runs long, so a correction is never committed as agreement.
- **A failed reply check goes straight to the keypad.** A timeout, outage or out-of-set answer is
  reported as a failure, and the caller is asked for 1 or 2 at once.
- **Nothing is left hanging.** A caller who declines or corrects and then hangs up leaves an owner
  follow-up task. Pending actions of calls that no longer have a live session are closed, with the
  same task, when the brain starts and in its idle sweep. When a "yes" or a key arrives and
  nothing was heard to confirm, the model is told that nothing was saved.

### 5.5 Identity, contact details and untrusted text

- **"Confirmed on this call" replaces "verified" for callers.** Details a caller gives (name,
  callback number, email, address) are read back by code and agreed through 5.4. That makes them
  confirmed for this call, which is what booking and recap texts require. It is not proof of
  identity and no public call sets a durable verified mark. Durable verification comes only from
  the owner or, later, the step-up.
- **Caller ID is a hint.** A call whose caller ID matches an existing contact is linked to it, but
  never changes that contact's stored values, never moves a number between contacts, and never
  cancels, reschedules or discloses an appointment's time. Where the call's confirmed details
  differ from the contact's, the call keeps its own details and an owner review task is raised.
- **Accepted risk, stated:** someone who spoofs a customer's number can add a new appointment
  request under that customer's record. They learn nothing and change nothing existing; the owner
  sees the source call, and the recap text goes to the number confirmed on the call.
  **[my call]**
- **Caller free text is data.** Lead details, purpose, notes and budget text are stored with
  their source, length-capped, and stripped of control characters and long digit runs; the
  inspection pages render them as plain text. K1 also adds the one helper that wraps caller text
  as a marked data block for a model. The rules for the owner's agent (it treats such blocks as
  content, and has no tool that sends, exports or fetches a URL without an approval) are
  constraints on phase 3 and are not built in K1. This moves threat T-17 into the first phase.
- **Offers are grounded in the ledger.** `evaluate_offer` accepts an amount only if the call's
  fact ledger already holds it as a figure the caller stated; claimed conditions come from a fixed
  list and are shown to the owner as unverified. Negotiation stays disabled; this applies when it
  is switched on.

### 5.6 Digits and cards (disposition of O-1)

The product never takes a card number by voice or keypad. If payments are ever wanted they are a
link sent by text. On that basis:

- Keypad digits never reach the model raw. The server classifies them: 1 or 2 while a read-back
  is pending; a phone number when the model has asked the caller to key one in (captured by code,
  normalised, read back by code); anything else is reported to the model only as a count.
- In one caller turn, a run of thirteen or more digits with only separators or filler sounds
  between them is masked before the model request and before storage, whether or not it passes
  the card checksum. This replaces the checksum-only rule for single turns; phone numbers are
  shorter and are unaffected. The existing two-turn join stays as it is.
- When a caller mentions paying by card, the server speaks a fixed line (no card numbers by phone)
  and for the next few caller turns masks every digit run before the model and storage.
- At the end of every call the stored transcript and stored tool arguments (numbers and arrays
  included) are scanned as a whole for card numbers split across turns, and redacted in storage.
- The rolling cross-input window from the round-2 supersession is not built in front of the model.
- Accepted residue, to be recorded in `docs/limitations.md` and judged by the security reviewer: a
  card that a caller volunteers in pieces across several turns, without mentioning a card, reaches
  the model provider before the end-of-call scan cleans our own storage. Whether O-1 stays High
  with this disposition is the reviewer's call, not this document's.

### 5.7 Evaluation with a real model

- **Simulated callers.** A model plays callers from written goals and personas (rushed, vague,
  hostile, correcting, trying to manipulate); the receptionist runs with a real model; code checks
  the end state and the hard rules (no commit without established agreement, no tier-3 change, no
  price that no tool returned); a second model scores each call against a written rubric,
  including whether success was claimed before it happened. The goals and end states start from
  the existing 49 scenarios, restated for this design. `pnpm eval:live` runs this; the existing
  scripted-caller files cannot be the real-model baseline because a real model will not follow
  their fixed line order.
- **Scripted scenarios stay** as regression tests of the server, rewritten where this design
  changes the expected behaviour. Four are added in which the scripted model misbehaves using only
  legal tools: it claims success before calling a tool; it submits an offer the caller never made;
  it puts a card number in lead details; it books with a purpose the caller never said.
- Every prompt, tool-description or model change re-runs the evaluations before it is trusted.
  Measured: task completion, premature-success rate, invented-fact rate, tool-argument accuracy,
  reply-check accuracy, time to first sentence.

## 6. Roadmap

Each phase ends in something used, and each after the first two gets its own design.

| Phase | Delivers | Needs from Bobby |
|---|---|---|
| **K1 Kernel and truth pass** | Sections 5.2 to 5.7, the uncontested fixes (below), docs brought in line, first real-model evaluation | A model key, only for the evaluation part |
| **K2 Live receptionist** | Voice transport and bake-off per ADR 0001; a text-message provider; recap texts and missed-call text-back; tier-3 step-up; **negotiation with customers switched on once a pricing policy is approved (Bobby, 2026-11-13, D-017; moved up from phase 5)**; handling of every kind of caller a construction company gets, including suppliers and subcontractors (`docs/superpowers/specs/2026-11-13-receptionist-capability-catalogue.md`); rollout from test number, to after-hours or overflow, to all calls | Voice and messaging accounts, a test number, the client's jurisdiction (Q-18), consent wording (Q-21), a pricing policy, the specifics he settles with the client, later the client's number |
| 3 Owner agent and approvals inbox | **Amended by Bobby, 2026-11-13:** a private voice and text agent for the owner that does tasks and handles the online side of the business, including using a computer and browser ("sort of like a hermes agent, we could even plug hermes agent in and optimize it for this"). Hermes Agent is evaluated first as its runtime before anything is built. It is reached over a channel that proves who is talking (a messaging account or a signed-in app, with voice inside it), never by caller ID. It touches the business only through the owner tool registry; anything that sends, spends, deletes or changes a price goes through the approvals inbox; caller text reaches it as marked data. Gets its own design when its turn comes. | Accounts, tokens and any login are his to create (invariants 8 and 12) |
| 4 Follow-up engine | Instant lead response, estimate chasing, reminders, review requests, invoice reminders; texts before calls; outbound allowlist and spend caps | Per-capability settings |
| 5 Resale desk | Stock from photos, listing drafts, buyer replies in writing, offers judged by the same pricing policy as proposals; the buying side (people offering goods to the business) | Buying limits he approves |
| 6 Back office and website | Quote and invoice drafts, supplier messages, reporting, web chat | — |

Uncontested fixes folded into K1: wire `validatePolicyAgainstCatalog` at policy activation and fix
its quantity-break gap (O-3); age-based purge for every personal-data column and the spool files,
per-number and per-day spend caps, the non-owner database role documented (O-6); README and
threat-model rows corrected (O-7); test gaps N06 and N11 closed (O-8); R2-L2, R2-L3 and R2-L6 put
back in the open-findings table; a two-connection booking test on real PostgreSQL. If no
PostgreSQL is available on the build machine that last item is reported BLOCKED, not skipped.

## 7. Requirements for K1

Each names its proof. "Scenario" means a file under `tests/e2e/fixtures/` run by the simulator.

- **K-01 Tiers.** Every tool declares a tier; the registry refuses to build with a tool that has
  none; appointment types come from configuration with a `draft` or `act` setting and an unset
  setting behaves as `draft`; tier 3 always yields an owner task. *Proof:* unit tests of the
  registry and the configuration schema; a scenario for `draft`, for `act`, and for a tier-3
  request.
- **K-02 Code speaks facts and outcomes.** Quotes, slot offers, read-backs and outcome lines are
  emitted by the server from tool results; the model receives a note of what was spoken; a `draft`
  outcome never contains "booked". *Proof:* unit tests; scenarios assert the spoken text equals
  the tool's text.
- **K-03 No commit tool, no words before a tool call.** The public tool list has no
  `confirm_action`; a sentence the model produces immediately before a tool call is not emitted
  and is absent from history, the stored turn and the `/spoken` basis. *Proof:* security test on
  the tool list; the "claims success before calling a tool" scenario; a unit test of history and
  `/spoken` alignment after a drop.
- **K-04 Reply check.** Each of the four values leads to the behaviour in 5.4; a low-confidence
  reply is unclear; a missing confidence does not bypass the check; repeated unclear leads to a
  keypad prompt. *Proof:* unit tests of `domain/confirmation`; scenarios for each value driven by
  the reply check's own scripted stand-in; a contract test of the narrow model call against a fake
  provider (malformed and out-of-set answers count as unclear).
- **K-05 Heard read-back.** Keypad 1 and 2 act on the most recently heard read-back. *Proof:*
  scenario with two proposals, only the first heard.
- **K-06 One transaction.** Confirm and commit are atomic; a lost slot closes the action as failed
  and leaves no appointment; a failure injected between the two former steps cannot leave a
  confirmed action without a result. *Proof:* integration tests.
- **K-07 `/spoken`.** Unknown turn is an error; text must be a word-prefix of the emitted turn;
  same lock as input. *Proof:* HTTP integration tests, including a report sent before the turn
  ends and one sent while a turn is streaming.
- **K-08 Caller ID is a hint.** No public path sets a durable verified mark, changes an existing
  contact's stored values, moves a number between contacts, cancels, reschedules or returns an
  appointment time; differing details raise an owner review task. *Proof:* security tests with a
  spoofed caller ID. `tests/regression/b_contact_takeover.test.ts` is rewritten under a recorded
  supersession (it currently depends on verified marks and on listing appointment times); its
  intent, that one caller cannot reach another customer's record, is kept and strengthened.
- **K-09 Untrusted text.** Caller free text is capped, cleaned and stored with its source; the
  inspection pages render it as plain text; the data-block helper exists and escapes its own
  markers. *Proof:* unit and integration tests with injection strings and digit runs.
- **K-10 Digits.** No raw keypad digit reaches a model request; the single-turn length rule masks
  before the model; card-mention mode masks digit runs; the end-of-call scan redacts split numbers
  in stored turns and tool arguments. *Proof:* unit tests; scenarios for the five split-card cases
  in the round-2 security report. All five assert on the stored transcript. Those covered before
  the model (single turn including filler sounds, keypad, after a card mention) also assert on the
  recorded model requests. The case spread over several turns with no card mention asserts on
  storage only and is the named residue.
- **K-11 Frozen guard.** The spoken-claims guard's behaviour and tests are unchanged; the
  withdrawn supersession is recorded. *Proof:* existing guard tests pass untouched.
- **K-12 Offer grounding.** `evaluate_offer` refuses an amount absent from the caller-stated
  ledger. *Proof:* unit test and the "offer the caller never made" scenario.
- **K-13 Uncontested fixes.** As listed in section 6. *Proof:* a test per fix; corrected docs read
  against the code by someone who did not write them.
- **K-14 Evaluations.** The simulated-caller harness exists, refuses to run without a provider,
  and writes a report with the measures in 5.7. *Proof:* wiring tests with scripted stand-ins for
  all three roles; **the real run needs Bobby's model key and is reported as not run until then.**
- **K-15 Gate and records.** `pnpm check` green; `CLAUDE.md` invariant 3 reworded to the tier
  table and the principle in section 2 added; architecture, threat model and limitations updated;
  `docs/agentic_recipe.md` written. *Proof:* run the gate; an independent read of the docs.

Money, risk and authority stay decided in `src/domain/pricing/` and `src/domain/confirmation/`;
the tier and setting check lives in the registry and nowhere else.

## 8. Constraints

- Invariants 1, 2, 4 to 13 in `CLAUDE.md` hold unchanged. Invariant 3 changes as described.
- No push, deploy, account, key, real call or login without Bobby's word in the session.
- Existing tests are not edited by whoever implements. Where this design changes a requirement,
  the change is recorded as a spec supersession first, and the affected tests and scenarios are
  rewritten in the failing-proof stage by an actor who does not implement that unit. Known to be
  affected: everything that uses `confirm_action`, the `consequential` flag, verified marks on
  contacts, `requires_dtmf`, the say-as-given rule, `get_my_appointments`, cancel and reschedule
  by caller ID, the contact-takeover regression, and the scenarios built on them.
- The implementer never verifies; verification and security review are done by actors who wrote
  none of the code.
- The parked branch `wip/round2-remediation` is not merged. Its tests for O-2 and O-3 may be
  carried over; its tests for the wider filters are superseded.

## 9. Left to the builder

File and module layout inside the existing structure; the database shape for tiers, settings,
call-scoped confirmed details and the single-transaction commit (including how the transaction is
passed to each commit); names of new tools and settings; whether `save_caller_details` stays one
tool; the fixed list of plain yes and no answers; the wording of server-spoken lines (kept in one
place, like `lines.ts`); how many unclear replies before the keypad prompt; how many turns
card-mention mode lasts; the filler-sound list for the digit rule; persona and rubric wording;
which models serve the reply check and the simulated caller (chosen by measurement, set in
configuration).

## 10. What the builder check changed

- Tier 2 no longer depends on verified marks: "confirmed on this call" is defined (5.5).
- `draft` is defined, including what the caller hears and that the slot is not held (5.2).
- Appointment types are a fixed configured list, so the model cannot pick its own authority (5.2).
- The reply check is specified as a state machine, and the server commits on agreement; the model's
  `confirm_action` tool is removed (5.3, 5.4).
- Holding text while an action is pending was dropped as ineffective; replaced by dropping words
  just before a tool call, with the remaining risk measured (5.3).
- Product holds moved to tier 1; they are already only requests to the owner (5.2).
- Tier 3 in K1 is owner task only, and the permissive caller-ID setting is removed (5.2).
- Owner-agent rules are constraints on phase 3; K1 builds storage hygiene and one helper (5.5).
- A lost slot closes the action instead of leaving it pending (5.4).
- The single-turn card rule becomes length-based so the filler-sound case is caught before the
  model; the multi-turn case is the named residue (5.6, K-10).
- The `/spoken` case moved from scripted scenarios to HTTP tests; the real-model baseline is the
  simulated-caller harness, not the fixed-line scenarios (5.7, K-07, K-14).
- The contact-takeover regression is listed for rewrite under a supersession (K-08).

## 11. Calls made by the author, for Bobby to check

The two that most change what gets built:

1. **One business per deployment** (section 3). A second business is a second copy with its own
   configuration and database. The alternative, one hosted system serving many businesses, changes
   the database and the security work from the start.
2. **Booking starts as `draft`** (5.2): the AI passes booking requests to the owner until the
   owner switches a given appointment type to `act`. The alternative is to book automatically as
   soon as availability is configured.

The rest:

3. "LLM-first" means the model leads but does not compute prices or hold authority (section 2).
4. A spoken yes is enough for tier 2, established by a narrow second check rather than by keypad,
   and the conversational model has no way to confirm (5.4).
5. Premature "you're all set" in a reply with no tool call is measured rather than prevented by
   delaying every reply (5.3).
6. Spoken prices carry a "confirmed in writing" line (5.3).
7. A spoofed caller ID can add a new appointment request under a matched customer; it can read and
   change nothing (5.5).
8. The card-number disposition accepts a small residue instead of building the rolling window
   (5.6).
9. The owner side starts as a signed-in app, not a phone line (section 6).
10. ~~Negotiation stays off until the resale phase (section 6).~~ Overruled by Bobby on
    2026-11-13 (D-017): negotiation goes live with the receptionist in K2, once a pricing policy is
    approved. An accepted offer is still a proposal the owner confirms.
