# F-02: the clock that runs the follow-ups — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The follow-up engine runs by itself every 60 seconds, one clock at a time, and the owner's pages say truthfully whether it is running and whether anything is really sent.

**Architecture:** A loop in `src/services/follow_ups/clock_loop.ts` takes everything it touches as ports (the pass, the lock, the wait), so it is proved with fakes. `pnpm clock` (`src/cli/clock.ts`) and the test drive's follow-ups process run the same command function over it. A two-row table, `process_heartbeats`, holds when the clock last ran and what the delivery worker says of itself; row security limits the public database role to the worker's row.

**Tech Stack:** TypeScript on Node 26, drizzle-orm 0.45 (PGlite in unit tests, PostgreSQL 15+ in `tests/postgres`), vitest 5. No new package.

**Spec:** `docs/superpowers/specs/2026-11-25-wave1-owner-workplace-design.md`, sections 1 to 3, 8 and the F-02 row of 10 (approved, D-103).

Status: plan only. Nothing here was built or run; every name cited from the code was read on `lane/f-docs` at `e2c77a0`.

## Roles

| Step mark | Who | Rule |
|---|---|---|
| **[T]** | Test author (opus) | Writes the red tests of Tasks 1 to 8 only, one commit per task, before any implementation. Sees them fail for the stated reason |
| **[I]** | A different implementer (opus) | Writes source only. Changes no test; a test it believes wrong goes back to the test author |
| **[R]** | Independent security reviewer (opus) | Wrote none of it. Task 9 |

## Global Constraints

- `pnpm clock`: every 60 s one `runFollowUps` pass; a pass that says `more` runs again at once, at most ten times.
- "A failed pass is logged by kind, waits 60 s, 120 s, up to 10 min, and never stops the process. Unreadable switches count as a failed pass." Waits are exactly 60, 120, 240, 480, 600, 600 ... seconds; one good pass resets them.
- "One clock at a time: an advisory lock on a dedicated session; a second clock, or a lost session, exits with a clear line."
- `DATABASE_URL` is required. The clock connects as the **office** role with `DATABASE_MIGRATE=off`.
- "A pass that did nothing writes no audit row."
- `process_heartbeats` (name, last_ok_at, last_error_kind, updated_at, a state word for the delivery worker), migration 0018; "the public role may write only the worker's own row, which the grants and a test must show". Every new column has a retention entry. F-02 is the first schema lane of wave 1: if 0018 is taken when the lane starts, stop and ask.
- Words: "Last ran 2 minutes ago"; a warning after 10 minutes without a good pass; "The clock is not running"; "Test mode: nothing is sent" only when the delivery worker has recorded that it is off; otherwise "Sending: not known".
- No change to the 30 functions. All still ship off. "Run now" (`POST /follow-ups/run`) stays. Nothing is sent by this lane: the engine's only sender is the local outbox.
- Admin pages: no script, `default-src 'none'`; `src/http/admin` imports only services, domain, config, itself and ports; `src/domain` is pure; services take time from `deps.clock`.
- Logs, errors and heartbeat rows carry a kind or a class and code (`describeFailure`), never a message, SQL, host, address or name.
- Two worlds: nothing under `src/receptionist` or `src/tools/public` is touched, and the import-boundary check passes unchanged. `pnpm check` is the gate; `pnpm test:pg` proves the lock and the row rule. Heavy runs only when no other full run is in progress on this machine.

## Review Focus

Input classes the spec implies but does not name. Each is pinned in the task given.

1. **The computer's clock is set back, or two processes disagree.** A last-run time in the future must not read as "Last ran less than a minute ago" for hours: it is a warning (Task 3).
2. **The lock session is gone but the pool is fine** (a pooler, `pg_terminate_backend`). The clock must notice before its next pass, not assume the lock it once took (Tasks 5 and 6).
3. **A public process renames a row it may write into one it may not** (worker row to clock row, or the clock's row to the worker's). Both refused (Task 1).
4. **An off worker started beside a sending one** must not turn the page to "Test mode: nothing is sent" (Tasks 3 and 4).
5. **The heartbeat cannot be written or read.** The clock keeps passing, a worker that cannot record itself does not start sending, the page still opens and claims nothing (Tasks 3, 4, 5, 8).

## File structure

| File | Responsibility |
|---|---|
| Create `src/db/schema_heartbeats.ts` | The table, its checks, its row rules, its vocabularies |
| Create `src/db/migrations/0018_process_heartbeats.sql`, `src/db/migrations/meta/0018_snapshot.json`; modify `meta/_journal.json` | Generated, not written by hand |
| Create `src/db/session_lock.ts` | An advisory lock held by one dedicated session |
| Create `src/domain/heartbeat/words.ts` | What the pages say of the two rows (pure) |
| Create `src/services/heartbeats.ts` | Write and read the two rows |
| Create `src/services/follow_ups/clock_loop.ts` | The loop, over ports |
| Create `src/cli/clock.ts`, `src/cli/stoppable_wait.ts` | `pnpm clock`; a wait a signal can end |
| Create `src/http/admin/view_clock.ts` | The strip on the two pages |
| Modify `src/db/schema.ts`, `src/db/runtime_role.ts`, `src/services/retention_coverage.ts` | Export; the third table list; three retention entries |
| Modify `src/services/follow_ups/run.ts`, `due_control.ts` | No empty audit row; `pass()` |
| Modify `src/cli/deliver.ts`, `src/cli/testdrive_follow_ups.ts`, `src/http/phone/due_app.ts`, `package.json` | Worker's word; the test drive's loop; the script |
| Modify `src/http/admin/pages.ts`, `view_follow_ups.ts`, `view_functions.ts` | Show the strip |

## Contradictions found, with the ruling this plan builds

| # | The design says | The code says | Ruling |
|---|---|---|---|
| C1 | The grants show that the public role writes only the worker's row | Grants are per table (`docs/database_roles.md`, "Accepted limits"), and `tests/unit/db/runtime_role.test.ts` requires `PUBLIC_WRITE_TABLES` to equal what the brain, the site and the carrier write; only `pnpm deliver` writes this table | Row security decides the row; a third list, `WORKER_WRITE_TABLES`, decides the table (Task 1). Still eight grant statements |
| C2 | A failed pass "never stops the process" | If the database itself goes away, the lock session dies too, and a lost session must exit | Loss of the session wins: exit 1 with its line. A failed pass with the session alive never stops it. Nothing restarts the clock on this machine; the page says "The clock is not running" |
| C3 | "Test mode: nothing is sent" when the delivery worker is off | Replies to texts are sent by `pnpm carrier` (`CARRIER_TEXT_REPLIES`), not by the worker | The worker records `off` only when all four switches it can see are off, text replies included. A carrier process started with other settings is a named limit |
| C4 | The worker's state is known or not known | In the test drive nobody runs `pnpm deliver`, so it reads "Sending: not known" there | Build as designed. A question for Bobby, because F-04's button words depend on it |
| C5 | "a clock with nothing on ... does carry out rows queued earlier" | Such a row is judged again. If its switch is off now it is closed as skipped, `switch_off` (`runner.test.ts`, "a switch turned off after queueing"); if its record moved on, skipped `stopped`; if its function is on, its outbox row is dated **now** and `DELIVERY_SINCE` compares that date (`source_follow_up.ts`), so a sending worker could send words queued before it | Build as designed. First start is a runbook step: stop `pnpm deliver`, start the clock, read the outbox, then decide (Task 9) |
| C6 | Nothing about owner tasks | A hold raises its task on every pass (`enqueueDraft`; not `once`). With a clock, a "may be a STOP" task the owner closes without clearing the hold comes back within a minute, with a new audit row each time | No change here (the functions are a non-goal); pinned as a limit in Task 9. The F-03a plan must handle "Done" on these |
| C7 | The pages will say whether anything is sent | `view_follow_ups.ts` and `view_functions.ts` say "No provider is connected; nothing leaves this machine", which is false while the worker sends | Task 8 replaces those sentences. The label "SIMULATED, NOT SENT" on outbox rows stays; it belongs to UI-02's words and is named there |
| C8 | Home shows the line | Home belongs to UI-03 and the shell to UI-02 | This lane ships the words and the reader; it shows them on the two existing pages only |

---

### Task 1: The table, its row rule, its lists (migration 0018)

**Files:**
- Create: `src/db/schema_heartbeats.ts`, `src/db/migrations/0018_process_heartbeats.sql`, `src/db/migrations/meta/0018_snapshot.json`
- Modify: `src/db/migrations/meta/_journal.json` (generated), `src/db/schema.ts` (end: `export * from "./schema_heartbeats.js";`), `src/db/runtime_role.ts`, `src/services/retention_coverage.ts`
- Test: create `tests/integration/db/heartbeats.test.ts`, `tests/postgres/heartbeats_role.pgtest.ts`; modify `tests/unit/db/runtime_role.test.ts`, `tests/integration/db/runtime_role_check.test.ts`

**Interfaces — Produces:**
```ts
// src/db/schema_heartbeats.ts
export const HEARTBEAT_NAMES = ["follow_up_clock", "delivery_worker"] as const;
export type HeartbeatName = (typeof HEARTBEAT_NAMES)[number];
export const BEAT_ERROR_KINDS = ["switches_unreadable", "database", "unexpected", "provider_refused"] as const;
export type BeatErrorKind = (typeof BEAT_ERROR_KINDS)[number];
export const WORKER_STATES = ["on", "off"] as const;
export type WorkerState = (typeof WORKER_STATES)[number];
export const processHeartbeats: PgTable; // "process_heartbeats": name text pk; last_ok_at, updated_at (not null) timestamptz; last_error_kind, state text
// src/db/runtime_role.ts
export const WORKER_WRITE_TABLES = ["process_heartbeats"] as const;
```
**How it is enforced (the decision, word for word):** three checks and three policies, declared in `pgTable`'s extra config with `check` and `pgPolicy` (`drizzle-orm/pg-core`), so that `db:generate` writes the SQL and the snapshot agrees.
- `process_heartbeats_name_check`: name in the two names. `process_heartbeats_error_check`: kind null or one of the four. `process_heartbeats_state_check`: `("name" = 'delivery_worker' and "state" is not null and "state" in ('on','off')) or ("name" = 'follow_up_clock' and "state" is null)`.
- The rule R, as raw SQL: `"name" = 'delivery_worker' or pg_catalog.has_table_privilege(current_user, 'public.follow_up_switches', 'UPDATE')`.
- Policies: `heartbeats_read` for select using `true`; `heartbeats_insert` for insert with check R; `heartbeats_update` for update using R **and** with check R. No delete policy.

Why R: the migration cannot name the roles (they are Bobby's), and the one thing that separates the public role from the office role is a grant. The office may update `follow_up_switches`, the public role may not. R fails closed: a role with neither may write only the worker's row. The table's owner and a superuser bypass row security, as they bypass the append-only triggers. `USING` is on the update so that the clock's row cannot be taken over by renaming it; that update changes nothing and raises nothing, which the test must show by reading the row.

`OWNER_ONLY_TABLES` becomes every table in neither `PUBLIC_WRITE_TABLES` nor `WORKER_WRITE_TABLES`; so statement 8 leaves this table's `INSERT` and `UPDATE` to the runtime role, `src/services/preflight/grant_reads.ts` expects them with no change, and the number of statements stays 8. Retention: add `process_heartbeats.name`, `.last_error_kind`, `.state` to `NOT_PERSONAL_COLUMNS` (comment: two rows, states and codes); `PERSONAL_DATA_COLUMNS` stays 88. No purge: the table can hold two rows.
- [ ] **Step 1 [T]: red tests in `tests/integration/db/heartbeats.test.ts`** (PGlite; `createTestDatabase`)
```ts
const put = (name: string, state: string | null, kind: string | null = null) =>
	db.execute(sql`insert into process_heartbeats (name, state, last_error_kind, updated_at) values (${name}, ${state}, ${kind}, now())`);
test("only the two names, the four kinds and the worker's two states fit", async () => {
	// on an empty table, so that no refusal is a key clash
	for (const [name, state, kind] of [["brain", null, null], ["follow_up_clock", "on", null], ["delivery_worker", null, null], ["delivery_worker", "maybe", null], ["follow_up_clock", null, "+14165550123"]] as const)
		await expect(put(name, state, kind)).rejects.toThrow();
	await put("follow_up_clock", null);
	await put("delivery_worker", "off", "provider_refused");
});
test("the migration is journaled and row security is on, with three policies and no delete policy", async () => {
	const [t] = (await db.execute(sql`select relrowsecurity as on from pg_class where relname = 'process_heartbeats'`)).rows;
	expect(t?.on).toBe(true);
	const p = await db.execute(sql`select policyname, cmd, qual, with_check from pg_policies where tablename = 'process_heartbeats' order by policyname`);
	expect(p.rows.map((r) => [r.policyname, r.cmd])).toEqual([["heartbeats_insert", "INSERT"], ["heartbeats_read", "SELECT"], ["heartbeats_update", "UPDATE"]]);
	for (const r of p.rows.filter((r) => r.cmd !== "SELECT")) expect(String(r.with_check)).toContain("has_table_privilege");
	expect(String(p.rows[2]?.qual)).toContain("has_table_privilege");
});
```
- [ ] **Step 2 [T]: change the existing list tests.** In `tests/unit/db/runtime_role.test.ts`: "every table but those ..." expects `[...revoked(), ...PUBLIC_WRITE_TABLES, ...WORKER_WRITE_TABLES].sort()` to equal `declared().sort()`; in "so do the commands that share their role" deliver's writes must be in the union of the two lists; "the list is what the brain, the website and the carrier line really write" stays **unchanged** (it proves none of the three writes a heartbeat); add:
```ts
test("the row rule's pivot is the owner's: the public role may never write the switches", () => {
	expect(revoked()).toContain("follow_up_switches");
	expect(revoked("office")).not.toContain("follow_up_switches");
	expect(revoked()).not.toContain("process_heartbeats");
});
test("deliver writes the heartbeat and the spool and calendar commands do not", () => {
	expect([...writersOf("src/cli/deliver.ts", [RELEASE])]).toContain("process_heartbeats");
	for (const name of ["spool_replay", "calendar_link"]) expect([...writersOf(`src/cli/${name}.ts`)]).not.toContain("process_heartbeats");
});
```
In `tests/integration/db/runtime_role_check.test.ts`, "only the tables of the public processes ...": `open` is the union of the two lists.
- [ ] **Step 3 [T]: `tests/postgres/heartbeats_role.pgtest.ts`.** One scratch database per kind, set up as `world(kind)` does in `tests/postgres/deliver_approve_role.pgtest.ts` (`createScratchPg`, `applyRuntimeGrants(..., kind)`), `sqlState` from `./support.js`.
```ts
const CLOCK = "insert into process_heartbeats (name, updated_at) values ('follow_up_clock', now())";
const WORKER = "insert into process_heartbeats (name, state, updated_at) values ('delivery_worker', 'off', now())";
const ON_CONFLICT = " on conflict (name) do update set updated_at = excluded.updated_at";
test("the public role writes the worker's row and no other", async () => {
	expect(await sqlState(runtime, WORKER)).toBe("ok");
	expect(await sqlState(runtime, WORKER + ON_CONFLICT)).toBe("ok");
	expect(await sqlState(runtime, CLOCK)).toBe("42501");
	expect(await sqlState(runtime, CLOCK + ON_CONFLICT)).toBe("42501");
	expect(await sqlState(runtime, "update process_heartbeats set name = 'follow_up_clock', state = null where name = 'delivery_worker'")).toBe("42501");
	await owner.db.execute("delete from process_heartbeats where name = 'delivery_worker'");
	await owner.db.execute("insert into process_heartbeats (name, last_error_kind, updated_at) values ('follow_up_clock', 'database', '2030-01-07T15:00:00Z')");
	for (const set of ["last_ok_at = now(), last_error_kind = null", "name = 'delivery_worker', state = 'off'"])
		expect((await runtime.db.execute(`update process_heartbeats set ${set} where name = 'follow_up_clock' returning name`)).rows).toEqual([]);
	expect((await owner.db.execute("select name, last_ok_at, last_error_kind from process_heartbeats")).rows).toEqual([{ name: "follow_up_clock", last_ok_at: null, last_error_kind: "database" }]);
	expect(await sqlState(runtime, "select 1 from process_heartbeats")).toBe("ok");
	expect(await sqlState(runtime, "delete from process_heartbeats")).toBe("42501");
	expect(await sqlState(runtime, "alter table process_heartbeats disable row level security")).toBe("42501");
});
test("the office role writes the clock's row", async () => {
	expect(await sqlState(office, CLOCK)).toBe("ok");
	expect(await sqlState(office, CLOCK + ON_CONFLICT)).toBe("ok");
	expect(await sqlState(office, "delete from process_heartbeats")).toBe("42501");
});
```
- [ ] **Step 4 [T]:** Run `pnpm exec vitest run tests/integration/db/heartbeats.test.ts tests/unit/db/runtime_role.test.ts tests/integration/db/runtime_role_check.test.ts`. Expected: FAIL (no relation `process_heartbeats`; no export `WORKER_WRITE_TABLES`). Commit: `git add <the four test files>`; `git commit -m "test: heartbeat table, its row rule and its lists (red)"`.
- [ ] **Step 5 [I]:** Write `schema_heartbeats.ts`, export it, change `runtime_role.ts` and `retention_coverage.ts`; run `pnpm exec drizzle-kit generate --name process_heartbeats`; read the SQL: one `CREATE TABLE` with the checks, `ENABLE ROW LEVEL SECURITY`, three `CREATE POLICY`, and nothing about any other table; journal `idx` 18. Anything else in it: stop and report. Run `pnpm exec drizzle-kit generate` again: no changes.
- [ ] **Step 6 [I]:** Run Step 4's command plus `tests/integration/db/retention_coverage.test.ts tests/integration/db/migrations.test.ts tests/integration/cli/w1_schema_gate.test.ts tests/integration/cli/w2_hr2_schema_refusal.test.ts tests/integration/services/preflight_db_reads.test.ts`. Expected: PASS, except the "deliver writes the heartbeat" test, red until Task 4. Commit by explicit path: `feat: process_heartbeats (migration 0018)`.

### Task 2: A pass that did nothing writes no audit row

**Files:** Modify `src/services/follow_ups/run.ts` (the end of `runFollowUps`). Test: modify `tests/integration/follow_ups/runner.test.ts`.

**Interfaces — Produces:** `runFollowUps(base: ServiceDeps, options: RunOptions): Promise<RunReport>` (unchanged). The `follow_up_run` row is written only when a number in `totals` is above 0 or `raiseSequenceTasks` returned more than 0; its `data` gains `tasks: <that number>`. It holds for "Run now" and for "Simulate" too (one rule, no flag). Tasks raised for a hold keep their own `follow_up_task_raised` row.

Existing tests: a search of `tests/` finds **none** that asserts a `follow_up_run` row. One changes: "with every switch off nothing is queued, sent or written but the run's own record" is renamed to end "... sent or written" and gains the assertion below.
- [ ] **Step 1 [T]: red tests** (`auditRows` from `../services/support.js`)
```ts
// in the renamed test, after w.run():
expect(await auditRows(w.deps.db, "follow_up_run")).toEqual([]);

test("a pass that did something is on record once; the empty passes around it are not", async () => {
	w = await reviewWorld();
	await w.run();
	await dueJob(w);
	await on(w, 3);
	await w.run();
	for (let i = 0; i < 5; i++) await w.run(); // empty
	const runs = await auditRows(w.deps.db, "follow_up_run");
	expect(runs).toHaveLength(1);
	expect(runs[0]?.data).toMatchObject({ queued: 1, sent: 1, tasks: 0, simulated: true });
	// and in "a switch turned off after queueing ...": the last such row has skipped: 1
});
```
- [ ] **Step 2 [T]:** Run `pnpm exec vitest run tests/integration/follow_ups/runner.test.ts`; expected FAIL (rows where none expected, no `tasks`). Commit `test: an empty follow-up pass leaves no audit row (red)`.
- [ ] **Step 3 [I]:** Implement; run `pnpm exec vitest run tests/integration/follow_ups tests/integration/delivery tests/integration/http/admin_follow_ups.test.ts`; expected PASS. Commit `feat: a follow-up pass that did nothing writes no audit row`.

### Task 3: The two rows, written, read and said

**Files:** Create `src/domain/heartbeat/words.ts`, `src/services/heartbeats.ts`. Test: create `tests/unit/domain/heartbeat/words.test.ts`, `tests/integration/services/heartbeats.test.ts`.

**Interfaces — Produces:**
```ts
// src/domain/heartbeat/words.ts (pure)
export interface Beat { readonly last_ok_at: Date | null; readonly last_error_kind: string | null; readonly state: string | null; readonly updated_at: Date }
export type ReadBeat = Beat | null | "unreadable"; // null: there is no row
export interface Said { readonly tone: "ok" | "warning"; readonly text: string }
export const WARN_AFTER_MS = 600_000;  // 10 minutes without a good pass
export const GONE_AFTER_MS = 900_000;  // longer than the longest back-off: not running
export const SKEW_MS = 60_000;
export function clockWords(beat: ReadBeat, now: Date): Said;
export type Sending = "off" | "on" | "not_known";
export function sendingOf(beat: ReadBeat, now: Date): Sending;
export function sendingWords(sending: Sending): string;
// src/services/heartbeats.ts
export type BeatResult = { readonly ok: true } | { readonly ok: false; readonly kind: BeatErrorKind };
export function touchClock(deps: ServiceDeps): Promise<void>;                 // updated_at only; inserts the row
export function recordClock(deps: ServiceDeps, result: BeatResult): Promise<void>;
export function recordWorker(deps: ServiceDeps, state: WorkerState, result?: BeatResult): Promise<void>; // no result: starting
export function readBeats(deps: ServiceDeps): Promise<{ clock: ReadBeat; worker: ReadBeat }>; // never throws
```
Rules: a good result sets `last_ok_at` and clears `last_error_kind`; a bad one sets the kind and leaves `last_ok_at`. Every write is one `insert ... on conflict do update`. `recordWorker(deps, "off", ...)` changes a row that says `on` only when that row's `updated_at` is older than `WARN_AFTER_MS` (the upsert's `setWhere`); `"on"` always writes. Time is `deps.clock.now()`.
- [ ] **Step 1 [T]: red tests for the words** (`test.each`; `now` = `2030-01-07T15:00:00Z`; `ran(ms)` = a beat whose `last_ok_at` and `updated_at` are that long ago; every row an exact `toEqual` of `{ tone, text }`)

| Beat | `clockWords` |
|---|---|
| `ran(0)`, `ran(59_999)`, `ran(-60_000)` | ok, "Last ran less than a minute ago" |
| `ran(60_000)`; `ran(120_000)`; `ran(600_000)` | ok, "Last ran 1 minute ago"; "Last ran 2 minutes ago"; "Last ran 10 minutes ago" |
| `ran(660_000)`, `updated_at` now, kind null, and kind `"<b>"` | warning, "Warning: last ran 11 minutes ago" |
| the same, kind `switches_unreadable`; `database`; `unexpected` | the same, then ". The switches could not be read."; ". The database did not answer."; ". The run failed." |
| `ran(900_000)` | warning, "Warning: last ran 15 minutes ago" |
| `null`; `ran(900_001)`; `last_ok_at` null with `updated_at` 900,001 ms ago | warning, "The clock is not running" |
| `last_ok_at` null, `updated_at` now | warning, "Warning: the clock has not finished a run yet" |
| `ran(-60_001)` | warning, "Warning: the clock's time and this computer's time do not agree" |
| `"unreadable"` | warning, "Could not read when the clock last ran" |

| Worker's beat | `sendingOf` | `sendingWords` |
|---|---|---|
| `off`, touched now or a day ago | `off` | "Test mode: nothing is sent" |
| `on`, touched 600,000 ms ago | `on` | "Sending: on" |
| `on` 600,001 ms ago; `off` or `on` touched 60,001 ms in the future; state `maybe` or null; `null`; `"unreadable"` | `not_known` | "Sending: not known" |

`off` does not expire because a worker that sends must first record `on` or refuse to start (Task 4).
- [ ] **Step 2 [T]: red tests for the service** (PGlite, `createTestDeps`, its `ManualClock`)
```ts
test("the clock's row: started, good, failed, started again, good", async () => {
	expect(await readBeats(deps)).toEqual({ clock: null, worker: null });
	await touchClock(deps);
	expect((await readBeats(deps)).clock).toEqual({ last_ok_at: null, last_error_kind: null, state: null, updated_at: START });
	await recordClock(deps, { ok: true });
	deps.clock.advance(120_000);
	await recordClock(deps, { ok: false, kind: "switches_unreadable" });
	await touchClock(deps);
	expect((await readBeats(deps)).clock).toMatchObject({ last_ok_at: START, last_error_kind: "switches_unreadable", updated_at: deps.clock.now() });
	await recordClock(deps, { ok: true });
	expect((await readBeats(deps)).clock).toMatchObject({ last_ok_at: deps.clock.now(), last_error_kind: null });
});
```
Two more: `an off worker beside a sending one changes nothing until that one is silent`: `recordWorker("on", {ok:true})` at `START`, advance `WARN_AFTER_MS`, `recordWorker("off")` leaves `{ state: "on", updated_at: START }`; advance 1 ms, `recordWorker("off")` gives `off`; `recordWorker("on")` gives `on` at once. `a table that cannot be read is unreadable, not a crash and not empty`: after renaming it away, `readBeats` equals `{ clock: "unreadable", worker: "unreadable" }` and `recordClock` rejects.
- [ ] **Step 3 [T]:** Run the two files; expected FAIL (modules missing). Commit `test: the clock's and the worker's words (red)`.
- [ ] **Step 4 [I]:** Implement; run the two files; expected PASS. Commit `feat: heartbeats service and words`.

### Task 4: The delivery worker's state word

**Files:** Modify `src/cli/deliver.ts`. Test: modify `tests/integration/delivery/cli.test.ts`.

**Interfaces — Consumes:** `recordWorker`, `readBeats`; `deliverySettings(env)`. **Produces:** nothing new is exported; `runDeliver(argv, ctx)` keeps its signature.

Rules, for the sending forms only (`pnpm deliver`, `pnpm deliver --loop`). `--dry-run`, `--list`, `--waiting` and `--approve` write no heartbeat (`--approve` runs as the office role).
- The state is `on` when any of `outbound_messages`, `follow_ups`, `owner_alerts` or `text_replies` of `deliverySettings(env)` is true, else `off` (C3).
- When `deliveryProblems(env)` refuses, nothing is recorded: that worker says nothing about any other.
- Before the first pass: `recordWorker(deps, state)`. If it throws, print `deliver: refusing to send. Its state cannot be recorded; run pnpm db:migrate and pnpm db:grant-runtime as the owner role` and return 1 with no pass. Emergency alerts wait for that too: the refusal is on the screen of whoever starts it, before anything is claimed as running.
- After each pass: `recordWorker(deps, state, r.stopped ? {ok:false, kind:"provider_refused"} : {ok:true})`; after a thrown pass in the loop: `kind` `database` when `isDependencyFailure(error)`, else `unexpected`. A failure of these later writes prints `deliver: heartbeat_failed` and changes nothing else: sending an alert never waits for a heartbeat once running.
- [ ] **Step 1 [T]: red tests** (the file's `cli(env, argv, twilio)` and `FULL`)
```ts
const worker = async () => (await readBeats(d.deps)).worker;
test("the worker records off when every switch is off, and nothing when it only looks or refuses", async () => {
	d = await createDelivery();
	for (const argv of [["--dry-run"], ["--list"], ["--waiting"]]) await cli({}, argv);
	expect(await worker()).toBeNull();
	await cli({ DELIVERY_OUTBOUND_MESSAGES: "on" }, []);
	expect(await worker()).toBeNull();
	await cli({}, []);
	expect(await worker()).toMatchObject({ state: "off", last_error_kind: null });
});
test.each([["DELIVERY_OUTBOUND_MESSAGES"], ["DELIVERY_FOLLOW_UPS"], ["CARRIER_TEXT_REPLIES"]])("with %s on it records on, before it sends and after", async (name) => {
	d = await createDelivery();
	await cli({ ...FULL, [name]: "on" }, ["--loop"], (await provider()).url);
	expect(await worker()).toMatchObject({ state: "on", last_ok_at: START });
});
```
And `a worker that cannot record itself sends nothing`: a queued message, approved, to an allow-listed contact, with `DELIVERY_OUTBOUND_MESSAGES` on and the table renamed away: `[]` and `["--loop"]` both give code 1, output containing "Its state cannot be recorded", and the provider's `seen` stays `[]`.
- [ ] **Step 2 [T]:** Run `pnpm exec vitest run tests/integration/delivery/cli.test.ts`; expected FAIL on the three. Commit `test: the delivery worker says whether it is on (red)`.
- [ ] **Step 3 [I]:** Implement; run it, `tests/unit/db/runtime_role.test.ts` and `tests/integration/delivery`; expected PASS (Task 1's deliver test turns green). Commit `feat: the delivery worker records its state`.

### Task 5: The loop

**Files:** Create `src/services/follow_ups/clock_loop.ts`. Test: create `tests/unit/follow_ups/clock_loop.test.ts`.

**Interfaces — Consumes:** `RunReport` (`run.ts`), `BeatResult`. **Produces:**
```ts
export const PASS_EVERY_MS = 60_000;
export const MAX_BACKOFF_MS = 600_000;
export const MAX_AGAIN = 10;
export interface ClockPorts {
	pass(): Promise<RunReport>;
	held(): Promise<boolean>;              // does this session still hold the lock
	beat(result: BeatResult): Promise<void>;
	wait(ms: number): Promise<boolean>;    // false: stop
	stopped(): boolean;
	log(line: string): void;
}
export function runClock(ports: ClockPorts): Promise<"stopped" | "lock_lost">;
```
Order: `held()` before **every** pass, the again-passes included; false (or a throw) ends with `lock_lost`. A pass that throws, or reports `switches_readable: false`, is a failed pass: kind `switches_unreadable`, else `database` when `isDependencyFailure(error)`, else `unexpected`; log `clock: pass failed (<kind>[: <describeFailure>]); next in <n> s`. A beat after every pass, good or bad; a beat that throws logs `clock: heartbeat_failed` and changes nothing. A good pass that did something logs its non-zero totals; an empty one logs nothing. `stopped()` true ends between again-passes. At the tenth again-pass still saying `more`: wait 60 s like any good pass.
- [ ] **Step 1 [T]: red tests** (`test.each`; a fake set of ports counts passes and `held()` calls and keeps waits, beats and lines; `script` is one of "ok", "more", "unreadable" or an Error per pass; `wait` returns false once the script is used up). Each row asserts with `toEqual` what its cells name; `DB` is `new DatabaseUnavailableError("statement_timeout")`, waits are in seconds.

| Script, and what is different | End | Passes | Waits | Also |
|---|---|---|---|---|
| ok, ok, ok | stopped | 3 | 60, 60, 60 | beats are three `{ ok: true }`; no line |
| more ×11 | stopped | 11 | 60 | `held` asked 11 times; 11 beats |
| more, more, ok, ok | stopped | 4 | 60, 60 | |
| DB, unreadable, `TypeError("secret +14165550123")`, DB, DB, DB, ok, DB | stopped | 8 | 60, 120, 240, 480, 600, 600, 60, 60 | first beats' kinds: `database`, `switches_unreadable`, `unexpected`; lines 1 to 3 exactly `clock: pass failed (database: DatabaseUnavailableError (statement_timeout)); next in 60 s`, `clock: pass failed (switches_unreadable); next in 120 s`, `clock: pass failed (unexpected: TypeError); next in 240 s` |
| more, unreadable | stopped | 2 | 60 | no pass at once after a failure |
| ok; `held` says false, and again with `held` throwing | lock_lost | 0 | none | no beat |
| more, ok; `held` true once, then false | lock_lost | 1 | none | |
| more, more; `stopped()` true after the first pass | stopped | 1 | none | |
| ok, ok; `beat` throws | stopped | 2 | 60, 60 | lines are twice `clock: heartbeat_failed` |

- [ ] **Step 2 [T]:** Run it; expected FAIL (module missing). Commit `test: the clock's loop (red)`.
- [ ] **Step 3 [I]:** Implement; run it; expected PASS. Commit `feat: the clock's loop`.

### Task 6: The lock and `pnpm clock`

**Files:** Create `src/db/session_lock.ts`, `src/cli/stoppable_wait.ts`, `src/cli/clock.ts`; modify `package.json` (`"clock": "tsx src/cli/clock.ts"`). Test: create `tests/unit/cli/stoppable_wait.test.ts`, `tests/integration/cli/clock.test.ts`, `tests/postgres/clock_lock.pgtest.ts`; modify `tests/unit/cli/service_deps.test.ts` (add `"clock.ts"` to its list).

**Interfaces — Produces:**
```ts
// src/db/session_lock.ts
export interface SessionLock { held(): Promise<boolean>; release(): Promise<void> }
export const FOLLOW_UP_CLOCK_LOCK = { namespace: 0x4e43_4c4b, key: 1 } as const; // "NCLK"
export function takeSessionLock(options: OpenSessionOptions, lock: { readonly namespace: number; readonly key: number }): Promise<SessionLock | undefined>; // undefined: another session has it
// src/cli/stoppable_wait.ts
export function stoppableWait(): { wait(ms: number): Promise<boolean>; stopped(): boolean; stop(): void };
// src/cli/clock.ts
export interface ClockContext {
	deps: ServiceDeps;
	lock(): Promise<SessionLock | undefined>;
	pass?: () => Promise<RunReport>;       // default: runFollowUps(deps, { now: deps.clock.now() })
	wait(ms: number): Promise<boolean>; stopped(): boolean;
	stdout(text: string): void; stderr(text: string): void;
}
export function runClockCommand(argv: string[], ctx: ClockContext): Promise<number>;
```
Decisions: `takeSessionLock` uses `openSession` (`src/db/client.js`), so `pg` stays in `src/db`; `select pg_catalog.pg_try_advisory_lock($1::int4, $2::int4)`; not acquired: the session is closed. `held()` asks `pg_catalog.pg_locks` whether **this** backend (`pg_backend_pid()`), in this database, holds that granted two-key advisory lock (`objsubid = 2`), and is false on any error; that also catches a pooler that swapped the backend. The session never reconnects (a pool of one, checked out). Order in the command: arguments (any: usage, exit 2); lock; `touchClock`; the loop; release in `finally`. `main` follows `src/cli/deliver.ts`: `loadEnv`, `DATABASE_URL` or exit 1, `openDatabase({...process.env, DATABASE_MIGRATE: "off"})`, `serviceDeps(handle.db, loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH), env.SITE_LINK_SECRET)`, `refuseSchemaBehind("clock", main)`, SIGINT and SIGTERM call `stop()` (a pass under way is finished).

Exact lines: no URL `clock: DATABASE_URL is required: two processes cannot share the embedded database` (1); second clock `clock: another clock is already running on this database; this one stops` (1); lost `clock: the lock session was lost; stopping. Start it again with pnpm clock` (1); wrong role `clock: refusing to start: this database role may not record the clock's run; connect as the office role` (1, when `touchClock` throws); start `clock: running, one pass a minute; every function ships off`; signal: exit 0.
- [ ] **Step 1 [T]: red unit and PGlite tests.** `stoppable_wait` with `vi.useFakeTimers()`: `wait(60_000)` resolves true only after `advanceTimersByTimeAsync(60_000)`; `stop()` during a wait resolves it false at once with no timer left (`vi.getTimerCount()` is 0); a wait after `stop()` is false. `clock.test.ts` (PGlite deps from `createWorld`, fake lock):
```ts
test("no button pressed: with the function on the message is in the test outbox; with it off nothing is", async () => {
	w = await reviewWorld(); // a copy of runner.test.ts's helper
	await dueJob(w);
	expect(await runClockCommand([], ctx(w))).toBe(0);
	expect(await outbox(w)).toEqual([]);
	await on(w, 3);
	expect(await runClockCommand([], ctx(w))).toBe(0);
	expect(await outbox(w)).toMatchObject([{ simulated: true }]);
	expect((await readBeats(w.deps)).clock).toMatchObject({ last_ok_at: w.now(), last_error_kind: null });
});
```
The other cases, each from a fresh `reviewWorld()` (`off` is `support.ts`'s; `c = ctx(w, ...)` collects `said` and counts `released`):

| Test | Set-up | Exact assertions |
|---|---|---|
| rows queued earlier are closed when their switch is off now | `dueJob`, `on(w, 3)`, `runFollowUps(..., { max_claims: 0 })`, `off(w, 3)`, the command | queue `[["skipped", "switch_off"]]`; `outbox` `[]` |
| rows queued earlier are carried out when it is still on | the same without `off` | `outbox` has length 1, `simulated: true` |
| a second clock does nothing at all | `lock: async () => undefined`, `dueJob`, `on(w, 3)` | 1; `said` contains "another clock is already running on this database"; `queue` `[]`; `readBeats(...).clock` null |
| a lost lock exits and lets go | `held: async () => false` | 1; `released` 1; `said` contains "the lock session was lost" |
| a role that may not record the clock is refused before any pass | rename `process_heartbeats` away, `dueJob`, `on(w, 3)` | 1; `said` contains "connect as the office role"; `queue` `[]`; `released` 1 |
| unreadable switches are a failed pass | rename `follow_up_switches` away | 0; beat `{ last_ok_at: null, last_error_kind: "switches_unreadable" }`; no `follow_up_run` row |
| an argument is a usage error | `["--now"]` | 2; the lock was never asked for |

- [ ] **Step 2 [T]: `tests/postgres/clock_lock.pgtest.ts`** (`createScratchPg`; connection string: `PG_TEST_ADMIN_URL` with its `pathname` set to the scratch database, never printed)
  - `one clock at a time`: first `takeSessionLock` is defined and `held()` true; second is `undefined`; after `release()` a third is defined.
  - `a lost session is noticed`: terminate the holder (`select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and classid = $1::oid and objid = 1 and objsubid = 2` with the namespace, as admin); `held()` is false; a new `takeSessionLock` is defined.
  - `two commands`: start `runClockCommand` with a wait that blocks on a promise; a second returns 1 with its line and has run no pass; terminate the first's session, release the wait; it returns 1 with `the lock session was lost`.
  - `another database's clock is another lock`: a holder in one scratch database does not stop one in a second.
  - `the clock's role`: with `applyRuntimeGrants(..., "office")`, `touchClock` and a whole pass as the runtime login succeed; with `"public"`, `runClockCommand` returns 1 with `connect as the office role` and `follow_up_queue` is unchanged.
- [ ] **Step 3 [T]:** Run `pnpm exec vitest run tests/unit/cli/stoppable_wait.test.ts tests/unit/cli/service_deps.test.ts tests/integration/cli/clock.test.ts`; expected FAIL (modules missing). Commit `test: pnpm clock and its lock (red)`.
- [ ] **Step 4 [I]:** Implement; run Step 3's command: PASS. Run `pnpm test:pg` when the machine is free: PASS, or `BLOCKED` is recorded as not proved. Commit `feat: pnpm clock`.

### Task 7: The test drive runs the same loop

**Files:** Modify `src/services/follow_ups/due_control.ts`, `src/cli/testdrive_follow_ups.ts`, `src/http/phone/due_app.ts`. Test: modify `tests/integration/follow_ups/due_control.test.ts`, `tests/integration/http/phone/due_app.test.ts`.

**Interfaces — Consumes:** `runClockCommand`, `takeSessionLock`, `stoppableWait`. **Produces:** `DueControl.pass(): Promise<RunReport>`, behind the same `alone` queue as `run`, at the movable clock. `run()` becomes `pass()` narrowed to its two numbers.

In the process: after `openDatabase`, start `runClockCommand([], {...})` with `pass: control.pass`, `deps` (the **unmoved** clock, so the heartbeat is in real time), `lock` on `process.env.DATABASE_URL` (the test drive always has one: `testdriveRefusal`). It is not awaited before `listen`; a non-zero answer leaves the page up and its line on stderr. On a signal: `stop()`, await the loop, then close the app and the database. Words: `due_app.ts` after `/advance` says "The clock moved. What is due goes to the outbox within a minute (SIMULATED, NOT SENT), or at once if you run it."; the comments in `due_control.ts` ("a run of what is due", "The clock on its own sends nothing") are made true.

Existing tests: `due_control.test.ts` "nothing goes out until a function is on, its time has come and the engine is run" stays as it is (`advance` alone still sends nothing). No test asserts the old sentence, and none starts the process; this plan adds both proofs at the control.
- [ ] **Step 1 [T]: red tests**
```ts
test.each([[true, 1], [false, 0]])("no button: what the moved clock made due, with the function on = %s", async (onNow, messages) => {
	deps = await createTestDeps(CONFIG);
	const control = createDueControl(deps);
	await control.turn(1, true);
	if (!onNow) await control.turn(1, false);
	const contact = await contactWith(world(), "transactional");
	await addCall(world(), { fromE164: contact.phone, endReason: "caller_hangup" });
	control.advance(10);
	const lock = async () => ({ held: async () => true, release: async () => undefined });
	await runClockCommand([], { deps, pass: control.pass, lock, wait: async () => false, stopped: () => false, stdout: () => undefined, stderr: () => undefined });
	expect(await box()).toHaveLength(messages);
	expect((await readBeats(deps)).clock?.updated_at).toEqual(deps.clock.now()); // real time, not ten minutes ahead
});
```
And `the loop's pass and the button never interleave`: with the same set-up, function 1 on and the clock moved 10 minutes, `Promise.all([control.pass(), control.run()])` gives `sent` 1 then 0 and the outbox holds one row. In `due_app.test.ts`: after `POST /advance` the page contains "goes to the outbox within a minute".
- [ ] **Step 2 [T]:** Run the two files; expected FAIL (`pass` missing, old words). Commit `test: the test drive runs by itself (red)`.
- [ ] **Step 3 [I]:** Implement; run the two files and `tests/unit/cli`; expected PASS. Commit `feat: the test drive runs the clock`.

### Task 8: The two pages say it

**Files:** Create `src/http/admin/view_clock.ts`; modify `src/http/admin/pages.ts` (`renderFunctions`, `renderFollowUps`), `view_follow_ups.ts` (`followUpsPage`), `view_functions.ts` (`functionsPage`). Test: modify `tests/integration/http/admin_follow_ups.test.ts`.

**Interfaces — Consumes:** `readBeats`, `clockWords`, `sendingOf`, `sendingWords`. **Produces:**
```ts
export interface Running { readonly clock: Said; readonly sending: Sending }
export function runningOf(beats: { clock: ReadBeat; worker: ReadBeat }, now: Date): Running; // in src/domain/heartbeat/words.ts: Home (UI-03) uses it too
export function clockStrip(running: Running): SafeHtml; // view_clock.ts: two note() lines, the warning tone "copper", the rest "neutral"
export function followUpsPage(view: FollowUpsView, fmt: Formatter, running: Running): SafeHtml;
export function functionsPage(rows: readonly BoardRow[], fmt: Formatter, running: Running): SafeHtml;
```
No new page and no shell change, so this does not wait for UI-02; UI-02 moves the strip with the pages. Colour always comes with the words. The two absolute sentences (C7) become: follow-ups `Every message here is ${SIMULATED_LABEL}: it is a row in a table on this machine.`; functions the same; the strip says whether the worker sends. The button "Run the engine now (simulated)" stays. `pnpm ui:preview` needs no change: it renders through `pages.ts`, where a snapshot with no rows says "The clock is not running" and "Sending: not known".
- [ ] **Step 1 [T]: red tests** (last in the file: it moves the shared clock)
```ts
test("both pages say whether the clock runs and whether anything is sent", async () => {
	const says = async (...texts: string[]) => {
		for (const url of ["/functions", "/follow-ups"]) {
			const { statusCode, body } = await get(url);
			expect(statusCode).toBe(200);
			for (const text of texts) expect(body, url).toContain(text);
			expect(body).not.toMatch(/<script|nothing (leaves|can leave)|No provider is connected/);
		}
	};
	await says("The clock is not running", "Sending: not known");
	await recordClock(deps, { ok: true });
	await recordWorker(deps, "off");
	deps.clock.advance(120_000);
	await says("Last ran 2 minutes ago", "Test mode: nothing is sent");
	await recordWorker(deps, "on");
	await says("Sending: on", "SIMULATED, NOT SENT");
	await deps.db.execute(sql`alter table process_heartbeats rename to gone`);
	await says("Could not read when the clock last ran", "Sending: not known");
	await deps.db.execute(sql`alter table gone rename to process_heartbeats`);
	expect((await get("/follow-ups")).body).toContain("Run the engine now");
});
```
- [ ] **Step 2 [T]:** Run `pnpm exec vitest run tests/integration/http/admin_follow_ups.test.ts`; expected FAIL. Commit `test: the pages say whether the clock runs (red)`.
- [ ] **Step 3 [I]:** Implement; run it, `tests/integration/cli/ui_preview.test.ts` and `pnpm boundaries`; expected PASS. Commit `feat: the pages say whether the clock runs`.

### Task 9: Documents, gate, security review

**Files:** Modify `README.md` (command table and groups: `clock` under the owner's side; "migrations (0000 to 0018 ..."), `docs/database_roles.md` (the heartbeat's row rule, what it rests on, `pnpm clock` on the office role in both role tables, "Accepted limits"), `docs/runbooks/operations.md` (new section 12, "The follow-up clock"), `docs/runbooks/test_day.md` (line 47 and the port table: it runs by itself), `CONTEXT.md` (phase 4 row), `docs/limitations.md` (next free FL numbers), the lane's session log under `docs/sessions/`.
- [ ] **Step 1 [I]: the runbook section** says: run `pnpm db:migrate` and both `pnpm db:grant-runtime` lines as the owner; first start with `pnpm deliver` stopped (C5), read the outbox, then decide; one clock per database; what each exit line means; after a database restart start it again (C2); it can run for months because an empty pass writes nothing that stays.
- [ ] **Step 2 [I]: limits to record:** nothing restarts the clock (C2); text replies are the carrier's (C3); every process on the public role (brain, site, carrier, deliver) may write the worker's row, so a taken-over public process could claim `off`; a held task returns after it is closed (C6); the outbox label (C7); `off` is believed until a worker says otherwise; not run against a deployed database.
- [ ] **Step 3 [I]:** Run `pnpm check` once, alone on the machine, then `pnpm test:pg`. Expected: exit 0 and 0; `BLOCKED` (3) is written down as "not proved". Commit by explicit path: `docs: the follow-up clock`.
- [ ] **Step 4 [R]: independent review**, not given this plan's conclusions, of: the row rule on a real server (try every write as the public role, the `SET ROLE` and `on conflict` forms included); that no path makes the engine send; that nothing personal reaches a log line, a heartbeat or an audit row; that two clocks, a killed clock and a lost session never deliver a message twice (lease and idempotency key); that the pages never claim "nothing is sent" while a worker sends. Report in `stages/07_review/output/`. One fix round, red tests first, then re-check by the same reviewer.

## Self-review

- **Coverage of section 8:** loop, `more`, back-off, unreadable switches (5); `DATABASE_URL`, lock, second clock, lost session (6); no empty audit row (2); table, retention, snapshot, grants and their test (1); state word (3, 4); words (3) and where they show (8; Home in UI-03, C8); test drive (7); ships off, rows queued earlier (6); "Run now" stays (8). Section 10's F-02 row: three roles, migration 0018 first in schema order. Section 2: "Test mode ..." only when recorded off (3, 4).
- **Names:** every type used in Tasks 4 to 8 is declared in the Interfaces of Tasks 1, 3, 5 or 6.
- **Gaps left on purpose:** who restarts the clock (a deployment matter) and the fixed outbox label (UI-02).

## Coordinator's rulings (2026-11-25; these govern)

- C4: the test drive reads "Sending: not known". No process there has observed a worker, and a page claims only what was observed.
- C5: the runbook step is built (first start with `pnpm deliver` stopped). Whether words queued before `DELIVERY_SINCE` may ever go is Q-63,
  Bobby's, before any first real start.
- All other recommended rulings stand.
