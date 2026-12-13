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
