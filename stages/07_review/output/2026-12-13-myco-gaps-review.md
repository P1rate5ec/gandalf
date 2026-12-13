# Review: claude/myco-gaps-integration (lanes prodready, style, recurring, connections, pushvoice)

Date: 2026-12-13. Reviewer: independent; wrote none of the code under review (invariant 10).
Scope: `git diff claude/project-thread-lj181l...claude/myco-gaps-integration` (234 files), checked against
CLAUDE.md invariants 1 to 13 and docs/mobile/api-contract.md.

## What was run (observed on this machine, 2026-12-13)

| Command | Result |
|---|---|
| `pnpm db:generate` | "No schema changes, nothing to migrate"; working tree stayed clean |
| snapshot chain 0019 to 0024 (`id` / `prevId`) | chained: 0020 -> 0021 -> 0022 -> 0023 -> 0024 |
| `pnpm boundaries` | "Import boundaries: ok" |
| `npx tsc --noEmit` (root) and `npx tsc --noEmit -p mobile` | both exit 0 |
| transitive import walk from `src/receptionist` and `src/tools/public` (my own script) | reaches only `src/db/schema_*.ts` (via `db/schema.ts`), `domain/recurring/{schedule,vocabulary}.ts` (schema types) and `services/style_hook.ts` (a type). No style, routine, connection, push or voice service code |
| `npx vitest run --maxWorkers=1 tests/security tests/unit/{recurring,style,connections,phone_api} tests/unit/db/runtime_role.test.ts tests/unit/http/admin_places.test.ts tests/unit/cli/phone_pushvoice.test.ts` | 1127 passed, 2 failed: BR-9 and BC-9 (folder-permission fixtures). Both fail because this sandbox runs as uid 0, where mode 0444 does not stop reads; environmental, not caused by this branch |
| `npx vitest run --maxWorkers=1` on migration_check, admin_auth, server_lifecycle, retention_coverage, connections/services, phone_api/push, phone_api/voice | 7 files, 71 tests passed |
| `npx jest --maxWorkers=1` in `mobile/` | 16 suites, 302 tests passed |
| adversarial scripts (in /tmp, not committed) on `stripPersonal`/`extractFeatures`, `parseRoutine`, `nextRunAfter`/`runsBetween` | results below |
| `printRoutes` on the admin test fixture | 24 POSTs; no `/settings/style/*` POSTs (see F-4) |

These are simulation-layer claims only. Nothing here was run in staging or production.

## Findings

### F-1 major: migration 0024's journal time is earlier than 0021 to 0023, so `pnpm db:migrate` can skip it for good
- File: `src/db/migrations/meta/_journal.json:169` (`"when": 1797132946563` for `0024_phone_push`; 0021 is `1797133119446`, 0022 is `1797133196684`, 0023 is `1797133261033`).
- Evidence: drizzle-orm 0.45.4 `pg-core/dialect.js:59-62` reads only the latest applied row and applies a migration only if `lastDbMigration.created_at < migration.folderMillis`. A fresh database, or one at 0020, gets all four. But a database that already has 0021 to 0023 (for example one migrated from the style, recurring or connections lane branch) treats 0024 as older and never applies it. `db:migrate` then reports success. `pnpm phone:api`'s new gate (`src/db/migration_check.ts`) matches on `when`, so it correctly says 0024 is missing and refuses to start. The owner is told to run `pnpm db:migrate`, which changes nothing, so the phone API stays down. This happened because the lanes generated their migrations in parallel and the integration renumbered the tags but kept each lane's timestamp.
- Fix: set 0024's `when` above 0023's (for example `1797133300000`). Add a unit test that the journal's `when` values strictly increase in `idx` order. Any database that ran a lane branch should be rebuilt or patched by hand. Smaller point: the integration also renumbered `idx` 10 to 20 down to 9 to 19 to close the old gap at 9. drizzle does not read `idx` when migrating, so this is harmless, but it is a change to a reviewed file that the commit message does not mention.

### F-2 minor: the public runtime role can read the new owner tables that hold third-party and customer text
- File: `src/db/runtime_role.ts:130` (`NO_ACCESS_TABLES` = the `owner_agent_phone_` prefix only), `:141-145` (`readOnlyTables`).
- Evidence: the push tables are correctly no-access for both runtime kinds (the `owner_agent_phone_push_*` prefix is covered, and the test asserts it). OAuth grants are never in the database; they are in the AES-256-GCM file vault. But the public role (the processes strangers reach) still gets SELECT, through statement 3, on:
  - `connection_drafts.payload/target`: reply and reminder bodies, recipient addresses, invoice amounts.
  - `connection_invoices.customer_name/customer_email`.
  - `owner_routines.instruction` and `owner_routine_runs.result`.
  - `writing_style_*`.

  No public code reads these today (the import walk is clean). This is the same defence-in-depth gap that review M1 closed for the phone tables. Booking does need `connections` and `connection_busy` (`src/services/booking.ts` `calendarBusy`), so those two must stay readable.
- Fix: put `connection_drafts`, `connection_invoices`, `connection_seen`, `owner_routines`, `owner_routine_runs` and `writing_style_*` in a no-access list for the `public` kind only (office writes them). Also extend `runtime_role_check` so a public role that can read them is reported.

### F-3 minor: approving a calendar visit does not check that its stored target matches the words the owner was shown
- File: `src/services/connections/drafts.ts:244-300`.
- Evidence: for Gmail kinds, `decideDraft` rebuilds `draftPayload(kind,to,subject,body)` from `target` and refuses unless it equals the stored payload (line ~205). For `calendar_visit`, only the appointment's times and the calendar id are re-checked. `summary`, `description` and `location` go from `target` to `insertEvent` without being compared to the approved `payload`. Both fields are written together by server code today, so there is no live exploit. But "a yes acts only on the exact bytes shown" holds only by convention here.
- Fix: rebuild the visit payload from `target` (the same function `sync.ts` uses for `event.payload`) and compare it, as the Gmail branch does.

### F-4 minor: the admin write-inventory test does not see the five style POSTs that run in production
- File: `src/http/admin/routes_style.ts:63` (`if (style === undefined) return;`), `tests/integration/http/admin_auth.test.ts:278` (`toHaveLength(24)`), `tests/integration/http/support.ts:230` (the fixture passes no `style`). `listRoutes` also leaves out `/settings/style` and `/connections`.
- Evidence: `printRoutes` on the fixture gives 24 POSTs, none under `/settings/style`. `pnpm admin` passes `stylePort(services)` (`src/cli/admin_server.ts:78`), so the real app has 29 writes. The test whose job is to catch every new write, and to check each one for login and cross-site refusal, does not cover switch, save, reset, sample or preview. The global auth and origin hooks still apply, so this is a coverage gap, not an open route.
- Fix: give the fixture a style port (or build a second app with one), assert 29, add the five paths to `writes`, and add `/settings/style` and `/connections` to `listRoutes`.

### F-5 minor: token refresh has no lock across processes, and a refresh can rewrite a grant during or after a disconnect
- File: `src/services/connections/tokens.ts:74-92`, `src/services/connections/disconnect.ts:46-53`.
- Evidence: `pnpm phone:api`, `pnpm admin` and `pnpm connect` each refresh on their own: read the grant file, POST refresh, write the grant file. Two processes can refresh at once. With Intuit, which rotates refresh tokens, the loser can keep a stale refresh token. A later `invalid_grant` then marks the connection needs_reconnect and switches it off (`markNeedsReconnect`). Also, a refresh that is in flight while `disconnectConnection` removes the file writes the grant back afterwards (`vault.write` renames a temp file into place). The provider has revoked it, so it is useless, but a token file now exists after a disconnect that promised it was deleted.
- Fix: take an exclusive lock file per connection around read, refresh and write, and in `disconnect`. In `write`, refuse when the connection row is no longer `connected`. Also check: Google's revoke endpoint drops the whole grant for that client and user. If Gmail and Calendar are connected to the same Google account with the same client, disconnecting one probably revokes the other, which then shows as needs_reconnect. `docs/research/2026-12-13-connections.md` does not address this; check it against Google's documentation, then document it or warn on the disconnect screen.

### F-6 minor: Gmail import reads the whole INBOX by default, and every new sender becomes a contact and a lead
- File: `src/services/connections/sync.ts:165` (`row.settings.gmail_label ?? "INBOX"`), `importMessage` (lines 78-150).
- Evidence: once "read inquiries" is on, every message in the last N days from any sender except the owner creates a `contacts` and `leads` row, plus an `inbound_messages` row. That includes newsletters, bank notices and suppliers. Each "other" message also gets a reply draft waiting. This pulls third-party personal data into the CRM, which `docs/limitations` and retention then have to carry. A forged `From` can also opt a known customer out by sending "STOP". That is the safe direction, but it is unauthenticated.
- Fix: require a label to be chosen (no INBOX default), or say plainly in the uses picker that the whole inbox is read. Consider making leads only for messages that classify as an inquiry.

### F-7 minor: erasing a contact leaves their email and words in the connection tables, and the age purge runs only during a sync
- File: `src/services/connections/records.ts:416-440`, `src/services/connections/sync.ts:566`. `src/services/retention*.ts` has no reference to `connection_drafts` or `connection_invoices`.
- Evidence: `retention_coverage.ts` lists `connection_invoices.customer_email` and `connection_drafts.payload/target` as personal, but `pnpm retention:erase` for a contact does not touch them. `purgeOldConnectionRecords` runs only at the end of `syncAll`, so with the connection switched off or not syncing, rows stay past 30 days.
- Fix: erase or blank the contact's address in `connection_drafts` and `connection_invoices` in the erasure path, and call `purgeOldConnectionRecords` from the retention purge command as well.

### F-8 nit: shutdown does not wait for a push beat that is in flight
- File: `src/owner/push/notifier.ts:128-131`, `src/cli/phone_api_server.ts:207`.
- Evidence: `stop()` clears the interval but does not wait for a running `beat()`. The next shutdown steps close the surface and the database pool under it. `beat()` catches the error and logs `phone_push_beat_failed`, so nothing crashes, but every shutdown during a beat logs a false warning and can lose one ticket-receipt update.
- Fix: have `stop()` return a promise that resolves when `busy` clears, and await it in the "listener" step.

### F-9 nit: OAuth and API answers are read whole before the 2 MB cap is checked
- File: `src/adapters/oauth/http.ts:42`.
- Evidence: `res.text()` buffers the full body, then the length is checked. The hosts are fixed vendor endpoints, so the risk is low.
- Fix: read the stream with a byte cap, or check `content-length` first.

### F-10 nit: `stripPersonal` misses a lot on its own, but the learned features are safe
- File: `src/domain/style/personal.ts`.
- Evidence (adversarial run):
  - Kept: lower-case names ("hi bob", "mary jones", "mrs o'brien"), spelled-out phone numbers ("four one six five five five ..."), obfuscated email ("bob dot smith at gmail dot com"), and "elm street" with no house number.
  - Edge cases: STREET also eats the space before it ("at{address}").
  - None of this reached stored features. `extractFeatures` keeps only greeting shapes, closings from a fixed list, counts, and words or phrases in the fixed vocabulary. The worst case seen was "one" in `used`.
  - Card numbers ("4111 1111 1111 1111", "cvv 123") were removed.
  - Raw sample text is not stored (`addStyleSample` keeps only the features).

  The privacy guarantee therefore rests on the vocabulary filter, not on `stripPersonal`.
- Fix: say so in `personal.ts`'s header comment, and add the adversarial cases above as a test on `extractFeatures(stripPersonal(x))` so a later widening of the vocabulary or of greeting capture cannot leak.

  Style transforms checked separately: `applyStyle` refuses any result whose digits, `{{placeholders}}` or STOP count differ, keeps "Reply STOP to opt out." last, and the 4000-character limit matches the outbox slice. Owner overrides refuse digits, links and cards. No way was found for a transform to change a fact, price or STOP wording.

### F-11 nit: routine parser edge cases (all shown in the read-back before saving, so not unsafe)
- File: `src/domain/recurring/parse.ts`.
- Evidence:
  - "check stock every monday at 9am on tuesdays" gives weekly [Mon, Tue] (merged instead of asked).
  - "every Monday at 8 tomorrow check stock" keeps "tomorrow" in the instruction.
  - "every 31st at 9am pay rent" gives `no_schedule` instead of the clearer `day_not_in_every_month`.
  - "every Monday at 8 AM, pay the supplier invoice of $500" is accepted as an instruction. That is correct: runs go through the owner agent's effect gates, and `taskRequest` tells the run that sending or spending is a draft.
  - DST checked in America/Toronto 2027: 02:30 on the spring-forward day runs at 03:30 EDT (07:30Z), and 01:30 on the fall-back day runs once, at the first 01:30.
  - Catch-up: `runsBetween` gave 4 for four missed days, and `fireOne` makes one run with `missed=3`.
  - Concurrency: the one-live-run partial unique index and `for update skip locked` held. An unknown zone gives `undefined` and the routine is paused.
- Fix: optional. Refuse repeats that are split across the sentence; strip "tomorrow" or "today" or ask about them.

### F-12 nit: Gmail threading headers are outside the approved hash
- File: `src/domain/connections/words.ts:132` (`draftPayload` covers to, subject and body), `src/services/connections/drafts.ts` (`in_reply_to`, `references`, `thread_id` come from `target`).
- Evidence: these come from the incoming mail's headers and are one-lined by `rawDraft`, so no header can be injected. They only decide which thread the draft joins. Nothing is sent.
- Fix: none needed. Optionally include `thread_id` in the payload hash.

## Checked and found sound

- **Invariant 1.**
  - No new owner-world module is reachable from `src/receptionist` or `src/tools/public`.
  - The new security tests are `connections_owner_only` and `push_voice_owner_only`.
  - The public processes get no `style_drafts`; only `withOwnerStyle` adds it, on owner start-up.
  - Booking reads only busy intervals: no titles, and only while Calendar "busy_times" is on.
- **Invariant 3/8.**
  - Routines become ordinary owner-agent tasks with source `recurring`, under the existing effect gates. Saving a routine needs the read-back hash.
  - Gmail is used through `users.drafts.create` only. There is no send endpoint in `src/adapters/google_gmail/http.ts`.
  - A yes is checked against the stored payload hash and, on the phone, against the hash of the shown `clean(payload)`. A draft holding a card number cannot be approved from the phone. A claim stops a double act.
  - Voice `/voice/hear` returns words only and never answers an approval.
  - Push bodies are fixed words (`signals.ts` `ONE[kind]`, counts). Links carry only ids that are checked.
- **OAuth.**
  - PKCE is S256 with a 32-byte verifier. State is 32 bytes, compared in constant time.
  - The loopback listener is on 127.0.0.1 only, answers only `/callback` with the right state, echoes nothing back, and times out after 5 minutes.
  - Grants use AES-256-GCM with AAD bound to the connection name. The key and grant files are 0600, the folder 0700, and a file readable by others is refused (key, grants and client files).
  - `redirect: "error"` is set, and no tokens are logged.
  - Scopes are the union of the chosen uses only.
  - Revoke is done at the provider, then the local file is deleted whatever the provider answered.
  - Intuit's localhost-only redirect is recorded as FL-192.
- **Push and voice.**
  - Limits: 20 hears and 30 speaks per phone per 10 minutes, one hear at a time per phone, a body limit of 2.5 MB plus 64 KB, one `audio` field only.
  - Clip checks: WAV or MP4 is sniffed from the bytes, duration is at most 60 s, and the speech type is checked on output.
  - Tokens: the Expo token format is checked in code and by a database CHECK, dropped on unpair, and the same token cannot belong to two phones.
- **Merged phone API server.**
  - `migrationProblems` gate runs before anything else.
  - `withOwnerStyle` is applied.
  - One logger is shared by the app and the notifier.
  - The connections kit is passed through, and `allowed_hosts` is built from the loopback names, `PHONE_API_ALLOWED_HOSTS` and the bind address; 0.0.0.0 without names is refused.
  - Push starts after listen and stops in the first shutdown step. Shutdown steps run in order, with a deadline and a second-signal exit.
  - `app.ts` registers style, connections and push/voice inside the authenticated, rate-limited scope. Request ids are server-generated.
- **Merged mobile.** `client.ts` and `mock.ts` brace repairs typecheck, and all 302 jest tests pass. Android `RECORD_AUDIO` is now allowed, with `expo-audio` `recordAudioAndroid: true` and background recording off. The iOS microphone strings are present.
- **Counts.** Retention coverage is 96 personal columns (88 + 3 routine + 5 connection); the test passes. The admin POST inventory is 24 in the fixture (see F-4 for the 5 it misses).

## Verdict

**Merge after fixes.** F-1 must be fixed before any database that has run a lane branch is migrated; it is a one-line journal change plus a test. F-2 to F-7 should be fixed or filed as FL items before production use of connections. F-8 to F-12 can follow. Nothing found breaks invariant 1, 3, 6 or 8 in the current code.
