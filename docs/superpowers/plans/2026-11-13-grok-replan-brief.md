# Re-plan brief for Nick AI OS (repo "gandalf") — from grok's independent critique, 2026-11-13

## Context (read first)
- Repo: `~/Documents/gandalf`, branch `main` at `e78e372`. `pnpm check` is green (90 files, 1573 tests). The working clone has NO git remote on purpose; never push, deploy, add a provider key, or create a login (CLAUDE.md invariants 8 and 12).
- Phase 1a (provider-independent receptionist core) is NOT accepted: verifier round-2 FAIL on Mediums, security re-review 0 Critical / 1 High / 4 Medium. Open findings O-1..O-8 in `docs/limitations.md`. Remediation was parked on `wip/round2-remediation` (`a42abfd`, reviewers' failing tests only, no fixes).
- Read, in order: `CLAUDE.md`, `CONTEXT.md`, `stages/07_review/output/2026-11-13-grok-independent-critique.md` (the full critique, file:line cited), `docs/superpowers/specs/2026-11-12-receptionist-core.md` (esp. the last supersession block, lines 268–290), `docs/limitations.md`, both round-2 reports under `stages/06_verify/output/` and `stages/07_review/output/`.
- Grok's verdict: plan 6/10, build 5/10. The architecture (two worlds, facts from data, integer money, adapters, pending actions) is right. The safety design is wrong: phrase/Luhn FILTERS in front of a general model, beaten by two review rounds, and the agreed fixes widen the same filter. Do NOT implement the current supersession block for O-1, O-2, O-4, O-5 as written. Re-plan those per below, record the new decisions as spec supersessions (narrowing only), then build.

## The plan (grok's, in priority order)

### 1. The model never sees a digit stream (replaces the O-1 rolling-Luhn fix)
- The server classifies DTMF. A lone `1` or `2` while a read-back is pending is the confirm/reject signal. Any other keypad run is reported to the model only as "the caller typed N digits"; raw digits are never echoed (today `input_handlers.ts:278-291`, `lines.ts:50-53` echo them).
- Phone numbers are a structured slot filled by code (the fallback machine already collects a callback number without the model: `fallback_mode.ts`, `input_handlers.ts:274-276`). Reuse that path.
- Speech digit runs of card length are replaced with a fixed sentence BEFORE the model request is built; the raw digits are not stored. Do not Luhn-rewrite history after the provider has already received a request (`history.ts:57-63` only edits later history; the vendor log keeps the fragment).
- Free-text tool fields (`create_lead.details`, `budget_text`, `purpose`, addresses) strip long digit runs before validation. Redact numeric, UUID-shaped and array tool arguments too (`tool_invocations.ts:11-27, 50-72`; security R2-L4).
- Keep the existing redactor only as a last-line defence, never as the primary control. Add the H2a–H2e split-card cases as regression tests.

### 2. Who may speak numbers: the server, from tool `say`, never the model
- The server already builds the `say` string for quotes and counters (`src/tools/public/evaluate_offer.ts:122-141`). Speak every price, slot and read-back from that string, by code.
- Model text that introduces a number is replaced, not pattern-matched. Freeze and then stop maintaining `COMMITMENT_PHRASES` and the price-word list in `spoken_claims_guard.ts` / `price_context.ts`. This replaces the O-4 / O-5 filter-widening.
- Add an outcome guard: success speech ("you're booked") must not be emitted before the tool result exists (`dialogue_loop.ts:110-120` streams text before tools run at `220-230`). Either speak outcomes from code after the tool returns, or hold the sentence until then. `speak_verbatim` and transfer `say` currently skip the guard (`164-173`).

### 3. Confirmation channel
- Every consequential confirm is keypad `1` or `2`. The model may not call `confirm_action` at all until that exists.
- Missing confidence fails CLOSED to keypad: change `src/domain/confirmation/read_back.ts:18` (`undefined` → `"voice"`) to return `"dtmf"`, matching the `NaN` branch. Phase 1a has no ASR and nothing requires a transport to send confidence, so today the default path is the model's judgment.
- Keypad `1` must confirm the proposal the caller actually HEARD, not the newest proposal (`registry.ts:284-304`, `input_handlers.ts:279-287`).
- `/spoken` is legal only for a persisted turn; its text must be a word-prefix of what that turn emitted; it takes the same lock as `/input`; cap its length (today 16,000 chars, `schemas.ts:38-42`, appended into the assistant role = injection into the trusted channel). Today `call_session.ts:98-99` silently returns when the turn row does not exist yet and `app.ts:270` still answers 204 — return an error instead. Add a fixture: `/spoken` arrives before `turn_end`.
- Confirm and the booking insert commit in ONE transaction (today `pending_actions.ts:282-322` then `registry.ts:334-390`). If the insert loses the exclusion constraint, the pending action stays `proposed`. A process death between the two must not spend the confirmation; replay or release on `/end`.

### 4. Caller ID is a hint, not an identity (replaces the O-2 fix as written)
- Public calls never set any `*VerifiedAt` field, never cancel or reschedule; they open an owner task. `owner_task_only` must apply everywhere, not only cancel/reschedule (`appointment_changes.ts:173, 266`); `get_my_appointments` must not return times for a merely presented caller ID (`get_my_appointments.ts:14-28`).
- Fix the lockout: `contacts.ts:285-286` lets anyone write an empty field and `308-310` stamps it verified on a confirmed save; with the planned "never overwrite verified" rule a spoofer who fills an empty email first locks the real customer out. New values from a public call are stored as unverified alternatives plus an owner review task.
- The line-owner release of a `stated` number (`contacts.ts:205-212, 319-330`) waits for owner approval instead of running inside the same write (the security reviewer asked for this; the spec dropped it).
- A later OTP or STIR/SHAKEN attestation from the transport may relax this. Update L-06 and T-01/T-05.

### 5. Tool arguments must be grounded in the caller's words
- `evaluate_offer` ignores the model's price unless that same amount appears in the caller's transcript for this call; `claimed_conditions` may contain only ids the caller actually said, or none (today any integer/ids the model sends are accepted; the ladder tells the model the target, `evaluate_offer.ts:107-116, 206-218`).
- `book_appointment.purpose` and addresses (up to 300 chars, read back verbatim through a tool result the model is told to say as given, `common.ts:19-23`, `read_back.ts:31-34`) are indirect prompt injection through a legitimate tool. Constrain or strip before read-back.
- `create_lead` already stores `details`/`budget_text` with no confirmation (`create_lead.ts:23-58`): it is the stored-injection sink NOW, not Phase 2. Move T-17 into Phase 1 and strip/sanitise before storage.

### 6. One vertical slice before any more safety modules (needs Bobby's gates: accounts, a test number)
- Scripted audio file → real STT → this brain → real TTS → one phone. Measure digit errors, whether confidence is present at all, DTMF granularity (one digit per input?), and time-to-first-audio. `pnpm eval:live` exists and has never run; run a real model against the existing fixtures once.
- Then the ADR 0001 bake-off. Do not add another filter round before one recorded-audio pass and one live-model pass.

### 7. Still do the uncontested fixes (nobody disputes these)
- O-3: wire `validatePolicyAgainstCatalog` at policy activation (it is called nowhere, `policy_catalog_check.ts:24`); make it check every quantity break (a smaller break with a larger `extra_discount_bps` is invisible today, `negotiation_terms.ts:51-70`); an invalid policy = no policy, audited.
- O-6: age-based purge for every personal-data column plus spool files (today transcripts only, `retention.ts`); per-number and per-day caps in addition to per-call (`dialogue_loop.ts:26-29`); document the non-owner runtime role (real-Postgres proof is BLOCKED here — say so).
- O-7: fix README stale lines; correct `docs/threat_model.md` rows T-01, T-02, T-04, T-05, T-07, T-08, T-09, T-10, T-14 (several claim controls that do not exist).
- O-8: close test gaps N06 (raw transport caller ID) and N11 (attribution window boundary).
- Put R2-L2 (admin scrypt has no global concurrency bound), R2-L3 (migration 0003 orphans pre-migration appointments) and R2-L6 (login-file uid / parent-dir / symlink checks) back into the `docs/limitations.md` open-findings table; they fell out.

### 8. Scope to defer (grok's opinion; Bobby decides)
- Leave the negotiation engine (ships disabled; where two review rounds went), the 648-line inspection UI, and retention purge until a real call has completed.

### 9. Tests to add
- Keep the 49 scripted fixtures as server regression tests. Add five where the scripted model misbehaves using only LEGAL tools: confirm after the caller said "no"; invent an offer exactly at the target; put a card number in `create_lead.details`; book with a `purpose` the caller never said; send `/spoken` before `turn_end`.
- A "concurrent booking" test on real Postgres with two connections (today two calls on one PGlite client, `booking.test.ts:143-159`; T-07 overstates it).

## How to work (standing rules)
- Record each design change as a spec supersession that only narrows behaviour, before code. Failing test first. The implementer never verifies its own unit; an independent actor re-runs the gate and the held-out suites. Update `docs/limitations.md` honestly: nothing is "working" without the command that proves it. Append the session log in `docs/sessions/` as you go. No push, deploy, vendor account, key, real call or login creation without Bobby's explicit word in the session.
