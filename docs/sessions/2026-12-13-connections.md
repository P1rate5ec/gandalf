# 2026-12-13 — lane `connections` (D-157, migration 0023, FL-190 to FL-199)

Goal: Myco parity, "use what you already have / you choose what it sees": Gmail, Google Calendar and
QuickBooks Online, each off by default, switchable, disconnectable (revoked at the provider), with uses
(scopes) the owner picks. Connecting happens on the computer (`pnpm connect ...`, run by Bobby with his
own OAuth client); the phone and the desktop pages list, switch, narrow and disconnect.

## Log

- Read CLAUDE.md, /tmp/lane_brief.md, docs/mobile/competitor-feature-matrix.md, the phone API, approvals,
  office invoices, follow-up inbound path, booking, runtime roles, retention coverage, import boundaries.
- Research with citations: docs/research/2026-12-13-connections.md.
- Built (commits 5cedbd84 to the last of this lane): domain `src/domain/connections/` and
  `src/domain/pricing/external_amounts.ts`; adapters `src/adapters/oauth` (PKCE, loopback, sealed vault,
  Google and Intuit token endpoints, fake), `google_gmail`, `google_calendar`, `quickbooks` (each with a
  port, an HTTP adapter and a fake); migration 0023; services `src/services/connections/`; `pnpm connect`;
  phone API section "connections" and approval kind `connection`; desktop Settings > Connections; mobile
  More > Connections (screen, mock, client, tests); contract section "connections"; runbook
  `docs/runbooks/connections.md`; D-157; FL-190 to FL-199.
- Existing tests extended (not loosened): `admin_auth.test.ts` write inventory 13 to 18 POST routes, each
  new one also checked behind the login and the same-origin rule; `admin_places.test.ts` lists
  `/connections`; `admin_said.test.ts` names `payload` as stored words; retention coverage 88 to 93.
- Desktop page: commands (`pnpm connect ...`) moved into Details, since the words check bans "pnpm" and
  "provider" on a page's open text.

## Commands and results (final, Node 26)

| Command | Exit | Result |
|---|---|---|
| `pnpm lint` | 0 | clean |
| `pnpm typecheck` | 0 | clean |
| `pnpm boundaries` | 0 | import boundaries: ok |
| `npx vitest run tests/security tests/unit --maxWorkers=1` | 1 | 400 files, 8999 passed, 3 failed, 1 skipped: BR-9 and BC-9 (root in the container, expected) and `admin_said` "the mark is written in one place", then fixed (`said()` on the draft words) and re-run: 6 passed |
| `npx vitest run tests/integration/connections tests/integration/phone_api tests/integration/http tests/integration/db tests/integration/follow_ups tests/integration/services/booking.test.ts tests/integration/services/r2_lead_guard_booking.test.ts tests/integration/cli/ui_preview.test.ts --maxWorkers=1` | 0 | 112 files, 1204 passed, 8 skipped |
| `npx vitest run tests/unit/connections tests/security/connections_owner_only.test.ts --maxWorkers=1` | 0 | 4 files, 40 passed |
| `mobile: npm ci --ignore-scripts` | 0 | |
| `mobile: npm run typecheck` | 0 | clean |
| `mobile: npm test` | 0 | 9 suites, 209 passed (9 new in `connections.test.tsx`) |

## What is left

- Bobby: make the Google Desktop OAuth client and the Intuit app (runbook section 1), keep their files 0600,
  run `pnpm connect ...` himself. After merge: `pnpm db:migrate` (0023) and `pnpm db:grant-runtime` for both
  roles. Nothing was pushed.
- Not done: reading on a timer (FL-191); a real account run (FL-190); https redirect for QuickBooks
  production (FL-192); connection records in `pnpm retention:purge` (FL-198).
- Invariant 10: verification and security review by an actor that wrote none of this code.
