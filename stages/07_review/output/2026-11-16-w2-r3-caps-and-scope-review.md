# Security review: call caps and the run-time control for the two worlds (lane E; commits `4512b43` tests, `2184627` code, on `rebuild/caps`)

Date: 2026-11-16. Reviewer: an independent agent (opus) that wrote neither the tests nor the code,
working in its own copy with the embedded database and the local PostgreSQL 17 cluster (as the
runtime role, grants applied); filed by the coordinator.

## Verdict, round 1: NOT APPROVED

More model-path calls than the caps allow can be reproduced on real PostgreSQL with the real
system clock. Everything else probed holds or is a registered limit. `git diff 4512b43 2184627 --
tests` is empty and no production branch exists only to pass a test.

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| CR-1 | High | `src/services/spend_caps.ts:69` counts only rows that started no later than the call itself. Call A reads the clock first but its row lands after call B has inserted and counted: B does not see A (not stored yet) and A does not see B (B started later), so both reach the model at any limit. On real PostgreSQL, 30 concurrent greetings from one number with the per-number limit at 3 gave 4 or 5 model-path calls in 3 of 40 rounds; with that line removed in the reviewer's copy, never above the limit. The line is older than this change, but D-030 now claims the guarantee it breaks | Fix: a call counts every row of its bucket already stored in the window, whatever its start time. Under a burst this can cap slightly below the limit (same-instant calls count each other), which fails closed and is registered (CR-8) |
| CR-2 | High | The same line: a clock that steps back hides the calls already made (shared limit 2; two calls, the clock moves back an hour, two more calls: four model-path calls in a day) | Same fix |
| CR-3 | Medium | Every capped call takes a blocking advisory lock for the owner alert before its greeting is spoken, with no bound on the wait: one stuck alert transaction leaves every capped caller of that cap in silence (shown on real PostgreSQL: no greeting after 4 s while another session held the lock) | Fix: the capped greeting never waits on the alert. The alert takes the lock without waiting (if another call holds it, that call is writing the alert) and runs so that the first sentence is not delayed by it. Exactly one alert per cap per window still holds |
| CR-4 | Low | Two definitions of "withheld": the call's own bucket comes from normalising its value again, the stored rows' buckets from `from_e164 IS NULL`. A stored caller ID that is not null but no longer normalises is then never capped at all. Not reachable through `startCall` today | Fix: one rule, the stored value, decides the bucket for the call and for the rows |
| CR-5 | Low | Three genuine public registries that behave as something else are accepted: own `execute`, `names` and `specs` replaced by an owner registry's bound methods; a subclass whose constructor resets the prototype; a prototype swapped after the check. Each needs code already running inside the brain's process | Registered, not fixed: both cheap hardenings (refusing own keys other than `scope`; binding methods at check time) break tests that spy on a registry instance, and the threat needs code execution in the process, at which point nothing in the process is safe |
| CR-6 | Low | The freeze of the public tool list is shallow: the schema objects inside a frozen definition can still be changed | Registered, not fixed: freezing a schema library's objects risks breaking its internals; nothing in `src/` writes to a definition |
| CR-7 | Info | A closed 24-hour edge lets the limit plus one through across exactly 24 hours | Accepted (the window's edges are as ruled) |
| CR-8 | Info | A burst of simultaneous calls can be capped below the limit | Accepted: fails closed, the calls are still answered |

The implementer's listed weaknesses, as rated by the reviewer: the alert's identity (kind, exact
title, no call link) is accepted and registered, with a marker an owner cannot create to be added
before any owner-side task creation exists; the separate transactions for the cap decision and
the alert are accepted (it heals itself: the next capped call retries); an outage during the
alert costing the capped call its greeting is accepted (the caller is answered by the spool
apology and the name is kept); the changed meaning of `calls_total` is accepted and registered;
the `deps` spread is accepted; stored caller IDs that do not normalise are CR-4; the runtime
role's right to take the advisory lock is now tested (grants applied, one task per cap per window
in every run as the runtime role; a real runtime login was not tested, invariant 12).

## Verified and found sound

Run-time limits fail closed for undefined, null, NaN, Infinity, a numeric string, a boxed number,
an object with `valueOf`, a BigInt, 0, -0, negatives, fractions, a getter, an inherited value and
a Proxy that lies about its descriptor. Load-time limits likewise. Bad counts from the driver are
refused. Odd caller IDs ("+", empty, whitespace, "anonymous", "911", 30 digits, full-width
digits) all land in the withheld bucket only. A capped call is answered and its lead kept (a
callback task linked to the call, no model request). With the alert insert failing in five
different ways the greeting is still the capped one and the callback task is stored. Exactly one
alert per cap per window under 20 concurrent trips, two caps at once, five windows, three runs.
No digit run from any caller number in the alert or its audit row. Simulated calls neither use a
real bucket nor alert. The registry check refuses primitives, functions, arrays, plain objects,
`Object.create` of the prototype or of a real registry, Proxies (no trap ran before the check),
owner registries, `Reflect.construct` with another target, subclasses, and a registry from a
second evaluation of the module. A tool's scope label is read once. The check is the first
statement in both constructors.

## Not provable on one machine

How often CR-1 happens under production pool and network timing (3 of 40 rounds locally); a real
runtime-role login; lock behaviour with a real network stall.

Found outside this change: a permanently invalid clock throws a `RangeError` in
`src/receptionist/finalize.ts:126`, so `end()` fails while writing the spool record (older than
this change; registered).

## Re-review of round 2 (commit `73718af`): NOT APPROVED

CR-1 to CR-4 are CLOSED. On real PostgreSQL as the runtime role: 120 rounds of 30 concurrent
calls with a limit of 3 never went over (highest round 3); 180 more rounds with identical and
skewed start times across the three buckets, highest 2. The capped greeting arrived in 4 to 41 ms
while a lock was held on the task table. Exactly one alert per cap per window in every run. The
alert's own limits fire at 10.0 s and release its lock, leak nothing to the pooled connection's
next user, and the 30 s backstop resolves `end()`. `git diff fe4b181 73718af -- tests` is empty.

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| CR2-1 | High | The alert arms an idle-in-transaction limit; when the server ends that connection (the event loop stalled 10 s during an alert), the client emits an error nobody listens for and the brain process exits: every live call goes silent | Fix: the alert arms nothing that ends its session. The database-edge lane's client already bounds every runtime connection and keeps an error listener on it; this lane is rebuilt on top of it and sets no limits of its own |
| OUT-1 | High, older than this change | Any transaction whose backend the server ends crashes the process the same way (a failover, an operator's kill) | Closed by the database-edge lane (DB-1, DB-3: listeners for a connection's whole life; a typed error instead of a crash). To be shown with this reviewer's probe after that lane is merged |
| CR2-2 | Medium | With no upper bound on start time, rows stamped in the future count until real time passes them: a clock that jumps forward a year and comes back caps every caller for a year. Fails closed (callers answered, leads kept, the owner alerted) but nothing bounds it and recovery means editing the database | Registered as a known limit with a runbook step, not fixed: bounding future rows by a skew brings the backward-step hole back for any step larger than the skew, and moving cap accounting to the database server's clock is a design change for the operations layer. The host's clock is to be kept by the usual time service; an alert on clock jumps goes on the operations list |
| CR2-3 | Low | If `/end` arrives before the cap decision, `end()` resolves with no alert pending and the alert is written afterwards | Closed by the ruling on item 4 below |
| CR2-4 | Low | A start repeated with the same provider call id reuses the stored row and leaves it out of its own count (five sessions of one provider call all reach the model at a limit of 1) | Accepted and registered: one provider call is one call for the caps; reachable only by the authenticated transport after a restart or after more than 1,000 ended calls |
| CR2-5 to CR2-7 | Info | A session-level advisory lock held by a session that never ends suppresses the alert (needs database access); the alert holds one pooled connection per cap for up to its limit; on the embedded database the greeting queues behind the alert's transaction (no deadlock) | Registered |

**Item 4, the reviewer's plain answer, and the ruling.** Waiting for the alert inside `end()` is
not compatible with keeping `/end` prompt and lock-free: with the task table locked, each capped
call whose alert holds the lock takes 10 s to end, and 30 s if the alert never settles; the HTTP
response waits and the call keeps its slot. Ruling: `end()` resolves on the call's own finish
alone; alerts in flight are tracked for the process and drained, with a bound, when the app
closes; tests wait on that drain. This also closes CR2-3.

Test gaps: removing the transaction's limits survives every frozen test (moot once the lane sets
none of its own); a blocking lock, a remembered "busy" and `end()` not waiting are caught only by
the PostgreSQL proof.

Order: this lane waits for the database-edge lane to merge, is then brought up to date with the
kernel branch, and gets a third round (the test author first: the drain, CR2-1 on the bounded
client, the tests that waited on `end()` re-pointed at the drain).

## Final scoped check of round 3 (commits `a82709f` tests, `6142497` code, on the kernel branch with the pool fix): APPROVED WITH FIXES

CR2-1, OUT-1 and CR2-3 are CLOSED on the bounded client: with the event loop blocked for 7 s the
alert's caller gets a typed error and nothing reaches the process; a backend terminated inside
any transaction gives a typed error and the next query succeeds; an alert whose call ended first
is still written exactly once, after the drain. `git diff a82709f 6142497 -- tests` is empty.

What bounds the alert now, measured on real PostgreSQL (in each case the failed alert writes
nothing and the next capped call writes exactly one): a lock wait ends at the lock timeout (about
1 s); a slow statement at the statement timeout (3 s); an answer lost on the network at the read
deadline (4 s); an idle transaction at the idle limit (5 s); a terminated backend at once. Exactly
two alerts in each of 15 windows of 24 concurrent calls over two caps. `/end` with a real lock
held answered in 4 ms and freed the call's slot while the alert was still in flight. App close
with a bound of 300 ms took 307 ms and nothing was written afterwards. Under 60 concurrent capped
calls with the task table locked the greeting's median was 70 ms (66 ms with no tracker).

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| CR3-1 | Low | An alert abandoned during its audit insert is still committed by the driver and written after close began (the one correct alert; harmless) | Registered; a check after the audit insert goes on the sweep list |
| CR3-2 | Low | Test gaps: the frozen suite proves abandonment only before the transaction starts; start-after-close, abandonment at each statement, the check between two caps, the drain loop and the default close bound are not pinned (7 of 15 mutations survive the frozen suite; the reviewer's own probe kills 4 of them) | Registered; pins on the sweep list |
| CR3-3 | Medium, documents | `docs/limitations.md` and `docs/runbooks/operations.md` still describe the old caps and say D-030 is not on this branch; the runbook step the accepted-limit pin names does not exist | Must be fixed before this is pushed: done in the documents pass that goes up with the merge |
| CR3-4 | Info | A greeting in flight when close starts may reach the cap decision after close: its alert is refused and written by the next capped call. `drain()` has no bound (only tests call it) | Registered |

Registered as before: CR2-2 (a forward clock jump over-caps for the length of the jump), CR2-4
(one provider call id is one call), CR2-5 to CR2-7, CR-5 and CR-6.

This was the last review of the lane. Verdict on the code: approved. The coordinator's run of the
whole gate inside the lane on this base: `import boundaries: ok`; `pnpm test:pg` 17 files, 87
proofs; `pnpm check` exit 0, 353 files, 6,901 tests; 65 fixtures.
