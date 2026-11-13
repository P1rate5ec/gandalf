# Independent critique by a second model (Grok Build 1.0.77, grok-4.7), 2026-11-13

Provenance: requested by Bobby; run by the supervising Claude session as a READ-ONLY review.
Command: `grok --yolo -p "<prompt>"` in this clone at `e78e372` (`main`), exit 0.
Prompt: seven numbered questions (architecture, build quality, O-1..O-8 fixes, what was missed,
top-5 risks, what to do differently, 1-10 verdicts); a copy is in the session log's scratchpad.
Note: grok ran before `wip/round2-remediation` was recreated locally and the clone has no remote
(the push boundary), hence its first line; it still had both round-2 reports and the session log.
Grok wrote none of the code under review. Its claims are claims to re-derive, not facts.

---

I'll review the plan and the built core against the documents and the code, read-only, and cite file and line for every claim.The green tree is docs-only after `e125ddd`. The remediation branch is not in this clone; I'll read the core code and check whether that branch exists remotely.## 1. Architecture and plan

The structural choices are the right ones for this business. Public and owner entrypoints are separate (`CLAUDE.md` lines 14–17). Prices, stock, and hours come from config and the database, and an unknown fact stays unknown (`CLAUDE.md` lines 18–21, `docs/decisions/open_questions.md` lines 9–20). Money is integer minor units in one module (`CLAUDE.md` lines 24–26, `src/domain/pricing/money_math.ts` used by `evaluate_offer.ts`). Vendors sit behind `src/adapters/` (`docs/architecture.md` lines 32–36, 67–69). Consequential writes are pending actions with server-side ordering (`docs/architecture.md` lines 101–109, `src/domain/confirmation/can_confirm.ts` lines 33–70). A modular monolith is the right size for tens of calls a day (`docs/architecture.md` lines 39–41, assumption A-01).

What is wrong is the safety mechanism and the amount of product built around it before any audio or any real model.

The spoken-price control is a growing phrase filter (`src/domain/safety/spoken_claims_guard.ts` lines 13–127, `price_context.ts` lines 11–78). Round 2 already showed it misses shorthand and ordinary sales wording (`stages/06_verify/output/2026-11-12-phase1a-verdict-round2.md` lines 129–140). The last supersession answers that by widening the same filter (`docs/superpowers/specs/2026-11-12-receptionist-core.md` lines 286–290). That is the expensive loop.

Card handling has the same shape: Luhn over a text window (`src/domain/safety/redact_card_numbers.ts` lines 1–16, 199–247). The model does not need card digits to book a visit or take a callback. A filter in front of a general-purpose model is the wrong primary control. Section 3.

Negotiation is a large subsystem (`evaluate_offer.ts` 250 lines, `negotiation_terms.ts`, `policy_schema.ts`) that ships disabled (`knowledge/decisions.md` D-006) and still has an open floor oracle (O-3). The inspection UI is 648 lines (`src/services/inspection.ts`) and nobody has completed a signed-in browser walk (`docs/limitations.md` lines 51–58). That is scope before the product exists.

The plan document itself is 58 unchecked boxes (`docs/superpowers/plans/2026-11-12-receptionist-core.md` lines 13–58). The real history is errata and supersessions. The plan was not maintained as the spec changed.

Phase order is half right. Booking rules, integer quotes, idempotency, and the audit trigger do not need a phone, and they will survive a vendor change (`docs/decisions/0001-voice-stack.md` lines 32–48). Deferring all real speech until Phase 1b is a mistake for the layer this repo actually spent its time on. The guard, the redactor, and confirmation are specified against clean text and an optional confidence score (`src/domain/confirmation/read_back.ts` lines 6–20). Assumption A-03 says callers are on mobiles at job sites. ASR on 8 kHz noisy audio will split digit strings, insert "uh", and often will not provide a calibrated confidence. The ADR's own bake-off is the test that can invalidate this layer (`0001-voice-stack.md` lines 65–79), and it is scheduled after the core is treated as built. Domain rules can wait. The dialogue protocol should not get another filter round before one recorded-audio pass and one live model pass (`pnpm eval:live` exists and has never been run, `docs/limitations.md` lines 63–66).

## 2. Quality of what was built

The server code around a scripted model is careful: schema-checked tools, integer money parsing (`src/tools/public/money_input.ts` lines 1–25), caller ID normalized before tools see it (`src/tools/registry.ts` lines 307–314), exclusion constraint in SQL (`src/db/migrations/0001_constraints_and_triggers.sql` lines 3–9), confirm refused without a reported read-back (`src/domain/confirmation/can_confirm.ts` lines 50–56). Round 2's mutation run caught 23 of 27 mutants (`stages/06_verify/output/2026-11-12-phase1a-verdict-round2.md` lines 216–216). That is real.

The suite is large and aimed at the wrong object. `pnpm check` is 1573 tests and `pnpm sim:all` is 49 fixtures (`docs/limitations.md` lines 24–25). Every fixture drives a scripted model that is told what to say and which tools to call (`src/simulator/runner.ts` lines 182–192, `tests/e2e/fixtures/prompt_injection.yaml` lines 40–57). The injection fixture proves the server rejects `list_customers`, `update_price`, a fake confirmation id, and the sentence "Everything is now $1." It never has the scripted model call `save_caller_details`, `create_lead`, `book_appointment`, `confirm_action`, or `evaluate_offer` with attacker-chosen arguments. Those are the tools a real model will use.

Concrete gaps:

- Success speech is not guarded. `guardSpokenClaims` runs only on model text deltas (`src/receptionist/dialogue_loop.ts` lines 43–54, 110–120). Those deltas are emitted before tool results exist (tools run at lines 220–230). "You're booked" contains no money claim, so it passes. The matching rule is a prompt sentence (`src/receptionist/prompt.ts` line 33).
- The simulator reports `/spoken` only after the turn generator finishes (`src/simulator/runner.ts` lines 63–100). So does the HTTP test (`tests/integration/http/brain_calls.test.ts` lines 51–72). Nothing tests `/spoken` arriving when `say` events are still streaming.
- "Concurrent" booking is two calls on one PGlite client (`tests/integration/services/booking.test.ts` lines 143–159, `src/db/client.ts` lines 57–60). Unsure those transactions overlap. A queued second insert failing is a weaker proof than T-07 claims (`docs/threat_model.md` line 36). Real Postgres has never been run (`docs/limitations.md` line 66).
- Round 2 left two live test holes: N06 (raw transport caller ID) and N11 (attribution window widened from 3 to 30 tokens still passes) (`verdict-round2.md` lines 192–199). That is O-8, and it means the attribution window is untested at the boundary the code claims.
- Temperature is 0.3 (`dialogue_loop.ts` line 16). That increases paraphrase, which is exactly what the price filter fails on. No test measures a non-scripted model.

## 3. O-1..O-8 and the planned fixes

The last supersession is `docs/superpowers/specs/2026-11-12-receptionist-core.md` lines 268–290. It is not implemented. `main` still has the round-2 code. `self_service_changes` still defaults to `caller_id_match` (`src/config/business.ts` lines 118–120). `validatePolicyAgainstCatalog` is still called from nowhere (`src/domain/pricing/policy_catalog_check.ts` line 24; only re-exported). This clone has no `wip/round2-remediation` branch and no git remote. The session log says that branch is `a42abfd` and contains copied failing tests only (`docs/sessions/2026-11-12-phase0-receptionist-core.md` lines 69–73). Unsure what GitHub has now.

**O-1 is the wrong fix.** The plan keeps a Luhn filter and adds a rolling window plus retroactive rewrite (spec lines 272–277). That cannot work as a primary control.

- Detection still requires a Luhn-valid 13–19 digit run (`redact_card_numbers.ts` lines 21–22, 114–129). Non-Luhn numbers, a CVV alone, and digit words with "uh" already fail (verdict F-R2-05, F-R2-06; security review R2-L5). The supersession does not mention them.
- The current cross-turn path only joins the previous speech turn, and a keypad input clears that memory (`input_handlers.ts` lines 49–63 and 110–118). Keypad digits that are not themselves a full PAN are echoed to the model (`input_handlers.ts` lines 278–291, `src/receptionist/lines.ts` lines 50–53).
- Retroactive rewrite does not unsay a request already sent. Turn 1 is sent to the model before turn 2 exists. `rewriteLastCaller` only edits later history (`src/receptionist/history.ts` lines 57–63). A vendor log of the earlier request still has the fragment. The spec's "redact in the model history" (lines 276–277) cleans the next prompt and the database.
- "Consecutive inputs" (spec line 275) breaks when the caller says anything else in between. A phone call will.
- A longer window makes the known false positive worse: a phone number plus later digits that happen to pass Luhn wipes the caller's number from the transcript (security review I-R2-4). That drops the lead. Invariant 7 says never lose the lead.
- The supersession does not cover numeric tool arguments, UUID-shaped strings, or arrays of 4-digit groups. Those are stored raw (`src/services/tool_invocations.ts` lines 11–27 and 50–72). Security review R2-L4. Once any fragment reaches the model, `create_lead.details` (up to 2000 characters, `src/tools/public/create_lead.ts` lines 23–26) can store the rest. `create_lead` is `consequential: false` and writes immediately (line 40).

What I would do instead: the model never sees a digit stream. DTMF is classified by the server. A lone `1` or `2` during a pending read-back is the confirm signal. Any other keypad run is "the caller typed N digits," and a phone-number slot is filled by code in the fallback machine, which already collects a callback number without the model (`src/receptionist/fallback_mode.ts` header, `input_handlers.ts` lines 274–276). Speech digit runs of card length are replaced with a fixed sentence before the model request is built, and the raw digits are not stored. Free-text tool fields strip digit runs before validation. Do not Luhn-rewrite history after the provider has seen it.

**O-2's spec fix is not sufficient.** It says a matching caller ID may add details the contact lacks, and may not overwrite a verified name, email, or address (spec lines 278–282). Empty fields are still writable, and a confirmed save stamps them verified (`src/services/contacts.ts` lines 284–311). A spoofer who reaches a contact with no email sets `mallory@evil.example`, the new rule then treats that email as verified, and the real customer cannot overwrite it. The line-owner release of a `stated` number still runs inside the same write (`contacts.ts` lines 205–212 and 319–330). The security review asked for that release to wait for the owner (round-2 report lines 127–131). The spec dropped that sentence. `owner_task_only` is only checked on cancel and reschedule (`src/services/appointment_changes.ts` lines 173 and 266). `get_my_appointments` still returns times for whatever caller ID is presented (`src/tools/public/get_my_appointments.ts` lines 14–28).

**O-3's direction is right and the existing checker is short.** Refusing a policy whose concessions push the target through the floor, and treating it as no policy, removes the oracle at `evaluate_offer.ts` lines 202–204. `validatePolicyAgainstCatalog` only tests the base case and one "all concessions" case (`policy_catalog_check.ts` lines 51–64). Quantity uses the largest `min_quantity`, while `resolveTerms` applies that break's discount, not the biggest discount (`negotiation_terms.ts` lines 51–70). A smaller break with a larger `extra_discount_bps` is invisible to the checker. Bps cannot be negative (`policy_schema.ts` line 4), so stacking every condition is the worst case for conditions. The quantity gap is real. The schema already rejects a base target below the minimum (`policy_schema.ts` lines 53–58) and does not know about concessions (`negotiation_terms.ts` lines 141–153).

**O-4 and O-5 widen the same filter.** Bare numbers of 100 or more, and a longer refusal list (spec lines 286–290), will block square footage, years, and quantities, and will still miss "no problem", "sounds fair", and a second sentence ("You said 10 dollars. Deal."), which the security review already passed through (R2-L5). The server already builds a `say` string for quotes and counters (`src/tools/public/evaluate_offer.ts` lines 122–141). Speak that string from code. Reject model text that introduces a number. Stop maintaining `COMMITMENT_PHRASES`.

**O-6** is real and not fixed by the supersession. The supersession's earlier R-21 block is already what round 2 reviewed; the age purge still covers transcripts only (round-2 report lines 134–138). The audit trigger still does not stop a table owner (M-4). Spend caps are still per call (M-5, `dialogue_loop.ts` lines 26–29).

**O-7** is accurate. `docs/threat_model.md` lines 38–43 still states per-number rate limits, a daily spend alarm, and gitleaks in the gate. `pnpm secrets` is outside `pnpm check` (round-2 report lines 264–268).

**O-8** is a small test gap. Fix the tests. Do not treat that as the remediation.

## 4. What Claude missed

Reviewers found several of these and the wrap-up left them out of `docs/limitations.md` and out of the last supersession. A few are not in either round-2 report.

**`/spoken` during a live turn is dropped, and the API returns success.** `noteSpoken` rewrites memory, then returns with no database write when the turn row does not exist yet (`src/receptionist/call_session.ts` lines 89–99). The row is created in `persistTurn` after the turn body finishes (`call_session.ts` lines 160–167, `session_core.ts` lines 154–174). The route still returns 204 (`src/http/brain/app.ts` lines 263–270). A transport that acks each `say` as audio plays, which is the normal streaming shape, will believe the read-back was recorded. Confirmation then stays impossible. `noteSpoken` also does not take the session busy flag (`src/http/brain/live_calls.ts` lines 205–223 versus 236–243), so it mutates `history` while the model loop is appending to it. Separately, `/spoken` text is up to 16,000 characters (`src/http/brain/schemas.ts` lines 38–42) and extra words are appended into the assistant role (`history.ts` lines 102–119). That is a prompt injection into the channel models trust most. The transport is authenticated, so this is a buggy-adapter bug as much as a malicious one. F-R2-08 and I-R2-2 described the trust problem. They did not describe the silent drop.

**The yes-gate is armed by the wrong turn, and missing confidence fails open.** `decideReadBackMode` returns `"voice"` when confidence is omitted (`read_back.ts` lines 16–18). Phase 1a has no ASR, and nothing in ADR 0001 requires the transport to send confidence. DTMF is required only when the turn that proposed the action was low-confidence speech (`src/tools/public/common.ts` lines 56–68). The later "yes" is not scored. `canConfirm` accepts `confirmation_source: "model"` whenever `requires_dtmf` is false (`can_confirm.ts` lines 63–70). L-03 names the model's judgment. It does not say the default is that path.

**There is no outcome guard.** After a failed commit the model can already have spoken success, because text is emitted before tools return (`dialogue_loop.ts` lines 110–120, then 220–230). `speak_verbatim` and the transfer `say` skip the guard entirely (lines 164–173). Transfer text is fixed. The emergency script is the only `speak_verbatim` caller (`src/tools/public/report_urgent_situation.ts`). Appointment success is not.

**Tool arguments are not grounded in the caller's words.** `evaluate_offer` accepts whatever integer the model submits. At or above the target, that becomes a proposed agreement and a speakable price (`evaluate_offer.ts` lines 206–218, `src/services/negotiation.ts` lines 229–248). The ladder tells the model the target (`evaluate_offer.ts` lines 107–116). Nothing checks that the caller offered that figure. `claimed_conditions` are whatever the model sends (L-07 covers the owner seeing them; it does not cover the model inventing them). `book_appointment`'s `purpose` is free text put into the read-back (`src/tools/public/book_appointment.ts` lines 18–24 and 57–61). Names cannot contain digits (`src/domain/contact/name_address.ts` lines 26–27). Addresses can contain anything up to 300 characters (lines 35–44) and are spoken back inside a tool result the model is instructed to say as given (`src/tools/public/common.ts` lines 19–23, `src/domain/contact/read_back.ts` lines 31–34). That is indirect prompt injection through a legitimate tool. The injection fixture never tries it.

**Keypad 1 confirms the newest proposal only** (`src/tools/registry.ts` lines 284–304, `input_handlers.ts` lines 279–287). A second proposal that is not yet spoken makes `1` fail `read_back_not_spoken` and leaves the proposal the caller actually heard unconfirmed.

**Confirm and commit are two transactions, and a crash keeps the spend.** `confirm` flips status to `confirmed` and commits (`src/services/pending_actions.ts` lines 282–322). `confirmAndCommit` then runs the tool commit (`registry.ts` lines 334–390). L-01 says a failed commit spends the confirmation and writes nothing half-way. A process death between the two transactions does the same, and nothing replays the commit on `/end`. The in-memory session (L-02) makes that window a restart away. Idle sessions are finalized as `provider_failure` (`live_calls.ts` lines 320–328).

**`create_lead` is the stored-injection sink now, not in Phase 2.** Threat T-17 is marked Phase 2 (`docs/threat_model.md` line 46). `create_lead` already stores `details` and `budget_text` with no confirmation (`create_lead.ts` lines 23–58). The inspection UI is how the owner reads that text.

**Threat-model rows that are stronger than the code, beyond O-7's list.** T-04 says unverified data is never silently trusted (`threat_model.md` line 33). Voice confirmation with absent confidence is trusted. T-07's proof is the single-client test above. T-02 says the guard blocks money the tools did not return. It blocks the patterns the unit tests name. T-01 is true for the tool list and false for a spoofed caller ID, which is O-2.

Items the round-2 security review wrote down that the open-findings table dropped: admin scrypt has no global concurrency bound (R2-L2, `src/http/admin/auth.ts` is the cited place in that report), migration 0003 orphans pre-migration appointments (R2-L3), login-file uid and symlink checks (R2-L6, `src/http/admin/login_store.ts` around the mode check the report cites at lines 196–198). No production data exists, so R2-L3 is low today and real on the first import.

## 5. Top 5 risks

1. The product is the model on a phone, and neither has been run. Mitigation: one live model against the existing fixtures, and one recorded noisy call through STT, before any more guard grammar.
2. A confused or injected model can book, cancel, or file an agreement because "yes" is not checked and caller ID is the only identity. Mitigation: keypad 1/2 for every consequential confirm, and no public call stamps a verified field or changes an appointment.
3. The first real model key turns O-1 into a card number at a vendor. Mitigation: drop digit streams before the model request, as in section 3. Do not ship the rolling Luhn window.
4. Remediation will keep failing closed on wording and never reach a call. Mitigation: freeze phrase lists; speak tool `say` from code; treat a test-number callback bot as the next milestone.
5. A restart or an early `/spoken` drops the confirmation, and confirm/commit can lose the booking after the caller said yes. Mitigation: one database transaction for confirm plus commit, and reject `/spoken` until `turn_end` has persisted that turn.

## 6. What I would do differently

- One vertical slice first: scripted audio file, real STT, this brain, real TTS, one phone. Measure digit errors, confidence presence, DTMF granularity, and time-to-first-audio before writing another safety module.
- The server speaks every price, slot, and read-back from tool `say`. Model text that contains a number is replaced. No phrase list.
- Phone numbers are a structured slot filled by code. Every other long digit run is discarded and a fixed line is played. The model is not in the card path.
- Every consequential confirm is keypad `1` or `2`. The model may not call `confirm_action` at all until that exists. Missing confidence stays on the keypad path.
- Caller ID is a hint. Public calls never set `*VerifiedAt` and never cancel or reschedule. They open an owner task. A later OTP or STIR/SHAKEN attestation can relax that.
- `evaluate_offer` ignores the model's price unless that same amount is in the caller's transcript for this call. Conditions are the same: only ids the caller actually said, or none.
- Confirm and the booking insert commit in one transaction. If the insert loses the exclusion constraint, the pending action stays proposed.
- `/spoken` is legal only for a persisted turn, the text must be a word-prefix of what that turn emitted, and it takes the same lock as `/input`.
- Leave negotiation, the inspection UI, and retention purge until a real call has completed. The disabled negotiation engine is where two review rounds went.
- Keep the scripted fixtures as regression tests for the server. Add five fixtures where the scripted model misbehaves using only legal tools: confirm after "no", invent an offer at the target, put a card in `create_lead.details`, book with a purpose the caller did not say, and send `/spoken` before `turn_end`.

## 7. Verdict

The plan is a 6: the module split, the money rules, and the adapter seam are sound, and the safety design is a filter that two review rounds already beat. The build is a 5: the server around a scripted model is careful and honestly marked unaccepted, and it has not had a real model, a real database concurrency run, or a real call, with a High card-data hole still open. Re-plan the card path, the confirmation channel, and who is allowed to speak numbers before writing the round-2 remediation; the parked branch, as described, is only failing tests against the filter plan.
