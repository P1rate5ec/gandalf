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
