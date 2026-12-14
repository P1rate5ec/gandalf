# Database roles: the owner and the runtime role

The application's audit trail (`audit_events`, `negotiation_events`) is append-only only if
the process that serves calls cannot switch the protection off. This document says how the
database is split into two roles, what Bobby runs himself, and what is and is not proven.

## Why

Migration 0003 (`src/db/migrations/0003_*.sql`) states the rule: the triggers of migration
0001 refuse `UPDATE`, `DELETE` and `TRUNCATE` on the two append-only tables, but they bind
ordinary DML only. Whoever **owns** a table, and any superuser, can still run
`ALTER TABLE ... DISABLE TRIGGER` or `DROP TRIGGER`. Threat T-14 (tampering with the audit
trail, `docs/threat_model.md`) and security finding M-4 (`docs/limitations.md`, O-6) both
depend on this. So in production the application connects as a role that does not own the
tables and holds no privilege that would let it become their owner; migrations run as a
separate owner role.

## Requirement: PostgreSQL 15 or later

- On PostgreSQL 13 and 14 the `public` schema belongs to the bootstrap superuser, and
  `PUBLIC` holds `CREATE` on it. The first grant statement
  (`REVOKE CREATE ON SCHEMA public FROM PUBLIC;`), run as the owner, then silently revokes
  nothing, and every role, the runtime role included, can still create tables in `public`.
- On PostgreSQL 15 and later a role that owns the database owns `public` (through
  `pg_database_owner`), so the owner's `REVOKE` takes effect.

`checkRuntimeRole` (`src/db/runtime_role.ts`) reports an older server as
`server_older_than_15`, and `pnpm db:grant-runtime` refuses it.

A cluster **upgraded** from PostgreSQL 14 (`pg_upgrade`, or a dump restored as it was)
keeps `public` owned by the bootstrap superuser, with `CREATE` for `PUBLIC`. The owner's
`REVOKE` then removes nothing, and the command refuses with `create_on_public` (rolled back
after applying). A superuser fixes it once with `ALTER SCHEMA public OWNER TO pg_database_owner;`
and the command is run again.

## The three roles

| Role | Example name | Owns | May do | Used by |
|---|---|---|---|---|
| Owner | `nick_owner` | the database, `public`, every table | everything, including migrations | `pnpm db:migrate`, `pnpm db:grant-runtime` |
| Runtime (public) | `nick_runtime` | nothing | `SELECT` on every table but the phone tables (`owner_agent_phone_...`) and the owner's records (`connection_drafts`, `connection_invoices`, `connection_seen`, `owner_routines`, `owner_routine_runs`, `writing_style_...`; D-161; `business_reviews`, `business_review_replies`, `weekly_brief_settings`, D-167; `owner_job_notes`, D-168), nothing at all there; `INSERT` and `UPDATE` only on the 27 tables the public processes write (`PUBLIC_WRITE_TABLES`, `src/db/runtime_role.ts`; `live_call_request_outcomes`, D-165: the brain records what it did with the owner's word, and only reads `live_call_requests`, which the office and owner write; `estimate_answers`, D-166: the site records a customer's answer on an estimate's link) and on the delivery worker's row of `process_heartbeats`; no `UPDATE` on `audit_events` and `negotiation_events`; `USAGE, SELECT` on sequences; no `DELETE`, `TRUNCATE`, `TRIGGER`, `CREATE` | `pnpm brain`, `pnpm site`, `pnpm carrier`, `pnpm deliver`, `pnpm spool:replay`, `pnpm calendar:link` |
| Office | `nick_office` | nothing | as the runtime role, and `SELECT`, `INSERT` and `UPDATE` on every table but the `owner_agent_...` ones (the owner's records of D-161 included); `DELETE` on exactly seven tables (`OFFICE_DELETE_TABLES`: `business_review_replies`, `business_reviews`, `connection_busy`, `connection_drafts`, `connection_invoices`, `connection_seen`, `writing_style_observations`; FL-227, D-162; the two review tables since D-167) and nowhere else; nothing at all on the phone tables | `pnpm admin`, `pnpm clock`, `pnpm policy:*`, `pnpm deliver --approve` |

The public runtime role has no `DELETE` anywhere: no public process deletes a row. The office role
deletes rows of seven tables only, all of them the owner's copies of what a connection read or what was
learned of his writing (FL-227, D-162; the two Google review tables since D-167):

| What deletes | As the office role | Table |
|---|---|---|
| Read now (`syncConnection`, admin and phone) | busy times replaced; invoices no longer open at QuickBooks; decided drafts and unseen invoices after 30 days (`purgeOldConnectionRecords`) | `connection_busy`, `connection_invoices`, `connection_drafts` |
| Turn off, narrowing the uses, Disconnect (`forget`, `recordDisconnected`) | what was read through a use now off; Gmail's read message ids | `connection_busy`, `connection_invoices`, `connection_seen` |
| The style page's Reset (`resetStyle`) and every learned observation (`keep`, also after `pnpm deliver --approve`) | everything learned; the oldest beyond the cap | `writing_style_observations` |
| Google reviews (D-167): a full read, turning "Read reviews" off, Disconnect | a review no longer found on Google (and its replies); everything read through the connection | `business_reviews`, `business_review_replies` |

Traced 2026-12-13 with an import walk (type-only imports left out) from `admin_server`, `clock`,
`deliver`, `seed` and `negotiation_policy`: these are every `DELETE` the office role's commands
reach (`pnpm clock` reaches none). The list is by exact name, so a new table gets no `DELETE` without a
decision; `pnpm connect`, `pnpm retention:purge` and `pnpm contact:delete` run as the owner. Statement
10 grants it to the office kind and revokes it from the public kind (a role that was the office's); no
default privilege ever carries `DELETE`. Proof: `tests/integration/db/runtime_role_check.test.ts`
(PGlite) and `tests/postgres/office_delete_role.pgtest.ts`, which runs each of the actions above as the
office role on a real PostgreSQL 16.

### What the check refuses

`checkRuntimeRole` looks at the runtime role and at every **member role**: the runtime role
itself and every role it is a member of, with or without inheritance (a `NOINHERIT`
membership is still reachable with `SET ROLE`). It names each problem, in this order:

| Problem | Meaning |
|---|---|
| `server_older_than_15` | the server is older than PostgreSQL 15 |
| `superuser`, `createrole`, `createdb`, `bypassrls`, `replication` | the runtime role has that attribute |
| `member_of_privileged` | a member role other than the runtime role is a superuser, `CREATEROLE`, `REPLICATION` or `BYPASSRLS`, or is `pg_execute_server_program`, `pg_write_server_files`, `pg_read_server_files`, `pg_write_all_data`, `pg_maintain` or `pg_create_subscription` |
| `member_of_owner` | the runtime role is a member of the owner role |
| `owns_tables` | the runtime role owns a table in `public` |
| `owns_objects` | a member role other than the owner role owns any object in this database (a table, the trigger function, a type, a sequence, ...). Read from `pg_shdepend`; a predefined role (or the bootstrap superuser) is pinned and has no `pg_shdepend` rows, so for member roles with an oid below 16384 (except `pg_database_owner`) the owner columns are read directly: relations, routines, types and schemas outside `pg_catalog`, `information_schema`, `pg_toast` and the per-session `pg_temp_N` / `pg_toast_temp_N` schemas |
| `create_on_public` | a member role can `CREATE` in `public` |
| `create_on_database` | a member role can `CREATE` in this database (for example a schema named after the owner, first on its `search_path`) |
| `owns_database_or_schema` | the runtime role owns the database, or is a member of the owner of `public` |
| `excess_table_privileges` | a member role holds `DELETE` (except on the five `OFFICE_DELETE_TABLES`: see `deletes_office_records`), `TRUNCATE`, `TRIGGER` or `REFERENCES` on a table in `public`, or `UPDATE` (any column) on `audit_events` or `negotiation_events`, or (PostgreSQL 17+) `MAINTAIN` on those two |
| `can_set_replication_role` | a member role may `SET session_replication_role` (in `replica` mode a trigger that is not `ENABLE ALWAYS` does not fire; kept as a second layer behind the `ALWAYS` check below) |
| `unsafe_default_privileges` | a default-privileges entry for tables, in `public` or for all schemas, grants `DELETE`, `TRUNCATE`, `TRIGGER` or `REFERENCES` to `PUBLIC` or to a member role |
| `reads_phone_secrets` | a member role holds any privilege (table or column, directly, through `PUBLIC` or a predefined role such as `pg_read_all_data`) on a table of `public` named `owner_agent_phone_...` (2026-12-13; statement 9 fixes it, so the grant command ignores it before applying) |
| `reads_owner_records` | checked for the public kind only (`checkRuntimeRole(query, roles, kind)`, default `public`): a member role holds any privilege (table or column, directly, through `PUBLIC` or a predefined role) on `connection_drafts`, `connection_invoices`, `connection_seen`, `owner_routines`, `owner_routine_runs` or a table named `writing_style_...` (review F-2, D-161; statement 9 of the public kind fixes it, so the grant command ignores it before applying) |
| `deletes_office_records` | checked for the public kind only: a member role holds `DELETE` on one of `OFFICE_DELETE_TABLES` (`connection_busy`, `connection_drafts`, `connection_invoices`, `connection_seen`, `writing_style_observations`). For the office kind that `DELETE` is its own and is not a problem (FL-227, D-162); `DELETE` on any other table is `excess_table_privileges` for both kinds. Statement 10 of the public kind fixes it, so the grant command ignores it before applying |
| `append_only_triggers_not_enabled` | one of the four triggers of migration 0001 (`audit_events_append_only`, `audit_events_no_truncate`, `negotiation_events_append_only`, `negotiation_events_no_truncate`) is missing from its table in `public`, is not `ENABLE ALWAYS` (`tgenabled` other than `A`: disabled, `REPLICA`, or plain `ENABLE`), runs a function other than `public.reject_append_only_change` (compared by oid, so a same-named function in another schema does not pass), has a `WHEN` condition, has other events or timing than migration 0001 gives it (`tgtype` 27 or 34), or has a column list (`UPDATE OF ...`). Most likely cause: the database is not yet migrated to 0005; cure: run `pnpm db:migrate` as the owner first, then `pnpm db:grant-runtime` again. The schema gate (`DATABASE_MIGRATE=off`) does not catch this case: 0005 adds no table, column or enum label |
| `not_found` | the runtime role does not exist |

A missing owner role is refused as `owner_role_not_found`. `create_on_public`,
`reads_phone_secrets`, `reads_owner_records` and `deletes_office_records` are ignored before the
statements run, because statements 1, 9 and 10 fix them (`FIXED_BY_GRANTS`); every other problem is refused before anything is
applied. Role names must be lower case, at most 63 characters,
and must not start with `pg_` (reserved for predefined roles).

### Not checked

- **Which login the running process really uses.** The check is about the runtime role.
  A process that logs in as a stronger role and only switches with `-c role=nick_runtime`
  (or `SET ROLE`) can `RESET ROLE` at any time. The runtime process must log in as
  `nick_runtime` itself. A start-up check for this is planned for the deployment work (K2).
- **Drift after the command ran.** The check runs when `pnpm db:grant-runtime` runs. A grant,
  membership or ownership change made later is not seen until the command is run again.
- **A superuser or a stolen owner credential.** Either can do anything, including dropping
  the triggers.
- **A preset `session_replication_role`.** A value set with `ALTER ROLE ... SET`, `ALTER DATABASE
  ... SET`, or through `ALTER SYSTEM` privilege on the parameter, applies to new sessions
  without any `SET` by the runtime role, and in `replica` mode the triggers stop firing for
  those sessions. It is not a bypass while the privilege checks above hold (the runtime role
  still has no `UPDATE`, `DELETE` or `TRUNCATE` on the audit tables), but the triggers are then
  not the second line of defence they are meant to be. Since migration 0005 the four
  append-only triggers are `ENABLE ALWAYS` and fire in `replica` mode too, so this matters only
  for a trigger that is no longer `ALWAYS`, which the check reports.
- **Views.** Statement 3 (`ON ALL TABLES IN SCHEMA public`) grants `UPDATE` on views too, and
  `excess_table_privileges` looks at ordinary and partitioned tables only. No view exists
  today; one added later must be checked by hand.
- **Anything else about the triggers, and the function's body.** Since migration 0005 the four
  triggers are `ENABLE ALWAYS`, so they fire whatever `session_replication_role` is. For each of
  the four, the check (`append_only_triggers_not_enabled`) requires exactly this and nothing
  more: it exists on its table in `public`; its state is ALWAYS (`tgenabled = 'A'`); its function
  is `public.reject_append_only_change` (by oid); it has no `WHEN` condition (`tgqual` null); its
  events and timing are those migration 0001 creates (`tgtype` 27 for the two `_append_only`
  triggers: before update or delete, for each row; 34 for the two `_no_truncate` triggers:
  before truncate, for each statement); and it has no column list (`UPDATE OF ...`: `tgattr`
  empty). Nothing else about a trigger is checked, and nothing about the function's body
  (`CREATE OR REPLACE FUNCTION public.reject_append_only_change` would go unnoticed). Changing
  either needs the table's or the function's owner. The `can_set_replication_role` check remains
  as a second layer.
  `CREATE OR REPLACE TRIGGER` resets a trigger to plain enabled (`O`); the check reports that, and
  the owner repairs it with `ALTER TABLE ... ENABLE ALWAYS TRIGGER ...`.
  A deliberate maintenance change to the two tables is the owner's, **in one transaction**:

  ```sql
  BEGIN;
  ALTER TABLE audit_events DISABLE TRIGGER audit_events_append_only;
  -- the change
  ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_append_only;
  COMMIT;
  ```

  Run outside one transaction, a session interrupted after the `DISABLE` leaves the trigger
  disabled, and nothing notices until `pnpm db:grant-runtime` is run again.

## What Bobby runs himself

No agent creates, chooses, reads or types a role or a password (invariant 12). Bobby runs,
in `psql` as a superuser on the server:

```sql
CREATE ROLE nick_owner LOGIN;
CREATE ROLE nick_runtime LOGIN;
CREATE ROLE nick_office LOGIN;
\password nick_owner
\password nick_runtime
\password nick_office
CREATE DATABASE nick OWNER nick_owner;
```

(`nick` is an example database name.) Where each password lives, never its value:

- **Owner password:** typed by Bobby at the `\password nick_owner` prompt. The server keeps
  only its hash. The plain value lives only in Bobby's own password store and in the
  `DATABASE_URL` of the shell where he runs the owner commands below. Never in git, a log,
  a prompt, a transcript or this repository.
- **Runtime and office passwords:** typed by Bobby at their `\password` prompts. The server
  keeps only their hashes. The plain value lives only in Bobby's own password store and in the
  `DATABASE_URL` of the runtime process's environment (the deployment's secret settings).
  Never in git, a log, a prompt, a transcript or this repository.

## Using the owner

With `DATABASE_URL` connecting as `nick_owner`:

1. `pnpm db:migrate` applies the migrations. It always migrates, even if
   `DATABASE_MIGRATE=off` is set.
   Migration 0005 builds two indexes on `calls` (not `CONCURRENTLY`) inside the migrator's one
   transaction: it holds a `SHARE` lock on `calls` (reads go on; inserts and updates of calls
   wait) and a `SHARE ROW EXCLUSIVE` lock on `audit_events` and `negotiation_events` (audit and
   negotiation inserts wait too) for as long as that transaction is open. Run it with
   `pnpm brain` stopped.
   Run `pnpm db:migrate` before `pnpm db:grant-runtime`: on a database not yet at 0005 the grant
   command refuses with `append_only_triggers_not_enabled`, which the schema gate does not catch
   (0005 adds no table, column or enum label).
   Migration 0006 (`0006_contact_phone_raw_verified_at.sql`) adds one nullable column,
   `contacts.phone_raw_verified_at` (the raw phone number's confirmation). It needs no grant
   change: the runtime role's `SELECT, INSERT, UPDATE` are granted on whole tables (statements 2
   and 5), so they cover a column added to an existing table. The schema gate does catch a
   database that has missed it (a missing column).
2. `pnpm db:grant-runtime --runtime nick_runtime --owner nick_owner` applies the ten grant
   statements of `runtimeRoleStatements` in one transaction:
   - It first checks the runtime role, ignoring `create_on_public` (statement 1 fixes it).
     On any problem it rolls back and exits 1 with
     `db:grant-runtime: refused before applying: <problems>`.
   - It then applies the statements and checks again, in full, inside the same transaction.
     On any problem it rolls back and exits 1 with
     `db:grant-runtime: rolled back; still unsafe after the grants: <problems>`.
   - On success it commits and prints `db:grant-runtime: 10 statements applied for nick_runtime`.

   It never prints `DATABASE_URL` or any part of it, and never creates a role or a password.
3. `pnpm db:grant-runtime --runtime nick_office --owner nick_owner --office` does the same for the
   office role. Give each role its own line: a role named in the wrong one gets the other's grants,
   and running the right one puts it back.

## Using the runtime role

With `DATABASE_URL` connecting as `nick_runtime` **and `DATABASE_MIGRATE=off`**, run
`pnpm brain`, `pnpm site` and `pnpm carrier`; as `nick_office`, `pnpm admin` and `pnpm clock` (which never migrates). Without `DATABASE_MIGRATE=off` every
command tries to migrate on start, which the runtime role cannot do (it has no `CREATE`).
`DATABASE_MIGRATE` accepts only unset, `auto` (migrate) or `off`; any other value stops the
command with one line naming the variable.

With `off`, the command also refuses to start on a database whose tables or columns are behind
the code: it reads `information_schema.columns` for schema `public` and compares it with
`src/db/schema.ts` (`src/db/schema_check.ts`, `openDatabase`), prints
`<command>: database schema is behind the code; run pnpm db:migrate as the owner role` and exits 1.
It also reads the enum labels of schema `public` from `pg_catalog.pg_enum` (readable by every
role) and refuses when a label the code declares is absent (`enum <type>.<label>` in the list); a
label the database has and the code lacks is not a refusal.
Limits: it checks tables, columns and enum labels only (not constraints, indexes or triggers).
`information_schema.columns` lists only tables the role holds a privilege on, so a runtime role
that lacks privileges on a table sees it as missing and gets the same line, although the cure is
re-running `pnpm db:grant-runtime` as the owner. With the database down at start the command does
not start (as with migration on) and prints one line, `<command>: failed: <class> (<code or reason>)`,
the reason being `connect_failed` or `connect_timeout`: never the driver's message,
the host, the port, the connection string or a query's values (`src/db/describe_failure.ts`, D-031 DR-1).
This is tested on PGlite only (`tests/integration/cli/w1_schema_gate.test.ts`); the case on a real
server with the runtime role is `tests/postgres/w1_schema_gate.pgtest.ts`, never run (BLOCKED, `pnpm test:pg`).

**Re-run `pnpm db:grant-runtime` as the owner after every migration.** Re-running re-applies
the grants to the tables the migration added (the default privileges already give them
`SELECT, INSERT, UPDATE`) and runs the check again. It does **not** make a new table
append-only: statement 4 names `audit_events` and `negotiation_events` only, so a **new
append-only table keeps `UPDATE`** for the runtime role until statement 4 is extended in code
(`runtimeRoleStatements` in `src/db/runtime_role.ts`), together with the migration that adds
the table and its triggers.

**The owner's tables (statement 8, 2026-11-24; finding L7).** The runtime role reads every table
and writes only those of `PUBLIC_WRITE_TABLES`. All the rest are read only for it: the owner
agent's, the approvals of messages (`outbound_approvals`, `send_approvals`), switches, settings and
wordings, policies (`negotiation_policies`, `offer_policies`, `buying_limits`), jobs, the office's
money tables, stock and resale, unanswered questions and proposed facts. The list is an allow-list
over the schema modules, so a new table is the owner's until somebody adds it there, and
`tests/unit/db/runtime_role.test.ts` compares it with what the brain, the website and the carrier
line import. A migration that adds a table leaves it writable by the default privileges until the
grant command runs again. Consequences:

- `pnpm owner`, `pnpm owner:server` and `pnpm onboard` connect as the owner role
  (`OWNER_DATABASE_URL`).
- `pnpm admin` connects as the office role, which cannot write the owner agent's tables and owns
  nothing.
- `pnpm retention:purge` and `pnpm contact:delete` connect as the owner role: they blank rows of the
  owner's tables, and as another role the database refuses the run, which rolls back (nothing half
  erased).
- `pnpm deliver` stays on the runtime role: it reads approvals and writes only its own ledger, the
  queue, the outbox and the state of the message it sent. `pnpm deliver --approve` is not sending: it
  is the owner's release, which writes the approval and (since D-096) the document it carries, so the
  database refuses it to the runtime role. Run that one form as the office role.

On the throwaway PostgreSQL 17 cluster of this computer (2026-11-24, `pnpm test:pg`) the server
refused the runtime role every `INSERT` and `UPDATE` on every owner-only table and let a booking, a
web estimate and an inbound STOP through. The line "never run (BLOCKED)" below is older.

**The phone tables (statement 9, 2026-12-13; review M1).** `owner_agent_phone_devices` and
`owner_agent_phone_pairing_codes` (and any later table named `owner_agent_phone_...`, `NO_ACCESS_TABLES` in
`src/db/runtime_role.ts`) hold the digests of the owner's phone tokens and pairing codes. A public process
that could read a code's digest could search the 8-character code offline inside its ten minutes and pair a
phone with the owner's full power. Statement 9, `REVOKE ALL ON TABLE ... FROM <role>`, comes after every grant of
the phone tables for both kinds (statement 10, D-162, names none of them for the office kind and only revokes
for the public kind), so neither the runtime nor the office role can read, write or reference them; only the owner role
(`pnpm phone:api`, `pnpm phone:pair`) can. The checker reports a role that holds any privilege there, table or
column, directly or through PUBLIC, as `reads_phone_secrets`; the grant command fixes it (like
`create_on_public`), so a role granted before this date is put right by re-running it. Codes are also stored as
HMAC-SHA256 under the owner's pairing key (`var/phone_pairing.key`), so a leaked digest alone is not enough.
Because `information_schema.columns` hides tables a role holds no privilege on, the schema gate reads these
tables' column names from `pg_catalog.pg_attribute` (readable by every role, and never a row), so the brain,
the site and the admin still start on such a role. Proof: `tests/integration/db/runtime_role_check.test.ts`
(PGlite) and `tests/postgres/runtime_role.pgtest.ts` (a real server).

**The owner's records (statement 9 of the public kind, 2026-12-13; review F-2, D-161).** The connections
lane's drafts and invoices (`connection_drafts`: reply and reminder bodies, recipient addresses, amounts;
`connection_invoices`: customer names and addresses), `connection_seen` (ids read from his mailbox), his
routines and their results (`owner_routines`, `owner_routine_runs`) and what was learned of his writing
(`writing_style_...`, any later one too) are `PUBLIC_NO_ACCESS_TABLES` in `src/db/runtime_role.ts`. For the
public kind, statement 9 revokes everything on them along with the phone tables; the office role keeps
`SELECT`, `INSERT` and `UPDATE` (the admin pages and `pnpm clock` write them). Traced 2026-12-13 with an import
walk from `brain_server`, `site_server`, `carrier_server`, `deliver`, `spool_replay` and `calendar_link`: only
`pnpm deliver --approve` reaches one of them (the style learner after an approval); it already could not
write there on the public role and now cannot read either, so it learns nothing from an approval given
that way (the learner swallows the refusal; the approval itself is untouched). Booking reads `connections`
and `connection_busy` (calendar busy times, D-157), so those two stay readable. The checker reports a public
role holding any privilege on the seven as `reads_owner_records` (`checkRuntimeRole(query, roles, "office")`
skips it); the schema gate reads their column names from `pg_attribute`, as for the phone tables. A role
granted before this date is put right by re-running `pnpm db:grant-runtime`. Proof:
`tests/integration/db/runtime_role_check.test.ts` (PGlite) and `tests/postgres/runtime_role.pgtest.ts`.

**The heartbeats' row rule (migration 0018, 2026-11-25).** `process_heartbeats` has at most two rows:
the follow-up clock's and the delivery worker's. The worker runs on the runtime role and the clock on the
office role, and grants are per table, so row security decides the row (`src/db/schema_heartbeats.ts`): any
role may read; a row may be written when it is the worker's, or when the session's role may `UPDATE`
`public.follow_up_switches`, which the grant command gives the office role and takes from the runtime role.
The migration cannot name the roles, so that grant is what the rule rests on: a role with neither writes the
worker's row only. The update rule holds for the row before and after, so neither row can be renamed into
the other; a refused update of the clock's row changes nothing and raises nothing. Nobody but the owner
deletes. The owner and a superuser bypass it. A third list, `WORKER_WRITE_TABLES`, leaves the table's `INSERT`
and `UPDATE` to the runtime role; there were still eight statements (nine since the phone tables, 2026-12-13). Never grant the runtime role `UPDATE` on
`follow_up_switches`. Proof on a real server: `tests/postgres/heartbeats_role.pgtest.ts`.

### Which role runs the other commands

Derived from the code (not run against a real server):

| Command | Role | Why |
|---|---|---|
| `pnpm seed` | office, with `DATABASE_MIGRATE=off` | inserts demo rows, products among them. It refuses in production anyway |
| `pnpm deliver`, `pnpm calendar:link` | runtime, with `DATABASE_MIGRATE=off` | they write `PUBLIC_WRITE_TABLES`, and `deliver` the worker's row of `process_heartbeats` |
| `pnpm deliver --approve` | office, with `DATABASE_MIGRATE=off` | the owner's release of a message: it writes `outbound_approvals` and the document the message carries |
| `pnpm clock` | office, with `DATABASE_MIGRATE=off` (it sets that itself) | it carries out the queue and writes the clock's row of `process_heartbeats`; the runtime role is refused before any pass |
| `pnpm policy:*` | office, with `DATABASE_MIGRATE=off` | policies are the owner's |
| `pnpm spool:replay` | runtime, with `DATABASE_MIGRATE=off` | imports spooled leads through the services: `SELECT`, `INSERT`, `UPDATE` only |
| `pnpm contact:delete`, `pnpm retention:purge` | owner | erasure overwrites columns (`UPDATE`) of the owner's tables too and writes an audit row (`INSERT`); it also deletes lead photos and the connection records of an erased or aged contact, as the owner |
| `pnpm admin:set-login` | neither | it never opens the database; it writes the login file (`ADMIN_LOGIN_FILE`) |
| `pnpm db:migrate`, `pnpm db:grant-runtime` | owner | migrations need `CREATE` and ownership; the grants are given by the owner |

### Time limits on every connection (`DATABASE_*_MS`)

The database client (`src/db/client.ts`, D-031) bounds every connection and statement. Each
setting is plain digits in milliseconds; unset or empty takes the default; anything else, or a
value outside its range or out of order, stops the command at start with one line naming the
setting (never its value). The connection string must not set `statement_timeout`,
`lock_timeout`, `idle_in_transaction_session_timeout` or `query_timeout`: the client sets them.

| Setting | Default | Range | Meaning |
|---|---|---|---|
| `DATABASE_CONNECT_TIMEOUT_MS` | 2000 | 100 to 60000 | A new connection, or a free pooled one, within this; otherwise the outage path (`connect_timeout`) |
| `DATABASE_STATEMENT_TIMEOUT_MS` | 3000 | 100 to 60000 | Server-side `statement_timeout` of each statement a caller can be waiting on (`statement_timeout`; health stays up) |
| `DATABASE_LOCK_TIMEOUT_MS` | 1000 | 50 to 60000, below the statement timeout | Server-side `lock_timeout`: a statement waiting this long for a lock ends (`lock_timeout`; health stays up) |
| `DATABASE_READ_DEADLINE_MS` | 4000 | 200 to 120000, above the statement timeout | Client-side: a statement with no answer by then has its connection destroyed (`read_deadline`; health goes down) |
| `DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS` | 5000 | 100 to 600000 | Server-side `idle_in_transaction_session_timeout`: a transaction left idle this long is ended and its locks released |
| `DATABASE_MAINTENANCE_TIMEOUT_MS` | 300000 | 1000 to 3600000, above the statement timeout | `statement_timeout` of the start-up migration's own session, and of every connection of the offline commands |

The brain, the admin server and `pnpm spool:replay` run under the per-turn limits. The offline
commands `pnpm retention:purge`, `pnpm seed`, `pnpm contact:delete` and `pnpm db:grant-runtime`
run every connection under the maintenance timeout (and a read deadline that much longer); the
lock timeout is the same for every command, so an offline command never queues a caller's
statements behind a long lock wait. A failed command prints its class and code or reason only.

## Accepted limits

- The runtime role can no longer write `negotiation_policies` (W1-C4); the office role, which the
  owner signs in to, can.
- The runtime role may still update a row it may insert, such as another call's contact or an
  outbox message (not its approval): the grants are per table.
- Every process on the runtime role (brain, site, carrier, deliver) may write the worker's heartbeat row:
  one that is taken over could say `off` while the worker sends. The brain, the site and the carrier have no
  code that writes it (`tests/unit/db/runtime_role.test.ts`).
- Any role that can connect may take the clock's advisory lock and keep the clock from starting; the pages
  then say it is not running.
- Nothing here protects against a superuser, the owner's own login or a stolen owner
  password.
- Shipping the audit trail off-host comes later.

## Proof status

- **Real PostgreSQL: BLOCKED.** `tests/postgres/runtime_role.pgtest.ts`,
  `runtime_role_bypass.pgtest.ts` and `runtime_role_bypass_g_to_m.pgtest.ts` are the proof that
  PostgreSQL enforces the grants (the runtime role cannot update, delete, truncate, disable
  or drop the triggers of the audit trail, cannot create tables, and the application path
  works as the runtime role) and that the checker and the grant command behave on a real
  server, configuration by configuration. They run only through `pnpm test:pg`. On 2026-11-13 that printed
  `test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given.` and
  exited 3: there is no PostgreSQL server on the build machine. It stays BLOCKED until
  Bobby gives one.
- **The login behind `PG_TEST_ADMIN_URL` must be a superuser** for these three files. Only a
  superuser can run `ALTER ROLE ... SUPERUSER`, `... BYPASSRLS` and `... REPLICATION` (and
  their `NO...` forms), `GRANT pg_read_server_files`, `pg_write_all_data` or `pg_maintain TO ...`,
  `GRANT SET ON PARAMETER session_replication_role`, `ALTER TABLE/FUNCTION/TYPE ... OWNER TO
  <runtime>` when the runtime role has no `CREATE` on `public`, and the cleanup's
  `REASSIGN OWNED` / `DROP OWNED`.
  It is a disposable test-server login that Bobby supplies; where it lives is his
  environment, never this repository.
- **PGlite tests: logic only.** `tests/unit/db/runtime_role.test.ts`,
  `tests/integration/db/runtime_role_check.test.ts`,
  `tests/integration/db/runtime_role_bypass.test.ts`,
  `tests/integration/cli/db_grant_runtime.test.ts` and
  `tests/integration/cli/open_database_migrate.test.ts` run in `pnpm check`. They prove the
  statements' text, the checker's and the command's logic against PGlite's catalog, and the
  `DATABASE_MIGRATE` switch. They do **not** prove that PostgreSQL enforces the grants: PGlite
  runs as a superuser that owns everything. They are not the PostgreSQL proof and must not
  be cited as it.
- **What a pass means.** `db:grant-runtime: 8 statements applied` means the checks above
  found nothing at that moment, on that server. It does not mean the running process logs
  in as that role, that nothing changed since, or that anything under "Not checked" holds.
