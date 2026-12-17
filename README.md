# Gandalf

An AI phone receptionist and a small CRM core for a construction company that also
buys and resells products. The receptionist is a text "brain": it takes the caller's words
as text, calls typed tools backed by a database, and returns text to speak. This repository
contains that brain, its database, an inspection UI, and a simulator that drives the brain with
scripted conversations. Since 2026-11-24 it also holds, all in simulation: a test phone, a phone-line
transport and message senders (off by default), an owner assistant, a follow-up engine, a resale desk,
a back office and a public website. `pnpm testdrive` starts them together on this machine.

What it is not yet (state of 2026-11-24; the layers are in the table below):

- Nothing has met a real model, phone call, message, microphone, browser walk or deployed
  database. Every claim here is implemented and tested in simulation.
- No account, phone number, public address or paid service exists. Anything that sends is off by
  default and needs Bobby's word (`docs/runbooks/carrier.md`).
- The Mac driver has never made a real click; Accessibility is not granted.
- No gate has been recorded for any commit after `bb9afd1` (2026-11-23).
- The client's business facts are unknown; `config/business/business.yaml` is empty on purpose.
  The test drive uses a fictional business (`testdrive/business.yaml`).

Open items and ids: `docs/limitations.md` (section "2026-11-24: the finishing lanes"). To try it:
`docs/runbooks/test_day.md`.

Scope and honesty rules live in `CLAUDE.md`. Routing for contributors is in `CONTEXT.md`.
Dated facts about what has and has not been observed belong in `docs/limitations.md`
(maintained separately; link only, see the status table below).

## Status by layer

Four different claims are kept apart. The dated record, with the command that proves each
item, is [docs/limitations.md](docs/limitations.md). This table is a summary of what the
code in this repository supports; it is not itself the evidence.

| Layer | Meaning | State |
|---|---|---|
| Implemented | The code exists | Brain session, 18 public tools each with a harm tier (0 to 4; `tests/security/public_scope.test.ts`), the confirmation protocol (the server speaks the read-back; a reply check by a second model, the reply judge, or the keypad commits), call caps, services, database schema and migrations (0000 to 0018; there is no 0009, its content was renumbered 0011; 0007 visit numbers, 0008 follow-ups, 0010 owner agent, 0011 owner alerts, 0012 resale, 0013 owner side, 0014 carrier, 0015 website, 0016 and 0017 office, 0018 heartbeats), the outage path and the end of a call (merged 2026-11-17), the model edge's sweep, the brain's start-up lock on its spool directory and the line-owner move (merged 2026-11-18), brain HTTP API, inspection UI, CLIs, simulator, Anthropic model adapter and reply judge adapter; since 2026-11-24 also the test phone, carrier transport, senders and delivery worker, website, owner agent, follow-up engine, resale desk and back office (each: see `CONTEXT.md`, phase table) |
| Tested in simulation | Passes with a scripted model, an in-process database and local fakes | Conversation fixtures under `tests/e2e/fixtures/` plus unit, contract, integration and security tests. The 2026-11-24 lanes were tested on targeted files only; the whole suite and the gate have not run on them |
| Working in staging | Observed on a staging number with real speech | Nothing. Blocked on accounts and approvals (see `docs/runbooks/staging_call.md`) |
| Verified in production | Observed in production | Nothing. Nothing is deployed |

Never run against a real provider: the Anthropic adapter (`src/adapters/llm/anthropic.ts`), the reply
judge adapter (`src/adapters/reply_judge/anthropic.ts`),
`pnpm chat`, `pnpm eval:live` and a live `pnpm brain`. Their behaviour with a real provider is
unknown. Since the model-edge lane merged (2026-11-17, D-054; review
`stages/07_review/output/2026-11-16-model-edge-review.md`) neither adapter sends a sampling parameter
(no `temperature`): the request carries per-model thinking and effort, strict tools and a
`max_tokens` that includes room for reasoning, only a clean stop reason is acted on, and a request is
never sent with an assistant prefill or `tool_choice` (`src/adapters/llm/anthropic_body.ts`). That
shape follows the provider's reference and is tested against a local fake only; **it has never been
run against the real API** (no key exists; `pnpm eval:callers --live --dry-run` prints BLOCKED), so
whether the provider accepts it is not known. The Postgres driver path has run only
through `pnpm test:pg` on local PostgreSQL 17 clusters (the second computer, 2026-11-14; this
computer, since 2026-11-15; the last recorded result is in `docs/status/gate_runs.jsonl`: 27 files, 121
proofs at `da0cbbc`, 2026-11-21); never against a deployed server.

Wave 2 (the confirmation protocol) is **closed as of 2026-11-18** (D-070, under D-022), **at the
simulation layer only**. Task 13c (the outage path, with F1) and task 15 (the end of a call) were merged
on 2026-11-17 (`b8ac220`); on 2026-11-18 three more lanes were merged: sweep A (the model edge's sweep,
`840e3ce`), sweep B (the brain's start-up lock on its spool directory, `ae24be2`) and the HR lane (the
line-owner move never drops a confirmed number, HR-1 to HR-5, `0590587`). Everything is tested in
simulation on this computer (a scripted model, the embedded database and a local PostgreSQL 17 test
server): never a real call, a real model, hosted CI, a deployed database, Linux or a container. The last
recorded gate (`docs/status/gate_runs.jsonl`, `pnpm ci:local --record`) is for `da0cbbc` (2026-11-21, after sweep C, the pre-call check and the voice harness were merged) and passed: 521
test files, 8,849 tests passed and 1 skipped, 65 fixtures, 420 commits scanned, 27 PostgreSQL files and 121 proofs; the run before it, at `3ab2a39`, failed on two timing tests under machine load and the gate must run alone. Findings
and limits (what is registered, not fixed): `docs/limitations.md`, sections "2026-11-17: the call path
rebuilt" and "2026-11-18: wave 2 closed". Nothing here is fit for a real caller yet. A CI workflow file exists (`.github/workflows/ci.yml`, D-046, 2026-11-15); it was pushed on 2026-11-15 (run 43804262695), and GitHub started none of its four jobs: the account's Actions billing refused them ("recent account payments have failed or your spending limit needs to be increased"). No step has ever executed on GitHub.

## Requirements

- Node.js 26 or newer (`engines.node` is `>=26`; `.nvmrc` says `26`). Node 26 is required
  for the built-in `Temporal` API (`docs/plan_errata.md`, E-01). Observed here: v26.13.0.
- pnpm 10.33.4 (`packageManager` in `package.json`). Observed here: 10.33.4.
- No Docker and no database server: by default the database is PGlite (Postgres in
  process), stored on disk under `var/pglite` (git-ignored). Set `DATABASE_URL` to use a
  real Postgres instead.

## Bootstrap

**New computer, to try the test drive:** run `scripts/setup/setup.sh` (macOS, Linux) or
`scripts\setup\setup.ps1` (Windows), or double-click `scripts/setup/Gandalf Setup.command` /
`Gandalf Setup.cmd`. It installs Node 26 and pnpm into `var/` if needed, the packages, and the throwaway
PostgreSQL under `var/pg17`, then prints the two steps that are yours (`pnpm admin:set-login`,
`pnpm testdrive`). Details, a Mac disk image and what has been run where: `docs/runbooks/setup.md`.

For development only:

```sh
pnpm install --frozen-lockfile
pnpm db:setup        # create or migrate the local database (var/pglite)
pnpm seed            # optional: fictional demo rows, flagged is_seeded
pnpm sim tests/e2e/fixtures/happy_construction_lead.yaml   # run one simulated call
```

pnpm prints a warning that build scripts of `esbuild` were ignored; the commands above ran
without them.

Note: `pnpm sim -- <file>` does not work here. pnpm passes the literal `--` to the script,
which then tries to read a fixture named `--`. Use `pnpm sim <file>` (or
`pnpm exec tsx src/cli/sim.ts <file>`).

## Commands at a glance

All are `pnpm <name>` (scripts in `package.json`). The table after this one says, command by command, what was run and what it showed.

| Group | Commands |
|---|---|
| The gate | `check` (biome, tsc, boundaries, vitest), `lint`, `format`, `typecheck`, `boundaries`, `test`, `test:e2e`, `test:pg`, `ci:local`, `secrets` |
| Database | `db:setup`, `db:migrate`, `db:generate`, `db:grant-runtime`, `seed` |
| Try it | `testdrive`, `sim`, `sim:all`, `chat`, `ui:preview` |
| The public side | `brain`, `site`, `carrier`, `deliver`, `calendar:link` |
| The owner's side | `admin`, `admin:set-login`, `clock`, `owner`, `owner:server`, `onboard`, `practice`, `alerts`, `policy:activate`, `policy:deactivate`, `policy:show`, `mac:build` |
| Evaluation and checks | `eval:callers`, `eval:live`, `voice:loop`, `preflight` |
| Records | `contact:delete`, `retention:purge`, `spool:replay` |

## Commands, in detail

"Ran" means it was executed in this repository while writing this document, with the result
stated. "Not run" means it was read from `package.json` and the source only.

| Command | What it does | Ran? |
|---|---|---|
| `pnpm install --frozen-lockfile` | Install dependencies from the lockfile | Ran, exit 0 |
| `pnpm check` | The single gate: `biome check .`, `tsc --noEmit`, the import-boundary check, then `vitest run` | Ran 2026-11-13 by the coordinator at `df69d1f` (wave 2 code): exit 0, 3,490 tests in 226 files; an independent runner on a fresh clone at `df69d1f` reported the same (session log `docs/sessions/2026-11-13-k1-build-continued.md`). Ran again 2026-11-15 by the coordinator on the first computer after the two-computer merge and fix F2: exit 0, 3,973 tests in 240 files (3,918 in 239 at the merge commit `177390c`); again later that day with the CI files, at the tree committed as `cad23f9`: exit 0, 4,010 tests in 241 files. Simulation only: PGlite and a scripted model; `tests/postgres/` is not part of it Last recorded passing run before the call path merge (`docs/status/gate_runs.jsonl`, `pnpm ci:local --record`): 2026-11-17 at `587123f`, exit 0: 356 files, 6,918 tests, 65 fixtures. *Updated 2026-11-18:* the last recorded passing run is at `0590587` (the final merged tree of wave 2): 459 test files, 7,755 tests passed and 1 skipped, 65 fixtures. Simulation only |
| `pnpm lint` | `biome check .` | Run as the first step of `pnpm check` (above) |
| `pnpm format` | `biome check --write .` (rewrites files) | Not run |
| `pnpm typecheck` | `tsc --noEmit` | Run as the second step of `pnpm check` (above) |
| `pnpm boundaries` | `tsx scripts/check_import_boundaries.ts`: reads every file under `src/` with two independent readers (the parser that runs the code, and a lexer), applies a table of rules to what both find, and fails if a file imports across a forbidden layer, loads code by a forbidden word, or is not a `.ts` module. It is a static check with a stated limit (`docs/limitations.md`, the section "2026-11-17") | Ran, exit 0 ("import boundaries: ok"), 2026-11-17 on the merged `k1/kernel` |
| `pnpm test` | `vitest run`, every test | Run as the last step of `pnpm check` (above) |
| `pnpm test:e2e` | `vitest run tests/e2e` (every conversation fixture as a test) | Not run on its own; the same tests run inside `pnpm check` |
| `pnpm db:generate` | `drizzle-kit generate`: write a new SQL migration from `src/db/schema.ts` | Not run |
| `pnpm db:migrate` / `pnpm db:setup` | Identical (`tsx src/db/migrate_cli.ts`): apply migrations to `DATABASE_URL` or to PGlite. Always migrates, whatever `DATABASE_MIGRATE` says, but refuses an unknown `DATABASE_MIGRATE` value (`DATABASE_MIGRATE=off` skips migration for `brain`, `admin`, `seed`, `spool:replay`, `contact:delete` and `retention:purge`). The data directory is resolved by the same helper as every other command (an empty `PGLITE_DATA_DIR` means `var/pglite`) | `db:setup` ran against a scratch directory, exit 0 ("migrations applied (pglite)"); also run with an empty `PGLITE_DATA_DIR`, exit 0, database created under `var/pglite` |
| `pnpm seed [--force-demo]` | Insert fictional demo rows; refuses when `NODE_ENV=production`. Idempotent: any existing seeded contact, including one blanked by `contact:delete`, counts as "already seeded" and nothing is inserted (a deleted demo contact is never re-created) | Ran, exit 0; ran again after deleting a seeded contact: exit 0, "1 deleted demo contact(s) stay deleted" |
| `pnpm sim <fixture.yaml>` | Run one conversation fixture, print transcript, records and brain timings. Also `pnpm sim --all` (what `sim:all` runs) and an optional second argument, the fixtures directory (`src/cli/sim.ts`) | Ran, exit 0 |
| `pnpm sim:all` | Run every `tests/e2e/fixtures/*.yaml` | Ran 2026-11-13 at `df69d1f` (wave 2): exit 0, 65 passed (65 fixture files); *2026-11-17:* 65 passed in every recorded gate line; the wave 1 run was `fixtures: 49 passed, 0 failed`. Scripted model |
| `pnpm secrets` | `gitleaks detect --no-banner --redact` over the git history (needs `gitleaks` installed). Not part of `pnpm check`; nothing has run it automatically yet (the CI workflow that would is pushed, but GitHub has not started a job of it yet for a billing reason, D-046) | Run on this computer 2026-11-15 with the CI files in the tree: exit 0, 192 commits scanned, no leaks. The second computer reported exit 0 over 155 commits on 2026-11-14 (session log `docs/sessions/2026-11-14-resume-wave2-close-full-review.md`) |
| `pnpm ci:local` | The local stand-in for the hosted CI: derives its commands from `.github/workflows/ci.yml` and runs the four jobs here (gate, secret scan, audit, PostgreSQL proofs). Each job is passed, failed, blocked or skipped; exit 0 only when all passed. Writes `var/ci/<commit>.json`; with `--record` on a clean tree appends a line to `docs/status/gate_runs.jsonl` | First full run 2026-11-16 on an uncommitted tree: exit 0; gate 252 files, 4,286 tests, 65 fixtures; 198 commits scanned, no leaks; audit passed; 9 files, 46 PostgreSQL proofs. It is not a hosted CI run |
| `pnpm eval:callers` | The evaluation harness: a caller behind a port talks to the production brain path over a fictional demo business; hard rules by code, then a rubric judge; repeated runs as rates. `--live --max-usd <amount>` runs a real caller, judge and receptionist model once the owner has set the variables named in `docs/superpowers/specs/2026-11-15-eval-harness.md`; `--live --dry-run` shows what would be sent and its worst-case cost and sends nothing; unconfigured it exits 3 (BLOCKED); a budget stop exits 4 | Run 2026-11-16 with scripted stand-ins only: exit 0, 15 scenarios, 45 of 45 runs. The real-model providers have never been run against the provider (fake server only). Says nothing about a real model |
| `pnpm voice:loop --base-url <origin> --brain-model scripted\|live` | The text-level robot caller and latency harness (`docs/runbooks/voice_loop.md`): plays seven caller scripts against a running brain over its HTTP API as a voice transport would (text where the audio would be), checks every answer and the order of every turn stream against the documented contract, and reports per-turn latency (p50, p95, max, each with its sample count), barge-ins, digit errors caught at read-back and contract errors, with a verdict of named checks (defaults: p95 under 1500 ms to the first sentence and under 500 ms for an interrupted report sent when nothing is streaming, which is not the time for audio to stop; each on at least 20 samples, so the documented run is `--repeat 10`; the wait after a report sent mid-stream is reported and not judged unless `--judge-mid-stream-wait`; with a scripted model no latency bar is judged). Every call is a real, stored call that counts against the brain's daily call limits: `--repeat 10` makes 70, ten with no caller id and sixty each with a fictional number of its own; the plan is printed first and one over `--withheld-limit` (default 50) is refused. Needs `BRAIN_API_TOKEN`. Exit 0 pass; 1 a check failed or had no data, a call failed, a call was answered on the brain's call-limit path (`brain_call_limit_reached`), or `--brain-model` was not given; 2 usage; 3 BLOCKED. A scripted run prints "scripted model: latency figures are not evidence about a real model" | Never run as a command against a brain started with `pnpm brain` (no model key exists). Tested in simulation only, 2026-11-21: `tests/integration/voice_loop/` drives a brain app built in the test with the scripted model, and a hostile server on loopback. Says nothing about speech, a carrier or a real model |
| `pnpm preflight [--for live] [--expect-brain stopped\|running] [--json]` | The read-only pre-call check: one pass, warn, fail, skipped or unknown line per check (the brain's variables by name, the database target, reachability, schema, session role with its grants, and clock, the spool directory and what a start would be told about `brain.lock`, the business facts still unknown, the last recorded gate against this working tree), then a summary that says how many lines were not checked. Writes nothing and takes no lock; prints names and counts, never a value. Does not open the embedded database and builds no model client. Exit 0 no failure and nothing unknown, 1 a failure or an unknown line (with `--for live` also a skipped line), 2 usage, 3 could not run (`docs/runbooks/operations.md`, section 11) | Its tests ran 2026-11-21 in the lane's worktree: the command's main function and, as a child process started with `node --import tsx src/cli/preflight.ts`, the real entry point; the database lines also against a local PostgreSQL 17 test cluster as six kinds of session (`tests/postgres/preflight_role.pgtest.ts`). `pnpm preflight` itself ran once with an empty environment (pnpm 9.15.1): the script started, exit 1, `env.brain` and `env.model` failed by name, the four database lines skipped. Never against a remote server, and never beside a running brain |
| `pnpm admin:set-login` | Create or replace the inspection login. Interactive, run by Bobby in a terminal: refuses unless stdin and stdout are a TTY; prompts for the user name and the password twice (no echo); never takes the password from an argument, environment variable or pipe; writes a salted scrypt hash to `ADMIN_LOGIN_FILE` (default `var/admin_login.json`, mode 0600). Asks you to type `replace` before overwriting | Not run by any agent. Covered by tests with injected prompts only (see Inspection UI) |
| `pnpm admin` | Start the read-only inspection UI. Refuses to start (one line, exit 1) until the login file exists | Refusal path covered by tests (in process and as a real process that exits before listening). Starting it with a login has not been done by any agent |
| `pnpm clock` | The follow-up engine by itself: one pass a minute (again at once while there is more, at most ten times), one clock per database, into the local outbox. Needs `DATABASE_URL`, connects as the office role, never migrates. Every function ships off (`docs/runbooks/operations.md`, section 12) | Ran 2026-11-25 as a process by `tests/postgres/clock_process.pgtest.ts` on the throwaway PostgreSQL 17 server of this computer: start, second clock, signals, wrong role. Never against a deployed database |
| `pnpm ui:preview` | Render every inspection page as static files in `var/ui_preview/` (open `index.html`), from the demo seed plus seven simulator conversations, with the routes' own render functions: no server, no socket, no login. Two steps: `src/cli/ui_preview_data.ts` builds the data and saves a database snapshot (`var/ui_preview_work/`), `src/cli/ui_preview.ts` renders it (`--out <dir>`, `--snapshot <file>`) | Ran 2026-11-17 in the UI worktree: exit 0, 23 pages; covered by `tests/integration/cli/ui_preview.test.ts` |
| `pnpm brain` | Start the brain HTTP API (needs `BRAIN_API_TOKEN` and a real model key; no inspection login needed). *Since 2026-11-18:* it takes an exclusive lock file, `brain.lock`, in its spool directory before it opens the database or listens, and a second brain on that directory is refused with one line (`docs/runbooks/operations.md`, section 5a; tested in simulation only, never in a container or on Linux) | Ran with only `BRAIN_API_TOKEN` and no model key: one-line refusal about the model provider, exit 1, no stack trace |
| `pnpm chat` | Terminal conversation with a real model. *Since 2026-11-18:* its outage spool is its own directory, `var/spool-chat`; it ignores `SPOOL_DIR` and takes no lock (replay its records with `pnpm spool:replay --dir var/spool-chat`) | Ran without a key only: refuses, exit 1 |
| `pnpm eval:live` | The fixtures' caller scripts against a real model | Ran without a key only: "not run", exit 2 |
| `pnpm contact:delete --contact-id <uuid> [--confirm]` | Remove a contact's personal data (dry run unless `--confirm`). Also prints the number of un-replayed outage-spool records (they are outside the deletion until replayed). Get the id from the inspection UI, `/contacts` | Ran dry run then `--confirm` on a seeded contact id copied from `/contacts` (scratch database): exit 0 both; earlier also a nonexistent id (exit 1) and no arguments (exit 2) |
| `pnpm spool:replay [--dir <path>]` | Import the outage spool into the database, then remove replayed records from the spool file (atomic rewrite, mode 0600; corrupt lines are kept and reported). Run it with the brain stopped, and never run two brain processes on one spool directory (since 2026-11-18 `brain.lock` refuses a second one; `spool:replay` and `retention:purge` do not take or touch the lock). *Updated 2026-11-17 (call path):* a rewrite takes a lock that is broken only for a holder proven dead, appends never wait on it, held files and held tails are read by replay, turns are merged by the id each carries, and a callback task never holds captured digits (`docs/runbooks/operations.md`, section 5). Since wave 2 a call is dated at its record's own time, each `spool_id` is imported once, unfinished pending actions are closed, and a record marked urgent raises the urgent task (`docs/runbooks/operations.md`, section 5) | Ran against an empty spool: exit 0. Compaction is covered by tests only, not run against a real outage spool |
| `pnpm retention:purge [--confirm]` | Always run the dry run first (no `--confirm`): it only prints counts and changes nothing; read them, then re-run with `--confirm`, which cannot be undone. `--confirm` refuses (exit 1, no data changed; pending migrations are applied first unless `DATABASE_MIGRATE=off`) while spool records have not been imported or spool lines are unreadable: run `pnpm spool:replay` first (an unset `SPOOL_DIR` means `var/spool`); a record that can never be imported blocks `--confirm` until a person deals with it; **run the purge with the brain's `SPOOL_DIR`**: nothing checks that it is the directory the brain writes to, and on an empty or missing directory the check passes; the dry run only warns. The erase re-checks activity inside its transaction and never changes a row newer than the cutoff, and a contact that became active is kept and counted; this is verified on single-connection PGlite and by reasoning only, never with real concurrent connections, so running `--confirm` when the line is quiet remains a recommendation (`docs/limitations.md`). Blanks transcript text and call data (summaries, tool calls, pending actions) older than `retention.transcript_days`; erases contacts inactive for `retention.record_days` (no recent call, appointment, record or open work); blanks closed records and call numbers older than `retention.record_days` that belong to no kept contact (with or without a contact of their own); removes imported outage-spool records older than `retention.transcript_days` from `SPOOL_DIR` (default `var/spool`). Open work, a kept contact's records and spool records never imported are kept and counted. *Added 2026-11-17:* it runs under the maintenance database limits (`DATABASE_MAINTENANCE_TIMEOUT_MS`, default 300000), as do `seed`, `contact:delete` and `db:grant-runtime` (`docs/database_roles.md`); a failure prints one line, class and code only. Both periods are placeholders until Q-19. Nothing schedules it or runs it at start-up | Transcript dry run ran on a scratch database: 0 turns, exit 0. The call-data, record and spool purge (O-6) is covered by tests only; `--confirm` not run outside tests |
| `pnpm test:pg` | Run `tests/postgres` (27 `*.pgtest.ts` files on 2026-11-21, real-PostgreSQL proofs, among them: the two-connection booking race, the two-session commit race, the two-session store-once settle, the schema gate read as the runtime role, and the runtime-role grants, checker and trigger shape) against the server at `PG_TEST_ADMIN_URL`, which must be a PostgreSQL 15 or later **superuser** login supplied by Bobby (no agent creates a role or a password). Without it, or when the server is unreachable or older than 15, it prints `test:pg BLOCKED: ...` and exits 3. `pnpm check` never runs it | **On this computer, never run with a server:** 2026-11-13 (again with wave 2) without `PG_TEST_ADMIN_URL`: `test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given.`, exit 3; there is no PostgreSQL server here. **On the second computer, run once and green:** 2026-11-14, a throwaway PostgreSQL 17 cluster (no password, loopback), 46 proofs in 9 files, exit 0, and again after the money and lead merge (D-023; session log `docs/sessions/2026-11-14-resume-wave2-close-full-review.md`). Not re-run at the merged head `177390c`. **On this computer, later on 2026-11-15 (D-045, Bobby's word to install):** `brew install postgresql@17`, a throwaway cluster under the git-ignored `var/pg17` (`initdb --auth=trust`, loopback port 54329, no Unix socket, no password, not a service, stopped after the run), then `PG_TEST_ADMIN_URL=postgres://<os user>@127.0.0.1:54329/postgres pnpm test:pg` at `bf18418`: exit 0, 9 files, 46 tests. *Updated 2026-11-17:* the suite has grown with the database edge, the call caps and the call path; recorded in `docs/status/gate_runs.jsonl` at `587123f` (17 files, 87 proofs), and in the call path lane 19 files and 90 proofs (the coordinator's own run, not a recorded line); *updated 2026-11-18:* the last recorded line was at `0590587`: 26 files, 111 proofs; on 2026-11-21 it is at `da0cbbc`: 27 files, 121 proofs; the "never run" sentences above are true of 2026-11-13 only |
| `pnpm db:grant-runtime --runtime <role> --owner <role> [--office]` | Apply the eight grant statements for a non-owner runtime role (`--office`: the role of `pnpm admin`, which may also write the owner's records), as the owner (`DATABASE_URL` connects as the owner role), in one transaction; it refuses a runtime role that could change or disable the audit-trail protection through ownership, membership or leftover privileges, and rolls back if the role is still unsafe afterwards. It never creates a role or a password. PostgreSQL 15 or later. What the checker refuses and does not check: `docs/database_roles.md` | Logic tested on PGlite only (`tests/integration/cli/db_grant_runtime.test.ts`, `tests/integration/db/runtime_role_check.test.ts`, `runtime_role_bypass.test.ts`, `runtime_role_predefined_owner.test.ts`); its real connection helper has never run against a server and PostgreSQL enforcement is unproven (`pnpm test:pg` BLOCKED) |

## Environment variables

Read from `src/config/env.ts` (one zod schema, `loadEnv`). Empty strings count as unset.
Each command lists the variables it cannot run without (`loadEnv(process.env, { required })`; the option was renamed from `require` by the boundary check's ruling);
the schema stays the single source of names, defaults and validation. A missing or invalid
variable prints one line per problem, `<command>: <NAME> <reason>`, naming the variable and
never its value, and exits 1 with no stack trace. The servers load the environment once at
start, so a changed value needs a restart.

| Command | Required variables |
|---|---|
| `pnpm brain` | `BRAIN_API_TOKEN`, plus the model provider variables (`LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, `LLM_MODEL`). The reply judge is built from the same key; `REPLY_JUDGE_MODEL` is optional. A live call needs both the model client and the judge: without them `/readyz` answers 503 |
| `pnpm admin` | none from the environment; the login file made by `pnpm admin:set-login` must exist |
| `pnpm admin:set-login` | none |
| `db:grant-runtime` | `DATABASE_URL`, connecting as the owner role (plus `--runtime` and `--owner` arguments) |
| `test:pg` | `PG_TEST_ADMIN_URL` (unset means BLOCKED, exit 3) |
| `seed`, `contact:delete`, `spool:replay`, `retention:purge`, `db:migrate`, `sim` | none |
| `chat`, `eval:live` | the model provider variables (read by the live model resolver) |
| `voice:loop` | `BRAIN_API_TOKEN` (the token of the brain it is pointed at; read directly by `src/cli/voice_loop.ts`, not through `loadEnv`; unset means BLOCKED, exit 3) |

| Name | Required? | Default | Purpose |
|---|---|---|---|
| `BRAIN_API_TOKEN` | `pnpm brain` (at least 16 characters) and `pnpm voice:loop` (the same value, sent to the brain it is pointed at) | none | Bearer token the brain API requires |
| `ADMIN_LOGIN_FILE` | No | `var/admin_login.json` | Path of the inspection login file (salted hash, mode 0600), read by `pnpm admin` and written by `pnpm admin:set-login`. `var/` is git-ignored, and so is any file named `admin_login.json` |
| `JOB_PHOTO_DIR` | No | `var/job_photos` | Folder of the job photos (mode 0700), served only behind the inspection login |
| `ADMIN_BUSINESS_CONFIG` | No | `config/business/business.yaml` | Business facts the inspection pages use; the test drive sets its fictional file |
| `DATABASE_URL` | No | unset | Postgres connection string. When unset, PGlite on disk is used |
| `ADMIN_HOST` | No | `127.0.0.1` | Bind address of the inspection UI |
| `ADMIN_PORT` | No | `4301` | Port of the inspection UI |
| `BRAIN_HOST` | No | `127.0.0.1` | Bind address of the brain API |
| `BRAIN_PORT` | No | `4300` | Port of the brain API |
| `LLM_PROVIDER` | No | `scripted` | `scripted` or `anthropic`. `scripted` is for tests and the simulator only; `brain`, `chat` and `eval:live` refuse it |
| `ANTHROPIC_API_KEY` | Only when `LLM_PROVIDER=anthropic` | none | Model provider key |
| `LLM_MODEL` | Needed by the live model resolver when the provider is `anthropic` (the schema marks it optional) | none | Model name. This repository does not choose one |
| `LLM_TIMEOUT_MS` | No | `8000` | Per-model-call timeout in milliseconds |
| `REPLY_JUDGE_MODEL` | No | none; the reply judge uses `LLM_MODEL` when this is unset, and `LLM_MODEL` is required when `LLM_PROVIDER=anthropic` and this is unset | Name of the model that judges whether a caller's reply to a read-back agreed (`src/adapters/reply_judge/factory.ts`). This repository does not choose one |
| `REPLY_JUDGE_TIMEOUT_MS` | No | `1500` | Timeout in milliseconds of one reply-judge request (one request, no retries); on a timeout the caller is sent to the keypad (`src/config/env.ts`) |
| `LLM_EFFORT` | No | `low` | Reasoning effort of the conversation model, set per model from the capability table in `src/adapters/llm/anthropic_models.ts`. Checked against the model's range at configuration load; `xhigh` or `max` needs a longer `LLM_TIMEOUT_MS` or is refused. Never run against the real API |
| `REPLY_JUDGE_EFFORT` | No | `low` | The same for the reply judge |
| `LLM_REFUSAL_FALLBACKS` | No | on | `on` or `off`: whether a refused request may be served by the fallback models of the chain (Opus and Sonnet only) |
| `DATABASE_CONNECT_TIMEOUT_MS` | No | `2000` | Time allowed to get a connection; otherwise the outage path. The `DATABASE_*_MS` settings are plain digits in milliseconds; names, ranges and meanings: `docs/database_roles.md` |
| `DATABASE_STATEMENT_TIMEOUT_MS` | No | `3000` | Server-side statement timeout of each statement a caller can be waiting on |
| `DATABASE_LOCK_TIMEOUT_MS` | No | `1000` | Server-side lock timeout; must be below the statement timeout, so a set-up that sets only a statement timeout at or below 1,000 ms refuses to start |
| `DATABASE_READ_DEADLINE_MS` | No | `4000` | Client-side deadline; a statement with no answer by then has its connection destroyed |
| `DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS` | No | `5000` | A transaction left idle this long is ended by the server |
| `DATABASE_MAINTENANCE_TIMEOUT_MS` | No | `300000` | Statement timeout of the start-up migration's session and of the offline commands |
| `LOG_LEVEL` | No | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` |
| `NODE_ENV` | No | `development` | `development`, `test`, `production`. `seed` refuses `production` |

Four variables are read directly from `process.env` by the CLIs and are not in the zod
schema: `PGLITE_DATA_DIR` (PGlite directory; unset or empty means `var/pglite`, resolved by
`resolveDataDir` in `src/cli/open_database.ts` for every command), `SPOOL_DIR` (outage
spool directory, default `var/spool`; read by `brain`, `contact:delete` and `retention:purge`, while
`spool:replay` takes `--dir` and defaults to `var/spool`; `chat` ignores it and writes `var/spool-chat`, since 2026-11-18), `DATABASE_MIGRATE` and
`PG_TEST_ADMIN_URL`:

| Name | Default | Purpose |
|---|---|---|
| `DATABASE_MIGRATE` | unset, which means `auto` | `auto` (or unset or empty) applies pending migrations when `brain`, `admin`, `seed`, `spool:replay`, `contact:delete` and `retention:purge` open the database; `off` skips that, for a runtime role that has no `CREATE` (`docs/database_roles.md`); with `off` each of those commands refuses a database whose tables or columns are behind the code, with one line telling you to run `pnpm db:migrate` as the owner. Since wave 2 that check covers tables, columns and enum labels (not constraints, indexes or triggers); a runtime role without privileges on a table sees it as missing and gets the same line although the cure is re-running `pnpm db:grant-runtime`; with the database down at start the command does not start, and the driver's error names host and port. `chat` always migrates its own on-disk PGlite and ignores this variable, and `sim` uses a fresh in-memory database (`src/cli/chat.ts`, `src/simulator/runner.ts`). Any other value is a one-line error naming the variable. `pnpm db:migrate` always migrates, whatever this says (`src/cli/open_database.ts`) |
| `PG_TEST_ADMIN_URL` | unset | Connection string of a PostgreSQL 15 or later superuser login that Bobby supplies (no agent creates a role or a password), used only by `pnpm test:pg`. Unset means BLOCKED (exit 3). The URL is never printed |

`BRAIN_HOST` and `BRAIN_PORT` are in the schema and `brain_server.ts` passes them to
`listen`. `.env.example` exists in the repository root and **lags the schema** (read on 2026-11-15):
it lists `ADMIN_PASSWORD` as required although that variable is no longer read, calls
`BRAIN_API_TOKEN` required for everything, and lacks `ADMIN_LOGIN_FILE`, `BRAIN_HOST`, `BRAIN_PORT`,
`REPLY_JUDGE_MODEL`, `REPLY_JUDGE_TIMEOUT_MS` and the four names read straight from `process.env`.
Fixing that file is open (`docs/limitations.md`, L-11). *Note for Bobby, 2026-11-17 (no agent may open or edit that file, so it was not read again):* the code now also reads `LLM_EFFORT`, `REPLY_JUDGE_EFFORT`, `LLM_REFUSAL_FALLBACKS` and the six `DATABASE_*_MS` settings (`DATABASE_CONNECT_TIMEOUT_MS`, `DATABASE_STATEMENT_TIMEOUT_MS`, `DATABASE_LOCK_TIMEOUT_MS`, `DATABASE_READ_DEADLINE_MS`, `DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS`, `DATABASE_MAINTENANCE_TIMEOUT_MS`); the file, as read on 2026-11-15, cannot list them. Treat `src/config/env.ts` and the tables above
as authoritative.

Never put real values in a file that is committed; `.env` and `.env.*` are git-ignored.

## Business facts

`config/business/business.yaml` is the only way business facts reach the receptionist. It
ships with every fact unset; an unset fact is reported to the model as `{status:"unknown"}`
and the receptionist says someone will follow up. It is validated by a strict schema in
`src/config/business.ts`: unknown keys, bad times, negative cents and bad time zones are
rejected with the offending path. Fill in a value only with an answer the client gave. The
sections, what each controls and the matching question ids are in
`config/business/README.md`. Open questions for the client, and the safe default used
until each is answered, are in `docs/decisions/open_questions.md`. Product prices and stock
live in the database, not in this file.

## Run a simulated call

```sh
pnpm sim tests/e2e/fixtures/happy_construction_lead.yaml
```

A fixture is one scripted call: caller lines, the scripted model's responses, and expected
end state. It runs the real session, guards, tools, services and an in-memory PGlite
database with a manual clock; only the model is scripted. The output (observed run, exit 0):

- the transcript, one line per sentence, with `assistant`, `caller` and `action` rows
  (the greeting is built by code and starts with the AI disclosure);
- a `records:` line: end reason, contact id, counts of leads, appointments, tasks and
  product requests, and `urgent=true` or `urgent=false`;
- `PASS` or `FAIL` followed by each failed expectation;
- `fixtures: N passed, M failed`, then four distributions (`llm_ttft_ms`, `first_sentence_ms`,
  `tool_ms` and `total_ms`; each n, min, p50, p95, max).

Read the numbers carefully. They measure our code only: session logic, guard, tools and
database, with a scripted model. They include no speech recognition, no speech synthesis,
no network and no real model latency, so they say nothing about how long a caller waits.
The simulator prints this note itself. Fixture format and how to add one:
`tests/e2e/README.md`.

## Inspection UI

`pnpm admin` serves pages (mostly reading; *since 2026-11-24* twelve write routes for the owner's own forms, each behind the login and same-site only; see FL-74 in `docs/limitations.md`): overview, `/calls` and `/calls/:id` (transcript,
consent, audit events, and the linked contact id), `/contacts` (name, masked phone and
email, verified flags, `seeded` and `deleted` labels, and the contact id in a monospace
cell you can select and copy) and `/contacts/:id` (details, job sites, and that contact's
calls, leads, appointments and tasks), `/leads`, `/appointments`, `/tasks`, `/products`, `/offers`, plus
`/healthz` and `/readyz`. *Since 2026-11-24* it also serves the pages of the owner's day, the follow-ups, the resale desk and the back office (`/assistant`, `/unanswered`, `/functions`, `/follow-ups`, `/resale`, `/money`, `/estimates`, `/jobs`, `/invoices`, `/suppliers`, `/price-book`); `/assistant/open` redirects to the owner server.

```sh
pnpm admin:set-login   # Bobby, once, in a terminal: choose the user name and password
pnpm admin
```

**Only Bobby creates the login** (invariant 12 in `CLAUDE.md`). `pnpm admin:set-login` is
interactive and refuses to run without a terminal; the password is typed twice with no echo
and is stored only as a salted scrypt hash (N=2^15, r=8, p=1, 32-byte key) in the login file.
Rules, checked by code: user name 3-64 characters from `A-Z a-z 0-9 . _ -`; password at
least 12 characters, not equal to the user name, not one character repeated. Running the
command again rotates the login (it asks you to type `replace` first). `pnpm admin` reads
the file at start, so restart it after a change, and refuses to start without a valid,
owner-only (0600) file.

**Migration note: `ADMIN_PASSWORD` is no longer read.** Setting it does nothing, and the
user name is no longer fixed to `admin`.

It binds to `127.0.0.1:4301` unless `ADMIN_HOST` / `ADMIN_PORT` say otherwise. Every route,
including `/healthz` and unknown paths, needs HTTP Basic credentials: both the user name and
the password must match the stored login. After 10 failed attempts from one address in
5 minutes the UI answers 429 (`src/http/admin/auth.ts`); verifications still in flight count
toward that limit, and a successful check is never cached. Rows created by `pnpm seed` or a
simulator carry `seeded` and `simulated` badges. SIGTERM to the node process shuts it down
cleanly (logged `admin_shutdown`, exit).

**What has and has not been checked.** No agent has run `pnpm admin:set-login` or created a
login file outside a test's temporary directory, and no real-socket check of the new login
flow has been made: that is Bobby's step. What exists is in-process evidence only: tests that
use Fastify `inject` against a login record built in memory from fixture strings (unit tests
for the store, the setup logic driven by injected prompts, and the server's refusal to start).
The earlier `curl` observations in this document were made with the retired
`ADMIN_PASSWORD` mechanism and no longer describe the login.
It reads the same database as the other commands, so run it after `pnpm db:setup`.

**Look and the preview.** Since 2026-11-17 the pages follow one dark design system
(`src/http/admin/styles/`): glass panels on a dark page, mint for what the system did or what
is complete or verified, copper for what waits for a person, red only for urgent or failed,
and every status pill carries its own text (`src/http/admin/tone.ts`). Tables size their
columns by content and merge related columns into two-line cells; at phone width each row
becomes a labelled card; the call page shows the transcript as a thread beside its facts.
There is still no script, font file, image or external request: one inline stylesheet and
inline SVG icons, under the unchanged Content-Security-Policy. Display changes from before:
stored labels show with spaces instead of underscores (`estimate scheduled`), and transcript
metrics show as small chips beneath each turn. Timing metrics are displayed rounded to two
decimals (whole numbers as stored); the stored values are unchanged.

`pnpm ui:preview` renders every page as static files in `var/ui_preview/` (open
`index.html`) from the demo seed plus seven simulator conversations, with the routes' own
render functions and no server, socket or login. The layer it shows is "rendered from seeded
and simulated data on this computer". It does not show the real server behind its login in a
browser: that walk is Bobby's. The render step refuses a snapshot the data step did not mark
as its own, a file that is not a snapshot, an output folder it did not write (it keeps a
`.ui-preview` list of its own files and replaces only those) and any symbolic link, and it
writes the pages 0600 into a 0700 folder. These checks guard against a mistake, such as
pointing `--snapshot` at a copy of a real database; they do not guard against someone with
access to the files.

## Brain API

The seam where a voice transport meets the receptionist. Source: `src/http/brain/app.ts`
and `schemas.ts`. Start it with `pnpm brain`; it refuses to start without a real model
(`LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, `LLM_MODEL`). It has never been started
with a model in this repository.

| Route | Auth | Body | Response |
|---|---|---|---|
| `POST /v1/calls` | Bearer | `{provider, provider_call_id, from_e164?, to_e164?}` | NDJSON: `{"type":"call","call_id":...}` then greeting events. Repeating the same provider and call id returns `{"type":"call",...,"resumed":true}` |
| `POST /v1/calls/:id/input` | Bearer | `{"kind":"speech","text":...,"confidence"?:0..1}`, `{"kind":"dtmf","digits":"123#"}` or `{"kind":"silence"}`; each may also carry `"spoken": {turn_id, text, was_interrupted}`, the previous turn's report, applied first | NDJSON of output events; if the carried report is refused, the first line is `{"type":"spoken_report_refused","code":...}` and the input still runs. If the turn fails after output began, the stream ends with `{"type":"error","code":"internal_error"}`; if it fails before any event, the route answers HTTP 500 `{"code":"internal_error"}` |
| `POST /v1/calls/:id/spoken` | Bearer | `{turn_id, text, was_interrupted}`: what the caller really heard; `text` must be a word-prefix of what the brain emitted for that turn, and a later report may only cover fewer words. Required after every assistant turn: nothing commits by voice or keypad until a read-back is reported heard in full. Send it before the next input, or carry it in the next input | 204; 404 `turn_not_found`, 422 `spoken_not_a_prefix`, 422 `spoken_not_shorter` |
| `POST /v1/calls/:id/transfer-result` | Bearer | `{"result":"connected"\|"failed"}` | NDJSON of output events |
| `POST /v1/calls/:id/end` | Bearer | `{"reason": <end reason>}` | JSON call summary; repeating it is safe |
| `GET /healthz` | none | | `{"status":"ok"}` |
| `GET /readyz` | Bearer | | 200 `{"status":"ready","database":"ok","llm_configured":true}`, or 503 when the database is unavailable or the model client or reply judge is missing (`database` and `llm_configured` say which) |

End reasons: `caller_hangup`, `assistant_hangup`, `transferred`, `voicemail`,
`limit_reached`, `provider_failure`, `internal_failure`. `:id` must be a UUID. Bodies are
limited to 64 KiB, speech text to 2000 characters, DTMF to 32 characters of `0-9*#`; unknown
body keys are rejected with 400 naming the field path and issue code, never the value.
Output events are one JSON object per line: `say` (`turn_id`, `text`, one guarded sentence),
`action` (`transfer` with `target_e164`, `hangup`, `voicemail`, `collect_dtmf`), and
`turn_end` (`turn_id`, per-turn timings); a stream can also start with `spoken_report_refused` and end
with `error` (see the input row). The response is flushed as events are produced.
Repeated failed bearer attempts from one address are rate limited (429). Live sessions are
held in memory of the one brain process: a restart loses them, and two brain processes
behind one transport are not supported (`src/http/brain/live_calls.ts`; since 2026-11-18 a second brain on the same spool directory is also refused at start by `brain.lock`, which does not look at the database). *Added 2026-11-17 (the end of a
call; tested in simulation only):* after `/end` returns, input for that call is answered 202 with the
code `call_ended` (screened and kept, never spoken) for a grace period (60,000 ms by default; the
optional `late_input_grace_ms` of the brain app's `limits`, which no environment variable or business
setting sets), then 410 with the same code; an unknown call id is 404. `/end` takes no lock and
answers 200 even when the spool write failed (the brain keeps the capture and retries it).

Illustrative example (not run here, because no model key exists; the shapes come from the
source):

```sh
curl -sN -X POST http://127.0.0.1:4300/v1/calls \
  -H "Authorization: Bearer $BRAIN_API_TOKEN" -H 'content-type: application/json' \
  -d '{"provider":"example","provider_call_id":"call-001","from_e164":"+14165550101"}'
# {"type":"call","call_id":"<uuid>"}
# {"type":"say","turn_id":"...","text":"You're speaking with an automated AI assistant."}
# ...

curl -sN -X POST "http://127.0.0.1:4300/v1/calls/$CALL_ID/input" \
  -H "Authorization: Bearer $BRAIN_API_TOKEN" -H 'content-type: application/json' \
  -d '{"kind":"speech","text":"I need a deck built this spring","confidence":0.92}'

curl -s -X POST "http://127.0.0.1:4300/v1/calls/$CALL_ID/end" \
  -H "Authorization: Bearer $BRAIN_API_TOKEN" -H 'content-type: application/json' \
  -d '{"reason":"caller_hangup"}'
```

## Talking to it with a real model

`pnpm chat` is a terminal conversation using the real model client. It needs
`LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY` and `LLM_MODEL` in the environment. It always
uses the on-disk PGlite database (`PGLITE_DATA_DIR`, default `var/pglite`) and ignores
`DATABASE_URL`, so it cannot write to a real Postgres. Its calls are marked simulated.
Commands inside the chat: `/dtmf <digits>`, `/silence`, `/interrupt <words heard>`,
`/transfer connected|failed`, `/end`; plain text is caller speech. It prints per-turn
latency that includes real model time but no speech time.

This has never been run in this repository. Without a key it prints
`chat: not run: no model provider configured. Missing: LLM_PROVIDER (unset or "scripted"; a
real provider is required: anthropic).` and exits 1 (observed). `pnpm eval:live` runs the
fixtures' caller scripts against the real model and spends real tokens; its pass criteria
are end reason, records, audit events, spool records and the exclusion checks, while
wording and model-call counts are informational. Without a key it prints "not run" and
exits 2 (observed).

## Tests

| Layer | Where | What |
|---|---|---|
| Unit | `tests/unit/` | Domain rules: contact, scheduling, pricing, lead, confirmation, safety, config, adapters, receptionist, simulator |
| Contract | `tests/contract/llm/`, `tests/contract/reply_judge/` | The model adapter and the reply judge adapter against simulated provider failures (a local fake provider; never a real one) |
| Regression | `tests/regression/` | Held-out and reviewer-found cases (card numbers, contact takeover, injection, floor probing, attribution window) |
| Integration | `tests/integration/` | Services, tools, HTTP apps and CLIs against a real (PGlite) database |
| End to end | `tests/e2e/` | Conversation fixtures through session, tools and database with a scripted model |
| Security | `tests/security/` | Public tool scope, import boundaries |
| Real PostgreSQL | `tests/postgres/` (`*.pgtest.ts`) | Booking race on two connections, the commit race, settle-once, the schema gate as the runtime role, and the runtime-role grants, checker and trigger shape, and since 2026-11-17 the database edge, call caps, spool replay and end-of-call races; run only by `pnpm test:pg`, not by `pnpm check`. Run green on the second computer's PostgreSQL 17 cluster on 2026-11-14 (D-023) and on this computer's on 2026-11-15 (D-045; 46 proofs in 9 files); latest recorded: 27 files, 121 proofs at `da0cbbc` (2026-11-21) |
| Live evaluation | `pnpm eval:live` | Same fixtures with a real model; never run |

To add a fixture, create `tests/e2e/fixtures/<name>.yaml` where the file name equals
`name`, following `tests/e2e/README.md` (script steps, scripted model steps, scripted reply-judge
steps under `reply_judge`, expectations; every model step must be used). It is picked up automatically by `fixtures.test.ts` and by
`pnpm sim:all`. A file ending `.failing.yaml.txt` is parked and not run. Test helpers are in
`tests/support/` (`narrow.ts` for assertions that fail before they narrow, `until.ts` for waiting on a
condition rather than a duration). A committed `.only` fails the run (`allowOnly: false` in both vitest
configs) and the 2026-11-14 test pass removed wall-clock bounds from the suite (commits `56b5aff`,
`53a820b`, `4be8585`); that is a convention, not something the gate proves.

## Project layout

```text
src/domain/       pure rules, no I/O (contact, scheduling, pricing, lead, safety, confirmation)
src/db/           schema, SQL migrations, PGlite/Postgres client, migrate CLI
src/services/     transactional use cases (intake, lead_status, tasks, booking, catalog, negotiation, calls, pending actions and their commit and settle, spend caps, audit, retention, spool replay, inspection; owner/ holds policy activation)
src/tools/        typed tool registry; public/ is all the receptionist can see (18 tools, each with a harm tier); owner/ is the owner agent's
src/receptionist/ call session, dialogue loop, prompt, confirmation flow, reply check, keypad flow, look-ahead, spoken reports, fallback modes
src/adapters/     ports and implementations: clock, ids, llm, logging, messaging (disabled), reply_judge, spool
src/http/         brain/ (public API), admin/ (inspection UI), shared/
src/config/       env and business-config loaders
src/simulator/    fixture schema and runner
src/cli/          the command entry points
config/business/  what the receptionist may say
references/       stable references (for example the emergency lexicon)
tests/            see Tests
docs/             architecture, threat model, decisions, runbooks
```

Import rules, enforced by `pnpm boundaries` (`scripts/check_import_boundaries.ts`, an entry point
over the files in `scripts/import_boundaries/`). The check reads every file twice: with the parser
that runs the code (the esbuild that `tsx` depends on, found in `tsx`'s own dependency tree and
checked against the lockfile; the check stops if it cannot load it) and with its own lexer. The
rules table (`scripts/import_boundaries/rules.ts`, each rule with an id) applies to the union of what
the two readers find. In short: `domain` imports only `domain` and a short package allow-list
[domain-pure]; `services`, `tools`, `http/admin`, `http/brain` and `http/shared` each import only
the layers named in their rule; every folder may import only the packages its row of the package
allow-list names, and vendor SDKs only under `adapters/` [package-not-allowed,
vendor-sdk-only-in-adapters]; no development dependency except a type-only import; only `src/cli/eval_callers.ts` imports `src/evals`. For the two worlds, nothing
reachable from `receptionist`, `tools/public`, `http/brain` or `simulator` may reach `tools/owner`,
`owner`, `services/owner` or `http/admin`, and no file's import closure may hold both a public file
and an owner file [no-owner-from-public, one-world-per-closure]. Words that load code without an
import (`eval`, `Function`, `createRequire` and the rest of one table) are refused inside the
public closure, and under `src/` only TypeScript (`.ts`) modules are allowed. The few named
exceptions are in the rules table and pinned by a test. The full list of rules, with their ids, is
in `docs/architecture.md`. A static check cannot see a name assembled at run time or a changed
install: that limit is stated in `docs/limitations.md` (SEC-8 and the section "2026-11-17"), and
the run-time half is in the call session and the brain app, which accept only a genuine registry
whose scope is `public`. `src/tools/owner` and `src/owner` exist since 2026-11-24 (the owner agent, phase 3). `docs/architecture.md` describes a `VoiceTransport` seam under adapters; no such file
exists yet. If the check refuses a change: `docs/runbooks/operations.md`, section 9a.

## Rules a contributor must not break

From `CLAUDE.md` (read it in full; items 4 and 10 are shortened or extended here, and the file wins):

1. The public receptionist and the owner endpoint stay separate: no import from
   `src/tools/owner/` or `src/owner/` in public code.
2. Business facts come from `config/business/` and the database; unconfigured means unknown.
3. Model output is untrusted. Writes go through typed, schema-validated, permission-checked
   tools; consequential details commit only after read-back and a later caller confirmation.
4. Money is decided only in `src/domain/pricing/`, in integer minor units with a currency, within
   one money limit (D-026). The authority to commit a confirmed action is decided only in
   `src/domain/confirmation/` (`can_confirm.ts`); `CLAUDE.md` invariant 4 names only the pricing
   module. Negotiation is off without an owner-approved active policy.
5. Vendors are reached only through `src/adapters/`.
6. No secrets, and no card numbers, in git, logs, prompts or transcripts.
7. Fail closed and never lose the lead: provider outages end in a controlled fallback.
8. Nothing leaves this machine without Bobby's explicit word: no deploy, push, paid
   account, DNS or phone-number change, real call or real customer message.
9. Claim only the layer observed (implemented, simulated, staging, production).
10. The implementer does not verify their own work. Time is UTC internally.

## Decisions and open questions

- `docs/decisions/0001-voice-stack.md`: the voice architecture decision and bake-off protocol.
- `docs/decisions/open_questions.md`: what the client still has to answer (Q-01 to Q-62; Q-34 to Q-41 are the 30 automation functions, Q-42 to Q-50 were raised in the session logs, Q-51 to Q-62 in the 2026-11-24 lane logs).
- `docs/superpowers/specs/2026-11-12-receptionist-core.md`: Phase 1 spec, requirements R-01
  to R-22, with its dated Supersessions.
- `docs/plan_errata.md`: deviations from the plan.
- `docs/superpowers/plans/`: the K1 kernel plans (index `2026-11-13-k1-kernel-index.md`; waves 1 and 2 as
  `2026-11-13-k1-w1-uncontested-fixes.md` and `2026-11-13-k1-w2-protocol.md`) and the approved revision
  `2026-11-13-k1-proof-first-revision.md` (decision D-032: close wave 2, make the documents true, then a
  proof track before wave 3). The second computer's D-022 overrides the first half: wave 2 stayed open until
  tasks 13c and 15 were implemented, reviewed and gate-green, and was closed on 2026-11-18 (D-070). `docs/superpowers/plans/2026-11-14-automation-functions-plan.md`
  places the 30 small-business automations in the roadmap (D-029). Its findings and rulings are in
  `knowledge/decisions.md` (D-022 to D-043; the 2026-11-15 heading lists six overlapping pairs) and
  `stages/07_review/output/2026-11-14-*.md`.
- `docs/database_roles.md` (the non-owner runtime role, the privilege checker and what it does not check),
  `docs/agentic_recipe.md` (how agents are run here), `docs/sessions/` (session logs) and the kernel design
  `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md` with the capability catalogue
  `docs/superpowers/specs/2026-11-13-receptionist-capability-catalogue.md`.
- `docs/architecture.md`, `docs/threat_model.md`: design and threats.
- `docs/limitations.md`: the dated record of what is working and what is not.
- `docs/runbooks/operations.md`, `docs/runbooks/staging_call.md`: operating procedures and
  the unexecuted staging plan. `docs/runbooks/voice_loop.md`: the text robot caller and latency
  harness, what it proves and what it does not.

## Known findings from writing this document

- `pnpm sim -- <fixture>` fails because pnpm forwards `--` (see Bootstrap).
- Fixed since the first version of this document: `pnpm brain` demanded the old admin password variable,
  `pnpm admin` demanded `BRAIN_API_TOKEN`, and a missing variable ended in an `EnvError`
  stack trace (see Environment variables); `pnpm seed` crashed after a seeded contact was
  deleted; `db:migrate` treated an empty `PGLITE_DATA_DIR` differently from the other
  commands.
