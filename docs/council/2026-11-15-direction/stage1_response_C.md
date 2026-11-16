## 1. Audit of what exists

**What is really built.** A text-only receptionist "brain": about 27,000 lines under `src/`, 50,000 lines of tests, 65 scripted call fixtures, six migrations, a read-only inspection page and a set of command-line tools. The last recorded gate is 241 files, 4,010 tests and 65 fixtures green (`docs/sessions/RESUME-PROMPT.md:35`). All of it is proven with a scripted model and an in-process or local database (`docs/limitations.md:23-24`).

**Strongest three.**
1. *The authority design.* Harm tiers, read-backs spoken by code, agreement established by the server, no commit tool for the model, confirm and commit in one transaction (design spec sections 5.2 to 5.4; `src/tools/registry.ts`, `src/services/action_commit.ts`). Do not reopen it.
2. *The seams.* The brain speaks text behind an HTTP interface, vendors sit behind `src/adapters/`, and a scripted model, a manual clock and a failing database make every path testable with no account.
3. *The honesty of the record.* `docs/limitations.md` never claims a layer that was not observed, and independent reviews really did find real defects (W2-1, CORE-1, SEC-1).

**Weakest five.**
1. *The model call would fail on first contact.* The dialogue request still sends `temperature` (`src/receptionist/dialogue_loop.ts:18,99`; `src/adapters/llm/anthropic.ts:105-107`) and the reply judge sends `temperature: 0` with `max_tokens: 5` (`src/adapters/reply_judge/anthropic.ts:144-145`). The repository's own review calls this Critical (CORE-1); the fix exists only on the other computer.
2. *There is no evaluation harness.* `src/cli/eval_live.ts:1-18` replays the fixtures' fixed caller lines against a real model. The design itself says that cannot be the baseline (`docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md:271-273`). The real harness is wave 5, unplanned (`docs/superpowers/plans/2026-11-13-k1-kernel-index.md:165`).
3. *A voice product with no voice.* No transport adapter, speech recognition, speech synthesis or turn-taking code exists (`docs/limitations.md:667`).
4. *No owner side, no outbound channel, no automations.* No `src/owner`, no owner tools (`docs/limitations.md:671`); the only message sender refuses everything (`src/adapters/messaging/disabled.ts`); none of the follow-up functions exists (`docs/limitations.md:672`).
5. *The working state.* Wave 2 is open, four branches live on one disk, CI has never executed a step, the business configuration is ten comment lines (`config/business/business.yaml`), and 14 decisions wait "FOR BOBBY TO CHECK" in `knowledge/decisions.md`.

**Claimed but thin.** "Evaluation" (above), "runbooks" (`docs/runbooks/operations.md` is commands for a person), "metrics" (brain-only timings, `src/receptionist/metrics.ts`).

**Over-built for this stage.** Retention and purge machinery, the runtime-role checker, the outage spool's lock-breaking edge cases (R13C-1 concerns a ten-minute stalled rewriter), split-card redaction, and a frozen 381-line wording guard, all for a system that has never heard a caller. `docs/limitations.md` is 702 lines of layered "superseded, kept as written" prose that no agent reads quickly.

**Missing for a working product.** Voice, text messaging, an owner channel with approvals, a job record, deployment, scheduling of its own housekeeping (`docs/limitations.md:203`: the purge runs "only when a person runs it"), monitoring, and a realistic business to test against.

## 2. Getting the owner out of testing

The owner's instruction collides with his own rules. `CLAUDE.md` invariant 8 says "There is no standing approval in this file", and invariant 12 reserves every credential. As written, every real-model run and every test call needs his word. The fix is a bounded sandbox that he grants once, in writing.

**Machinery, in four layers.**
1. *Deterministic layer (exists).* Fixtures, unit tests, PostgreSQL proofs. Add a local stand-in for CI (`pnpm ci:local` running the workflow's four jobs and recording the commit hash and exit codes), because GitHub's billing blocks the hosted one.
2. *Simulated callers with a real model (text).* A caller model plays personas and goals; the receptionist runs on a real model; code checks the database end state and the hard rules; a judge model scores a written rubric. Each scenario runs several times and reports rates, not a single pass. The judge is calibrated against a small hand-labelled set, and database checks stay the primary verdict.
3. *Audio loop.* Synthetic callers rendered to 8 kHz audio with job-site noise, accents and interruptions, fed through the real speech path; then a caller bot on a second test number that phones the receptionist's test number. Measured: response delay at the 50th, 95th and 99th percentile, time to stop on interruption, read-back-heard rate, errors on names and digit strings.
4. *Gates and watch.* Every prompt, model, tool-description or configuration change must pass layers 1 and 2 against thresholds; every confirmed failure becomes a permanent scenario; after launch every call gets the code checks and a sample gets the judge.

**What needs him today.** Push the four branches (two minutes on the other computer); settle the billing; one model key.

**What will always need him, shrunk to one sitting.** A "provisioning hour": a model key with a hard monthly spend limit, a voice vendor account with two test numbers, a messaging account, and a written standing grant in `CLAUDE.md`: agents may run commands that use these keys without reading them, spend up to a named monthly amount on evaluations, and place calls and texts only between the two test numbers. Everything touching a real customer, the client's number, money, legal wording and the choice of voice stays his.

**Build first.** Layer 2 with scripted stand-ins, plus a fictional demo business. Both can be built today, and they are what removes him.

## 3. AI-native operation

**Already there.** Configuration as data with fail-closed defaults; tiers that say what an agent may do unattended; append-only audit; an outbox; a decision ledger; a resume prompt; a development-side agentic recipe.

**Lacking.**
- *An operator role.* The recipe says "Triggers available: None" and "Rung 1 is the ceiling everywhere" (`docs/agentic_recipe.md:17,65,87`). A product run by AI needs scheduled agents (spool replay, purge, orphan sweep, daily evaluation digest) and a ladder for operational changes.
- *A machine-readable state.* Replace the prose in `docs/limitations.md` with a structured ledger: claim, layer, proving command, commit, date. Keep prose as generated output.
- *Change classes.* Wording of non-fact lines and new evaluation scenarios: agent may ship after the gate. Prompts and tool descriptions (constants in `src/receptionist/prompt.ts:21-40`): gate plus a recorded version stamped on every call so a regression is attributable. Prices, policies, consent text, `act` bookings: owner approval, always.
- *Self-monitoring.* A trace per call (model requests, tools, timings, cost), a post-call audit, alert thresholds, and one kill switch that drops to the code-spoken fallback.
- *Runbooks as commands.* An `ops:doctor` command with exit codes that an agent runs, not paragraphs.
- *The owner's agent.* Nothing exists. Build the owner tool registry and approvals inbox first, as a standard tool server, so any runtime can sit on top.

## 4. The 30 automation functions

All 30 numbers appear in `docs/superpowers/plans/2026-11-14-automation-functions-plan.md` section 2 and each has a phase. None is specified well enough to build: the document says so itself ("planned, not specified", line 6). No row defines its trigger event, data fields, consent basis, stop conditions or proof. The engine rules in section 3 are sound.

| # | Finding and refinement |
|---|---|
| 1, 26 | Placed. Missing: carrier registration of the sending number, and inbound text conversation as its own deliverable. 26's link should not wait for the website; booking by reply satisfies it |
| 6, 21, 30 | One receptionist in three situations; fine. Each needs its own forwarding test |
| 10 | Screen built; the alert to the owner waits for messaging. Bring that alert into the first messaging work: it is the safety path |
| 16 | Vague: split over three phases with no single owner. Define it as "first reply within N seconds on every channel" with one proof per channel |
| 17, 19 | Built or in wave 3; sound |
| 2, 13, 24 | One build. Unanswered: who marks a no-show. Refinement: the owner's agent asks him at day's end |
| 4 | Needs a definition of "not reached" and a stop on any inbound contact |
| 8, 27 | Depend on a "quote sent" event that has no home ("phase 3 or 6") |
| 12 | Merged away into 8 and 27. Give it a distinct trigger: a product hold about to lapse |
| 3, 9, 20, 28 | One build, legitimate. Add: no request while a complaint is open |
| 15 | Fine; reward is tier 4 |
| 22 | Vague. Refine: a check-in 30 days after completion and a yearly maintenance reminder per service |
| 5, 7, 29, 25 | Placed; correctly last and off |
| 11 | Wrong fit as stated. Better: revive cold leads at 30, 60 and 90 days, and lapsed resale buyers |
| 23 | Refine: job-anniversary message, no birthday, no offer unless a policy exists |
| 18 | Depends on job records, whose phase is undecided (`CONTEXT.md:49-51`) |
| 14 | Fine; never a concession |

Cross-cutting gaps: twelve functions hang on a job entity and a "mark complete" action that have no schema; the engine has no per-contact frequency cap across functions, no handling of stop and help keywords as inbound events, no delivery receipts, no sender identification rule, and no outcome measure. To make "all 30 present" checkable: a registry of 30 entries, each with its own switch, template and acceptance scenario, and a test that counts them.

**Provable without the owner:** all 30 in simulation (trigger, audience, quiet hours, consent refusal, stop, exactly-once, caps) using the manual clock and the disabled sender, plus reply conversations once a key exists. **Not provable without him:** real delivery, the legal basis, templates, the review link.

## 5. What else is needed, and is it cutting edge

**Unplanned.** Carrier registration for business texting (in the compliance research, absent from the plan and the questions; it has a lead time); a second test number for a caller bot; a demo business; call tracing and cost telemetry; a backup and restore drill; vendor data-retention terms; a second model provider for failover; the injection risk of an owner agent that reads caller text and also drives a browser.

**Comparison.** "Verified" means my searches this session (mostly vendor material); "recalled" means memory or the repository's own cached reference.

- *Voice architecture.* A cascade behind a text seam (ADR 0001) matches current production practice for tool-heavy, auditable agents (verified). Right choice; nothing built. The proposed bar of 1.5 s at the 95th percentile (`docs/decisions/0001-voice-stack.md:78-79`) is loose; current guidance treats about 1.5 s as the outer limit of natural (verified). Adopt the addendum's 0.8 s median.
- *Turn-taking.* Current practice is a semantic end-of-turn model over voice activity detection, with a silence backstop; one open audio model expects 16 kHz input, so phone audio needs upsampling (verified). The repository has no requirement for this. Add number and address dictation as explicit test cases.
- *Framework.* The Node edition of the primary candidate has trailed its Python edition on endpointing and transfer features (verified from community threads). Keep the brain behind HTTP so the voice worker may be Python.
- *Model calling.* Behind. No sampling parameters, deliberate thinking and effort settings, stop reasons including refusal, strict tool schemas, a judge budget that survives thinking (recalled; recorded in `docs/superpowers/plans/2026-11-13-k1-proof-first-revision.md:66-85`). Prompt caching is already present.
- *Evaluation.* Behind. Practice is layered: component tests, simulated callers, a judge checked against people with hard database checks first, audio-path simulation, failures promoted to regression tests (verified). Judges are reported weak on cross-turn state (verified, vendor claim), which supports this repository's habit of asserting on records.
- *Owner agent.* The runtime the owner named is open source with self-written skills, memory and messaging gateways, and is described as permission-hungry (verified, secondary sources). Use it as a shell only; never let self-written skills reach business tools.
- *Operations.* The emerging standard for traces is OpenTelemetry's generative-AI conventions, still marked in development (verified). Adopt them.
- *Automations and memory.* A leased jobs table in PostgreSQL is right at this scale; add no workflow framework. Owner-agent memory needs its own design.
- *Tooling.* Dependency versions (`package.json:36-55`) look current; not verified. Missing: mutation testing in the gate.
- *Law.* An AI voice counts as an artificial voice under United States calling rules since a 2024 ruling; later rules are reported inconsistently (verified, conflicting). Counsel's question.

Sources searched: https://deepgram.com/learn/voice-agent-testing-evaluate-before-real-calls https://hamming.ai/blog/how-to-evaluate-voice-agents https://docs.vapi.ai/test/run-and-maintain-tests https://futureagi.com/blog/cascaded-voice-ai-vs-speech-to-speech-2026/ https://deepgram.com/blog/turn-detection-voice-agents-silence-vad-semantic-models https://livekit.com/blog/turn-detection-and-interruption-handling https://community.livekit.io/t/dynamic-endpointing-in-agents-js-sdk/1210 https://www.dash0.com/knowledge/opentelemetry-genai-semantic-conventions-explained https://agentic-ai.readthedocs.io/en/latest/AgentPlatforms/hermes-agent/ https://www.jdsupra.com/legalnews/fcc-rules-ai-generated-voices-fall-5492074 https://conduit.ai/blog/a2p-10dlc-registration-step-by-step-for-2026

## 6. How to go forward

**The order is wrong.** It leaves the first real model for K1 acceptance and the first sound for K2, the two largest unknowns last. The design's own goal 2 and its last anti-goal (`...kernel-design.md:54-55,71`) say the opposite. Move evaluation and the model edge to the front; wave 3 must still land before any real customer; wave 4 follows measurement. Then K2, then messaging with the engine and 4a, a minimal approvals inbox before the full owner agent, the website last.

**The four branches: set a limit.** Ask once. Until the next session, work only in new directories. After that, rebuild `r1-model-edge` here (small, already approved, blocks everything) and the caps work from its review notes. Do not rebuild 13c or 15: record their open items as known limits and close wave 2 on that basis. Work on one disk can also be lost.

1. *One request to the owner* (branches, billing, the provisioning hour, the standing grant). Done: a recorded decision. Now.
2. *Local CI stand-in.* Done: one command, four jobs, results recorded. Now.
3. *Demo business and fixtures for it,* kept out of `config/business/`. Done: booking and quotes exercised. Now.
4. *Simulated-caller harness with stand-ins.* Done: in the gate; refuses without a provider. Now.
5. *Model edge.* Done: contract tests pin a request the provider accepts. Now after the limit; real proof needs the key.
6. *First real-model run.* Done: baseline rates and bars recorded. Needs the key.
7. *Close wave 2, then wave 3.* Done: gate green, independent review. Needs branches or the limit.
8. *Automation registry, engine specification and simulator.* Done: 30 entries, 30 scenarios. Specification now.
9. *Voice spike and audio-loop harness.* Done: measured numbers, go or no-go. Adapter code now; runs need accounts.
10. *Operations layer:* state ledger, doctor command, scheduled jobs, traces, post-call audit, staging. Mostly now; hosting needs him.

## 7. Risks and what to stop

**Risks.**
1. The simulation gap: 4,010 tests describe a scripted model; the first real run may overturn assumptions.
2. Voice quality is wholly unmeasured, and code-spoken read-backs plus a second judge call may feel slow or stiff.
3. The owner is the bottleneck for every current blocker, while agents "read" his words more widely each time (D-047). "Permission to install whatever" lifts no invariant.
4. Outbound messaging law and carrier rules, with the jurisdiction still unknown (Q-18).
5. Process and document weight: three review rounds on rare paths, two computers, prose no agent can hold.

**Stop.** Hardening outage, retention and card paths before a real call. Gating real-model contact on wave closure. Working on two computers without pushing. Appending superseded prose instead of updating a ledger. Queuing single decisions for the owner; batch them with defaults that stand unless struck. Chasing dependency upgrades as "cutting edge": the edge here is voice and evaluation.
