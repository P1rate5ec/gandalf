
## 1. Audit of what exists

**Strongest three things**

1. **The brain speaks text behind one seam.** ADR 0001 (`docs/decisions/0001-voice-stack.md`, Decision 1) lets every price and commitment be checked before it becomes audio, and lets the dialogue be tested with no vendor account. For a product whose worst failure is an unbacked price, this is the right call.
2. **The commit path is enforced by code, not by the model.** Confirmation, expiry, single use and read-back are server-side (`docs/limitations.md`, L-03; `src/services/action_commit.ts`). Money is decided in one module (`src/domain/pricing/`). This matches `CLAUDE.md` invariants 3 and 4.
3. **A real gate.** `pnpm check` runs lint, typecheck, import boundaries and 4,010 tests; 65 simulator fixtures and 46 real-PostgreSQL proofs sit beside it (RESUME-PROMPT.md). No CI step has ever run on GitHub (RESUME lines 37 to 43).

**Weakest five things**

1. **No real model has ever been called.** Both Anthropic adapters (`src/adapters/llm/anthropic.ts`, `src/adapters/reply_judge/anthropic.ts`) are tested only against a fake server. The simulator uses scripted models (`src/adapters/llm/scripted.ts`). The 65 fixtures prove code paths, not model behaviour.
2. **The model client has defects that would fail on first live contact.** `anthropic.ts` still sends `temperature` when it is set (around line 105; limitations CORE-1). The reply judge sends `max_tokens: 5` (`src/adapters/reply_judge/anthropic.ts`, line 144). RESUME lines 105 to 109 note that thinking counts toward `max_tokens` on current models, so that budget would be cut off. Thinking blocks must also be replayed unchanged, and tool schemas are not strict. I recall the thinking behaviour from general knowledge plus the repository's note; check it against the current API reference before coding.
3. **The safety layers are phrase lists.** The emergency screen (L-05) and the spoken-price guard (L-04, "filters wording; it does not understand meaning") are backstops, not primary defences. The repository says so, which is to its credit.
4. **Stability gaps.** Live sessions are held in memory (L-02). The PostgreSQL pool has no error listener and no timeouts (CORE-9). Caller ID is the only identity and can be spoofed (L-06). Messaging is an outbox only; there is no voice adapter (limitations line 667) and no owner-agent tool registry (line 671).
5. **Over-built for a product with no calls and no deployment.** The decision ledger is 415 lines, the limitations file 702, and the review folder roughly 25 documents. Each task passes a red commit, a frozen test, an implementer, a reviewer and up to two fix rounds (RESUME lines 114 to 121). The governance costs more than the product so far, and some files are already stale (`CONTEXT.md` phase table, `.env.example`, L-11).

**Missing for a working product:** one model-in-the-loop evaluation; a voice transport; a messaging provider; monitoring, backups and a deployment target; a consent record the follow-up engine can check.

## 2. Getting the owner out of testing

**What must exist, in build order**

- **A model-driven caller simulator.** A second model plays personas with goals and hidden facts, and talks to the brain over the existing HTTP API, text first. The 65 fixtures stay as seeds. Simulated callers are often too cooperative (section 5), so the personas must include hostile, confused, interrupting and injection-attempting callers.
- **Deterministic graders first.** Most checks need no model: database state after the call, tool-call arguments, a card-number scan of transcripts, every spoken amount checked against the pricing module, and the expected escalation. Model judges come after, each scored against a labelled golden set of 60 to 100 transcripts before anyone trusts it. The owner labels the safety-relevant cases; agents label the rest and he spot-checks.
- **Task success from system state.** A transcript that says "booked" proves nothing; the appointment row does. `src/simulator/expectations.ts` checks some outcomes; every fixture should check the state it claims to change.
- **A regression gate with a stored baseline.** `pnpm check`, `pnpm sim:all` and a live evaluation subset run on every change to a prompt, model id or adapter. A regression on any held-out fixture (`tests/regression/*held_out*`) blocks the change.
- **Voice-loop tests last.** Only after text is green, in staging with a test number: per-turn latency, barge-in and recognition errors on the real transport.
- **CI on GitHub, staging, monitoring.** Traces per model and tool call; alerts on errors, latency, spend and safety-fixture failures.

**What needs the owner today.** A model key with a hard spend cap. The GitHub Actions billing fix. The four `task/*` branches pushed from the second computer. The open decisions in RESUME items 2, 5 and 6. The client's business facts (`config/business/` is empty).

**What will always need him.** Any real call or text to a customer. Pricing and discount policy. The emergency policy. Consent wording, with counsel's answer on jurisdiction. Campaign approvals (4c). The first real number. Accounts, logins and keys.

**How to shrink that to a one-time setup.** He creates one sandbox model account with a hard spend cap, one test number and one messaging test account, and keeps the keys in his own secret store, never in chat or the repository. He then writes a short allowlist for agents: run the simulator, run live evaluations against fixture callers, and call the test number within the cap. Everything else asks him, as the repository's rules already say.

**Build first:** (a) fix the two API defects and make one live run of judge and conversation model over the 65 fixtures; this is the largest unknown and decides how much of the kernel stands. (b) Make CI run. (c) The text-mode caller simulator.

## 3. AI-native operation

For this product, AI operation after launch means: agents read traces, evaluations and spend and report; agents propose prompt, policy or setting changes as evidenced diffs; the evaluation gate decides, and tier 3 and 4 changes still wait for the owner; one kill switch turns off any automation or the live receptionist, and fallback takes over; runbooks are executable by agents; incidents follow a playbook; every action is audited.

**What the repository already has.** Automations off until switched on (automation plan, section 3, rule 1), a fallback mode (`src/receptionist/fallback_mode.ts`), spend caps (`src/services/spend_caps.ts`), append-only audit tables (`docs/database_roles.md`), runbooks (`docs/runbooks/`) and agent routing (`CONTEXT.md`).

**What it lacks.** Prompts, policy versions and business settings are not versioned as data with an evaluation gate. There is no production evaluation pipeline, no drift monitoring, no owner-agent tool registry, and no runbook a machine can check. An agent cannot see its own failures except by reading documents written by earlier agents. That is the largest gap for an AI-run product, and cheaper to close before launch.

## 4. The 30 automation functions

**Placement.** All 30 are placed. I checked that each number from 1 to 30 appears once in the section 2 tables of the plan. Section 5 says 19 distinct builds serve them. Every function ships off.

**Specification.** The plan calls itself "planned, not specified" (line 6). None of the 30 has a trigger definition, a consent basis per function, stop conditions or a proof. The engine rules in section 3 (lines 133 to 166) are the real specification: off by default, audience chosen by code, facts from data, consent checked on every send, idempotency keys, caps, dry run and simulator coverage. Each function's file should copy them.

**Wrong or vague**

- **12, 22, 23.** Nearest-equivalent guesses with no basis in the business. Drop them from the active list until Bobby confirms each one.
- **11, 13, 14.** Changed in form because the thing they name does not exist here. Keep 14 only if its rule holds: it offers a move, never money, and records the reason.
- **17.** Wave 3 builds only its types (RESUME line 47). Live booking waits for K2 and Q-26; the row should say so.
- **6, 21, 30.** One receptionist in three situations: one feature with three switches.
- **3, 9, 20, 28.** One review request, to be checked against the review platform's policy first.
- **Phase of job records.** Functions 3, 18 and 22 depend on job records. The plan says phase 3 for them, the design puts the owner agent there, and `CONTEXT.md` (line 49) leaves it open. Settle this before phase 4a is specified.
- **5, 7, 11, 25, 29 (campaigns).** Need a consent basis from counsel (Q-38). Keep them off and unbuilt until then.

**Per-function refinement.** Each function's file names its trigger, its data fields, its consent record, stop rules, daily cap, dry-run output and proving fixture.

**Provable without the owner.** Engine behaviour (idempotency, quiet hours, stops, caps, dry run, no send without consent) can be proven in simulation with fake contacts, a manual clock (`src/adapters/clock/manual.ts`) and a fake sender. Wording, customer wishes, the legal basis and the review link need him or counsel.

## 5. What else is needed, and is it cutting edge

**Not yet planned.** Call-recording and text consent notices (counsel's answer per jurisdiction). Scheduled retention for caller records. Photo intake by text for estimates. Calendar sync, a precondition for live booking. Text delivery and bounce handling.

**Research by web search, generic terms only.** Verified by search; sources are vendor and practitioner pages, so figures are self-reported.

- Voice pipelines are usually separate stages with turn detection as its own decision. Speech-to-speech models are reported to cut latency, but most production descriptions still need a clear turn boundary. Quoted targets are about 300 ms to a first spoken reply.
- Live voice evaluation is recognised practice: Google's agent toolkit drives a simulated user as audio into a live session and scores the spoken replies; a NeMo harness adds noise on the user-to-agent path. Practitioners warn simulated callers are too cooperative and say to check task success against system state.
- Observability standards cover telemetry, not output quality. Scores on spans are a vendor proposal, and the GenAI attribute set's maturity is disputed. Check the current specification first.

**Recalled, not searched:** model API parameters and strict tools. Verify with the claude-api skill before coding.

**Comparison with current practice**

- **Voice stack.** The ADR's primary candidate (cascade on LiveKit Agents, text gate between brain and speech) is defensible, because the text gate is what the ADR says speech-to-speech cannot give today. Upgrade: measure both candidates in the planned bake-off, and use the framework's turn model instead of a home-made endpointing rule.
- **Model calls.** The client uses the official SDK and caches the system prompt and tool list (`anthropic.ts`, around lines 94 and 102), which is current. Behind on temperature, thinking budget, strict tools, and a small model for judging. Upgrade: pin model ids in configuration, judge on a smaller model, and gate every model change on evaluation.
- **Tool use.** Typed, schema-validated tools with a registry (`src/tools/registry.ts`) are sound. Behind on provider-side strict schemas and on refusing malformed tool names at the adapter edge.
- **Evaluation.** Behind by a generation: scripts, no simulated callers, no state-based grading, no judge calibration. Section 2 is the upgrade.
- **Owner agent.** Not built. Upgrade: a tiered tool registry and a verified channel (D-016).
- **Automations and memory.** A database-backed claim and lease queue is the right level. Contacts and call records suffice for now.
- **Developer tooling.** Recent versions per `package.json`, unverified against registries. The first CI run tests them.

## 6. How to go forward

1. **Get the four `task/*` branches onto origin.** Done: `git ls-remote` shows them. Not possible here; needs the second computer and Bobby's go-ahead, already given.
2. **Get CI running on GitHub.** Done: a recorded green run ID. Not possible here; Bobby must settle billing.
3. **Fix the two API defects** (temperature, judge token budget, thinking replay) after `r1-model-edge` merges. Done: contract tests and one live call per adapter. The code waits for the branch; the live call waits for a key.
4. **One live run over the 65 fixtures** with a capped sandbox key. Done: a results file with pass counts and judge agreement with expected outcomes. Needs a key. This moves earlier than the plan's K1 acceptance (D-045): right after wave 2, because everything after wave 3 rests on it.
5. **Label a golden set** of 60 transcripts, owner labelling the safety ones. Done: an agreement figure per judge. Partly possible now.
6. **Make every fixture check database state**, not only the spoken reply. Done: `pnpm sim:all` fails when a booking, lead or task is missing. Possible now.
7. **Build the model-driven caller** with personas, text only, through the brain API. Done: 20 persona runs with recorded outcomes. Code possible now with a scripted stand-in; the live run needs the key.
8. **Write the follow-up engine's spec** from the section 3 rules, with dry run and fake sender. Done: a spec and plan the simulator can run with no provider. Possible now, once wave 2 closes.
9. **Settle open product questions** with Bobby: job-record phase, Q-34 to Q-41, functions 12, 22 and 23. Done: each recorded in `knowledge/decisions.md`. Needs him.
10. **Cut the governance load.** One short current-state file; superseded reviews archived. Done: a session start reads a short, fixed amount of text. Possible now.

**The four absent branches.** Wait for Bobby's push, since he has given his word. Checkpoint: if they are not on origin before the next wave starts, rebuild tasks 13c and 15 from the review findings (`stages/07_review/output/2026-11-14-w2-t13c-review.md`) rather than merging the rejected branch. Rebuild nothing now; those files collide with work in progress.

**Order of work.** Right overall, with two changes: measure the model right after wave 2, and start the text simulator alongside wave 3. Then live voice, the owner's agent, automations, and the website last.

## 7. Risks and what to stop

**Five biggest risks**

1. **Wiring the live model without measuring it.** The known defects fail on first contact, and an uncalibrated judge can pass wrong replies. Mitigation: step 4 is a gate before kernel waves are called complete.
2. **False confidence from simulation.** Scripted, cooperative callers make the suite pass. Mitigation: hostile personas, state-based grading, and no document calling a simulated pass proof of model behaviour.
3. **Governance overload.** The documents cost more to maintain than the code they describe, and an AI operator re-reads them every session. Mitigation: one short current-state file and machine-checked gates instead of review rounds for docs-only changes.
4. **Consent and money mistakes at scale.** One campaign or wrong price reaches many people, and the legal basis is unanswered (Q-38). Mitigation: campaigns and offers stay off and unbuilt until counsel answers.
5. **The owner as single point of failure.** Every step past simulation waits on his accounts, billing and decisions, and a billing lapse already stopped CI. Mitigation: the one-time sandbox setup and written allowlist in section 2.

**What to stop**

- Adding phrase lists as a safety layer. Keep the existing ones as backstops only.
- Writing a review round for documentation-only changes.
- Building functions 12, 22, 23 and the campaign code (4c) before the owner and counsel answer.
- Treating a scripted simulator pass as evidence about the model.
- Rebuilding branches reviewers have rejected; rebuild from the findings instead.
- Letting documents drift: the `CONTEXT.md` phase table and `.env.example` are wrong today.
