# 2026-12-13 — review fixes on `claude/myco-gaps-integration` (D-161, FL-220 to FL-229)

Goal: fix, test-first and without loosening a test, the findings of the independent review
`stages/07_review/output/2026-12-13-myco-gaps-review.md` (F-1 to F-11), and every failure of the full
vitest run except BR-9 and BC-9 (they fail only because this container runs as root). No new migration:
role grants are statements (`src/db/runtime_role.ts`), as for the phone tables (D-153).

## Log

- F-1: the orchestrator had already fixed the journal; a test now holds `when` strictly increasing with
  `idx` and the tags in order (`tests/integration/db/migration_check.test.ts`); it fails on the old 0024 time.
- F-2: public no-access list (statement 9 of the public kind), checker problem `reads_owner_records`, kind
  passed to `checkRuntimeRole`; schema gate and preflight skip those tables as they skip the phone tables
  (found while testing: without it the brain's schema gate would have refused to start). Traced the public
  entry points with an import walk: only `pnpm deliver --approve` touches one (the style learner), which
  already failed there quietly. `connections` and `connection_busy` stay readable (booking).
- F-3: `visitPayload` rebuilt from the stored target on a yes; the target also keeps the calendar name and
  time zone the words were made with.
- F-4: the admin fixture gets the style port; 29 POSTs; GET and refused POSTs checked against every table.
- F-5: `GrantVault.exclusive` (file lock, O_EXCL, stale after 2 minutes or a dead pid; in-memory chain for
  the memory vault) around refresh, connect's write and disconnect; refresh writes back only while the row
  is connected. Google's docs say revocation removes all scopes granted to the project: so Gmail and
  Calendar do not revoke while the other is connected (`shared_grant_kept`), and the admin page and the
  phone's confirm sheet say they share one Google permission. Research addendum in
  `docs/research/2026-12-13-connections.md`; contract line updated.
- F-6: Gmail label default "Gandalf" (looked up at connect and at sync), never INBOX; with none, nothing
  is read and the note says how. `recordInboundMessage(..., { stop_needs_exact_contact })` holds a STOP as
  uncertain, with a task, unless one contact's stored address is exactly the sender.
- F-7: `src/services/retention_connections.ts` (erasure by `target.to`, appointment, invoice address);
  `purgeExpiredPersonalData` runs the connections' 30-day purge with its own audit row. FL-198 closed.
- F-8 to F-11: push `stop()` awaits the beat; 2 MB cap while streaming; spelled numbers and spoken emails
  stripped, reviewer's leak cases as tests on `extractFeatures`; parser asks instead of merging days, asks
  about today/tomorrow at the ends, reads "every 15th", refuses "every 2nd week".
- Full-run failure fixed: `preflight_db_reads` counted 2 phone tables (5 since D-158; 12 with D-161).
- Found on a real PostgreSQL 16 and not fixed (needs a decision): the office role has no DELETE, but the
  admin's connection read/turn-off/disconnect and the style page delete rows (42501). Filed as FL-227.

## Commands and results (Node 26, this machine)

| Command | Exit | Result |
|---|---|---|
| `pnpm lint` | 0 | 1969 files, no fixes |
| `pnpm typecheck` | 0 | |
| `pnpm boundaries` | 0 | import boundaries: ok |
| `pnpm db:generate` | 0 | "No schema changes, nothing to migrate"; tree clean |
| `pnpm test:pg` (throwaway PostgreSQL 16, 127.0.0.1, trust auth, under /tmp, deleted after) | 0 | 33 files, 167 passed, 1 skipped |
| `npx vitest run --maxWorkers=3 tests/security tests/unit tests/integration` | 1 | 752 files; 13245 passed, 24 skipped, 2 failed: BR-9 and BC-9 only (root in this container) |
| `npm run typecheck` in `mobile/` | 0 | |
| earlier full run `npx vitest run --maxWorkers=4` (/tmp/full.log, before these fixes) | 1 | 13769 passed, 3 failed: BR-9, BC-9 and `preflight_db_reads` (fixed here) |
| `npx jest --maxWorkers=1` in `mobile/` | 0 | 16 suites, 302 passed |

## What is left

- FL-227 (office role and DELETE) needs a decision.
- Re-run `pnpm db:grant-runtime` for the public role on every real database (FL-220).
- Nothing here ran against Google, Intuit, Expo or a phone; nothing was pushed.

## Addendum: FL-227 closed (D-162, FL-230 to FL-234)

Orchestrator's decision: the office role gets `DELETE` on exactly the tables its code paths delete from, with a
named exception in the checker; the public role gets nothing new.

- Traced with an import walk (type-only imports left out) from `admin_server`, `clock`, `deliver`, `seed` and
  `negotiation_policy`, searching for `.delete(` and `delete from`: the admin reaches DELETE on
  `connection_busy`, `connection_drafts`, `connection_invoices`, `connection_seen` (records.ts, sync.ts) and
  `writing_style_observations` (style.ts, style_learn.ts); `deliver --approve` the last one; the clock none.
  `retention_photos` is reached by the admin only for its read (`removedPhotoFiles`); `pnpm connect`,
  `retention:purge` and `contact:delete` run as the owner.
- Test first: `tests/postgres/office_delete_role.pgtest.ts` failed on PostgreSQL 16 with 42501 on
  `connection_drafts` (Read now's purge) and `writing_style_observations` (learning) before the change.
- `OFFICE_DELETE_TABLES` (runtime_role_check.ts); statement 10 (`GRANT DELETE` for office, `REVOKE DELETE` for
  public), `STATEMENT_COUNT` 10; `officeDeleteTables()` refuses an undeclared, append-only, phone or agent
  table; checker: `excess_table_privileges` skips DELETE on the five, new `deletes_office_records` for the public
  kind (in `FIXED_BY_GRANTS`). Found while testing: the preflight's query splitter turns every `$n`, comments
  included, into a parameter, so the SQL comments name no `$n`.
- Expected counts updated from 9 to 10 statements; three "every privilege" cases (pg_write_all_data, member of
  the owner) now also list `deletes_office_records`. No test was loosened.

| Command | Exit | Result |
|---|---|---|
| `pnpm lint` | 0 | 1970 files, no fixes |
| `pnpm typecheck` | 0 | |
| `pnpm boundaries` | 0 | import boundaries: ok |
| `npx vitest run --maxWorkers=3 tests/security tests/unit tests/integration/db tests/integration/connections` + admin/phone style and connections, `db_grant_runtime`, `preflight_db_reads` | 1 | 444 files; 9514 passed, 1 skipped, 2 failed: BR-9 and BC-9 only (root in this container) |
| `vitest run --config vitest.pg.config.ts tests/postgres/office_delete_role.pgtest.ts` before the change | 1 | 5 failed: 42501 on DELETE as the office role |
| `pnpm test:pg` (throwaway PostgreSQL 16, 127.0.0.1, trust auth, under /tmp, stopped and deleted after) | 0 | 34 files, 172 passed, 1 skipped |

Left: re-run `pnpm db:grant-runtime --office` on every real database (FL-230). Nothing was pushed.

## Addendum: re-review fixes (D-163, FL-235 to FL-239)

From `stages/07_review/output/2026-12-13-myco-gaps-re-review.md`. Each fix was written test first, and each new
test failed before its change. No test was loosened. One existing test changed its expectation because the
behaviour was asked to change: the F-6 STOP test expected a mixed-case stored address to be held. It now
expects that address to opt out (N-4), and it adds a shared address that is held.

- **N-1.** `disconnect.ts`: both Google disconnects take the vault lock `google` around the work, and the
  connection's own lock inside it. The sibling is read inside the locks and counts only when it is `connected`
  with a readable sign-in. The row is checked again under the lock. Tests: the two disconnects run concurrently
  and revoke exactly once. A `needs_reconnect` sibling, and a connected sibling with no saved sign-in, both
  revoke. Before the change, all three gave `shared_grant_kept`.
- **N-2.** `vault_file.ts`: `breakStaleLock` and `breakerName`. A lock is removed only by the holder of
  `<lock>.<sha256 of its text>.break`, made with O_EXCL, and only after reading that the lock is unchanged.
  Nothing is renamed. Crashed breakers are passed over, three levels at most. A release goes through the same
  function. Lock text gains a `host|pid-namespace` line. A lock or breaker file that is empty or written
  elsewhere is judged by age only. Tests: a breaker at work blocks takeover, and a dead one is passed over. A
  changed lock is never moved (same inode). A lock from another computer waits for the stale age. An empty lock
  or breaker is not taken. Manual probe (not committed, deleted after): six `tsx` processes on one folder, 60
  rounds each, with dead locks planted at random. Over 3 runs the counter reached 360 of 360, there was never
  more than one holder, and no files were left.
- **N-3.** `retention_connections.ts`: `select` builds the conditions and `previewConnectionErase` counts
  them. `DeletionCounts` gains `connection_drafts`, `connection_invoices`, `connection_drafts_kept` and
  `connection_invoices_kept`. These go in the `contact_deleted` tombstone and in `previewContactDeletion`. A
  visit draft is matched by `coalesce(target->>'appointment_id','')`. Tests: dry run equals real for the
  existing case. The shared-address case: the visit is deleted, and the reply, her reminder and her invoice
  are kept and counted. The tombstone carries the counts and no address. Erasing the partner then deletes the
  rest.
- **N-4.** `inbound_messages.ts`: a STOP needs exactly one contact, whose stored address equals the sender's
  in lower case.
- **N-5.** `pnpm connect` usage text: `default: a label named "Gandalf"; none means nothing is read`.
- **N-6.** `personal.ts`: `PERSONAL_TEXT_MAX` is 8000, and text over it returns "". The `SPOKEN_EMAIL` chains
  are bounded (`{0,8}` and `{1,8}`, with words at most 64 characters). 200 KB took 6.6 s before. Now it returns
  at once, and 8000 characters of the lookalike takes about 5 ms.
- **N-7.** Not changed; it fails closed.
- **CI on PR 2.** `mobile/scripts/check_config.mjs`: `MUST_BLOCK` is now READ_EXTERNAL_STORAGE and
  SYSTEM_ALERT_WINDOW. The new `MUST_ALLOW` holds RECORD_AUDIO, and the check fails if it is blocked.
  `tests/security/ci_workflow.test.ts` reads both lists. Neither it nor `src/cli/ci_local.ts` pinned the old
  list. Before the change, `config:check` exited 1 for all three variants ("not blocked" and "asks for"
  RECORD_AUDIO).

| Command | Exit | Result |
|---|---|---|
| `pnpm lint` | 0 | 1970 files, no fixes |
| `pnpm typecheck` | 0 | |
| `pnpm boundaries` | 0 | import boundaries: ok |
| `npx vitest run tests/security tests/unit --maxWorkers=3` | 1 | 412 files; 9182 passed, 1 skipped, 2 failed: BR-9 and BC-9 only (root in this container) |
| `npx vitest run tests/integration --maxWorkers=3` | 0 | 339 files passed, 1 skipped; 4077 passed, 23 skipped |
| `npm run typecheck` in `mobile/` | 0 | |
| `npx jest --maxWorkers=1` in `mobile/` | 0 | 16 suites, 302 passed |
| `EXPO_OFFLINE=1 npm --prefix mobile run config:check` | 0 | development, preview, production ok (exit 1 before the change) |
| `pnpm test:pg` (throwaway PostgreSQL 16, 127.0.0.1:55463, trust auth, under /tmp, run as postgres, stopped and deleted after) | 0 | 34 files, 172 passed, 1 skipped |

Left: FL-235 to FL-239. A new independent review of these commits is needed (invariant 10). Nothing was pushed.
