# Re-review: phone API, pairing and mobile app after the review fixes (2026-12-13)

Reviewer: independent (wrote none of the code under review, neither the original nor the fixes; invariant 10).
Branch `claude/project-thread-lj181l` at `4c3f220a`. Ranges: `c14a79ce..59b182af` (server fixes),
`74e60643..1cd2ab4b` (review fixes), `490234a5..ae5d730a` (mobile alignment), `4c3f220a` (`.gitleaks.toml`).
Baseline: `stages/07_review/output/2026-12-13-phone-app-review.md` (M1, M2, m1 to m8, n1 to n6).

## What was run

- `npx vitest run tests/integration/phone_api tests/security/phone_api_owner_only.test.ts tests/unit/db/runtime_role.test.ts tests/integration/db/runtime_role_check.test.ts tests/unit/pricing/currency_units.test.ts tests/integration/services/preflight_db_reads.test.ts tests/security/ci_workflow.test.ts --maxWorkers=1`
  (Node 26): **11 files, 191 tests passed**. `cli.test.ts` now loads (`uqr` is installed).
- Mobile, in a copy under `/tmp/rr/mobile` (`npm ci --ignore-scripts`): `tsc --noEmit` clean; `jest --maxWorkers=1`:
  **8 suites, 200 tests passed**.
- Address-rule probes (throwaway, `/tmp/rr/url_probe.mts` against `pairingUrl`, and a throwaway jest file against
  `checkAddress` / `parsePairingQr`) with 23 to 28 inputs each: hex, octal and integer IPv4 forms, trailing dots,
  upper case, IPv6, Cyrillic IDN, punycode, `@`/`\@` userinfo, query, fragment, `..` paths, 100.63/100.128 edges,
  172.32, port 0, duplicate `url=` in the QR.
- gitleaks 8.30.1 (the CI-pinned release, downloaded to `/tmp/rr/gl`): full history of the repo, `no leaks found`.
  Then in a throwaway clone: a planted `api_key = '...'` in an allowlisted test file and in a new file, a stricter
  `condition = "AND"` config as a fix candidate.
- `pnpm check` was not run as a whole, nor `pnpm test:pg` (no PostgreSQL server here); FL-166 records a PG 16 run by
  the implementer, not repeated by me.

## Status of the original findings

| Id | Status | Evidence |
|---|---|---|
| M1 | **fixed** | Two layers, as asked. (1) `src/db/runtime_role.ts:178` adds statement 9 `REVOKE ALL ON TABLE <every owner_agent_phone_* table> FROM <runtime>` for both kinds, last, so it wins over statement 3 and existing grants; `NO_ACCESS_TABLES` is derived from the declared tables by prefix and an empty list throws. The checker reports `reads_phone_secrets` for any table or column privilege, via membership or PUBLIC (`src/db/runtime_role_check.ts:248-255`); `FIXED_BY_GRANTS` lets a role granted before today be repaired. Test `runtime_role_check.test.ts` "the %s role cannot read, write or reference the phone tables" does `SET ROLE` and gets `permission denied` on both tables for `public` and `office`, after a prior `GRANT SELECT ON ALL TABLES`. The schema gate still starts on such a role: phone-table columns are read from `pg_attribute` (`src/db/schema_check.ts:35-43`), and `missingSchemaColumns` returns `[]` under `SET ROLE` in the same test. No views, `SECURITY DEFINER` functions or foreign keys from other tables reach the phone tables (grep of all migrations); audit rows hold no digest. (2) Codes are stored as `HMAC-SHA256(key, code)` (`src/services/owner/phone_pairing.ts:39-43`), key at least 32 bytes, from a 0600 file in a 0700 folder made with `O_EXCL` (`src/owner/phone_api/pairing_key.ts:66-92`); a group/other-readable file, a non-file, or bad content is refused (`:41-60`); no key means pairing is refused and not counted (`phone_pairing.ts:126-134`; `pairing.test.ts` "without the pairing key ..."). New defects in this area: R1, R5, R6. |
| M2 | **fixed** | `src/owner/phone_api/approvals.ts:300-346`: for `assistant` the server re-reads the open list, refuses `changed` unless `sha256(clean(payload + attachment)) === shown_sha256` (`:319`), refuses `holds_card` on approve when the raw words hold a card (`:322`), then decides with its own stored hash. An approval not in the open list is never approved (a probe with `NO_HASH` only tells `not_found` from `changed`). The displayed form differs from the raw only by `visibleJson` spelling invisible characters out (made visible, not hidden) and card redaction (refused). The skill attachment is content-addressed in the payload, so the stored hash covers it. Tests: `ask.test.ts` "assistant approval: the hash is of the bytes shown, with invisible characters made visible", "... holding a card number ... never approved from the phone", "... changed on record after it was shown", "... fails its integrity check: refused". |
| m1 | **fixed** | `src/cli/phone_devices.ts:58-117`: http only for exactly `localhost` or `isIP(host) === 4` in 127/8, 10/8, 172.16/12, 192.168/16, 100.64/10; any `@` before the path, user, password, query and fragment refused. Probe: `10.evil.example`, `100.63.255.255`, `172.32.0.1`, `[::1]`, Cyrillic `lоcalhost`, `localhost.`, `http://@10.0.0.1`, `10.0.0.1\@evil.example`, `0`, `0.0.0.0`, `?x`, `#@evil` all refused. `0x7f.1`, `2130706433`, `0177.0.0.1`, `127.1`, `10.0.0.1.` are accepted, but WHATWG `URL` has already parsed them to the real address and the command prints the canonical `http://127.0.0.1/m/v1` or `http://10.0.0.1/m/v1`, so what reaches the QR is a true private literal (sound; see "Notes"). Test `cli.test.ts` "the pairing address: https, or http only ...". |
| m2 | **partly fixed** | Address rule: fixed. `mobile/src/api/address.ts` matches the server's rule, and `parsePairingQr` requires a scheme and applies it. Probe: the hex, integer and octal forms, IPv6 over http, IDN, `@`, `\@`, `%2e`, query, fragment, `..`, `-evil` and `evil..example` are refused; a duplicate `url=` in the QR is refused. Redirects: `mobile/src/api/client.ts:180,191` sets `redirect: "error"` and refuses `res.redirected` or a 3xx. On a device that guard does not run (R2). |
| m3 | **fixed** | `src/owner/phone_api/routes_v1.ts:165-179`: `sending = sendingOf(...)`, `simulation = sending !== "on"`. `sendingOf` (`src/domain/heartbeat/words.ts:73-79`) gives `on` only for a fresh `on`. Test `v1.test.ts` "GET /me: simulation unless sending is positively known to be on". The app reads `sending` (`mobile/src/api/types.ts:19`). |
| m4 | **fixed** | `routes_v1.ts:574-583` returns `stopped_here` and `pending_elsewhere` from `surface.stopEverything()` (`src/owner/surface.ts:107-117`, which uses `requestStopAll` and `runner.holds`). Test `ask.test.ts` "... stop-everything counts here and elsewhere". |
| m5 | **fixed** | Schema max 60 (`src/owner/phone_api/schemas.ts:11`); the route checks `deviceName` before the transaction and answers 400 (`app.ts` `/pair`); the service returns `bad_name` before any count (`phone_pairing.ts:124`). The app sets `maxLength={DEVICE_NAME_MAX}` (`PairScreen.tsx:162`). Tests `pairing.test.ts` "a bad device name is refused without counting", `ask.test.ts` "pair over HTTP with a bad name: 400, and the code is not locked". |
| m6 | **fixed** | Source `owner_phone` (`routes_v1.ts:401`, `vocabulary.ts:31`), migration 0020 (below). |
| m7 | **fixed** | Unknown codes become `outcome: "refused"` (`approvals.ts:255,272,346`); the follow-up with no shown hash too (`:391`). `changed` is kept for hash and version mismatches. The app knows `refused` (`mobile/src/lib/approve.ts:13`). |
| m8 | **fixed** | `uqr` is installed and `cli.test.ts` runs (5 tests). Mobile deps install with `npm ci --ignore-scripts`; tsc and jest are green (above). CI gained a mobile job (`bc124399`). |
| n1 | **fixed** | `app.ts:131-150` logs only 5xx, with the route pattern, the method, the error class and a code that passes a word regex. Test `v1.test.ts` "a failed request is logged by route and class only, never the token or the body". |
| n2 | **fixed** | `app.ts:161-174`: `ready()` is awaited and a throw counts as not ready, which gives 503. `phone_api_server.ts` wires `checkDatabase`. Test "healthz is 503 ...". |
| n3 | **fixed** | `officeLedgerDecimal` in `src/domain/pricing/currency_units.ts:60-69`, used at `routes_v2_office.ts:334`; it uses integer arithmetic (BigInt) and refuses a currency that is not in hundredths. Tests `tests/unit/pricing/currency_units.test.ts`. |
| n4 | **fixed** | `POST /unpair` (`app.ts:209-229`). It is not in `OPEN`, so the `onRequest` hook needs a valid unrevoked token. It revokes only `req.device.id`, the device the token belongs to, and audits `via: owner_phone`. Test `ask.test.ts` "POST /unpair revokes the caller's own token, and only it". |
| n5 | **fixed** | `mobile/src/api/client.ts:200-209`: the pairing is dropped only on 401 with body `{"error":"unpaired"}`. |
| n6 | **fixed** | `phone_pairing.ts:209-243`: `last_seen_at` is written at most once a minute, with a conditional update. Test "last seen is noted at most once a minute". |

Migration 0020 (`src/db/migrations/0020_owner_phone_task_source.sql`): correct. It drops the check and re-adds it as
a strict superset of 0013's list (`assistant_page`, `terminal`, `voice`, `schedule`, plus `owner_phone`), so
existing rows validate. `meta/0020_snapshot.json` chains to 0019 (`prevId` matches), and its only difference is that
check (diffed). The schema declares the same list (`schema_owner_agent.ts:63` from `OWNER_TASK_SOURCES`). It is
forward-only like every migration here. To revert, first rewrite `owner_phone` rows (for example to
`assistant_page`), then restore the old check. See R5 for the start gate.

Photo byte routes: these are sound. `GET /stock/:id/photos/:photo_id` and `GET /jobs/:id/photos/:photo_id` sit
behind the token hook. Each checks that the photo belongs to that item or job and is not removed. The content type
comes from the sniffed and cleaned bytes, not the stored row. Each byte route runs the photo through `cleanImage`
again (`routes_v2_stock.ts` `sendPhoto`): JPEG keeps only frame, table and scan segments plus a synthetic orientation
EXIF; PNG keeps only an allow-list of chunks; WebP drops metadata and refuses animation; `tooLarge` refuses images
over 16384 px per side or 120 MP. Responses carry `nosniff`, `default-src 'none'`, `no-store` and
`content-disposition: inline`. Uploads keep the 8 MB cap, need exactly one `photo`, accept only named text fields,
and are cleaned before storage. Tests: `v2.test.ts` "photo bytes: served to the paired phone only, cleaned, never
cached" and "a photo kept with its metadata ... is cleaned when served".

## New findings

### R1 (minor): `pnpm phone:api` keeps the first pairing key it finds for life; a replaced key silently breaks pairing and burns the lockout

- Where: `src/owner/phone_api/pairing_key.ts:98-105` (`pairingKeySource` caches `found` and never reads the file
  again); `docs/runbooks/phone.md:46-47` and FL-166 ("Deleting it only stops codes not yet used"); the error text
  in `src/cli/phone_devices.ts` for `invalid` ("Move it away and run pnpm phone:pair again").
- Evidence (from the code): once a key has been read, the server keeps using it. Suppose Bobby follows the advice,
  or deletes the key. The next `phone:pair` makes a new key and stores the new code's HMAC under it. The running
  server digests the typed code with the old key, finds no row, and takes the `no("wrong")` path, because the key
  is defined. That counts a wrong try against every open code, and five tries lock them. Bobby sees "wrong, used,
  expired or locked" for a code that is right, and nothing says to restart `phone:api`. It fails closed, but the
  runbook and FL-166 say this case is harmless.
- Fix: in `pairingKeySource`, check the file's `ino` and `mtimeMs` (or re-read it) on each pairing, and use the
  current key. Alternatively, when no row matches under the cached key, re-read the file once before counting.
  At minimum, have the runbook and the `invalid` message say "then restart pnpm phone:api". Add a test that
  replaces the key between two pairings.

### R2 (minor): the redirect refusal never runs in React Native; the native layer follows 30x before JS sees it

- Where: `mobile/src/api/client.ts:180` (`redirect: "error"`) and `:191` (`res.redirected || 3xx`).
- Evidence: React Native's `fetch` is `whatwg-fetch` over `XMLHttpRequest`
  (`react-native/Libraries/Network/fetch.js:15`). In the installed `whatwg-fetch/fetch.js`, `redirect` occurs only
  in `Response.redirect`. The request option is ignored and `Response.redirected` is never set. iOS
  `NSURLSession` and Android OkHttp follow redirects natively, so on a device JS gets the final 200 and both checks
  pass. Whether the `Authorization: Bearer` header is replayed to the new host is left to the platform: OkHttp
  drops it on a host change, and NSURLSession behaviour is not verified here. The jest tests pass because they
  stub `fetch` with a 302. The address rule limits who could send the 30x (a TLS host, or a private-network host
  over http), so this is minor, but m2's "client follows redirects with the token" is closed only in tests and on
  web.
- Fix: also refuse when `res.url` is set and its origin differs from `baseUrl`'s. That comes after the fact but
  stops the app from trusting the answer. Record in `docs/limitations.md` that header handling on a cross-host
  redirect is up to the platform, or add a native networking config that disables redirects. Do not claim
  "redirects refused" for devices until it is observed on one.

### R3 (minor): the gitleaks allowlist exempts two live test files from `generic-api-key` entirely

- Where: `.gitleaks.toml:18-23` (path-only allowlists for `tests/unit/http/carrier/websocket.test.ts` and
  `tests/integration/cli/preflight_spool.test.ts`; `m2_round4.test.ts` is history only and is fine).
- Evidence (gitleaks 8.30.1, throwaway clone): I appended `api_key = 'Zx9Qw3Er7Ty1Ui5Op2As8Df4Gh6Jk0Lm'` to both
  allowlisted files and to a new file. Only the new file was reported. Other rules still fire in those files (a
  planted `sk_live_...` was found as `stripe-access-token`). Any generic secret pasted into either test later will
  not be seen. The values are three known literals, so a whole-file exemption is wider than needed.
- Fix: per file, use `condition = "AND"` with `paths` and `regexes` for the exact value. For example,
  `regexes = ['''dGhlIHNhbXBsZSBub25jZQ==''']` for the websocket test and the spool test's fixed UUID
  `0b0e7a52-5d0c-4f0e-9b1a-3f6f8c2d1e4a` (line 184). Verified on 8.30.1: with that form the nonce stays allowed
  and the planted key in the same file is reported. Keep the path-only entry for the deleted `m2_round4` file, or
  pin it to its commit with `commits = [...]`.

### R4 (nit): FL-167 is stale

- Where: `docs/limitations.md:1997` says the app "does not yet follow" contract items 20 to 26, and the status is
  open.
- Evidence: the mobile alignment (`490234a5..ae5d730a`, merged at `8b1ceae9`) implements `sending`, the stop
  counts, `refused`, `unpairSelf` (`types.ts:19,125,218,482`), the 60-character name and the address rule. Jest
  passes 200 tests.
- Fix: close or narrow FL-167, give the proving command (`npm ci --ignore-scripts && npm run check` in
  `mobile/`), and claim "tested in simulation" only (invariant 9).

### R5 (nit): the start gate does not notice a missing migration 0020

- Where: `src/db/schema_check.ts` (columns and enum labels only); `src/cli/phone_api_server.ts` opens with
  `DATABASE_MIGRATE: "off"`.
- Evidence: 0020 changes only a check constraint, so `phone:api` starts against a database at 0019, and the first
  `POST /ask` fails at insert on `owner_agent_tasks_source_check`. It fails closed, as an error and not a write,
  but late.
- Fix: compare the applied migration count or hash (`drizzle.__drizzle_migrations`) with the journal at start, or
  list the constraints that the code depends on.

### R6 (nit): the key file can be read while it is half made

- Where: `pairing_key.ts:77-91`. `openSync(path, "wx")` creates an empty file, then `writeSync` fills it.
- Evidence: a second `phone:pair` that runs in that window, or a crash between the two calls, finds an empty
  file and reports `invalid` ("Move it away ..."). That advice then leads into R1. It is unlikely, since Bobby runs
  the command by hand.
- Fix: write to a temporary file (`wx`, 0600) in the same folder, `fsync`, then `linkSync` it into place
  (`EEXIST` means another made it), then unlink the temporary file.

### R7 (nit, recorded): a future `owner_agent_phone_*` table is readable until grants are re-run

- Where: statement 6 (default privileges grant `SELECT` on new tables) in `runtime_role.ts`.
- Evidence: a later migration that adds a phone table gives both roles `SELECT` until `pnpm db:grant-runtime`
  runs again. Preflight's `reads_phone_secrets` catches it, but the services do not run that check at start.
  FL-166 already says to re-run the grants after this change.
- Fix: none needed now. When a phone table is added, put "re-run db:grant-runtime" in that migration's runbook
  step, or have `phone:api` refuse to start while either runtime role holds a privilege there. It runs as the
  owner, so it can query `has_table_privilege`.

## Notes (no action)

- The two address-rule implementations differ only on spellings the server canonicalizes. The server accepts
  `0x7f.1`, `2130706433`, `0177.0.0.1` and `127.1` (WHATWG parses them to `127.0.0.1`) and prints only the
  canonical literal; the app refuses them as typed. The app strips a trailing dot (`localhost.` becomes
  `localhost`, which is safe); the server refuses `localhost.`. Neither side lets a name that is not a private
  literal through over http.
- `GET /healthz` is unauthenticated and now queries the database on every call. FL-162 (no rate limit) already
  covers this.
- A task close compares `updated_at` in milliseconds on both sides (`crm_acts.ts:112-116`), which is consistent.

## Verdict

**Merge.** M1 and M2 are fixed, with tests and probes. Every minor and nit from the first review is fixed, except
m2's redirect half, which holds only in tests (R2). No new finding is a blocker or major. R1 to R3 are small and
should be fixed soon: R1 before the first real pairing, and R3 because it weakens a security control. Otherwise,
record them in `docs/limitations.md`, together with R4's correction. A push or merge to `main` still needs Bobby's
word in the session (invariant 8).
