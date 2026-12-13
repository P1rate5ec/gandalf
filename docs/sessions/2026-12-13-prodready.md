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
- Phone API hardening. Honest order: `src/owner/phone_api/guard.ts` was written just before its unit test
  (`tests/unit/phone_api/guard.test.ts`, 7 passed first run); `hardening.test.ts` and
  `server_lifecycle.test.ts` were written before the app/server/shutdown changes. Two design changes
  the tests forced: (1) the wrong-token limit first refused before the lookup, which also blocked
  the paired phone (behind Tailscale serve every caller is 127.0.0.1): it now looks up first and
  answers 429 instead of 401 past the bucket; (2) the `/pair` limit first ran before the body was read
  and broke `ask.test.ts` "pair over HTTP with a bad name" (20 malformed bodies): it now costs a token
  only when a code is about to be compared. The v1 log test's exact field list gained `request_id`
  (extended, not loosened). `tests/integration/phone_api` + `tests/unit/phone_api`: 88 passed.
- Live run (throwaway PostgreSQL 16 under /tmp, trust auth, no password, user `claude`, port 54377,
  deleted after): `pnpm db:migrate` exit 0 (20 rows); one migration row deleted, `pnpm phone:api`
  printed "the database has not had every migration (missing: 0020_owner_phone_task_source) ..." and
  exited 1; after `pnpm db:migrate` it started. `curl` Host `localhost:54378` 200,
  `gandalf.tail1234.ts.net` (configured) 200, `evil.example` 421; `x-request-id` present; 32 wrong
  tokens: 30 x 401 then 429 with `retry-after: 2`, each logged as one JSON warn line with request id,
  no token; SIGTERM printed "stopping (finishing requests in flight)", the process ended and the port
  closed. Not observed: a request in flight at SIGTERM, a real Tailscale serve in front.
- R2 (mobile): `mobile/src/__tests__/transport.test.ts` first: 9 of 15 red, then `originOf` in
  `src/api/address.ts` and the origin check in `GandalfClient.send` (also covers photos; a 401 from
  another origin never unpairs). Plain words for `rate_limited` and `wrong_host`. Mobile tsc exit 0;
  jest 9 suites, 215 passed.
- Mobile store config: `mobile/app.config.ts` (variants via APP_VARIANT, build numbers, `allowBackup:
  false`, blocked Android permissions; identifiers stay app.json's placeholder `app.gandalf.owner`),
  `mobile/eas.json` (development, preview, production; no account fields), `mobile/scripts/check_config.mjs`
  (`npm run config:check`: `expo config --type public --json`, EXPO_OFFLINE=1, per variant): exit 0,
  three lines ok. `src/__tests__/app_config.test.ts` 5 passed.
- CI: `tests/security/ci_workflow.test.ts` extended first (3 red: the job's exact steps, the npm line
  list, "runs config:check"), then the mobile job got `npm --prefix mobile run config:check`; 44 passed.
  Every job: no `if`, no `continue-on-error`, a timeout, a fixed name, so each can be made a required
  check (branch protection is Bobby's, on GitHub).
- BR-9/BC-9: left as they are. `test.skipIf(isRoot)` exists in `preflight_spool.test.ts`, but
  `knowledge/decisions.md` records no decision accepting it, and the brief says never to skip a test.
- Error boundary: `mobile/src/__tests__/recovery.test.tsx` first (module absent: red), then
  `mobile/src/ui/Recovery.tsx` (RN parts only; never shows or logs the error's text), wrapped around
  the providers in `src/app/_layout.tsx` and exported as expo-router's `ErrorBoundary`. 3 passed.
- Accessibility: `mobile/src/__tests__/a11y.test.tsx` walks 30 screens (all 29 in `src/screens` plus
  the recovery screen) on the mock computer: tappables need a role and a name, text fields a label,
  text must follow the font size setting (no `allowFontScaling={false}`, no cap below 2x; icon glyphs,
  hidden from screen readers, excepted); WCAG AA 4.5:1 for 20 text pairs in each palette. First run
  found only icon glyphs (excepted, they are hidden) and the Approve card's swipe area (pan handlers,
  not focusable, Approve and Decline buttons beside it; not counted). No screen needed a change.
  Not checked by jest: the swipe card's `accessibilityActions` sit on a view that is not focusable,
  so VoiceOver cannot reach them (the buttons do the same job); real screen-reader use on a phone.
  Mobile tsc exit 0; jest 12 suites, 255 passed.
- `npm audit` (mobile): 22 moderate, 0 high, 0 critical before; all from `glob` (<=14.0.5: three
  advisories) and `minimatch` (7.0.0 to 11.0.7: two), pulled in by jest's tooling and by
  `@expo/fingerprint` (a build-time tool, not in the app bundle). npm's own fix was a downgrade to
  expo 52 / jest-expo 56 (breaks SDK 58). Fixed instead with two `overrides` in `mobile/package.json`
  (`glob@<14.0.6` -> 15.0.3, `minimatch@>=7 <11.0.8` -> 11.0.13), tried first in a copy under /tmp:
  `npm audit` "found 0 vulnerabilities"; `npm ci --ignore-scripts` 0; tsc 0; jest 255 passed; jest
  `--coverage` (the istanbul path that uses glob) ran; `expo export --platform web` (offline) exit 0;
  `@expo/fingerprint` created a fingerprint. Then applied to the worktree: same results. Lockfile
  resolves only from registry.npmjs.org (1109 entries, 0 elsewhere).
- Offline review (mobile): loads show `ErrorView` (offline: "Can't reach your computer", retry);
  the events poll and badges stay quiet offline; nothing stale is shown as current (no cache, by
  design). One wording was not honest: a POST that timed out said "Nothing was sent", though the
  computer may have done it. Tests first (`transport.test.ts`, 1 red), then code `no_answer`:
  "The computer didn't answer in time, so the phone can't tell whether it was done. Look again
  before trying it again." jest 258 passed.
- `tests/unit/cli/ci_local.test.ts` (the local CI stand-in derives its plan from ci.yml): 41 red after the
  new CI step, as its drift tests intend. The stand-in gained a profile for
  `npm --prefix mobile run config:check` (`src/cli/ci_local.ts`) and the test's expected plan, script and
  run order gained the line. 118 passed.
- `pnpm testdrive` passes `PHONE_API_ALLOWED_HOSTS` from the shell to its phone API, like `PHONE_API_HOST`.

## Final gate (2026-12-13)

| Command | Result | Exit |
|---|---|---|
| `pnpm lint` | 1854 files, no fixes | 0 |
| `pnpm typecheck` | clean | 0 |
| `pnpm boundaries` | import boundaries: ok | 0 |
| `vitest run tests/integration/phone_api tests/integration/db/migration_check.test.ts tests/unit/phone_api tests/security --maxWorkers=1` | 34 files: 32 passed, 2 failed; 1028 passed, 2 failed, 1 skipped. The two are BR-9 and BC-9 (root; FL-219). As user `claude`, those two files: 165 passed | 1 |
| `vitest run tests/unit --maxWorkers=1` | 373 files: 372 passed, `ci_local.test.ts` 41 failed (drift tests: the new CI step); after the stand-in fix that file alone: 118 passed | 1, then 0 |
| `vitest run tests/unit/cli/testdrive_plan.test.ts tests/integration/cli --maxWorkers=1` | 39 files, 316 passed, 10 skipped | 0 |
| mobile `npm run typecheck` / `npx jest --maxWorkers=1` / `npm run config:check` / `npm audit` | tsc clean; 12 suites, 258 passed; three variants ok; 0 vulnerabilities | 0 |

Not run: `pnpm check` as a whole, `pnpm test:pg`, `pnpm sim:all`, the full `tests/integration` tree (the
machine is shared by five lanes); no EAS build; no phone.

## What is left

- Bobby: choose the real bundle identifier and Android package (FL-213); accounts (Tailscale, Expo,
  Apple, Google); first store build; a real phone pairing over Tailscale serve (FL-157, FL-161, FL-210);
  a test restore of a dump; decide on `skipIf(isRoot)` for BR-9/BC-9 (FL-219).
- Device-only checks: redirect header handling and `Response.url` (FL-169), permissions in a built
  manifest (FL-214), VoiceOver/TalkBack and largest text (FL-215), the recovery screen (FL-216).
- Independent review of this lane (invariant 10).
