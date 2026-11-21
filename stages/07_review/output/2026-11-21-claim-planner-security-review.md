# Security review: the follow-up engine's claim-time planner (E-21, E-22, E-24 to E-27)

Date: 2026-11-21. Reviewer: third of three roles; wrote neither the tests nor the code.
Under review: lane `var/wt/claim`, branch `lane/claim`, RED tests `3ff2ff0` (frozen), implementation `edcb2b5`.
The lane was not modified (`git status` clean, HEAD `edcb2b5` after the review). All probes ran in copies made with `git archive edcb2b5` under this directory.

## Verdict: APPROVED WITH FIXES

The code is disciplined: total, linear, leak-free in everything but the send payload, and it never diverged from the reference model in the dangerous direction for a reason that was the implementation's fault. It must not be merged or wired to a queue or sender as it is, because of two High findings:

- **CLM-1** an opt-out whose address has no normal form is scoped out as "another contact's", and the message goes. This is a contract rule (C3), so the tests and the reference model share it.
- **CLM-2** the runner closes an owner alert as skipped with no owner task when its own pre-transmit check refuses the send.

Both fixes are small and both were tried against the 578 frozen tests, which stay green. Six Medium findings need a ruling or a pin before wiring. Nothing is exposed today: the unit is connected to no queue and no sender.

## What was checked, in short

| Area | Result |
|---|---|
| Gaming | `git diff --name-status 3ff2ff0 edcb2b5`: nine files added, nothing else touched (no test, no contract, no existing file). No test-shaped branch: no fixture string, id, number or environment read in the nine files |
| The split | Five files were briefed; four more came from the size split (`claim_candidate`, `claim_facts`, `claim_effects`, `claim_stop_confirmation`). The split is by responsibility, each file is under 300 lines and says in its header which steps it owns. Accepted. Two cohesion notes in CLM-13 |
| Gates | In the copy: `pnpm lint` clean (1011 files), `pnpm typecheck` clean, `tests/unit/automations` 903 of 903 in 28 files. `pnpm boundaries`: in a copy it misreports because `node_modules` is a symlink, so I read `scripts/import_boundaries/direct.ts` (a domain file may import only domain files and allowed packages) and also ran the script read-only in the lane itself: `import boundaries: ok` |
| Built-ins | No domain file imports a Node built-in. `src/adapters/hash/sha256.ts` is the only `node:crypto` user among the nine (other adapters and CLI files elsewhere in `src/` use it for their own purposes). No clock, random or environment read in the nine files |
| Author's claims | Verified: the reference model passes 578 of 578 frozen tests (run in a second copy at `3ff2ff0` with the model's four files). The "53 of 53 mutants die" claim holds against the model only; see the mutation table for the real code |
| Totality | 163,680 junk plans and 100,000 junk calls of the small functions: no throw, no malformed plan. 400,000 generated claims: no throw |
| Leaks | 400,000 claims carrying marker text, addresses and thrown messages: none reached an owner task, a skip, a dead letter, a decision or an error code. Exceptions are by contract and listed in CLM-14 |
| Cost | Reads and phone parses are linear in the lists (table in CLM-13); nothing quadratic found by reading or by counting |

## Findings

### CLM-1 (High) An opt-out whose address has no normal form is dropped, and the message goes

Contract C2 says an address that does not normalise "is left as it is for the engine to judge". C3 then says an event that names an address which is not one of the contact's "is another contact's and is left out". Together: a STOP whose address the planner could not normalise, and which carries no `contact_id`, never reaches the engine.

Reproduction (`missed_call`, the happy claim, one extra event `{ kind: "stop_keyword", at: two hours ago, address: X }`, no `contact_id`):

| Address on the event | Plan |
|---|---|
| `+1 (202) 555-0123`, ` +12025550123 ` | skip `opted_out` (correct) |
| `2025550123`, `(202) 555-0123`, `12025550123`, `001 202 555 0123` | **send** |
| `+1 1 202 555 0123`, `+1 202 555 0123 ext 5`, `tel:+12025550123`, full-width digits | **send** |
| `Pat Example <pat.example@example.com>`, `<pat.example@example.com>`, `mailto:…`, trailing dot | **send** |

The same holds for `opt_out` and for an inbound message whose text is `STOP`. The mirror case also sends: a contact address listed as `(202) 555-0199` and a STOP from `+1 202 555 0199`.

Why it is likely, not theoretical: `src/domain/contact/phone.ts` `normalizePhone` answers `country_unknown` with "store the digits as given" for a number without `+`. Numbers without a country are stored as bare digits elsewhere in this codebase by design.

The differential found the same class with the implementation on the wrong side: seeds 139547 and 438501, where the model holds (`opt_out_uncertain`) and the implementation sends, because the model's phone reader accepts `+1-1 202…` and the implementation's strict one refuses it and then drops the event. Seed 287658 is the same root with a malformed event: the claim should be refused (`invalid_input`), and the event is dropped instead.

Exact fix, in `claim_facts.ts` `isContacts`, last line:

1. An event that names another contact (`contact_id` is text and not the candidate's) and whose address is not one of the contact's is left out, as today.
2. An event that names no contact and whose address **has no normal form** is kept (it cannot be told from the contact's). `normaliseListAddress` should report whether it normalised rather than being asked twice.
3. An event that names no contact and whose address normalises to an address that is not the contact's is left out, as today.

Tried in a copy: the 578 frozen tests pass, the twelve sending rows above become `opted_out`, and another contact's normalisable number or a named other contact still does not hold.

Contract: C3's last sentence is wrong and needs the coordinator's amendment. New frozen tests (pins): `E-24: an opt-out whose address has no normal form and names no contact is seen` (the table above, each row); `E-24: such an event naming another contact is not seen`.

Needs a ruling (open question 2): a **listed** contact address with no normal form. Today it sits raw in the set and never matches a normalised event. Fail closed would be to refuse the claim (`address_not_normalisable`), which stops all follow-up to contacts holding a legacy number.

### CLM-2 (High) The runner closes an owner alert as skipped with no owner task

`claim_run.ts` `send()` re-checks the effect before transmitting. Its three refusals (`row_mismatch`, `hash_unavailable`, `payload_hash_mismatch`) go to `skip(...)`, which writes `markSkipped` and raises nothing. The plan was a send, so it carries no `owner_alert_skipped` task; `effect.on_failure` is ignored on this path. E-26: "every skip of the owner alert raises an owner task at once".

Reproduction: `claimFor("owner_alert")`, ports with a hasher that throws on its second call (the first is the planner's): `runClaim` resolves `skipped`, the row is `skipped/hash_unavailable`, **0 owner tasks, 0 transmissions**. A hasher that is not deterministic gives `payload_hash_mismatch` the same way. In the fault matrix (215 faulted runs) these five cases were the only violations of "the alert is sent or the owner is told".

Likelihood is low (it takes a hasher fault between two calls, or a stale effect handed to `applyClaimEffects`); the consequence is the one this unit exists to prevent, and it is terminal.

Exact fix, in `send()`: before each of the three `skip(...)` returns, when `effect.on_failure !== null`, raise `{ ...effect.on_failure, reason: "owner_alert_skipped", detail: <the skip reason> }` and include it in the result's effects. Tried as mutant R87: all 578 frozen tests pass with it.

New frozen test (pin): `runClaim: an owner alert the runner itself refuses raises the urgent task before the row is closed` (three cases).

### CLM-3 (Medium) The STOP confirmation (C11) sends any message, more than once, at any time

C11 was ruled narrow, but three things are not held:

| Probe | Plan |
|---|---|
| Second row for the same STOP under another `occurrence`, the first already `sent` in history | **send** (and a third, and a fourth) |
| `template_id: "tpl_announcement_run_promo"`, `template_approved: true` | **send** |
| `required_facts: ["business_phone"]`, `facts: {}` | **send** |
| `required_facts: 5`, `facts: "x"` | **send** |
| `latest_at` thirty minutes ago | **send** |
| `due_at` five hours ahead | **send** |
| The STOP is 400 days old | **send** |

- "One confirmation per STOP" is enforced by the row's key alone, and the key contains the caller-chosen occurrence.
- The message is not tied to the confirmation template. A `keyword_answer` row is therefore a path that reaches a person who has just opted out with any approved template, outside consent, caps, quiet hours and the tier-4 approval.
- The candidate's own window is not read.

Exact fix: (a) the candidate's `occurrence` must equal one contract constant (the tests already use `"stop_confirmation"`), else `row_mismatch`; (b) the template id must equal a configured one (`business.stop_confirmation_template_id`, unset means `template_not_approved`), and missing required facts are `missing_fact`; (c) `due_at <= now`, `latest_at` honoured, and a maximum age of the STOP, which is the owner's and counsel's number (open question 1).

Needs a contract constant and new frozen tests in `claim_stop_confirmation.test.ts`: `a second row for the same STOP under another occurrence is not sent`, `only the configured confirmation template is sent`, `a confirmation past its window is not sent`.

### CLM-4 (Medium) Faults that may be transient end as terminal skips; a customer message is lost silently

| Fault | Result |
|---|---|
| Hasher throws once (customer) | row `skipped/hash_unavailable`, attempts 0, **0 owner tasks** |
| Reader hands back `history: null` (customer) | row `skipped/facts_incomplete`, attempts 0, **0 owner tasks** |
| Tier 4 waiting for approval, hasher throws | row `skipped/hash_unavailable`, the approval request is never made |
| Owner alert, hasher throws at planning | skipped, 1 urgent task (the owner is told, the alert is not retried) |

A hasher fault is not a property of one message: every row claimed while it lasts is closed for good.

Exact rule: a skip reason is either a **decision** about the message (the engine's reasons, `row_mismatch`, `address_changed`, `address_not_normalisable`, `channel_unknown`, `payload_hash_mismatch`, `stop_not_found`) or a **fault** of the claim (`hash_unavailable`, `facts_incomplete`, the planner's catch-all `invalid_input`, `instant_not_normalisable` for `now`). The runner carries out a fault as `markFailed(row, <reason>)`: one attempt is used, the row returns to the queue, and at the limit it dies with its dead-letter task. Owner tasks stay as they are.

This changes what frozen tests expect for `hash_unavailable` and `facts_incomplete` at the runner, so it needs the coordinator's ruling and re-opened tests. Pin regardless: `runClaim: when the facts reader rejects, the row is not closed and the error is thrown on` (mutant R77 survives today: closing the row as skipped passes all 578 tests).

### CLM-5 (Medium) Re-claims are unbounded when a port other than the sender keeps failing

`attempts` grows only through `markFailed` after a sender failure. Measured over 25 claims of one row with the lease expiring each time:

| Failing port | Transmissions (sender without its own de-duplication) | Attempts | Owner tasks |
|---|---|---|---|
| `markSent` throws, sender answers ok (customer) | 25 | 0 | 0 |
| `markSent` throws, sender answers ok (owner alert) | 25 | 0 | 0 |
| `markFailed` throws, sender refuses | 25 | 0 | 0 |
| Facts reader throws (owner alert) | 0 | 0 | 25 raises, one key |
| Facts reader throws (customer) | 0 | 0 | 0 |

Exactly-once rests wholly on the sender honouring the idempotency key. Common SMS providers have no such key.

Exact rules, binding on the queue and sender task (this unit has no queue, so nothing here can enforce them):

1. The statement that leases a row increments a `claims` counter in the same write. `ClaimQueueRow` carries it; the planner answers `dead` when `claims > max_claims`, before anything else. This is a contract addition.
2. A sender adapter for a provider without idempotency keeps its own ledger, unique on the key, written before it transmits.
3. Until both exist, `docs/limitations.md` records that a crash or a failed write between transmit and `markSent` re-sends.

Trace of the crash window with the existing `idempotency.ts`: the next claimer computes the same key (`keyOf` of the same four parts); the row's own leased record is left out of history (C5); so `decide()` says send again unless history holds a finished record under that key, in which case it says `already_sent`. Whether such a record exists is the sender adapter's doing, not this unit's.

### CLM-6 (Medium) A retry after a recorded failure is never sent

`decide()` answers `already_sent` for any history row with the key, whatever its status, and C5 leaves out only `queued`, `leased`, `pending_approval`, `approved`. Probe, for `missed_call` and for `owner_alert`, one extra own-key row:

`queued`, `leased`, `pending_approval`, `approved` → send; `sent`, **`failed`**, `dead`, `cancelled`, `skipped` → skip `already_sent`.

If the outbound record of a failed attempt is stored under the row's key (E-15 marks it `failed`), the retry that `markFailed` schedules can never go. For the owner alert the retry becomes an urgent task "already_sent" and no alert. The tests do not see this because the in-memory queue has no outbound table.

Exact rule, one of two, for the coordinator: (i) `failed` joins `OWN_ROW_IN_FLIGHT_STATUSES` (the retry is already bounded by attempts); or (ii) the facts reader never returns an own-key attempt record, stated in the `ClaimFacts` comment. Pin: `E-21: a failed attempt recorded under the row's key does not make the retry already_sent`.

### CLM-7 (Medium) Wrong behaviour that the frozen tests do not catch (surviving mutants)

The code is right today in each of these; nothing holds it there.

| Mutant | What survives | Pin to add |
|---|---|---|
| R36 | Contact addresses not normalised: a STOP from `+12025550188` is not seen when the list holds `+1 (202) 555-0188` | `E-25: a listed address in another form still scopes its events` |
| R75 | On a send failure the row is marked failed before the owner is told | `the alert's failure task is raised before markFailed, and survives it throwing` |
| R77 | Unreadable facts close the row as skipped | see CLM-4 |
| R76 | Unreadable facts and a row at its limit: not closed as dead | `a row at its limit dies even when the facts cannot be read` |
| R20 | An address in `row.contact_id` appears in the owner task | `an owner task never carries a contact id that is not a safe id` |
| R79 | The sender's unknown error code is recorded as given | `an error code outside SEND_ERROR_CODES is recorded as sender_threw` |
| R80 | Two dispositions: the first is carried out | `applyClaimEffects: two dispositions are a skip, nothing transmitted` |
| A41 | A text of 4001 characters reaches the engine uncut | `C2: a text one over the bound is cut to the bound` |
| R53 | A number the library rewrote (`+1 1 202 555 0123`) is accepted as `+12025550123` | `C1: a number the library would rewrite is not normalisable` |
| R44, R45 | Confirmation of a STOP dated after now; two events under the id | two cases in the C11 file |
| R11 | The catch-all forgets the owner alert's task (reachable: an accessor on `business.name`) | `an owner alert that falls into the catch-all still raises its task` |

### CLM-8 (Low) The owner-task dedupe key: who is wrong

Measured: a customer's uncertain hold and a customer's dead letter both carry `claim:missed_call:subject:<id>`. An alert whose facts cannot be read is keyed `claim:owner_alert:row:row-1`, the same emergency otherwise `claim:owner_alert:subject:<id>`. Two different emergencies whose subject and row ids are not safe ids both carry `claim:owner_alert:unknown`.

Decision:

- **The contract is wrong for customer triggers.** Its field comment says "one per (trigger, subject)" for every task; C8 says it only for an emergency. For the owner alert one key per emergency is right and the tests pin it. For a customer trigger the reason belongs in the key: `claim:<trigger>:subject:<id>:<reason>`. No frozen test pins the customer key, so this is a code change plus a contract comment.
- **The port's meaning must be stated** in `ClaimOwnerTaskPort`: it de-duplicates among open tasks only; a raise against a closed task opens a new one; a repeat raise updates `detail`.
- The last-resort key should not be shared: use the hex part of the row's idempotency key when neither id is safe.

Pins: `a dead letter and an uncertain hold of one subject have different keys`; `two alerts with unreadable ids have different keys`.

### CLM-9 (Low) "null only for the owner alert" against the tests' business name

No conflict. The comment means null can occur only there: the engine refuses a customer message without a name (`business_name_not_set`) and reads no name for the alert. The implementation sends the alert under the name when it is text (`"Example Renovations"`), else null, which is what the tests expect. Reword the comment: "the business name; null only when the owner alert goes with no name set". A blank name goes out as `"   "` for the alert; trim it to null.

### CLM-10 (Low) The email normaliser transliterates one character and trims more than spaces

`"Kim@example.com"` (Kelvin sign) normalises to `kim@example.com`, also in the domain. The header says "addresses outside ASCII are refused, not transliterated". `trim()` also removes a byte-order mark, no-break space and line separators, for emails and phones alike. Fix: refuse when the input holds a character outside ASCII before lower-casing; trim ASCII space and tab only. Pin: `C1: the Kelvin sign is refused`.

### CLM-11 (Low) What the runner makes of odd sender answers

| Answer | Result |
|---|---|
| `ok: true` with a numeric or missing id | `failed/sender_threw`, attempt used, retried: a message that probably went is sent again |
| `ok: true`, id `""` | sent |
| `ok: true`, id of 13,000 characters holding an address | sent, recorded as given |

Fix: `ok: true` is a send whatever the id; an id that is not 1 to 200 characters of text is recorded as a fixed placeholder. Needs a ruling (open question 7) and a pin.

### CLM-12 (Low) Records the planner cannot copy pass around C2

Only objects with accessors or proxies, which a database row or parsed JSON never is.

- An event with an accessor on any field is handed to the engine raw: its address is not normalised, its text is not cut and it is never over-long. (It is kept, so a STOP in it still holds.)
- A claimed row with an accessor gives `row_invalid` with no owner task even for the alert, because the trigger id is not read (differential seed 267804).

Fix: read the trigger id for the owner task field by field; treat an uncopyable event as `invalid_input`.

### CLM-13 (Low) Cost and cohesion

Counted, not timed (lists of n events, n history rows, n consents, n contact addresses):

| n | Customer: list reads | Customer: phone parses | Owner alert: list reads | Owner alert: phone parses |
|---|---|---|---|---|
| 0 | 9 | 6 | 3 | 3 |
| 1,000 | 4,009 | 4,006 | 2,003 | 2,003 |
| 8,000 | 32,009 | 32,006 | 16,003 | 16,003 |

Linear, each item read once. The phone library is **not** called a bounded number of times: once per address in every list, up to 100,000 per list. A per-claim cache keyed by the raw text bounds it by the distinct addresses. A list over 100,000 items is `facts_incomplete`.

Cohesion: `claim_normalise.ts` calls `libphonenumber-js` directly while the domain already has `src/domain/contact/phone.ts`; two phone readers will drift (they already disagree on `+1 1 202…`). `INBOUND_TEXT_KINDS` now exists three times (`stops.ts`, `claim_facts.ts`, `claim_stop_confirmation.ts`).

Extra exports: `normaliseListAddress` and `hashClaimPayload` are used across files and are justified. `NotPlainData` is used only inside its own file and need not be exported.

### CLM-14 (Low) Leaks: what remains by design

- `ClaimRunResult.effects` carries the send effect, so the result holds the address and the message. A worker that logs the result logs both. Say so in the contract or return the send without its payload.
- When the facts reader rejects, its own error is thrown on as it is.
- `safeId` admits a digits-only phone number (`12025550100` appeared as a task's `contact_id`). The filter is sound for emails, `+` numbers and free text.
- `applyClaimEffects` is exported and does not decide: a tier-4 send effect with `approval_id: null` was transmitted. The hash and key checks still hold. It must only ever be called by `runClaim`.

### CLM-15 (Info) The approval inference (choice 5) is sound today

`decide.ts` sets `audit.approval_id` in one place, inside the per-send branch, and that branch otherwise returns `needs_approval`. No path was found where a trigger needing per-send approval reaches a send without the SHA-256 comparison: 400,000 claims, and mutants A11 and R04 die. It is a convention between two files; when `decide.ts` is next open, export the per-send predicate and compare both.

### CLM-16 (Info) Smaller observations

- The row check binds subject and occurrence through `keyOf`, a 64-bit non-cryptographic hash (existing design).
- The owner's console opt-out stored as `(202) 555-0100` is not seen by the alert, which goes. Safe for the alert, but the owner's wish is ignored (open question 5).
- An opt-out arriving between the facts read and the transmission is not seen. Inherent; the window is one plan and one transmit.

## The payload and the approval (attack 4)

- **Read-back.** `hashClaimPayload` parses the canonical text and returns that object; the runner hashes the effect's payload again and transmits its own read-back. 200,000 random payloads (own `__proto__`, `toJSON`, `constructor`, empty and numeric keys, `-0`): canonical text of the read-back equals the canonical text in every case.
- **Collisions.** Structurally different payloads sharing a form: 0 in 200,000. Two collisions exist by construction: `-0` and `0`, and a member that is `undefined` and an absent one. In both, what is transmitted is the read-back (`0`, absent), so what was approved is what goes. Probe: approved with `0`, claimed with `-0` → send, payload `{"n":0}`.
- **Refused.** NaN, infinities, `[undefined]`, holes, dates, functions, big integers, a `toJSON` function, accessors, cycles, depth over 64, over 100,000 nodes. Depth 10,000 (object and list) and a 200,000-deep `facts` are typed skips, never a throw.
- **Kept exactly.** `1e21`, `5e-324`, lone surrogates (escaped), an own `__proto__` key (kept as an own key; `Object.prototype` untouched). The reference model drops that key; on seeds 457392 and 490011 the implementation is right.
- **Approval.** Missing, upper-case, wrapped, array, accessor or another hasher's `payload_sha256` → `payload_hash_mismatch`. A changed fact, name or template version → `await_approval`. Key order and an added undefined member → send (same canonical form).
- **Hasher.** Upper case, 63 or 65 characters, trailing newline, a `String` object, a number, a promise, a throw → `hash_unavailable`. A hasher that lies consistently cannot be detected by this unit.

## The runner (attack 6)

Eight plans (send, alert send, alert skip, uncertain hold, dead, alert dead, defer, await approval) times every port call index times five faults (throw, reject, undefined, null, malformed answer): 215 faulted runs.

- Never two dispositions.
- Never marked sent before, or without, an ok answer.
- A sender fault never rejected; it is `failed/sender_threw`, one attempt, and for the alert one urgent task.
- A throw of the owner-task port, the queue or the clock rejects and leaves the row leased.
- The only violations are the five of CLM-2.

## Differential against the author's reference model

Generator: my own, seeded; every outbound trigger and the STOP confirmation, sms and email, 40 operators (junk in every slot, address and instant forms, stop/uncertain/long/opt-in/clearing events, own and foreign history, approvals of 18 kinds, hostile messages), then frozen, prototype-less, accessor, proxy or class-instance wrapping, and nine hashers.

**Volume: 403,000 claims** (seeds 1 to 3,000 and 100,000 to 499,999). In the 400,000: identical plans 352,873 (send on both 67,830); divergent 47,127 in about 210 classes. Implementation outcomes: skip 321,128; send 68,061; dead 6,193; await approval 4,012; reschedule 606.

| Class | Claims | Who is right |
|---|---|---|
| Both skip, different reason (181 classes) | 41,621 | Order of checks. The implementation follows the order in its header. Not adjudicated one by one |
| Model sends, awaits or reschedules; implementation skips (25 classes) | about 5,270 | Implementation, in every class sampled: junk contact-address items, an event whose address is not text, an event with `contact_id: ""`, a junk `row.due_at`, instants the engine cannot read back |
| Send on both, different payload or hash (124), await on both (6) | 130 | Implementation: the model drops an own `__proto__` key and differs on hostile messages |
| **Implementation sends, model `invalid_input`** | 103 | 89 of them were tallied by trigger: 83 are the owner alert or the STOP confirmation (a message 33 to 64 deep, junk non-record events under ruling N3, an accessor on a part never read): implementation right. 5 are customer triggers with an accessor on an event's `contact_id`: the event is kept and judged (CLM-12). **1 is CLM-1** (seed 287658: a malformed event whose address has no normal form is dropped instead of refusing the claim) |
| **Implementation sends, model `payload_hash_mismatch`** | 2 | Implementation (the `__proto__` key, above) |
| **Implementation sends, model `opt_out_uncertain`** | 2 | **The implementation is wrong: CLM-1, High** (seeds 139547, 438501) |
| Owner tasks differ | 1 | Model (CLM-12) |

A separate exhaustive pass over the same 400,000 seeds, limited to customer triggers with no accessor, proxy or class wrapping, found exactly four claims where only the implementation sends: 438501 and 287658 (CLM-1) and 457392 and 490011 (the model's `__proto__` fault).

Independent of the model, a loose oracle (digits-only and lower-case address match, no opt-in anywhere) flagged **653 sends to a contact with a STOP on record** in the 400,000: all are CLM-1's form. No send went to an address, channel or key other than the row's and the candidate's, none past the retry limit, none under a broken hasher.

## Mutations

27 of the author's 53 ported by intent to the real code (prefix A): 25 killed, 2 survived. 88 of my own on the nine files (prefix R): 46 killed, 42 survived.

Killed (71): A01, A02, A03, A05, A08, A10, A11, A12, A14, A17, A18, A19, A20, A21, A22, A26, A27, A28, A30, A31, A32, A34, A35, A40, A48; R01, R02, R04 to R07, R09, R10, R12 to R15, R17, R18, R21, R24, R26, R28 to R30, R32, R34, R38, R40 to R43, R46 to R50, R52, R55, R57, R60, R62, R64, R68, R69, R73, R81, R83 to R86.

Survivors:

| Mutant | Reading |
|---|---|
| A37 hold applied to the owner alert | Equivalent in the real code: the alert's over-long flags are all false. R37 is its twin |
| A41 bound off by one in `boundInboundText` | **Gap**, pin in CLM-7 |
| R03 engine key not compared with the row's | Equivalent (C6 already guarantees it) |
| R08 owner alert handed settings, consents, approval | Equivalent (the engine reads none of them for the alert) |
| R11 catch-all forgets the alert's task | **Gap**, pin in CLM-7 |
| R16, R23 `latest_at`, `started_at` handed on as given | Equivalent in outcome (the engine parses the same forms) |
| R19 row `due_at` not checked | Gap, low: `a row with an unreadable due_at is row_invalid` |
| R20 unsafe contact id in owner tasks | **Gap**, pin in CLM-7 |
| R22 engine judges the original message, payload carries the copy | Equivalent for plain data |
| R25 unreadable event dropped | Gap, hostile objects only |
| R27 contact-address item without an address tolerated | Gap: `a listed item without an address is facts_incomplete` |
| R31 over-long text of any kind holds | Gap, stricter than the contract |
| R33 hold lifted when events unreadable | Equivalent (unreachable: the engine has already refused) |
| R35 snapshot drops non-enumerable properties | Gap, hostile objects only |
| R36 contact addresses not normalised | **Gap, a wrong send survives**, pin in CLM-7 |
| R39 dedupe key without the trigger | Gap, low |
| R44, R45 STOP dated after now; several events under the id | **Gaps**, pins in CLM-7 |
| R51 confirmation subject id not a safe id | Equivalent (an event's id is a safe id or null) |
| R53 phone the library rewrote accepted | **Gap**, pin in CLM-7 |
| R54 extension tolerated; R63 phone without `+` | Equivalent (the shape check already refuses both) |
| R56 over-long address input read | Gap, low |
| R58 two `@` accepted | Equivalent (the label check refuses it) |
| R59 single-label domain accepted | Gap, low: `a@localhost is refused` |
| R61 instant not read back | Gap, low (the engine refuses it under another reason) |
| R65 undefined member written as null | Gap, low: `an undefined member is left out of the canonical form` |
| R66, R71 no depth limit; no node budget | Equivalent in outcome (the overflow is caught; the other limit catches cycles) |
| R67, R74 the object given is transmitted, not the read-back | Equivalent for the planner's own payloads; defence in depth |
| R70 any array-like accepted as a list | Gap, hostile objects only |
| R72 hasher called before the shape check | Gap, low |
| R75, R76, R77, R79, R80 | **Gaps**, pins in CLM-7 and CLM-4 |
| R78 ok with a non-string id is a send | Ruling, CLM-11 |
| R82 the runner's re-check refusal recorded under another reason | Gap, low |
| R87 the runner raises the alert's task on its own refusal | This is CLM-2's fix: it passes all 578 tests |
| R88 STOP confirmation: history not checked for being read | Equivalent (it then falls into the catch-all) |

## Open questions for the owner and counsel

1. **The STOP confirmation.** May it ignore quiet hours, the daily cap and consent (already marked for you)? New from this review: how old may a STOP be and still be confirmed; and is one confirmation per STOP message right when a person sends STOP many times.
2. **A contact holding a number with no country** (stored as digits). Refuse all follow-up to that contact until the number is fixed, or accept that an opt-out from that number cannot be matched?
3. **Over-long inbound text holds everything** until the owner clears it. An email reply with a quoted thread passes 4,000 characters routinely. Keep one bound for every channel, or a larger one for email?
4. **Faults**: retry and then dead-letter (CLM-4), or keep closing the row at once?
5. **The owner's console opt-out** recorded in a form that does not normalise is ignored by the alert. Refuse such an entry at the console?
6. **Ceilings**: the number of claims of one row before it is dead (CLM-5), next to the limit on owner alerts across emergencies already on your list.
7. **A sender that answers ok without a message id**: sent or failed (CLM-11)?
8. **A failed attempt recorded under the row's key**: may the retry go (CLM-6)?

## Not checked

- No whole-suite run; only `tests/unit/automations` and the eight claim files.
- No wall-clock measurement; costs are operation counts.
- No real queue, database, sender or provider: every runner result is against the in-memory ports.
- `libphonenumber-js` beyond North American and one UK number.
- The 181 skip-against-skip divergence classes were not adjudicated one by one.
- The 1,865 sends in the junk-slot fuzz were checked for well-formed plans only, not each for being a right send.
- The author's other 26 mutations were not ported.
- The existing engine files (`decide.ts`, `stops.ts`, `caps.ts`, `consent.ts`, `quiet_hours.ts`) were read as given, not re-reviewed.

## Where the evidence is

All under `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/claim_secrev_fO4Iwt/`:

- `copy/tests/probe/gen.ts`, `diff.test.ts`, `inspect.test.ts`, `targeted.test.ts`, `junk.test.ts`, `extra.test.ts`: the generator and probes (run with `pnpm exec vitest run tests/probe/<name> --silent=false` in `copy/`; `SEEDS=139547,438501 … inspect` replays a seed)
- `diff_400k.txt`: the differential's classes with seeds
- `targeted.log`: the probe output quoted above
- `mutate2.py`, `mutations_all.log`: the mutation list and results (`mut/` is the clean copy it ran in)
- `fix/`: the copy with CLM-1's fix tried against the frozen tests
- `model/`: the author's model at `3ff2ff0`, 578 of 578
