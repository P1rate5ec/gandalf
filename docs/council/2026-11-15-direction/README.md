# Council of 2026-11-15: how to go forward (the chairman's final answer)

Bobby asked for this on 2026-11-15 (his words are in `question.md` and in D-049). This file is
stage 3, the chairman's synthesis. It is the direction the project follows from here (D-050).

## How the council was run

The three stages of Karpathy's `llm-council`, read from its repository (`README.md`,
`backend/council.py`): the same question to every member; each member then ranks the anonymised
answers, ending with a "FINAL RANKING:" list; the ranks are averaged; a chairman writes the final
answer from all of it. The ranking prompt is the repository's own, word for word.

**What differs from the repository, and what it costs.** The application itself sends questions to
several vendors' models through an outside routing service. That needs a key only Bobby can
create, and it would send this repository to those vendors. This council therefore ran on four
Claude models (opus, sonnet, haiku, fable), with the coordinating session (fable) as chairman.
Each member could read the repository and search the web with generic terms; the reviewers could
check claims against the code. Four models from one vendor share blind spots, so this is a weaker
council than a cross-vendor one. If Bobby creates a routing key and says the contents may go
there, the same question can be re-run across vendors.

| Response | Member's model | Ranks given by the four reviewers | Average rank |
|---|---|---|---|
| C | fable | 2, 2, 1, 1 | **1.50** |
| A | opus | 1, 1, 3, 2 | 1.75 |
| B | sonnet | 3, 3, 2, 3 | 2.75 |
| D | haiku | 4, 4, 4, 4 | 4.00 |

The first opinions are `stage1_response_A.md` to `_D.md`; the reviews are `stage2_review_1.md` to
`_4.md` (reviewers 1 to 4 ran on opus, sonnet, haiku and fable).

## What all four agree on (and the reviewers verified)

1. **The authority design is the strongest thing here and is not to be reopened**: harm tiers,
   read-backs spoken by code, agreement established by the server, no commit tool for the model,
   confirm and commit in one transaction, money decided in one place.
2. **The product has never met reality.** No real model call, no audio, no deployment. About
   27,000 lines of source and 50,000 of tests describe a scripted model.
3. **The one request the product depends on would fail today.** `dialogue_loop.ts:18,99` and
   `adapters/llm/anthropic.ts:105-107` send `temperature`; the reply judge sends `temperature: 0`
   and `max_tokens: 5` (`adapters/reply_judge/anthropic.ts:144-145`). The approved fix for the
   first is on a branch that exists only on the other computer, and that fix does not cover the
   thinking budget, the replay of thinking blocks or strict tool definitions.
4. **The evaluation that matters does not exist.** `src/cli/eval_live.ts` replays fixed caller
   lines, which the design itself says cannot be the baseline (design 271-273). What is missing: a
   caller played by a model, graded first by code on the database end state and then by a
   calibrated judge, over repeated runs.
5. **All 30 automation functions are placed in a phase; none is specified well enough to build.**
   The engine's twelve shared rules are sound.
6. **Process and documents now outweigh the product.**
7. **Getting Bobby out of testing needs one sitting from him**, not continuous attention: accounts
   and spend-capped keys that no agent reads, and a written, bounded grant.

## Where they disagreed, and what the chairman decides

**1. The order of work.** Three members said the order is wrong (the real model and the first
voice call come last); one said it is right with the measurement moved up. The reviewers found the
evidence on the side of the three, and found something none of the members said: Bobby's own
words in D-045 put waves 3 to 5 first, while the deferral of the real-model run and the voice
spike was recorded as a reading, not his decision.
**Decision:** the evaluation harness is built now; the first real-model run happens as soon as
the model edge is fixed and a key exists, not at K1 acceptance; the voice spike follows it; waves
3 and 4 are then cut to what the measurements show is needed. Wave 3 still lands before any real
customer. This changes D-045's order under Bobby's later instruction that the council decides how
to go forward (D-049); it is marked for him to strike if he disagrees.

**2. The four branches on the other computer.** One member would rebuild the model-edge fix here
at once; one would rebuild it after a limit and close wave 2 with the outage and end-of-call work
left as known limits; one would ask once, then rebuild after a limit; one would wait. The
reviewers sided with a limit and against rebuilding now: that branch is approved, the files
collide, and the fix has no use before a key exists.
**Decision:** ask Bobby once more with the exact commands. Until 2026-11-18, work here only in new
files that cannot collide. If the branches are not on the remote by then, rebuild here, test
first, in this order: the model edge (small), the caps and boundary work, the outage path from
its review, the end of call. Wave 2 is not closed by declaring its open items "known limits":
the outage review lists four ways to lose a caller's words, which is invariant 7.

**3. Functions 12, 22 and 23.** One member would drop them until Bobby confirms; two refined them.
**Decision:** none is dropped (D-045 item 5). They are refined, for him to check: 12 becomes a
follow-up when a product hold is about to lapse; 22 becomes a check-in after completion plus a
yearly maintenance reminder per service; 23 becomes a job-anniversary message with no offer.

**4. Replacing the reply judge with a claim the model emits.** One member proposed it to save a
model call. A reviewer pointed out it moves towards the model asserting consent (invariant 3).
**Decision:** not adopted. Its latency cost is measured in the first real-model run first.

## The audit, in short

**Sound:** the authority design; the seams (text brain behind HTTP, vendors behind adapters, a
scripted model and a manual clock so everything runs with no account); the honest record.
**Weakest:** the model call that would be refused; no evaluation harness; a voice product with no
voice; no owner side, no outbound channel, no automation; work stranded on one disk.
**Over-built for this stage:** retention and purge machinery, outage-spool edge cases, wording
guards, a 1,214-line plan for a wave that cannot start, 702 lines of limitations prose.
**Errors found in existing documents:** the automation plan says "nineteen distinct builds"; by
its own merge list the count is 18. The design's phase 4 lists "invoice reminders"; the automation
plan never places it. Both are corrected in the registry work below.

## The 30 automation functions

All 30 numbers are present and placed. To make that checkable rather than asserted, the plan
becomes a typed registry of 30 entries with a test that counts them, each entry carrying: the
owning build and phase, its trigger as a condition on data, the fields it needs, the consent
record it checks, its stop conditions, its cap, its dry-run output, its switch (off by default)
and the scenario that proves it. Refinements the council agreed or the reviewers verified:

- Twelve functions depend on a **job record** and a "mark complete" action that have no schema
  and no decided phase. That is the first thing to specify.
- **10** (emergency alert): the alert to the owner must not wait for the owner agent; it joins the
  first live slice as a text to a configured number, with retries and escalation.
- **14**: cancelling is tier 3, so the function can only capture a request to move the visit.
- **16**: split over three phases with nobody owning "done"; it gets one owner and one proof per
  channel.
- **1, 26**: one text per number per day, stop on reply or STOP; sender registration with the
  carriers is unplanned and takes days to weeks.
- **5, 7, 11, 25, 29** (campaigns): stay last and off; they need a marketing kind of consent
  record (a `consent_records` table exists with `sms` and `email` only) and counsel's answer.
- **Across all of them**: a per-contact frequency cap across functions, STOP and HELP as inbound
  events, delivery receipts, a sender-identification rule, an outcome measure.
- **Invoice reminders** is restored as a placed item (phase 4a, no payment taken by voice).

Every function's logic can be proven without Bobby, in simulation, with the manual clock and the
disabled sender. Real delivery, templates, the legal basis and the review link need him.

## Is it current? What the research changed

Verified by the members' web searches (mostly vendor and practitioner pages, so second-hand):

- **Voice architecture.** A cascade behind a text seam is still current practice for auditable,
  tool-heavy agents, and the reason for it here (text is checked before it is spoken) holds.
  Nothing is built. Add: a semantic end-of-turn model over voice activity detection, false
  interruptions counted, dictation of numbers and addresses as explicit test cases, and a
  speech-to-speech arm in the bake-off so the choice is measured, not assumed. Tighten the latency
  bar towards the addendum's 0.8 s median. A sentence held back before a tool call means dead air
  on a phone: allow a short filler line owned by code.
- **Calling the model.** Behind. No sampling parameters; thinking and effort set on purpose with
  `max_tokens` sized for them; every stop reason handled, refusal included; strict tool schemas;
  a small fast model for the judge; a model-deprecation watch. To be checked against the current
  API reference when that work is briefed.
- **Evaluation.** Behind by a generation; this is the first build.
- **Operations.** Nothing. Traces following OpenTelemetry's generative-AI conventions (still in
  development; pin the version, capture no transcript content), a score per call, alerts, one
  kill switch that drops to the code-spoken fallback.
- **The owner's agent.** Do not write a runtime. Expose the owner registry as a tool server (MCP)
  that enforces tiers itself, with an approvals inbox; any runtime, Hermes Agent included, sits on
  top without holding authority; caller text reaches it only as marked data; skills it writes for
  itself are changes that need approval.
- **Tooling.** Current. Dependency upgrades are not where the edge is; voice and evaluation are.

**Nobody had planned:** carrier registration for texting; a fictional demo business to test
against; an agent that interviews the client and fills `config/business/` with sources for his
approval; a local stand-in for CI; machine-generated status in place of hand-written truth passes;
a runtime kill switch; backups and a restore drill; a second test number so a robot caller can
phone the receptionist; spend caps and a price for the evaluation loop.

## The order of work from here

| # | Step | Done means | Now, here? |
|---|---|---|---|
| 1 | One page for Bobby: the one sitting (below) | recorded answers | written now; doing it is his |
| 2 | Simulated-caller evaluation harness, text mode, with a fictional demo business | personas and goals; a caller-model port and a judge port, each with a scripted stand-in; code checks on the database end state first; repeated runs reported as rates; exits "blocked" when asked to run live with no provider; in the gate | yes |
| 3 | Automation registry and engine specification | 30 entries, a counting test, each function's trigger, data, consent, stops, cap and proving scenario; job record specified; the two document errors fixed | yes |
| 4 | Local stand-in for CI and a machine-written record of gate runs | one command runs the workflow's four jobs here and records commit, commands and exit codes | yes |
| 5 | Model edge, including thinking, stop reasons and strict tools | contract tests pin a request the provider accepts | after the branch arrives or 2026-11-18 |
| 6 | First real-model run through the harness | baseline rates and latency recorded; the bars for later changes set | needs a key |
| 7 | Close wave 2; then wave 3 cut to what a first live call needs | gate green, independent review | needs the branches or the limit |
| 8 | Voice spike with a robot caller and an audio-loop harness | measured latency, barge-in and digit errors; a go or no-go on the cascade | harness code now; runs need accounts |
| 9 | Operations layer: traces, per-call score, kill switch, doctor command, scheduled housekeeping, staging | an induced failure alerts the owner and degrades to callback capture | mostly yes; hosting needs him |
| 10 | Owner tool server and approvals inbox with the emergency alert; then the follow-up engine and phase 4a in dry run; the onboarding agent | Bobby approves a task by text without a terminal; 4a passes simulation | needs steps 5 to 9 |

## What stops

- Detailed plans for waves that cannot start, and reviews of plans nobody has approved.
- Review rounds for document-only changes; hand-written truth passes (status is to be generated).
- Hardening outage, retention, card and wording paths before a real call (the freeze on new
  wording filters and retention work already stands).
- Working on two computers without pushing: every task branch is pushed at the end of every
  session.
- Queuing single decisions for Bobby: they are batched, each with a default that stands unless he
  strikes it.

## The one sitting that takes Bobby out of testing

Nothing below can be done by an agent (invariants 8 and 12), and none of it is lifted by "install
whatever you need". Until it is done, everything stays in simulation.

1. On the other computer, push the four branches (and make a bundle as a backup):
   `git push origin task/outage task/model_edge task/hanging task/caps_boundaries`
2. Settle the GitHub account's Actions billing, or say that the local stand-in is the gate.
3. Create a model key with a hard monthly spend limit, stored where agents can use it without
   reading it (a CI secret, or a secrets manager that injects it into a process).
4. Create a voice account with two test numbers and a messaging account, and start the carrier
   registration for texting.
5. Write a bounded standing grant into `CLAUDE.md` in his own words: agents may run evaluations
   with those keys up to a named monthly amount, and may place calls and texts only between the
   two test numbers. Anything touching a real customer, the client's number, money, legal wording
   or the choice of voice stays his.
6. Rule on the batch of defaults (the "FOR BOBBY TO CHECK" decisions and the wave 3 questions).

## What this council did not do

It ran no code and no gate; its claims about behaviour are read from source. Its research is
second-hand and mostly from vendors; API details are to be verified against the provider's
reference before code is written. It did not price the evaluation or voice-test loop. It did not
ask whether all 30 functions are worth building for one construction client; one member ranked
them by revenue (missed-call text-back, estimate follow-up and reminders first), and that
ranking is used for the order inside phase 4.
