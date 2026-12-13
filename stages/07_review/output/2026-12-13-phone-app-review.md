# Review: phone API, pairing, mobile app, desktop form changes (2026-12-13)

Reviewer: independent (wrote none of the code under review; invariant 10).
Scope: `git diff main...claude/project-thread-lj181l` (178 files), with focus on `src/owner/phone_api/`,
`src/cli/phone_api_server.ts`, `src/cli/phone_devices.ts`, `src/services/owner/phone_*.ts`, migration 0019 and
`src/db/schema_phone.ts`, `mobile/`, and `src/http/admin/doc_choices.ts` with the views that use it.
Standard: CLAUDE.md invariants 1-13 and `docs/mobile/api-contract.md`.

## What was run

- `npx vitest run tests/integration/phone_api tests/security/phone_api_owner_only.test.ts tests/integration/http/admin_doc_choices.test.ts --maxWorkers=1`:
  6 files passed, 47 tests. `tests/integration/phone_api/cli.test.ts` did not load: package `uqr` is not
  installed in this worktree (stale `node_modules`; it is in `package.json` and `pnpm-lock.yaml`). See m8.
- Throwaway probes under `/tmp/probe/` (in-process `app.inject` over PGlite):
  - every id route with a non-uuid id: 404 each, never 500;
  - `Origin` header -> 403; `Sec-Fetch-Site: same-origin` -> 403; `bearer` lowercase -> 401;
    `/m/v1/healthz/../me`, `/m/v1/%68ealthz`, `//m/v1/me`, `/m/v1/pair/` without a token -> 401;
  - 70 KB JSON body -> 413 with the generic message; unauthenticated 8 MB multipart to `/stock/intake` -> 401
    (auth runs in `onRequest`, before the body is read);
  - 7 concurrent wrong codes plus the right one -> all refused, the right one `locked`; 5 concurrent reuses of a
    code -> all refused.
  - `pairingUrl`'s "local" test against `10.evil.example`, `127.attacker.example`, `100.1.2.3` -> all accepted (m1).
- Mobile `jest` was not run: `mobile/node_modules` is not installed. Mobile findings come from reading the code.

## Findings

### M1 (major): the public runtime role can read pairing-code digests, and an 8-character code falls to offline brute force inside its 10 minutes

- Where: `src/services/owner/phone_pairing.ts:65` (`codeSha256: sha256Hex(code)`, an unsalted SHA-256);
  `src/db/runtime_role.ts:52,149,154` (the runtime role gets `SELECT, INSERT, UPDATE` on all tables, and only
  `INSERT, UPDATE` are revoked on owner-only tables); `src/db/schema_phone.ts` (the table is `owner_agent_*`, so it
  is read-only for the role but still readable).
- Evidence: the code space is 32^8 = 2^40 (about 1.1e12). One current GPU computes SHA-256 at about 1e10 per
  second, so the space is exhausted in roughly 2 minutes. Suppose a public-world process is compromised (the
  receptionist, the site, or an SQL injection there). It can `SELECT code_sha256 FROM
  owner_agent_phone_pairing_codes WHERE used_at IS NULL`, recover the code offline, and `POST /m/v1/pair` within
  the 10 minutes. The online lockout never sees a wrong try. The result is a device token, which carries the
  owner's full power: approvals, payments, the assistant with shell, browser and computer drivers. This is a path
  from the public world into the owner world, which invariant 1 is meant to rule out. The `office` role also
  reads these tables.
- Fix (any one closes it; the first two together are best):
  1. Revoke `SELECT` on `owner_agent_phone_devices` and `owner_agent_phone_pairing_codes` from both runtime
     kinds. For example, add a `NO_ACCESS_TABLES` list and a ninth statement
     `REVOKE ALL ON TABLE ... FROM runtime`. Add a test that the generated statements contain it.
  2. Store `HMAC-SHA256(key, code)`, where the key is held only by the owner processes (`phone:pair` and
     `phone:api`, for example a key file under the owner's config that no public process loads). A leaked digest
     then cannot be brute-forced.
  3. At minimum, record it in `docs/limitations.md` as an open cross-world risk next to FL-158 to FL-165.

### M2 (major): the server lets the phone approve an assistant proposal whose shown text was transformed or had a card number removed

- Where: `src/owner/phone_api/approvals.ts:180-183` lists `payload: clean(row.payload)`, where `row.payload` is
  `visibleJson(payload_text)` (`src/owner/surface.ts:59`), with `payload_sha256: row.payload_sha256`, the
  SHA-256 of the raw `payload_text`. Then `approvals.ts:251-271` (`kind === "assistant"`) passes
  `shown_sha256` straight to `surface.decide`. There is no `holdsCard` refusal and no check that the shown bytes
  hash to the stored hash. The `message`, `follow_up` and `campaign` kinds do have both checks
  (`approvals.ts:281-285`).
- Evidence: the only guard is on the client. `mobile/src/lib/approve.ts:27-28` refuses when
  `sha256(payload) !== payload_sha256`. That guard is correct, but the server cannot rely on it. Any client
  holding a token can echo the `payload_sha256` from the list and approve text the owner never saw whole:
  a redacted card number, or invisible characters that `visibleJson` rewrote. The focus point "approvals decided
  only on the exact shown bytes" (invariant 3) therefore holds only because of the phone, not the server.
- Fix: in `decidePhoneApproval` for `kind === "assistant"` and `answer === "approve"`, read the row
  (`surface.approvals()`, find the id) and compute `shown = clean(row.payload)`. Refuse with `holds_card` when
  `holdsCard(row.payload)`. Refuse with `changed` unless `sha256(shown) === shown_sha256` and
  `shown_sha256 === row.payload_sha256`. In effect, the phone answers only proposals whose displayed form is
  byte-identical to the stored payload. Add a v1 test with a card number and one with a control character in an
  assistant payload.

### m1 (minor): `pairingUrl` treats any host name that starts with `10.`, `127.` or `100.` as a private address

- Where: `src/cli/phone_devices.ts:72-77`.
- Evidence (probe): `http://10.evil.example/m/v1`, `http://127.attacker.example/m/v1` and
  `http://100.1.2.3:4340/m/v1` are all accepted as "local", so plain http (and the bearer token) would go to a
  public host. Also, `100.0.0.0/8` is wider than Tailscale's `100.64.0.0/10`.
- Fix: accept plain http only when `net.isIPv4(hostname)` and the address is in 127/8, 10/8, 172.16/12,
  192.168/16 or 100.64/10, or when the hostname is exactly `localhost`. Add the three probe cases as tests.

### m2 (minor): the app does not enforce the transport rule its own comment states, and the client follows redirects with the token

- Where: `mobile/src/api/pairing.ts:5-8,50` (the doc comment says http only to private addresses, but the
  code accepts `^https?://[^\s/]+`, including userinfo, for any host); `mobile/src/api/client.ts:88-93`
  (`normalizeBaseUrl`) and `:131-136` (`fetch` with no `redirect` option).
- Evidence: a QR code or typed address with `http://` to any public host is accepted, and every later request
  sends `Authorization: Bearer` over cleartext. A 30x answer is followed by default. Whether React Native keeps
  the Authorization header across hosts depends on the platform's networking layer.
- Fix: share one rule with m1 (https, or http only to the ranges above; no userinfo, query or fragment) in both
  `parsePairingQr` and the typed path. Add `redirect: "error"` (or `"manual"`, treating 30x as an error) to the
  request init.

### m3 (minor): `/me.simulation` is `false` when the sending state is not known

- Where: `src/owner/phone_api/routes_v1.ts:149-150`
  (`simulation = beats.worker === null || sendingOf(...) === "off"`).
- Evidence: `sendingOf` returns `not_known` for a stale or unreadable heartbeat
  (`src/domain/heartbeat/words.ts:73-79`). The phone then drops "Simulation: nothing real was sent"
  (`mobile/src/screens/ApproveScreen.tsx:152`) even though nobody knows that sending is on. Invariant 9 says to
  claim only the layer observed.
- Fix: return `sending: "off" | "on" | "not_known"`, set `simulation = sending !== "on"`, and have the app show
  "not known" wording.

### m4 (minor): `POST /stop-everything` always answers `{ stopped: true }`

- Where: `src/owner/phone_api/routes_v1.ts:516-521`.
- Evidence: `surface.endControl()` ends computer control only for this process's runner. Tasks and control held
  by `pnpm owner:server` stop at its next heartbeat (FL-160). The kill switch reports success unconditionally,
  even when nothing was stopped, or when the stop is still pending in the other process.
- Fix: answer `{ stopped: <count>, pending_elsewhere: <count of live tasks with another runner_id> }` and show
  the pending case on the phone.

### m5 (minor): a long phone name is reported as a wrong code and uses up one of the five lockout tries

- Where: `src/owner/phone_api/schemas.ts:10` (`device_name` max 120); `src/services/owner/phone_pairing.ts:42`
  (`deviceName` max 60) and `:122` (`no("bad_name")` increments every open code);
  `mobile/src/screens/PairScreen.tsx:154` (name `TextInput` has no `maxLength`).
- Evidence: a 61-120 character name passes the schema, is refused as `pair_refused` ("wrong, used, expired or
  locked"), and counts toward locking the owner's real code.
- Fix: set the schema max to 60, answer `400 bad_request` for a bad name before the transaction without counting
  it, and add `maxLength={60}` in the app.

### m6 (minor): phone `/ask` tasks are recorded as `assistant_page`

- Where: `src/owner/phone_api/routes_v1.ts:348-352`.
- Evidence: the task source in the audit trail cannot tell the phone from the owner page, although approvals do
  record `via: "owner_phone"`.
- Fix: add an `owner_phone` task source and use it here.

### m7 (minor): unknown refusals are reported as `changed`

- Where: `src/owner/phone_api/approvals.ts:213-216` (`ofOwner` falls through to `changed`), `:230-231`
  (`ofMessage` default) and `:268-269` (assistant default, including `tampered`, `not_permitted` and
  `invalid_expiry`).
- Evidence: a `tampered` assistant approval, or a follow-up with no stored shown hash
  (`approvals.ts:314-318`), tells the owner "the words changed", which is not what happened. It fails closed but
  gives the wrong reason.
- Fix: map unknown codes to `refused: "unavailable"` (503) and keep `changed` only for the hash and version
  mismatch codes.

### m8 (minor, environment): `cli.test.ts` cannot load in this worktree

- Where: `tests/integration/phone_api/cli.test.ts` -> `src/cli/phone_devices.ts:9` (`import ... from "uqr"`).
- Evidence: `Cannot find package 'uqr'`. The dependency is declared, but `node_modules` was not reinstalled, so
  `pnpm check` here would fail. Mobile `node_modules` is also absent, so mobile tests are unverified.
- Fix: `pnpm install` (and `npm ci` in `mobile/`) before the gate, then re-run `pnpm check` and `mobile` `npm run check`.

### Nits

- n1 `src/owner/phone_api/app.ts:69,106-118`: `logger: false` and a silent error handler mean a 500 leaves no
  trace anywhere. Log the error class and route, never headers or bodies.
- n2 `app.ts:34`: `ready` is accepted but `/healthz` never calls it.
- n3 `src/owner/phone_api/routes_v2_office.ts:94-95`: minor units are turned into decimal text in a route, not in
  `src/domain/pricing/` (invariant 4's one place). This matches the office parser's two-decimal rule (FL-165).
  Move it to `pricing` next to `parseDecimalMoney`.
- n4: there is no `POST /unpair` for the phone to revoke its own token. The app says so
  (`SettingsScreen.tsx:75`), but a self-revoke route would make "Unpair this phone" do what it says.
- n5 `mobile/src/session/SessionContext.tsx:80-82`: any 401 wipes the stored pairing. A proxy or LAN 401 forces a
  re-pair. Consider confirming with `/me` before clearing.
- n6 `src/services/owner/phone_pairing.ts:198-212`: `deviceByToken` writes `last_seen_at` on every request.
  Throttle the write to once a minute.

### Already recorded as accepted or open in `docs/limitations.md` (not counted above)

FL-159 (Face ID is client-only; a stolen unlocked phone can approve), FL-160 (two runners), FL-161 (no Host
check; mitigated by bearer auth and the Origin and Sec-Fetch-Site refusal, confirmed by probe), FL-162 (no rate
limit; the pairing lockout can be used to deny pairing), FL-165 (EXIF kept; two-decimal payments).

## Checked and found sound

- Tokens: 32 bytes from `crypto.randomBytes`, base64url; only the SHA-256 is stored; lookup is by digest on a
  unique index (no timing oracle that matters); revocation takes effect on the next request.
- Pairing codes: the alphabet of 32 makes `b % 32` unbiased; 10-minute expiry; single use under
  `SELECT ... FOR UPDATE`; the lockout counts across concurrent wrong tries (probe). Error transactions commit
  (`inTransaction` rolls back only on a throw), so the counts persist.
- Owner world only: `tests/security/phone_api_owner_only.test.ts` checks transitive importers and the
  `no-owner-from-public` rule. `isOwnerPath` covers `owner/phone_api` and `services/owner/phone_*`. The server
  refuses `NODE_ENV=production` and binds to 127.0.0.1 by default.
- Input: every body is a zod `strictObject` with bounds; ids that are not uuids give 404; JSON is capped at
  64 KB; multipart is capped at 8 MB plus 64 KB, with exactly one `photo`, and `owner_words` is capped by
  `proposeItem` (2000). No route serves photo bytes or reads a file path, so there is no path traversal surface.
- Money is integer minor units with a currency everywhere (`money()` throws otherwise); payment currency and
  total are checked against the invoice.
- Card numbers: every free text that leaves goes through `clean()`; drafts, answers, contact edits and intake
  words that hold a card number are refused.
- Responses: `no-store`, `nosniff`, CSP `default-src 'none'`, `DENY` framing; errors are generic and never echo
  internals.
- Mobile: the token is kept only in SecureStore with `WHEN_UNLOCKED_THIS_DEVICE_ONLY` (memory only on web); no
  `console.*` in `mobile/src`; biometrics fail closed; the "practice" bypass is limited to mock mode on web;
  approvals are hashed over the displayed bytes; `tel:` links are reduced to digits and `+`; the QR parser
  refuses duplicate keys and malformed codes. `package-lock.json` resolves only from `registry.npmjs.org`, with
  integrity hashes. No secrets were found in the diff.
- Desktop: `doc_choices` values and labels are rendered through the escaping `html` template
  (`components.ts:221-241`). `?contact=` only preselects an id that is already offered. The new contact-page
  links use the record's uuid. The `OWN_NAME` rename to "Gandalf" stays fail-closed for the Mac driver, and no
  "Nick AI OS" title remains in `src/`.

## Verdict

**Merge after fixes.** M1 and M2 must be fixed first. M1 is a public-to-owner escalation path, and M2 leaves
the exact-shown-bytes rule enforced only by the phone. Fix m1 and m5 at the same time, since each is a few lines.
The other minors and nits can follow and should be listed in `docs/limitations.md` if deferred. Re-run
`pnpm check` after `pnpm install` (m8), and run `mobile` `npm run check`.
