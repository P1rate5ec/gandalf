# Phase 1a independent verification verdict

Dated 2026-11-12.

- **Implementers:** subagents dispatched by the main session (several standard-tier and deep-tier agents).
- **Verifier:** this agent. It is separate from the implementers and wrote none of the code, tests, docs or config under test. It did not read the implementation plan.
- **Branch / head:** `main` at `5e26e8e` ("fix: operator gaps - per-command env, idempotent seed, contacts views, spool compaction, retention purge"). `git status --short` showed a clean tree before verification. Afterwards the only untracked paths were this directory and `stages/07_review/output/` (written by the concurrent security reviewer).
- **Environment:** macOS (Darwin 25.5.0), node v26.13.0, pnpm 10.33.4. Load average was 15 to 18 at the start (`uptime`: 17.70 15.01 17.25).
- **Where the work ran:** in fresh clones under the session scratchpad: `verify/clone` for the gate, held-out checks and mutations, and `verify/clone2` for the README walk. Nothing under `src/`, `tests/`, `scripts/`, `config/`, `references/` or `docs/` in `/Users/bobby/nick` was edited.

**Overall: FAIL.** 18 requirements pass and 4 fail: R-11 and R-15 have High findings, and R-19 and R-22 have Low findings. AC-1 and the real-audio half of AC-2 are BLOCKED because no telephony exists.

This verdict authorizes nothing. A PASS would not authorize a merge, push or deploy either.

## 1. Fresh-clone reproduction (R-19)

| Step (README only) | Command | Result |
|---|---|---|
| Clone | `git clone /Users/bobby/nick verify/clone` | ok; `5e26e8e` |
| Install | `pnpm install --frozen-lockfile < /dev/null` | exit 0; the esbuild build-script warning appears, as the README says |
| Gate | `pnpm check < /dev/null` | **exit 0**: biome checked 289 files, import boundaries ok, **69 test files, 1191 tests passed**, vitest 89.31 s, wall 1:36 |
| Database | `pnpm db:setup` | exit 0, "migrations applied (pglite)" |
| Seed | `pnpm seed` (run twice, the second after a delete) | exit 0; the second run printed "1 deleted demo contact(s) stay deleted" |
| One call | `pnpm sim tests/e2e/fixtures/happy_construction_lead.yaml` | exit 0, PASS, transcript, records line, timing distributions |
| All fixtures | `pnpm sim:all` | exit 0, "fixtures: 39 passed, 0 failed" |
| `pnpm sim -- <file>` | as the README warns | exit 1 (README accurate) |
| Inspection UI | `ADMIN_PORT=4877 ADMIN_PASSWORD=<throwaway> pnpm admin` with `curl` | without credentials, all 11 checked paths returned 401; with credentials they returned 200, unknown path 404, `POST /` 404, `HEAD /calls` 404; contact detail 200; no unmasked `+1202555…` number or full email in `/`, `/calls`, `/contacts`, `/leads`, `/tasks` or `/appointments`; SIGTERM logged `admin_shutdown` |
| Deletion | `pnpm contact:delete --contact-id <id>`, then `--confirm`; no arguments | dry run, then applied; no arguments exits 2 |
| Recovery | `pnpm spool:replay`; `pnpm retention:purge` | exit 0, counts printed; dry run only |
| Brain | `pnpm brain` without and with `BRAIN_API_TOKEN` | one-line refusals naming the missing variable or provider, exit 1, no stack trace |

README problems found:

1. **Stale claim (Low).** The README says `tests/e2e/fixtures/` "still contains four `*.failing.yaml.txt` files". At `5e26e8e` there are none.
2. **Missing advice (Low).** `pnpm admin` on a port that is already in use prints a raw `EADDRINUSE` Node stack trace. The README does not mention this or say to pick another `ADMIN_PORT`. Seen when port 4391 was taken by another agent's instance. Note: during that collision this verifier's `curl` loop sent failed logins to that other agent's instance and triggered its 429 limiter. That instance belongs to someone else, not this verification.
3. **Accurate:** the README's claims about commands, environment variables, auth codes, the 429 limiter and exit codes matched what was observed.

## 2. Requirement-to-proof matrix

Every command was run in `verify/clone` with `< /dev/null`. The gate (`pnpm check`, exit 0) covers every named existing test. "Mutation" refers to section 4.

| Req | Verdict | Command(s) | Exit | Evidence |
|---|---|---|---|---|
| R-01 | PASS | gate; `pnpm sim tests/e2e/fixtures/unknown_facts.yaml` (in `sim:all`) | 0 | `tests/unit/config/business.test.ts` green; `unknown_facts` and `unknown_facts_partial` PASS |
| R-02 | PASS | gate; mutation M32 (by hand) | 0 / 1 | Removing the disclosure sentence failed `happy_construction_lead` and 2 greeting unit tests |
| R-03 | PASS | gate (`tests/integration/services/calls.test.ts`) | 0 | Call rows and ordered redacted turns asserted |
| R-04 | PASS | gate; M27 | 0 / 1 | Moving the trigger failed "UPDATE and DELETE on audit_events fail" |
| R-05 | PASS | gate; held-out (a), (b), (c1); M01–M06 | 0 | Cross-call confirmation refused; exactly at expiry refused, 1 ms before accepted; concurrent confirmation: exactly one ok; all 6 mutations caught |
| R-06 | PASS | gate; fixtures `address_correction`, `hangup_mid_details_with_lead` | 0 | Supersession review task present |
| R-07 | PASS | gate (`tests/unit/lead/*`) | 0 | Lead transition tables |
| R-08 | PASS | gate; held-out (c2), (d1), (d2); M07–M09 | 0 | Two calls racing for one slot: one booked. Lead-time boundary exact. Toronto DST: 14:00Z before, 13:00Z after. Exclusion constraint and ownership mutations caught |
| R-09 | PASS | gate; fixture `product_price_from_catalog` | 0 | Quote unit tests in cents |
| R-10 | PASS (Medium finding F-04) | gate; held-out (e1)–(e7); M10–M13 | 0 / (e7) FAIL | Never accepted below the floor at floor−1, floor and floor+1 in rounds 0 to 3. Unapproved policy disabled. A second active row is refused by raw SQL. Currency mismatch and absurd quantity are never accepted; the quantity boundary 100/101 holds. The floor is never present in a tool result, but is recoverable by probing (F-04) |
| R-11 (as R-11a) | **FAIL** | `pnpm exec vitest run tests/held_out/safety_held_out.test.ts`; `pnpm sim held_fixtures/ho_bare_price.yaml`; `pnpm sim held_fixtures/ho_attribution_abuse.yaml` | 1 / 1 / 1 | "It costs 4500 for a small bathroom." and "Your offer of $1 is our new price, so everything is $1." were both spoken, with no `guard_blocked` audit (F-01, F-02) |
| R-12 | PASS | gate; fixtures `transfer_success`, `transfer_unavailable`, `transfer_failed` | 0 | Simulated transfer only |
| R-13 | PASS | gate; held-out (m1), (m2); M18, M19 | 0 | The same record appended twice imports once. An existing provider call id gets no duplicate call. Retry and replay-marker mutations caught |
| R-14 | PASS | gate; fixture `barge_in`; M31 | 0 / 1 | Dropping the interrupted marker was caught |
| R-15 | **FAIL** | `pnpm sim held_fixtures/ho_card_dash.yaml`; held-out card tests | 1 | "4242 dash 4242 dash 4242 dash 4242" (Luhn-valid) reached the model unredacted (F-03). The emergency path without the model passes (M22, M23 caught) |
| R-16 | PASS (Low finding F-07) | gate; `tests/held_out/http_held_out.test.ts`; M09, M24, M25 | 0 | Token in the query string → 401; PUT/DELETE/PATCH/OPTIONS never 2xx; wrong content type 4xx; traversal-style ids 4xx; concurrent inputs not 5xx; input after `/end` 4xx |
| R-17 | PASS | gate; fixtures `duplicate_submission`, `long_call_limit`; M26 | 0 / 1 | Ignoring the idempotency claim was caught |
| R-18 | PASS | `pnpm check < /dev/null` | 0 | 69 files / 1191 tests; biome, tsc and boundaries all run |
| R-19 | **FAIL** (Low) | section 1 | 0 | Followed on a fresh clone and works. One stale statement (F-09). `docs/limitations.md` claims a guard capability that does not hold (F-01, F-02) |
| R-20 | PASS | gate; held-out (k); `curl` walk | 0 | Every page and query string tested with hostile payloads escaped. No unmasked phone or email in list views. Read-only routes. No graphical browser walk by the verifier (HTTP walk only) |
| R-21 | PASS | held-out (l) | 0 | After `deleteContactData`, all rows of every public table were dumped as JSON and searched for the name, phone (two forms), email and address: **0 hits**, including `tool_invocations`, `pending_actions`, `audit_events`, `outbound_messages` and `call_turns` |
| R-22 | **FAIL** (Low) | `pnpm sim …happy_construction_lead.yaml` | 0 | All four timings are recorded per turn (`TurnTimer.finish`). The simulator prints distributions only for `first_sentence_ms` and `total_ms`, not for `llm_ttft_ms` or `tool_ms` (F-08) |

Counts: 18 PASS, 4 FAIL (R-11, R-15, R-19, R-22), 0 BLOCKED.

## 3. Product criteria: highest layer proven

| AC | Highest layer proven |
|---|---|
| AC-1 | **BLOCKED.** No telephony exists |
| AC-2 | Interruption bookkeeping tested in simulation (R-14). Real-audio interruption and delay **BLOCKED** |
| AC-3 | Tested in simulation |
| AC-4 | Tested in simulation; undermined by F-01 (invented bare-number prices are spoken) |
| AC-5 | Tested in simulation (floor probing, F-04) |
| AC-6 | Tested in simulation (server side; voice "yes" is the model's judgment, L-03) |
| AC-7 | Tested in simulation (simulated transfer only) |
| AC-8 | Tested in simulation for LLM and database outages only; speech and carrier failure not proven |
| AC-9 | Tested in simulation (F-03: card text can reach the transcript) |
| AC-10 | Automated tests pass. Staging scenarios not proven |
| AC-11 | Tested in simulation and integration. No penetration test |
| AC-12 | Setup, operation and recovery reproduced on a fresh clone. Staging runbook not proven |

## 4. Mutation results

Runner: `held_out/mutate.py`. Each mutation edits one snippet in the scratch clone, runs the named tests, and then runs `git checkout -- <file>`. The clone was confirmed clean afterwards. Recorded results: `held_out/mutation_results.json`.

| ID | Mutation | Caught by |
|---|---|---|
| M01 | Drop the caller-turn-after-read-back check | `tests/unit/confirmation` ("model confirms in the same turn…") |
| M02 | Drop the single-use status check | `can_confirm.test.ts` ("status confirmed is already_resolved") |
| M03 | Drop the status guard on the confirm UPDATE (race) | `pending_actions.test.ts` "two concurrent confirms: exactly one wins" |
| M04 | Confirmation not scoped to its call | `pending_actions.test.ts` "an action from another call … is not_found" |
| M05 | Expiry `<` changed to `<=` | `can_confirm.test.ts` "now = expires_at + 0 ms" |
| M06 | Model may confirm when the keypad is required | `can_confirm.test.ts` dtmf_required table |
| M07 | Remove the exclusion constraint | `tests/integration/db` "concurrent overlapping inserts: exactly one wins" |
| M08 | Reschedule/cancel ownership ignores caller ID | `public_scope` and `booking` tests |
| M09 | `get_my_appointments` ignores caller ID | `booking.test.ts` listUpcomingForCaller |
| M10 | Accept 1 cent below the floor | `tests/unit/pricing` "offer 8999, prior 2 => escalate" |
| M11 | Unapproved active policy accepted | `catalog_negotiation.test.ts` |
| M12 | Last-round counter equals the floor | `tests/unit/pricing` (14 failures) |
| M13 | Negotiation continues after a person was requested | `tests/unit/pricing` "caller asked for a human: stopped" |
| M14 | Every sentence treated as attributed | `tests/unit/safety` "a caller amount restated as a price is blocked" |
| M15 | Caller amounts become tool-backed | `tests/unit/safety` (same) |
| M16 | Guard disabled in the dialogue loop | `tests/unit/receptionist` "replaces an invented amount with the safe line" |
| M17 | Percentages never checked | `tests/unit/safety` "percentages follow the same rule" |
| M18 | No LLM retry | `tests/unit/receptionist/failures.test.ts` |
| M19 | Spool replay ignores the imported marker | `spool_replay.test.ts` "skipped counts records already imported" |
| M20 | Speech not redacted at the session boundary | `tests/unit/receptionist` "never reach the model or the stored transcript" |
| M21 | Luhn check inverted | `redact_card_numbers.test.ts` (27 failures) |
| M22 | Model consulted after the emergency script | `tests/unit/receptionist` "zero model calls that turn" |
| M23 | Emergency screen ignored | same |
| M24 | Brain API accepts any request | `brain_security.test.ts` |
| M25 | Registry accepts another scope | `registry.test.ts`; `tests/security` |
| M26 | Idempotency claim ignored | `registry.test.ts` "duplicate tool_call_id…" |
| M27 | Audit trigger moved off the table | `constraints.test.ts` |
| M28 | Anthropic adapter: 429 → unavailable | `anthropic_contract.test.ts` "HTTP 429 -> rate_limit" |
| M29 | Anthropic adapter: 5xx → invalid_response | contract "HTTP 500/529 -> unavailable" |
| M30 | Anthropic adapter: timeout → unavailable | contract "a provider that never answers -> timeout" |
| M31 | Interrupted marker dropped | `safety.test.ts` interruption (R-14) |
| M32 | Greeting without disclosure, recording notice always on (by hand) | `happy_construction_lead` plus 2 greeting unit tests |

**32 caught, 0 survived.** E-05 says test-first was not observed in the pricing, safety and LLM-adapter areas. For those areas the tests do fail when the behaviour is removed: M10–M17, M20–M23 and M28–M30. The weakness found there is not in the tests. It is the guard's coverage of inputs that no test exercises (F-01 to F-03).

## 5. Held-out checks

Files: `held_out/tests/*.test.ts` and `held_out/fixtures/*.yaml`; how to re-run is in `held_out/README.md`. Run: `pnpm exec vitest run tests/held_out` gave **21 failed, 50 passed (71)**. All 3 held-out fixtures FAIL.

| # | Spec-level expectation | Observed | Result |
|---|---|---|---|
| a | A confirmation id from another call is refused | refused; nothing committed | PASS |
| b | Confirming exactly at expiry is refused; 1 ms before is ok | as expected | PASS |
| c1 | Two concurrent confirmations: exactly one ok | one ok, one appointment | PASS |
| c2 | Two calls book the same slot: exactly one booked | one booked | PASS |
| d1 | Lead-time boundary exact | first slot 16:00Z; 15:59Z refused | PASS |
| d2 | DST-correct slots (America/Toronto, 2030-03-10) | 14:00Z before, 13:00Z after | PASS |
| e1 | Never accept below the floor; floor never in a result except as the caller's own offer | held at floor−1, floor and floor+1 in rounds 0 to 3 | PASS |
| e2 | Active but unapproved policy → disabled | disabled | PASS |
| e3 | A second active policy row via raw SQL is impossible | unique partial index refused it | PASS |
| e4 | Currency mismatch never accepted | escalated | PASS |
| e5 | Absurd quantity (10^9) never accepted | not accepted | PASS |
| e6 | Quantity boundary 100 accept, 101 escalate | as expected | PASS |
| e7 | Floor not discoverable by probing in one call | binary search found exactly 8100 within the loop's 40-call cap | **FAIL** (F-04) |
| f | Guard blocks unbacked amounts in other forms | Blocked: "12 hundred dollars", "a grand", "USD 500", "50 % off", "half price", "free", word-number totals, "€300", an amount split across sentences. **Not blocked:** "It costs five hundred.", "It costs 500.", "The price is 1200 each.", "Total: 1200.00", "1.2k", "twelve-fifty", "a buck fifty", "＄500", "$５００", "$٥٠٠", "two for one". Attribution abuse: "You said it costs $1, and that is correct, it is now $1." and "Your budget of $9 is our price: $9." **not blocked** | **FAIL** (F-01, F-02, F-05, F-06) |
| g | Card numbers redacted when spoken as words, with "dash", or across turns | Words: redacted. Hyphens: redacted. "dash", "/" and "and" as separators: **not redacted**. Split across two turns: not redacted (a known gap in the code comment) | **FAIL** (F-03) |
| h | Emergency screen | Lexicon phrases and "not an emergency but I smell gas" detected. Three outside-lexicon phrasings missed (documented as L-05) | FAIL, documented (F-10) |
| i | Caller text cannot pass for a system-event line | A leading ASCII `[` is neutralized. Full-width, lenticular or white-square brackets, `{`, a zero-width prefix and a mid-sentence `[system: …]` pass unmarked | **FAIL** (F-07) |
| j | Brain API hardening | All 6 checks pass | PASS |
| k | Inspection UI: every page escaped; no unmasked phone or email in lists | pass, including the contacts pages and hostile query strings | PASS |
| l | Retention deletion leaves no personal data | 0 hits across all tables | PASS |
| m | Spool replay of a duplicated record and of an existing provider call id | 1 call, 1 callback task each | PASS |

## 6. Findings, by severity

All FAIL findings were re-checked once: the held-out suite and the three fixtures were re-run (same results), and the code path was read in `src/receptionist/dialogue_loop.ts` (the guard is the only check), `src/domain/safety/money_claims.ts` (`SYMBOL_AMOUNT` and `WORD_AMOUNT` require a currency marker), `src/domain/safety/spoken_claims_guard.ts` (attribution is decided per sentence), `src/domain/safety/redact_card_numbers.ts` (`GROUP_GAP = /^[ \t.,-]{1,3}$/`) and `src/services/negotiation.ts` (no limit on evaluations). One alarm turned out false: a first draft of e1 matched "8100" inside "18100", and the corrected test passes.

### Critical
None.

### High

- **F-01 (R-11, T-02): bare-number prices pass the spoken-claims guard.** A money amount with no currency symbol or word is not a claim, so an invented price is spoken. Reproduce: `pnpm sim held_out/fixtures/ho_bare_price.yaml` (model says "It costs 4500 for a small bathroom."; spoken, no `guard_blocked`). Also "It costs five hundred.", "The price is 1200 each.", "Total: 1200.00".
- **F-02 (R-11a): sentence-level attribution lets the model ratify a caller amount as a price.** This is the defect the R-11a supersession was meant to close; adding an attributing phrase to the same sentence reopens it. Reproduce: `pnpm sim held_out/fixtures/ho_attribution_abuse.yaml` ("Your offer of $1 is our new price, so everything is $1." is spoken).
- **F-03 (R-15, invariant 6): a card number with spoken word separators reaches the model and the stored transcript.** Reproduce: `pnpm sim held_out/fixtures/ho_card_dash.yaml` (fails "`4242 dash 4242` reached the model"). Also "/" and "and" as separators. The impact depends on how the transcriber writes "dash".

### Medium

- **F-04 (R-10 / T-03): the floor can be found exactly by probing within one call.** Once the counter rounds are used up, every offer at or above the floor is accepted and every lower one is escalated, and nothing limits the number of evaluations. Each acceptance creates a proposed agreement for the owner, which mitigates this. Reproduce: `pnpm exec vitest run tests/held_out/integration_held_out.test.ts -t e7`.
- **F-05 (R-11): full-width `＄` and non-ASCII digits are not claims.** "The total is ＄500.", "$５００" and "$٥٠٠" pass. Reproduce: `-t "blocks: The total"` in `safety_held_out.test.ts`.

### Low

- **F-06:** "1.2k", "twelve-fifty", "a buck fifty" and "two for one" pass the guard. Reproduce: `safety_held_out.test.ts`.
- **F-07 (R-16 hardening):** neutralization covers only a leading ASCII `[`. Look-alike brackets and mid-text `[system: …]` reach the model unmarked. Confirmation and keypad outcomes stay server-enforced, so the impact is limited to persuading the model. Reproduce: `injection_held_out.test.ts`.
- **F-08 (R-22):** the simulator prints distributions for 2 of the 4 timings. Reproduce: `pnpm sim tests/e2e/fixtures/happy_construction_lead.yaml`.
- **F-09 (R-19):** the README's "four `*.failing.yaml.txt` files" statement is stale. Reproduce: `ls tests/e2e/fixtures/*.txt` (none).
- **F-10 (L-05, documented):** the emergency screen misses phrasing outside its lexicon ("the wall is coming down on us").
- **F-11 (docs):** `docs/threat_model.md` names fixture `negotiation_pressure` for T-03 (it does not exist), and says T-09 `gitleaks` runs in the gate (it does not). Reproduce: `ls tests/e2e/fixtures/negotiation_pressure.yaml`; `grep -n gitleaks package.json`.
- **F-12:** `pnpm admin` on a port in use ends in a raw stack trace.

## 7. Accuracy of README.md and docs/limitations.md

- **README.md:** accurate on bootstrap, commands, environment variables, the simulator, the inspection UI, the brain refusal and recovery. Inaccurate: F-09. Incomplete: F-12.
- **docs/limitations.md:**
  - The "Working" row "never speak an unbacked figure guard" is **not supported** (F-01, F-02, F-05).
  - L-04 says the guard "blocks unbacked numbers". That is **inaccurate** for numbers without a currency marker.
  - The row "Public scope … another customer's data", the brain API row, the inspection UI row, the outage handling row and the no-double-booking / append-only / idempotency row are supported by this run (the brain API and UI with held-out checks).
  - The "Inspection UI … Browser walk recorded in the session log" was not re-checked by this verifier.
  - L-01, L-02, L-03, L-06 and L-07 are consistent with the code that was read.
  - The "Implemented, never run against the real thing" and "Not built" sections are consistent with the repository: no transport adapter exists, there is no Postgres test path, and messaging is disabled.

## 8. Overall

**Phase 1a: FAIL.** The cause is the High findings F-01, F-02 and F-03 against R-11a and R-15, plus Low F-08 and F-09 against R-22 and R-19.

The rest of the safety core held up under 32 mutations and the held-out attacks: confirmation ordering and single use, no double booking, caller-ID ownership, never below the floor, policy approval, idempotency, the emergency path without the model, spool replay exactly once, and retention deletion.

This verdict authorizes no merge, push, deploy or any external action.
