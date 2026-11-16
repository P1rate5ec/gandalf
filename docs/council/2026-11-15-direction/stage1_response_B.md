
## 1. Audit of what exists

The repository holds about 27,000 lines of source against 50,000 of tests (4,010 tests, 65 fixtures, per `docs/sessions/RESUME-PROMPT.md`): a strong cage around a model it has never met. `docs/limitations.md` says nothing has reached staging, and that honesty is real.

**Strongest three things.**
1. The authority design. Harm tiers, code-spoken facts, no commit tool for the model, integer money in one place (spec `2026-11-13-llm-first-kernel-design.md` sections 5.2 to 5.4; `CLAUDE.md` invariants 1 to 4). This is the right shape for a business that will be held to what its bot says.
2. The proof discipline. Import-boundary checks, a security test per invariant (`tests/security/`), and real PostgreSQL race proofs for booking and settlement (`tests/postgres/`). 
3. Honest bookkeeping (dated limitations, decision ledger, review files), which makes handover to a new agent possible.

**Weakest five things.**
1. No contact with reality. No model call, no audio, no deployment. `src/adapters/llm/anthropic.ts` and `src/adapters/reply_judge/anthropic.ts` both open with "NEVER RUN AGAINST THE REAL PROVIDER". Four thousand tests encode assumptions about a model's behaviour that nobody has observed.
2. The evaluation that matters does not exist. Spec 5.7 says scripted-caller fixtures "cannot be the real-model baseline" and calls for a model-played caller plus a model grader. But `src/cli/eval_live.ts` (header) does exactly what 5.7 forbids: it replays the fixtures' fixed caller scripts against a real model. The simulated-caller and grader harness is unbuilt.
3. The owner side is absent. `src/tools/` holds only `public/`; `src/services/owner/` holds one file (`negotiation_policy.ts`). Invariant 1 describes an owner registry that has no tools in it. Phase 3 is a paragraph.
4. Wave 2 is open and its hardest code lives on one laptop. Tasks 13c, r1, r3 and 15 are on no remote. Task r3 failed two reviews; 13c is "NOT APPROVED". The project polishes outage-path guards while the product has never answered a call.
5. Process weight. A 1,214-line plan for wave 3 that is not approved and needs 17 re-anchors; a 702-line limitations file; a plan review of a plan review (`stages/07_review/output/2026-11-15-k1-w3-plan-review-2.md`). Documentation is outrunning product.

**Over-built for this stage:** the confirmation protocol (reply judge, keypad fallback, orphan sweeps, card masking) and the retention, erase and spool machinery. **Claimed but thin:** CI (never ran a step), "evaluation" (scripted only), the runbook (no backup procedure exists). **Missing:** any audio path, hosting plan, observability, the owner agent, outbound messaging, the client's facts.

## 2. Getting the owner out of testing

**Machinery to build, in this order of value.**
1. A model-played caller harness: personas (rushed, vague, hostile, correcting, manipulating) with written goals, run against the real receptionist model, with hard end-state checks by code plus a rubric grader by a second model. Calibrate the grader once against about 30 calls Bobby labels (a one-time task), and keep a held-out set so prompts are never tuned to the grader.
2. Per-change gate: every prompt, tool or model change reruns the set several times (gate on rates, not single passes), under a budget cap.
3. Voice-loop tests: synthetic caller audio (text-to-speech with injected line and job-site noise, interruptions, long pauses, 8 kHz telephone codec) driven into the transport, scored on end-of-speech to first audio, barge-in stop time, false interruptions, digit and name accuracy. This automates ADR 0001's bake-off protocol (metrics and a 1.5 s p95 bar already listed).
4. A robot caller that dials the test number from a second provider number, so staging calls need no human phone; then staging, nightly canary calls and production monitoring.

**Needs him today:** a model key, voice and messaging accounts, a test number, GitHub billing, pushing the four branches, the client's facts, and login creation (invariant 12). **Always him:** billing, legal sign-off on consent wording, risk acceptance, the client's facts, the go-live word. **How to shrink it:** one "provisioning day" with a checklist the agent writes: scoped, spend-capped keys per vendor, placed in a secrets manager that injects values into processes so no agent ever reads one.

**Build first:** the caller harness and grader (doable now; only its first real run needs the key).

## 3. AI-native operation

It means: (a) the owner's agent as the one human-facing surface; (b) every call scored, not just logged; (c) prompts, configuration and policy versioned and changed only through a gate (propose, evaluate, canary, promote, roll back); (d) runbooks an agent can execute with named stop points; (e) incident handling that pauses the receptionist and falls back to callback capture.

**Already present:** an append-only audit log; `config/business/`; a policy-version idea for negotiation; a read-only inspection UI (`src/http/admin/`); outage spool and replay; retention commands; a fallback mode; and the two-worlds import boundary, the right foundation for a safe owner agent.

**Lacks:** any telemetry (traces, per-turn latency, token cost, tool-error rates); online scoring of live calls; alerts; a runtime kill switch (the only kill switch listed is `~/.claude/PAUSE`, a development-time file); prompt and configuration versions tied to evaluation results; canary and rollback; a backup and restore procedure; runbooks for production incidents (the one runbook covers the local setup); and the owner agent itself. 

## 4. The 30 automation functions

I checked every row of `docs/superpowers/plans/2026-11-14-automation-functions-plan.md`. **All 30 numbers are present and placed in a phase.** None is specified well enough to build, and the plan says so itself ("planned, not specified", line 6). Section 3 gives twelve good shared rules (off by default, code chooses recipients, consent checked on every send, idempotency, caps, dry run). What no row has, and what each needs before building, is: the trigger as a query, the data fields, the consent basis, the stop conditions, and the proving test.

- **Arithmetic error:** section 5 says "Nineteen distinct builds". Its own seven merged groups cover 19 functions, leaving 11 singles, so the count is 18. Minor, but it shows the table was not mechanically checked.
- **Split across phases (16, 14, 26, 10):** each sits in two or three phases, so nothing owns "done". Give each one owning build with an acceptance test.
- **10 (alert):** K2 needs the owner alerted, but the owner channel is phase 3. Specify an SMS to a configured owner number with retries and escalation when unacknowledged.
- **8, 27, 12 (day 2, 5, 10):** specify stop on reply, booking, decline, opt-out and on the owner marking the lead lost; define "estimate sent" (who records it, since quotes are not in the system until phase 3 or 6).
- **3, 9, 20, 28 (reviews):** the plan's rule (ask everyone, offer nothing) is right; add one request per job and a bad-number rule.
- **2, 13, 24:** needs a defined source of "no-show", or code cannot decide.
- **15, 22, 23:** correctly marked "for Bobby to confirm". Cut 23 and 11's 30/60/90 thresholds (gym logic).
- **5, 7, 11, 25, 29 (campaigns):** weakest legally. Specify the consent record (text, time, number, channel, source), recipient-timezone quiet hours, one-message unsubscribe and per-run approval. US business texting needs carrier sender registration (recalled, unverified; days to weeks), so start early.
- **1, 26:** needs a spam rule, a once-per-number-per-day limit and a consent position for texting an inbound caller.
- **18:** depends on job records that do not exist; define "milestone" and who marks it.
- **14:** say plainly it offers to move the visit and records the reason, nothing more (tier 3).

**Provable without him:** the logic of every function, in simulation, using the manual clock (`src/adapters/clock/manual.ts`) and the disabled messaging adapter (`src/adapters/messaging/disabled.ts`): triggers, cadence, stop conditions, consent refusal, idempotency, caps, dry run. **Needs him:** real delivery (1, 26, 16 texts, 4a to 4c), voice answering (6, 21, 30, 10 transfer), consent wording, business facts.

## 5. What else is needed, and is it cutting edge

**Verified by search (mostly vendor and practitioner pages, so secondhand):** OpenAI's realtime API supports SIP (official page, August 2025; newer model names appear only in third-party pages, unconfirmed). LiveKit Agents and Pipecat both support telephony; Pipecat's open Smart Turn model is audio-based, LiveKit's is a small text-based model. Many voice-test tools score only the transcript and miss audio failures; a tool category (Cekura, Hamming, Coval and others) offers simulated callers, CI runs and production replay. OpenTelemetry's generative-AI conventions are still experimental. Prompt injection cannot be fully fixed in the model; defence belongs at the tool-call boundary (the "lethal trifecta" framing: private data, untrusted content, an outbound channel). Hermes Agent (Nous Research, MIT, early 2026) has memory, self-created skills, cron, MCP and a messaging gateway. Claude's docs say thinking blocks must be passed back unchanged in tool use and that changing thinking settings invalidates the cache. **Recalled, not verified:** carrier sender registration for business texting; the FCC 2024 ruling treating AI voices as "artificial" for consumer-calling rules.

**Unplanned things.**
- **A business-onboarding agent.** The client's facts are unknown (`docs/decisions/open_questions.md`, Q-01 to Q-09). The product's `unknown` default is safe but empty. An agent that interviews the owner, reads his existing website and documents, and fills `config/business/` with sources and a diff for approval is the single highest-leverage feature for "AI-run".
- Hosting, deployment, rollback, backups, a secrets manager, per-call cost control.
- Recording and AI disclosure: consent rules differ by jurisdiction (sources disagree on counts); use one opening line covering both and settle it with counsel (Q-18).
- Language: English only today (Q-05); other languages get a callback. Likely insufficient for a construction customer base (recalled).
- Warm transfer with a summary; spam-call screening; speech vocabulary for names, streets and trade terms.

**Where the project is behind, and the upgrade.**
- *Voice stack.* ADR 0001 chose a text-brain behind a transport seam (LiveKit Agents primary) on vendor-claimed numbers. Sound for control, unmeasured. Upgrade: run the bake-off first, with a speech-to-speech arm whose tools are function calls and whose code-spoken facts arrive as tool results; the objection (no pre-playback check) then narrows to those facts.
- *Turn-taking.* Upgrade: an audio-based end-of-turn model tested on 8 kHz audio, plus a filler policy. Spec K-03 says a sentence before a tool call "is not emitted"; on a phone that produces dead air while a tool runs. Allow a short code-owned filler ("one moment") instead.
- *Model call.* No thinking handling (the resume prompt admits the judge's `max_tokens: 5` would be cut off), no strict tool schemas, a `temperature` pass-through newer models may reject. Upgrade: strict tools, thinking capped on the voice path, a fast small judge model, a tested second provider behind the port.
- *Confirmation.* A second model call judges whether "yes" meant yes. Cheaper: the main model emits a structured agreement claim with the quoted words and code verifies the quote against the transcript and rule 5.4. 
- *Evaluation.* Scripted only; upgrade as in section 2.
- *Owner agent.* Do not build a runtime. Run an existing agent (Hermes is a candidate) behind an MCP server exposing only the owner registry, with sends, spends and deletes going through an approvals inbox, caller text as marked data, and self-written skills off in production until reviewed. That breaks the "lethal trifecta" by design.
- *Memory.* Customer facts live in the CRM with source and date, retrieved by tool; the agent's own memory holds only the owner's preferences.
- *Observability.* None. Add redacted OpenTelemetry traces, per-call scorecards, alerts.
- *Developer tooling.* Current (Node 26, TypeScript 7, Vitest 5, Biome). Missing: automated dependency updates and a CI that has run.

## 6. How to go forward

**The four absent branches.** Do not wait open-endedly and do not rebuild yet. Asking costs one command; rebuilding costs days. Ask Bobby once with the exact command, and ask for a `git bundle` backup too. Set a limit: if the branches are not on the remote by the end of the next session, rebuild 13c and 15 from the frozen failing tests and review files that are already on `k1/kernel`, and discard r3's third round (re-scope it to the three cheapest items). 

**Is the order right?** No. The kernel design's own goal 2 is a real model and then a real call "before any further safety work". D-045 reversed that: waves 3 to 5 and acceptance now precede any real-model run. Reverse it again. Run the real model after wave 2 closes, then let what it shows decide what waves 3 to 5 contain. Voice before the owner agent, and the website last, are right. Build the money-earning functions (1, 8, 2) before the owner agent's richer features; the approvals inbox can start as a text to Bobby.

**Next ten steps.**
1. One consolidated request to Bobby: push the four branches, fix GitHub billing, create a capped model key, voice and messaging accounts and a test number. Done: each answered. Now: yes (a message only).
2. CI green on GitHub. Done: a passing run recorded. Needs 1.
3. Build the model-played caller harness, grader and calibration set. Done: runs end to end with a scripted stand-in and a cost cap. Now: yes.
4. First real-model run with the harness over the existing 49 scenarios restated as goals; fix the adapter issues in section 5. Done: baseline rates recorded in `docs/limitations.md`. Needs the key.
5. Close wave 2 (merge or rebuild per the limit above). Done: 13c and 15 approved and gate-green. Now if branches arrive or by rebuild.
6. Cut wave 3 to what a first live call needs; defer the rest. Done: a plan under 300 lines. Now.
7. Local voice loop with synthetic caller audio. Done: latency and barge-in figures. Partly now.
8. Staging call: robot caller dials the test number; the first bake-off numbers. Done: ADR 0001 decision 2 confirmed or replaced by measurement. Needs accounts.
9. Observability, runtime kill switch, backups, a production incident runbook. Done: an induced failure pages the owner and degrades to callback capture.
10. Owner agent behind an MCP registry and approvals inbox; then 4a in the order above; onboarding agent alongside. Done: Bobby can approve a task by text without opening a terminal. Needs his accounts.

## 7. Risks and what to stop

**Five biggest risks.**
1. The reality gap: the first real model or call may invalidate large parts of the confirmation layer or the code-speaks-everything design.
2. One person, one laptop: unpushed work, billing blocks, credentials only he can create.
3. Voice quality: dead air before tool calls and a judge call per confirmation may miss the latency and naturalness bar.
4. The owner agent: it reads caller text, holds private data and can send, the classic injection target, and its controls are untested because it does not exist.
5. Legal exposure from messaging and recording, in a jurisdiction not yet known.

**Stop doing.**
- Stop counting tests and review rounds as progress; cap fix rounds at two outside money paths.
- Stop planning unapproved later waves in detail.
- Stop adding guards for model behaviour no real model has shown.
- Stop treating the 30 functions as one list to build in order; build the money-earning ones first; campaigns wait for counsel.
