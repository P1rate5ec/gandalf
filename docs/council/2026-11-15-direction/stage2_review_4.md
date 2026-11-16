# Stage 2 review 4

Repository claims were checked read-only at `d0496f5` on `k1/kernel`. "Verified" below means I read the cited file and line.

## Response A

**Does well.** The most densely cited answer, and almost every citation holds. Verified: `dialogue_loop.ts:18,99` and `anthropic.ts:105-107` (temperature is sent); design line 54 (goal 2, "before any further safety work"); design 271-273; index line 165 (K-14 in wave 5); limitations 561, 573, 667, 675; 21 review files; 20 public tools; 27,269 and 50,731 lines; first commit 12 November (195 commits, 81 `docs:` now; A said 194 and 80). Its unique catch is real: the design's phase 4 lists "invoice reminders" (line 291), the automation plan says phase 4 "grows from five functions" (line 38) and never places the fifth. The mechanism for keeping keys away from agents (CI secrets, dispatch runs, results only) is the most concrete of the four. Research is the deepest and separates verified from recalled.

**Does poorly.** "Rebuild the model-edge fix here now regardless" contradicts the record: `RESUME-PROMPT.md:25-27` says not to redo r1 on this computer, lines 93-94 list the model adapters as not safe, and line 76 shows that branch APPROVED and unmerged. It also buys nothing: the fix is useless until a key exists, and the key needs the same owner who can push the branch. "One unexecuted runbook" is wrong (`docs/runbooks/` holds two). The CI-secrets plan rests on a billing account that is currently failing, and A never addresses that agents spending money on a schedule needs a standing approval the project file denies. "The schema lacks a marketing-consent field" is half right: a `consent_records` table exists with kinds `sms` and `email`, but no marketing kind.

## Response B

**Does well.** Accurate, with insights nobody else has. Verified: the "Nineteen distinct builds" count is wrong by the plan's own merge list (seven groups cover 19 functions, 11 singles remain, so 18). Verified: K-03 says a sentence before a tool call "is not emitted" (design line 316), and the design asserts "no noticeable delay" unmeasured, so the dead-air point is a real product risk. Verified: the only kill switch is the development-time `~/.claude/PAUSE` (`agentic_recipe.md:30,50`); both adapters open with "NEVER RUN AGAINST THE REAL PROVIDER"; `src/services/owner/` holds one file; the second plan review exists. The onboarding agent that fills `config/business/` is the best new feature idea. The branch advice (ask once with the exact command, limit of one session, rebuild from frozen tests) is proportionate.

**Does poorly.** Fewer line citations. Section 4 claims every row was checked but gives no finding for 4, 6, 17, 19, 21 or 30. It says nothing about r1 specifically, though it is the approved branch that blocks the first model call. The proposal to replace the reply judge with a model-emitted "agreement claim" moves toward the model asserting consent, against invariant 3, and is offered without measurement. "`src/tools/` holds only `public/`" is loose (three files sit beside it).

## Response C

**Does well.** The best fit to the owner's actual goal. It alone states the governing conflict: invariant 8 says "There is no standing approval in this file", so "owner out of testing" is impossible until he writes a bounded grant (keys usable but unread, a monthly cap, calls only between two test numbers). Everything else in sections 2 and 6 follows from that. Every spot-check held: `agentic_recipe.md:17,65,87`; ADR lines 78-79 (1.5 s p95) and line 149 (0.8 s median); limitations 203, 667, 671, 672; reply judge `max_tokens: 5` and `temperature: 0` at 144-145; exactly 14 upper-case "FOR BOBBY TO CHECK"; a ten-line `business.yaml`. Its table covers all 30 numbers, adds the cross-cutting engine gaps (per-contact frequency cap, stop and help as inbound events, delivery receipts), and proposes a registry of 30 entries with a counting test, which is the only answer that makes "all 30 present" mechanically checkable. The demo business, the local CI stand-in and the structured state ledger are all buildable today and remove the owner from work he is currently blocking.

**Does poorly.** "Do not rebuild 13c or 15: record their open items as known limits and close wave 2" is too easy: line 75 of the resume prompt says 13c has four ways left to lose a caller's words, which is invariant 7. That is acceptable only with a hard block on real callers, which C implies but does not state. Mutation testing in the gate is gold-plating at this stage. The research section lists sources in a block, so individual claims are harder to trace than in A.

## Response D

**Does well.** Sober, and the most consistent with the repository's standing instructions on the branches. "Deterministic graders first", "task success from system state" and the golden-set calibration are correct priorities. Verified: `tests/regression/*held_out*` exists; `spend_caps.ts`, `fallback_mode.ts`, `database_roles.md` exist; resume lines 105-109 and 114-121 say what D reports.

**Does poorly.** It is the only answer that misses the evaluation flaw the other three caught: it proposes "one live run over the 65 fixtures" as the measurement that "decides how much of the kernel stands", while the design (271-273) says those fixed-order scripts "cannot be the real-model baseline". Several refinements are redundant or wrong: the row for 17 already says "K1 wave 3 (types), K2 (live)"; `expectations.ts:148-170` already checks records; a consent record table already exists. Section 4 drops 12, 22 and 23 where the owner asked for refinement. Counts are stale (415 lines, 446 now; "roughly 25" reviews, 21). Its first four steps all wait on the owner, so it gives agents little to do today, and research is the thinnest.

## (a) Agreement

- The authority design is the strongest asset and should not be reopened.
- The model request would fail on first contact; no real model, audio or deployment exists.
- All 30 functions are placed and none is specified; the section 3 engine rules are sound.
- A model-played caller with code checks on database state first and a calibrated judge second is the missing machinery.
- The owner should do one provisioning sitting with spend-capped keys no agent reads.
- Process and document weight exceeds the product; the owner agent should be an existing runtime behind a tool server with an approvals inbox.
- Engine logic for every function can be proven in simulation with the manual clock and the disabled sender.

## (b) Disagreement

- **Order of work.** A, B and C say it is wrong; D says right overall. The evidence supports A, B and C, and more strongly than they argue: `knowledge/decisions.md:364-368` records that deferring the real-model run and voice spike is "a reading, not his decision". Bobby's own words (D-045) only put waves 3 to 5 first.
- **Absent branches.** A rebuilds r1 now; C after a limit; B rebuilds 13c and 15 after a limit; D waits. The evidence supports a limit (B, C) and is against A: r1 is approved, the adapters are listed as not safe here, and the fix has no use before a key exists.
- **Is `eval:live` on fixtures a baseline?** D yes; A, B, C no. The design sides with A, B and C.
- **Vague functions 12, 22, 23.** D drops them; A and C refine them (a product-hold expiry follow-up; `request_product_hold.ts` exists). Refinement is what was asked.
- **"FOR BOBBY TO CHECK".** A says more than twenty, C says 14. Both are right: 14 upper-case, 25 counting lower-case.

## (c) Shared errors and omissions

- None says that the real-model deferral is an agent's reading, so moving it forward does not override the owner.
- None notes that `consent_records` already exists and needs only a marketing kind and a per-send check.
- None prices the evaluation and voice-test loop, though each asks the owner for a spend cap.
- None weighs that "cutting edge" and "installs allowed" (D-049) lift no invariant except C, and none proposes how a council decision becomes an owner-approved change to `CLAUDE.md`.
- None questions whether all 30 functions are worth building for one construction client; only B ranks them by revenue.

FINAL RANKING:
1. Response C
2. Response A
3. Response B
4. Response D
