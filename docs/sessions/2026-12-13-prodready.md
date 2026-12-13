# Session 2026-12-13: lane prodready (phone API, app and computer side, production readiness)

Branch `claude/prodready-1797132572`. Decision D-159. Limitations FL-210 to FL-219. No migration.

Scope: re-review leftovers R1, R2, R5, R6; FL-161 Host check; FL-162 rate limits; request ids, graceful
shutdown and structured error logs on the phone API; mobile production config (app.config, eas.json,
error boundary, offline, accessibility, npm audit); CI config check; `docs/runbooks/phone_production.md`.

## Log

- R1/R6: `tests/integration/phone_api/key_file.test.ts` written first: 4 R1 tests red against the old
  `pairingKeySource` (kept the first key for life), 3 R6 tests green before and after (they pin the
  outcome; the atomic write is by construction: temp file `wx` 0600, fsync, `link`, unlink). After the
  change: key_file + cli tests 12 passed, exit 0.
- R5: `tests/integration/db/migration_check.test.ts` first (module absent: red), then
  `src/db/migration_check.ts` (journal vs `drizzle.__drizzle_migrations` by `created_at`, unreadable
  refuses) wired into `pnpm phone:api` start as plain EnvError lines. 4 passed.
