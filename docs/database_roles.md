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

## The two roles

| Role | Example name | Owns | May do | Used by |
|---|---|---|---|---|
| Owner | `nick_owner` | the database, `public`, every table | everything, including migrations | `pnpm db:migrate`, `pnpm db:grant-runtime` |
| Runtime | `nick_runtime` | nothing | `SELECT`, `INSERT`, `UPDATE` on the tables; no `UPDATE` on `audit_events` and `negotiation_events`; `USAGE, SELECT` on sequences; no `DELETE`, `TRUNCATE`, `TRIGGER`, `CREATE` | `pnpm brain`, `pnpm admin`, `pnpm retention:purge` |

No service deletes a row, so the runtime role has no `DELETE` anywhere.

The runtime role must not be: a superuser; `CREATEROLE`; `CREATEDB`; `BYPASSRLS`; a member
of a superuser or `CREATEROLE` role, or of `pg_execute_server_program`,
`pg_write_server_files` or `pg_read_server_files`; a member of the owner role; the owner of
any table in `public`; able to `CREATE` in `public`; the owner of the database, or a member
of the owner of `public`. Each of these is a `RoleProblem` that `checkRuntimeRole` names.

## What Bobby runs himself

No agent creates, chooses, reads or types a role or a password (invariant 12). Bobby runs,
in `psql` as a superuser on the server:

```sql
CREATE ROLE nick_owner LOGIN;
CREATE ROLE nick_runtime LOGIN;
\password nick_owner
\password nick_runtime
CREATE DATABASE nick OWNER nick_owner;
```

(`nick` is an example database name.) Where each password lives, never its value:

- **Owner password:** typed by Bobby at the `\password nick_owner` prompt. The server keeps
  only its hash. The plain value lives only in Bobby's own password store and in the
  `DATABASE_URL` of the shell where he runs the owner commands below. Never in git, a log,
  a prompt, a transcript or this repository.
- **Runtime password:** typed by Bobby at the `\password nick_runtime` prompt. The server
  keeps only its hash. The plain value lives only in Bobby's own password store and in the
  `DATABASE_URL` of the runtime process's environment (the deployment's secret settings).
  Never in git, a log, a prompt, a transcript or this repository.

## Using the owner

With `DATABASE_URL` connecting as `nick_owner`:

1. `pnpm db:migrate` applies the migrations. It always migrates, even if
   `DATABASE_MIGRATE=off` is set.
2. `pnpm db:grant-runtime --runtime nick_runtime --owner nick_owner` applies the seven grant
   statements of `runtimeRoleStatements` in one transaction:
   - It first checks the runtime role, ignoring `create_on_public` (statement 1 fixes it).
     On any problem it rolls back and exits 1 with
     `db:grant-runtime: refused before applying: <problems>`.
   - It then applies the statements and checks again, in full, inside the same transaction.
     On any problem it rolls back and exits 1 with
     `db:grant-runtime: rolled back; still unsafe after the grants: <problems>`.
   - On success it commits and prints `db:grant-runtime: 7 statements applied for nick_runtime`.

   It never prints `DATABASE_URL` or any part of it, and never creates a role or a password.

## Using the runtime role

With `DATABASE_URL` connecting as `nick_runtime` **and `DATABASE_MIGRATE=off`**, run
`pnpm brain`, `pnpm admin` and `pnpm retention:purge`. Without `DATABASE_MIGRATE=off` every
command tries to migrate on start, which the runtime role cannot do (it has no `CREATE`).
`DATABASE_MIGRATE` accepts only unset, `auto` (migrate) or `off`; any other value stops the
command with one line naming the variable.

**Re-run `pnpm db:grant-runtime` as the owner after every migration.** A table added by a
migration gets `SELECT, INSERT, UPDATE` for the runtime role through the default
privileges, so a new append-only table would otherwise keep `UPDATE` until the grant
statements revoke it.

## Accepted limits

- The runtime role keeps `UPDATE` on `negotiation_policies`. A compromised runtime process
  could therefore activate or approve a policy directly and bypass
  `activateNegotiationPolicy`; only the use-time gate in `loadActivePolicy` (catalog check,
  approval fields, version match) still applies (W1-C4).
- Nothing here protects against a superuser, the owner's own login or a stolen owner
  password.
- Shipping the audit trail off-host comes later.

## Proof status

- **Real PostgreSQL: BLOCKED.** `tests/postgres/runtime_role.pgtest.ts` is the proof that
  PostgreSQL enforces the grants (the runtime role cannot update, delete, truncate, disable
  or drop the triggers of the audit trail, cannot create tables, and the application path
  works as the runtime role) and that the checker and the grant command behave on a real
  server. It runs only through `pnpm test:pg`. On 2026-11-13 that printed
  `test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given.` and
  exited 3: there is no PostgreSQL server on the build machine. It stays BLOCKED until
  Bobby gives one.
- **The login behind `PG_TEST_ADMIN_URL` must be a superuser** for `runtime_role.pgtest.ts`.
  Only a superuser can run `ALTER ROLE ... SUPERUSER` and `ALTER ROLE ... BYPASSRLS` (and
  their `NO...` forms), `GRANT pg_read_server_files TO ...`, and
  `ALTER TABLE ... OWNER TO <runtime>` when the runtime role has no `CREATE` on `public`.
  It is a disposable test-server login that Bobby supplies; where it lives is his
  environment, never this repository.
- **PGlite tests: logic only.** `tests/unit/db/runtime_role.test.ts`,
  `tests/integration/db/runtime_role_check.test.ts`,
  `tests/integration/cli/db_grant_runtime.test.ts` and
  `tests/integration/cli/open_database_migrate.test.ts` run in `pnpm check`. They prove the
  statements' text, the checker's and the command's logic against PGlite's catalog, and the
  `DATABASE_MIGRATE` switch. They do **not** prove that PostgreSQL enforces the grants: PGlite
  runs as a superuser that owns everything. They are not the PostgreSQL proof and must not
  be cited as it.
