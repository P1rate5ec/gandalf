# Phase 1a security re-review (round 2): receptionist core at e125ddd

Date: 2026-11-12. Reviewer: the same independent reviewer as round 1 (wrote none of the code).
Revision: `e125ddd` on `main` (working tree clean). Read-only: the only new files in the
project are this report and `stages/07_review/output/poc_round2/`. The round 1 report and
`poc/` are untouched.

Experiments ran only in a fresh scratch clone:
`/private/tmp/claude-502/-Users-bobby-nick/b18675b6-b763-4071-b7a4-4efb90473aa9/scratchpad/secreview2/repo`.

Invariant 12 was observed:
- No login was created, chosen or submitted for any instance.
- `pnpm admin:set-login` was not run, and no server was started on a socket.
- Authentication was reviewed by reading the code and with in-process Fastify `inject`, using an in-memory record built from the repository's existing test fixture constants.
- `.env*` files were not read (session rule); that remains a coverage gap.

## Summary

| Severity | Count now | Round 1 |
|---|---|---|
| Critical | 0 | 1 |
| High | 1 | 3 |
| Medium | 4 | 5 |
| Low | 9 | 6 |
| Informational | 6 | 5 |

Each round 2 PoC asserts the claimed control, so it **fails** while the weakness exists.
`admin_dos.test.ts` only measures and prints. Placement and the run command are in
`poc_round2/README.md`.

## 1. Round 1 PoCs re-run unchanged on e125ddd

Commands: `pnpm exec vitest run tests/poc tests/unit/receptionist/poc_dtmf.test.ts`, with the files copied unchanged from `stages/07_review/output/poc/`.

| Round 1 | PoC | Result now | Evidence (PoC output) |
|---|---|---|---|
| C-1 (email takeover) | `takeover.test.ts` POC-1 | **Refused** (test passes) | The attacker gets a new contact `{"name":"Mallory","phone":"+14165559999","email":"ana@example.com"}`. Ana's contact is unchanged. The attacker lists `[]`; the victim still lists the appointment. |
| C-1 (phone overwrite) | POC-2 | **Refused** | `[{"name":"Ana Lima","phone":"+14165550101"},{"name":"Mallory","phone":null,"email":"mallory@evil.example"}]` |
| H-1 ("anonymous") | `anon.test.ts` | **Refused** | `use_caller_id_as_phone` gives `needs_correction`; the second caller gets `no_caller_id`. |
| H-2 (keypad PAN) | `poc_dtmf.test.ts` | **Refused**. The test errors only because no model request is made any more. | The session answers in code ("I can't take payment details on this line…"). The stored turn is `[card number removed]`. |
| H-2 (PAN stored) | `pan_store.test.ts` | **Refused** | `leads.details: pay with [card number removed] exp 12/29`; `tasks.body: card [card number removed]` |
| H-3 (floor) | `floor.test.ts` | **Refused** | Counter asks are `[45000, 45000, 45000]` (no target configured, so the target is the list price). The binary search converges on 45000 (the target), not the floor 37300. |

## 2. Variants against each fix

| Fix | Variant | Result | PoC |
|---|---|---|---|
| C-1 | Unverified details at call end; spool replay | Refused by code reading. Both go through the same `writeCallerDetails` binding (`src/services/contacts.ts:111` `resolveCallContact`). | — |
| C-1 | Lead and task creation | Refused. `refreshCallLinks` only propagates the call's own contact; duplicate tasks carry the call's own `contact_id`. | — |
| C-1 | Using the "line owner releases a stated copy" exception (`contacts.ts:205`, `:319`) *without* spoofing to strip a victim's number | Refused. It requires the call's validated caller ID to equal the number. | — |
| C-1 | The same exception, and rule-2 attach, **with a spoofed caller ID** | **Works.** See R2-M1. | `spoof.test.ts` |
| C-1 | Pre-registering a victim's number before the victim ever calls | Self-heals: the victim's own confirmation moves the stated copy off. Owner task raised. | code reading |
| H-1 | `+266696687`, `+7378742833`, `+2562533`, `+8656696`, `+86282452253`, trailing space, SIP URI, full-width digit, zero-width space, invalid numbers | All normalised to `null`. `+14165550101` is kept. | `normalizeCallerId` probe |
| H-1 | Any place still reading raw params | None found. The tool context comes from the stored call row (`registry.ts` `bind`). The prompt, fallback machine and spool record all use `core.callerId`. | grep |
| H-2 | A PAN split across **three** speech turns | **Works** | `poc2_card_splits.test.ts` H2a |
| H-2 | A PAN typed as two keypad entries | **Works** | H2b |
| H-2 | Half spoken, half typed | **Works** | H2c |
| H-2 | Digits separated by an ordinary word ("4111 uh 1111 …") | **Works** (a documented gap in the redactor header) | H2d |
| H-2 | **One keypad digit per input** (how many transports deliver DTMF) | **Works**: all 16 digits reach the model in order | H2e |
| H-2 | Number argument, UUID-shaped string, array of 4-digit groups | Stored unredacted in `tool_invocations.args` | `arg_carriers.test.ts` (R2-L4) |
| H-2 | Mixed digit and word form "4111 one one one 1111 1111" | Not redacted | probe |
| H-2 | Audit data | No 4-or-more-digit runs found in audit rows after the carrier tests; audit carries counts and ids only. | `arg_carriers.test.ts` |
| H-3 | Remaining floor-dependent observable: `target_below_floor` | **Leaks a bracket**. See R2-L1. | `floor_bracket.test.ts` |
| H-3 | `offer_review` task text, which says "below your minimum" | Owner-only: no public tool returns task bodies, and neither `say` nor any tool result includes it. Phase 2 must treat it as data (T-17). | code reading |
| H-3 | Timing | `isOfferBelowFloor` is computed on every evaluation and both branches write the same rows. No useful timing difference by reading; not measured. | code reading |
| H-3 | Cap bypass | The cap is per call and product. A new call, or another SKU in the same category (same rule), resets it. With the ladder floor-free, a bypass gains only the R2-L1 bracket. | code reading |

## 3. Round 1 finding → status now

| Round 1 | Status | Evidence |
|---|---|---|
| C-1 contact takeover | **Fixed** for callers who do not spoof. Residual under spoofing → R2-M1. | PoC re-run; `spoof.test.ts` |
| H-1 non-E.164 caller ID | **Fixed** | PoC re-run; normalisation probe |
| H-2 PAN to model and storage | **Partially fixed**. Single-input cases fixed; the multi-input variants work → R2-H1. | `poc2_card_splits.test.ts` |
| H-3 floor recovery | **Fixed** (exact recovery). Residual bracket → R2-L1. | PoC re-run; `floor_bracket.test.ts` |
| M-1 guard lexical bypasses | **Mostly fixed**: every round 1 probe sentence except "It's 499 even." and "Ten thousand Canadian." is now blocked. Residual → R2-L5. | Guard probe (`secreview2/guard_round2.out`) |
| M-2 keypad confirm without read-back | **Fixed**, assuming the transport is honest (I-R2-2). `canConfirm` refuses without `read_back_spoken`. | Code; `read_back_spoken.test.ts` exists |
| M-3 retention | **Partially fixed**. Contact deletion now covers `job_type`, `product_requests.terms` and `phone_ownership`. `negotiation_events.result` stores only known ids and counts. Still open: the age-based purge (`purgeExpiredTranscripts`) blanks only `call_turns`; spool files are not erased. | `retention.ts`; `negotiation.ts:122` |
| M-4 audit append-only vs owner role | **Not fixed** (documented as a SQL comment in migration 0003). | migration 0003 |
| M-5 spend and abuse | **Partially fixed**: 120 model calls and 200 tool calls per call. No per-number, daily or global budget. | `business.ts`, `dialogue_loop.ts` |
| L-1 limiter lockout | **Partially fixed**. `trusted_transport_addresses` exists in `buildBrainApp`, but nothing (CLI or env) sets it, so the shipped `pnpm brain` behaves as before. `trustProxy: false` is now explicit. | grep shows no caller |
| L-2 import-boundary checker | **Not fixed** (script unchanged) | diff |
| L-3 admin error logging | **Fixed** (error class and code only) | `admin/app.ts` |
| L-4 attribution affirming a price | **Partially fixed**. Same-sentence affirmation is blocked; splitting it across sentences passes ("You said 10 dollars. Deal."). | Guard probe |
| L-5 card redaction forms | **Partially fixed**. Full-width and slash forms are fixed; the mixed digit-and-word form is not. | probe |
| L-6 PGlite directory mode | **Not fixed** (`src/db/client.ts:53`) | code |
| I-1 gitleaks history | **Fixed** (`pnpm secrets` exits 0). gitleaks is still not in `pnpm check`. | §6 |
| I-2 weak secrets | **Admin: fixed** (scrypt login, minimum 12 characters). Brain token: unchanged (minimum 16 characters, no entropy check). | `login_store.ts`, `env.ts` |
| I-3 payload hash tautology | Unchanged | — |
| I-4 booking not tied to the proposed contact | Not re-verified | — |
| I-5 SQL and LIKE | Unchanged (sound) | — |

## 4. New findings

### High

#### R2-H1. A card number still reaches the model, and storage, when it arrives in more than one input

- **Where:** `src/receptionist/input_handlers.ts:110` (`lastCallerTurn` holds only the previous *speech* turn, and is cleared by keypad input), `:253-290` (each keypad input is redacted alone, then echoed to the model as `[keypad: caller pressed N]`); `src/domain/safety/redact_card_numbers.ts` (single text, or a pair of texts, only).
- **Attack:** A caller (or a model prompting for it) gives a card number in pieces. All four cases put the full digit sequence in the model request and in `call_turns`:
  - three speech turns ("4111 1111" / "1111" / "1111");
  - two keypad entries;
  - speech then keypad;
  - a single keypad digit per `/input`, which is how many transports deliver DTMF.

  The model, and the model vendor, receive the PAN. Once the model has it, it can store it without tripping redaction (R2-L4, or a word separator in `create_lead.details`). Invariant 6 and threat T-08 remain broken for realistic input.
- **Reproduction (ran):** `poc_round2/poc2_card_splits.test.ts`. Output:
  - H2a, H2b, H2c and H2d: `model digits contain PAN: true | stored contains PAN: true`.
  - H2e: `keypad events in last model request: 16 | digits in order: 4111111111111111`.
- **Fix:**
  - Keep a rolling per-call buffer of recent digit groups across caller inputs of *both* kinds (for example, the last 19 digits plus their sources). Run Luhn over every window spanning inputs, and rewrite every contributing stored turn and history entry.
  - Do not echo keypad digits to the model at all, except a single decisive `1` or `2` while a read-back is pending. Otherwise say only "the caller typed N digits".
  - Buffer keypad digits until `#` or a timeout, before the model sees anything.
  - Add the H2a–H2e cases to `tests/regression/`.

### Medium

#### R2-M1. A spoofed caller ID still gives full write authority over the line's contact, and the effect persists

- **Where:** `src/services/contacts.ts:111` (`resolveCallContact` rule 2 attaches to the `caller_id` contact), `:205` and `:319` (line-owner release of a `stated` number); migration 0003 line 9 (every existing number is backfilled `stated`).
- **Attack:** With a spoofed caller ID equal to the victim's number:
  - (a) If the victim's contact is `caller_id`-owned, the attacker attaches to it. They overwrite the confirmed name and email (stamped verified), list the victim's appointments and cancel them. POC2-C1a output: `[{"name":"Mallory","phone":"+14165550101","own":"caller_id","email":"mallory@evil.example","ev":true}]`, and the spoofer lists the appointment.
  - (b) If the victim's number is `stated` (every pre-migration customer), the attacker's "use the number I'm calling from" releases it to the victim's `phone_raw`. The attacker's contact becomes the line owner, with the attacker's verified email. When the real customer calls next and confirms only name and caller ID, they attach to that contact and book on it. Their record keeps `mallory@evil.example`, so confirmations (once messaging is on) go to the attacker. POC2-C1b output: the booking goes to `Ana Lima mallory@evil.example`.

  `docs/limitations.md` L-06 still says only "Spoofing can cancel someone's visit; it reveals only date and time". That understates this: spoofing now also rewrites the record and persists into the real customer's future calls.
- **Reproduction (ran):** `poc_round2/spoof.test.ts`.
- **Fix:**
  - A public call must never overwrite a *verified* name or email on an attached contact. Store new values as unverified alternatives, plus an owner review task.
  - The line-owner release should raise a task and wait for owner approval rather than run immediately.
  - Read back the stored email when attaching by caller ID ("I have your email as …").
  - Consider `self_service_changes: owner_task_only` by default until STIR/SHAKEN attestation is available from the transport.
  - Update L-06 and T-05.

#### M-3 (carried, partially fixed). Age-based retention covers only transcripts

- **Where:** `src/services/retention.ts` (`purgeExpiredTranscripts`).
- **Detail:** These are never expired: `tool_invocations.args` and `.result`, `pending_actions.payload` and `.read_back`, `leads` free text, `tasks.body`, `appointments.purpose`, `outbound_messages`, `job_sites`. Spool files are only warned about.
- **Fix:** As in round 1.

#### M-4 (carried, not fixed). The append-only triggers bind only ordinary DML

- **Where:** migration 0003 (comment only).
- **Detail:** No runtime role exists in code or the runbook, and no test runs on real Postgres.
- **Fix:** As in round 1.

#### M-5 (carried, partially fixed). Spend bounds are per call only

- **Detail:** One call is bounded at 120 model requests, each carrying the full history (up to 80 turns). Nothing limits calls per number, per day, or total spend.
- **Fix:** As in round 1.

### Low

#### R2-L1. The negotiation floor is still bracketable through `target_below_floor`

- **Where:** `src/domain/pricing/evaluate_offer.ts:204`; `negotiation_terms.ts` (`target_below_floor`).
- **Detail:** When claimed conditions, bundles or quantity breaks push the target below the minimum, every offer escalates at once. Without them, the ladder counters and ends at the target. A caller compares the two in separate calls (or other SKUs) and learns the floor is above target(with concessions). In the PoC, `no condition: counter@42750, counter@40500, counter@38250 | with pickup: escalate, escalate, escalate`, so the floor lies in (36000, 38250]; the real floor is 37300. The bracket is as coarse as the discrete concession set. It is a natural owner configuration, and `validatePolicyAgainstCatalog` only reports it.
- **Fix:**
  - Refuse to activate such a policy (validate at approval time, per condition and bundle combination).
  - Or clamp concessions so the target never goes below the floor, keeping the response identical (counter-ladder shape) and escalating only at the end.

#### R2-L2. Admin authentication has no global bound on scrypt work

- **Where:** `src/http/admin/auth.ts:47-65`.
- **Detail:** In-flight checks are bounded per address (10), so 30 parallel requests from one address gave `{"401":10,"429":20}`. There is no global bound. With the production cost (N=2^15, r=8), each check takes about 80 ms and 32 MiB in the 4-thread libuv pool.
- **Measured:** In-process, 200 wrong-password requests from 200 addresses delayed a correct login from 79 ms to 3,732 ms; 40 requests added about 101 MB RSS. The same pool serves file I/O. This only matters if the UI is exposed, but an exposure turns it into a cheap denial of service against the UI and the process.
- **Fix:**
  - A global semaphore (for example, 2 concurrent derivations) with a short queue and a fast 429 when full.
  - A global failure budget in addition to the per-address one.
- **PoC:** `poc_round2/admin_dos.test.ts` (in-memory record, `inject`, no socket).

#### R2-L3. Migration 0003's backfill orphans every existing customer's self-service

- **Where:** `src/db/migrations/0003_identity_binding_and_read_back_spoken.sql:9`, with `contacts.ts:111`.
- **Detail:** A pre-migration customer calling from their own line is not attached (`stated`). They get a **new** contact, and confirming their number moves it off their old record. Their existing appointments stay on the old contact, which now has no `phone_e164`, so self-service can never reach them again. The PoC shows `get_my_appointments` is `[]` before and after confirming, and there are two "Ana Lima" contacts.
- **Impact now:** No production data exists, so this is low today. It matters for any import of an existing customer list.
- **Fix:** On a line-owner confirmation, re-attach (or offer the owner a one-click merge of) the record that held the number, instead of creating a new one. At minimum, move that contact's future appointments too. Document an import procedure that sets `caller_id` only for verified lines.
- **PoC:** `poc_round2/backfill.test.ts`.

#### R2-L4. Argument redaction skips non-string carriers and exempt UUID shapes

- **Where:** `src/services/tool_invocations.ts:19` (whole-string UUID exemption), `:26` and `:50` (only strings are redacted).
- **Detail:** All three of these are stored unredacted in `tool_invocations.args`:
  - `offered_unit_price: 4111111111111111` (a number);
  - `appointment_id: "41111111-1111-1111-0000-000000000000"` (UUID-shaped);
  - `claimed_conditions: ["4111","1111","1111","1111"]`.

  It is Low on its own (the model must already have the PAN) but becomes reachable through R2-H1.
- **Fix:**
  - Redact numbers of 13–19 digits.
  - Run cross-element Luhn over arrays.
  - Exempt only UUIDs that exist in this call (a confirmation id or appointment id the call has seen), or only for fields whose schema is `uuid`.
- **PoC:** `poc_round2/arg_carriers.test.ts`.

#### R2-L5. Residual guard and redaction gaps

- **Where:** `src/domain/safety/` (money and percent extraction, the attribution rule, the card redactor).
- **Detail:** With an empty ledger, all of these passed: "It's 499 even.", "Ten thousand Canadian.", "It's in the low thousands.", "That'll be nine-ninety-nine.", "It's ninety nine ninety nine", "It's half of the list price.". Splitting attribution and acceptance across sentences also passes ("You said 10 dollars. Deal."). Card form "4111 one one one 1111 1111" is not redacted.
- **Fix:** Add these to the held-out fixtures. Treat an acceptance word anywhere in the same turn as a caller-attributed figure as a commitment.

#### R2-L6. The login file trust check is mode-only

- **Where:** `src/http/admin/login_store.ts:196-198`.
- **Detail:**
  - The file owner (uid) is not checked against the process uid.
  - The parent directory's permissions are not checked. `var/` may already exist as 0755 from the PGlite `mkdirSync`, and `writeLoginFile` sets 0700 only when it creates the directory, so a group- or world-writable parent would let another user swap the file.
  - `openSync` follows a symlink at the path.
  - `ADMIN_LOGIN_FILE` lets whoever controls the environment point the server at any 0600 file.
- **Fix:** Check `stat.uid === process.getuid()`, check the parent directory is not group- or world-writable, and open with `O_NOFOLLOW`. Log (without values) when `ADMIN_LOGIN_FILE` is not the default.

#### L-1, L-2, L-6 (carried)

See the status table in §3.

### Informational

- **I-R2-1. Nothing technically prevents anyone other than Bobby from creating the login (reported honestly, as asked).** The control is procedural. By code reading (none of these were run):
  - Anyone, or any agent, with write access to the file system can write `var/admin_login.json` directly, or set `ADMIN_LOGIN_FILE` to their own file.
  - `runSetLogin` is exported with an injectable `isTty` and prompts (`src/cli/admin_set_login.ts:16,34`), so a script can import it and call it with `isTty: true`. `hashNewLogin` and `writeLoginFile` are also exported.
  - The TTY check (`:126`) is satisfied by any pseudo-terminal wrapper (for example `script(1)`, `expect`, or a pty library). Piped stdin is refused.

  There is no environment variable, argument or stdin path inside the CLI itself. The CLI prints neither the password nor the hash; it prints the user name and the path. Raw-mode input is not echoed.
- **I-R2-2. `/spoken` is fully trusted.** An authenticated transport (buggy or malicious) can:
  - report any text as spoken, which marks any matching read-back confirmable;
  - inject up to 16,000 characters of arbitrary assistant text into the model history (`call_session.ts:97` `rewriteTurn`);
  - do this without a rate limit.

  The design accepts this. Constrain `spoken.text` to be a prefix or subset of what was emitted for that turn.
- **I-R2-3. Superlinear text scanning (ReDoS check).** Timings use adversarial repeated units (inputs listed in `secreview2/redos.ts`).
  - `extractMoneyAndPercentClaims` / `guardSpokenClaims` on "one one one …": 17/29 ms at 2,000 characters, 115/164 ms at 4,000, 781/1,223 ms at 8,000, and about 7.9 s / 12.0 s at 16,000. Roughly cubic.
  - `redactCardNumbers`: 86 ms at 16,000.
  - `detectCrossTurnCard`: 292 ms at 16,000 (the fallback path 347 ms).
  - Normaliser, emergency screen and sentence splitter: 1.3 ms or less.

  No catastrophic regex backtracking was found. Current inputs are bounded (caller speech 2,000 characters, model output 400 tokens, `/spoken` text is not guarded), so there is no live exposure. Add explicit input-length caps inside these domain functions so a future path cannot reach them with 16 KB.
- **I-R2-4.** A cross-turn false positive (a 10-digit phone number at the end of one turn, plus digits at the start of the next that pass Luhn) replaces the phone number in the stored previous turn and history. This affects only the caller's own call; it is data loss, not exposure.
- **I-R2-5.** The `.gitleaks.toml` allowlist is scoped to rule `generic-api-key` and one test path, which is acceptable; other rules, including vendor-specific key rules, still scan that file. A finding fingerprint (or a regex on `sk-test-`) would be narrower. gitleaks is still not part of `pnpm check`, although T-09 claims it is in the gate.
- **I-R2-6.** A per-request scrypt check means every admin page view costs about 80 ms of CPU. That is acceptable for a single user; note it if the UI ever gets assets or polling.

## 5. Threat-model controls: updated verdicts

| ID | Round 1 | Now | Basis |
|---|---|---|---|
| T-01 | Not as claimed | **Partially** | Identity binding holds for unspoofed callers. A spoofed caller ID retains write authority (R2-M1). |
| T-02 | Partially | **Partially (much improved)** | R2-L5 residuals |
| T-03 | Not as claimed | **Confirmed, with a residual bracket (R2-L1)** | Ladder is floor-free; same response below target; cap per call and product. |
| T-04 | Partially | **Confirmed**, given an honest transport (I-R2-2) | `read_back_spoken` gate |
| T-05 | Worse than stated | **Partially** | Purpose removed; owner notified. Spoofing still allows cancel and reschedule, and now also contact overwrite and persistence (R2-M1). |
| T-06 | Confirmed | Confirmed | unchanged |
| T-07 | Confirmed (PGlite) | Confirmed (PGlite) | unchanged |
| T-08 | Partially | **Partially** | R2-H1, R2-L4 |
| T-09 | Partially | **Partially** | `pnpm secrets` exits 0; not in `pnpm check` |
| T-10 | Partially | **Partially** | Per-call model and tool caps added. Per-number rate limit and daily spend alarm: not implemented. |
| T-11 | Confirmed | Confirmed (lexicon extended; not re-reviewed in depth) | — |
| T-12 | Confirmed | **Confirmed**; L-1 exemption not wired | — |
| T-13 | Confirmed | **Confirmed** (scrypt login, username and timing safe, per-address in-flight bound), with R2-L2 and R2-L6 | in-process tests |
| T-14 | Partially | Partially (documented only) | M-4 |
| T-15 | Partially | Partially | M-3 |
| T-16, T-17 | N/A | N/A | Phase 2. T-17 note: owner task bodies now contain floor information and caller-originated text. |
| T-18 | Confirmed | Confirmed | — |

## 6. Tool results

| Check | Command | Exit | Result |
|---|---|---|---|
| Dependencies | `pnpm audit --prod` | 0 | No known vulnerabilities |
| Secrets, history | `pnpm secrets` (`gitleaks detect --no-banner --redact`, with `.gitleaks.toml`) | 0 | 14 commits, no leaks |
| Secrets, tree | `gitleaks dir --no-banner --redact .` | 0 | No leaks |
| Gate | `pnpm check` script | — | Still biome, tsc, boundaries, vitest; **no gitleaks** |

## 7. Docs that are now inaccurate

- `docs/limitations.md` has **not changed since `5e26e8e`**.
  - L-06 understates spoofing (R2-M1) and still describes the pre-fix model.
  - There is no row for the multi-input card gaps (R2-H1), the word-separated digit gap, or the migration orphaning (R2-L3).
  - The "Rate limiting by caller number, spend caps" row does not mention the new per-call model and tool caps.
- `docs/threat_model.md`:
  - T-09 claims "`gitleaks` in the gate"; it is not in `pnpm check`.
  - T-10 lists a per-number rate limit and a daily spend alarm as controls; neither exists.
  - T-08 says "redaction before the model"; that is not true for multi-input card numbers.
  - T-14 omits the owner-role caveat now recorded in migration 0003.
  - T-05 does not mention that a spoofer can now rewrite the attached contact.

## 8. Phase 1b pre-launch checklist (updated)

1. Fix R2-H1 (cross-input card buffer; no raw keypad echo) and R2-M1 (no overwrite of verified fields from a public call; owner-approved release). Turn the `poc_round2` tests into regression tests.
2. Update `docs/limitations.md` and `docs/threat_model.md` per §7.
3. Decide self-service under spoofing: `owner_task_only`, or a confirmation code, or STIR/SHAKEN attestation from the transport.
4. Transport contract: DTMF buffering semantics; `/spoken` must report only what was played; wire `trusted_transport_addresses` from config; private networking or mTLS; a brain token of at least 32 random bytes.
5. Production database roles (owner vs runtime), with a real-Postgres test that the runtime role cannot disable triggers. Backups and a restore test. Audit shipped off-host.
6. Spend controls: a per-call token budget (not only a request count), a daily process-wide ceiling with automatic fallback, a per-number call rate limit, and carrier and provider limits with an alerting owner.
7. Retention: age-based purge for every column in M-3, plus spool purge; the full-scan test extended to the purge.
8. Admin UI: loopback or VPN only. Global scrypt concurrency bound (R2-L2). Login-file uid, parent-directory and no-follow checks (R2-L6). PGlite data directory created 0700.
9. Negotiation: refuse to activate a policy with any target-below-floor combination (R2-L1) before enabling negotiation.
10. Customer import procedure that sets `phone_ownership` correctly (R2-L3).
11. gitleaks in `pnpm check` and in CI.
12. Live-model evaluation including the guard residuals (R2-L5) and the card-split fixtures.
13. Incident runbook (kill switch to voicemail, token rotation, customer notification).
