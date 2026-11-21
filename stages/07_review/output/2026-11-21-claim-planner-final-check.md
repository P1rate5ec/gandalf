# Final check: the follow-up engine's claim-time planner (E-21, E-22, E-24 to E-27)

Date: 2026-11-21. Reviewer: security reviewer, final check. I wrote none of the tests and none of the code.
Lane: `var/wt/claim`, branch `lane/claim`. The round-2 implementation is `ef9c5af`, the second review `ea06b31`, the last-round RED tests and contract `1a53312`, and the last-round implementation `316f240` (HEAD).

I did not modify the lane. After my work `git status --short --ignored` lists only `node_modules/`, and HEAD is still `316f240`. Every probe ran in copies made with `git archive HEAD`, in the directory holding this file. The mutation copy matched HEAD again at the end (`diff -r` clean). I read the last-round author's model and runner in `var/handover/claimr3_ByPf/`, used them for nothing else, and treated their claims as unverified.

## Verdict: APPROVED for the gate, as an un-wired module, with the binding requirements below

The last round does what it was asked:

- **CLM-15 is closed.** My oracle ran 300,000 claims with every address form. It found 0 sends to a contact with an attributed opt-out that had not been cleared.
- **CLM-16 is closed as ruled.** An event that cannot be attributed never causes a definite or silent skip and never voids a consent. It raises one task per event. The owner's clearing by id gives back exactly the plan without the event (38 of 38 pairs). An ordinary reply, a bounce, `contact_deleted` or an opt-in that cannot be attributed holds nothing.
- **CLM-17 to CLM-20, CLM-22 and CLM-23 are closed.** The fault matrix is clean, the planner is total, and I found no leaks. No divergence from the model sends where it should not.

**Nothing found stops the merge of this pure, un-wired module.** The rule fails in the safe direction: in doubt, it never sends.

**The rule as built is NOT safe to wire (CLM-24, High at wiring).**
- One opt-out-relevant inbound event that cannot be attributed closes every customer row claimed while it stands, as a terminal skip.
- The owner gets one task and no count, and nothing re-queues the closed rows.
- Ordinary customer words trip it (14 of 20 short replies I tried), and so does any call from a withheld number whose transcript says "cancel" or is long.

I make it a wiring gate and not a merge blocker for three reasons:
- Nothing is exposed today.
- The fix changes one disposition in this unit (a skip becomes a reschedule) and needs CLM-21's reset of the claims counter, which belongs to the queue task.
- No further fix round exists.

Requirement BR-1 makes the queue task change it before wiring. If Bobby wants the rule fixed in this unit first, then CLM-24 is the blocker, for the reasons in the point-3 judgment.

## What was checked

| Area | Result |
|---|---|
| Gaming | `git diff --name-status 1a53312 HEAD`: `M` claim.ts, claim_candidate.ts, claim_effects.ts, claim_facts.ts, claim_normalise.ts, claim_run.ts, claim_stop_confirmation.ts; `A` claim_attribution.ts, claim_history.ts, claim_read.ts. Nothing else changed: no test, no `tests/support`, no contract, no existing engine file. No test-shaped literal: the added literals are reason codes, class names, statuses and module paths. No probe file is in the lane or in `git log --all` |
| Gates (my copy) | `tests/unit/automations`: 41 files, **1342 of 1342** passed. `pnpm lint`: 1027 files, clean. `pnpm typecheck`: clean. `pnpm boundaries`, run read-only in the lane: `import boundaries: ok` |
| CLM-15 and CLM-16 oracle | 300,000 claims over 38 customer trigger/channel pairs (34 send, 4 ask for approval). 62,598 sends; 132,033 held by an unattributed event. **(i) 0, (ii) 0, (iii) 0** |
| Point 3, the hold as an attack | Measured (T1 to T3 below). CLM-24 to CLM-26 |
| Implementer's open points | All measured (T4, T6 to T8). CLM-27 to CLM-31 |
| Differential against the last-round model | 300,000 claims: 226,490 identical, 73,510 divergent in 61 classes. In the 156 claims where only the implementation sends, the message is nested 33 to 64 levels deep: the model refuses past depth 32, while the implementation allows 64 (`claim_payload_hash.ts:29`). The contract sets no depth, so I judge these **not a blocker**. In the 30 where only the model sends, the implementation is stricter |
| Regression of round 2 | CLM-1, 2, 4, 5, 6 and 8 each reproduced as fixed. Fault matrix: 1,188 runs for the implementation and 1,188 for the model. **0 flags** |
| Totality and leaks | 150,000 junk inputs: 0 throws, 0 malformed effects, 0 plans without exactly one disposition. In 100,000 claims carrying markers: 37,609 owner tasks, **0 marker leaks, 0 phone-shaped ids** |
| Mutations | 55 of my own on the last round's code: **44 killed, 11 survived** (6 equivalent, 5 gaps to pin) |

## Status of CLM-15 to CLM-23

| Finding | Status | Evidence |
|---|---|---|
| CLM-15 (High) an opt-out naming another contact, from this contact's address in a raw form, dropped | **Closed** | Oracle (i) = 0 over every form, including no-break space, BOM, zero-width space, newline, display name, `mailto:` and trailing dot, each with `contact_id` set to another contact. Such an event is now unattributed and holds. A01, A02, A13 killed |
| CLM-16 (High) a stranger's event silently holds everyone, and lifting it voids every consent | **Closed as ruled.** Residual risks: CLM-24, 25, 26 and 28 | T1: a stranger's STOP gives `opt_out_uncertain` on 38 of 38 pairs with **1** task key (`claim:unattributed:event:e1`). After the clearing by id, 38 of 38 plans are byte-identical to the plan with no event, so no consent is voided. Ordinary reply, bounce, `contact_deleted` and raw opt-in each leave 38 of 38 identical. T2: 190 claims raised 190 times into **1** open task. Oracle (iii) = 0 |
| CLM-17 (Medium) one confirmation per contact, not per STOP | **Closed** for (a) to (d). Residual (Low): another contact's confirmation of the same STOP that is `failed` or `cancelled` does not block a second one. A replayed STOP (new id) gets its own confirmation (counsel's question, ruled as is) | Shared number: `sent`, `leased` and `dead` give `already_sent`; `failed` and `cancelled` give send. An opt-in after the STOP gives `opted_back_in`; an opt-in before the STOP, or after now, sends. A STOP 1 ms to 300,000 ms after now waits until the STOP's own instant; 300,001 ms gives `stop_not_found`. Due in 30 h: rescheduled once, then `window_passed` (no loop). S01 to S06 and X02 killed |
| CLM-18 (Medium) the alert's refusal keyed by an unverified subject | **Closed** | Alert `row_mismatch`: urgent task, `subject_id: null`, `dedupe_key: claim:owner_alert:row:row-1` |
| CLM-19 (Medium) ok without a message id re-sent; the bound rests on the lease | **Closed in the runner** (a). (b) to (d) stay binding (BR-6, BR-7, BR-9). Residual: CLM-29 | T8: an ok answer with an unusable id is `sent` with a null id and one task. R01 and R02 killed |
| CLM-20 (Medium) one message counted twice; dead rows counted as sends | **Closed, but over-corrected: CLM-27** | H01 to H03 and H06 to H09 killed |
| CLM-21 (Low) `claims` counts deferrals | **Open, registered limit.** It is now also a precondition of the CLM-24 fix | Unchanged |
| CLM-22 (Medium) silent refusals of unusable data | **Closed** | `claim_refused` tasks seen across the differential (for example `address_not_normalisable`, keyed `claim:contact:<id>:address_not_normalisable`). E04 and E05 killed |
| CLM-23 (Low) phone-shaped ids in tasks | **Closed** | 0 phone-shaped ids in 37,609 tasks. E03 killed |

## New findings

### CLM-24 (High at wiring; a wiring gate, not a merge blocker) The unattributed hold closes every claimed customer row for good

C3(b) turns a send, a deferral or a request for approval into the **terminal** skip `opt_out_uncertain` (`claim.ts:219-220`, `claim_effects.ts:227`). The runner then calls `markSkipped`, which closes the row.

Reproduction (T2): one reply, `{ kind: "reply", id: "evil-1", address: "Sam <zed@example.org>", text: "can you stop by friday" }`, standing while 5 rows of each of the 38 pairs are claimed:

| Measured | Result |
|---|---|
| Rows closed | **190 of 190** `skipped:opt_out_uncertain` |
| Owner-task raises | 190 |
| Open owner tasks | **1** (`claim:unattributed:event:evil-1`) |
| Rows re-queued after the clearing | 0: nothing in the contract or the runner re-queues them |

What it costs the business:
- Every follow-up claimed while one such event stands is lost: missed-call text-backs (leads), visit reminders, estimate follow-ups.
- The owner's one task says an event stands. It does not say how many rows died or which ones.
- That breaks invariant 7, "never lose the lead".

How easily it is set off:
- `classifyInbound` reads 14 of 20 ordinary short replies a construction customer sends as a STOP or an uncertain STOP: "Cancel tuesday, sorry", "when does the job end?", "stop by anytime", "the crew can stop at 4", "we'll end at 5", and others (T1b). The spec estimated "a few percent".
- Classes that **cannot** be attributed even after the write-time normalisation of BR-2:
  - a call from a withheld number, recorded as `inbound_contact` with a transcript that says "cancel" or runs past 4,000 characters (T1: holds 38 of 38);
  - an email from a non-ASCII or IDN address (T1, `josé@example.com` "can we end early": holds 38 of 38).
- Anyone who can email or call the business can set it off at will (CLM-26).

The alternatives are judged under point 3 below.

Requirement BR-1 below has the wording. Pins for the later task:
- `C3 b: a row held by an unattributed event is rescheduled, never closed`;
- `after the owner clears it, a held row sends`.

### CLM-25 (Medium; High at wiring without BR-3) An unattributed event without a safe id can never be lifted, and it raises one task per row

- The clearing matches `safeId(fields.id)` (`claim_attribution.ts:177-178`). An event with no id, or an unsafe one, therefore stands for ever: the owner cannot name it.
- Its task falls back to the row's key (`claim:<trigger>:subject:<subject>:opt_out_unattributed`). That is one task per claimed row, since real rows have distinct subjects.

Reproduction (T1): `{ kind: "inbound_contact", at, text: "cancel please" }` with no id. Result: `opt_out_uncertain` on 38 of 38 pairs with 24 distinct task keys. Adding `owner_cleared_opt_out` with no `clears_event_id` changes nothing.

A digits-only id (for example a provider's numeric message id) is clearable but gets the same per-row keys (T1, oracle). The binding fix is BR-3. Pins:
- `an unattributed event without an id holds and is keyed by the row` (stated);
- X04 (a digits-only event id stays clearable) is unpinned.

### CLM-26 (Medium) No bound on a flood

Measured, with one plan per claim (T3):

| Events (safe ids) | Effects in one plan | Distinct task keys |
|---|---|---|
| 1 | 2 | 1 |
| 1,000 | 1,001 | 1,000 |
| 10,000 | 10,001 | 10,000 |
| 99,999 | 100,000 | 99,999 |

What follows from it:
- The runner raises every one of these tasks on **every** claim. 190 claims under 99,999 events is about 19 million raises; the port de-duplicates them to 99,999 open tasks.
- At 100,001 events the list bound (`read.ts` `MAX_LIST_ITEMS`) makes every claim the fault `facts_incomplete`. Every customer row is retried and then dies with its own dead-letter task.
- If the reader's list for the owner alert also exceeds that bound, the alert fails too (urgent task, no alert).

Nothing in the contract bounds the number of unattributed events or tasks. BR-2 and BR-4 have the wording.

### CLM-27 (Medium) C14 treats `failed` and `dead` as "no transmission", but both can follow a delivery

C14 leaves out of every cap a key whose most blocking status is `dead` or `failed`. A `failed` attempt is not proof that nothing went:
- C13 records `sender_threw` for a sender that throws, including a provider answer lost after delivery.
- CLM-19 (b)'s sender ledger answers `outcome_unknown`, which the runner records as `sender_threw`.
- A `dead` row may have transmitted up to `max_attempts` times.

The round-2 review recommended keeping `failed` counted (CLM-20 b). The ruling went further.

Measured (T6):

| History given | Plan |
|---|---|
| Owner alert, 3, 10 or 50 earlier alert rows of this emergency, each `dead` | **send** each time |
| The same, each `failed` | **send** each time |
| The same, each `sent` or `queued` | `attempt_limit_reached` |
| `missed_call` (sms), 5 other keys to this contact in the last day, `failed` or `dead` | **send** |
| The same, `sent` | `cap_reached` |

What it means:
- The alert's attempt limit, the only per-emergency bound in the planner, no longer bounds attempts that die. Alerts to the owner are then bounded only by whatever creates alert rows (BR-8), at up to `max_attempts` transmissions per row.
- A customer's daily and cross-function caps ignore messages that may well have been delivered.
- The owner's tasks stay bounded: the alert's task key is one per emergency.

H01 and H02 (the earlier rule) are killed, so the frozen tests pin this ruling. A change needs a ruling from Bobby. Until then it is registered (rows below), with BR-8.

### CLM-28 (Low) The clearing of an unattributed event has none of the engine's checks

`scopeEvents` lifts an unattributed event when any record of kind `owner_cleared_opt_out` names its id (T4). The clearing still lifts:
- with a stranger's raw address, or naming another contact;
- dated a year after now, or before the event;
- with an unparseable `at`, or no `at` at all (a malformed record);
- when two events share the id: one clearing lifts both.

The engine's rule for attributed events refuses a clearing in the future, one before the event, and a shared id (`stops.ts` `ownerClearedSet`; T4 confirms it).

Can someone forge a clearing?
- They must be able to write the kind `owner_cleared_opt_out`, which E-23 reserves for the owner console.
- They must also know the id of a real event that cannot be attributed. With server-generated UUIDs they cannot.
- So it is Low, provided BR-3 and BR-5 hold.

Mutant A07 survives: no test pins that only that kind clears, and the implementation does check the kind. Pin it: `a record of another kind carrying clears_event_id clears nothing`.

### CLM-29 (Low) `sent_without_message_id` is raised before `markSent`; a failing task port re-sends

The runner raises the task, then calls `markSent` (`claim_run.ts:243-253`). Measured (T7): the sender answers ok with an empty id, and the owner-task port throws on that task.

| Lease statement | Transmissions | End of the row |
|---|---|---|
| Increments `claims` | **5**, both `missed_call` and the owner alert | `dead:claim_limit` |
| Does not increment it | **40 of 40**, never closed | still queued |

A sender that de-duplicates on the key delivers once. Calling `markSent` first would lose a task, but not deliver twice. The bound is BR-6 together with BR-7, plus the E-26 fallback (BR-9). Mutant R03 (raise after `markSent`) survives, so the order is unpinned.

### CLM-30 (Low) An attributed uncertain STOP cleared from the console without the event's address is never lifted (`stops.ts:302`)

The behaviour is real (T4), and it is fail-closed: one contact over-held, with the owner's task left open.

| The clearing (`owner_cleared_opt_out`) | Result |
|---|---|
| Names the contact, no address | `opt_out_uncertain`: never lifted |
| Neither contact nor address | The planner leaves it out as an unattributed, irrelevant event: never lifted |
| Carries the event's address (in any normal-form spelling) | Lifted |
| Event and clearing both without an address, both naming the contact | Lifted |

This is the owner console's task (BR-5), not the planner's. `stops.ts` predates this unit and was not changed.

### CLM-31 (Info)

- `runClaim` rejects with a `TypeError` on a null or undefined row. A row whose `id` getter throws rejects with that getter's text. The row comes from the lease statement (BR-10).
- The sender's answer is read through its prototype. Class instances with getters are accepted; `ok` must be exactly `true` (`"true"`, `1` and a Promise are failed attempts). Mutant R06 (own properties only) survives.
- An unattributed event whose `at` is missing, unparseable or in the future still holds. That fails closed, but the hold has no age bound.
- A15 (an unattributed event whose kind is not text holds) survives: the left-out rule for a malformed kind is unpinned.

## Point 3, in plain words

1. **Is the rule as built safe to wire? No.** It is safe for compliance: in 300,000 claims nothing was sent while an opt-out-relevant event stood that could not be attributed. It is not safe for the business:
   - Each such event silently ends every customer follow-up claimed until the owner clears it, for good (190 of 190 rows, 1 task).
   - A flood multiplies the tasks without any bound (CLM-26).
   - An event without a safe id cannot be cleared at all (CLM-25).
   - The rows are closed as `skipped`, so nothing brings them back.
2. **Defer, don't close.** A row held this way must be rescheduled to a re-check time (for example 1 hour, bounded by the candidate's `latest_at` and the trigger's window), not closed. When the clearing comes, it then simply sends. That needs CLM-21's reset, or deferrals kill the row after `MAX_CLAIMS - 1` reschedules (with a dead-letter task per row).
3. **Hold nothing and only tell the owner?** That is the better rule for the business. It is a compliance call, not an engineering one:
   - The person behind an event we cannot attribute may be one of our contacts writing from an address we hold no normal form for (a second email, an IDN address), or a caller with a withheld number.
   - Holding everyone protects that person only by stopping everyone.
   - My recommendation: defer-not-close as the engineering default (BR-1), write-time attribution (BR-2), and counsel to decide whether events with **no usable address at all** (withheld caller id) hold anything (question Q1).
4. **What the readers and writers must do for the rule to be safe** is BR-1 to BR-5 below: the class of events that cannot be attributed must be rare and named, every event must carry a server id, and the reader must bound what it hands on.

## Rows for `docs/limitations.md`

```markdown
### 2026-11-21: the follow-up engine's claim-time planner (E-21, E-22, E-24 to E-27), lane `lane/claim` at `316f240`

**Layer: implemented and tested in simulation only. Not wired**: no queue table, lease statement,
sender adapter, facts reader, inbound writer or owner-console path calls it. Nothing has been sent.
Proving commands (in a copy of `316f240`): `pnpm exec vitest run tests/unit/automations` (1342 of
1342), `pnpm lint`, `pnpm typecheck`; `pnpm boundaries` in the lane (`import boundaries: ok`).
Reviews: `stages/07_review/output/2026-11-21-claim-planner-security-review.md`, `...-round2.md`,
`...-final-check.md` (APPROVED for the gate as an un-wired module, with the requirements below).

Registered limits (true of the code as merged):
- L1 (CLM-24, High at wiring) An inbound opt-out-relevant event that cannot be attributed to a contact
  (a STOP or opt-out kind, or inbound words read as a STOP or an uncertain STOP, or text over 4,000
  characters) turns every customer send, deferral and approval request into the TERMINAL skip
  `opt_out_uncertain` until the owner clears that event by its id. The rows are closed, not re-queued;
  the owner gets one task per event and no count of the rows lost. Measured: one event, 190 of 190
  claimed rows closed, 1 task. Ordinary replies trip it ("cancel tuesday", "when does the job end?").
- L2 (CLM-25) Such an event without a safe id can never be cleared, and its task is keyed per row.
- L3 (CLM-26) The number of such events, and so of owner tasks, is unbounded; more than 100,000 events
  in a read makes every claim the fault `facts_incomplete`.
- L4 (CLM-27) Rows of another key whose most blocking status is `failed` or `dead` count against no
  cap, nor against the owner alert's attempt limit, although a failed attempt may have been delivered
  (a lost answer). The alert's attempt limit no longer bounds attempts that die.
- L5 (CLM-28) The clearing of an unattributed event is not checked for time, address or a shared id.
- L6 (CLM-29) A delivery without a message id raises its owner task before `markSent`; if the task port
  fails the message is transmitted again under the same key (up to MAX_CLAIMS = 5 times when the lease
  counts claims; without bound when it does not).
- L7 (CLM-21) `claims` counts deferrals: a row rescheduled more than 4 times is dead (claim_limit).
- L8 (CLM-17 residual) Another contact's confirmation of the same STOP that is `failed` or `cancelled`
  does not block a second confirmation to a shared number; a STOP replayed under a new id gets its own.
- L9 (CLM-30) An uncertain STOP is lifted by the owner's clearing only when the clearing carries the
  event's address; a console clearing without it lifts nothing.
- L10 Re-sends are bounded only by the lease statement incrementing `claims` and by a sender that
  de-duplicates on the idempotency key (CLM-19); neither exists yet.

Binding on the parts not yet built (none of them exists; each needs its own test against the real part):
- BR-1 (the queue task; a WIRING GATE) planClaim is not wired to a queue until a row held by an
  unattributed event (C3 b) is rescheduled to a re-check time, bounded by the candidate's latest_at and
  the trigger's window, and never closed with markSkipped; with CLM-21's reset (a written return to the
  queue sets claims to 0) so that the deferrals do not kill it. This amends C3 b and needs frozen tests.
- BR-2 (inbound writers) Store every address in normal form beside the raw text: E.164 for phones,
  the addr-spec of a From header (display name, angle brackets and `mailto:` removed, lower case).
  Attribute every event to every contact holding that address. An event that still cannot be
  attributed raises one owner task at write time. Repeats from one source are aggregated, so a flood is
  one task per source per day, not one per event. Never write the kinds `owner_cleared_opt_out`,
  `owner_console_opt_out` or `opt_in`, and never copy a provider's field (such as `clears_event_id`)
  into an event.
- BR-3 (every event writer) Every event id is generated by the server, unique, a safe id that is not
  digits only, and never a provider-supplied id.
- BR-4 (the facts reader) Hand every customer claim every un-cleared unattributed opt-out-relevant
  event and every `owner_cleared_opt_out`, and keep each list below 100,000 items. Hand the owner alert
  its own events (E-22), not the unattributed ones.
- BR-5 (the owner console) Only the console writes `owner_cleared_opt_out`, `owner_console_opt_out`
  and `opt_in` (a writer column the reader checks). A clearing carries the cleared event's id, its
  contact id and its address exactly as stored (normal form), and is dated now. The console refuses an
  opt-out it cannot normalise.
- BR-6 (the lease statement) Increment `ClaimQueueRow.claims` on every lease, in the same write.
  Reset it to 0 on a written return to the queue (reschedule, markFailed, the approval release).
- BR-7 (the sender adapter) A ledger unique on the idempotency key, written before transmitting. An
  unknown outcome is never transmitted again under the key.
- BR-8 (the alert scheduler) At most max_sends_per_trigger (3) alert rows per emergency, whatever their
  outcome: the planner no longer counts failed or dead alert rows (L4).
- BR-9 (the worker) The E-26 fallback when the owner-task port fails. Today that failure leaves the
  row leased, and for a delivery without a message id it re-sends (L6).
- BR-10 (the lease statement) Hand the runner the row as a plain record of data properties: a null
  row, or a getter that throws, makes runClaim reject.

Questions for the owner and counsel (open):
- Q1 An inbound opt-out-relevant event we cannot match to a contact (a withheld number, an address we
  cannot read): should it hold every customer message (deferred, BR-1) until the owner looks, or hold
  nothing and only tell the owner? It is a compliance choice. Holding costs every follow-up in the
  window; not holding may message the person who said stop.
- Q2 Which words make an uncertain STOP? Measured: 14 of 20 ordinary short replies of a construction
  customer hold today.
- Q3 Should a message that failed or died (it may have been delivered) count against the caps and the
  alert's three attempts?
- Q4 STOP confirmation: one per STOP event, or one per address in the window, when a STOP is replayed
  or another contact's confirmation failed?
- Q5 Non-ASCII and IDN addresses: refused with an owner task today. Supported, or refused?
- Q6 MAX_CLAIMS = 5 counting only leases that end with no written disposition (CLM-21): agreed?
```

## Volumes

| Probe | Volume | Result |
|---|---|---|
| Oracle (`tests/probe/oracle.test.ts`, my own address table written by hand from C1 and C2: 7 bases; 21 phone forms and 13 email forms each; 5 junk values; `contact_id` absent, null, `""`, this contact, another contact or a phone-shaped id; 1 to 4 events; 10 % with a listed address in raw form) | 300,000 claims, seeds 1 to 300,000 | 62,598 sends; 7,487 requests for approval; 132,033 held. (i) 0, (ii) 0, (iii) 0. My loose oracle had 242 hits, all one class: the event is in E.164 and the contact lists that number only in a raw form (ruling 4, the first review's open question 2; contract-conformant) |
| Differential against the last-round model (20 operators, 7 hashers, frozen, prototype-less and proxy wrapping) | 300,000 claims | 226,490 identical; 73,510 divergent in 61 classes. 156 where only the implementation sends (depth 33 to 64, judged); 30 where only the model sends (the implementation is stricter: a history row with a bogus status is `invalid_input`; `contact_deleted` among the contact's events is `contact_erased`). The largest class (30,529, plus the other `(tasks differ)` classes) differs only in owner tasks: the implementation names no subject before C6 and none on the unattributed task (C8); the model names more. Skip-against-skip classes are judged by class, not claim by claim |
| Fault matrix (9 scenarios × 11 ports × throw, reject and up to 7 malformed answers × call 1 to 3) | 1,188 runs, run through both the implementation and the model | 0 cases of two writes, two transmissions, `markSent` without ok, a bad error code, an alert written before its task, or a leak. 69 rejections each, all from a queue, task-port or clock failure |
| Totality | 150,000 junk inputs; 7 junk rows and 2 junk options through the runner | 0 throws, 0 malformed. Runner: CLM-31 |
| Leaks | 100,000 claims with markers in texts, addresses, facts, ids and hasher errors | 37,609 tasks; 0 leaks; 0 phone-shaped ids |
| Targeted (T1 to T8, CLM-18, C11 rules) | about 900 plans and 300 runs | As cited above |
| Mutations | 55 mutants × the claim test files (about 1,100 tests each) | 44 killed, 11 survived |

## Mutations

All are my own, on the last round's code (`scripts/mutate_final.py`). They ran against the claim test files in a clean copy restored after each mutant. The baseline had 0 failures.

| Killed (44) | Assertions failed |
|---|---|
| A01 attributed by contact id dropped | 10 |
| A02 raw address compared as a normal form | 109 |
| A03 another's event treated as unattributed | 15 |
| A04 / A05 / A06 an unattributed definite / over-long / uncertain event does not hold | 63 / 4 / 20 |
| A08 any clearing lifts every event | 4 |
| A09 task keyed per row | 31 |
| A10 over-long text of any kind holds | 3 |
| A12 a contact-address item without an address passes over | 5 |
| A13 address not handed on in normal form | 10 |
| A14 an irrelevant unattributed event reaches the engine | 12 |
| H01 / H02 failed / dead counted (round 2) | 4 / 8 |
| H03 sent ranks lowest | 3 |
| H05 own in-flight rows stay | 490 |
| H06 no C14 reduction | 11 |
| H07 last row of equal rank | 1 |
| H08 history addresses raw | 1 |
| H09 the confirmation reads the reduced history | 1 |
| P01 a deferral or approval request not held | 4 |
| P02 the hold over a refusal | 5 |
| P05 blank business name sent | 4 |
| P06 only the first event told | 4 |
| E01 task urgent | 22 |
| E02 every task keyed by the row | 31 |
| E03 phone-shaped ids allowed | 5 |
| E04 address refusal keyed per row | 14 |
| E05 refusals of unusable data silent | 37 |
| E07 the alert's dead-letter reason | 3 |
| E08 the task names the contact | 21 |
| R01 a truthy `ok` | 2 |
| R02 an over-long id recorded | 2 |
| R04 a made-up code recorded | 1 |
| R05 a rejected read is a skip | 4 |
| S01 another row in flight does not block | 4 |
| S02 an opt-in at the STOP's instant counts as after it | 1 |
| S03 no clock tolerance | 2 |
| S04 template not trimmed | 5 |
| S05 any trigger's row blocks | 1 |
| S06 tolerance doubled | 1 |
| X02 no `opted_back_in` | 2 |
| X03 task detail | 21 |
| X05 own dead row left out | 5 |

| Survived (11) | Reading | Pin for a later task |
|---|---|---|
| A07 any record carrying `clears_event_id` clears | **Gap** (CLM-28) | `a record of another kind carrying clears_event_id clears nothing` |
| A15 an unattributed event whose kind is not text holds | **Gap** | `an unattributed event whose kind is not text holds nothing` |
| R03 `sent_without_message_id` raised after `markSent` | **Gap** (CLM-29: the order is a choice to make, then pin) | `the order of the task and markSent for a delivery without an id` |
| R06 the answer read as own properties only | Gap (adapters returning class instances) | `a sender answer that is a class instance with getters is read` |
| X04 a digits-only event id no longer clearable | Gap | `an unattributed event with a digits-only id is cleared by it` |
| A11 a listed raw address among the contact's forms | Equivalent (a normal form never equals a raw text) | none |
| H04 own-key rows enter the reduction | Equivalent (the filter keeps them anyway) | none |
| P03 the long-text hold replaces the engine's own `opt_out_uncertain` | Equivalent (same skip, same task) | none |
| P04 the long-text hold for the alert | Equivalent (the alert's `over_long` is always false) | none |
| E06 subject not nulled on `sent_without_message_id` | Equivalent (the runner's about has no subject) | none |
| X01 a non-text clearing id | Equivalent (a Set lookup of a string never matches it) | none |

## Not checked

- No whole-suite run: only `tests/unit/automations` (1342) and the claim files. No wall-clock measurement; I counted operations.
- No real queue, database, lease statement, sender, provider, inbound writer, facts reader or owner console. Every runner result is against in-memory ports. CLM-24 to CLM-26 depend on writers and a reader that do not exist yet.
- `libphonenumber-js` beyond North American numbers. IDN and non-ASCII addresses only as refusals.
- The 61 divergence classes were judged by class and sample (3 seeds each), not claim by claim.
- The existing engine (`decide.ts`, `stops.ts`, `caps.ts`, `consent.ts`, `read.ts`) was read where the planner relies on it, not re-reviewed.
- The last-round author's 60-odd model mutants were not ported (their summary says all killed; unverified).
- The corpus of customer replies (T1b) is mine, 20 lines, not real traffic.

## Where the evidence is

Everything is under `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/claim_final_l4RF54/`.

- **`copy/`** is HEAD with the model in `copy/src/domain/automations/engine/model_r3/` (imports rewritten only). Probes are in `copy/tests/probe/`:
  - `gen.ts`, `oracle.test.ts`, `diff.test.ts` (replay seeds with `SEEDS=… DUMP=1`);
  - `targeted.test.ts`, `faults.test.ts`, `totality.test.ts`, `extra.test.ts`.
- **Outputs:**
  - `oracle_0.json` to `oracle_2.json`, `diff_0.json` to `diff_2.json`, `diff_summary.txt`;
  - `targeted.log`, `faults.log`, `totality.log`, `totality2.log`, `extra.log`;
  - `auto.log`, `lint.log`, `tc.log`.
- **Mutations:** `scripts/mutate_final.py`, `mutations_final.log`, and `mut/` (the restored mutation copy).
