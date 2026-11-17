# Review: the database edge (lane B, commit `a75008e` on `rebuild/db-edge`)

Date: 2026-11-16. Reviewer: an independent agent (opus) that wrote none of the code, working in
its own copy against fake servers and the local PostgreSQL 17 cluster; filed by the coordinator.

## Verdict, round 0: APPROVED WITH FIXES

On the path a caller's turn takes, the reviewer could not hang it, crash it or corrupt it: every
await settled within its documented bound, and the process-level listeners for unhandled
rejections and uncaught exceptions stayed silent. 29 mutations were run; the survivors are test
gaps listed under DR-5.

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| DR-1 | Medium | A failed query's parameters reach stderr in full. `src/cli/run_cli.ts:17` and `src/db/migrate_cli.ts:20` re-throw, and Node prints the whole error: drizzle's message (`Failed query ... params: ...`), its `params` field, and the driver error in its `cause` (`detail` such as `Key (phone)=(...) already exists`). Exposed: brain start-up, admin, seed, `spool:replay` outside its per-record catch, `retention:purge`, `contact:delete`, `db:migrate`, chat. The runtime HTTP and receptionist paths already log the class only | Fix in two places. The client cleans driver errors at its boundary (class, `code`, `constraint`, `table`, `column`, `severity` kept; a fixed message; `detail`, `hint`, `where`, `internalQuery` dropped). The sinks (`runCli`, `migrate_cli`, the simulator and evaluation commands) print class and code or reason through one helper, never an error object or its message |
| DR-2 | Medium | A COMMIT whose reply is lost is reported as an outage although it committed (shown on real PostgreSQL with a one-way proxy). Nothing says so, and replay is keyed by spool id, which does not protect against a live write that already committed | A row in `docs/limitations.md`; the proof that a turn or lead whose live transaction really committed is not doubled at replay goes to the call-path lane, whose merge-by-content design should already give it |
| DR-3 | Low | `close()` resolves but a socket to a frozen peer stays open, so a command run from a scheduler never exits | Fix: sockets are destroyed after a short grace that does not hold the process open |
| DR-4 | Low | `src/cli/open_database.ts:73` passes neither the limits nor the logger; the client reads the process environment itself, and its errors go out as raw JSON on stderr, not through the brain's logger | Fix |
| DR-5 | Low | Test gaps: three surviving mutations (a socket closed during start-up; the read-deadline timer never cleared, which would kill every idle connection after 4 s; a terminated backend no longer typed), and one PostgreSQL proof that passes against the old client and so cannot fail for the reason its name gives | Fix each |
| DR-6 | Low | A statement timeout (57014) and a lock wait are typed as an outage and mark health down; the client never logs a query-level outage, so an operator cannot tell a statement timeout from a dead server; no `lock_timeout` is set | Fix: `lock_timeout` below the statement timeout (a setting with a unit in its name); a lock timeout and a statement timeout stay on the outage path for the live caller (the lead is kept) but do not mark health down, and the client logs the reason and the driver's code. Registered as a follow-up, not done here: the booking code answering lock contention by re-checking slots |
| DR-7 | Low | Offline commands run under the per-turn limits; `db:grant-runtime` uses a raw, unbounded driver client (`src/db/runtime_role.ts:111`) | Fix: a batch profile (the maintenance limits) for `retention:purge`, `seed` and `contact:delete`; `db:grant-runtime` through the bounded client. `spool:replay` stays on the per-turn limits |
| DR-8 | Low | Records not updated: `docs/limitations.md:553`, `docs/database_roles.md:190`; the `DATABASE_*_MS` settings are documented nowhere outside the code | `docs/database_roles.md` in this lane's fix round; `docs/limitations.md` in the documents pass at the merge. `.env.example` stays Bobby's |
| DR-9 | Low | `src/db/bounded_pg.ts` is 462 lines; three test files are over the size rule; the list of socket error codes differs from the one in `src/receptionist/dependency_error.ts` | Split as the reviewer suggests (client state, classification, bounded client, bounded pool); a test that the two code lists agree (the receptionist file belongs to another lane) |
| DR-10 | Info | The log line's `error_class` is the driver's lower-case `error` | Fix (trivial) |
| DR-11 to DR-14 | Info | A callback that throws inside `pool.query(cb)` (no code uses callbacks); an ERROR raised by hand with a connection-state code; the bound is per query, not per turn (about 2 s plus 4 s per statement at worst); the simulator's template still hands out raw embedded handles | Registered in `docs/limitations.md` at the merge |

From the 2026-11-14 review of the earlier attempt: RE-1 closed (a drip of notices, of single
bytes, half a message, a stall mid-row, on COMMIT, in TLS negotiation: each ended at its bound;
on real PostgreSQL a partitioned backend let go of its row lock at the idle-in-transaction
limit); RE-2 closed for the database settings and still open for the model timeouts in
`src/config/env.ts` (parsed with coercion: for the model-edge lane or the sweep after the merge);
RE-3 and RE-4 closed.

## Verified and found sound

Scope (the database folder, the settings and new tests only; no existing test changed). Against
the old client 80 of 86 new integration tests and 12 of 13 PostgreSQL proofs fail. No session
state leaks after a read deadline (the next caller gets a new backend with the right settings and
no open transaction). The maintenance session is discarded after use. Bounds in a connection
string are refused. The password stays out of every log, error and rendering tried. No crash from
notices, notifications, a double fatal error, an error while another caller waits in the pool
queue, or concurrent statements in one transaction. Every place in `src/` that reads a database
error's code still works with the typed errors.

## Cannot be proven on a local loopback cluster

Real network partitions and TCP retransmission timing; TLS against a real certificate; a
connection pooler; `retention:purge` against real data volumes; a login refusal from a server
that asks for a password.

## Reviewer's commands (its own copy)

`pnpm lint` 0; `pnpm typecheck` 0; `pnpm boundaries` 0; the lane's integration and settings tests
(16 files, 170 tests) 0; `pnpm test:pg` 0 (10 files, 59 proofs); 17 fake-server probes and 19
real-PostgreSQL probes 0; 29 mutations. Five scratch databases named `dbedge_*` were left on the
throwaway cluster by interrupted runs; the reviewer could not tell which were its own and dropped
none (the coordinator removes them when no lane is using the cluster).

## Re-review of fix round 1 (commit `efde6a8`): APPROVED WITH FIXES

Every round-0 finding ruled "fix" is CLOSED except the logger half of DR-4. No new finding is
above Low. The reviewer's own scanner (every key, hidden keys, getters, prototypes, the cause
chain, every rendering) found no planted value in fifteen kinds of failed query on PostgreSQL and
on the embedded database; every command prints one line such as `failed: DatabaseError (23505)`.
The in-place redaction of the parameter array is safe on every path found (prepared statements,
a savepoint that continues after a caught error, two queries sharing an array, the booking and
commit races through the bounded client). 44 mutations; the survivors that are real gaps are
DR2-2 and DR2-3 below.

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| DR-4 (logger) | Low, open | `src/cli/brain_server.ts:58` and `src/cli/admin_server.ts:57` open the database without the logger each has just built, so the client's lines still go out as raw JSON on stderr | Fix in round 2 |
| DR2-1 | Low | A failed command can stay alive for about 10 s: `runCli` sets the exit code instead of exiting, and the brain and admin servers do not close the database when `listen` throws | Fix: flush stderr, then exit; both servers close the app and the database on a failed start |
| DR2-2 | Info | A server error raised with a value in `constraint`, `table` or `column` keeps it (no migration does this today) | A test pins the guard; a line in `docs/limitations.md`: triggers must not put values in those fields |
| DR2-3 | Low | Test gaps: values not redacted when a query runs on a connection already marked lost; the batch profile's read deadline; the grant session's copy of its values | A test for each |
| DR2-4 | Low | With every statement ending in a lock or statement timeout, health stays ok and the readiness probe still succeeds | Registered in `docs/limitations.md`; the operations layer's per-call score and alerts are where a degraded database is to be noticed |
| DR2-5 | Info | `lockCall` (`src/services/deps.ts:70`) uses `for update`, which waits behind any open transaction that inserts a row referencing the call (shown on real PostgreSQL: blocked until the 1 s lock timeout; `for no key update` acquired in 2 ms and still serialises writers to one call) | Fix in round 2, with a proof on real PostgreSQL |
| DR2-6 | Info | A set-up that sets only the statement timeout at or below 1,000 ms now refuses to start, because the default lock timeout is not below it | Fails closed and is tested; goes in the merge note and the runbook |

Recommendations accepted: the lock timeout stays 1,000 ms for the turn profile and the batch
profile (a longer wait means something unhealthy, and the kept-lead fallback is better for the
caller than seconds of silence); a programming error printed as one bare class name is too quiet,
so a non-database error also prints its stack frames (file and line, no message). Still for the
call-path lane: offline commands that lock a live call's rows should commit in small chunks.

Scratch databases: the reviewer dropped the three it could prove were its own; two older ones
(`dbedge_084a7836812adeb5`, `dbedge_410adace0df8aa97`) remain for the coordinator.

Round 2 is the last fix round for this lane. It also takes two items from other places, because
it already edits the same two files: the option named `require` of the environment loader is
renamed (the boundary check's ruling), and the model timeouts in `src/config/env.ts`, still
parsed with coercion, get the strict parser (RE-2, D-031). The lane was brought up to date with
the kernel branch first (`ff57ec9`, an automatic merge).
