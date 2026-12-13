# Final check: re-review fixes N-1 to N-7 (D-163)

Date: 2026-12-13. Verifier: independent (invariant 10). I wrote none of the code under test.
Branch `claude/myco-gaps-integration`, HEAD a4f33311. Commits checked: 944148f5, ff251f39, 93a4fb46,
5126a0de, 8aa41daf, 0f07334c, plus the docs commit a4f33311.

Simulation layer only (PGlite, fake providers, local files under /tmp). Nothing ran against Google, Intuit,
Expo, a phone, staging or production. No repository file was changed except this report. Probes were in
/tmp/fc and have been deleted.

## What was run (Node 26)

| Command | Result |
|---|---|
| `npx vitest run --maxWorkers=2 tests/integration/connections tests/unit/connections tests/unit/style tests/security/ci_workflow.test.ts tests/integration/follow_ups` | 24 files, 358 passed |
| `npx vitest run --maxWorkers=2` on every retention, inspection and erase test, plus `tests/integration/follow_ups` | 29 files, 246 passed |
| `npx vitest run --maxWorkers=2 tests/security tests/integration/owner` | 1222 passed, 14 skipped, 2 failed. The failures are BR-9 and BC-9, which fail because the container runs as root. They are the same as in both earlier reviews |
| `npx tsc --noEmit`, `pnpm boundaries`, `biome check src tests` | ok |
| Probe: six `tsx` processes on one `FileGrantVault` folder, 60 rounds each, with a non-atomic counter and a holder log | planted dead lock: 360/360, at most one holder, nothing left behind. Dead lock plus a crashed level-0 breaker: 360/360, at most one holder, nothing left behind. Dead lock plus an empty breaker (crash between create and write): 357/360, at most one holder. Three rounds hit "busy" because the 2-minute stale age equals the wait. Dead lock plus three crashed breaker levels: **every waiter busy, forever** (see V-1) |
| Probe (vitest, PGlite, real `FileGrantVault`, fake Google): two Gmail disconnects and one Calendar disconnect at once, with three refreshes running alongside | `["shared_grant_kept","revoked","not_connected"]`, exactly 1 revoke, no deadlock, no lock or breaker files left |
| Probe: `stripPersonal` on 200 KB, on 8000 and 8001 characters, and on 12 adversarial shapes at 8000 characters | 200 KB: "" in under 0.01 ms. 8000 is processed and 8001 gives "". Worst case 33 ms (one 8000-character word), every other shape 19 ms or less |

## Per finding

| Id | Status | Evidence |
|---|---|---|
| N-1 | **Fixed** | `disconnect.ts:72,124`: both Google disconnects take `exclusive("google")`. Inside it they take the connection lock. Inside that they re-read their own row (`:91-93`) and the sibling (`:94`). `liveGoogleSibling` (`:59-68`) counts only a sibling that is `connected` and whose grant reads ok. **Lock order:** `google` is taken only here and always before a connection lock. `tokens.ts:76` and `connect.ts:141` take one connection lock and nothing else. No code path takes `google` while holding a connection lock, so there is no cycle. My concurrent probe on the real file vault revoked exactly once, did not deadlock, and left no lock files. Residuals: V-2, V-3 and FL-235 |
| N-2 | **Fixed** (residual V-1) | `vault_file.ts:290-344`: a lock is never renamed. It is removed only under an O_EXCL breaker named for its exact text, which includes a random token, and a release uses the same path. The three-way race of N-2 cannot happen: removing a lock with text T requires holding `B(T)`, and no later lock has text T. Six-process probes (above) never had two holders. A crashed level-0 breaker is passed over (dead pid, or the stale age). A breaker left after its lock is gone blocks nothing. Three crashed levels block forever (V-1) |
| N-3 | **Fixed** | `retention_connections.ts`: drafts tied to the contact's own appointments always go. Rows found only by address go only when no other contact that is not erased holds the address, compared as `lower(trim())` on both sides, so mixed case and spaces count as shared. Otherwise they are kept and counted. The counts are in `DeletionCounts` (`retention_erase.ts:50-55,317-320`), the tombstone, and the dry run (`inspection.ts:542`), which uses the same `select`. Tests cover a partner stored as `" Jane@Example.test "`, then the second erase removing the rest. Kept rows still carry the erased person's address and draft text, but only until the last holder is erased or the 30-day purge runs (`records.ts:426`). FL-236 records this. Residual: V-4 |
| N-4 | **Fixed** | `inbound_messages.ts:143-152`: the STOP rule now compares case-insensitively and still needs exactly one contact. `contactsAt` (`:88-105`) already selects on `lower(trim(email))`, so the check is now "exactly one holder". A mixed-case sender (`PAT.MIXED@…`) with a stored `Pat.Mixed@Example.test` is honoured. An address two contacts hold (`DUO@…`) is held with a task. Both are covered in `services.test.ts:360-400`, which passed. Forgery remains FL-224/FL-237, as intended |
| N-5 | **Fixed** | `src/cli/connect.ts:57`; asserted in `cli.test.ts` |
| N-6 | **Fixed** (nits V-5, V-6) | `personal.ts:105` returns "" above 8000 characters. The `SPOKEN_EMAIL` chains are bounded at `{0,8}`/`{1,8}` and the words at `{1,64}`. Measured above: linear-bounded, at most 33 ms at the cap. **Cap and dropped content:** the only callers are `style.ts:229` (samples at most `MAX_SAMPLE` = 2000), `style_learn.ts:115` (approved `owner_draft` bodies, at most 4000) and `style_learn.ts:128-129` (edits: the new body at most `MAX_WORDS` 4000; the old body comes from outbox rows, which are sliced to 4000 or templated). No caller can reach 8000 today, and stripPersonal output is used only for style features, never stored or shown as message text. So the cap drops no content anywhere |
| N-7 | Not changed (optional, nit) | No commit touches it. It fails closed. It remains as filed |
| CI (0f07334c) | Fine | `RECORD_AUDIO` moved from MUST_BLOCK to MUST_ALLOW. Storage and overlay stay blocked. Asserted in `ci_workflow.test.ts` |

## New findings

### V-1 nit: three crashed breaker files in a row block a connection's lock for good
- File: `src/adapters/oauth/vault_file.ts:255` (`BREAKER_LEVELS = 3`), `:339-343`.
- Evidence (probe): I planted a dead lock and three dead breaker levels (`<lock>.<h>.break`, `.<h1>`, `.<h1>.<h2>`), all with dead pids. Six waiters all ended "busy", and the same happened with `lock_stale_ms` 500. Every level is judged stale and passed over, the loop ends, and the function returns `contended`. Nothing ever removes the files, so every later `exclusive("gmail")` refuses until someone deletes them by hand. The age does not help.
- Reaching this needs three waiters in a row each killed inside the few synchronous system calls between the breaker's create and its unlink, on the same lock. That is very unlikely, but it is the "a breaker file left behind forever" case, and FL-238 says leftover breakers block nothing.
- Fix: at the last level, when every passed-over breaker is stale, delete the oldest (level 0) breaker and retry from the top. Alternatively, have `clearStale` sweep `*.break*` files older than twice the stale age. Add a unit test with three dead levels.

### V-2 nit: a disconnect can revoke under a sibling's connect that is still in progress
- File: `src/services/connections/connect.ts:141,150`, `disconnect.ts:59-68`.
- Evidence (code reading): `connect` writes the new grant under the connection lock only, and records `connected` later (after `firstLook`), without the Google lock. Consider a Calendar reconnect that is between those two steps while Gmail is being disconnected. Gmail's `liveGoogleSibling` sees Calendar not yet `connected`, and Gmail revokes. At real Google that ends the whole project permission, so it also ends Calendar's fresh grant.
- Calendar then shows `connected`, and its first refresh fails with `invalid_grant`, so it moves to `needs_reconnect`. The failure is visible, not silent.
- My probe's interleaving finished the connect first (`shared_grant_kept`). The fake Google does not model project-wide revocation, so it cannot show the bad case.
- Fix (small): in `connect.ts`, take `exclusive("google", ...)` around the grant write and `recordConnected` for Google connections. The lock order stays `google` before the connection. Or record this beside FL-235, which already names connect's clean-up revoke (`connect.ts:123` still uses the old `googleSibling`).

### V-3 nit: a second Google disconnect can now fail with an unhandled "busy"
- File: `disconnect.ts:124`, `vault_file.ts:190` (30 s wait). The callers are `routes_connections.ts:153` (admin) and `phone_api/routes_connections.ts:195`.
- Evidence (code reading): the Google lock holder may wait up to 30 s for its connection lock (a refresh, 20 s per request) and then revoke (20 s). The other Google disconnect waits only 30 s for `google`, then throws `vault: busy`. Neither route catches it, so the owner gets a generic 500 instead of "try again". The same class already existed on the connection lock. The nesting makes it more reachable.
- Fix: catch the busy error in `disconnectConnection` and return `{ ok: false, code: "busy" }` with a retry message, or give the Google lock a wait longer than the connection-lock wait plus one revoke.

### V-4 nit: two erasures of an address's two holders at the same moment both keep the rows
- File: `retention_connections.ts` (the `shared` select), `retention_erase.ts:61-71` (a row lock on the erased contact only).
- Evidence (code reading): under READ COMMITTED, each transaction sees the other holder as not yet erased, so both keep the rows. Nothing then removes them until the 30-day purge. The data stays bounded, and the counts say "kept", but FL-236's "they go when the last holder is erased" does not hold in this case.
- Fix: take `pg_advisory_xact_lock(hashtext(lower(trim(email))))` before the `shared` select, or note it in FL-236.

### V-5 nit: over the cap, "learns nothing" still stores an empty observation, or one-sided edit signals
- File: `personal.ts:105`, `style_learn.ts:62-89,115,128-131`.
- Evidence (code reading): `stripPersonal` returns "", and `keep` still inserts an observation of `extractFeatures("")`, which can push a real one out of the cap. In `learnFromEdit`, one side over the cap gives `editSignals("", after)`, which counts every word as "added". No caller can reach 8000 today (see N-6), so this cannot happen now. FL-239's wording ("learns nothing") is not what the code does.
- Fix: have the callers skip when the input is over `PERSONAL_TEXT_MAX`, for example by returning `undefined` from a wrapper, or correct FL-239.

### V-6 nit: a spoken email with more than eight "dot" parts before "at" leaves its first parts
- File: `personal.ts:73` (`SPOKEN_EMAIL`).
- Evidence (probe): "write to a dot b dot … dot j at gmail dot com" becomes "write to a dot {email} please". FL-239 says such an email "is not caught by it". In fact it is caught except for its leading parts. This is harmless in practice (one-letter fragments).
- Fix: none needed. Optionally, correct FL-239's wording.

## Verdict

**Merge.** N-1 to N-6 are fixed and tested, and the CI change is correct. The lock order (`google`, then the connection) holds everywhere, with no path in the reverse direction, so the two locks cannot deadlock. The breaker design closes N-2's race, and the six-process probes never had two holders. Erase deletes what is tied to the contact and keeps only rows found by a shared address, bounded by the 30-day purge. The 8000-character cap drops no content in any current caller.

V-1 to V-6 are nits. None is a merge blocker. V-1 and V-2 should be filed as FL items, or fixed in a follow-up, before the connections are used for real. Nothing found breaks invariants 1, 3, 4, 6 or 8.
