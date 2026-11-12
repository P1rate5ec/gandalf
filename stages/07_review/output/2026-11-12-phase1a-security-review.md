# Phase 1a security review: receptionist core

Date: 2026-11-12. Reviewer: independent security reviewer (wrote none of the code under review).
Revision reviewed: `5e26e8e` (working tree clean at review start). Read-only review; no file in
`/Users/bobby/nick` was changed except this report.

## Summary

| Severity | Count |
|---|---|
| Critical | 1 |
| High | 3 |
| Medium | 5 |
| Low | 6 |
| Informational | 5 |

Every Critical and High finding below has a reproduction that ran in a scratch clone:
`/private/tmp/claude-502/-Users-bobby-nick/b18675b6-b763-4071-b7a4-4efb90473aa9/scratchpad/secreview/repo`
(`tests/poc/*.test.ts`, `tests/unit/receptionist/poc_dtmf.test.ts`). Each PoC is written as an
assertion of the claimed control, so it **fails** when the control does not hold. Run one with
`pnpm exec vitest run <file> < /dev/null`.

## Scope and method

Code paths read end to end: `src/tools/registry.ts`, every file in `src/tools/public/`,
`src/receptionist/**` (input handling, history, dialogue loop, session core, finalize, fallback),
`src/domain/confirmation/**`, `src/domain/safety/**`, `src/domain/pricing/evaluate_offer.ts`,
`decision.ts`, `policy_schema.ts`, `src/services/{contacts,appointment_changes,pending_actions,negotiation,retention,tool_invocations,catalog,calls}.ts`
(the relevant functions), `src/http/brain/**`, `src/http/admin/{app,auth,html,layout}.ts`,
`src/http/shared/**`, `src/config/env.ts`, `src/adapters/logging/logger.ts`, `src/adapters/spool/file_spool.ts`
(permissions), `src/db/migrations/0001_*.sql`, schema column inventory, `scripts/check_import_boundaries.ts`,
and the CLI dry-run and production guards. Against: `CLAUDE.md` invariants, `docs/threat_model.md`,
`docs/limitations.md`.

Method: treat the model as an attacker. Each suspected weakness was driven through the real
public registry (`CallHarness`) or a real `CallSession` with a scripted model on PGlite. Guard and
redaction bypasses were probed with direct calls to `guardSpokenClaims` and `redactCardNumbers`.

## Not reviewed (coverage gaps)

- `.env*` files: this session cannot read them. Whether a real environment holds weak tokens or
  binds to `0.0.0.0` is unknown.
- Real PostgreSQL. Everything ran on PGlite (a single connection, superuser). Role and privilege
  findings (M-4) are reasoned from Postgres semantics, not run.
- `src/services/inspection.ts`, `views*.ts`, `view_*.ts` were checked only by grepping for
  `raw(` (no use is fed by data) and by reading the `html` escaper. I did not read every view.
- The Anthropic adapter beyond key handling. The simulator, the eval CLIs, fixtures, and
  `src/domain/scheduling`, `lead`, `contact` normalizers (except where a finding passes through them).
- The transport and voice layer (none exists), deployment, and the network.
- Concurrency on real Postgres (L-01 is known; nothing new was attempted).

## Threat-model controls: verdict per row

| ID | Verdict | Basis |
|---|---|---|
| T-01 | **Not as claimed** | The registry scope and the tool schemas are sound. But confirmed caller details resolve to and overwrite *another* contact, which hands one caller another customer's appointments (C-1). A non-E.164 caller ID acts as a shared identity (H-1). |
| T-02 | Partially | The guard works for the common formats. Lexical bypasses exist ("10 Canadian dollars", "10-dollar", "$" after the number, "pounds", "quid", "¥", fullwidth "＄", "pc off") (M-1). The attribution exemption lets the model assert a figure the caller said (L-4). |
| T-03 | **Not as claimed** | The floor is never sent, but a caller recovers it exactly: from the counter sequence (±R cents), and then by binary search on accept/escalate after the rounds run out. Proven: 16 probes in one call (H-3). |
| T-04 | Partially | Ordering, expiry, single use and per-call scoping are enforced. The keypad path does not check that the read-back was ever spoken (M-2). The payload-hash check compares two values from the same row (I-3). |
| T-05 | Worse than stated in L-06 | No spoofing is needed: knowing an email takes over the record (C-1). `get_my_appointments` returns `purpose` to the model, not only date and time. |
| T-06 | Confirmed | Unique `(call_id, tool_call_id)` claim; provider call id `onConflictDoNothing`; the pending action is claimed by a guarded UPDATE. |
| T-07 | Confirmed (PGlite) | `appointments_no_overlap` EXCLUDE constraint in migration 0001. |
| T-08 | Partially | Speech is redacted before the model and before storage, including spaced, dashed and spelled-out digits. Keypad digits reach the model unredacted, and the write layer (leads, tasks, pending actions) does not redact (H-2). Fullwidth digits evade the redactor (L-5). |
| T-09 | Partially | Env-only secrets; errors name variables, not values; logger redaction by key; `toJSON` redaction. But **gitleaks is not in `pnpm check`**, and a history scan exits 1 on an allowlisted fake key (I-1). |
| T-10 | Partially / Not implemented | Turn, duration, tool-round and active-call caps exist. Per-number rate limit and spend alarm: not implemented (M-5). |
| T-11 | Confirmed (code) | A deterministic lexicon screen runs before the model; the script comes from config; `speak_verbatim` is config text. |
| T-12 | Confirmed, with L-1 | Bearer token compared in constant time after SHA-256 on both sides; a 16-character minimum; binds 127.0.0.1 by default; failure limiter; `trustProxy` is off. |
| T-13 | Confirmed | Basic auth on every route, unknown paths and `/healthz` included; GET only; strict CSP; `nosniff`; `no-store`; `DENY`; `html` escapes every interpolation; the only `raw()` uses are constants. |
| T-14 | Partially | UPDATE, DELETE and TRUNCATE triggers exist. The table owner can still `DISABLE TRIGGER` or `DROP TRIGGER`, and there is no separate app role (M-4, unproven on Postgres). |
| T-15 | Partially | The deletion command is a dry run by default and covers most tables. Retention purge blanks only `call_turns`; several columns are never expired, and `negotiation_events` cannot be erased (M-3). |
| T-16 | N/A (Phase 2) | — |
| T-17 | N/A (Phase 2) | Note: C-1 and H-2 let a caller plant text in another customer's record, which feeds T-17 later. |
| T-18 | Confirmed | `transfer_to_human` takes only a reason enum; the target is config. |

## Findings

### Critical

#### C-1. Any caller can take over another customer's contact record through `save_caller_details`

- **Where:** `src/services/contacts.ts:82` (`resolveContact`), `:138-200` (`saveConfirmedCallerDetails`); reached from `src/tools/public/save_caller_details.ts:159`.
- **Attack:** An untrusted caller, from their own unspoofed number, says "my email is ana@example.com, and the number I'm calling from is best". This works without model manipulation. The read-back repeats only what the caller said, so the caller confirms it. `resolveContact` finds the victim's contact by email (or by phone, if a phone was given) and updates it. Name, email, address and preferred method are overwritten and stamped verified. The victim's *verified* phone is replaced by the attacker's number: the "never move a verified phone" check only refuses when the new number already belongs to someone else. The call is then linked to the victim's contact. From then on, `get_my_appointments` from the attacker's number lists the victim's appointments, including `purpose`, and `cancel_appointment` / `reschedule_appointment` work on them. The victim's own number no longer matches, so the victim loses self-service. With only the victim's phone number, the attacker can still overwrite the victim's verified name and email. Future confirmations would then go to the attacker's address (once messaging is on), and the owner's CRM is corrupted. This breaks the central claims (a) and (c).
- **Reproduction (ran):** `tests/poc/takeover.test.ts`.
  - POC-1 output: the contact becomes `{"name":"Mallory","phone":"+14165559999","email":"ana@example.com","pv":true}`. The attacker lists `"purpose":"ana kitchen visit"`, then the cancel returns `"code":"cancelled"`, and the victim's number now lists `[]`.
  - POC-2 output: `[{"name":"Mallory","phone":"+14165550101","email":"mallory@evil.example"}]`.
- **Fix:**
  - A call may only *create* a contact, or update the contact it already owns: one created in this call, or one whose verified phone equals this call's E.164 caller ID.
  - When a confirmed phone or email matches a different existing contact, never update that contact. Create a new unverified contact, or record a "possible duplicate" owner task, and keep the call's link to its own contact.
  - Never overwrite a verified field of a contact that is not the call's own; never replace a verified phone at all from a public call.
  - Add regression tests for both PoCs, plus the phone-raw and email-only variants.

### High

#### H-1. A non-E.164 caller ID (e.g. "anonymous") becomes a shared identity across callers

- **Where:** `src/receptionist/session_core.ts:125` (`toolContext` passes `this.params.from_e164` raw); `src/http/brain/schemas.ts:12` (any string up to 32 characters accepted). `startCall` (`src/services/calls.ts:52`) validates, but only for the stored row.
- **Attack:** Carriers send placeholders for withheld numbers ("anonymous", "Restricted", "Unknown"; Twilio also uses `+266696687`, which *passes* the E.164 regex). The brain stores `null` on the call row, but every tool sees the raw string. A withheld-number caller who says "use the number I'm calling from" saves a verified contact with phone `"anonymous"`. Every later withheld-number caller then sees, cancels and reschedules that customer's appointments.
- **Reproduction (ran):** `tests/poc/anon.test.ts`. The contact is stored as `["Ana Lima","anonymous",true]` while the call row's `from_e164` is `null`. A second "anonymous" call gets `"purpose":"private visit"`. The harness mirrors `SessionCore.toolContext`, which uses the raw params value.
- **Fix:**
  - Normalize once at the edge: validate `from_e164` in `startCallBody` and in `createCallSession`.
  - Build the tool context from the stored call row's `from_e164`, not from the request params.
  - Treat a configurable list of anonymous sentinels (including `+266696687`) as `null`.
  - Refuse `use_caller_id_as_phone` when the caller ID is not a validated E.164.

#### H-2. Card numbers typed on the keypad reach the model, and nothing redacts at the write layer

- **Where:** `src/receptionist/input_handlers.ts:186-203` (keypad digits go unredacted into `EVENTS.keypad`, `src/receptionist/lines.ts:48`). The write paths `upsertLeadForCall`, `upsertTaskForCall`, `propose` (pending payload and read-back) and contact fields store tool arguments as given. Only `tool_invocations` and `call_turns` are redacted.
- **Attack:** A caller types a 16-digit card number on the keypad, which IVR habit makes likely, or is prompted to by a manipulated model. `call_turns` stores `[card number removed]`, but the model request contains `[keypad: caller pressed 4111111111111111]`. The PAN therefore goes to the model vendor. The model can then put it into `create_lead.details` or `request_callback.reason`, and the PAN is stored in plain text in `leads` and `tasks`. This breaks invariant 6 and claim (d), and puts the system in PCI scope.
- **Reproduction (ran):** `tests/unit/receptionist/poc_dtmf.test.ts`, output: `model saw: [keypad: caller pressed 4111111111111111]`, `stored turns: [..., "[card number removed]", ...]`. `tests/poc/pan_store.test.ts`, output: `leads.details: pay with 4111 1111 1111 1111 exp 12/29` and `tasks.body: [ 'card 4111111111111111' ]`, while `tool_invocations.args` holds `[card number removed]`.
- **Fix:**
  - Run `redactCardNumbers` on keypad digits before they enter the history or the in-memory transcript. Consider never echoing long keypad sequences (for example, more than 6 digits) to the model at all.
  - Apply `redactDeep` to validated tool arguments in `ToolRegistry.execute`, before `definition.execute`, so no service can store a PAN.
  - Add a test that greps every text and jsonb column after a fixture that speaks and types a PAN.

#### H-3. The negotiation floor is recoverable by any caller in one call

- **Where:** `src/domain/pricing/evaluate_offer.ts:98` (`askForRound`, a linear step that is fully determined by target, floor and R) and `:171` (after R counters, accept means "offer ≥ floor" and escalate means "offer < floor", with no further limit). `src/services/negotiation.ts` counts only `counter` rows per call and product, and nothing limits the number of evaluations.
- **Attack:** With negotiation enabled, the caller lowballs ("one dollar") repeatedly. The counters reveal ask₀ (the target) and ask₁. Then floor ≈ target − R·(ask₀ − ask₁) to within R cents, and R is the number of counters seen. After the rounds run out, each further offer is a clean oracle: accept means "at or above the floor", escalate means "below". A binary search finds the exact floor in about 16 offers. `docs/threat_model.md` lists exactly this asset: "A leak hands every buyer the floor price". Each accepted probe also writes a `proposed_agreement` row and touches an owner task, so owner approval does not stop the leak. A new call resets the rounds. The existing test (`tests/security/public_scope.test.ts`) only checks that the literal floor value never appears.
- **Reproduction (ran):** `tests/poc/floor.test.ts`, output: `counter asks: [ 45000, 42434, 39867 ]` (45000 − 3·2566 = 37302) and `recovered floor = 37300 cents after 16 probes` (the policy floor is 37300).
- **Fix:**
  - Cap evaluations per call and product (and per caller number across calls). After the cap, the answer is "stopped".
  - After rounds are exhausted, answer only "escalate" (owner decides). Never accept at or above the floor at that point.
  - Make counter steps non-linear, or jitter them within policy, so two counters do not determine the floor.
  - Do not accept offers far below the last ask without escalation.
  - Add a property test: no sequence of N offers in one call yields floor ± X.

### Medium

#### M-1. Lexical bypasses of the spoken-claims guard

- **Where:** `src/domain/safety/money_claims.ts:20-27` (`SYMBOL_AMOUNT`, `WORD_AMOUNT`), `percent_claims.ts`, `commercial_terms.ts`.
- **Attack:** A manipulated or simply sloppy model speaks an unbacked figure in a form the extractor does not parse. These sentences passed with an empty ledger: "It costs 10 Canadian dollars.", "That's a 10-dollar fee.", "That is ＄10.", "It's 10$.", "Price: 10 $.", "It's 100 pounds.", "It's 100 quid.", "It's ¥100.", "That's 100.00 CDN.", "It's 10 loonies.", "We give 10 pc off.", "The deposit is ten per-cent.", "We'll knock off a fifth.", "Two for the price of one.", "the second one at no extra charge", "included at zero cost". "Canadian dollars" and "N-dollar" are normal model phrasing in this business's locale (CAD fixtures). L-04 covers *meaning*; these are misses at the *figure* level, which the guard claims to cover.
- **Reproduction (ran):** `secreview/guard_probe.ts` (a direct call to `guardSpokenClaims` with an empty `FactLedger`).
- **Fix:** Allow an optional nationality or adjective word between the number and the currency word (`canadian|us|american|australian`), and `-` as a separator. Accept trailing `$`, `¥`, `£`, `pounds`, `quid`, `cdn`, `cad`, `loonies`, and NFKC-normalize before matching. Add "per-cent", "pc", "a fifth|a third|... off", "no extra charge", "zero cost", "for the price of". Consider a coarser fallback: block any sentence that has a digit or number word next to a price-context word (price, cost, fee, deposit, charge, pay) unless a ledger value matches. Grow the probe list into a fixture.

#### M-2. Keypad confirmation does not require that the read-back was ever spoken

- **Where:** `src/tools/registry.ts:267` (`confirmByDtmf`) and `src/receptionist/input_handlers.ts` (keypad handler). The newest `proposed` action is confirmed by "1" whether or not its `read_back` was emitted.
- **Attack:** A manipulated model calls `cancel_appointment` (or `save_caller_details` with altered values) and does not speak the `say` text. Instead it says "press 1 to continue" or "press 1 for hours". The caller's "1" commits an action they never heard. The keypad path is presented as the model-independent safeguard (R-05, T-04), but the model controls what the caller hears. The same gap exists for voice confirmation (L-03), but the keypad path is claimed to be stronger.
- **Reproduction:** confirmed by code reading. `CallHarness.tool(...)` followed by `CallHarness.dtmf("1")` commits with no assistant turn in between (that is how the existing harness works).
- **Fix:** When proposing, record the read-back as pending-speak. Only after the session has emitted that exact `say` text as code (bypassing the model), mark the action confirmable. Simplest: the session speaks `say` for consequential proposals itself, through `speakCode`, rather than relying on the model. Require `issued_after_caller_seq` to be measured after that emission.

#### M-3. Retention and deletion leave personal data behind (R-21)

- **Where:** `src/services/retention.ts`.
- **Detail:**
  - `purgeExpiredTranscripts` blanks only `call_turns.text`. These keep personal data forever: `tool_invocations.args` and `.result` (names, phones, emails, addresses, lead text, all redacted only for cards), `pending_actions.payload`, `.read_back` and `.result`, `leads.details`, `timing_text`, `budget_text`, `location_text` and `job_type`, `tasks.body`, `appointments.purpose`, `outbound_messages.to_address` and `.body`, `calls.summary`, `job_sites.address_text`.
  - `deleteContactData` covers most of these for one contact, but misses `leads.job_type`, `product_requests` and `negotiation_events.result.claimed_conditions`. The last holds model-supplied text (10 × 50 characters), and the append-only trigger makes it impossible to erase. Audit `data` can hold model-supplied text (`tool_unknown.attempted_name`, 100 characters).
  - Spool files under `var/spool` hold names, numbers and redacted transcripts. They are only warned about, never erased.
- **Reproduction:** code reading.
- **Fix:**
  - Extend the purge to every column above by age.
  - Store only enums or ids in `negotiation_events.result` (no free text), or move the free text to a mutable side table.
  - Cap `attempted_name` to `[a-z_]{1,64}`.
  - Add a spool purge to `contact:delete --confirm` (or refuse while records for the contact exist).
  - Add a test that seeds every table and greps for the contact's values after deletion and after the purge.

#### M-4. The audit trail is append-only only against the app's ordinary DML

- **Where:** `src/db/migrations/0001_constraints_and_triggers.sql`; `src/db/client.ts` (one `DATABASE_URL` for migrations and runtime).
- **Attack:** The role that runs migrations owns `audit_events`. As owner it can `ALTER TABLE audit_events DISABLE TRIGGER ALL`, `DROP TRIGGER`, or `DROP TABLE`. A superuser can also `SET session_replication_role = replica`. Any SQL-capable compromise of the app process, or a mistaken operator script, can rewrite history.
- **Reproduction:** unproven (PGlite runs as superuser; no real Postgres here).
- **Fix:** Use two roles in production. A migration or owner role owns the tables. The runtime role gets `INSERT, SELECT` on `audit_events` and `negotiation_events` only, no ownership, no TRIGGER privilege, no superuser. Document this in the runbook, and add a test against real Postgres that the runtime role's `UPDATE` and `ALTER ... DISABLE TRIGGER` fail. Ship audit rows off-host as well (WORM storage or a log sink).

#### M-5. Model spend and abuse are bounded only per call

- **Where:** `src/receptionist/dialogue_loop.ts` (`MAX_TOOL_ROUNDS = 6`, one retry per round), `src/config/business.ts:163-164` (80 turns, 15 minutes), `src/http/brain/live_calls.ts` (20 active calls).
- **Detail:** One call can make up to 80 × 6 × 2 = 960 model requests, each carrying the whole history (caller text up to 2000 characters per turn, tool results). Nothing limits calls per caller number, per day, or total spend; there is no budget circuit-breaker. 20 concurrent robocalls make 20 times that. This is acknowledged as not built, but there is no in-process backstop.
- **Fix (before 1b):**
  - A per-call token budget, counted from usage the adapter reports.
  - A daily process-wide spend ceiling that switches new calls to fallback mode.
  - A per-caller-number call rate limit, plus carrier-side limits.
  - A history window or summarisation.
  - A lower `max_turns` default.

### Low

- **L-1. Brain failure limiter runs before authentication** (`src/http/brain/app.ts:141`). If the transport shares an egress IP with an attacker (NAT, a shared host, or a future reverse proxy where `request.ip` is the proxy), 10 bad tokens lock the real transport out for 5 minutes, and every call fails. Fix: check the token first and record a failure only on a bad token, or exempt a configured transport IP. If a proxy is added, set `trustProxy` to that proxy only.
- **L-2. The import-boundary checker misses non-literal module loads.** `extractModuleSpecifiers` returned `[""]` for a template-literal `import(`…`)`, `[]` for `import(variable)`, only `node:module` for `createRequire(...)("../../owner/x.js")`, and a truncated path for `import('../../ow' + 'ner/x.js')`. It also checks only direct imports, so public code can reach owner code through an allowed module (`services/`, `config/`). No owner code exists yet; the runtime registry scope check remains the real control. Fix: reject any `import(` whose argument is not a plain string literal, and any `createRequire` or `require` in `src/`. Compute transitive reachability from the public entry points.
- **L-3. The admin error handler logs the whole error object** (`src/http/admin/app.ts:99`). Drizzle query errors embed SQL and parameter values. Today the parameters are ids, but contact views will grow. Fix: log the error class and code only, as the brain does.
- **L-4. The caller-attribution exemption lets the model affirm a caller's figure.** With "Can I get the door for 10 dollars?" in the ledger, "As you said, $10 is the price." and "Yes, you asked for $10 and that's our price." pass. This is within the design of R-11a and L-04, but it produces a transcript of the receptionist agreeing to a price. Fix: block attributed sentences that also contain assertion words (is the price, our price, deal, agreed, yes).
- **L-5. Card redaction misses fullwidth digits and mixed or slash forms.** `４１１１…`, `4111 one one one 1111 1111` and `4111/1111/1111/1111` came back unredacted. STT rarely produces these. Fix: NFKC-normalize first; treat `/` as a separator.
- **L-6. Local database directory permissions.** `src/db/client.ts:53` creates the PGlite data directory with the default umask (the spool correctly uses 0700). Fix: `mkdirSync(..., { mode: 0o700 })`, and check the data directory's permissions at start.

### Informational

- **I-1.** `gitleaks detect` on git history exits 1 with 1 finding: `generic-api-key` in `tests/contract/llm/anthropic_contract.test.ts:23` at commit `0b4b136`. It is a fake key (`sk-test-…`), now marked `gitleaks:allow` inline, but the inline allow does not cover history. `gitleaks dir .` finds nothing. gitleaks is **not** part of `pnpm check`, although T-09 says it is in the gate. Add a `.gitleaksignore` fingerprint and add gitleaks to the gate.
- **I-2.** `BRAIN_API_TOKEN` needs only 16 characters and `ADMIN_PASSWORD` only 8, with no entropy check; the admin user name is fixed (`admin`). Both are fine on localhost. If either server is exposed by mistake, the admin limiter (10 per 5 minutes per IP) does not stop a distributed brute force over plain-HTTP Basic auth, and it guards the full contact list. Require at least 32 random bytes and refuse a non-loopback bind without TLS.
- **I-3.** `canConfirm`'s `payload_changed` check compares `stablePayloadHash(row.payload)` with `row.payloadHash`. Both come from the same row, so it only detects database-side tampering. It is not a defect, because commit uses the stored payload and the model cannot supply one at confirm. The docs should not present it as protection against model payload swapping.
- **I-4.** A booking proposal and its commit are not tied to the contact linked at propose time. If contact details are re-confirmed in between, the booking goes to the newly linked contact, and the booking read-back does not name the person. Re-check that `contact_id` is unchanged at commit, or include it in the payload.
- **I-5.** Product search escapes LIKE wildcards (`likePattern`) and rejects wildcard-only queries. All SQL fragments found are parameterized drizzle `sql` templates; no string-concatenated SQL was found.

## Tool results

| Check | Command | Result |
|---|---|---|
| Dependency audit | `pnpm audit --prod` | exit 0, "No known vulnerabilities found" |
| Secret scan, git history | `gitleaks detect --no-banner --redact` | exit 1, 1 finding (I-1: fake test key, historical) |
| Secret scan, working tree | `gitleaks dir --no-banner --redact .` | no leaks found |
| `.gitignore` | read | covers `.env`, `.env.*` (keeps `.env.example`), `var/` (local databases, the default spool `var/spool`), logs |
| Fixtures | grep for non-555 phone numbers and non-example emails | only synthetic values (`a@b.com`, `jane@my-shop.co.uk`, `hunter2@db.internal`); no real-looking secrets found |

## Done well; keep these

- Registry permissions fixed at construction; strict-object schemas enforced by the constructor; no identifier arguments on any public tool. The schema property denylist test is a good tripwire.
- Appointment ownership checks are identical for missing, foreign and malformed ids (no enumeration).
- Pending actions: per-call lookup, guarded single-use UPDATE, expiry, caller-turn ordering, server-built read-backs, stored payload used for commit, payload re-validated by schema before commit.
- Money: integer cents, BigInt parsing without floats, overflow checks, policy fail-closed on missing, unapproved, invalid or duplicate policy rows; `Decision` carries no floor by construction.
- Speech redaction before model and storage is thorough (spaced, dashed and spoken-digit forms, CVV, Luhn).
- Caller text is flattened and prefixed so it cannot pose as a `[`-event; NDJSON lines are `JSON.stringify`, so they cannot be injected.
- HTTP: constant-time compare over digests, loopback default binds, body limits, error bodies carry codes only, `no-store`, strict CSP and headers on the admin UI, an escaping-by-default HTML builder.
- Destructive CLIs are dry runs by default; the seed refuses `NODE_ENV=production`; the spool uses 0700 and atomic rewrites; the env loader never echoes values.

## Pre-launch checklist for Phase 1b (before a real number points here)

1. Fix C-1, H-1, H-2 and H-3, with the PoCs turned into regression tests under `tests/security/`.
2. Fix M-2: the session speaks consequential read-backs itself. Decide keypad-by-default for cancel and reschedule, or set `self_service_changes: owner_task_only` until caller identity is stronger than caller ID.
3. Validate caller ID at the transport edge, with an anonymous-sentinel list. Use the stored call row as the only identity source.
4. Production database roles split (owner vs runtime). Audit tables insert-only for the runtime role; audit shipped off-host; backups and restore tested.
5. Spend and abuse controls:
   - per-call token budget;
   - daily spend ceiling with automatic fallback;
   - per-number call rate limit;
   - carrier-side concurrency, duration and toll-fraud limits;
   - provider budget alerts with an owner.
6. Brain API behind private networking (or mTLS) to the transport only, with a ≥32-byte random token. Rotation procedure documented. The limiter is not keyed on a proxy IP.
7. Admin UI never exposed: loopback or VPN only, TLS if remote, a strong password; consider removing Basic in favour of SSO.
8. Retention: purge job covering every column in M-3, scheduled; spool purge; a deletion test that greps every table.
9. Guard: extend the money and percent lexicon (M-1); run the live model against the fixtures with the probe sentences as adversarial cases; log guard blocks to monitoring.
10. Keypad and write-layer card redaction (H-2), and vendor settings on the LLM and STT provider: no retention, no training.
11. gitleaks in `pnpm check` and CI; `.gitleaksignore` for the historic fake key.
12. Run the security suites against real PostgreSQL (concurrency, triggers, roles), not only PGlite.
13. Incident runbook: how to kill the receptionist (route the number to voicemail), rotate tokens, and notify affected customers.
