# Re-review: claude/myco-gaps-integration after the review fixes (F-1 to F-11, D-161, D-162)

Date: 2026-12-13. Reviewer: independent. I wrote none of the code under review (invariant 10).
Scope: `git diff de67e080..1f9f81b5`. That covers commits d16ee730 to fb32af56 (fixes for F-1 to F-11), the merge of `origin/main` (9d62ba49), and 1f9f81b5 (office DELETE on five tables, D-162, FL-227). The first review is `stages/07_review/output/2026-12-13-myco-gaps-review.md`.

Everything here is simulation-layer only, plus one throwaway PostgreSQL 16 cluster. Nothing ran against Google, Intuit, Expo, a phone, staging or production.

## What was run (Node 26, this machine)

| Command | Result |
|---|---|
| `pnpm test:pg` on a throwaway PostgreSQL 16 cluster (127.0.0.1:55433, trust auth, under /tmp, stopped and deleted after) | exit 0: 34 files, 172 passed, 1 skipped |
| `npx vitest run --maxWorkers=2` on migration_check, runtime_role (unit), runtime_role_check, connections/services, admin_auth, admin_connections, phone_api/push, phone_api/connections, connections/apis, connections/oauth, style/personal, recurring/parse, preflight_db_reads, db_grant_runtime | 14 files, 264 passed |
| `npx vitest run --maxWorkers=2 tests/security tests/unit/{style,recurring,connections}` plus retention_age and retention_full_scan | 1117 passed, 1 skipped, 2 failed. The failures are BR-9 and BC-9: this container runs as root, so mode 0444 does not stop reads. Same as before |
| `pnpm boundaries`, `npx tsc --noEmit` | ok, exit 0 |
| My probe on real PostgreSQL 16 (scratch database through `tests/postgres/support.ts`): `has_table_privilege` on every public table after the office grant, after the public grant, after office then public, after adding new tables, and with a stray DELETE grant | see "Role statements" below |
| My probe: six processes sharing one `FileGrantVault` folder, 60 rounds each, with dead-pid stale locks planted, a non-atomic counter, and a holder log; run 3 times | counter 360/360 every run; never more than one holder |
| My probe (vitest, in-memory vault, fake Google): Gmail and Calendar disconnected at the same time; Gmail disconnected while Calendar is `needs_reconnect` | see N-1 |
| My probe: `stripPersonal` on the reviewer's cases and on 40 KB to 800 KB inputs; `parseRoutine` on F-11's cases and variants | see F-10, F-11, N-6 |

All probes were in /tmp and are deleted. No repository file was changed except this report.

## Per-finding status

| Id | Status | Evidence |
|---|---|---|
| F-1 | **Fixed** | `src/db/migrations/meta/_journal.json:169`: 0024 `when` is 1797133261034, above 0023's 1797133261033. `tests/integration/db/migration_check.test.ts:34` requires `when` to strictly increase with `idx` and the tags to stay in order. It passed. Caveat (already in the first review, not re-filed): a database migrated with the old 0024 time has a newer `created_at` row for 0023. drizzle would re-run 0024 there and fail on CREATE TABLE. Such databases are lane or dev databases; rebuild them. |
| F-2 | **Fixed** | `src/db/runtime_role_check.ts:24-40` adds PUBLIC_NO_ACCESS_NAMES and the `writing_style_` prefix. `src/db/runtime_role.ts:159-167,233` makes statement 9 revoke ALL on them for the public kind. The checker reports `reads_owner_records` (`runtime_role_check.ts:305-314`). On PostgreSQL 16, after the public grant the role has no SELECT on connection_drafts, connection_invoices, connection_seen, owner_routines, owner_routine_runs, writing_style_observations or writing_style_settings. `connections` and `connection_busy` stay readable. The schema gate (`schema_check.ts:37-55`) reads those tables' columns from pg_attribute; `missingSchemaColumns` as the public role returned `[]`. |
| F-3 | **Fixed** | `src/services/connections/drafts.ts:304-323` rebuilds `visitPayload` from the stored target (calendar name, time zone, title, details, place) and the appointment's verified times. It refuses with `changed` on any difference, on a missing name or zone, or on a malformed location. The test in `connections/services.test.ts` (F-3 block) passed. |
| F-4 | **Fixed** | `tests/integration/http/support.ts:231-234` passes `stylePort(deps)`. `admin_auth.test.ts:281` expects 29 POSTs, and the five `/settings/style/*` writes are in the write list (`:330-334`). Passed. |
| F-5 | **Fixed** (residual N-1, N-2) | `src/adapters/oauth/vault_file.ts:251-333` is an O_EXCL lock file with stale takeover. `tokens.ts:76-117` does the read, refresh and write under the lock, and writes only while the row is `connected` (`:99`). `disconnect.ts:67-93` runs revoke, remove and record under the lock; `connect.ts` writes under it. The six-process stress kept exclusion and lost no update. The shared Google grant is handled (`shared_grant_kept`) and explained on the admin page and in the phone confirm sheet. The sibling check races, though: see N-1. |
| F-6 | **Fixed** (residual N-4, N-5) | `sync.ts:172-187` reads no INBOX by default: it uses a "Gandalf" label or reads nothing and says how to set one. `connect.ts` stores the label found. A STOP is honoured at once only on an exact stored-address match (`inbound_messages.ts:140-145`); otherwise it is held with a task. Tests passed. The exact match is not authentication (FL-224 says so); see N-4. |
| F-7 | **Fixed** (residual N-3) | `src/services/retention_connections.ts` erases drafts by `target.to` or the contact's appointment ids, and invoices by customer email. It is called from `retention_erase.ts:120`. `retention_age.ts` runs `purgeOldConnectionRecords` inside the purge, with its own audit row. Both are tested in `connections/services.test.ts:953-1075`, including "nobody else's". |
| F-8 | **Fixed** | `src/owner/push/notifier.ts:134-155`: `stop()` sets `stopped`, clears the timer and awaits the running beat, and `beat()` refuses after stop. `phone_api_server.ts:207` awaits it. Tested in `phone_api/push.test.ts`; passed. |
| F-9 | **Fixed** | `src/adapters/oauth/http.ts:54-84`: a declared length over 2 MB is refused unread, and the stream is cancelled once it passes 2 MB. The Gmail, Calendar and QuickBooks adapters all read through it. Tested in `connections/apis.test.ts`; passed. |
| F-10 | **Fixed** | `src/domain/style/personal.ts` header now says the guarantee rests on the vocabulary. Spelled-out phone numbers and spoken emails are stripped, and a number keeps the space before it. My probe: "four one six five five five one two three four" becomes `{number}`, "bob dot smith at gmail dot com" becomes `{email}`, "12 elm street" becomes `{address}`, and a card becomes `{card}`. The reviewer's cases are tests on `extractFeatures`. See N-6 for cost on large input. |
| F-11 | **Fixed** | "every monday at 9am on tuesdays" gives `say_once`. "every Monday at 8 tomorrow check stock" gives `every_or_once`. "every 31st" gives `day_not_in_every_month`. "every 15th" is monthly day 15. "every 2nd week" gives `unsupported_repeat`. "every 2nd monday" is still monthly_weekday. Minor over-asking: "every monday at 9 am remind me what is due today" is asked about. That is safe and recorded in FL-229. |
| F-12 | Not changed (no fix was required) | — |

## Role statements (D-161, D-162): checked on PostgreSQL 16

- **Office grant.** DELETE is held on exactly `connection_busy`, `connection_drafts`, `connection_invoices`, `connection_seen` and `writing_style_observations`. TRUNCATE is held nowhere. Only the five `owner_agent_phone_*` tables are unreadable. `checkRuntimeRole(..., "office")` gives `[]`.
- **Public grant.** DELETE and TRUNCATE are held nowhere. The seven owner-record tables and the phone tables are unreadable. The check gives `[]`.
- **Office grant, then public grant on the same role.** DELETE is taken back (statement 10's REVOKE). The pg test `office_delete_role.pgtest.ts:306` also covers this.
- **Statement order.** Statement 3 grants only SELECT, INSERT and UPDATE, and the default privileges carry no DELETE. So a re-grant cannot add DELETE anywhere. Statements 9 and 10 come after the broad grants. For the office kind, statement 10's tables are disjoint from statement 9's.
- **A stray `GRANT DELETE ON contacts` to the office role.** `applyRuntimeGrants` refuses before applying, with `excess_table_privileges`. The `$5` exemption at `runtime_role_check.ts:282` covers the five names only, by exact name. For a public role, DELETE on the five is `deletes_office_records`.
- **Preflight.** `src/services/preflight/db_reads.ts:155` calls `checkRuntimeRole` with the default `public` kind. That is right: preflight checks the brain's role.

## New findings

### N-1 minor: Gmail and Calendar disconnected at the same time both keep the Google grant, so Google is never told
- File: `src/services/connections/disconnect.ts:64` (`googleSibling` is read before, and outside, the lock), `:67` (`kit.vault.exclusive(name, ...)` is keyed by the connection's own name), `:44` (any state but `disconnected` counts as a live sibling).
- Evidence (my probe, fake Google, in-memory vault): `Promise.all([disconnect gmail, disconnect calendar])` gave `{"a":"shared_grant_kept","b":"shared_grant_kept","revoked":[],"gmail":"disconnected","cal":"disconnected"}`.
  - Both rows end disconnected and both grant files are deleted.
  - No revoke reached Google.
  - Each note tells the owner to disconnect the other one as well, which he has just done. The admin page and the phone sheet say "the last of the two to go ends Google's permission", and here neither does.
  - Separately, Gmail disconnected while Calendar is `needs_reconnect` also gave `shared_grant_kept`. If Calendar's own refresh token is dead (for example, expired), a later Calendar disconnect revokes with a dead token, and Gmail's still-valid token is never revoked.
  - The owner can trigger this from the admin page and the phone at the same moment. It is not a leak: the local grants are gone and the provider grant is unused. But the result contradicts what the owner is told.
- Fix:
  - Serialize the two Google disconnects on one Google-wide lock (for example `exclusive("google", ...)` around the sibling check, revoke, remove and record), and read the sibling inside that lock.
  - Count a sibling only when its state is `connected` and its grant file reads ok. Otherwise revoke with this connection's token.
  - Add a test that runs both disconnects concurrently and expects exactly one revoke.

### N-2 nit: the stale-lock takeover can, in a three-way race, let two holders in
- File: `src/adapters/oauth/vault_file.ts:297-333` (`clearStale`), `:197-206` (`deadProcess`).
- Evidence (code reading; not reproduced: my six-process stress kept exclusion over 1080 entries):
  1. Waiter A judges a dead lock T1 stale.
  2. Before A's `renameSync` at `:312`, waiter B removes T1 and C creates a live lock T2.
  3. A renames T2 aside, sees it differs, and puts it back with `linkSync` at `:320`.
  4. Between that rename and the link, the lock path is free. A fourth waiter D can take it with O_EXCL. A's link then fails with EEXIST, and C and D both believe they hold the lock.

  This needs a stale lock plus at least three waiters on one connection. Two related limits are recorded in FL-221 but worth knowing:
  - PID reuse makes waiters refuse with "busy" until the 2-minute stale age. In a container restarted as PID 1, the new process sees its own pid on the old lock.
  - A vault folder shared across PID namespaces (containers) would see a live holder as ESRCH and take its lock at once.
- Fix: optional. Never put a moved lock back. Instead, compare the lock's text with `readFileSync` immediately before an atomic rename-and-verify, and if the text has changed, leave it in place and retry. Or switch to `flock` through a small helper. At least say in FL-221 that the vault folder must not be shared across containers.

### N-3 minor: erasure matches drafts and invoices by a contact's email, which may be a merely stated one
- File: `src/services/retention_connections.ts:30,40,70`.
- Evidence: `eraseConnections` deletes every `connection_drafts` row whose `target.to`, and every `connection_invoices` row whose `customer_email`, equals the erased contact's email, trimmed and lower-cased. That address can be one a caller stated, or one shared by two contacts (for example a household or a business mailbox). Erasing contact A then deletes contact B's waiting reply, reminder drafts and invoice rows.
  - `retention_erase.ts` already refuses this for phone numbers: "a merely stated number may be someone else's".
  - The data lost is a copy (it comes back at the next Read now) or a waiting draft (lost, and the owner is not told).
  - The erase counts are also dropped. The result of `eraseConnections` is not in `DeletionCounts`, the tombstone audit, or the inspection dry run (`inspection.ts:410`, "keep the conditions in step").
- Fix: delete by email only when no other live contact holds the same address. Otherwise blank the address in this contact's rows or hold them for the owner. Add the drafts and invoices counts to `DeletionCounts` and the dry run. Add a test with two contacts sharing one email.

### N-4 minor: the "exact stored address" STOP rule authenticates nothing, and it holds genuine STOPs from mixed-case addresses
- File: `src/services/follow_ups/inbound_messages.ts:140-145`, `src/domain/connections/words.ts:24-27` (`plainAddress` lower-cases the sender).
- Evidence: the sender is always lower-cased before the comparison, so `stored.trim() === address` in effect only checks that the stored email is lower case and unique.
  - A forger writing the exact lower-case address is still honoured. FL-224 says so.
  - A real customer whose email was stored as typed (the test itself uses `Pat.Mixed@Example.test`) has an emailed STOP held. It gets no `message_opt_outs` row, no `cancelQueued` and no STOP confirmation, only a task. The engine still reads the STOP text from `inbound_messages` (`stops.ts:201`, `facts.ts:80-93`), so later automated sends to that address are held. But messages already queued are not cancelled at once.
  - So the rule costs the safe direction something and buys no protection against forgery.
- Fix: compare case-insensitively, as everywhere else (`lower(trim(email))`), and keep the "exactly one contact" condition. If anti-forgery is wanted, read Gmail's `Authentication-Results` (DKIM/DMARC pass for the From domain); that is FL-224's real fix.

### N-5 nit: `pnpm connect` help still says the Gmail label defaults to INBOX
- File: `src/cli/connect.ts:57` (`(the one label whose mail is read; default INBOX)`).
- Evidence: since b182836e the default is the "Gandalf" label, or nothing. The help text contradicts the admin page, `NO_LABEL_NOTE` and FL-223.
- Fix: change the text to `default: a label named "Gandalf"; none means nothing is read`.

### N-6 nit: `SPOKEN_EMAIL` is quadratic on long input without "at"
- File: `src/domain/style/personal.ts:67-68`.
- Evidence (my probe, `"bob dot ".repeat(k) + "at x"`): 40 KB took 262 ms, 200 KB took 6.6 s, and 800 KB took 110 s. The other patterns stay linear (at most 200 ms at 800 KB).
  - Current callers are bounded: samples at 2000 characters (`style.ts:67`), and learned message bodies at the 4000-character outbox limit. So the worst case today is a few milliseconds, all on the owner's side.
  - A future caller on larger text, such as an imported mailbox, would block the event loop.
- Fix: cap the input length inside `stripPersonal` (for example 8000 characters, and learn nothing above that). Or anchor the pattern so that each "dot" chain is scanned once.

### N-7 nit: a leftover table with the `writing_style_` prefix that the code does not declare makes `db:grant-runtime` fail closed for the public role
- File: `src/db/runtime_role.ts:150-156` (statement 9 lists declared tables only), `src/db/runtime_role_check.ts:305-314` (the checker matches every `pg_class` row with the prefix).
- Evidence (PostgreSQL 16 probe): after `create table public.writing_style_extra`, the default privileges let the public role read it. `applyRuntimeGrants(..., "public")` then returns `{ ok: false, stage: "after", problems: ["reads_owner_records"] }` and cannot fix it.
  - This fails closed (no excess privilege is left) and matches the existing phone-prefix design.
  - It shows up only on a database that kept a table from another branch or an older version.
  - An undeclared `connection_*` table stays readable to the public role, because those tables are listed by exact name. That is the intended design, but it is worth knowing.
- Fix: optional. Have statement 9 for the public kind also revoke on prefixed tables found in `pg_class`, or have the refusal name the table.

## Verdict

**Merge after fixes.** All of F-1 to F-11 are fixed, each with a test, and the real-PostgreSQL suite passes, including the D-162 office DELETE grant. That grant is limited to exactly the five tables, and neither the statement order nor a re-grant leaves excess privilege.

Before merge, fix two things:
- **N-1:** Google is never told when both Google connections are disconnected at once, which contradicts what the owner is told on screen. The fix is small: one lock and a state check.
- **N-5:** the stale help text (one line).

N-3 and N-4 should be fixed or filed as FL items before the connections are used for real. N-2, N-6 and N-7 can follow.

Nothing found breaks invariants 1, 3, 4, 6 or 8.
