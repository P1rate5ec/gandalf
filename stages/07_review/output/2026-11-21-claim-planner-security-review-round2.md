# Security review, round 2: the follow-up engine's claim-time planner (E-21, E-22, E-24 to E-27)

Date: 2026-11-21. Reviewer: third of three roles. I wrote neither the tests nor the code.
Under review: lane `var/wt/claim`, branch `lane/claim`. First implementation `edcb2b5`, first review `760efcd`, round-2 RED tests and amended contract `a289502` (frozen), round-2 implementation `ef9c5af` (HEAD).
The lane was not modified: `git status --short --ignored` is clean apart from `node_modules`, and HEAD is still `ef9c5af`. All probes ran in copies made with `git archive` under this directory.

## Verdict: APPROVED WITH FIXES (one last round)

Round 2 does what it was asked. CLM-1 is closed for its own shape: no send in 400,000 claims for an opt-out naming no contact. CLM-2 and CLM-4 to CLM-8 are closed, and the fault matrix is clean. Every mutant of the authors' that I ported to the real code dies.

It must not reach a queue or a sender yet, because rule C3, as amended, is wrong in both directions:

- **CLM-15 (High).** An opt-out that names another contact, sent from one of this contact's own addresses in a form with no normal form, is dropped, and the message goes. Round 2 made this worse than round 1. The CLM-10 fix (ASCII-only trimming) took the normal form away from no-break-space and byte-order-mark forms. Round 1 held those forms; round 2 sends them. This is the only class where the implementation sends and the reference model does not (116 claims).
- **CLM-16 (High).** C3(c) has no bound. One event that cannot be attributed (for example an email whose From header carries a display name, sent by a stranger) holds every contact the facts reader hands it to.
  - A STOP closes 34 of 34 customer trigger/channel pairs as `opted_out`, permanently and with no owner task.
  - The owner cannot lift it, except by writing an opt-in for the stranger's exact raw text, and that then voids every contact's earlier consent.
  - An ordinary reply from a stranger ends 31 of 34 sequences.
  - Anyone who can email the business can trigger it.

Both are contract rules, so the frozen tests pin them. Each has an exact fix below, and the fixes need an amended C3, re-opened tests and one ruling from Bobby (CLM-16, option 1 or 2). Six Medium findings each have an exact rule. All of it fits in one round. Nothing is exposed today: the unit is wired to no queue and no sender.

## What was checked, in short

| Area | Result |
|---|---|
| Gaming | `git diff --name-status a289502 ef9c5af`: only the eight `claim_*.ts` implementation files, `M`. No test, no `tests/support/claim_world.ts`, no contract, no existing engine file (`decide`, `idempotency`, `stops`, `consent`, `caps`, `read`). No probe file remains: `git status --ignored` lists nothing but `node_modules`, and `git log --all` holds no probe path. No test-shaped branch: the only literals added are reason codes, the key prefix and module paths |
| Gates | In my copy: `pnpm lint` clean (1016 files); `pnpm typecheck` clean; `tests/unit/automations` 1159 of 1159; the 13 claim files 834 of 834. `pnpm boundaries`, run read-only in the lane: `import boundaries: ok` |
| CLM-1 oracle | 400,000 claims, 70,550 sends. 0 sends for CLM-1's shape. 16,568 sends hit two other classes (CLM-15 and open question 2) |
| Over-broad direction | Measured across all 34 sending customer trigger/channel pairs (CLM-16) |
| Differential | 400,000 claims against the round-2 model. Identical 372,525; divergent 27,475 in 126 classes. 121 claims where only the implementation sends: 116 are CLM-15, 5 are the implementation being right |
| Faults | 2,352 faulted runs (implementation and model side by side), plus 42 multi-claim sequences under persistent faults. No disposition without a cause, no `markSent` without an ok answer, the alert's task always before the queue write. The bound on transmissions depends wholly on the lease statement (CLM-19) |
| Totality and leaks | 150,000 junk inputs (throwing proxies, revoked proxies, getters, prototype-less, symbols, big integers): no throw, no malformed plan. 100,000 claims carrying markers: no inbound text, address, payload or thrown text in any non-send effect. 614 owner tasks name a phone-shaped id |
| Mutations | 48 of my own on the round-2 code: 35 killed, 13 survived (4 equivalent, 9 gaps to pin). 10 of the authors' ported by intent to the real code: 10 killed. 4 fix probes |

## Status of CLM-1 to CLM-14

| Finding | Status | Evidence |
|---|---|---|
| CLM-1 (High) opt-out with no normal form, naming no contact, dropped | **Closed for that shape.** Two residuals remain: **CLM-15** (the same event naming another contact) and open question 2 (a listed address with no normal form; untouched by ruling 1, 638 oracle hits) | Oracle: 0 hits of class `unattributable`, 0 of `contact_id`. Mutant X1 killed (67 assertions) |
| CLM-2 (High) runner closes an alert with no task | **Closed** | Fault matrix: every runner refusal of the alert raises its urgent task first. M33, M34, F5 killed |
| CLM-3 (Medium) STOP confirmation sends anything, any time | **Closed for every probe in the first review.** Residual: **CLM-17** | Probes for occurrence, template, facts, age (exactly 24 h confirmed, 24 h + 1 ms refused), `latest_at` and `due_at`: all right. M07, M40, M41, M43, M46 and S2, S4 killed |
| CLM-4 (Medium) faults closed as terminal skips | **Closed** (hasher and facts faults are `failed`, retried, then dead with a task). Residual: a reader that resolves `{}` or a facts record without a candidate is a terminal `invalid_input` (contract-conformant; part of **CLM-22**) | Persistent hasher or reader fault: 3 attempts, then `dead:retry_limit`, 1 task (alert: 4 urgent raises on one key) |
| CLM-5 (Medium) unbounded re-claims | **Closed in the planner, open at the queue.** When the lease statement increments `claims`, persistent faults stop at 5 transmissions. When it does not, 40 of 40 (unbounded). See **CLM-19, CLM-21** | Persistent-fault table below |
| CLM-6 (Medium) a retry after a recorded failure is never sent | **Closed.** `queued`, `leased`, `pending_approval`, `approved`, `failed`, `cancelled` → send; `sent`, `skipped`, `dead` → `already_sent`, for `missed_call`, `owner_alert` and `keyword_answer`. Residual: the double send rests on the sender alone (**CLM-19**) | B3, B4b killed |
| CLM-7 (Medium) surviving mutants | **Closed** for R36, R75, R76, R77, R79, R80, A41, R53, R44, R45 and R11 (all killed now). R20 is partly closed: `safeId` still admits a phone number (open point, Low) | Authors' runs and my ports |
| CLM-8 (Low) dedupe keys | **Closed** as ruled. The port's meaning is stated in `ClaimOwnerTaskPort`. Residual: **CLM-18** (the alert's refusal keyed by an unverified subject) | M13, M14, M15 killed |
| CLM-9 (Low) blank business name | **Open (Low).** The alert goes with `sender: "   "` or `""` | FIX-E (trim, blank becomes null) passes all 834 frozen tests |
| CLM-10 (Low) Kelvin sign, Unicode trim | **Closed in code, unpinned** (M26 and M27 survive). It caused CLM-15's regression, and it silently refuses international addresses (CLM-22) | T14 |
| CLM-11 (Low) ok without a message id | **Open, raised to Medium in CLM-19.** Recorded as `sender_threw` and re-sent: 3 deliveries in 3 attempts | FIX-D passes all 834 frozen tests |
| CLM-12 (Low) records the planner cannot copy | **Closed** (an uncopyable customer event is `invalid_input`; an alert behind an accessor is read field by field). M11 survives: pin it | Differential: 5 alerts behind an accessor on a part never read: the implementation sends, as ruling N3 asks |
| CLM-13 (Low) cost and cohesion | **Unchanged.** Two copies of the inbound kinds (`stops.ts`, `claim_facts.ts`), down from three. Two phone readers (`claim_normalise.ts`, `contact/phone.ts`). No per-claim phone cache. `NotPlainData` is no longer exported | Read |
| CLM-14 (Low) leaks by design | **Partly closed.** The reader's error is no longer thrown on. `ClaimRunResult.effects` still carries the send payload; `safeId` still admits phone numbers; `applyClaimEffects` is still exported | Leak fuzz |

## New findings

### CLM-15 (High) An opt-out naming another contact, from this contact's address in a form with no normal form, is dropped; round 2 regressed it

C3 as amended leaves an event out when "it names another contact and (b) does not hold (whether or not its address has a normal form)". Rule (b) compares normal forms only. So two events that differ only in formatting are treated differently:

- a STOP attributed to contact B from `+12025550123` holds contact A, who lists that number;
- the same STOP from `2025550123`, ` +12025550123` or `Pat Example <pat.example@example.com>` does not hold A, and A is sent the message.

Minimal reproduction: `claimFor("new_lead_not_reached")` plus one event, `{ kind: "owner_console_opt_out", at: now - 1 h, id: "e1", address: X, contact_id: OTHER_CONTACT_ID }`:

| X | Round 1 (`edcb2b5`) | Round 2 (`ef9c5af`) | Reference model |
|---|---|---|---|
| `+12025550188` + U+00A0 | skip `opted_out` | **send** | skip `opted_out` |
| U+FEFF + `+12025550123` | skip `opted_out` | **send** | skip `opted_out` |
| `2025550123` | send | **send** | send |
| `Pat Example <pat.example@example.com>` | send | **send** | send |

The first two rows are a regression. The round-2 ASCII-only trim (the CLM-10 fix) took away the normal form of addresses that `trim()` used to repair, and C3 then drops them because they name another contact.

Volume:
- Oracle (400,000 claims): 17,463 hits of this class, across every form with no normal form (bare national digits, punctuation, doubled country code, `001`/`011` prefixes, extension, `tel:`, full-width, no-break space, zero-width space, BOM, newline, display name, angle brackets, `mailto:`, trailing dot).
- Differential: 116 claims where only the implementation sends (seeds 2001, 5296, 11607, 16978, 18116, 18841 and 41838, 52097, 69590, 92273, 92732, 100834).

Why it is likely in this business: contacts at one general contractor share an office line and an `office@` mailbox, inbound email From headers carry display names, and the owner types numbers into the console. An opt-out is a fact about the address, and the contract's own rule (b) already says so for normal forms.

Exact fix, in `claim_facts.ts` `isContacts`, replacing its last two lines:

```ts
if (!event.normal_address) return true;   // cannot be shown to be another's address
return false;                              // names another contact, normal form, not this contact's
```

Tried as probe FIX-A: it fails 23 frozen assertions, the very ones mutant X2 kills (`review_scope` 15, `scope` 6, `normalise` 1, `sweep` 1). Those pin the opposite rule. C3's sentence "(whether or not its address has a normal form)" must be struck, and those cases re-frozen as `opted_out`.

Pins:
- `C3: an opt-out naming another contact from this contact's address in a form with no normal form holds`, one case per form above, the no-break-space and BOM cases included;
- `C1/C2: ASCII-only trim does not shrink what holds`, the round-1 shapes above.

The fix widens what holds. Its cost is bounded only together with CLM-16.

### CLM-16 (High) C3(c) has no bound: one stranger's event silently holds every contact, and lifting it voids every consent

C3(c) keeps every event that names no contact and whose address has no normal form, of every kind, for every customer trigger. Whether this reaches every contact depends on the facts reader, which is not written yet. For CLM-1's fix to work at all, the reader must hand such events to every claim, because they cannot be matched to anyone. That makes it a global hold by construction.

Measured over the 34 sending customer trigger/channel pairs, one event at `now - 1 h`:

| The one event | Result over 34 pairs | Owner tasks |
|---|---|---|
| `stop_keyword` from `2025550166` (a stranger's bare digits) | `opted_out` 34 | **0** |
| ... plus `owner_cleared_opt_out` naming it | `opted_out` 34 (the owner cannot lift a definite STOP) | 0 |
| ... plus `opt_in` from `+12025550166` | `opted_out` 34 (the opt-in is not the same text) | 0 |
| ... plus `opt_in` from `2025550166` | `no_consent` 34: lifted, but `consentVoidUntil` voids every consent recorded before the stranger's STOP | 0 |
| `inbound_message` "unsubscribe" from `Sam <sam.someone@example.org>` | `opted_out` 34 | 0 |
| `reply` "can you stop by friday" from the same sender | `opt_out_uncertain` 34 | 22 distinct keys (one per trigger and subject) |
| ... plus the owner clearing it by name | send 34 | 0 |
| `reply` "thanks, see you" from the same sender (an ordinary email) | **`stopped` 31**, send 3 | 0 |
| over-long inbound text from the same sender | `opt_out_uncertain` 34 | 22 |
| control: the stranger's STOP in E.164 | send 34 | 0 |

How long it holds: for ever. A definite STOP is lifted only by a later `opt_in` with the identical raw text. E-23 makes that an owner-console act, and it records a consent for a stranger. Even then, consent recorded before the STOP stays void for every contact. Every claimed row in the meantime is closed for good (skip), and `opted_out` and `stopped` tell no one.

Who can cause it: anyone who sends the business an email, if the inbound email writer stores the From header as given. Round 1 had the same hold only for events with no address at all, which inbound writers do not produce. Round 2 extends it to every raw-form address. (`contact_deleted` or a bounce with neither contact nor address already held everyone in round 1: `contact_erased` 34, `address_unusable` 34.)

Exact fix, for Bobby to choose. Option 1 is the root cause; option 2 is the planner's bound and is needed with option 1 anyway.

1. **At write time (binding on the inbound writers and the console, an addition to E-25).**
   - Every event is stored with its address in normal form (the raw text kept beside it for audit), and attributed to every contact holding that address.
   - An inbound event that still cannot be normalised or attributed raises one owner task at write time ("an opt-out we cannot match").
   - The console refuses an opt-out it cannot normalise (open question 5 of the first review).
2. **In the planner (C3 amended again).**
   - (a) An event kept only under (c) is kept only when it is opt-out-relevant: `stop_keyword`, `opt_out`, `owner_console_opt_out`, `opt_in`, and inbound kinds whose words classify as a STOP or an uncertain STOP, or whose text is over-long. Any other kind (a reply, `contact_deleted`, a bounce, record-state kinds) is left out.
   - (b) Events kept only under (c) never make a definite or silent skip. The planner decides without them; if that decision would send, defer or ask approval, the plan is the skip `opt_out_uncertain` with one task per event, `dedupe_key: claim:unattributed:event:<event id>` (a safe id, else the row's key). A thousand claims then make one task, not a thousand.
   - (c) An `owner_cleared_opt_out` naming such an event lifts it whatever its kind. The planner drops it before `decide()`, so it voids no consent.

Needs: C3 rewritten, an `OwnerTaskReason` or dedupe form for the unattributed event, frozen tests, and a rule in the facts reader's contract on which events it hands each claim. Pins:
- `C3: a stranger's un-attributable STOP holds as uncertain with one task, and the owner's clearing by name lifts it without voiding consent`;
- `C3: an un-attributable ordinary reply stops nothing`.

### CLM-17 (Medium; for Bobby and counsel) "One confirmation per STOP" holds per contact, not per STOP

| Probe (C11) | Plan |
|---|---|
| Two contacts share `+12025550123`. The STOP is attributed to A and A's confirmation is `sent`. A row for B under B's key | **send** (a second confirmation to the number) |
| `opt_in` (START) for the address after the STOP, before the claim | **send** ("you are unsubscribed" after they re-subscribed) |
| The provider replays the STOP as a second event two minutes later (new id); one row per event | send, then send (two confirmations) |
| STOP dated 1 ms or 2 s after `now` (worker clock behind the inbound writer's) | `stop_not_found`, terminal: the confirmation is lost |
| `due_at` 30 h ahead | reschedule, then `window_passed` at the reclaim (no send past the window; no loop) |
| `latest_at` before `due_at` | reschedule, then `window_passed` |
| `stop_confirmation_template_id: "  "` with `template_id: "  "` | send (a blank id is "text") |

Exact rules, in `claim_stop_confirmation.ts`:
- (a) `already_sent` when history holds any `keyword_answer` row whose `subject_id` is the STOP's id, whatever its contact or key, in a blocking or in-flight state. This needs the reader to return it.
- (b) The skip `stop_not_found` (or a new `opted_back_in`) when an `opt_in` for the address is later than the STOP and recorded by now.
- (c) A STOP dated after `now` by at most a small tolerance (counsel's number; for example 5 minutes) is a wait until its instant, not a terminal skip.
- (d) The configured template id is `text()` after trimming.

Whether a replayed STOP (a new id) gets a second confirmation is counsel's call. Today it does. Frozen tests: one per rule.

On the order the implementer chose, `confirmation_not_configured` after `already_sent`: it is right. A replayed row for a STOP already confirmed should not tell the owner the confirmation is unconfigured. It also sits after `window_passed`, so a STOP older than 24 hours raises no task about the missing configuration. That is acceptable, since the next fresh STOP raises it. Pin the order (mutant M42 survives).

### CLM-18 (Medium) The owner alert's refusal task is keyed by the unverified candidate's subject

`aboutOf` takes `subject_id` from the fresh candidate before C6 has bound the candidate to the row. Reproduction: `claimFor("owner_alert")` whose fresh candidate's subject is another emergency's (`OTHER_SUBJECT_ID`), as a faulty facts reader would hand it. The result is the skip `row_mismatch` with an urgent task `subject_id: OTHER_SUBJECT_ID` and `dedupe_key: claim:owner_alert:subject:OTHER_SUBJECT_ID`.

If that other emergency has an open task, the de-duplicating port (`ClaimOwnerTaskPort`: "updates that task's detail and opens nothing") merges the two. The claimed emergency's row is then closed, and no task names it. C6 stops the wrong send, but its notice goes to the wrong emergency.

Exact fix: for a refusal before C6 has passed, and for `row_mismatch` itself, the task's `subject_id` is null and its key is `claim:owner_alert:row:<row id>`. Probe FIX-C fails one frozen case, `claim_owner_alert.test.ts:478` ("the row is not this candidate's", which expects `SUBJECT_ID`). Amend that case. (My probe also nulled `address_changed`, which is already bound by the key; keep that one as it is.) Pin: `an alert row refused as row_mismatch names no subject and is keyed by its row`.

Answer to the implementer's open point. A distinct emergency's task can be swallowed only this way, or when the row id, the subject id and the key are all unsafe (`claim:owner_alert:unknown`). With the schema's UUID ids that cannot happen. The row-id fallback after an unreadable facts read gives two tasks for one emergency, which is harmless over-notice.

### CLM-19 (Medium) Lost answers and ok-without-id are re-sent; the bound rests on the lease statement

Persistent-fault sequences: one row, the lease expiring after each run, a sender with no idempotency of its own, `max_attempts` 3.

| Persistent fault | `claims` incremented | `claims` never incremented (stays 1) |
|---|---|---|
| `markSent` throws, sender ok (customer and alert) | 5 deliveries, then `dead:claim_limit`, 1 task | **40 of 40 deliveries, never closed** |
| Sender answers `ok` with no message id | **3 deliveries**, `dead:retry_limit` | 3 deliveries |
| Sender delivers, then throws (a lost answer) | **3 deliveries**, `dead:retry_limit` | 3 deliveries |
| `markFailed` throws, sender refuses | 5 transmissions, `dead:claim_limit` | **40 of 40, never closed** |
| Owner-task port throws | 3 to 5 transmissions, then never closed (each dead plan's raise throws) | never closed |
| `claims` stays 0 | | every customer row `skipped:row_invalid` with **no task** (the alert raises one) |

The same key goes on every transmission (code-read, and pinned by `the runner passes the row's own key on a retry`). It is the only protection: C5 now leaves the row's own `failed` records out, so nothing in the planner prevents the resend.

Exact rules:
- (a) In `claim_run.ts` `transmit`, `ok: true` is a delivery whatever the id; an id that is not 1 to 200 characters of text is recorded as a fixed placeholder. Probe FIX-D passes all 834 frozen tests. Pin: `an ok answer without a message id is sent, not retried`.
- (b) Binding on any sender adapter for a provider without idempotency keys: a ledger unique on the key, with a state, written before transmitting.
  - When the provider definitely refused (it answered with an error before accepting), the state is `refused`, and a retry may transmit.
  - When the outcome is unknown (a throw, a timeout, a malformed answer), the state stays `transmitting`. A later transmission under the key does not transmit; it answers a distinct code (for example `outcome_unknown`).
  - When the provider accepted, the state is `delivered`, and a later transmission answers ok with the recorded id.
- (c) Binding on the queue task: the lease statement increments `claims` in the same write. An integration test against the real table must prove it, because this unit cannot. Until then, `docs/limitations.md` records that re-sends are bounded only by that statement.
- (d) The worker needs the E-26 fallback for when the owner-task port itself fails.

### CLM-20 (Medium) History holding both tables counts one message twice; dead rows count as sends

`ClaimFacts.history` is to hold "every outbound_messages and follow_up_queue row", and `caps.ts` counts rows, not keys.

| Owner alert, attempt 3 (`max_sends_per_trigger` 3) | Plan |
|---|---|
| Attempts 1 and 2 sent, one row each | send |
| The same two sends, each as a queue row plus an outbound row | **skip `attempt_limit_reached`** (the escalation is refused; urgent task) |

Every per-day cap is halved the same way. Open point 7: another key of the same subject that is `failed`, `dead` or `queued` makes `missed_call` skip `max_sends_reached`. A first occurrence that died, and so delivered nothing, blocks the second for good.

Exact rules:
- (a) In the planner, before `decide()`: history is reduced to one row per `idempotency_key`, keeping the status that blocks most (`sent` > `dead` > `skipped` > in-flight > `failed` > `cancelled`), the claimed key's own rows aside (C5). That is a planner change, and the engine is untouched.
- (b) A ruling on `caps.ts` `NOT_SENT`: add `dead` (it never was and never will be a send). A `failed` row of another key that is still in the queue may yet become a send, so counting it is the conservative choice; keep it.

Frozen tests: `C5: one message's queue and outbound rows count once`; `a dead row of another key does not count against max_sends_per_trigger` (after the ruling).

### CLM-21 (Low) `claims` counts deferrals

The test queue (`MemoryQueue`) and the contract both count every lease. A row rescheduled for quiet hours, a cap or `not_due`, or released after approval, more than four times is therefore `dead:claim_limit`. The claim limit was meant for leases that ended with no written disposition (crash loops).

Exact rule: the lease statement increments `claims`; a written return to the queue (`reschedule`, `markFailed`, the approval release) resets it to 0. Every transmission then still has a bound: `MAX_CLAIMS` for a loop that never writes, `max_attempts` for failures. Contract comment and a queue integration test.

### CLM-22 (Medium) A customer refusal that signals a broken pipeline is silent

These are terminal skips with no owner task for every customer trigger:

- `address_not_normalisable` for legitimate addresses: `josé@example.com`, `pat@münchen.de`, an E.164 number or an email with a no-break space or BOM pasted in;
- `row_invalid` for every row when the lease statement leaves `claims` at 0;
- `invalid_input` for every claim of a contact once one event is malformed (for example a new event kind from a new writer, such as a delivery receipt);
- a reader that resolves `{}`;
- `channel_unknown`, `instant_not_normalisable`.

Each is fail-closed and right not to send. None tells anyone (invariant 7). The non-ASCII refusal in particular can make an international customer unreachable with the owner never hearing of it.

Exact rule: these reasons raise one normal owner task per (trigger, reason), `dedupe_key: claim:<trigger>:refused:<reason>`, with `detail` the reason. It is keyed per trigger, not per subject, so a systemic fault makes one task, not thousands. Needs a new `OwnerTaskReason` (`claim_refused`) and frozen tests. Whether IDN and non-ASCII email addresses are supported at all is Bobby's ruling. Until then they are refused with that task.

### CLM-23 (Low) The implementer's other open points, rated

| Point | Rating and rule |
|---|---|
| A blank business name is sent as spaces (alert only) | Low. `sender` is `name` only when `name.trim() !== ""`, else null (FIX-E passes all frozen tests). CLM-9 |
| `safeId` accepts a digits-only phone number as an id (`read.ts:170`) | Low (owner-facing only, and contact ids are UUIDs in `src/db/schema.ts`). Measured: 614 of 18,080 tasks in the leak fuzz named `12025550123`-shaped ids, including the alert's `row_mismatch` task carrying the row's unverified `contact_id`. Rule: an id in a task is null when it matches `^\+?[0-9]{7,15}$`, and a row's `contact_id` appears only once it equals the fresh candidate's |
| A sender answering ok without a message id | Medium, CLM-19 (a) |
| Failed rows of other keys counting against caps | CLM-20 (b): keep `failed`, stop counting `dead` |
| The alert's dedupe key falling back to the row id | CLM-18 |
| A trusted hasher returning a rejected promise | Info: it is refused (`hash_unavailable`), but the rejection is left unhandled, which ends a Node process run with default settings. The real hasher is synchronous |

## The oracle (attack 2) and the differential (attack 3)

**Oracle.** My own generator: every sending customer trigger on sms and email. 1 to 4 events per claim from 8 kinds (STOP words, uncertain words, over-long text, opt-in, owner clearing). Addresses drawn from the contact's three addresses and four strangers' in 21 phone and 12 email forms, plus empty, number, null, absent, object and array. `contact_id` absent, null, `""`, this contact, another contact or a number. In 10 % of claims, one listed contact address in a raw form.

The oracle is independent of C3: an event "could be theirs" when it names this contact, when its address matches one of the contact's after a loose reading (NFKC, digits only with `00`/`011`/leading `1` dropped, the last ten digits; for email, inside `<>`, without `mailto:` or a trailing dot), or when it names no contact and has no loose reading. A lift counts when an `opt_in` (or the owner's clearing, for an uncertain one) has the same loose address and is later.

| Seeds 1 to 400,000 | Count |
|---|---|
| Claims | 400,000 |
| Sends | 70,550 |
| Sends with an un-lifted opt-out that could be theirs | 16,568 claims, 18,101 hits |
| ... the event names no contact (CLM-1's shape) | **0** |
| ... the event names this contact | **0** |
| ... the event names another contact; address is this contact's, with no normal form (CLM-15) | 17,463 hits |
| ... a listed contact address with no normal form, event in normal form (open question 2) | 638 hits |

**Differential** against `var/handover/claimr2_lmIO/model/` (copied into my copy, imports rewritten only). My own generator: every registry trigger on both channels plus the STOP confirmation, 22 operators (the oracle's events; candidate address forms; junk `claims`, `attempts`, `due_at`; own-key rows of all nine statuses; other keys' rows; junk contact-address items; absent or junk fact parts; approvals; business name; owner alert addresses; junk instants; hostile message parts; occurrence; template configuration; `latest_at`; `due_at`; STOP ages at the 24 h boundary), then frozen, prototype-less, accessor or proxy wrapping. Seven hashers.

| Seeds 1 to 400,000 | Count |
|---|---|
| Identical plans | 372,525 |
| Divergent | 27,475 in 126 classes |
| Implementation sends | 21,910 |
| Implementation malformed plan, or throw | 0, 0 |
| **Implementation sends, model `opted_out`** | **85: CLM-15** (an event naming another contact, this contact's address with a no-break space or BOM; the model trims with `String#trim`) |
| **Implementation sends, model `opt_out_uncertain`** | **31: CLM-15**, same root, uncertain words or over-long text |
| Implementation sends, model `invalid_input` | 5: owner alerts with an accessor on a part the engine never reads. The implementation is right (ruling N3) |
| Model sends, implementation does not (sampled: 749 + 196 + 130 + 103 + 5 classes) | The implementation is stricter on purpose in every sample: the candidate's address with a no-break space or newline refused (CLM-10 ruling); an event from a stranger with a newline kept under C3(c); a confirmation not yet due waits; a malformed event refused |
| Both skip, other reason; other effects | Order of checks and fault-or-skip classification (for example `invalid_input` against `row_mismatch` for a junk occurrence; `failed:facts_incomplete` against `invalid_input` for absent lists). Not adjudicated one by one |

## Faults (attack 4)

The matrix: 11 scenarios (customer send, alert send, customer uncertain hold, alert skip, customer dead, alert dead, customer deferral, STOP confirmation, a tier-4 trigger waiting and approved) × 11 ports (`facts.read`, the hasher, `sender.transmit`, six queue methods, `owner_tasks.raise`, `clock.now`) × throw / reject / malformed (5 to 7 malformed answers for the reader, hasher, sender and clock) × call index 1 to 3, run through both runners: **2,352 runs**.

- Never two dispositions, never two transmissions in one run, never `markSent` without an ok answer carrying a text id.
- Every error code recorded is one of `sender_threw`, `hash_unavailable`, `facts_incomplete` (or null).
- For the alert, every refusal and every fault raises its urgent task before the first queue write.
- A hasher or reader fault on a customer row is `markFailed`, never a skip, except that a reader resolving `{}` or `{ candidate: null }` gives the skip `invalid_input`. That is contract-conformant, and it is part of CLM-22.
- The implementation and the model gave identical lists of flagged runs. The remaining flags were artefacts of the probe (a port resolving undefined counts as success).

The claim limit with `claims` from the row: 0, negative, a float, text, null or NaN → `row_invalid` (customer: no task); `2^53` → `row_invalid`; `1e9` or 6 → `dead:claim_limit` with a task. Across claims, see CLM-19's table: at most `MAX_CLAIMS` transmissions when the lease counts, unbounded when it does not.

## The retry rule (attack 5)

A transmission that reached the provider but was recorded `failed` (the answer was lost: the sender threw) is retried under the same key. With a sender that de-duplicates by key (the test world's `RecordingSender`) it is delivered once. Without one it was delivered three times in three attempts. The key is the only protection; CLM-19 (b) states what such a sender must do. `sent`, `skipped` and `dead` own-key rows block, as measured above.

## The STOP confirmation (attack 6; for Bobby and counsel)

See CLM-17.

- Per row shape: the confirmation goes at most once per (contact, STOP event).
- Never past 24 h: 23 h 59 m and exactly 24 h are confirmed; 24 h + 1 ms and 24 h + 1 s are refused.
- Never after `latest_at`, and never with another template, occurrence or missing fact.
- A future `due_at` is a single reschedule. The window is checked before the due time on every claim, so no reschedule keeps a row alive past the window; each reschedule spends one claim (CLM-21).
- It is not once per STOP across contacts sharing an address, nor once per person when a STOP is replayed. It is sent after a later opt-in, and lost when the inbound writer's clock runs ahead.

## Mutations

My own, on the round-2 code (`mutate_r2.py`, the 13 claim test files, 834 tests, in a clean copy restored after each mutant, `diff -r` clean at the end).

| Killed (35) | M01, M06, M07, M08, M12 to M23, M28, M30 to M35, M37 to M41, M43, M45 to M50 |
|---|---|

| Survived (13) | Reading | Pin |
|---|---|---|
| M02, M03 an uncopyable event handed to the engine raw | Equivalent: the engine's own reads refuse accessors (`invalid_input`) | none |
| M04 a confirmation not yet due is sent | **Gap** | `a confirmation whose due_at is ahead is rescheduled to it` |
| M05 the confirmation's wait re-schedules to now (a tight re-claim loop) | **Gap** | `the wait's not_before is the candidate's due_at` |
| M10 the key's id never read for the dedupe fallback | Gap, low | `two alert rows with unsafe row and subject ids have different keys` |
| M11 an uncopyable row not read field by field | **Gap** (CLM-12) | `an alert row behind one accessor still names its trigger, row and urgency` |
| M24 the long-text hold lifted when events cannot be parsed | Equivalent in sends (the engine has already refused); differs only in the task | none |
| M25 the alert refuses uncopyable events | Gap (ruling N3) | `an owner alert with an uncopyable event it never reads still goes` |
| M26 non-ASCII input allowed (Kelvin sign) | **Gap: CLM-10 has no test** | `C1: the Kelvin sign, a no-break space and a BOM are refused` |
| M27 a newline accepted and trimmed | Gap | `C1: only ASCII space and tab are trimmed` |
| M29 both list-address rules tried | Equivalent (`@` decides; no text passes both) | none |
| M42 configuration checked before `already_sent` | Gap (order) | `a replayed row of a confirmed STOP is already_sent even when unconfigured` |
| M44 a blank required fact counts as present | **Gap** | `C11: a blank required fact is missing_fact` |

The authors' model mutants, ported by intent to the real code: X1 (67), X2 (23), B1 (31), B2b (1), B3 (5), B4b (8), S2 (3), S4 (3), F5 (7), F4 (23): **10 of 10 killed**. Their counts match `mutants_model.txt` within a few assertions. Their `mutants_impl.txt` is the round-1 mutant set re-run against the round-1 code under the round-2 tests ("BASELINE failing 182"), not a run on the round-2 code; I did not rely on it.

Fix probes, to show what each proposed fix costs the frozen tests:

| Probe | Frozen tests |
|---|---|
| FIX-A (CLM-15) | 23 fail (the X2 pins): re-freeze |
| FIX-C (CLM-18) | 1 case fails (`claim_owner_alert.test.ts:478`): amend |
| FIX-D (CLM-19 a) | 0 fail |
| FIX-E (CLM-9) | 0 fail |

## Open questions for the owner and counsel

1. **CLM-16, the bound on opt-outs that cannot be attributed.** Normalise and attribute at write time (option 1), the planner's one-task hold (option 2), or both (recommended)? Until one is in, either CLM-1 stays open at the reader or one stranger's email can stop all follow-up.
2. **Open question 2 of the first review, still open.** A contact address listed with no normal form: an opt-out from it in E.164 is dropped (638 oracle hits). Normalise the stored addresses (recommended, with option 1), or refuse such contacts with a task?
3. **The STOP confirmation (CLM-17).** One per STOP event, or one per address within the window? A STOP replayed by the provider, or sent twice by the person: one confirmation or two? Confirm after the person has re-subscribed? The clock tolerance for a STOP dated slightly after the claim?
4. **International addresses (CLM-22).** IDN and non-ASCII email addresses: refuse with an owner task, or support?
5. **Caps (CLM-20).** Should a dead row (never delivered) count against a contact's caps?
6. **Ceilings (CLM-19, CLM-21).** `MAX_CLAIMS` 5 counting only leases that end with no written disposition: agreed?

## Not checked

- No whole-suite run: only `tests/unit/automations` (1159) and the claim files.
- No wall-clock measurement. Cost (CLM-13) was not re-counted this round; it was read only (no new loops over the lists).
- No real queue, database, sender, provider, inbound writer or facts reader. Every runner result is against in-memory ports of my own or the test world's. The CLM-16 and CLM-15 exposure depends on a facts reader and inbound writers that do not exist yet.
- `libphonenumber-js` beyond North American numbers.
- The 126 divergence classes were adjudicated by class and sample, not claim by claim; skip-against-skip classes not at all.
- The existing engine files (`decide.ts`, `stops.ts`, `caps.ts`, `consent.ts`) were read where the planner relies on them, not re-reviewed.
- The authors' other model mutants (55 of 65) were not ported.

## Where the evidence is

All under `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/claim_r2_iEhdVR/`:

- `copy/` (HEAD, with the model in `copy/src/domain/automations/engine/model_r2/`). Probes in `copy/tests/probe/`: `gen.ts` (generator and oracle), `oracle.test.ts`, `diff.test.ts` (`SEEDS=2001,5296 … pnpm exec vitest run tests/probe/diff.test.ts --silent=false` replays seeds), `targeted.test.ts`, `faults.test.ts`, `leaks.test.ts`, `r1same.test.ts`
- `oracle_400k.json`, `oracle_400k.log`; `diff_1_400000.json`, `diff_400k.log`; `targeted.log`; `faults.tsv`, `faults.log`
- `r1/` (round 1 at `edcb2b5`, with `tests/probe/r1.test.ts`: the CLM-15 regression)
- `mutate_r2.py`, `mutations_r2.log`, `mut/` (the clean copy the mutants ran in)
- Lint, typecheck and automations logs: `lint.log`, `tc.log`, `auto.log`
