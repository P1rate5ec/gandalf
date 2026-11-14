# Whole-codebase security review

Date: 2026-11-14. Reviewer: an opus agent that wrote none of the code, at `35252fc`. Probes were
run one file at a time in the reviewer's own clone. No login was created; nothing ran against a
real model or a real call. The confirmation protocol's logic was out of scope (separate review).

There are no Critical or High findings.

## Findings

| Id | Severity | Finding |
|---|---|---|
| SEC-1 | Medium | The PostgreSQL pool has no `error` listener; one dropped idle connection crashes the brain and every live call goes silent (same defect as CORE-9). |
| SEC-2 | Medium | Calls with a withheld caller ID have no per-number cap but count toward the shared daily cap; about 500 of them put every caller on the scripted fallback for 24 hours. |
| SEC-4 | Medium | `contact:delete --confirm` leaves already-imported spool records (name, email, address, transcript) on disk and still reports the personal data deleted. |
| SEC-3 | Low | 20 calls spoofing a customer's number lock that customer out of the model for 24 hours. |
| SEC-5 | Low | Erasing the contact who owns a phone line also blanks other contacts' calls, turns and leads made from that line. |
| SEC-6 | Low | The embedded database's files are created 0666 and its directories 0755: any local account can read all customer data and rewrite the audit trail with no trigger firing. (Carried L-6, worse than reported.) |
| SEC-7 | Low | Some single-input card forms are not redacted; an expiry and a bare security code never are. (New variants of L-5 / R2-L5.) |
| SEC-8 | Low | The import-boundary check can be bypassed in nine ways. No owner code exists yet, so nothing is reachable today. (Carried L-2 plus one new variant.) |
| SEC-9 | Low | With `DATABASE_URL` unset every command silently uses the on-disk embedded database; only `seed` checks `NODE_ENV`. |

### SEC-1 (Medium)
- Where: `src/db/client.ts:44`. Probe printed `POOL error listeners = 0`, `EMIT threw`.
- The grant client in `src/db/runtime_role.ts` does attach a listener, so the hazard was known.
- Fix direction: a pool listener that logs the error class or code only; the next query then fails
  into the existing `database_unavailable` and spool path. Test that the process survives and the
  next turn spools.

### SEC-2 (Medium)
- Where: `src/services/spend_caps.ts:31,49`. With `from === null` the per-number count is 0 but
  every call counts toward `max_calls_per_day` (500, `src/config/business.ts:181`). "anonymous",
  SIP URIs and national-format numbers also normalise to null.
- Evidence: with the day cap at 3, three withheld calls put the next identified caller on the
  capped greeting.
- Threat T-10; the threat model does not mention the lockout.
- Fix direction: withheld or unparseable caller IDs get their own small bucket, separate from the
  shared daily budget; a spend alarm and a provider-side limit; document the trade-off.

### SEC-3 (Low)
- Evidence: with the per-number cap at 2, the victim's own call was capped.
- Fix direction: cap per hour, use attestation when the transport provides it, raise an owner task
  when a number hits the cap.

### SEC-4 (Medium)
- Where: `src/cli/contact_delete.ts:82`, `:87-101`. `warnAboutSpool` uses `readPending`, which
  hides imported ids; `src/services/retention_erase.ts` never touches the spool; imported records
  stay in `leads.jsonl` until the 90-day purge.
- Evidence: exit 0, "deleted personal data", then the name, address and email still in the file.
- Fix direction: on `--confirm`, remove imported records matching the contact, warn about any that
  remain, and test it.

### SEC-5 (Low)
- Where: `src/services/retention_erase.ts:80`: `or(contactId = X, fromE164 = X.phone)` when the
  phone ownership is `caller_id`.
- Evidence: Bob calls from Alice's line; deleting Alice blanks Bob's turn and lead.
- Fix direction: for calls matched by number, include only those whose `contact_id` is null or X,
  or list the others separately in the dry run behind a flag.

### SEC-6 (Low)
- Where: `src/db/client.ts:53` creates the directory with no mode. Probe (umask 0022):
  directories 0755, 968 files at 0666.
- Fix direction: create the directory 0700; refuse to start when it is group- or world-accessible.

### SEC-7 (Low)
- Where: `src/domain/safety/redact_card_numbers.ts:29` (the gap between groups allows only
  whitespace, `. , / -` and a few words) and `:121` (windows must align with digit groups).
- Leaked: card and expiry glued into one 20-digit run; `(4111) 1111 1111 1111`; `; : _ * +`
  separators; `4111 x 1111 …`; paired number words ("forty one eleven, …"); after a redacted card,
  the expiry and the code.
- Fix direction: scan every 13 to 19 digit substring of a long run; accept short punctuation runs
  as gaps; redact an expiry next to a redacted card. This belongs to wave 4 (digits and untrusted
  text).

### SEC-8 (Low)
- Where: `scripts/check_import_boundaries.ts:267,305`.
- Zero violations reported for: `../../src/owner/x.js` from `src/receptionist/` (resolves to kind
  `outside`; new), a template-literal `import()`, a computed `import()`, `createRequire`, a
  transitive chain through `cli/`, a transitive policy chain through `cli/`, a transitive chain
  through `tools/registry`, a `.js` file in a public folder, a `file://` specifier.
- Fix direction: resolve every specifier against the project root; refuse non-literal `import()`,
  `require` and `createRequire` in `src/`; scan `.js`, `.mjs`, `.cjs`; compute the transitive
  closure from every public root to every owner path.

### SEC-9 (Low)
- Where: `src/cli/open_database.ts:74`. If secret injection fails in a deployment, the brain stores
  customer data in the local store (SEC-6), and `contact:delete` and the purge act on the wrong
  database. `seed` against a production URL with `NODE_ENV` unset inserts demo prices.
- By reading only.
- Fix direction: in production, require `DATABASE_URL` and refuse the embedded database;
  destructive commands print which driver and database they are about to touch.

## Informational
- I-1: `FactLedger.addFromCallerText` is super-linear (32, 61, 141, 940 ms for 500, 1 000, 2 000,
  4 000 characters); the 2 000-character speech cap bounds it. No catastrophic backtracking found.
- I-2: L-1 is still not wired (`src/cli/brain_server.ts` never passes
  `trusted_transport_addresses`); the bad-token limiter keys on the exact address.
- I-3: nothing checks at start which database role the process logs in as; the runtime role holds
  `INSERT` on `audit_events`, so a compromised runtime can forge audit rows (T-14 does not cover
  forgery).
- I-4: `pnpm admin` migrates on start by default, though its HTTP surface is GET-only.
- I-5: `pnpm audit --prod` finds nothing; `pnpm audit` finds one moderate esbuild advisory through
  `drizzle-kit`, not reachable here.
- I-6: `.gitleaks.toml` allowlists one rule on one path; a planted key is still detected; history
  clean. The scan is not part of `pnpm check`.

## Area verdicts
1. Two worlds: SEC-8; no live violation; the registry is fixed at construction.
2. Brain API: sound apart from SEC-1 and I-2. The bearer token is hashed and compared in constant
   time; strict scheme parse; minimum length 16 enforced at start; 64 KiB body limit; every body
   validated by a strict schema; error bodies carry a code and field paths only; only `/healthz`
   is unauthenticated; binds to loopback by default; identical 404s; at most 20 active calls.
3. Inspection UI: sound apart from I-4 and the carried R2-L2, R2-L6. HTTP Basic with scrypt
   (N=2^15), derived even for a wrong username, constant-time compare, per-address limit; the
   login file must be 0600 and the server will not start without it; GET-only; every value
   escaped; `default-src 'none'`; no cookies.
4. Model output: sound apart from the known R2-M1. Tool names come from the registry; arguments
   are card-redacted then strictly validated; caller ID comes from the stored call row; no contact
   data goes into the prompt; all SQL is parameterised.
5. Card data and secrets: SEC-7 on top of the known R2-H1. Logs, environment errors and audit rows
   are clean.
6. Database: SEC-6, SEC-9, I-3. No `sql.raw`; the only interpolated identifiers are validated role
   names; multi-step writes run in transactions.
7. Fail closed and abuse: SEC-1, SEC-2, SEC-3, I-1.
8. Retention: SEC-4, SEC-5. Audit payloads hold counts and ids only; the dry run is select-only.
9. CLIs: sound apart from SEC-9. The only process spawn uses fixed arguments and no shell.
10. Dependencies: sound.
11. Threat model: T-08 partial (R2-H1, SEC-7); T-10 partial (SEC-2, SEC-3; no token or provider
    limit); T-15 partial (SEC-4, SEC-5); T-14 as documented but opt-in with no runtime check, and
    SEC-6 bypasses it. Missing from the document: a connection loss crashing the process; the
    shared cap as a lockout lever; file permissions on the host; the wrong database chosen because
    a variable is missing; forged audit rows.

## Earlier fixes re-checked
Confirmed in code: H-1 (caller-ID normalisation and binding to the stored row), L-3, the scrypt
login and refusal to start without it, the wave-1 caps (with the gaps above), the M-4 checker.
Not fixed: L-1 (exists, unwired), L-2 (only the policy file has a transitive test), L-6.
