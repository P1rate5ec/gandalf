# Operations runbook

Procedures that exist in code today, for the local setup only (PGlite on disk, or a
Postgres reached through `DATABASE_URL`). Nothing here has run against a deployed system or a
real model provider: there are none. No operator command has run against a real PostgreSQL server on this
computer (there is none here); on the second computer only the test harness of `pnpm test:pg` ran against
one (PostgreSQL 17, 2026-11-14, D-023). *Updated 2026-11-17:* the outage path and the end of a call
were rebuilt and merged (`b8ac220`); they are tested in simulation on this computer (the embedded
database, and a local PostgreSQL 17 cluster for the proofs) and **no part of them has been run
outside tests**: no real call, no real outage, no deployed database. *Updated 2026-11-18:* wave 2 is
called closed (D-070): the line-owner move (HR-1), the model edge's sweep and the brain's start-up lock
(`brain.lock`, section 5a) were merged, tested in simulation on this computer only; nothing was run on
Linux or in a container (`docs/limitations.md`, "2026-11-18: wave 2 closed"). Commands marked
"observed" were executed against a throwaway local database while this was written; the
rest are derived from the source and say so.

Conventions: run commands from the repository root. The local database is `var/pglite`
(git-ignored) unless `PGLITE_DATA_DIR` or `DATABASE_URL` says otherwise. The outage spool
is `var/spool` unless `SPOOL_DIR` says otherwise (`brain`, `contact:delete` and `retention:purge` read `SPOOL_DIR`;
`spool:replay` takes `--dir`; *since 2026-11-18* `chat` does not read it: it writes `var/spool-chat`, step 16 of section 5). An empty `PGLITE_DATA_DIR` counts as unset for every command.
A missing required variable prints one line naming it and exits 1 (no stack trace); which
command needs which variable is in the README environment section.

## 1. Migrate the database

1. Run `pnpm db:migrate` (identical to `pnpm db:setup`). With `DATABASE_URL` unset it
   migrates PGlite; with it set it migrates that Postgres. Observed (PGlite): prints
   `migrations applied (pglite)`, exit 0.
2. Migrations are SQL files in `src/db/migrations/`. A schema change is made by editing
   `src/db/schema.ts` and running `pnpm db:generate` (not run here), then reviewing the
   generated SQL; hand-written constraints and triggers live in the same folder.
3. By default every server and CLI (`admin`, `brain`, `seed`, `contact:delete`, `spool:replay`,
   `retention:purge`) also migrates on start (`openDatabase` in `src/cli/open_database.ts`).
   With `DATABASE_MIGRATE=off` they skip it (for a non-owner runtime role, which has no
   `CREATE`; see `docs/database_roles.md`) but refuse to start on a database whose tables or
   columns are behind the code, printing one line that says to run `pnpm db:migrate` as the owner
   (`src/db/schema_check.ts`; tables, columns and enum labels, not constraints, indexes or triggers; a role without privileges on a table gets
   the same line, and then the cure is `pnpm db:grant-runtime`; *since 2026-11-18 (HR-2, closed)* the
   line names what is missing, step 7 of section 5a); any value other than `auto` or `off` stops the command
   with one line. `db:migrate` always migrates, whatever `DATABASE_MIGRATE` says, so run it as the
   owner role. `chat` always migrates its own on-disk PGlite.
4. There is no documented rollback of a migration in this repository. Take a copy of the
   database before migrating anything that matters (see section 9: no backup procedure
   exists yet).

### Migrations 0004 and 0005 (wave 2, `k1/kernel`)

Both were run on PGlite (tests, and a probe by the reviewer: a database at 0004 with rows
applied 0005 with every row byte-identical). On a real PostgreSQL server they were applied only by the
`pnpm test:pg` harness on the second computer (2026-11-14, PostgreSQL 17), which migrates a fresh empty
database as the owner (`tests/postgres/support.ts`, `createScratchPg`); never to a database holding data,
never with a brain running. What follows about locks and ordering on PostgreSQL is from its documented
rules, not observed.

1. **One brain process per database.** Stop the brain first. The brain assumes it is the only one:
   at start-up and on every sweep it closes the pending read-backs of open calls it does not hold
   (`src/http/brain/app.ts`, header comment and `closeOrphans`), so a second brain on the same
   database would void the first one's read-backs (`docs/limitations.md`, wave 2).
2. **Order.** Stop the brain; take a copy of the database (section 9: no backup procedure exists,
   so the copy is yours to make); run `pnpm db:migrate` as the owner role; start the new code. With
   `DATABASE_MIGRATE=off` the new code refuses a database whose tables, columns or enum labels are
   behind it, including one that has only missed 0004.
3. **0004** (`0004_pending_action_statuses.sql`) renames the enum label `cancelled` to `declined`
   in place and adds the label `failed`. An old brain left running against a migrated database
   fails every keypad "2" decline, because the old code writes `cancelled`, which no longer exists.
   Rolling back past 0004 needs a forward migration (an enum label cannot be removed). A later
   migration that uses `failed` in the same run as 0004 would fail with `55P04` (unsafe use of a new
   enum value inside one transaction) because the migrator applies all pending files in one
   transaction; by PostgreSQL's rule, not observed.
4. **0005** (`0005_call_cap_index_and_always_triggers.sql`) builds two indexes on `calls` (not
   `CONCURRENTLY`) and makes the four append-only triggers `ENABLE ALWAYS`. In principle it holds a
   `SHARE` lock on `calls` (reads go on; call inserts and updates wait) and a `SHARE ROW EXCLUSIVE`
   lock on `audit_events` and `negotiation_events` (audit and negotiation inserts wait) until the
   migrator's single transaction commits; with the brain running, a lock-order deadlock is possible.
   Migrate with the brain stopped. Run `pnpm db:migrate` before `pnpm db:grant-runtime`
   (`docs/database_roles.md`, "Using the owner"). `CREATE OR REPLACE TRIGGER` resets an `ALWAYS`
   trigger to plain enabled; after any such change re-run the checker.

### Migration 0006 (the call path, merged 2026-11-17 as `b8ac220`)

`0006_contact_phone_raw_verified_at.sql` is one statement, generated by `pnpm db:generate` from
`src/db/schema.ts`: `ALTER TABLE "contacts" ADD COLUMN "phone_raw_verified_at" timestamp with
time zone;`. It is additive and nullable with no default, so existing rows are not rewritten and
keep a null marker.

1. **Apply it before starting a brain built from this code.** Stop the brain, take your own copy of
   the database (section 9: no backup procedure exists), run `pnpm db:migrate` as the owner role,
   then start the new code. Code from this branch reads and writes the column when it saves a captured
   phone. With `DATABASE_MIGRATE` unset (`auto`) every command also migrates when it starts
   (section 1, step 3), but apply it deliberately, with the brain stopped.
2. With `DATABASE_MIGRATE=off`, a start of any command from this branch against a database that
   has not applied `0006` is refused (the schema gate reports the missing column before it and
   nothing after it); *since 2026-11-18 (HR-2, closed)* the message names the column
   (`contacts.phone_raw_verified_at`; see the line's shape in section 5a, step 7). The cure is `pnpm
   db:migrate` as the owner. There is no rollback procedure.
3. Consequence: a raw phone number confirmed by a caller before this migration counts as
   unconfirmed afterwards (the marker did not exist then), so an unverified save may replace it
   and it is withdrawn if its digits later prove part of a card. No backfill is possible. A
   confirmed E.164 number keeps its protection (`phone_verified_at`, unchanged). No deployment
   exists, so no real record is affected today.
4. No grant change is needed (`docs/database_roles.md`, "Using the owner").
5. What was run: tests on the embedded database (`pnpm db:migrate` on an empty directory, twice; a
   probe at 0005 holding contacts applied 0006 with every existing column unchanged), and by the
   security reviewer on a local PostgreSQL 17 cluster: applied to a database at 0005 holding
   contacts and to an empty one, twice each, rows kept and marker null; the runtime role reads and
   writes the column. Never applied to a database that holds real data, and never with a brain
   running.

Every command, including `db:migrate`, resolves the PGlite directory through one helper
(`resolveDataDir` in `src/cli/open_database.ts`): unset and empty both mean `var/pglite`.
Observed: `PGLITE_DATA_DIR= pnpm db:migrate` exits 0 and creates `var/pglite`.

## 2. Seed demo data, and tell seeded rows apart

1. Run `pnpm seed`. Observed: inserts 3 contacts, 1 call, 1 lead, 1 appointment, 2 tasks,
   3 products, exit 0. Running it again prints "demo data already present; nothing
   changed", exit 0.
2. It refuses (exit 1) when `NODE_ENV=production`, and when the database already holds
   non-seeded contacts unless you pass `--force-demo`. An unknown flag exits 2.
3. Seeded rows have `is_seeded = true` in the database. In the inspection UI they carry a
   `seeded` badge. Seeded contacts are named "Demo Caller One/Two/Three" with numbers
   `+12025550101` to `+12025550103`; the seeded call uses provider `demo`. Simulator and
   chat calls carry a `simulated` badge (`is_simulated`).
4. Seeding is idempotent after `contact:delete` too. Decision: any seeded contact, including one
   whose data was blanked, counts as "already seeded", so nothing is inserted and a deleted
   demo contact is never re-created or refilled (that would put personal data back into a
   deliberately deleted row). Observed: seed, delete one seeded contact with `--confirm`,
   seed again: exit 0, "demo data already present; nothing changed. 1 deleted demo
   contact(s) stay deleted." To get the full demo set back, start over (step 5).
5. To start over locally, stop every process using the database, delete the database
   directory (`var/pglite`), and run `pnpm db:setup` again. That destroys all local data.

## 3. Inspect a call

1. Make sure the login exists (section 3a), then start the UI: `pnpm admin`. It refuses to
   start without the login file. It listens on `127.0.0.1:4301` (`ADMIN_PORT` changes it).
2. Open `http://127.0.0.1:4301/calls` in a browser and sign in with the user name and
   password Bobby chose. Choose a call to open `/calls/<call id>`: transcript, consent records and audit
   events. `/tasks` shows callbacks and urgent items; `/leads`, `/appointments`,
   `/products` and `/offers` list the rest.
3. The UI is read-only (only GET routes exist) and every route needs the credentials.
4. Contact ids: open `/contacts`. Each row shows the name, phone and email masked, verified
   flags, `seeded` and `deleted` labels, and the contact id in a monospace cell (select it
   and copy). `/contacts/<id>` shows the full record, job sites and links to that contact's
   calls, leads, appointments and tasks; a call's detail page shows its linked contact id.
   Observed with `curl`: `/contacts` returned 401 without credentials and 200 with; an
   invalid id returned 404. The list holds the newest 200 contacts.
5. Stop it with SIGTERM or Ctrl-C. Observed: logs `admin_shutdown` and exits.

## 4. Delete a contact's data

1. Obtain the contact's UUID from the inspection UI: `/contacts`, copy the id cell (section 3,
   step 4). A deleted contact stays listed, labelled `deleted`.
2. Dry run: `pnpm contact:delete --contact-id <uuid>`. Observed output for a seeded
   contact: "dry run, nothing changed. Would delete or blank:" followed by counts of calls,
   turns, job_sites, leads, tasks, appointments, messages_cancelled, pending_actions and
   tool_invocations, then "Re-run with --confirm to apply. This cannot be undone." Exit 0.
   It prints counts only, never the contact's data. If the outage spool (`SPOOL_DIR`, default
   `var/spool`) holds un-replayed records, it also prints a warning with their count only.
3. Check the counts. Calls are matched by the contact link and also by the contact's phone
   number as caller ID, so calls from that number that were never linked are included.
4. Apply: `pnpm contact:delete --contact-id <uuid> --confirm`. Observed: exit 0, same
   counts, "deleted personal data". One transaction.
5. Exit codes: 0 success; 1 no such contact or already deleted ("contact was already
   deleted", observed on a second `--confirm`); 2 missing or unknown arguments (usage).
6. What remains afterwards (from `src/services/retention.ts`): the contact row stays with
   name, phone, email, notes and verified timestamps blanked and `deleted_at` set; call
   rows stay with caller number and summary blanked; every transcript turn stays with its
   text replaced by `[deleted]`; lead rows stay with details, timing, budget and location
   blanked; task rows stay with the title "Details removed (contact deleted)" and no body;
   appointment rows stay with the purpose blanked (time and resource remain); job-site
   addresses become `[deleted]`; pending actions and tool-invocation arguments are
   emptied; pending outbound messages are cancelled and all message addresses and bodies
   blanked; and an audit event `contact_deleted` records the contact id and the counts.
   Audit rows cannot be updated or deleted (database trigger), so earlier audit rows are
   not scrubbed; what earlier audit rows contain was not examined here.
7. Not covered by this command: records still in the outage spool that have not been
   replayed. The command warns with their count; run `pnpm spool:replay` (section 5), then
   check the contact again. Replayed records are removed from the spool file by the replay
   (section 5, step 8). Known gaps, not fixed on this branch (security review of 2026-11-14): SEC-4,
   spool records that were already imported but are still in the file are not warned about, so
   `--confirm` can report the personal data deleted while that contact's name, email or address is still
   in `leads.jsonl` (check the file by hand); SEC-5, erasing the contact who owns a phone line also
   blanks other contacts' calls, turns and leads made from that line (step 3 above: calls are matched by
   the number). Any backup or copy of the database also still holds the data.
   Handling backups is a manual step; no tool for it exists. *Added 2026-11-17 (call path):* erasure
   also closes the call's proposed actions and clears the contact's raw-phone marker; no task is
   raised on an erased call, and a later spool attempt for an erased or expired call adds no words
   (it is marked applied). Records still in the spool are outside the deletion until replayed, as
   above.
8. Retention by age: `retention.transcript_days` (default 90) and `retention.record_days`
   (default 730) are configuration, and **both are placeholders until Q-19 is answered**.
   Always run `pnpm retention:purge` without `--confirm` first: the dry run prints counts and
   dates and changes nothing. `pnpm retention:purge --confirm` cannot be undone. It blanks
   transcript turns (they become `[expired]`) and call data (summaries, tool invocations,
   pending actions) older than `transcript_days`; erases contacts with no call from their number,
   appointment or record change within `record_days`, and no open work at all (any open work keeps a contact, however old); blanks closed records and call
   numbers older than `record_days` that belong to no kept contact; and removes imported
   outage-spool records older than `transcript_days` from `SPOOL_DIR`. Open work, every row of a
   kept contact and spool records never imported are kept and counted in the output.
   **It is the operator's responsibility to run the purge with the brain's `SPOOL_DIR`: nothing
   checks that it is the directory the brain writes to, and on an empty or missing directory the
   check passes.** An unset `SPOOL_DIR` means `var/spool`. `--confirm` refuses before any data
   write (exit 1, "Nothing was changed"; pending migrations are applied first unless
   `DATABASE_MIGRATE=off`) while spool records have not been imported or spool lines are
   unreadable: run `pnpm spool:replay` first (section 5). A record that can never be imported
   blocks `--confirm` until a person deals with it. The dry run prints a
   warning instead of refusing. The erase re-checks each contact's activity inside its transaction
   and never changes a row newer than the cutoff; a contact that became active is kept and
   reported ("contacts that became active during the run"). That is verified on single-connection
   PGlite and by reasoning, never with real concurrent connections, so run `--confirm` when the
   line is quiet as a recommendation, not as the control (`docs/limitations.md`, wave 1 item 1).
   Nothing schedules the purge and nothing should: retention
   never runs by itself, so a person runs it, dry run first. Observed: the transcript part of
   the dry run on a scratch database exits 0 and printed 0 turns; the rest and `--confirm` are
   covered by tests only, not run outside them (`src/cli/retention_purge.ts`,
   `src/services/retention_age.ts`, `retention_age_plan.ts`).

## 5. Replay the outage spool

When the database is unreachable during a call the brain writes what it captured to an
append-only file, and the caller is told someone will call back. Replay imports it later. What
follows describes the code merged on 2026-11-17 (`b8ac220`, the call path). **None of it has been
run outside tests on this computer** (the embedded database and a local PostgreSQL 17 cluster,
simulated calls); no real outage, no real call and no deployed database exist. The steps are
derived from the source and the review record, and say so.

1. Locate the spool: directory `var/spool` by default, or `SPOOL_DIR` if the brain was
   started with it. It must be on a local disk: the rewrite lock and held files need hard links in
   that directory. The brain checks this at start-up and refuses to start on a file system that
   cannot make them (the message says to choose a local `SPOOL_DIR`); `pnpm spool:replay` does not
   run that check. The directory (mode 0700) holds:
   - `leads.jsonl`: one JSON record per line, mode 0600. A line is a record only when it is whole
     (ends in a line break) and matches the record schema; anything else is a corrupt line.
   - `replayed.json` and `applied.json` (the sidecar files, each written atomically): ids and
     content digests of what replay has applied. A line is hidden from replay and removable from
     the file only when its own content digest is listed, so a later record with the same
     `spool_id` is never discarded unseen. If a sidecar is damaged, replay stops with an error
     rather than guess (guessing would hide a fault a person should see). No repair step has been
     written or tested; a person must look at the file.
   - `brain.lock`: the brain's start-up lock (section 5a), mode 0600: a brain's pid, host name, a
     random token and, on Linux, its pid-namespace identity and start marker; no caller data. It is
     there exactly while a brain runs on this directory, and after a brain that died without a clean
     stop or that kept it at shutdown. Never delete it as housekeeping while a brain may be running.
   - `leads.lock`: the rewrite lock (see step 9), present only while a replay or purge rewrites.
   - `leads.held.<token>.<offset>`: held files (see step 8), present only after an interrupted rewrite.
   - Breaker files `brain.lock.<dead token>.break…` and `leads.lock.<dead token>.break…`: left by a
     process that crashed while taking a dead holder's lock over (section 5a, step 4).
   - Short-lived temporary files (`*.tmp`, `.link-probe.*`), removed when their write finishes; a
     stray one may be left by a crash.
2. Make sure the database is reachable (`pnpm db:migrate` is a quick test) and that migration
   `0006` has been applied (section 1).
3. **Stop the brain before replaying, and never run two brain processes on one spool directory.**
   Appends never wait on a rewrite, and a rewrite keeps appends made while it runs, but two
   processes appending very large records at once under load interleaved lines in one review probe.
   *Updated 2026-11-18 (sweep B):* a second brain on the same spool directory is now refused at start
   by `brain.lock` (section 5a), with limits (containers, no start marker outside Linux, a kept
   lock; `docs/limitations.md`, "2026-11-18: wave 2 closed"). The lock covers one spool directory
   only; it does not look at the database, so two brains with directories of their own on one database
   are still not prevented (section 1, "One brain process per database"). `pnpm spool:replay` and
   `pnpm retention:purge` do not take or touch `brain.lock` and may run beside a running brain
   (proven in simulation by `sb1_replay_beside_brain`); the advice to stop the brain before a replay
   stands for the other reasons above.
4. Run `pnpm spool:replay` (or `pnpm spool:replay --dir <path>`). It prints one line:
   `spool:replay: replayed N, skipped M (already imported), failed F, corrupt lines C, removed from spool file R`,
   then a stderr line for each corrupt line (line number and reason; a line over 16 Mi characters
   is reported as longer than the spool line limit and is not parsed) and each failed record (spool
   id, error class, code and call id). Exit codes: 0 when nothing was corrupt or failed; 1 when any
   line was corrupt or any record failed (good records are still imported); 2 for bad arguments.
   Observed against an empty spool: all zeros, exit 0. Nothing else about this command has been
   run outside tests.
5. Idempotency. Each record has a `spool_id` and a content digest. A first import is audited
   `spool_record_imported`; a later attempt for the same call is merged into it (audited
   `spool_record_merged`, with counts and no caller text). An attempt carries a number, and a later
   attempt supersedes an earlier one only if it holds the earlier one's turns (allowing for
   redaction). The import runs in one transaction under an advisory lock on the record, so two
   replays at once import it once (tested on a local PostgreSQL 17 server). Running replay twice does
   not import twice.
6. What an imported record becomes (`src/services/spool_import.ts`, `spool_turns.ts`):
   - A call (provider and call id from the record; simulated only if the record was written by a
     simulated session; end reason `internal_failure`), dated at the record's own `recorded_at` and
     ended at that time (a missing, unparseable or future time means replay time, audited
     `spool_replay_undated`). A real record is never imported onto a simulated row, and a simulated
     record never onto a real one: it is reported as failed and stays in the file.
   - Its turns, merged by id (the turn identity rule, `docs/limitations.md`): a call that already
     has turns gets the turns it lacks; a half card number stored before the outage is rewritten as
     redacted when the record's turn names that row; a turn is never stored twice. A call that was
     erased, or whose transcript expired, gets no words; the record is marked applied.
   - Unverified caller details. Card digits are redacted in every captured field at import. An
     unverified number never replaces a confirmed one, and an unverified number proven to be part of
     a card is withdrawn from the contact.
   - Every unfinished pending action closed, with the follow-up tasks of any call end. No task is
     raised on an erased call.
   - A task "Callback (recovered from outage)" for the reason `database_unavailable`, else "Callback
     (recovered call)". Its body holds the need line (number sequences of seven or more digits
     hidden), says the details are unverified, and says so when a phone, name or email was given
     that could not be read, pointing to the call's transcript. It never holds captured digits. A
     record marked `urgent` also raises the urgent task. Each writer of a callback task keeps its own
     (F1); one call can have up to five. *Since 2026-11-18 (HR-4):* when a phone number was captured
     and then withdrawn because it matched payment card digits, each open or in-progress callback task
     of the call also carries the fixed sentence "A phone number was given and then withdrawn because
     it matched payment card digits; see the call's transcript." (once per task, with the database up
     and in spool mode; the spool record's optional `phone_withdrawn` carries the fact). A number
     that was only read back as a candidate and never captured does not get it.
   Review the tasks in the inspection UI under `/tasks`.
7. **If a callback task shows no number, read the transcript** (`/calls/<call id>`): an unreadable
   or withdrawn number is described in the task and never copied into it. *Superseded 2026-11-18
   (kept as written):* "With no default country configured, a number withdrawn as card digits is not
   mentioned in the task at all (HR-4, open)." *Current:* HR-4 is closed. A task with the fixed
   withdrawn-number sentence (step 6) means: open the call's transcript (`/calls/<call id>`), see what
   the caller gave, and ask for the number again by a call back; the digits are not in the task and not
   on the contact.
8. Held files. A rewrite (compaction or purge) links the old spool file as
   `leads.held.<token>.<offset>` before its commit rename and copies the old file's tail after it. A
   rewrite that died between the two leaves records only in the held file. Replay reads, read-only,
   the whole lines a held file keeps past its offset, so such a record is still imported; nothing is
   moved or removed by that read. The next rewrite that takes the lock folds the held tail back into
   `leads.jsonl`. Do not delete a held file by hand: until it is folded, it can hold the only copy of
   a record, and it can also keep digits a later withdrawal removed from the main file (accepted
   limit). A held file whose offset lies inside a line is reported as a corrupt line on every run
   while it stays (ER-9). A copy of the whole spool directory taken before each replay is a
   precaution, not a tested procedure.
9. The rewrite lock and a stale lock. Only rewriters (compaction and purge) take `leads.lock`;
   appends never do. The lock holds the holder's pid, host name, a random token and, on Linux, its
   pid-namespace identity, and no caller data. A rewriter that meets a lock whose holder may be
   alive skips: it removes nothing, and the next run tries again. The lock's age never matters. It is
   broken automatically only for a holder proven dead: the same host, the same pid-namespace
   identity, and the process gone. A lock from another host or namespace, an unreadable lock, or a
   pid that exists (even if it was reused, which is always so for a command running as pid 1 in a
   container) is never broken by code. Then replay prints why it skipped compaction ("the rewrite
   lock is held by pid N on host H", and its age in minutes, or that it cannot be read) and still
   imports what it reads, held files included. If the holder is certainly gone (check on the host
   named, including inside containers), a person removes `leads.lock` by hand and runs replay
   again. Nothing about this was exercised outside tests, and separate pid namespaces cannot be
   proven on one machine (the Linux-only lock proof was skipped on this computer).
10. Compaction: after the imports are committed, replay rewrites `leads.jsonl` without the applied
    records (temp file, fsync, atomic rename, mode 0600) and keeps every append made meanwhile, so
    applied personal data does not stay on disk in clear text. Un-replayed and corrupt lines are
    kept. If the process dies between the import and the compaction, the records are still in the
    file; the next run recognises them by their digest and compacts them. There is no fsync of the
    directory after a rename (a power loss is not covered). If the file changed during the run, or
    another replay or purge is rewriting, compaction is skipped with a message (run again).
11. Size limits (derived from the review; round 1 figures, not re-measured since): a very long
    line costs memory many times its length; a spool file over about 512 MB cannot be read; 50,000
    turns in a record take about 55 s. Do not let the spool grow: replay it.
12. **Never import hand-made spool records** that carry a need summary, an email or an address:
    *since 2026-11-18 (HR-5)* the need line's masking joins digit sequences across spaces, the ruled
    punctuation and the word "and", on the first 8,192 characters, but it still leaves visible
    separators outside its list, the letter O for 0 and some spelled forms, and it hides some
    ordinary figures (accepted over-masking; `docs/limitations.md`, "2026-11-18: wave 2 closed"). Twelve
    digits in an email or address are not recognised as a card. A hand-made record that names a row by id with
    every digit run masked rewrites that row (GR-4). Do not edit `leads.jsonl` by hand.
13. Corrupt lines are reported on every run and stay in the file (replay never drops them); exit 1
    will repeat until the line is dealt with by hand.
14. Records that failed to import stay in the spool, in clear text, until a later run imports them.
15. Known limits that remain (`docs/limitations.md`, "2026-11-17: the call path rebuilt"): a card
    split between two sessions of one call is not recognised (KL-1, KL-2) and a card split three
    ways stays in the transcript (O-1); a caller who says only twelve card digits and hangs up leaves
    them as an unverified phone number; records without turn ids keep card digits in the transcript;
    one hung spool write blocks every call's spool writes (the log shows a warning and an error per
    call).
16. **`pnpm chat` has a spool directory of its own.** It writes `var/spool-chat` (the constant
    `CHAT_SPOOL_DIR` in `src/cli/spool_replay.ts`), ignores `SPOOL_DIR`, never opens the brain's
    directory and takes no lock, so it can neither write a brain's spool nor block a brain's restart.
    Its records are simulated calls. The code's own note says to replay them with `pnpm spool:replay
    --dir var/spool-chat`; `spool:replay` reads no environment variable for the directory, only
    `--dir`. Nothing about this was run outside tests.

## 5a. The brain refuses to start because of `brain.lock`

Written 2026-11-18 from `src/cli/brain_spool_lock.ts`, `src/adapters/spool/start_lock.ts`,
`src/adapters/spool/lock_file.ts`, `src/http/brain/spool_lock_release.ts` and the sweep B reviews
(`stages/07_review/output/2026-11-17-sweep-b-review.md`, `2026-11-18-sweep-b-round2-check.md`). **Tested
in simulation on this computer only: never run in a container, on Linux or against a real deployment.**
The brain takes `brain.lock` in its spool directory after the spool's start-up check and before it opens
the database or listens; a refusal exits 1 with one line on stderr, and nothing is broken on a refusal.

1. **Read the refusal line.** Each starts "brain: refusing to start." and then says one of these (the
   pid is the holder's; the host is named only when it is another host, never a path):
   - `live`: "The spool directory's start-up lock (brain.lock) names pid N, a process on this host: a
     brain holds it, or that pid was reused by another process. Check that pid N is a brain before
     stopping it; if it is not a brain, remove brain.lock from the spool directory. Two brains must never
     share one spool directory (give a second brain a spool directory of its own: SPOOL_DIR)." The pid is
     alive on this host. Without a start marker (any system but Linux) a reused pid looks alive too.
   - `unprovable` on this host: "The spool directory's start-up lock is held by pid N in another pid
     namespace on this host, which cannot be proven stopped from here. Check that no brain uses this
     spool directory there, then remove brain.lock from the spool directory."
   - `unprovable` on another host: "The spool directory's start-up lock is held by pid N on host H,
     which cannot be proven stopped from here (another host or pid namespace). Check that no brain uses
     this spool directory there, then remove brain.lock from the spool directory." This is also what a
     container sees after an unclean stop (step 6).
   - `unreadable`: "The spool directory's start-up lock (brain.lock) cannot be read, so its holder
     cannot be proven stopped. Check that no brain uses this spool directory, then remove brain.lock
     from the spool directory."
   - `symlink`: "The spool directory's start-up lock (brain.lock) is a symbolic link, which is never
     followed. Check that no brain uses this spool directory, then remove the link." Find out who made
     the link before removing it.
   - `starting`: "Another brain is starting on this spool directory right now (pid N on this host [or:
     on host H] is taking over the spool directory's start-up lock). Two brains must never share one
     spool directory: give a second brain a spool directory of its own (SPOOL_DIR), or start this one
     again once that brain has started or stopped. If pid N on this host [or: on host H] is not a
     brain, check that no brain is starting on this spool directory, then remove the files named
     brain.lock.*.break* from the spool directory." Another brain really is at work, or a crashed
     breaker's pid was reused (step 4). A refusal that repeats is no reason by itself to remove
     anything: a brain that is slow or stalled inside its take-over repeats it too, and removing its
     breaker file then lets two brains take the lock (review SCR-1, 2026-11-21).
   - `breaker_files`: "Breaker files beside the spool directory's start-up lock block start-up, not
     brain.lock itself: files named brain.lock.*.break* in the spool directory, left by a brain that
     stopped while it took the lock over, which cannot be judged or are too many in a row. Check that
     no brain is starting on this spool directory, then remove the files named brain.lock.*.break* from
     the spool directory."
2. **Find out whether the named pid is a brain.** On the host the line names (this host when it names
   none), the reviewer's note is: `ps -o pid,lstart,command -p <pid>` shows whether the process is
   `tsx src/cli/brain_server.ts` and when it started; if it started after the time of the lock file, the
   pid was reused and it is not the holder. In containers, check with the container runtime that no
   container of this service is running with this volume, because the pid inside a stopped container
   cannot be checked from the next one. (These are the reviewers' notes; this procedure was not run.)
3. **Remove `brain.lock` only when no brain can still be running on that directory, on any host or
   container that mounts it.** Remove that one file (or, for `symlink`, the link) and nothing else in the
   spool directory, then start the brain. Never remove it while any brain process may be running there:
   two brains on one directory interleaved lines under load. When the holder is provably dead (same host,
   same pid namespace, process gone) the next start takes the lock over by itself: no step is needed. A
   take-over is logged as `{"event":"spool_start_lock_taken_over","previous_pid":N}` (warn); nothing to
   do.
4. **Breaker files, `brain.lock.<dead token>.break` and longer names** (and the same for `leads.lock`).
   A brain that crashed while taking a lock over leaves one. A single file blocks nothing, and every
   spool reader ignores them; leftovers are not cleaned up by the code (SBC-4, registered). They matter in
   two cases only, and only these two lines point at them: refused `breaker_files` (three crashed
   breakers under the same dead token, or a breaker file that is not a regular file or cannot be read), and
   refused `starting` over and over when the named pid is not a brain (on a system with no start marker
   a crashed breaker's reused pid looks like a live breaker; since 2026-11-21 the `starting` line says
   what to do then, SBD-2, sweep C: implemented and tested in simulation only,
   `pnpm exec vitest run tests/unit/cli/sb1_brain_spool_lock.test.ts tests/unit/cli/scr1_starting_sentence.test.ts`).
   In both, check that no brain is starting on that spool directory, then remove the files named
   `brain.lock.*.break*` from it; the next start takes over a dead holder's lock. Never remove them only
   because the refusal repeats, and never while the named pid is a brain.
5. **A lock KEPT at shutdown.** The brain releases the lock last, only when its spool has no write queued
   or running and no capture work is outstanding, waiting up to 10 s. Otherwise it logs one warn line
   `{"event":"spool_start_lock_kept"}` ("a spool write of this process could still be on its way at
   close; the spool directory's start-up lock is kept, and the next start on this host takes it over
   once this process has stopped"). The lock stays on disk and the late write still lands: no words are
   dropped. On the same host do nothing: the next start takes the lock over once the old process is gone.
   In a container remove `brain.lock` by hand after checking that no container of the service runs with
   that volume. One known cause of the line at every stop was fixed on 2026-11-21 (SBD-1, sweep C: a
   call-start stream closed before it was read to its end left a count above zero; implemented and
   tested in simulation only,
   `pnpm exec vitest run tests/integration/http/sbd1_start_stream_closed.test.ts tests/unit/http/scr4_greeting_events.test.ts`).
   If the line still appears at every stop, some capture work of that process never ends: report it.
6. **Container deployments.** Each container has its own pid namespace and host name, so a start cannot
   prove a previous container's holder dead: every unclean stop (a crash, a kill, a stop that outlasts
   the grace period) and every kept lock leaves `brain.lock` and needs a person, and a restart policy
   will loop on the refusal. Set the service's stop grace period longer than the shutdown bounds (at
   least 30 s) so a normal stop releases the lock. **Nothing was run in a container or on Linux**; the
   Linux start marker and the pid-namespace proof are unit-tested with injected readers only.
7. **A start refused by a database that is behind the code.** With `DATABASE_MIGRATE=off`, a command
   whose schema is behind the code stops with one line (`src/cli/open_database.ts`,
   `describeSchemaBehind`): `<command>: database schema is behind the code; run pnpm db:migrate as the
   owner role (missing: <name>, <name>, ... and N more)`. The names are `table.column` or `enum
   <type>.<label>` from the code's own schema, sorted, at most 10, then "and N more" for the rest; it
   names nothing about the connection. Run `pnpm db:migrate` as the owner role (or `pnpm
   db:grant-runtime` when the role lacks privileges on a table: section 1, step 3), then start again.
   (This step is about the schema, not the lock; it is here because it is also a refusal at start.)

## 6. The model provider fails mid-call

Derived from `src/receptionist/dialogue_loop.ts`, `fallback_mode.ts` and `fallback_flow.ts`
(and the `llm_outage` fixture, which passes in `pnpm sim:all`); never observed with a real
provider.

1. A failed model call is retried once, only when that attempt had streamed no text. If it
   still fails, or had already produced text, the session switches to the deterministic
   fallback: fixed lines, no model.
2. The fallback asks for a name and a callback number (speech or keypad), reads the number
   back and asks for yes/no (or 1/2). After 8 fallback inputs whatever was captured is
   saved and the call closes.
3. What the owner sees afterwards: in the inspection UI, a call with its transcript, and
   under `/tasks` a task of kind callback titled "Callback requested (assistant fallback)".
   Anything not confirmed is stored flagged unverified.
4. Provider errors are classified `timeout`, `rate_limit`, `unavailable`,
   `invalid_response`. `LLM_TIMEOUT_MS` (default 8000) is the per-call timeout. *Added 2026-11-17 (model
   edge, D-054; never run against the real API):* `LLM_EFFORT` and `REPLY_JUDGE_EFFORT` (default `low`)
   set the reasoning effort; `xhigh` or `max` is refused at start unless the timeout is raised.
   `LLM_REFUSAL_FALLBACKS` (on or off, default on) lets a refused request be served by the chain's
   fallback models. `REPLY_JUDGE_TIMEOUT_MS` (default 1500) bounds one reply-judge request. Only a
   clean stop is acted on: any other stop reason, a repeated tool block or an empty answer is an
   unusable response, retried once and then the fallback. A refusal is not retried.
5. Operator action: read the tasks, call the people back. There is no alert; nothing
   notifies anyone that a fallback happened. Check `/tasks` and `/calls` yourself. If a callback
   task shows no number, read the call's transcript: the fallback may have withdrawn digits that
   proved to be part of a card, and a number that could not be read is described in the task and
   never copied into it (`docs/limitations.md`, the captured-digits rule).
6. Call caps (not a provider failure, same fallback). *Corrected 2026-11-17; the earlier text
   described the caps before D-030 was on this branch.* There are three caps, each counted over the
   rolling 24 hours before the call starts (UTC), and each a configured limit in `limits`:
   `max_calls_per_number_per_day` (default 20, calls from one stored caller number),
   `max_calls_per_day` (default 500, calls with a stored caller ID, all numbers together) and
   `max_withheld_calls_per_day` (default 50, calls whose caller ID is withheld, missing or
   unreadable; these count in this bucket only). A call over a cap, or whose cap check fails for a
   reason other than a database outage (an outage goes to spool mode, section 7), gets fixed lines
   and no model, and is still answered and kept. The owner summary labels it "call limit reached"
   (or "call limit could not be checked" when the cap check itself failed; only a real model
   failure says "model failure: <kind>", `src/receptionist/finalize.ts`). The first trip of each
   cap in 24 hours writes one owner task (step 6a). Per-call limits are also enforced (turns 80,
   minutes 15, model requests 120, tool executions 200). Tested in simulation and on a local
   PostgreSQL 17 server only; no real call has been capped. Limits and gaps:
   `docs/limitations.md`, the section "2026-11-17".

### 6a. A caller-facing cap tripped (the owner task says "Call limit reached")

1. What you see: an owner task of kind `follow_up` in `/tasks` with exactly one of these titles:
   "Call limit reached: shared daily cap", "Call limit reached: withheld caller-ID daily cap" or
   "Call limit reached: per-number daily cap". It describes the bucket that tripped. It has no call
   link and no caller number in it.
2. One task is written per cap per rolling 24 hours. A second trip of the same cap inside 24 hours
   adds no task, so the task does not tell you how many calls were capped. Count them in `/calls`
   (the summary says "call limit reached").
3. Capped callers are not turned away. Each is answered with the fixed lines, their details are
   kept, and a callback task linked to the call is stored. Call them back from `/tasks`.
4. Decide whether the volume is real. A flood of withheld caller IDs trips the withheld cap and
   leaves the other two untouched. The per-number cap can be tripped by someone spoofing one
   customer's number: 20 such calls keep that customer off the model for 24 hours (SEC-3, a known
   limit). A capped call still counts toward its own bucket, so a flood does not refill the bucket
   while it lasts.
5. A burst of simultaneous calls can be capped a little below the limit. That is accepted (it fails
   closed).
6. If no task appears for a cap you know tripped, the alert write failed (it is logged by class and
   swallowed). The next capped call writes it. A failed cap check writes no owner task at all: it is
   a logged event and an audit row `spend_cap_check_failed`.
7. Simulated calls never count toward a cap and never raise this task.
8. The limits are placeholders until the client's volumes are known. Changing one is an edit of
   `limits` in `config/business/` and Bobby's decision. A missing, non-numeric or non-positive limit
   stops configuration load (and, if one slips through at run time, the call goes to the fixed
   lines, never to "no cap").

### 6b. The clock on the brain's computer jumped forward

Read with 6a. Derived from the security review of the caps (CR2-2); not observed on a real system.

1. What you see: every caller gets the fixed lines and the summary "call limit reached", for far
   longer than one day, and you get one owner task per cap per day (6a), not one per call. Callers
   are still answered and their leads are kept.
2. Why: a call counts every stored row of its bucket whatever the row's start time, with no upper
   bound on start time. A row stamped in the future counts until real time passes it. A clock that
   jumped a year ahead and came back leaves rows stamped a year ahead, and each one counts against
   every caller until then. This is deliberate: bounding future rows brings back the hole that a
   clock stepping back opens.
3. Confirm: look at the start times of recent calls in the inspection UI (section 3). Rows dated
   later than now are the cause.
4. Recovery: the start times of the rows stamped in the future must be corrected so they stop
   counting. That is an edit of the database. It is a change to stored call records, so only Bobby
   approves it. No statement for it is given here, and none has been written or tested. Do not edit
   rows without his word.
5. Until then, keep calling people back from `/tasks`.
6. Prevention: keep the host's clock with the usual time service. An alert on clock jumps is on the
   operations list and does not exist.

## 7. The database goes down mid-call

0. At start: with migration on or off, a database that is down at start means the command does
   not start (the printed error is the driver's and names host and port); carrier failover is the
   path (D-021).
1. The session recognises "database unavailable" narrowly (connection-class SQLSTATEs,
   refused or reset sockets, timeouts) and switches to spool mode; other errors are not
   treated this way.
2. Captured details are appended to the spool (section 5) when the call ends, and the
   caller is promised a callback. A database error that is not an outage but happens during the
   greeting ends the same way (spool reason `greeting_failed`; the call row, if created, stays
   open until `pnpm spool:replay` runs; `docs/limitations.md`, wave 1 item 4). An error that is
   not an outage on a later turn is not handled this way: the turn fails with an HTTP 500 or an
   `error` line and the session stays live. Any error at the end of the call spools it (reason
   `finalize_failed`; an outage keeps `database_unavailable`), so the captured details are not lost.
   Every turn already carries its id when it is created and the spool record carries it, so a turn
   whose live write did commit is not stored twice at replay (section 5, step 6).
3. While the database is down the brain's `/readyz` returns 503 with `database:
   "unavailable"`, and the inspection UI's `/readyz` returns 503.
4. Recovery: restore the database, then run `pnpm spool:replay` and review `/tasks`.
5. *Superseded 2026-11-17 (kept as written):* "The database client's pool has no `error` listener and no timeouts on this branch (CORE-9, SEC-1) ... Ruled in D-031, not on this branch." *Current:* every connection has an error listener for its whole life, a connection error is a typed error and not a crash, and every connection and statement is time-bound (section 7a). A connection the client marked lost never goes back into the pool. A dropped idle connection no longer ends every live call; a database that goes silent ends the statement at its bound and the caller goes to the fallback. Tested against fake servers and a local PostgreSQL 17 server only. After an outage still run `pnpm spool:replay` (step 4).
6. If the brain cannot write the spool either (disk full, permissions): `end()` still resolves,
   `/end` still answers 200, and the capture is kept in the brain's memory and retried (section
   7b). The log names it: `spool_write_failed` (the end's own tries, call id and error class, no
   caller data), then `spool_capture_unwritten` at error level, then `spool_capture_abandoned` when
   it is given up. With the database down no owner task can be stored, so the log is the only
   signal. A brain that stops or crashes while a capture is unwritten loses it. Mid-call spool write
   failures are logged and not thrown. Tested with a fake spool that refuses writes; never observed
   on a real disk.

### 7b. The end of a call and late input

Derived from `src/http/brain/ended_calls.ts` and the proofs; never run against a real transport.

1. `/end` takes no lock and does not wait behind a turn in flight. After it, nothing is proposed,
   executed or emitted for that call; a turn that was in flight is settled when it returns and its
   words are stored as a row whose kind is not speech. A pending action on the call is closed at the
   end, at the next start-up and by the idle sweep, each leaving one owner task naming the tool.
2. Late input. For a grace period after `/end` (60,000 ms, measured from the end by the brain's
   clock) caller input for that call is screened and kept (never spoken, no model call, no tool)
   and answered HTTP 202 with the code `call_ended`. After it the answer is 410 `call_ended`, with
   one logged `late_input_refused` event (call id only); an unknown call id is 404. The grace is
   `late_input_grace_ms` in the brain app's optional `limits`; no environment variable or business
   setting sets it, and the brain command does not pass it, so a running brain uses 60,000 ms.
   Late input after the grace is not stored.
3. Every spool append and every capture retry is bounded at 10 s. The brain keeps at most 500
   ended calls. A capture whose spool write failed is retried on the brain's tick (after 30 s, 60 s,
   then every 120 s), trying the database first when it is back, and given up 30 minutes after the
   end after one last try; at shutdown each unwritten capture gets one last try. One stuck write
   blocks no other call's capture, but one hung spool write blocks every call's spool writes.
4. Under a flood (more than 500 calls ended inside one minute) late input can be refused inside the
   grace period; the capacity is far beyond this business's call volume.
5. An agreed action whose commit was refused because the call had ended becomes unfinished
   business with one owner task. Look for it under `/tasks`.

### 7a. Database limits

Derived from `docs/database_roles.md` and the review of the database edge; not run against a
deployed database.

1. Every connection and statement has a time bound. The settings are the `DATABASE_*_MS` family and
   the table of names, defaults and ranges is in `docs/database_roles.md`, section "Time limits on
   every connection". Each is plain digits in milliseconds. Do not set `statement_timeout`,
   `lock_timeout`, `idle_in_transaction_session_timeout` or `query_timeout` in the connection
   string: the client sets them.
2. The rule: `DATABASE_LOCK_TIMEOUT_MS` (default 1000) must be below `DATABASE_STATEMENT_TIMEOUT_MS`
   (default 3000), and the read deadline must be above the statement timeout.
3. A set-up that sets only the statement timeout, at or below 1,000 ms, now refuses to start,
   because the default lock timeout is then not below it. The command prints one line naming the
   setting (never its value). Set the lock timeout as well, below the statement timeout (DR2-6).
4. The offline commands run under the maintenance limits: `retention:purge`, `seed` and
   `contact:delete` (and `db:grant-runtime`, per `docs/database_roles.md`) put every connection under
   `DATABASE_MAINTENANCE_TIMEOUT_MS` (default 300000) with a read deadline that much longer. The
   lock timeout stays the same, so such a command never queues a caller's statements behind a long
   lock wait. `spool:replay`, the brain and the admin server run under the per-turn limits.
5. A failed command prints one line: the error class and its code or reason, and exits 1. It never
   prints the query, its parameters or the driver's message.
6. A lock timeout or a statement timeout sends the live caller to the fallback (the lead is kept)
   but does not mark the database unhealthy, so `/readyz` stays ok while every statement times out
   (DR2-4). Look at the client's log lines for the reason and the driver's code, and at the count of
   callers on the fallback in `/calls`.
7. The time bound is per query, not per turn (DR-13).

## 3a. Create or replace the inspection login (only Bobby performs this)

No agent creates, chooses, reads, types or submits this login (invariant 12). Nothing here
has been run by an agent; the first real run is Bobby's.

1. In a terminal, from the repository root: `pnpm admin:set-login`. It refuses to run
   without a TTY, and never accepts the password as an argument, environment variable or
   pipe.
2. Type the user name (3-64 characters from `A-Z a-z 0-9 . _ -`), then the password twice
   (nothing is echoed; at least 12 characters, not the user name, not one character
   repeated). Ctrl-C cancels (exit 130, terminal restored).
3. It prints only the file path and the user name. The file is `var/admin_login.json`
   (or `ADMIN_LOGIN_FILE`), mode 0600, holding a salted scrypt hash. Never commit it; `var/`
   and `admin_login.json` are git-ignored.
4. Rotate by running the command again: it says the file exists and needs the word
   `replace` typed. Restart `pnpm admin` afterwards (the file is read at start).
5. If the file is lost, or the password is forgotten: delete the file and run
   `pnpm admin:set-login` again. There is no recovery of the old password by design.
6. `pnpm admin` refuses to start (one line, exit 1) if the file is missing, invalid, or
   readable by group or others.

## 8. Rotate `BRAIN_API_TOKEN` and the inspection login

`BRAIN_API_TOKEN` is read once, at start, by `loadEnv()` in `src/cli/brain_server.ts`, and
held in memory. The inspection login is rotated with section 3a (`ADMIN_PASSWORD` is no
longer read). Changing the environment of a running
process changes nothing. A restart is required.

1. Generate a new token with a secure random generator (at least 16 characters). Do not put
   it in git, a ticket or a log.
2. Inspection login: Bobby runs section 3a, then restarts `pnpm admin` (SIGTERM, start).
   Existing sessions do not matter: HTTP Basic sends the credentials on every request. Tell
   the people who use the UI.
3. `BRAIN_API_TOKEN`: update the value everywhere the transport stores it, then restart
   `pnpm brain` with the new value. A restart ends every live call (shutdown finalizes
   live sessions with end reason `internal_failure` and in-memory conversation state is
   lost; at the next start every open call with a pending read-back is settled, closed `expired`, with its
   follow-up task, and the call stays open for a later `/end`: `src/http/brain/app.ts`, `closeOrphanedActions`),
   so rotate when no call is in progress. A call that is never ended keeps its details only in the call
   record and the review task (`docs/limitations.md`, wave 2 gaps). *Updated 2026-11-17:* W2-1 (a
   proposal left pending after `/end`) is closed in the code by task 15 (section 7b); at shutdown
   each unwritten capture of an ended call gets one last try, and an unwritten one is lost with the
   process. There is no HTTP endpoint that reports the
   number of live calls; `/readyz` does not include it.
4. Verify: the old token returns 401 and the new one succeeds on `GET /readyz`.
   Repeated wrong tokens from one address are rate limited (429).
5. Each command needs only its own secret: `pnpm brain` needs `BRAIN_API_TOKEN` (and the
   model provider settings), `pnpm admin` needs the login file.

## 9. Backups

No backup procedure exists for the local database. There is no script, schedule, export or
restore test in this repository, and none has been designed or run. Do not rely on
`var/pglite` surviving. Copying that directory while a process has it open has not been
tested and must not be assumed safe.

What a production setup will need (a requirement, not something built): a managed Postgres
with automated backups and point-in-time recovery, a restore that has actually been
rehearsed, a documented retention period consistent with `retention.transcript_days` and `retention.record_days` (a
backup keeps deleted data until it ages out), and a way to carry out contact deletions
against backups. `docs/architecture.md` lists managed Postgres with backups as the
production target; its status there is "not started".

## 9a. The import-boundary check refused my change

For a developer. `pnpm boundaries` is the third step of `pnpm check`. Derived from
`scripts/import_boundaries/` and the review of the check; it is a static check with a stated limit
(`docs/limitations.md`, the section "2026-11-17").

1. Read the message. It names the rule (for example `no-owner-from-public` or
   `package-not-allowed`), the file, the chain of imports where there is one, and, for a word, the
   word and the text around it with what to do. Rules and their ids: `docs/architecture.md`.
2. The three common causes:
   a. A code-loading word in a string or key. The check looks for `eval`, `Function`,
      `createRequire`, `getBuiltinModule`, `dlopen`, `binding`, `require` and `constructor` (and the
      rest of one table) in the files a public root reaches, strings and patterns included. A class
      method named `eval`, a key named `require` or the sentence "We require a deposit" is refused.
      Move or rewrite the text. Only the exact text `.constructor.name` is exempt, and one file has
      a named exception (`src/cli/eval_live.ts`, the word `eval`).
   b. A file under `src/` that is not `.ts`. Only TypeScript modules are allowed there. Convert it.
   c. A package not on the layer's allow-list. A folder may import only the packages its row of the
      package table names.
3. An exception is never a quick fix. It is a reviewed edit of the rule table in
   `scripts/import_boundaries/rules.ts` (its package tables are in `rules_packages.ts`), with a
   reason, pinned by a test. It is never possible for a file of the receptionist, the public
   tools or the brain app. A stale exception fails the check.
4. If the message says the reader is unavailable (`reader-unavailable`), the check could not load
   the esbuild that `tsx` depends on, or it is not the version the lockfile pins. Reinstall
   dependencies from the lockfile; do not loosen the check.

## 10. Not covered

Deploying, telephony changes, rotating provider keys at a vendor, monitoring and alerting,
and the owner endpoint do not exist in this repository. The staging plan is
`docs/runbooks/staging_call.md`.

## 11. The pre-call check (`pnpm preflight`)

Written 2026-11-21 from `src/cli/preflight.ts`, `src/cli/preflight_probes.ts`,
`src/cli/preflight_git.ts` and `src/services/preflight/`. The command was first named after a word
pnpm keeps for its own command, so the documented invocation never ran the script; it is `preflight`
now, and a test keeps the name off pnpm's list.
**Tested in simulation, and against one local PostgreSQL 17 test cluster on this computer** (the role,
schema, clock and reachable lines, as the granted runtime role, a role that lost grants, a role with
none, one that lost its sequence privileges, the owner, a superuser and a member of the owner, and with
a foreign-owned table in `public`: `tests/postgres/preflight_role.pgtest.ts`). It
has never run against a remote, TLS or password-authenticated server, a deployed system, or beside a
running brain.

Run it from the repository root, in the same environment the brain will start in, before a supervised
call:

- `pnpm preflight` prints one line per check and a summary.
- `pnpm preflight --for live` is the same run for "about to take a real call": the embedded database, a
  gating business fact still unknown, a line skipped by design, and a lock state in which a brain's
  start would be refused are all failures. One state is not: a brain already running on this host,
  which is the usual state minutes before a call. That stays a warning unless you say which moment
  it is.
- `--expect-brain stopped` (you are about to start the brain): a brain already running on the spool
  directory is a failure. `--expect-brain running` (you are checking a running system): anything but
  a brain running there is a failure. Any other value is a usage error.
- `--json` prints the same results as one JSON document (`version: 2`; the schema is
  `preflightReportSchema` in `src/services/preflight/report.ts`). When the command itself cannot run
  it prints `{"version":2,"error":"could_not_run","class":"..."}` instead (`preflightCrashSchema`).

A line is `pass`, `warn`, `fail`, `skipped` or `unknown`. `skipped` means not applicable by design, with
a fixed reason (the embedded database is not opened). `unknown` means it applied and could not be
determined (it timed out, threw, or cannot be proven from here).

Exit codes: `0` no line failed or is unknown (warnings are allowed; skipped lines are allowed without
`--for live`); `1` a line failed or is unknown, or with `--for live` a line was skipped; `2` a usage
error; `3` the command itself could not run. The summary never says a bare "ok" while a line was not
checked: it says how many and why. If the output is piped to a program that closes the pipe before
reading it (`| true`), the command ends quietly with exit code 3 and prints nothing more.

What it does not do. It writes nothing: no row, no file, no directory, and it takes no lock, so it is
safe while a brain is serving calls. Every database read runs in a `READ ONLY` transaction on one
connection. It reads `process.env` as every command does and no `.env` file. It prints names of
variables, tables and privileges, counts and fixed codes, never a value, a model id, a connection
string, a host, a role name, a token, a file path from git or a caller's data; the spool path is
printed only when it is the default (`var/spool`). Each check is cut after 10 seconds and then
reported, never passed. It builds no model client and calls no provider. It checks what can be read;
it proves nothing about a call working end to end.

It does **not open the embedded database**. That database belongs to one process at a time, and opening
its directory writes to it (and creates it when missing). With `DATABASE_URL` unset the four database
lines are therefore `skipped` (`fail` with `--for live`), and nothing is learned about the schema or
the clock.

| Line | What it means | What to do |
|---|---|---|
| `env.brain` | The brain's own environment loader accepts the environment (`BRAIN_API_TOKEN` and every rule of `src/config/env.ts`). `fail` names each variable and prints the loader's problem lines. The loader reports a rule that spans two variables only once every single variable is valid, so a second run can show a new problem | Set or correct the named variables (README, environment section), then run it again |
| `env.model` | A real model provider, its key and a model are set (the same rule the brain starts by, with no client built). `fail` names what is missing. `warn` `model_not_in_capability_table` names the variable whose model id the code does not know (a typo, or a model newer than the table); the id is not printed | Set `LLM_PROVIDER`, `ANTHROPIC_API_KEY`, `LLM_MODEL`; check the id's spelling |
| `database.target` | `pass`: `DATABASE_URL` is set and `DATABASE_MIGRATE=off`. `warn` `migrations_run_at_start`: the brain would migrate at start, which the runtime role cannot do. `warn` `embedded_database` (`fail` with `--for live`): `DATABASE_URL` is unset, so every command uses the embedded on-disk database (SEC-9). `fail` `database_migrate_invalid` | `docs/database_roles.md`, "Using the runtime role" |
| `database.reachable` | One read answered within the limit. `fail` `database_refused_connection`: the server answered and refused (the login or the database name; SQLSTATE class 28 or 3D). `fail` `database_unavailable` or `timed_out`: no answer. Both carry the error's class and plain code, never its message | Section 7; check the database is up and the variable points at it |
| `database.schema` | The schema gate's comparison (tables, columns, enum labels; not constraints, indexes or triggers). `fail` `schema_behind` lists up to ten missing names and the total. `fail` `schema_not_visible`: tables exist and this role sees none of them | `schema_behind`: section 1, `pnpm db:migrate` as the owner role, then `pnpm db:grant-runtime`. `schema_not_visible`: `pnpm db:grant-runtime` as the owner role |
| `database.role` | `pass`: the session is not the owner or a superuser, the runtime-role check (`docs/database_roles.md`, "What the check refuses") finds no problem with the tables' one owner taken as the owner role, and the session holds every grant the grant statements give: `SELECT` on every table `src/db/schema.ts` declares, `INSERT` and `UPDATE` on those the public processes write (except `UPDATE` on the append-only tables), `USAGE` and `SELECT` on the sequence behind each declared identity column (`audit_events.id`, `negotiation_events.id`), and `USAGE` on the schema. A table in `public` that the code does not declare is neither judged nor named. `fail` `session_is_owner_role`, `session_is_superuser`, `session_is_member_of_owner`: connect as the runtime role. `fail` `runtime_role_has_no_grants`, `runtime_role_missing_privileges` (up to ten `table.PRIVILEGE` or, for a sequence, `table.column.PRIVILEGE` names and the total): no call could be stored. `fail` `runtime_role_unsafe` lists the check's problem codes. `unknown`: no table in the catalog, several table owners, or role names the check cannot take. `skipped`: the embedded database | Connect as the runtime role; re-run `pnpm db:grant-runtime` as the owner |
| `database.clock` | `fail` `stored_call_in_future`: the newest `calls.started_at` of a call that is not simulated is more than 5 seconds after now (CR2-2; the caps do not count simulated calls). `warn` `database_clock_differs`: the server's clock and this computer's differ by more than 5 seconds. It cannot see a clock jump that came and went without a call | Section 6b. Editing stored rows needs Bobby's word |
| `spool.directory` | The spool directory (`SPOOL_DIR`, else `var/spool`) exists and its permission bits allow this user to read, write and enter it. Nothing is written to prove it, so a read-only file system, a full disk, or a file system without hard links (which the brain checks at start by writing a probe file) is not seen. `warn` `spool_directory_missing`: it does not exist yet and can be created (the brain creates it). `fail` `spool_directory_not_creatable`: it does not exist and the permissions above it do not allow creating it | Fix the path or its permissions |
| `spool.lock` | What a brain started on this directory would be told now, from the lock module's own read-only inspection (nothing is taken). `pass`: no lock. `warn` `lock_left_by_unclean_stop`: the next start on this host takes it over. `lock_held_by_live_process`: a brain is running there (or the pid was reused); the line gives the pid. It is `warn` in both modes: expected if you are checking a running system, a failure if you are about to start one. `--expect-brain stopped` makes it `fail`, `--expect-brain running` makes it `pass`. `fail` `no_brain_running`: `--expect-brain running` and no brain there. `warn` `another_brain_is_starting`. `unknown` `lock_holder_unprovable`: another host or pid namespace. `fail` `lock_takeover_blocked_by_breaker_files`, `lock_unreadable`, `lock_is_symbolic_link`: a start is refused until a person acts. With `--for live` every other state in which a start would be refused is `fail` (starting, unprovable, breaker files, unreadable, a link) | Section 5a, before removing anything |
| `spool.breakers` | The count of files named `brain.lock.*.break*`. `warn`: they stand there and do not block a start. `fail` `breaker_files_block_start`: they are what refuses it | Section 5a, step 3 |
| `spool.pending` | Records replay would import now, and unreadable lines, counted with the spool's own read. `fail` `check_threw`: a sidecar file is damaged | Section 5: `pnpm spool:replay` |
| `config.business` | `config/business/business.yaml` loads and validates | `config/business/README.md`. The line gives the error's class only (the loader's message can quote the file); the failing paths are in the `ConfigError` message, which no command prints. The failing path will be printed here once `ConfigError` carries its paths (wave 3, in work 2026-11-21) |
| `config.facts` | Which facts are still unknown. `gating` (Q-01, Q-04, Q-12): business name, timezone, hours, transfer number; these fail with `--for live`. `on_safe_default` (Q-02, Q-03, Q-06): services, service area, emergency policy, the built-in emergency script. Which questions gate is decided in `src/services/preflight/checks_business.ts`; a test ties the cited ids to the register | Answer the question in `docs/decisions/open_questions.md`, then fill `business.yaml` |
| `config.appointments` | Whether self-service booking is on (`scheduling.enabled`). The configuration has no appointment types | Q-08 |
| `gate.last_run` | The last line of `docs/status/gate_runs.jsonl` against this working tree. `pass`: it passed on HEAD, or only records changed since (the gate record, `docs/sessions/`, `knowledge/`, `stages/*/output/`; the list is `GATE_DOCUMENT_PATHS` in `src/services/preflight/checks_gate.ts`, and `GATE_READ_PATHS` beside it names what a test reads and is therefore never a record), and no tracked file other than a record has uncommitted changes. Every other path counts as not gated, the rest of `docs/` included, because tests read documents there. `warn` `head_differs_from_gated_commit` (how many other paths changed), `working_tree_has_changes`, `gated_commit_not_an_ancestor`. `warn` `working_tree_not_compared`: more than 200 tracked files have changed times (a copied tree), so contents were not compared; run `git status` once, which refreshes the index, and run this again. `fail`: the last run did not pass completely. `unknown`: no readable record, no git, or this directory is not the top of its own git working tree | Run `pnpm ci:local --record` on a clean tree and commit the record |

Known limits. The gate line reads git with plumbing commands that write neither the index nor an object; it does not
see a change of a file's executable bit alone, and it does not look at untracked files. The role line
trusts the catalog of the database it is connected to. A `free` or `takeover` answer on the lock line is
the state at that moment, not a promise about a later start.

## 12. The follow-up clock (`pnpm clock`)

Written 2026-11-25 from `src/cli/clock.ts`, `src/services/follow_ups/clock_loop.ts` and `src/db/session_lock.ts`.
**Tested in simulation, and as a process on one throwaway PostgreSQL 17 server of this computer**
(`tests/postgres/clock_lock.pgtest.ts`, `clock_process.pgtest.ts`). Never run against a deployed database.

It runs the follow-up engine once a minute: at once again while a pass says there is more, at most ten times,
then the minute. Every function ships off; with nothing on it queues nothing new, but it does carry out rows
queued earlier. The engine's only sender is the local outbox. "Run the follow-ups now" on the Waiting and sent page stays.

**Before the first start**

1. As the owner role: `pnpm db:migrate`, then both `pnpm db:grant-runtime` lines (`docs/database_roles.md`), the
   runtime role's and the office role's (`--office`).
2. **Stop `pnpm deliver`, and keep it stopped**, on every computer: one from code older than migration 0018 sends
   and records nothing.
3. With `DATABASE_URL` as the office role, the same `SITE_LINK_SECRET` as the website, the admin and the worker, and the
   same business file as the admin (`config/business/business.yaml`; leave `ADMIN_BUSINESS_CONFIG` unset there), start
   `pnpm clock`. With another key or file it writes other words from the same record, and the worker then never sends
   them. The file is read once, at start: **start the clock again after changing it.** Wait for one good pass (the pages say "Last ran
   less than a minute ago").
4. Read the outbox on the Follow-ups page. Only then decide whether `pnpm deliver` may start. What was
   queued before `DELIVERY_SINCE` is never sent, whatever date the outbox gives it (Q-63, the cautious answer, Bobby's
   to change); what was queued after it may go. The dry run does not list what is never sent.
5. Keep `CARRIER_TEXT_REPLIES` off until FL-104 is settled (ten quiet minutes after its last reply, a carrier that
   may still send reads as "Test mode"), and `DELIVERY_FOLLOW_UPS` off until FL-119 is.

**What it says.** One clock per database: an advisory lock on a session of its own.

| Line | Exit | What to do |
|---|---|---|
| `clock: running, one pass a minute; every function ships off` | runs | Nothing. An empty pass says nothing more |
| `clock: <total> <n>, ...` | runs | What a pass did |
| `clock: pass failed (<kind>...); next in <n> s` | runs | It waits 60, 120, 240, 480, then 600 s; one good pass resets it. `switches_unreadable`: grants or schema. `database`: section 7. `unexpected`: a fault in the code, or (`errors <n>`) every row it took failed |
| `clock: routines due <n>, folded <n>, paused_unreadable <n>, errors <n>` | runs | Routines (D-156): runs marked due for the owner server; `folded`: due again while the last run still waits or runs; `paused_unreadable`: a routine whose zone cannot be read was paused, not guessed |
| `clock: routines failed this pass; next pass tries again` | runs | The follow-ups' pass went on. Check the role's grants on `owner_routines` and `owner_routine_runs` (the `--office` grant line after migration 0022) |
| `clock: heartbeat_failed` | runs | The follow-ups go on; the pages will not know. Check the role and the migration |
| `clock: DATABASE_URL is required: ...` | 1 | Set it; the embedded database belongs to the brain's process |
| `clock: another clock is already running on this database; this one stops` | 1 | Leave the other one, or stop it first. If nobody runs one, look for who holds the lock in `pg_locks` |
| `clock: refusing to start: this database role may not record the clock's run; connect as the office role` | 1 | Use the office role; run the `--office` grant line again after a migration. The same line is printed when the database goes away at that moment: check that it is up first |
| `clock: the lock session was lost; stopping. Start it again with pnpm clock` | 1 | The database restarted or the session was ended. Start it again |
| `usage: pnpm clock` | 2 | It takes no argument |
| (a signal: Ctrl-C, SIGTERM) | 0 | The pass under way is finished and recorded first |

**Routines (D-156).** The clock only marks a routine's run due. `pnpm owner:server` with a model carries it out (each
minute) as an assistant task whose sends and payments wait in Approve. A routine missed while the computer was off runs
once on wake. The phone and the `/routines` page say "the clock is not running" or "the assistant is not running" when
a routine has not moved for 10 minutes.

**After a database restart start it again.** Nothing restarts it on this computer; the pages say "The clock is not
running" after 15 minutes of silence, and warn after 10 minutes without a good pass. Connect straight to the
server, not through a pooler that swaps sessions: the clock then finds its lock gone before its next pass and
stops.

It can run for months: an empty pass writes nothing that stays (no audit row; the heartbeat is one row, rewritten).

**"Sending: not known" and "Test mode".** `off` never goes over `on`: a silent sender is not a stopped one. Ten
minutes after a worker's last `on` the pages say "Sending: not known", and "Test mode" does not come back by itself.
It comes back only like this: stop **every** sending program on every computer (`pnpm deliver`, `pnpm carrier`), then
as the owner role `DELETE FROM process_heartbeats WHERE name = 'delivery_worker';`, then start the worker with its
switches off. Deleting the row while a sender still runs would let an `off` worker speak for it. A real send attempted
in the last ten minutes, by the worker or the carrier, also keeps "Test mode" off the pages.

The delivery worker records `on` before it sends anything, or `off` when all four of its switches are off
(`DELIVERY_OUTBOUND_MESSAGES`, `DELIVERY_FOLLOW_UPS`, `DELIVERY_OWNER_ALERTS`, `CARRIER_TEXT_REPLIES`). When it cannot it
says `deliver: refusing to send. Its state cannot be recorded; ...` and exits 1 without sending. **Give
`pnpm carrier` and `pnpm deliver` the same settings**: text replies are sent by the carrier, and the worker can
only speak for the settings it was started with.

## 13. The approvals page (`/approvals`)

Written 2026-11-29 from `src/services/office/approvals.ts`, `src/http/admin/routes_approvals.ts` and
`src/http/admin/approval_actions.ts`. **Tested in simulation only** (PGlite, fakes); nothing real was sent.

One queue of everything that waits for the owner's yes: **money first** (a message that carries a document, an
automatic message that carries money, a buyer request), **then messages** (other drafts, automatic messages,
campaigns, proposed facts), **then the Assistant**; oldest first inside each group. Each item says what happens
if you do nothing, and its end where it has one. A source that cannot be read is named ("Could not load
messages"), never shown as empty. Buyer requests, proposed facts and the Assistant's lines are links to their
own pages; they are not answered here.

A yes covers exactly what was shown: every form carries the hash of what is on the screen and, for a message
with a document, the document's kind, id, version and write time. Anything that moved since — other words,
another address, a new version, one person fewer in the audience — is refused with "This changed since you saw
it. Look again." and nothing is written. Two clicks give one answer; the second says "Already answered." **Change**
appears only for a message without a document: it edits the words while the message waits, and every older form
of it is then refused as changed. The button always reads "Approve"; the line beside it says what is known of
sending, and the foot says the same. Under the list, "Lately answered" shows the last ten answers, each with its
own delivery record's words.

**A tool that posts to the inspection server must send this server's own `Origin` header** (and, when it sends
`Sec-Fetch-Site`, exactly `same-origin`), or the write is refused with 403, the body unread and nothing written
(FL-74). The pages' own forms send it: the referrer policy is `same-origin`, so a browser names the page it
posts from, and another site's page cannot forge that.
