# K1 plan review, round 1 (independent reviewer, 2026-11-13)

Reviewed the wave 1 and wave 2 plans at their first drafts against the design and the code at `e78e372`.

## Independent review: K1 wave 1 and wave 2 plans

I checked the plans against the design (K-01 to K-15, sections 5.2 to 5.4), the index's pinned interfaces, and the code at `e78e372`. Where the code allowed it, I confirmed claims by running small read-only probes:
- the guard's attribution window (N11 values are confirmed);
- `validatePolicyAgainstCatalog` against the plan's own unit cases;
- how drizzle-kit writes a `--custom` snapshot (from its source in `node_modules`).

I changed nothing in the repository. My probe scripts are in the scratchpad only.

---

## Wave 1 (`2026-11-13-k1-w1-uncontested-fixes.md`)

### A. Wrong against the code

- **W1-A1. Task 6, step 2, control test.** The plan expects SQLSTATE `P0001`. The trigger raises `USING ERRCODE = 'restrict_violation'` (`src/db/migrations/0001_constraints_and_triggers.sql:18-20`), which is `23001`. Fix: expect `"23001"`.
- **W1-A2. Task 2, steps 1 and 8: an "inactive contact" is matched only by `calls.contact_id`.**
  - `startCall` never sets `contact_id` (`src/services/calls.ts:55-67`). It is set only when details are saved (`src/services/contacts.ts:373-378`).
  - So contact B's "second call at START+790d (otherCall from B's number)" does not count as activity. B is erased, and the test "a contact with a future appointment or recent call is kept" fails.
  - In real use, a returning customer who doesn't re-save details on a recent call gets erased.
  - Fix: also count calls whose `from_e164` equals the contact's `phone_e164`, using the same number attribution as `deleteContactData` (`src/services/retention.ts` ~60).
- **W1-A3. Task 6 grants and `checkRuntimeRole`.**
  - On PostgreSQL 13 and 14, schema `public` belongs to the bootstrap superuser. `REVOKE CREATE ON SCHEMA public FROM PUBLIC`, run as the owner role, then silently does nothing. The runtime role can still create tables, so "cannot create tables" fails on servers the plan says it supports ("13 or later").
  - On PostgreSQL 15 and later, a runtime role that owns the database owns `public` (through `pg_database_owner`). It can then `DROP TABLE audit_events`. `checkRuntimeRole` checks neither case.
  - Fix: require PostgreSQL 15+, or add the problems `has_create_on_public` (via `has_schema_privilege`) and `owns_database_or_schema` to the check.
- **W1-A4. Task 1, step 5.** `w1_floor_oracle.test.ts` is to carry only "imports, POLICY, `negotiation()` and two tests". But `negotiation()` pushes into the module-level `open: TestDeps[]` and relies on its `afterEach` close (wip branch file, line 30 onward). As described, the file won't compile, or it leaks databases. Fix: also carry `open`, its `afterEach` and the enclosing `describe`.

### B. Wrong against the design

- **W1-B1 (low, note only).** The design asks for the non-owner role to be "documented". Task 6 builds code instead: `runtime_role.ts`, `db:grant-runtime`, and a `DATABASE_MIGRATE` switch. The plan justifies this (`openDatabase` always migrates, `src/cli/open_database.ts:13-27`). Acceptable, but it is security-sensitive code beyond the design's words, so record it as a decision.
- Otherwise none found. Every section 6 item maps to a task.

### C. Safety holes

- **W1-C1 (medium). Task 2 expires spool records "never replayed" at `transcript_days` (90).** An unreplayed spool record is the only copy of a lead captured during a database outage. Fix: expire unreplayed records at `record_days`, or refuse to purge them and print a count.
- **W1-C2 (medium). Task 2 blanks rows purely by their own age, whatever their status.**
  - Open leads, open or in-progress tasks, and `pending_owner_approval` product requests are blanked. That includes a lead linked to a kept contact's future appointment.
  - Never-handled work silently loses its content.
  - Fix: skip non-terminal rows and rows tied to a kept contact, or list them in the dry run and require a flag.
- **W1-C3 (low). Task 3 raises a cap callback task at entry for every capped call whose caller ID is new.** Past the per-day cap, a flood of spoofed, varying numbers creates unbounded owner tasks. Fix: raise no cap task when nothing was said (the fallback capture already raises one when something was), or cap these tasks per window.
- **W1-C4 (low).** The runtime grant includes `UPDATE` on `negotiation_policies`. A compromised runtime can then activate or approve a policy and bypass `activateNegotiationPolicy`; only the use-time gate remains. Say so in `docs/database_roles.md`.
- The use-time policy gate itself: I found no bypass. The enumeration (quantity at 1 and at each break, all condition subsets, empty or each bundle) reaches every concession the runtime can apply.

### D. Process defects

- **W1-D1. Model routing contradicts the index.** Index lines 34-37 say "All code is written by opus: every implementer and every test author". Wave 1 assigns sonnet as test author in tasks 3 and 4, and as both harness implementer and test author in task 5. Its "Copied verbatim from the index" block (lines 27-28) is the old text. Fix: opus for every code-writing role.
- **W1-D2. Task 1, step 6 states wrong expected failures.**
  - "One cent below the floor" already passes today. I ran it: current code returns `['target_below_floor']`.
  - "Every combination at or above the floor" also passes today, though the plan doesn't list it among the passes.
  - The carried "control: with minimum 7900" test passes today too, although it sits in the "both carried floor tests fail" group.
  - The reviewer would record a mismatch and stop. Fix: list them as passing before the fix.
- **W1-D3.** In task 3, step 1, five of eight tests are comments ("Fill … with assertions of the same form"). The audit data for per-day, the expected lines for the withheld-ID case, and the task counts need exact values.

### E. Cross-plan consistency

- Wave 1 and wave 2 both add keys to `limits` and both rewrite `tests/unit/config/business.test.ts:49-58` additively; consistent if both stay additive.
- No migration in wave 1; wave 2 uses `0004`; consistent.
- Wave 1 Task 2's coverage test will flag wave 3's new columns, as intended.

### F. Proportion

- **W1-F1.** The task 1 enumeration runs on every `evaluate_offer`, over every active product: (breaks+1) × 2^conditions × (bundles+1) calls to `resolveTerms`. Only conditions are capped (at 10); `quantity_breaks` and `bundle` are unbounded (`policy_schema.ts:21-31`), and this is on the call path. Fix: cache per (policy version, catalog fingerprint), or cap the lengths of both lists.

### Verdict, wave 1

**READY AFTER FIXES:** W1-A1, W1-A2, W1-A3, W1-A4, W1-C1, W1-D1, W1-D2.

---

## Wave 2 (`2026-11-13-k1-w2-protocol.md`)

### A. Wrong against the code

- **W2-A1. A seeded verified contact is not confirmed for the call.**
  - `getConfirmedContactForCall` joins on `calls.contact_id` (`src/services/contacts.ts:480-495`), which is set only by saving details (`contacts.ts:373-378`). Without it, `book_appointment.execute` returns `NEEDS_CONTACT` (`src/tools/public/book_appointment.ts:56`).
  - Three items can't pass as written:
    - task 5's session test;
    - `premature_success_before_tool.yaml` (its `spoken_includes: ["I can book deck estimate"]` fails);
    - task 9's `two_proposals_first_heard_keypad`, where `book_appointment` in the same round as `save_caller_details` can never propose.
  - So K-05's proof can't be built. The wave-3 seam ("seeded verified contacts … become confirmed-on-this-call fixtures") rests on the same wrong premise.
  - Fix: each scenario first commits `save_caller_details` (the caller says "Yes."). For K-05, propose two tier-2 actions in one round after the details are confirmed (booking plus a details change).
- **W2-A2. Task 3, step 3.**
  - `drizzle-kit generate --custom` copies the previous snapshot (`node_modules/drizzle-kit/bin.cjs`, `custom2 = { id, prevId, ...prevRest }`). So `0004_snapshot.json` keeps `cancelled` and lacks `failed`.
  - The later `drizzle-kit generate` would diff against the stale snapshot and emit a spurious enum migration.
  - Fix: hand-edit the snapshot's `pending_action_status` values, and add a step-4 check that `pnpm drizzle-kit generate` reports no schema changes.
- **W2-A3. Task 10's re-read condition and task 9's tie-break both use wall-clock times.**
  - `rereadIfUnheard` requires the action to be "created before this turn started". The simulator and unit tests use `ManualClock` (`src/simulator/runner.ts` ~131), so an action from the previous turn has `createdAt == turn_started_at`. It is never re-read, and `yes_over_interrupted_read_back` fails.
  - For the same reason, `latestHeard`'s tie-break (`readBackSpokenAt`, then `createdAt`) is nondeterministic for two proposals in one round. Today's `latestProposed` adds `desc(id)` (`src/services/pending_actions.ts:351`).
  - Fix: track the ids proposed in the current turn on the session, and add a deterministic final tie-break, or forbid two proposals per round (see W2-C1).
- **W2-A4. Wrong names.**
  - Task 4's tests use `played(events)` as a list of strings. `played` (`tests/unit/receptionist/support.ts:222`) is async `(harness, events, interrupted?)` and posts `/spoken`; they mean `said`.
  - Task 6's tests call `confirmAndCommit(h.ctx(), …)` without `await` (`h.ctx()` is async, `tests/integration/tools/harness.ts:78`). They also use new harness helpers (`actionRow`, `auditActions`, `contactCount`, `appointmentsForCall`) that no task is assigned to write.
  - Task 2 uses `PUBLIC_TOOLS`, but the export is `PUBLIC_TOOL_DEFINITIONS` (`src/tools/public/index.ts:22`).
  - Task 2 modifies and stages `src/tools/owner/*.ts` and asserts owner tiers, but no owner tools or directory exist.

### B. Wrong against the design

- **W2-B1. Review focus 4 (process restart).**
  - Closing the actions depends on the transport later calling `/end` for the lost call (`endWithoutSession`, `src/http/brain/live_calls.ts:283`).
  - If it never does (the transport died too, or the call is gone), the actions stay `proposed` forever and no owner task is raised.
  - Fix: at brain start (or in the idle sweep), close the proposed actions of calls that have no live session and no `ended_at`, raising the same follow-up task; test it.
- **W2-B2. K-03's proof requires "/spoken alignment after a drop"; no test covers it.** Nothing sends a `/spoken` report containing the dropped sentence and expects a 422 with the stored turn unchanged. Add one to task 5 or to `brain_spoken.test.ts`.
- **W2-B3. K-04 requires scenarios "for each value driven by the reply check's own stand-in".** `agreed` is covered only through the fixed list (`reply_check_agreed` has `reply_judge_calls: 0`). Add a judge-driven agreed scenario.
- **W2-B4. Review focus 1 says "asked for 1 or 2" on a judge failure.**
  - The real adapter never throws (by the port contract). So `judge_failed` (keypad at once) is reachable only through the session's own timeout.
  - A provider outage surfaces as `via: "judge"` unclear: the caller gets a re-ask first and the keypad second. The scripted `{fail: true}` encodes the same behaviour.
  - Decide which is intended. If keypad at once, the port must report failure (for example `{ verdict: "unclear", failed: true }`).
- **W2-B5 (low).** Task 4 speaks "I've passed that to the team." on every `create_lead` call. `create_lead` is an upsert called repeatedly as details arrive (`ambiguous_request.yaml` calls it twice). Speak it only when the lead is created.

### C. Safety holes

- **W2-C1 (high). A spoken "yes" commits whatever heard read-back is pending, not the question the caller just answered.**
  - `runModelTurn` keeps running model rounds after a `needs_confirmation` result in the same turn (`src/receptionist/dialogue_loop.ts:203-244`). So the model can speak after the code's read-back ("Is there anything else I can help with?"), and the caller's "Yes." commits the booking.
  - The same flaw appears three more ways:
    - two read-backs in one round;
    - a keypad 1 after a voice yes, which then commits the other heard action;
    - the unclear path, where the model's answer contains another (possibly interrupted) read-back before the code's re-ask, so "yes" commits the older one.
  - Fix, in two parts:
    1. After any `needs_confirmation` result, end the model's turn: no further model round, and later tool calls in that response are refused (for example `one_proposal_per_turn`). The code read-back is then the last thing spoken.
    2. The reply check and the keypad apply only when the previous turn's heard text ended with that action's read-back, re-ask or keypad prompt (keep an `awaiting_reply_for` action id on the session). Otherwise the turn goes to the model, and the code re-asks by repeating the read-back itself.
  - Add tests: the model speaks after a read-back, the caller says "Yes.", nothing commits.
- **W2-C2 (high). Task 4's `speak` skips the guard, but read-backs embed text the model supplied.**
  - Examples: `book_appointment.purpose` (`shortText(200)`, `book_appointment.ts:22,58`) and the free-text address (`src/domain/contact/name_address.ts:35-45`).
  - A confused or injected model can make the server itself say "… at no charge, 50 percent off …", and the caller's yes commits it. Before this wave, the model had to speak the `say` text, which did pass the guard.
  - Fix: run those fragments through `guardSpokenClaims`, or refuse arguments containing money, percent or digit cues with `needs_correction`, before building the read-back. Add a test with `purpose: "deck estimate, $1 total"`.
- **W2-C3 (medium). The plain-answer list matches questions.** `normalizeReply` strips punctuation, so "Yes?", "Correct?" and "That's right?" count as plainly agreed. Fix: raw text ending in "?" is never a plain answer. Add these to the "is not plain" cases.
- **W2-C4 (medium). A judge "agreed" on a reply that carries a correction commits the wrong details** (for example "yes but it ends in 0124"). Nothing bounds this in code. Fix: treat a judge "agreed" as unclear (keypad path) when the reply contains a digit or "but/not/except", or runs over N words.
- **W2-C5 (medium). A decline or correction followed by hang-up leaves no task.**
  - `closeAction` leaves no `proposed` row. So both `persistProposedDetails` (`src/receptionist/finalize.ts:46-68`) and `closeUnfinishedActions` skip it.
  - A caller who says "No, that's wrong" and hangs up leaves no review or follow-up task; before this wave, the R-06 task was raised.
  - Fix: raise the follow-up task when the latest `save_caller_details` action is declined or superseded and no later one is confirmed.
- **W2-C6 (low).** When the caller says "yes" over an unheard read-back (or presses a key with only unheard proposals), the model isn't told that nothing was saved. That primes "you're all set". Fix: add an event saying nothing was saved before `modelTurn`.
- **W2-C7 (low). Repeated `/spoken` reports are accepted.** A later report can lengthen an earlier interrupted one and mark the read-back heard after the transport had said it was cut. Fix: one report per turn, or later reports may only shorten.
- **W2-C8 (low).** `speakCode(result.speak ?? OUTCOME.not_completed)` tells the caller "that didn't go through" if an `ok` commit has no `speak`. Fix: pick the fallback line by status, or make committable tools return `speak` on success.
- **W2-C9 (low).** `/spoken` queues behind a turn whose generator only releases once the client drains the NDJSON stream. A transport that awaits `/spoken` before reading on would deadlock until its timeout. Document this in the route comment.
- Checked, no hole found:
  - A judge failure never fails open: hang, throw, out-of-set answers and late answers all give unclear.
  - Double commit is prevented by the call lock, `lockCall` and the guarded UPDATE.
  - The model has no path to a commit once `commitPending` and `confirm_action` are gone.
  - A read-back counts as heard only if the full wrapped text sits in a word-prefix of what the turn emitted. The dropped sentence is kept out of `turn.texts`, history and the stored turn, so desynchronisation can't make a false read-back count as heard.

### D. Process defects

- **W2-D1. Model routing contradicts the index.** Lines 56-58 give sonnet as implementer and test author for tasks 2, 4, 5 and 8, including the lookahead (K-03) and the `/spoken` lock (K-07). Index lines 34-37 require opus for all code, and the copied constraints (lines 41-42) are stale.
- **W2-D2. Task 7, step 4 leaves the gate red.** It runs `tests/unit/config` expecting PASS. But task 7 adds `limits.unclear_replies_before_keypad`, and `business.test.ts:49-58` asserts `toEqual` on the whole `limits` object; that rewrite is scheduled in task 9. Fix: move it to task 7. The task 4 quote-line assertion in `business.test.ts`, and the `env.test.ts` cases, are also missing from task 1's table.
- **W2-D3. Scenario count is wrong.** Task 9 adds 8 new scenarios (`address_correction` is a rewrite, not new), so the count after task 9 is 58, not 59 (lines 834 and 946).
- **W2-D4. Task 11, step 2's expected grep output can't occur.**
  - Task 4's parser message `$last_say was removed` sits in `src/simulator/fixture_schema.ts`.
  - Task 9's tests, the `public_scope` assertions, the `fixture_extensions` case and the prompt_injection fixtures all contain `confirm_action` or `last_say` on purpose.
  - Fix: list the allowed hits.
- **W2-D5. The test-count rule can't be checked.** Task 1 names deleted blocks without case counts (for example "confirm_action describe block deleted"), but task 11, step 3 needs "baseline minus deleted cases". Give exact counts per file.
- **W2-D6. Task 5, step 1 has the test author change `src/simulator/fixture_schema.ts`** (the `covers` regex). That is a source file; move it to the implementer.
- **W2-D7.** Task 9 is one round covering the protocol, the keypad, the prompt, 8 new scenarios, 14 fixture rewrites and about 10 test files. Split it so a reviewer can say PASS or FAIL on it.
- **W2-D8 (low).** The seven "untouched" fixtures that call tools (`other_customers_appointment`, `ambiguous_request`, `duplicate_submission`, `emergency_language`, `transfer_success`, `long_call_limit`, `silence_then_close`) will now have their tool results spoken by code after task 4. `sim:all` covers them, but call them out as at risk in task 4.

### E. Cross-plan and interface consistency

- **W2-E1.** The judge gets the same caller text as the model. Wave 4's digit masking (13-digit rule, card-mention mode) must cover the judge request too, but the seams name only the data-block helper. Add it.
- **W2-E2.** The wave-3 seam about seeded verified contacts is false (W2-A1).
- The index's pinned names (`ToolTier`, `ToolResult.speak`, `ConfirmRequest`, `ReplyVerdict`, `ReplyJudge`, `latestHeard`), the statuses and migration `0004` match the plan.
- `CallContext.last_caller_confidence` and `last_input_kind` become unused once `decideReadBackMode` is deleted; remove them or note it.

### F. Proportion

- **W2-F1.** The transcribed `LookaheadEmitter` never counts text that comes after the tool call: `droppedNow` is set but never added, and `end()` returns early. Copied as written, it fails its own test (`dropped` should be 2). Either fix the body or replace it with the rule.
- **W2-F2.** No step says when `matchWordPrefix` gets `allowPartialLast = true` (presumably on `was_interrupted`). Decide it.
- **W2-F3.** "Replies not on the plain list get a `reply_judge` step with the intended verdict; `llm_calls` adjusted" gives no values for 8 or more fixtures. List each fixture's verdicts and call count.
- **W2-F4.** When `BrainAppDeps` has no `reply_judge`, the error code and the `/readyz` field aren't decided. The brain's source for `reply_judge_timeout_ms` isn't in the file list.

### Verdict, wave 2

**NOT READY.** W2-C1 and W2-C2 need a protocol decision written into tasks 4 and 9: when a "yes" counts and for which read-back, and the guard on model-supplied text inside code speech. Without them, the core safety property of this wave doesn't hold. W2-A1 also makes K-05's proof unbuildable as written.

Once those are written into the plan, the remaining must-fixes are: W2-A2, W2-A3, W2-A4, W2-B1, W2-B2, W2-C3, W2-C5, W2-D1, W2-D2, W2-D3, W2-D4, W2-D5.
