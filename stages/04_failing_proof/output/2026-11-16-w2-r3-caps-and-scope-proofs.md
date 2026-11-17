# Failing proofs: call caps and the run-time control for the two worlds (task r3 rebuilt)

Date: 2026-11-16. Author: the test author of lane E (opus), filed by the coordinator. Frozen on
the local branch `rebuild/caps` (see `git log rebuild/caps`). Rulings pinned: D-030 (SEC-2,
SEC-3, and the run-time half of SEC-8).

## What was added

85 tests: 84 on the embedded database in six files, one on real PostgreSQL. 70 fail at the
frozen commit for the reason each names; 15 are labelled regression pins.

| File | Tests | IDs |
|---|---|---|
| `tests/unit/config/w2_r3_withheld_cap_config.test.ts` | 19 | CAP-6 at configuration load (3 pins) |
| `tests/unit/receptionist/w2_r3_withheld_bucket.test.ts` | 6 | CAP-1, CAP-2, CAP-5 (the spoofing limit, a pin) |
| `tests/unit/receptionist/w2_r3_spend_bound.test.ts` | 19 | CAP-3; CAP-6 at run time (3 pins) |
| `tests/unit/receptionist/w2_r3_cap_alert.test.ts` | 9 | CAP-4 (1 pin) |
| `tests/security/w2_r3_registry_scope.test.ts` | 22 | RS-1, RS-2, RS-3 (2 pins) |
| `tests/security/w2_r3_public_list_frozen.test.ts` | 9 | RS-4, RS-5 (5 pins) |
| `tests/postgres/w2_r3_cap_alert_race.pgtest.ts` | 1 | CAP-4 under real concurrency |

One existing assertion was extended by the test author on the coordinator's ruling:
`tests/unit/config/business.test.ts`, "conservative behavioural defaults", gains the line
`max_withheld_calls_per_day: 50,` (the test compares the whole `limits` object).

## Why the groups fail today

- Configuration: `limits` is a strict object, so the new key is refused as unknown.
- CAP-1 to CAP-3: withheld calls count toward the shared cap (after 10 withheld calls with a
  shared cap of 2, callers with a caller ID never reach the model).
- CAP-4: no owner task is ever written when a cap trips.
- CAP-6 at run time, a real fail-open: a configuration handed in without the schema (a limit
  deleted or not a number) compares against `undefined`, so the call goes to the model with no
  cap at all.
- RS-1, RS-2: both constructors accept any registry. RS-3: the registry accepts any scope value,
  the scope can be deleted, imitations, subclasses and swapped prototypes are accepted. RS-4: the
  public tool list is not frozen, a tool's `execute` can be swapped, the registry's tool table is
  reachable and replaceable.

Wrong versions built outside the repository, each caught: one counter with two limits (8 tests);
a scope check that reads only the label (4); a task on every trip (5); a frozen list with mutable
elements (1); an alert window by calendar day (1); no lock on the alert (2, and on PostgreSQL 3
tasks where 1 is required); no run-time check of the limits (6); a tool table in a public Map
(1); a changeable scope label (1); the caller's number in the alert text (1); no prototype or
subclass check (2); an alert on a failed check (1); an alert for a simulated call (1); simulated
calls counted (1). A reference implementation outside the repository passes all 85.

## Rulings and resolutions (FOR BOBBY TO CHECK)

1. "A day" is the rolling 24 hours before the call's start, in UTC, as the code defines it today;
   the alert uses the same window (a trip 1 ms short of 24 hours after the last alert adds no
   task; one at exactly 24 hours does).
2. A capped call still counts toward its own bucket, so a flood never refills it while it lasts.
3. Which cap tripped: the audit row carries it and the alert task's title names exactly one of
   `shared`, `withheld`, `per-number`. No task carries a caller's number in any form.
4. An absent limit takes the placeholder default (50 for the new one); a key that is present but
   empty fails at load; a configuration handed in without the schema with a bad limit goes to
   the controlled fallback (defence in depth beyond the letter of CAP-6).
5. A failed counter read goes to the scripted fallback; an outage goes to spool mode. A failed
   cap check raises no owner task (it stays a logged, countable event).
6. Simulated calls use up no real bucket (already so, D-041) and never alert the owner.
7. Refusing a registry means a `ToolRegistryError` thrown synchronously, before any call row.
8. **The run-time control, narrowed by the coordinator.** The first brief asked that a registry
   holding any tool outside the public list be refused. That is stricter than D-030 and broke 15
   existing tests in six files that hand the call session a public-scoped registry with test
   tools. Withdrawn. The control requires: a genuine registry (not a plain object, a delegating
   object, `Object.create` of the prototype, a subclass overriding `execute`, or a swapped
   prototype), a scope that is exactly `public` and can be neither changed nor deleted, and tools
   that each declare scope `public` (an owner-scoped tool already cannot be built into a public
   registry). A genuine public registry holding an extra public-scoped test tool is accepted, and
   that is pinned.
9. RS-4 tests the tool table and the scope label, not method replacement on an instance (two
   existing test files spy on a method).

## Seams the tests assume (for the implementer)

- Configuration: `max_withheld_calls_per_day: positiveInt.default(50)` in `limits`.
- Counting (`src/services/spend_caps.ts`): withheld calls (`from_e164 IS NULL`) count only in
  their own bucket; `SpendCap` gains `"withheld"`; each limit is checked at run time to be a
  positive safe integer and a bad value throws into the existing `check_failed` path.
- Alert: raised after `markSpendCapFallback` in `call_session.ts`, only when a cap is over, the
  check did not fail and the call is not simulated; one task per cap per rolling 24 hours, written
  atomically; no call link, a kind other than `callback`, no number in the text, a creation time
  equal to the call's start.
- Registry (`src/tools/registry.ts`): the tool table and specs in true private fields; `scope` an
  own property that is neither writable nor configurable; the constructor refuses any scope other
  than the strings `public` and `owner`; the instance is not frozen. A check that throws unless
  the registry is genuine, its prototype is exactly `ToolRegistry.prototype` and its scope is
  `public`, called first in `createCallSession` and in `buildBrainApp`.
- Public list (`src/tools/public/index.ts`): `PUBLIC_TOOL_DEFINITIONS` and every definition
  frozen.

## Not prevented by these proofs (registered)

Swapping a live registry's prototype after a session was built; replacing methods on a registry
instance; mutating a tool's schema internals; patching `ToolRegistry.prototype` for the whole
process. Each needs code already running inside the brain's process.

## Round 2 (after the security review; frozen on `rebuild/caps`, see `git log rebuild/caps`)

26 more tests with the prefix `w2_r3b_`: 15 on the embedded database, 11 on real PostgreSQL as
the runtime role. They pin the rulings on CR-1 to CR-4 of
`stages/07_review/output/2026-11-16-w2-r3-caps-and-scope-review.md`.

| ID | What it pins | Fails today because |
|---|---|---|
| CAP-7 | Calls whose rows land in a different order from their start times still count each other, for the per-number, shared and withheld buckets: a deterministic reproduction at the service and the session level; on PostgreSQL a deterministic proof (call A has read the clock, its insert is held back, another session commits call B started 1 ms later, A must be capped), 20 rounds of 30 concurrent calls, and 10 rounds whose start times run against the sending order | the count has an upper bound on start time; the skewed rounds went over the limit in 30 of 30 rounds (5 to 16 model-path calls against a limit of 3) |
| CAP-8 | A clock stepping back (an hour; more than a day) hides no call already made | same line |
| CAP-9 | A capped call's greeting completes while another session still holds what the alert needs, and that call never queues behind the alert; exactly one alert afterwards, including when the first writer's statement is cancelled (the next capped call writes it) | the alert takes a blocking lock before the greeting |
| CAP-10 | One rule decides a row's bucket (the reviewer's five rows, all limits 1: the first reaches the model, the other four are capped) | the call's bucket and the rows' buckets are decided by two rules |
| CAP-11 | Pins for the two accepted limits: a burst may be capped below the limit but every caller is answered and gets a callback task; the 24-hour edge as ruled | (pins) |

Honest note on the race rounds: against today's code the ticking-clock rounds go over the limit in
about 1 round in 100, so that test fails only sometimes; it is backed by the deterministic proof
and by the skewed rounds, which fail every time. Six wrong implementations were built outside the
repository and each is caught (keeping the upper bound; a mutex inside one process; a blocking
lock before the greeting; a blocking lock in the background; a try-lock that never retries; the
bucket decided by normalising again). A reference fix passes all of them and the whole suite.

Resolutions accepted by the coordinator: on PostgreSQL the second call of the deterministic proof
is a row committed by another database session, so serialising calls inside one process cannot
pass; the alert is stalled with a table lock, not by naming the implementation's lock keys; a
capped call must never become a second lock waiter, so an alert that waits in the background is
also refused; the alert is expected to be written by the time `end()` resolves. Ruled by the
coordinator for the implementer: an outage inside the alert is logged and swallowed (the call's
own writes meet the outage and spool on their own); the wait for the alert at the end of a call
is bounded by the database client's limits.

Recorded as a slip, with no effect on the repository: the author's first command had a shell glob
error and ran the whole embedded suite once in the lane (309 files; only its own 12 new tests
failed).
