# F-02, the clock: independent security review (2026-11-25)

Reviewer: Opus; wrote none of its tests or code. Reviewed: `lane/w1-f02`, `482fa56..abedd83` (read only). Mutants and probes ran in a
scratch copy; real-server runs on the throwaway PostgreSQL 17 at `127.0.0.1:54331`, test data only. No whole suite, no push, no
`.env` file. Layer claimed: simulation and one throwaway server; nothing about a deployed database.

## Verdict

**Not ready to merge: one fix round.** F1 (FL-108) must be fixed: the page says "Test mode: nothing is sent" while a worker sends, and
this is easier to reach than FL-108 says. F2 (FL-105) should go in the same round: the clock sends words that `DELIVERY_SINCE` would
have held, and the safe half is one condition. F3 to F8 are low or named. The row security, the lock, the loop, the audit change, the
logs and the signal handling held against everything tried.

**The implementer changed no test** (ran: `git diff --stat 2049116..abedd83 -- tests` is empty).

## Findings, ranked

### F1. Medium, must fix: an `off` worker overwrites a sending one's `on` (FL-108, understated). Ran.

`src/services/heartbeats.ts:68-82` (`lt(updatedAt, silent)`), believed without end by `src/domain/heartbeat/words.ts:75`, while
`src/cli/deliver.ts:93-99` lets a sender go on when its heartbeat fails. Silence of a row is not proof that its writer stopped.
FL-108 names two ways in. Four were looked at; each needs one `off` and one sending worker on one database (the `off` one can be a
single `pnpm deliver` typed in a shell without the settings):

| Scenario | Result (probe) |
|---|---|
| A. The computer sleeps for more than ten minutes. The `off` loop wakes first and writes `off`; the sender's next pass sends **before** it records (`deliver.ts:101-123` records after the pass) | 1 message sent, page during the send: **off** |
| B. The sender's heartbeats fail (grant, table) and it goes on | 1 sent, page **off**, and still **off** an hour later: nothing ever corrects it |
| C. Two computers: the sender's clock is 11 min slow, or the `off` one's is 11 min fast. Both healthy | Page **off** after each pass of the `off` worker, up to the sender's next pass (slow sender); same on a page served by the fast computer |
| D. One pass longer than ten minutes (FL-108's own) | Reasoned; same statement |

Weight: no message goes that would not have gone, so not High. But design section 2 rests the owner's trust, and F-04's button words,
on this one sentence, and it fails in the wrong direction, without end in B, with no line on any screen but the sender's.

**Smallest correct fix: `off` never goes over `on`, whatever its age.** In `recordWorker`:

```ts
	// `off` never goes over `on`: a silent sender is not a stopped one.
	const mayWrite = ne(processHeartbeats.state, "on");
```

The row stays `on`; `sendingOf` then says "Sending: on" for ten minutes and "Sending: not known" after. No migration, no change to
`deliver.ts` or the pages. Cost: after any worker has sent, "Test mode" does not come back by itself. Way back, for the runbook: with
every sending worker and the carrier stopped, the owner role deletes the worker's row; the next `off` worker writes it. Do not have a
stopping sender write `off`: with two senders that is the same fault.
Tried in the scratch copy: A, B and C (both ways) become "not known" or "on"; of `heartbeats.test`, `words.test`, `delivery/cli.test`
and `admin_follow_ups.test` only one test fails (the first below); `heartbeats_race` 3 of 3; all of `tests/integration/delivery` passes.

Tests (author, red first):
1. `tests/integration/services/heartbeats.test.ts` "an off worker beside a sending one changes nothing until that one is silent":
   becomes "... changes nothing, however long that one is silent" (after `WARN_AFTER_MS + 1` and after a day: the row is unchanged and
   `sendingOf` is `not_known`; `on` still writes at once over `off`; with the row deleted, `off` writes).
2. Same file: an `off` worker whose clock is 11 min ahead, and a sender whose clock is 11 min behind: never `off`.
3. `tests/integration/delivery/cli.test.ts`: scenario A (in the sender's loop: wait, 600,001 ms pass, `cli({}, ["--loop"])`, then a
   message goes; read `sendingOf` inside `sender.before`), and scenario B on "once running, a heartbeat that fails holds nothing back".
4. `tests/integration/http/admin_follow_ups.test.ts`: `on`, eleven minutes, `off`: both pages "Sending: not known", not `TEST_MODE`.
5. `tests/postgres/heartbeats_race.pgtest.ts`: the same race with a committed `on` row older than ten minutes.

Also true, for the runbook: a `pnpm deliver` from code older than 0018 that is still running records nothing. Stop every old worker at
the upgrade.

### F2. Medium, should fix now: a clock start makes words go that `DELIVERY_SINCE` would have held (FL-105). Ran.

`src/services/follow_ups/queue.ts` (`deliveredAt: ctx.now`) with `src/services/delivery/source_follow_up.ts:23-38`. Probe: a review
request queued six days before, function on, `DELIVERY_SINCE` one hour ago. No pass: 0 sent. One pass, then the worker: **1 sent**.
Reach: up to `stale_after_days` (default 14). "Run now" could always do it; a person pressed that. The clock does it unattended, also
after it was down for days beside a running worker, which the runbook's first-start step does not cover. `DeliverySettings.since`
says "Nothing made before this is ever sent". Invariant 7 (fail closed) settles what happens while Q-63 is open: held.

Smallest fix, tightening only, in `followUpCandidates`: join `followUpQueue` on `queueId` and add
`gte(followUpQueue.createdAt, settings.since)` (`since`, not `floor`: a row put off by quiet hours must not age out). Tried: the probe
gives 0 sent; all of `tests/integration/delivery` passes. Tests: `tests/integration/delivery/follow_ups.test.ts`, "queued before
DELIVERY_SINCE, carried out after it: not sent", with a row queued after it as the control, and a row queued after `since` but held
overnight still going. If Bobby answers Q-63 the other way the condition goes. Without this fix it must stay a gate before any real start.

### F3. Medium when text replies are first switched on; may be named until then: the carrier sends under "Test mode" (FL-104). Ran.

`src/cli/carrier_server.ts:111-115`. Probe: worker `off`; `sendReply` with `CARRIER_TEXT_REPLIES=on`: 1 sent, page **off**. Unlike F1 it
needs no accident: two processes, two sets of settings. "The runbook says to give both the same settings" is not a guard. The evidence is
already in the database: every real send, the worker's and the carrier's, writes a `carrier_deliveries` row with `attempts > 0` before the
provider is asked (`services/delivery/ledger.ts`, `begin`). Fix: `runningOf` says `off` only when there is also no such row in the last
24 hours. It is a second guard for F1 too. Required before `CARRIER_TEXT_REPLIES` is on anywhere real. Test: the probe above, on the page.

### F4. Low: the pages' note can still be false beside "Sending: on" (FL-109, but this sentence is the lane's own). Reasoned.

`src/http/admin/view_follow_ups.ts:411`, `view_functions.ts:96`: "Every message here is SIMULATED, NOT SENT: it is a row in a table on
this machine", shown together with "Sending: on", which the lane's own test pins (`says(["Sending: on", LABEL])`). With
`DELIVERY_FOLLOW_UPS` on, the worker sends from those rows. The row labels may wait for UI-02; the note should be shown only when `sending`
is `off` or, better, say "a row in the outbox". "On this machine" is false for a remote database. Before any real start at the latest.

### F5. Low: the test drive promises a minute with no clock running. Ran.

`src/http/phone/due_app.ts:138`. With the lock held elsewhere the process says "another clock is already running" on stderr, the page
opens, and `POST /advance` still answers "goes to the outbox within a minute". The same after a lost session (seen: the line, the page at
200; the loop is not started again, and the advice "Start it again with pnpm clock" is wrong there). Simulated, local. Fix: "on the clock's
next run"; the lost line without `pnpm clock` in the test drive, or a word in the test-day runbook.

### F6. Low: `testdrive_follow_ups.ts` has no test of its wiring (FL-101). Ran.

Six mutants, six survivors, against `clock.test`, `service_deps.test`, `due_control.test` and `due_app.test`: the pass at real time
(`pass:` dropped), the loop not started, not stopped on a signal, closed without waiting for the pass, awaited before `listen`, `.catch`
removed. I ran the real process on the throwaway server instead (a database named `gandalf_testdrive` there, dropped after): page 200,
heartbeat in real time, a good run; a second process keeps its page; a taken port exits 1 with class and code only; SIGINT and SIGTERM
together (what Ctrl-C under `pnpm testdrive` gives) exit 0 with the lock gone; a lost session is noticed within the minute. So it works
today and nothing keeps it so. One `tests/postgres` process test (start, beat, both signals, lock gone) is worth having; not blocking.
`main` of `clock.ts` **is** covered, by the process test alone: no signal handlers (2 failures), migration not forced off (3); the link key
by `service_deps.test`.

### F7. Low: what the clock must be started with is not in the runbook. Reasoned.

`docs/runbooks/operations.md` section 12 does not name `SITE_LINK_SECRET`: a clock without it writes other words from the same record, and
the worker then blocks them for good (`service_deps.ts`). Likewise `ADMIN_BUSINESS_CONFIG` (the admin's "Run now") against the clock's
default path, and the file being read once at start by a process meant to run for months: start it again after a change. Fails closed
(not sent), but loses follow-ups quietly.

### F8. Low, named here for the first time. Reasoned.

- A pass in which every row throws is a good pass: `totals.errors` 200, beat `ok`, "Last ran less than a minute ago"
  (`clock_loop.ts`, `run.ts`). On record (`errors` counts) and on the screen, not on the page.
- Two passes at once can each raise the same owner task (`owner_tasks.ts` reads, then inserts; the key's upsert keeps one): a duplicate
  task, never a message. Older than the lane; likelier with a clock beside "Run now".
- `UPDATE` on the heartbeat table lets the public role `LOCK TABLE` it: a heartbeat then waits for `lock_timeout` and fails, and the pages
  say "could not read". Same power as on 25 other tables. Goes with FL-99 and FL-107.
- `testdrive_follow_ups.ts`: `void loop.then(close)...` has no catch; a close that rejects would be an unhandled rejection. Local tool.

## FL-99 to FL-112

| Id | Judgement |
|---|---|
| FL-99 | Named is right. Fails closed. Ran: the public role takes the lock |
| FL-100 | Named is right; `isDependencyFailure` would tell the two apart in one line |
| FL-101 | Prefer a test (F6); not blocking |
| FL-102, FL-103 | Named is right; the design's words |
| FL-104 | Named only until text replies go on (F3); a gate, not a limit |
| FL-105 | **Fix** (F2) |
| FL-106 | Named is right until F-03a; it is an owner-visible nuisance and an audit row for each closing |
| FL-107 | Accepted. A future `updated_at` by a taken-over process reads "not known" |
| FL-108 | **Fix** (F1); its text understates the ways in |
| FL-109 | Row labels: named. The note: F4 |
| FL-110, FL-111 | Named is right |
| FL-112 | Unproven, as it says. The role's start-up option leaves `current_user` as a login of its own would, which is all the rule asks |

## What held

- **Row rule (ran, real server, grants from `applyRuntimeGrants`).** Beyond the lane's 7: a `pg_temp.has_table_privilege` with the search path
  turned round, an update of all rows (touches the worker's only), `for update`, a temp view, `on conflict do nothing`, a rule, an index, a
  comment, `session_replication_role`: the clock's row never changed. No `FORCE`: only the owner and superusers bypass, and
  `checkRuntimeRole` refuses a runtime role that is either, has `BYPASSRLS`, or is a member of one. Between `db:migrate` and the grants the
  default privileges let the public role insert, and row security is already on.
- **Sends.** The loop calls only `runFollowUps`, whose one sender is the outbox. Switches, quiet hours, consent, holds and caps are judged
  again at delivery under one lock. A cap cannot be passed by two passes at once: history counts queued and leased rows. A pass after the
  lock is lost, or one frozen by sleep, ends in the lease and the outbox's unique key; the worker asks the engine again at its own time. The
  exception is F2 (reasoned, with the lane's `clock_lock` tests run: 11 of 11).
- **Audit.** Every total and the sequence tasks keep the run row; holds, queueing, leases lost and each row's end have rows of their own; a
  pass that throws left no run row before either. Nothing reads `follow_up_run` rows. No pass that did something is hidden.
- **Back-off, stop, signals.** As the design says, and covered by tests that bite. A failed lock question is "lost", never "held".
- **Logs.** Class and code only, in every line seen (ended session, missing server, taken port, refused role); no address, host or name.
- **Migration 0018.** One table, three checks, row security, three policies; nothing else.

## Runs

| What | Result |
|---|---|
| 10 lane files, `--maxWorkers=2` | 187 of 187 |
| `heartbeats_role`, `heartbeats_race`, `clock_lock`, `clock_process` | 24 of 24 |
| Probes A, B, C, D (delivery), FL-105, row rule, the test drive process | as above |
| Mutants of the two `main`s | 9: 3 caught, 6 survived (all in the test drive) |
| F1's and F2's fixes in the scratch copy | probes closed; `tests/integration/delivery` 100 of 100 (probe files included); one expected failure in `heartbeats.test.ts` |

Not run: the whole suite, `pnpm check`, `pnpm test:pg` in full, a pooler, a deployed database.

# Round 1 re-check (2026-11-25, same reviewer)

Tests `b5f802e`, code `56633f4..add15a0`; read only, mutants and probes in a scratch copy, real server `127.0.0.1:54331`. The implementer
changed no test (ran: `git diff --stat b5f802e..add15a0 -- tests` is empty).

## Verdict: **merge**

F1 to F8 are closed or rightly named. No new finding blocks. No second fix round is needed; the four corrections of words below are for
the coordinator's documents commit. Two gates stand before any real start: FL-104 (before `CARRIER_TEXT_REPLIES`) and FL-119
(before `DELIVERY_FOLLOW_UPS`).

| | State | Checked |
|---|---|---|
| F1 | Closed | `setWhere` is `state <> 'on'` alone. Stuck on `off`: not by any program of this code. A sender's starting `on` always writes, or it refuses; after that nothing but the owner's delete takes `on` away. What is left: the row deleted beside a silent sender, and a worker older than 0018 (FL-108, FL-113), both named, and F3's evidence covers ten minutes after each of their sends. The other way, "not known" until the owner deletes the row, is the price and is in the runbook |
| F2 | Closed | `>= since` on the queue row, in the SQL, so old rows do not fill `MAX_CANDIDATES`. It is what `source_outbound.ts:63` already does. See "Never delivered" |
| F3 | Closed for ten minutes; FL-104 names the rest and is a gate | Ran as the office role on a real server, session time zones UTC, Toronto and Kolkata: 0 and 600,000 ms `not_known`, 600,001 `off`, an hour ahead `not_known`; `infinity` `not_known`. The public role may read it too. I had recommended 24 hours; a carrier that answers a text an hour reads "Test mode" for fifty minutes of it, so FL-104 must stay a gate |
| F4 | Closed while "on"; see correction 4 | Both pages, row labels included |
| F5 | Closed | Both sentences |
| F6 | Closed | The real `main`, with the process's edges faked |
| F7 | Closed | Runbook section 12 |
| F8 | Closed | See "Back-off" |

## Never delivered (F2)

Only rows whose queue row was made before `DELIVERY_SINCE`; whether by the clock, "Run now" or by hand makes no difference, since
`created_at` is set when the row is made and nothing rewrites it. There are two inserts in `src` (`queue.ts:40`, `stop_confirmation.ts:43`);
a STOP's answer never went this way. A row made by hand in SQL without a date gets `now()`. "Make it now" does not exist in this code: one
that makes a new row goes, one that acts on a row already queued before `since` does not. Two cases the owner may not expect (reasoned):
a row that waited for his yes since before `since`, approved today, never goes; and `pnpm deliver --dry-run` does not list such rows at all.
The cautious side of Q-63, and right until he answers. "Simulate" back-dates its rows, for made-up people, who are refused anyway.

## Back-off (F8): can one bad row slow the clock for ever? No. Ran, real engine, a row whose closing write always throws

| Such rows | Waits |
|---|---|
| 1, alone | 60 s, for ever: its lease is five minutes, so the passes between are empty and good |
| 3, 6 or 12, due a minute apart | 60, 120, 240, 480, then 600 s for as long as they last |

The clock never stops, the page warns, and any row that ends resets it; a good row waits at most ten minutes. An ordinary bad row (its facts
throw) is closed as dead at its sixth claim, so this is bounded; only a row whose own closing write fails lasts. The cost is in what
is due within minutes (the first reply to a missed call), in a fault that also says so on the page. Accepted. The log line holds totals only.

## Tests: strong

21 mutants of the fixes: **20 caught** (F1: an age of a day, no condition; F2: `>`, the moving floor, no birth; F3: attempts not asked,
`created_at`, unreadable as none, evidence ignored, a time ahead as old, `on` unsaid; F4: label in the list, label in the queue, the note; F5: the line;
F6: three of the six of round 0; F8: queued as ended, any error). **1 survived:** the evidence read before the worker's word
(`heartbeats.ts`, `readRunning`). The order is right as built and a wrong one would last one page load; not blocking.

## FL-113 to FL-119

FL-113 to FL-117 are right. Corrections of words:

1. **FL-118** (and the session log's cost line): one poisoned row alone does **not** make the waits grow; several whose leases overlap do.
2. **FL-105**: add the row approved by the owner after `since` but queued before it, and that the dry run does not list it.
3. **FL-104**: fine; keep "settle before `CARRIER_TEXT_REPLIES`" as a gate in the runbook's first-start list, not only here.
4. **FL-119** understates: under "Sending: not known" the note still says "Every message here is SIMULATED, NOT SENT", and that is where F1's
   three scenarios now land; under "Test mode" it is also said of rows sent before. Name it as a **gate before `DELIVERY_FOLLOW_UPS` is
   on**; UI-02 should read the row's own `carrier_deliveries` row. The test drive, always "not known", is why it was not simply turned round.

Ran besides: `rev_*` probes only. The whole suite, `pnpm check` and `pnpm test:pg` in full remain the coordinator's, on the merged tree.
