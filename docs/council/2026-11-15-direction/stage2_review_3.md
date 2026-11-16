# Review 3: evaluation of Responses A to D

## Verified claims (read-only checks in the repository)

- `src/receptionist/dialogue_loop.ts:18,99` sends `TEMPERATURE = 0.3`; `src/adapters/llm/anthropic.ts:105-107` forwards it; `src/adapters/reply_judge/anthropic.ts:144-145` sends `max_tokens: 5` and `temperature: 0`. Confirmed by A, C and D. B's claim that the judge budget is a problem also holds.
- `knowledge/decisions.md` has 14 lines containing "FOR BOBBY TO CHECK". C is right (14). A's "more than twenty" is wrong.
- `config/business/business.yaml` is 10 lines, all comments. C is right.
- `docs/limitations.md` is 702 lines. A, C and D are right.
- `src/services/owner/` holds only `negotiation_policy.ts`. B is right. `src/tools/` holds `public/` plus three files, so B's "only public/" is slightly loose.
- `src/adapters/messaging/` holds `disabled.ts` and `port.ts`. A says "only disabled.ts", a small error.
- `src/cli/eval_live.ts` header replays fixed caller scripts against a real model. Confirmed by A, B and C.
- Automation plan section 5 says "Nineteen distinct builds". Its own seven merge groups cover 19 functions, and 11 singles remain (4, 10, 14, 15, 16, 17, 18, 19, 22, 23, 25), so the count is 18. B is right; the plan's count is wrong.
- Invoice reminders appear in the design (`docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md:291`) and nowhere in the automation plan. A is right.
- Job records phase is left open in `CONTEXT.md:49-51`. A, B, C and D are right.
- The plan's own header says "planned, not specified" (line 6). All four agree.
- The ADR 0001 voice bar of 1.5 s p95 is at `docs/decisions/0001-voice-stack.md:78`. C's view that it is loose is a judgment; the ADR itself says it should be tested.

## (a) Points of agreement

- The authority design (no model commit tool, code-spoken read-backs, integer money) is the strongest part.
- No real model call, no audio path, no deployment, no owner-side tools. Evaluation is scripted only.
- The model edge defect (temperature, judge token budget, thinking handling) would fail on first live contact.
- The 30 functions are all placed but none is specified to build. Engine rules in section 3 of the plan are sound.
- Four task branches are unpushed; CI has never run; the governance and document load is heavy.
- Simulated callers are too cooperative, so graders must check database state, not transcripts.
- Owner agent should sit behind a tool server or registry with tiered approvals, not be built as a runtime.

## (b) Disagreements and which side the evidence supports

1. **Order of work.** B, C and D say the real-model run must move forward, before waves 3 to 5. A says the same. The design's goal 2 and D-045 are in conflict, and the evidence supports moving the real-model baseline earlier. All four lean this way; B and C are most precise about it.
2. **The four absent branches.** A says rebuild the model-edge fix now and set a limit of 2026-11-18. B and C say set a limit and rebuild narrowly. D says wait for the push. Given the owner's stated push and the blocking nature of the model-edge fix, A's split (rebuild only the small model-edge fix, take the approved branch's version later) is the most practical. D's "wait" has no fallback.
3. **Owner's instruction versus CLAUDE.md invariant 8.** Only C identifies the collision: invariant 8 says there is no standing approval, so every real-model run currently needs his word. The owner's "do whatever you need" instruction is a permission, but C is correct that it does not lift invariant 8 or 12 by itself. This is the most important insight in the set.
4. **Count of 19 builds.** B is right that the arithmetic gives 18. No other response checked it.
5. **Owner agent.** B and C both propose an MCP tool registry and approvals inbox first. A says the same with a tier-enforcing MCP server. D says a tiered registry. These agree in substance.
6. **Automation detail.** A gives the most specific per-row refinements, including the missing consent field and the carrier registration timing. B gives the most thorough shared-rule and stop-condition critique. C adds a registry-of-30 with a counting test. D is shorter and more conservative (drop 12, 22, 23 until confirmed).

## (c) Errors or omissions shared by all four

- None of the four gives the owner a concrete cost estimate for the sandbox model run, and none checks the per-call judge cost under the spend cap.
- All four say the 1.5 s bar or latency targets are unmeasured but none proposes a fixed measurement protocol for the first run beyond ADR 0001's existing metrics.
- All four lean on "recalled" regulatory points (FCC ruling, carrier registration) without a checked source. They label them, which is correct, but none resolves the question for counsel.
- None checked the claim that the ADR 0001 bake-off already lists metrics (B says it does; that is true at ADR lines 72-78), so the "build from scratch" language in several responses is slightly overstated.

## Individual evaluations

**Response A.** Strong, specific automation table with consent, data and blocking dependencies; the missing invoice-reminder finding is verified and useful. Concrete ten-step plan with "done" and "now" tags. Errors: "more than twenty" FOR BOBBY decisions (actual 14), "only disabled.ts" in messaging, and the 1.5 s bar treatment is a little over-stated. Good cutting-edge section with sources.

**Response B.** Best at checking the plan's own arithmetic (18, not 19) and at naming the absent owner-side code precisely. Its onboarding-agent idea (fill `config/business/` from the owner's website and documents, with diff approval) is the highest-leverage unplanned item in the set. Clear ten steps with done criteria. Weaker on the invariant-8 conflict and on the exact 30-function table than A.

**Response C.** Most accurate on the checkable repository facts (14 decisions, 10-line business file, 702-line limitations, eval_live header). Identifies the collision between the owner's permission and invariant 8, and proposes a bounded written standing grant in CLAUDE.md. Sharp order-of-work critique and a useful "machine-readable state" recommendation. Automation table is thinner than A's, and the registry-of-30 test idea is good but briefly stated.

**Response D.** Accurate and honest about what it recalls versus verifies; the two-defect fix and the golden set are well scoped. Ten steps are concrete and mostly checkable from the repository. Weakest on the automation specification and on cutting-edge comparison depth, and it defers the branch question to "wait" without a fallback.

FINAL RANKING:
1. Response C
2. Response B
3. Response A
4. Response D
