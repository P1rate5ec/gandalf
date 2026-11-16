# Stage 2 review 1

Checked against the repository read-only (branch `k1/kernel`). Nothing was created, run or changed there.

## Claims checked

- **Model call defects (A, C, D).** Correct. `src/receptionist/dialogue_loop.ts:18` (`TEMPERATURE = 0.3`) and `:99`. `src/adapters/llm/anthropic.ts:105-107` forwards temperature. `src/adapters/reply_judge/anthropic.ts:144-145` sends `max_tokens: 5, temperature: 0`.
- **`eval_live` replays fixture caller scripts, which the design says cannot be the baseline (A, B, C).** Correct. See `src/cli/eval_live.ts:1-18` and design `:271-273`.
- **Design goal 2 puts "a real model ... before any further safety work" (A, B, C).** Correct, design `:54-55`. D-045 (`knowledge/decisions.md:338`) moved the real-model run back to K1 acceptance.
- **Section 5 of the automation plan says "Nineteen distinct builds" (B says the right count is 18).** B is right. The seven merged groups cover 19 functions in 7 builds, and 11 singles remain, so the total is 18 (plan `:189-192`). D repeats the 19 without checking it.
- **"Invoice reminders" was dropped (A only).** Correct and important. Design `:291` lists five phase-4 items, one of them invoice reminders. Plan `:38` says phase 4 "grows from five functions", and the word "invoice" appears nowhere in the plan. This is an unplaced function that nobody else found.
- **"FOR BOBBY TO CHECK" count.** C says 14 and A says "more than twenty". Both hold depending on case: there are 14 upper-case occurrences and 25 if case is ignored.
- **Smaller checks, all confirmed:**
  - `docs/agentic_recipe.md:17,65,87` (C): no triggers, rung 1 ceiling, no scheduler.
  - ADR 0001 `:78-79` (C): a p95 bar of 1.5 s.
  - `src/services/spend_caps.ts`, `src/receptionist/fallback_mode.ts` and `tests/regression/*held_out*` (D) all exist.
  - `src/services/owner/` holds only `negotiation_policy.ts` (B).
  - `limitations.md` is 702 lines, and lines 561, 667, 671, 672 and 675 say what the responses say.
  - The K1 index `:165` puts K-14 in wave 5.
  - `CONTEXT.md:49-51` leaves the phase for job records open.
  - The plan-review-of-a-plan-review file exists (B).
  - The design `:145-147` holds back a sentence that comes before a tool call (B's dead-air point).
- **Minor errors:**
  - D says the decision ledger is 415 lines; it is 446. D says about 25 reviews; there are 21.
  - A says `src/adapters/messaging/` holds only `disabled.ts`; `port.ts` is there too.
  - B says `src/tools/` holds only `public/`; that is true of directories, but `registry.ts` and `types.ts` are there too.

## Response A

**Strengths.** It is the most precise. Almost every line citation I checked is right. It is the only response that found the missing invoice reminders. Its per-function table is concrete and correct about tiers: 14 is tier 3, so it can only capture a reschedule request, and 12 gets a distinct product-hold trigger. Its way to get the owner out of testing keeps invariant 12: keys go in as CI secrets, and agents trigger `workflow_dispatch` and see only the results. It also names a model-deprecation watch, machine-generated status and texting registration lead time as unplanned work.

**Weaknesses.** It says to "rebuild the model-edge fix here now regardless". `RESUME-PROMPT.md` marks the model adapters "Not safe" on this computer, and `r1-model-edge` is already APPROVED and only waiting to merge. Rebuilding it creates a merge collision for about ten lines that are already reviewed. It also does not note that `r1` does not cover the thinking and `max_tokens` issues (RESUME, "Carried from the first computer's plan").

## Response B

**Strengths.** It caught the 19-versus-18 arithmetic error. It points out the dead air before tool calls that spec K-03 causes, and offers a code-owned filler as the fix. It suggests a structured agreement claim as a cheaper alternative to the judge call. It proposes a business-onboarding agent, which is a strong unplanned item. It warns against tuning prompts to the grader (keep a held-out set), and its handling of the branches (ask once, ask for a `git bundle`, set a deadline) is sensible.

**Weaknesses.** It cites fewer files and lines. Discarding r3's third round goes beyond what the evidence supports. Its owner-agent and "lethal trifecta" material overlaps with the other responses.

## Response C

**Strengths.**
- It is well cited. The recipe lines, ADR bar, metrics file and prompt constants all check out.
- It is the only response to see that the owner's request collides with invariants 8 and 12, and it proposes a bounded, written sandbox grant.
- A local CI stand-in is a practical answer to the billing block.
- A fictional demo business kept out of `config/business/` is useful.
- It lists cross-cutting engine gaps: a frequency cap across functions, STOP and HELP keywords as inbound events, delivery receipts.
- A 30-entry registry with a counting test is the right way to make "all 30 present" checkable.

**Weaknesses.**
- It proposes closing wave 2 with 13c and 15 left as "known limits". D-022 forbids that, and 13c's open review lists "four ways left to lose a caller's words", which breaks invariant 7.
- Its plan to rebuild `r1` here has the same collision problem as A.
- "Adopt the addendum's 0.8 s median" was not verified.

## Response D

**Strengths.** It is the most consistent with the repository's own constraints. It says to rebuild nothing now because the files collide, and to rebuild from the review findings rather than from a rejected branch. Its insistence on state-based grading and making every fixture assert database state is sound. Calibrating a judge against a golden set is good. Its file-existence claims are correct.

**Weaknesses.**
- It offers the least new insight.
- The automation section is thin: it gives few refinements and does not check the count of builds.
- Two small counts are wrong.
- It proposes dropping 12, 22 and 23 from the active list. RESUME says none is "dropped or merged away without Bobby's word", so D should have framed this as a question for him.

## (a) Where all four agree

- The authority design and the code-only commit path are the strongest part.
- No real model, no audio and no deployment exist.
- The evaluation that matters (a caller played by a real model, with graders) is unbuilt.
- All 30 functions are placed but none is specified; the engine rules in section 3 are sound.
- Function logic can be proven without the owner using the manual clock and the disabled sender.
- Governance and documents outweigh the product.
- The real-model run should come before waves 3 to 5.
- Keep the cascade voice design, but measure it in the bake-off.
- Telemetry should follow OpenTelemetry's GenAI conventions.
- The owner agent should sit behind a tiered tool server.

## (b) Where they disagree

- **The absent branches.**
  - A rebuilds the model edge now.
  - C rebuilds `r1` and the caps work after a deadline, and skips 13c and 15.
  - B asks first, then rebuilds 13c and 15.
  - D waits and rebuilds nothing now.

  The evidence supports D and B. RESUME lists the model adapters as unsafe to touch here, and `r1` is approved and waiting to merge. The caller harness can be built now in new files that collide with nothing, so a rebuild buys little.
- **How far to move the order.** A and C move evaluation to the very front. B and D put measurement right after wave 2. Both readings fit design goal 2. D's is closer to D-045.
- **Count of distinct builds.** B (18) is right.
- **FOR BOBBY TO CHECK.** The two counts differ only in whether case is ignored.

## (c) Errors or omissions shared by all four

- **D-045 is the owner's own ruling.** Every response recommends reversing or bending the order set by D-045. None says plainly that D-045 is Bobby's ruling from the same day ("let's go with the other computer's wave 3 to 5 first"), so changing it needs his explicit word; D-049 did not lift it. The council should put it to him as a proposal, not adopt it.
- **The freezes already exist.** Several responses (A, C, D) say to stop adding phrase lists and to stop retention hardening. RESUME already freezes both ("no new wording filters or phrase lists until a real-model run ... no more retention or deletion work before a first real call"). None of them noticed.
- **`r1` is not the whole fix.** Only A and D come close to noting that `r1-model-edge` does not cover thinking, `max_tokens` or strict tools. That work needs its own task whether or not the branch arrives.

FINAL RANKING:
1. Response A
2. Response C
3. Response B
4. Response D
