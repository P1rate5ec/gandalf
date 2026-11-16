## 1. Audit of what exists

**What is really built.** About 27,000 lines of TypeScript and 50,000 of tests (`wc -l`): a text "brain" behind an HTTP/NDJSON seam (`src/http/brain/app.ts:258-357`), a model loop, a tiered registry of 20 public tools (`src/tools/public/`), read-backs, a reply check, integer-money pricing, an outage spool, retention, an inspection UI, 65 scripted fixtures and 46 real-PostgreSQL proofs. The gate is green at `cad23f9` (4,010 tests; `docs/sessions/RESUME-PROMPT.md:34-36`).

**Strongest three.**
1. **The authority model.** The model has no commit tool. Code speaks the read-back, and confirm-and-commit happens in one transaction (design `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md:101-113, 162-189`; `src/services/action_commit.ts`). This is the right shape for an AI-run business.
2. **Facts from data.** The prompt carries no prices or business facts (`src/receptionist/prompt.ts:1-10`). The empty `config/business/business.yaml` yields "unknown" instead of inventions.
3. **Testable without accounts.** The seam lets agents drive everything in simulation, which makes "owner not needed for testing" achievable.

**Claimed but thin.** CI has never executed a step (`docs/limitations.md:573`, D-048). `pnpm eval:live` has never run (`src/cli/eval_live.ts:5-7`) and replays fixed fixture lines, which the design says "cannot be the real-model baseline" (design 271-273). The import-boundary check has nine bypasses (SEC-8, `limitations.md:561`). The outage path is unapproved (`limitations.md:568`).

**Over-built.** Four days (first commit 12 November) produced 194 commits (80 `docs:`), about 2 MB of documents and 21 review reports. A 1,214-line wave 3 plan, written before wave 2 closed, already needs "17 places re-anchored" (`RESUME-PROMPT.md:44-48`). Four wording-guard modules and about 1,200 lines of retention code exist before one real utterance; negotiation is hardened while off, for a client with no prices.

**Missing.** A voice transport (`limitations.md:667`), messaging (`src/adapters/messaging/` holds only `disabled.ts`), hosting and monitoring (`limitations.md:675`), the owner agent, the follow-up engine, the client's facts.

**Weakest five.**
1. **The one request the product depends on would fail.** `dialogue_loop.ts:18` sets `TEMPERATURE = 0.3`, line 99 sends it, and `src/adapters/llm/anthropic.ts:105-107` forwards it. Current models reject it (CORE-1, Critical). There is also no thinking or effort setting and no `stop_reason` handling. The approved fix is on a branch that exists only on the other computer.
2. **Voice is untouched.** Latency, turn-taking, barge-in and digit or address recognition are all unmeasured. The design's claim that the sentence look-ahead "costs no noticeable delay" (line 147) is unmeasured too.
3. **The order contradicts the design's own goal.** Goal 2 says a real model, then a real call, "before any further safety work" (line 54). D-045 deferred both behind waves 3 to 5 (`knowledge/decisions.md:364-368`).
4. **Process outweighs product.** Documents drift faster than they can be fixed (a 135-item docs audit, then repeated truth passes). More than twenty decisions are marked "FOR BOBBY TO CHECK".
5. **No evaluation machinery.** K-14 is deferred to wave 5 (`docs/superpowers/plans/2026-11-13-k1-kernel-index.md:165`).

## 2. Getting the owner out of testing

**Machinery to build:**
- **Simulated callers driven by a real model.** Each has a persona, a goal, hidden facts (an address, a correction it will make) and adversarial variants (injection, card digits, false claims, hostility). Each scenario runs N times and results are scored pass^k.
- **Two-layer graders.** First, code assertions on the database end state; `src/simulator/expectations.ts` already does this. Second, a rubric judge for premature success and invented facts, calibrated once against about 50 labelled calls. Agents label most of them and the owner spot-checks ten.
- **An automated voice loop.** A second agent dials the test number. Caller speech is synthesised, reduced to phone-band audio and mixed with job-site noise. The harness measures p50 and p95 time from end of speech to first audio, barge-in stop time, and word errors on names, streets and digits. This is ADR 0001's bake-off, with no human.
- **Gates.** `pnpm check` and `sim:all` on every push. A live subset (about 15 scenarios, three repeats each) on every prompt, tool or model change, failing on threshold regressions. A full nightly run.
- **Staging** on a test number. **After launch,** every call is traced, a share is graded, and alerts fire on fallback rate, latency, premature success and cost.

**Needs him today:** billing, a model key, voice and messaging accounts with a test number, hosting, the client meeting, counsel, and pushing the branches.

**Always needs him:** money, accounts, legal sign-off, the switch to the client's real number, and approval of campaigns and pricing.

**Shrinking that to one sitting.** He creates the accounts, sets hard spend caps at each provider, and stores the keys as GitHub Actions secrets. Agents then trigger `workflow_dispatch` runs and read only the results. No agent ever sees a key, which keeps invariant 12 and the `.env*` rule intact.

**Build first:** the adapter fix, a CI live-smoke job, the harness.

## 3. AI-native operation

**What it means.** Agents run a closed loop: observe traces and outcomes, grade them, propose a prompt, tool or configuration change as a pull request, prove it on the offline eval set, canary it in staging, promote it (owner approval for tiers 3 and 4 or anything outward-facing), and roll back automatically when online grades drop.

Incidents follow agent-readable runbooks: symptom, query, safe action, escalation.

**What the repository has:** harm tiers, owner tasks, append-only audit, a decisions ledger, a fail-closed configuration schema (`src/config/business.ts`), a rung ladder capped at rung 1 because no CI runs (`docs/agentic_recipe.md`), and one unexecuted runbook (`docs/runbooks/staging_call.md`).

**What it lacks:** telemetry (pino logs only, no spans); online grading and an operations agent that reads it; prompts and tool descriptions versioned against eval scores; a runtime switch store for the "off by default" functions; incident runbooks. It also lacks **machine-generated status**: `docs/limitations.md` is 702 hand-kept lines, and an AI operator needs "proven at commit X by command Y" generated from CI. Finally, **per-contact memory** must reach the model only as marked data, never disclosed to a caller whose caller ID merely matches (design 5.5).

## 4. The 30 automation functions

All 30 are present and placed in a phase (`docs/superpowers/plans/2026-11-14-automation-functions-plan.md`, sections 2 and 4). None is specified well enough to build. The plan admits as much: "planned, not specified" (line 6). No row gives an exact trigger, the data fields, the legal basis, stop conditions or a proof. The engine rules (lines 133-166) are sound and should become the engine spec unchanged.

| # | State | Refinement |
|---|---|---|
| 1, 26 | K2. Trigger vague | Trigger: a call with no lead captured, or not answered. One text per number per day, stop on reply or STOP. Carrier registration (10DLC or equivalent) appears only in `docs/research/2026-11-12-compliance.md`; it takes days to weeks, so start it now |
| 2, 13, 24 | Merged (fine) | Say who marks a no-show, the offsets per appointment type, and the reply grammar. Cancel by text is tier 3, so it becomes an owner task |
| 3, 9, 20, 28 | Merged; the no-gating rule (105-107) is right | Trigger: job status `complete`. Blocked: job records have no phase (`CONTEXT.md:49-51`); decide that now |
| 4 | Vague | Lead `new`, unbooked after X business hours: one text, then an owner task |
| 5, 11 | Merged | Needs a marketing-consent field the schema lacks; add it to the engine spec |
| 6, 21, 30 | One receptionist | 30 needs the carrier's conditional forwarding (Q-13) proven on a real line |
| 7, 29 | Merged | Seasons and services as configuration; a preview with count and cost |
| 8, 27 | Merged | Day 2, 5 and 10 from the `quoted` timestamp. Needs quotes recorded in the system |
| 10 | Screen built | The owner alert is the most valuable missing piece; move it into the first live slice |
| 12 | **Merged away** into 8 and 27 | A distinct equivalent exists: a product-hold expiry follow-up (`request_product_hold` exists) |
| 14 | **Partly wrong** | Cancel is tier 3, an owner task only (design 111). The "offer to move first" can only capture a reschedule request, and the spec must say so |
| 15, 23, 25 | Placed | Any reward or offer is tier 4. A job anniversary instead of birthdays (23) is right |
| 16 | Split over three phases | Texts need a text transport into the same kernel (rule 10), which is K2 work; state it |
| 17, 19 | Wave 3; built | 19 is proven only with a scripted model |
| 18 | Placed | Blocked on job records; specify which job events may be sent (Q-30) |
| 22 | Nearest equivalent | Better: a maintenance reminder per service (deck sealing, gutters) on a configured interval |

**Missing from the plan.** "Invoice reminders" is in the design's phase 4 list (design line 291). The automation plan says phase 4 "grows from five functions" (line 38) but never places that fifth one. Restore it in 4a, with no payment taken by voice.

**Provable without the owner:** every function's logic (triggers, waits, quiet hours, stop words, idempotency, caps, dry-run lists per rule 12), against a fake messaging adapter with model-played recipients. Those needing job records (3, 9, 20, 28, 15, 18, 22, 23) become provable once agents build job records. Real delivery always needs his account and approved templates.

## 5. What else is needed, and is it cutting edge

**Not planned anywhere:** carrier registration for texting; telemetry and online grading; hosting and secret storage; daily provider spend caps; a model-deprecation watch (the temperature break is this class of failure); a support path for the client; a client-meeting script that fills `config/business/` directly.

**Verified by search** (mostly vendor or secondary sources, so the specifics are provisional):
- **Turn-taking.** Stacks fuse acoustic voice detection with a semantic end-of-turn model, and count false interruptions separately from backchannels ([Deepgram](https://deepgram.com/blog/turn-detection-voice-agents-silence-vad-semantic-models), [AAIF](https://aaif.io/blog/where-voice-agents-fail-in-production-part-1-latency-turns-and-interruptions)). **Behind:** ADR 0001 names no turn model. **Upgrade:** make a semantic turn detector and false-interruption recovery pass criteria.
- **Speech-to-speech.** Current realtime models have function calling, and one has native SIP; Gemini Live needs a bridge ([Retell](https://www.retellai.com/blog/best-speech-to-speech-ai-apis-phone-calls)). The ADR's reason for the cascade (text must be checked before it is spoken) still holds. **Upgrade:** keep the cascade, but run the speech-to-speech arm in the automated bake-off.
- **Model calling.** Sampling parameters return 400 on newer models, and thinking is now adaptive with an effort setting ([migration guide](https://platform.claude.com/docs/en/about-claude/models/migration-guide)). **Behind:** `dialogue_loop.ts:18`. **Upgrade:** drop sampling parameters; set thinking and effort explicitly and size `max_tokens` for them; handle refusal and length stops; use strict tool schemas; choose the model by measured time to first token. Prompt caching is already used (`anthropic.ts:94-102`).
- **Evaluation.** Validation-gated user simulators with acoustic perturbation ([EVA-Bench, arXiv 2605.13841](https://arxiv.org/html/2605.13841)). Guides warn that simulated callers are too cooperative, that you should grade system outcomes rather than the agent's words, and that the judge should be checked against humans ([Famulor](https://www.famulor.io/en/blog/how-to-test-and-evaluate-an-ai-voice-agent-in-2026)). **Behind:** none of this exists yet.
- **Observability.** The OpenTelemetry GenAI conventions are the emerging standard, still in development, and content capture is opt-in ([Rubinlake](https://rubinlake.com/en/technology-radar/developer-ai-and-delivery/opentelemetry-genai-observability)). **Upgrade:** spans with `gen_ai.*` attributes, no transcript content, version pinned.
- **Owner agent.** Hermes Agent is MIT-licensed, with a messaging gateway, Markdown memory, self-written skills and cron ([docs](https://hermes-agent.nousresearch.com/docs)). **Upgrade:** expose the owner registry as an MCP server that enforces tiers itself, so any runtime can plug in without holding authority. Treat its self-written skills as changes that need approval.
- **Texting.** Registration binds small senders too, and unregistered traffic is blocked ([Conduit](https://www.conduit.ai/blog/a2p-10dlc-registration-step-by-step-for-2026)). One source claims a new FCC one-to-one consent rule, which conflicts with my recollection that a court vacated it. Counsel decides.

**Recalled, not verified:** an FCC ruling treats AI voices as "artificial" under the TCPA (supporting "texts before calls"); PostgreSQL job queues (graphile-worker, pg-boss) would replace hand-built lease logic; pass^k comes from tool-agent benchmarks.

**Tooling is current** (Node 26, TypeScript 7, Vitest 5; `package.json`).
## 6. How to go forward

**The four absent branches.** Set a limit: 2026-11-18. Rebuild the model-edge fix (CORE-1, CORE-2, CORE-9) here now regardless, test first. It is about ten lines and blocks everything real; when the approved branch arrives, take its version in the merge. If 13c, 15 and r3 have not arrived by the deadline, rebuild them from their reviews and rulings (D-024, D-027, D-030). Ask Bobby for one standing word: every task branch is pushed at the end of every session.

**The order.** It is wrong in one place. The real-model baseline and the voice spike belong before waves 3 and 4, as goal 2 and the proof-first revision said; waves 3 and 4 should then be sized by what is measured. Evaluation (wave 5) should come first, not last. The rest is right, except that the missed-call text-back and the emergency alert should join the first live slice.

The next ten steps:

1. **Model-edge fix.** Done when sampling is removed, thinking and effort are set, stop reasons are handled, the pool has an error listener, and a contract test pins the request body. *Now.*
2. **One-page setup checklist for Bobby:** billing, the key as a CI secret with a spend cap, the voice account and number, messaging with registration started, hosting, and the client agenda. *Now*; executing it needs him.
3. **Simulated-caller harness** (personas, two-layer graders, pass^k, a report). Done when it is green with scripted stand-ins for all three roles and refuses to run live without a provider. *Now.*
4. **CI live-eval workflow.** Done when the file is reviewed. It runs after billing and the key exist.
5. **Close wave 2,** limited to findings that lose a lead or a caller's words. *Now, or after the deadline.*
6. **Live-model baseline report:** completion, premature success, invented facts, latency. Needs the key.
7. **Automated voice spike,** agent calling agent: p50 and p95 latency, barge-in stop time, digit word errors, and a go or no-go on the cascade. Needs accounts.
8. **Staging with tracing, online grading and alerts.** Needs hosting.
9. **Wave 3** (identity, appointment types) with the client's facts loaded. Done when K-08 holds against spoofed caller ID in staging.
10. **Owner MCP server, approvals inbox and emergency alert; then the engine spec and phase 4a in dry-run.** Done when 4a passes simulation.

## 7. Risks and what to stop

**The five biggest risks:**
1. **Never shipping.** Ceremony grows faster than product, and there are still zero real calls.
2. **Voice reality breaks the protocol.** Phone recognition errors, latency and barge-in may break the read-back, `/spoken` and reply-check flow, and that would be learned only after waves 3 and 4 are built on it.
3. **A single person and a single machine.** Unpushed branches, failed billing, and every gate waiting on one man.
4. **Legal exposure.** Recording, disclosure, texting registration and marketing consent, all in an unknown jurisdiction.
5. **Drift in an AI-run system.** Provider changes (already happened once), judge drift, and caller text reaching an owner agent that has tools (T-17).

**What to stop:** writing plans for waves that cannot start; hand-written truth passes (generate status from CI); marking dozens of decisions "FOR BOBBY TO CHECK" (give him one page of defaults that stand unless he objects); hardening negotiation, retention and wording before real calls; three-role reviews outside authority, money, personal data and emergencies; working on two computers without pushing.
