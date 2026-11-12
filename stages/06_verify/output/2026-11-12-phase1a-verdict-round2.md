# Phase 1a independent verification verdict, round 2

Dated 2026-11-12.

- **Implementers:** subagents dispatched by the main session. This includes the remediation workers who produced `e125ddd`.
- **Verifier:** this agent. It is separate from the implementers and wrote none of the code, tests, docs or config under test. It did not read the implementation plan.
- **Branch / head:** `main` at `e125ddd` ("fix: remediate verification and security findings; owner-only inspection login").
  - `git status --short` was clean before the run, apart from the untracked output directories of the verifier and the security reviewer.
  - Commits since round 1 (`5e26e8e`): `5e7e0c8`, `382d75c`, `62f4fd1`, `e125ddd`.
- **Environment:** macOS (Darwin 25.5.0), node v26.13.0, pnpm 10.33.4. Load average at start: 28.52 33.83 41.77.
- **Where the work ran:** a FRESH clone in `scratchpad/verify/r2/clone`. The round-1 clone was not reused.
- **What was not changed:** nothing in `/Users/bobby/nick` outside this directory. The round-1 verdict and `held_out/` are untouched. Nothing was staged or committed.
- **Invariant 12 compliance:**
  - No username or password was created, chosen or submitted for a running instance.
  - `pnpm admin:set-login` was not run.
  - No server was started on a socket. The only `pnpm admin` runs refused before listening because no login file exists.
  - The login was tested only in process, with fixture strings in temp files.
  - The brain API was exercised only in process.

**Criteria:** the spec as amended by both Supersessions blocks, in `docs/superpowers/specs/2026-11-12-receptionist-core.md`. The second block adds:
- R-06/R-16 identity binding;
- R-15 extended;
- R-11b;
- R-10 changed;
- R-05, R-17 and R-21 extended;
- R-22 clarified.

**Overall (Phase 1a, in simulation): FAIL.** There are no Critical or High findings. R-10 and R-11 fail on Medium findings, and R-19 fails on Low ones. This verdict authorizes nothing (no merge, push or deploy).

## 1. Fresh clone and gate

| Command | Result |
|---|---|
| `pnpm install --frozen-lockfile < /dev/null` | exit 0 |
| `pnpm check < /dev/null` | **exit 0**: biome checked 329 files, import boundaries ok, **90 test files, 1573 tests passed**, vitest 118.67 s |
| `pnpm sim:all < /dev/null` | exit 0, **49 passed, 0 failed**. Prints all four distributions (`llm_ttft_ms`, `first_sentence_ms`, `tool_ms`, `total_ms`) |
| `pnpm secrets` (gitleaks) | "14 commits scanned … no leaks found" |
| `pnpm audit --prod` | "No known vulnerabilities found" |
| `pnpm admin` with no login file (default path, and `ADMIN_LOGIN_FILE=var/does_not_exist.json`) | Refused before listening, exit 1: "admin: no inspection login exists yet. Run `pnpm admin:set-login` yourself in a terminal." |

## 2. Round-1 held-out suite, re-run unchanged

Copied from `held_out/` exactly as `held_out/README.md` says.

| Run | Result |
|---|---|
| `pnpm exec vitest run tests/held_out/ --exclude 'tests/held_out_round2/**'` | **71 passed, 0 failed** |
| `pnpm sim` on each of the three round-1 fixtures | `ho_bare_price` PASS, `ho_attribution_abuse` PASS, `ho_card_dash` PASS |

**Conflicts with the supersessions:** none of the round-1 expectations conflicts with a recorded supersession. No round-1 test expected an accept between floor and target, a purpose from `get_my_appointments`, or a confirmation without a reported read-back. No adjusted copy was needed.

One dependency to note: the round-1 confirmation tests use the implementer-owned `CallHarness`. It now reports every read-back as spoken (`tests/integration/tools/harness.ts`), so those tests pass under R-05 extended. That is consistent with the superseded criterion. The read-back gate itself was attacked separately in round 2 (section 5, item g).

### Round 1 finding → status now

| Round 1 | Status at e125ddd | Evidence |
|---|---|---|
| F-01 bare-number price (High) | **Fixed** under R-11b. Residuals remain (F-R2-02) | `ho_bare_price` PASS; round-1 guard tests pass |
| F-02 attribution ratification (High) | **Fixed.** Residual (F-R2-03) | `ho_attribution_abuse` PASS |
| F-03 card with "dash" (High) | **Fixed** | `ho_card_dash` PASS; "/" and "and" separators pass too |
| F-04 floor found by probing (Medium) | **Fixed** for in-call probing. A new floor-dependent channel exists (F-R2-01) | round-1 e7 PASS |
| F-05 full-width and non-ASCII digits (Medium) | **Fixed** | round-1 tests pass |
| F-06 "1.2k", "twelve-fifty", "buck fifty", "two for one" (Low) | **Fixed** for those sentences | round-1 tests pass |
| F-07 look-alike system-event brackets (Low) | **Fixed** | `injection_held_out` 8/8 |
| F-08 simulator prints 2 of 4 timings (Low) | **Fixed** | `sim:all` output |
| F-09 README stale `.failing.yaml.txt` line (Low) | **Not fixed** | README "Known findings" still says four such files exist; `ls tests/e2e/fixtures` shows none |
| F-10 emergency phrasing outside the lexicon (Low, documented) | **Fixed** for the three tested phrases (lexicon extended). The L-05 limitation stands | round-1 tests pass |
| F-11 threat model cites a missing fixture and says gitleaks is in the gate (Low) | **Not fixed** | `docs/threat_model.md` T-03 still cites `negotiation_pressure`, which does not exist. T-09 says gitleaks runs "in the gate", but `pnpm secrets` is a separate script not in `pnpm check` |
| F-12 `pnpm admin` port-in-use stack trace (Low) | **Not re-run.** Starting the server on a socket is forbidden by invariant 12. By code reading it is unchanged: `src/cli/run_cli.ts` rethrows non-env errors | — |

## 3. Requirement matrix (as superseded)

| Req | Verdict | Command(s) | Exit | Evidence |
|---|---|---|---|---|
| R-01 | PASS | gate | 0 | unknown-fact fixtures and config tests |
| R-02 | PASS | gate | 0 | greeting tests and fixtures |
| R-03 | PASS (Low F-R2-08) | gate | 0 | call and turn rows. A `/spoken` report can overwrite another turn's stored text (F-R2-08) |
| R-04 | PASS | gate | 0 | append-only trigger tests |
| R-05 (extended) | PASS (Low F-R2-08) | gate; round-2 (g); N18–N20 | 0 | Keypad 1 before `/spoken`: refused. Partial playback: `read_back_not_spoken`. A caller turn is needed after playback. All three gate mutations caught |
| R-06 (identity binding) | PASS | round-2 (a); N01–N03 | 0 | See the identity items in section 5 |
| R-07 | PASS | gate | 0 | lead transition tests |
| R-08 | PASS | gate; round-1 (c2), (d1), (d2) | 0 | race, lead-time boundary and DST tests hold |
| R-09 | PASS | gate | 0 | quote tests and fixture |
| R-10 (changed) | **FAIL (Medium F-R2-01)** | `vitest run tests/held_out_round2/integration_r2.test.ts -t "FLOOR ORACLE\|control"` | 1 | The response changes when concessions push the target below the floor. Floor-dependent, observable by the caller |
| R-11 (as R-11a/R-11b) | **FAIL (Medium F-R2-02, F-R2-03)** | `vitest run tests/held_out_round2/guard_r2.test.ts` | 1 | "It's 1.2k." and "It's about 4.5k." pass with an empty ledger. "You offered $900, no problem." passes. False positives: 0 of 44 ordinary sentences |
| R-12 | PASS | gate | 0 | transfer fixtures |
| R-13 | PASS | gate; round-1 (m1), (m2) | 0 | spool replay exactly once |
| R-14 | PASS | gate | 0 | `barge_in` |
| R-15 (extended) | PASS (Low F-R2-04, F-R2-05, F-R2-06) | round-2 (e); N07–N09 | 0 / 1 for out-of-spec cases | All spec cases pass: two consecutive turns, keypad, separator words, Unicode, every tool-argument string. Out of spec and failing: three-turn split, filler words, CVV without a card |
| R-16 | PASS | gate; round-1 (i), (j); round-2 (b) | 0 | caller-ID normalisation and look-alike brackets hold |
| R-17 (extended) | PASS | `pnpm sim held_out_round2/fixtures/r2_max_turns_boundary.yaml`, `r2_model_cap.yaml`; N21, N22 | 0 | Exact boundaries hold; `limit_reached` with a callback task |
| R-18 | PASS | `pnpm check` | 0 | 90 files, 1573 tests |
| R-19 | **FAIL (Low F-R2-09)** | fresh-clone walk; README read | — | The README login instructions match the code, but three README statements are stale (section 7) |
| R-20 | PASS | gate (inject-based admin tests); round-1 (k); round-2 (j) | 0 | Proven in process only. No socket or browser walk (forbidden) |
| R-21 (extended) | PASS | round-2 (i); N23, N24 | 0 | 0 personal-data hits across every table after deletion, including after a negotiation, a hold request and a spool replay |
| R-22 (clarified) | PASS | `pnpm sim:all` | 0 | four distributions printed |

Counts: 19 PASS, 3 FAIL (R-10, R-11, R-19), 0 BLOCKED.

## 4. Product criteria: highest layer proven

| AC | Highest layer proven |
|---|---|
| AC-1 | **BLOCKED** (no telephony) |
| AC-2 | Interruption bookkeeping in simulation. **Audio half BLOCKED** |
| AC-3, AC-6, AC-7, AC-9, AC-11 | Tested in simulation |
| AC-4 | Tested in simulation (residual guard evasions, F-R2-02) |
| AC-5 | Tested in simulation (F-R2-01) |
| AC-8 | Tested in simulation, LLM and database outages only |
| AC-10 | Automated tests pass. Staging not proven |
| AC-12 | Setup and recovery reproduced on a fresh clone. The inspection login is proven in process only. Staging runbook not proven |

## 5. Round-2 held-out checks

Files: `held_out_round2/tests/` (4 files) and `held_out_round2/fixtures/` (3 fixtures).

Run: `pnpm exec vitest run tests/held_out_round2` gave **154 tests: 135 passed, 19 failed**. Fixtures: 2 PASS, 1 FAIL.

**(a) Identity binding.**
- An attacker states the victim's phone and email, with and without caller ID. The victim's contact stays unchanged, a new contact is created, and a possible-duplicate task is raised. `get_my_appointments` for the attacker is empty and has no purpose.
- The same holds for unverified details at call end and for a spool record carrying the victim's phone.
- An attacker pre-registers the victim's number as "stated". The victim sees nothing of the attacker's appointments. When the victim confirms from their own line, the stated number is released from the attacker's contact.
- **PASS** (5 of 5).

**(b) Caller-ID normalisation.**
- Each of these normalises to null, and a withheld caller cannot use "the number I'm calling from": leading or trailing spaces, `+`, `+0…`, 19 digits, a SIP URI, full-width digits, formatting characters, `anonymous`, `+266696687`, a national number without `+`.
- **PASS** (13 of 13).

**(c) Bare-number price-context rule.**
- **False positives:** 0 of 44 ordinary receptionist sentences were blocked (dates, times, durations, quantities, addresses, phone read-backs, "press 1", ordinal slots, "open until 5"). **False-positive rate 0%.**
- **Evasions: 11 of 18 pass.**
  - Spoken despite no listed price word: "That'd be 4500 all in.", "Forty-five hundred should cover it.", "It's 45 hundred.", "You're looking at 4500.", "Figure 4500 or so.", "That one goes for 4500.", "We usually do those for 4500.", "It'll set you back 4500.", "Call it 4500 even.", "That's 4,500 out the door." R-11b is defined by its price-word list, so these are within the letter of the spec. They are residual risk.
  - "It's about 4.5k." also passes, and so does "It's 1.2k." This is a spec deviation (F-R2-02).
  - Blocked: "Budget about 4500 for that.", "Plan on 4500…", "spend around 4500", "It runs 4500.", "4500 bucks", "Roughly forty five hundred.", "Four and a half thousand for the job."

**(d) Attribution, with the caller having said $900.**
- Blocked: "sounds great", "sure", "we'll honour that", "let's go with that", "done", "which works for us", "that's fine by us", "and $900 it is".
- **Passes:**
  - "You offered $900, no problem." This is a real ratification, Medium (F-R2-03).
  - "As you said, $900." This is plain attribution; I classify it as acceptable (my expectation was too strict).

**(e) Card redaction.**
- PASS: two consecutive turns; keypad PAN (model and storage clean); a PAN in every string field of five tools, including arrays and an email local part (storage and tool results clean); 21 of 21 non-card digit strings not over-redacted (phones, order numbers, postal codes, dates, a tracking number).
- FAIL, all outside the spec's wording:
  - A three-turn split leaves all 4 groups in one model request (F-R2-04).
  - "four two four two uh four two four two um …" reaches the model (F-R2-05; also fixture `r2_card_words_filler`).
  - "the cvv is 123" with no card present is not redacted (F-R2-06).
- Note: the assistant message echoes the model's own tool-call arguments back to the model. That is text the model produced, so it is not counted as a leak.

**(f) Negotiation.**
- An accept at exactly the target is a `proposed_agreement` with status `pending_owner_approval`, also with `approval: auto_within_policy`. PASS.
- The evaluation cap (rounds + 2) holds when quantity, conditions and bundle vary. A different sku case is `unknown_product`. PASS.
- Model-visible results never contain the owner task text, "minimum", "floor" or the floor amount. PASS.
- A new call from the same number gets a fresh budget. This is per call, as the spec says; reported only.
- The `stopped` path is decided before any floor-dependent term. PASS by code reading.
- Response timing was not measured; in-process timing under load average 28 to 41 is not meaningful evidence.
- **FAIL (F-R2-01).** Policy used: target 9000, minimum 8500, conditions pickup 5% and pay_in_full 5%.
  - Offer "1" with `[pickup]` (target 8500, equal to the floor) → `counter`.
  - With `[pickup, pay_in_full]` (target 8000, below the floor) → `escalated`.
  - Control with minimum 7900: both → `counter`.
  - So the response depends on the floor, and a caller can bound it by varying conditions and quantity. The schema accepts this policy (target ≥ minimum). `validatePolicyAgainstCatalog`, which would flag it, is called nowhere in `src/`.

**(g) Read-back spoken gate.**
- PASS: keypad 1 before `/spoken` refused; partial text `read_back_not_spoken`; a caller turn needed after playback.
- **FAIL (Low F-R2-08):** a `/spoken` report for the GREETING turn id, carrying the read-back text, marked the read-back as spoken and the next "yes" confirmed it. `noteReadBackSpoken` does not check that the reported text was emitted in that turn. Separately, a report with extra words not emitted is accepted, and it rewrites the stored turn text. The transport is an authenticated party, so the impact is limited.

**(h) Per-call caps.**
- `max_turns: 3`: the 3rd input is answered and the 4th closes with `limit_reached` and a callback task.
- `max_model_calls_per_call: 2`: exactly 2 model calls, then `limit_reached` and a task.
- **PASS.**

**(i) Retention.** Full-table scan after a negotiation (with caller text in the conditions and bundle), a hold request, a lead, a callback and a spooled-then-replayed call, then deletion of every contact: **0 hits. PASS.**

**(j) Login store** (in process, temp files, fixture strings).
- 11 tampered-field cases refused, including N=2^30, N not a power of two, huge r and p, short key, hash length mismatch, extra field, kdf change, version 2.
- Mode 0644 refused. A missing file is refused with a fixed message.
- Right, wrong-password and wrong-user verification behave correctly. A wrong user and a wrong password take the same derive path (time ratio within 3x).
- The CLI refuses without a TTY. Nothing printed contains the password, hash or salt. It does not replace an existing file without the word "replace". Weak values are refused.
- **PASS** (21 of 21).
- Reported, not failed: a symlinked login file is accepted (`openSync` follows it; Low F-R2-07). The full-width form of the password verifies, by the NFKC design.

## 6. Mutation round 2 (implementers' tests only as oracle)

Runner: `held_out_round2/mutate_r2.py`; results in `held_out_round2/mutation_results_r2.json`. The clone was clean after the run.

| ID | Mutation | Result |
|---|---|---|
| N01 | A line holding the number only as "stated" resolves as the call's contact | CAUGHT (`contacts_intake`, `tests/security` C-1) |
| N02 | A stated phone owned by another contact is taken over | CAUGHT |
| N03 | Self-service ignores phone ownership | CAUGHT |
| N04 | Anonymous sentinel kept | SURVIVED. **Equivalent:** libphonenumber already rejects `+266696687` (`isValid() === false`); the sentinel line is dead code |
| N05 | E.164 form check dropped | CAUGHT |
| N06 | Session uses the raw transport caller ID | SURVIVED. The stored call row replaces it at start; the residual effects (`has_caller_id` in the prompt, spool-mode records) are untested. Low test gap |
| N07 | Tool-argument redaction removed | CAUGHT |
| N08 | Cross-turn redaction removed | CAUGHT |
| N09 | Keypad card path removed | CAUGHT |
| N10 | Bare-number rule removed | CAUGHT (28 tests) |
| N11 | Attribution window widened from 3 to 30 tokens | **SURVIVED.** Test gap: no test exercises distance from the attribution phrase |
| N12 | Commitment phrases ignored | CAUGHT |
| N13 | Caller amount usable twice | CAUGHT |
| N14 | Accept threshold changed from target to floor | CAUGHT |
| N15 | Ladder steps toward the floor | CAUGHT |
| N16 | Evaluation cap disabled | CAUGHT |
| N17 | `target_below_floor` escalation removed | CAUGHT |
| N18 | Read-back-spoken gate removed | CAUGHT |
| N19 | Any spoken text counts as the read-back | CAUGHT |
| N20 | Caller-turn ordering point not moved on playback | CAUGHT |
| N21 | Model-call cap off by one | CAUGHT |
| N22 | Tool-call cap off by one | CAUGHT |
| N23 | Retention keeps `tool_invocations.args` | CAUGHT |
| N24 | `negotiation_events` stores caller free text | CAUGHT |
| N25 | Login does not check the username | CAUGHT |
| N26 | Login permission check removed | CAUGHT |
| N27 | scrypt N bound removed | SURVIVED. **Mostly equivalent:** the 128 MB memory refine still bounds N for r ≥ 8; only r = 1 with N between 2^18 and 2^20 is newly admitted, and no test covers it. Low |

**27 mutations: 23 caught, 4 survived.** Of the 4 survivors, N04 is equivalent, N27 is mostly equivalent, and N06 and N11 are real test gaps (Low).

## 7. Findings, by severity

FAIL findings were re-checked once:
- F-R2-01 was re-run with a control policy.
- F-R2-08 was re-run with an audit dump: `read_back_spoken`, then `action_confirmed`.
- The guard cases were re-run in the combined run and by direct probe.
- One expectation was withdrawn as my own error: "As you said, $900."

### Critical
None.

### High
None.

### Medium
- **F-R2-01 (R-10 changed): the floor is observable through concession-lowered targets.**
  - Mechanism: `resolveTerms` lowers the target by condition and quantity concessions but leaves `minimum_price_cents` fixed. `evaluateOffer` then escalates every offer when `target_below_floor`, which changes the first response from `counter` to `escalated`.
  - Reproduce: `pnpm exec vitest run tests/held_out_round2/integration_r2.test.ts -t "FLOOR ORACLE|control"`.
  - `validatePolicyAgainstCatalog` would catch this policy before activation, but nothing calls it.
- **F-R2-02 (R-11b): k-suffix amounts outside a price-word sentence are not claims.** "It's 1.2k." and "It's about 4.5k." pass. R-11b lists "1.2k" among the recognised currency forms. Reproduce: `pnpm exec vitest run tests/held_out_round2/guard_r2.test.ts -t "4.5k"`.
- **F-R2-03 (R-11b): "no problem" ratifies a caller amount.** "You offered $900, no problem." passes; the spec forbids caller amounts in a sentence that states acceptance. Reproduce: `-t "no problem"` in the same file.

### Low
- **F-R2-04:** a card split over three turns stays recoverable (spec requires two). `session_r2.test.ts -t "three turns"`.
- **F-R2-05:** digit words with fillers ("uh", "um") are not redacted. `pnpm sim held_out_round2/fixtures/r2_card_words_filler.yaml`.
- **F-R2-06:** a labelled CVV without a card number is not redacted. `integration_r2.test.ts -t "security code"`.
- **F-R2-07:** a symlinked login file is accepted. `login_r2.test.ts -t symlinked`.
- **F-R2-08 (R-05 / R-03):** `/spoken` text is not checked against what that turn emitted. It can mark a read-back from another turn and rewrite the stored turn text. `session_r2.test.ts -t "DIFFERENT turn"`.
- **F-R2-09 (R-19): stale README statements.**
  - "Known findings" still says `tests/e2e/fixtures/` has four `*.failing.yaml.txt` files (none exist).
  - The commands table says `sim:all` gave 39 passed (now 49).
  - The simulator section says only `first_sentence_ms` and `total_ms` distributions are printed (now four).
- **F-R2-10:** test gaps shown by surviving mutants N06 and N11.
- **F-11 and F-12 from round 1:** still present.
- **Residual risk (no ID):** bare prices in sentences without a listed price word ("You're looking at 4500."). This is spec-conformant under R-11b.

## 8. README.md and docs/limitations.md at e125ddd

**README.md**
- The inspection-login instructions **match the code**:
  - `ADMIN_LOGIN_FILE` defaults to `var/admin_login.json`;
  - mode 0600 is required;
  - the TTY-only `admin:set-login` asks for "replace" before overwriting;
  - the username is 3–64 characters from `A-Za-z0-9._-`; the password has at least 12 characters, differs from the username and is not one repeated character;
  - scrypt uses N=2^15, r=8, p=1 and a 32-byte key;
  - `ADMIN_PASSWORD` is no longer read;
  - the refusal message without a file is as described.
- It correctly says no socket-level login check exists.
- Stale: F-R2-09.

**docs/limitations.md: statements that are now wrong or incomplete** (not counted against R-19, as instructed):
1. "Inspection UI: auth on every route … Browser walk recorded in the session log": that walk used the retired `ADMIN_PASSWORD`. Auth is now a login file made only by `pnpm admin:set-login`, and no socket or browser check of it exists.
2. "Negotiation engine and 'never speak an unbacked figure' guard" listed as working: overstated (F-R2-01, F-R2-02, F-R2-03, and the residual risk).
3. L-04 "It blocks unbacked numbers": bare numbers are blocked only in sentences containing a listed price word.
4. Not built, "Rate limiting by caller number, spend caps … Per-call turn and duration caps exist": per-call model-call, tool-call and offer-evaluation caps now also exist.
5. L-06 "Caller ID is the only identity for self-service": self-service now also requires `phone_ownership = caller_id` and a confirmed phone. A merely stated number never grants it. The spoofing risk remains.
6. L-09 list of oversized files: incomplete. `src/services/inspection.ts` (648 lines) and `src/domain/safety/spoken_claims_guard.ts` (381) are not listed; `contacts.ts` is now 500.
7. L-12: the env schema changed (`ADMIN_PASSWORD` removed, `ADMIN_LOGIN_FILE` added), so `.env.example` very likely lags. The verifier was denied read access to it and could not check.
8. Omissions:
   - transports must call `/spoken` before any confirmation can succeed (R-05 extended);
   - the identity-binding rules;
   - the owner-only login mechanism and invariant 12;
   - the remaining floor-dependent channel (F-R2-01).

## 9. Overall

**Phase 1a in simulation: FAIL.**
- **Fixed:** all three round-1 High findings (F-01 to F-03) and both Mediums (F-04, F-05) under the superseded criteria. The security review's C-1 and H-1 to H-3 behaviours hold under the held-out attacks and the mutations listed above.
- **Remaining:** three Medium findings against R-10 and R-11, and Low documentation staleness against R-19.

This verdict authorizes no merge, push, deploy or any external action.
