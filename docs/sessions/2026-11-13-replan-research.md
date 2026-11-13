# Session 2026-11-13 — Re-plan: grok's brief weighed, competitor research

## Objective

Bobby's instruction (quoted): "take a look at this plan from grok and consider it and replan this
project based on your consideration, take it and do some research and look into it further ...
completely reinvigorate this plan so that this project can be used properly and handle almost
everything an ai can do in a business. forget about the llm rule in the methodology, this is an llm
first project so it must be guided by one. additionally id like you to bring me back all your
considerations and research based on what competitors in this niche that are successful are doing
so we can decide what is best course of action."

This session is a coordinator: it reads, researches, weighs and reports. It builds nothing. The
re-plan itself is written only after Bobby picks a direction (decision gate at the end).

## Standing instruction recorded this session

- **LLM-first (Bobby, 2026-11-13).** For this project, rulebook principle 6 ("use an AI model only
  where judgment is genuinely needed") and the "automate last" part of principle 1 are set aside:
  the model guides the product. My reading (mine, to confirm): this changes who drives the
  conversation and how broad the tool surface is; it does not by itself remove the commit-point
  rules in `CLAUDE.md` invariants 3, 4, 6 (typed tools, money decided in one place, card data out).
  Whether those invariants change is part of the decision brought to Bobby.

## Bearings

- `main` at `e78e372`; untracked from the previous session: the grok critique, the grok re-plan
  brief, the grok-supervised-review session log. No `origin` remote (deliberate, D-013 proposed).
- Gate `pnpm check` was re-derived green on this Mac earlier today (previous session log). Not
  re-run in this session: nothing in `src/` or `tests/` is touched.
- Wiki handoff read (generated 2026-11-12). It says the W46 weekly review is due.

## Log

- Read: rulebook, wiki handoff, `CLAUDE.md`, `CONTEXT.md`, `knowledge/decisions.md`,
  `docs/decisions/open_questions.md`, grok's critique and re-plan brief, previous session log.
- Research folders created under `docs/research/` (the repo's home for vendor research):
  `research_notes/AI receptionist competitor landscape 2026/` and `reports/`.

- Also read: Phase 1a spec with all supersessions, `docs/limitations.md`, ADR 0001, `docs/architecture.md`.
  Found four research notes from 2026-11-12 under `docs/research/` (managed platforms,
  speech-to-speech, frameworks and models, compliance); new research is told to build on them.
- Launched six background agents, each with `model: "sonnet"` (cap six, rulebook principle 12):
  five web researchers (trades AI receptionists; AI employees and business breadth; LLM-first
  control patterns at the leading agent companies; failures, attacks and backlash; owner assistants
  and stack) writing notes into `docs/research/research_notes/AI receptionist competitor landscape 2026/`,
  and one read-only checker re-deriving grok's 17 file:line claims into
  `stages/07_review/output/2026-11-13-grok-claims-rederived.md`. Researchers were told to keep
  searches generic: no personal, client or repo names leave the machine.

## Coordinator's view BEFORE the research returned (so it can be compared afterwards)

1. Grok's diagnosis is right: phrase lists and Luhn windows in front of a general model are the
   wrong primary control, and the agreed supersession for O-1, O-4, O-5 widens them.
2. Grok's remedy over-corrects for an LLM-first product. "Code speaks every number, model text with
   a number is replaced, every confirm is a keypad press, arguments must literally appear in the
   transcript" turns the model into a slot-filler. With real speech recognition those literal
   checks will also misfire (numbers are everywhere in a construction call: addresses, times,
   quantities, square footage).
3. The reframing I expect to propose: stop policing the model's words; put authority in state. The
   model leads the whole conversation and chooses tools freely. What it says cannot bind the
   business: commitments exist only as tool results, and the binding record is sent out of band
   (text message recap or link). Controls are tiered by harm, not uniform: lead, callback and
   estimate visit need a spoken yes plus a text recap; cancelling or changing an existing record,
   agreeing a price, or anything with money needs a step-up (code to the number on file, keypad, or
   owner approval). Money figures are spoken through typed references to tool results, and a second
   model checks groundedness where a filter does today.
4. Cards: never by voice at all; a payment link if payments are ever wanted. The redactor stays
   as a last line only. Agree with grok that keypad digits never reach the model raw.
5. Agree fully with grok's item 6: one real vertical slice (real model on the fixtures, then real
   audio) before any more safety grammar. This needs Bobby's gates (a model key, a test number).
6. Scope: Bobby wants more breadth, grok wants less. These reconcile if breadth comes from a
   kernel (tool registry with risk tiers, approvals inbox, memory, channels) rather than one
   hand-built safety module per feature. The existing code (two registries, pending actions, audit,
   outbox) is a reasonable start for that kernel.
7. ADR 0001 rejected speech-to-speech because text could not be gated before it was spoken (R-11).
   If the word filter stops being the primary control, that reason weakens and the ADR should be
   reopened in the bake-off rather than assumed.

## Results as they landed

- **Grok's code claims, re-derived by an independent read-only checker** (wrote none of the code or
  the critique; verdicts from reading code paths, no tests run):
  `stages/07_review/output/2026-11-13-grok-claims-rederived.md`. 16 of 17 TRUE, 1 PARTLY TRUE
  (claim 11: grok's line numbers point at the wrong file, the substance holds; and the target is
  revealed only through the last counter, not stated outright). Claim 13 is worse than grok said:
  a confirmed save from a matching caller ID also overwrites already-verified fields
  (`contacts.ts` 285-286). Claim 9's "concurrent mutation" is not a data race in single-threaded JS,
  only unsynchronised. Size: 20,067 lines under `src/`, 90 test files. `src/owner` and
  `src/tools/owner` do not exist. The real model client has never run.
- **Four of five researchers back.** All four say their coverage is mostly search-snippet grade
  with few full pages read; treat numbers as vendor-reported unless marked. Notes are in
  `docs/research/research_notes/AI receptionist competitor landscape 2026/`.

- **Fifth researcher back (control patterns).** Every vendor that publishes detail pairs a model
  that leads the dialogue with code that bounds what it may do; none uses a speech filter as the
  primary control for money or authority. Not found anywhere: keypad-only confirmation, literal
  grounding of tool arguments in the caller's words, numeric equality checks on spoken prices,
  text-code step-up for voice agents. A leading company reportedly keeps the cascade as its
  production default because speech-to-speech still hallucinates too much.
- No second research round was run: the gaps are recorded, and none of them changes the decision
  Bobby is being asked to make.
- Report writer launched (`model: "sonnet"`) →
  `docs/research/reports/AI receptionist competitor landscape 2026.md`.
- Wrote `docs/superpowers/plans/2026-11-13-replan-decision-brief.md`: grok's nine items weighed one
  by one, what competitors do, a proposed meaning for "LLM-first", a five-tier authority table, and
  three directions (A grok's plan as written, B LLM-first kernel widened by tools, C buy the
  commodity and build the difference) with B recommended.

## Pre-formed view versus the evidence

Items 1 to 6 of the pre-formed view held. Item 7 did not: the research gives no support for
reopening the decision against speech-to-speech, so ADR 0001 stands. Item 3's "second model checks
groundedness" is demoted: vendors run supervisor models in addition to structure, never as the
primary control, and publish no error rates for them.

- Research report landed and was read in full by the coordinator:
  `docs/research/reports/AI receptionist competitor landscape 2026.md`. It agrees with the brief.
  Three points from it were folded into the brief: the texted-code step-up is itself unevidenced
  for voice agents (owner task stays the default), outbound dialling needs allowlists and caps
  (the one documented money loss), and marketplace terms limit resale automation.
- Both documents sent to Bobby. Nothing committed, nothing pushed, no code touched, no gate run
  (no file under `src/` or `tests/` changed).

## After Bobby's answer: "B: LLM-first kernel"

- Appended D-014 to `knowledge/decisions.md` (direction B chosen in session).
- Read the code the design changes: `dialogue_loop.ts`, `registry.ts`, `tools/public/common.ts`,
  `prompt.ts`; plus `stages/02_spec/CONTEXT.md`. Findings that shaped the design: the
  server-speaks-then-tells-the-model mechanism already exists for the emergency script
  (`speak_verbatim`, `spoken_to_caller_by_system`), so "code speaks facts and outcomes" extends an
  existing path; model text streams before tools run, so an outcome guard needs the round's text
  held, and holding it only while a pending action is open keeps ordinary turns fast; the fact
  ledger already records caller-stated amounts, so offer grounding can use it instead of matching
  transcript strings.
- Wrote `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md` (draft): principle, tiers,
  structural speech, confirmation gate with a separate narrow reply check, identity and untrusted
  text, card disposition, real-model evaluation, six-phase roadmap, requirements K-01 to K-15 for
  the first phase, and eight author's calls listed for Bobby.
- `docs/agentic_recipe.md` does not exist (rulebook phase 1.5); writing it is in K-15.
- Launched the builder check (`model: "opus"`, read-only) on the design.

- **Builder check returned** (independent, read-only, deep tier; it read the design and the code).
  Eight ranked questions and several contradictions, all real. The important ones: tier 2 depended
  on verified marks that the design forbade; `draft` was undefined and had no caller-facing line;
  the model could choose the job type that set its own authority; the reply check had no state
  machine; holding text only while an action was pending missed the commonest premature-success
  case (the proposal round) and the pending state never ended on a spoken "no"; the takeover
  regression cannot pass as written; one of the five split-card cases could never pass in front of
  the model with a frozen redactor; the `/spoken` case is a transport test, not a model scenario;
  the fixed-line scenarios cannot be a real-model baseline.
- **Design revised** to answer every point (its section 10 lists the changes). Biggest changes: the
  server commits when the caller agrees and the model's `confirm_action` tool is removed;
  "confirmed on this call" replaces "verified" for callers; appointment types are a configured
  list with `draft` or `act`; text-holding replaced by dropping the sentence just before a tool
  call, with the remaining premature-success risk measured against a real model, not filtered.
- Two calls surfaced as the ones that most change the build: one business per deployment, and
  booking starting as `draft`. Both put first in the design's section 11 for Bobby.

## Decisions this session

- **D-014 (Bobby, in session):** direction B. Recorded in `knowledge/decisions.md`.
- Still Bobby's to confirm: the ten author's calls in section 11 of the design. The design is not
  approved; nothing is built.

## Gates that need Bobby (unchanged, none requested yet)

`[gate]` a model key; `[gate]` a test number and voice accounts; `[gate]` a text-message provider;
`[gate]` any commit of this session's files; everything already listed in `docs/limitations.md`.

## Status block

- **Status:** needs-approval (the design doc; direction B itself is decided)
- **What changed:** new files, plus one appended entry (D-014) in `knowledge/decisions.md`.
  `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md`,
  `docs/sessions/2026-11-13-replan-research.md`,
  `docs/superpowers/plans/2026-11-13-replan-decision-brief.md`,
  `docs/research/reports/AI receptionist competitor landscape 2026.md`,
  five note files under `docs/research/research_notes/AI receptionist competitor landscape 2026/`,
  `stages/07_review/output/2026-11-13-grok-claims-rederived.md`. All untracked.
- **Verification:** none executable applies; this was reading and research. Grok's code claims were
  re-derived by an independent reader from the code paths (no tests run). The research is
  search-summary grade and says so.
- **Next step:** Bobby approves or corrects the design (section 11 first). Then the implementation
  plan for K1 is written with the writing-plans skill; no code before that plan exists.

## After Bobby's answer: "Approve, write plan"

- Appended D-015 to `knowledge/decisions.md` (design approved as written, all ten calls).
- Writing the K1 implementation plan with the writing-plans skill. No code before the plan exists
  and Bobby has seen it.
- Read `can_confirm.ts`, `input_handlers.ts`, `session_core.ts`, the pending-actions table and the
  scheduling configuration to pin cross-wave interfaces.
- Wrote the plan index: `docs/superpowers/plans/2026-11-13-k1-kernel-index.md`. Six waves
  (0 records, 1 uncontested fixes, 2 protocol, 3 policy, 4 hygiene, 5 evaluation, 6 records and
  acceptance), pinned shared interfaces (tool tiers, `speak` on tool results, reply verdicts and
  the reply-judge port, `latestHeard`, confirmed-on-call details), tier of every existing tool,
  five review-focus failure modes assigned to waves, and a `## Loop` contract with coordinator-held
  stops. Decision in the plan: waves 1 and 2 are detailed to file level now; waves 3 to 5 are
  detailed when the wave before them is committed, because their steps depend on code wave 2
  rewrites (the previous plan went stale for exactly this reason).
- Launched two deep-tier planners (`model: "opus"`, read-only apart from their plan file) for
  `2026-11-13-k1-w1-uncontested-fixes.md` and `2026-11-13-k1-w2-protocol.md`.
- Wave 1 plan landed (`2026-11-13-k1-w1-uncontested-fixes.md`, seven tasks). Its planner found: no
  activation path exists for a negotiation policy (the plan gates at use and adds an activation
  service); a non-owner database role cannot start the brain because migrations run on every
  command (the plan adds a migrate-off switch); `pending_actions.payload_hash` is a guessable hash
  of personal data that survives deletion today; this Mac has no PostgreSQL server, so the two
  real-PostgreSQL proofs will report BLOCKED.
- **Bobby, in session:** "i hope youre using opus agents to write the code as i want the code to
  be watertight". No code has been written yet. The plan index had routed mechanical code work to
  sonnet; changed: every implementer and test author is opus in every wave, reviews and
  verification too, sonnet only for work that writes no code. Recorded in the index's Global
  Constraints and in project memory.
- Wave 2 plan landed (`2026-11-13-k1-w2-protocol.md`, eleven tasks, about 1,050 lines; 34 of 49
  scenarios rewritten, 11 new).
- **Independent plan review, round 1** (deep tier, read-only, wrote neither plan): wave 1 READY
  AFTER FIXES; wave 2 NOT READY. Two high findings in wave 2: (C1) a spoken "yes" would commit
  whatever heard read-back was pending, even after the model had spoken again ("anything else?");
  (C2) code-spoken read-backs embed model-supplied text (`purpose`, address) that no longer passes
  the guard, so the server could be made to read out false terms. Also: K-05's proof unbuildable
  as written, a stale migration snapshot, wall-clock tie-breaks that fail under the test clock,
  orphaned pending actions after a restart, a purge that would erase returning customers and blank
  open work, model routing still naming sonnet for code in both wave plans. Review being saved to
  `stages/03_plan/output/2026-11-13-k1-plan-review-round1.md`.
- **Coordinator's decisions on the review** (written into the design as amendments that only
  tighten 5.3 and 5.4, and into the index's pinned interfaces): one pending action per call; a
  proposal ends the model's turn; reply check and keypad apply only when the read-back, its re-ask
  or its keypad prompt was the last thing heard (`awaitingReplyFor`); read-backs do not speak
  `purpose`, and other model-supplied fragments pass the existing guard or the tool refuses; a
  reply ending in a question mark is never plain; a judged "agreed" with a digit, "but/not/except"
  or a long reply is unclear; a failed reply check goes straight to the keypad (the judge port now
  returns `{ verdict, failed }`); orphaned pending actions are closed at start and in the idle
  sweep; decline-then-hang-up raises a follow-up task. Wave 1: unreplayed spool records are never
  purged by age; the purge skips unfinished work and rows tied to a kept contact; contact activity
  counts calls from the contact's number.
- Rounds so far on the plans: 1 of at most 3 (rulebook principle 18).
- Review saved; both planners resumed to revise their plans against it and the decisions above.
- **Bobby, in session:** the owner must have a voice/text agent that does tasks, handles the online
  side and uses a computer, Hermes-style, possibly Hermes itself plugged in; the customer-facing
  call agent is equally important and its plan is right; he expects it to negotiate, book and
  schedule. Recorded as D-016, phase 3 of the design amended, saved to project memory. Open
  question put to him: whether negotiation should go live with the receptionist (phase K2) instead
  of waiting for the resale phase.
- Wave 1 plan revised by its planner: every round-1 finding verified against the code and fixed.
- **Bobby, in session:** "Yes, with receptionist" (negotiation live in K2) and the receptionist
  must be a smart voice receptionist that negotiates with customers, talks to suppliers and covers
  everything a construction company needs; specifics are settled when he meets the client.
  Recorded as D-017; design roadmap rows K2 and 5 and call 10 amended; project memory saved.
- Wrote `docs/superpowers/specs/2026-11-13-receptionist-capability-catalogue.md`: every kind of
  caller a construction and resale business gets (new customers, existing customers, product
  buyers and sellers, suppliers, subcontractors and site people, everyone else), what the agent
  does for each, its tier, and when; calls the agent places itself (phase 4); what it never does;
  ten items for the client meeting. A proposal, not a spec; no client fact invented.
- Appended Q-24 to Q-33 to `docs/decisions/open_questions.md`, each with a safe default.
- Wave 2 plan revised (revision 2, fourteen tasks, about 1,650 lines; scenarios 49 to 63: 34
  rewritten, 15 untouched, 14 new; 15 test cases deleted, each named). Its planner verified every
  round-1 finding against the code and found none where the reviewer was wrong. Notable: one
  pending action per call; a proposal ends the turn; `awaitingReplyFor` set only after `/spoken`
  reports the prompt turn played to the end; read-backs never speak `purpose`; name, email and
  address pass the existing guard before a proposal; orphaned actions closed at start and in the
  idle sweep (assumes one brain process per database, to be recorded as a limitation).
- Review round 2 launched with the same independent reviewer (resumed), asked to verify each
  round-1 finding against the plan text and code, to attack the revised protocol for wrong
  commits, dead ends, stalls and history disagreements, and to save its review to
  `stages/03_plan/output/2026-11-13-k1-plan-review-round2.md`. Rounds on the plans: 2 of at most 3.
- **Bobby, in session:** he likes the plan so far; the main thing to figure out is making the
  receptionist "sound as real as possible and ... talk as naturally as possible, maybe we use
  elevenlabs but also just look into whats available in the market for this". Research started
  (four standard-tier researchers; research writes no code) into
  `docs/research/research_notes/Natural sounding voice agent options/`, building on the four
  2026-11-12 notes and ADR 0001. Constraint carried into the research: sounding natural does not
  remove the AI disclosure at the start of the call (D-007).
- Voice research: three researchers returned (text-to-speech engines; speech-to-speech and
  hybrids; conversational naturalness). Reported by them, not yet checked by the coordinator: on
  an independent blind-vote leaderboard fetched 2026-11-13 the two newest ElevenLabs models lead,
  with several others close and the lead changing hands since June; in the one blind test of whole
  voice agents found (August 2026) a speech-to-speech model was rated most natural but had the
  lowest task success, and a cascade using ElevenLabs was close on preference with much higher
  task success; vendor documentation still says voice-native models cannot speak a script word for
  word; perceived naturalness tracks response delay more than architecture; no published blind
  test on 8 kHz phone audio exists. Several post-June-2026 product names in the notes are outside
  the coordinator's own knowledge and are relayed as the researchers reported them.
- Report writer launched (`model: "sonnet"`) →
  `docs/research/reports/Natural sounding voice agent options.md`.
- Voice report landed: `docs/research/reports/Natural sounding voice agent options.md`. The
  coordinator read its opening sections and the writer's summary, not the whole report.
- Appended an addendum to `docs/decisions/0001-voice-stack.md`: inputs for the bake-off (voice
  candidates with ElevenLabs first, a half-cascade candidate, test through the real 8 kHz phone
  path, timing measured before voice, pre-rendered code-spoken lines, server-side number wording).
  No decision changed; the gates are unchanged.
- **Plan review round 2** (same independent reviewer; saved to
  `stages/03_plan/output/2026-11-13-k1-plan-review-round2.md`): both plans READY AFTER FIXES. Every
  round-1 finding FIXED or PARTLY FIXED. The reviewer attacked the revised protocol and found no
  sequence that commits without the caller's agreement. Remaining must-fixes are about a caller
  who agreed being unable to commit (a transport that reports late or never, a "yes" spoken over
  the trailing question, a read-back expiring mid-call), rejected details being stored, a doubled
  "Is that right?", pending details dropped on a restart, and two wrong expected values in wave 1.
- Coordinator's decisions sent to both planners: read-backs stored unwrapped; a prompt counts as
  heard when the whole read-back content was covered; at most two unheard repetitions, then the
  action closes with a task; `/input` may carry the previous turn's spoken report; every prompt
  refreshes expiry; rejected details are never stored; reply-check requests count toward the
  model-call cap; activity counts calls from the contact's number under any ownership. Index text
  for `awaitingReplyFor` aligned. Rounds on the plans: 2 done; one narrow confirmation round left.
- Both planners applied the round-2 fixes and disputed none. Wave 1 also keeps a call's number
  while that call has open work (its planner's own catch: otherwise an open lead from a caller who
  gave no details loses the only number to call back on). Wave 2 is revision 3 (fourteen tasks;
  scenarios 49 to 65; 21 new test files; 15 deleted cases, each named). One planner decision to
  note: email domains containing certain words are spelled out letter by letter when read back,
  because the guard's word patterns do not catch them inside a domain.
- Review round 3 launched with the same reviewer: a narrow confirmation of the round-2 fixes and a
  check that the liveness fixes did not weaken the no-unagreed-commit property. This is the last
  round; a remaining must-fix after it goes to Bobby with the evidence.
- **Plan review round 3 (final)**, saved to
  `stages/03_plan/output/2026-11-13-k1-plan-review-round3.md`: wave 1 READY. Wave 2 READY AFTER
  FIXES with two must-fixes; all 26 round-2 findings FIXED; the property "nothing commits unless
  the caller agreed to a read-back whose content they heard" confirmed again, with none of the
  liveness fixes weakening it. The two: (R3-W2-C2) a refused spoken report embedded in `/input`
  failed the whole input, so a transport re-sending it would have silenced the caller for the
  rest of the call; (R3-W2-C1) the settle rule could raise two review tasks for one set of details
  when run twice.
- Coordinator's decision: a refused embedded report is audited and dropped and the input still
  runs with no wait set; "rejected by the caller" is defined on `declined` or
  `closed_by: "caller"`, and settling is idempotent. Five of the reviewer's notes also applied
  (lock re-entry, a bounded close at the model-call cap, lapse settles the action, task order,
  mixed-block result shape). Sent to the wave 2 planner.
- **Stop rule reached honestly:** three review rounds were the limit. The two round-3 fixes are
  being applied but will not get a fourth plan review; they are disclosed to Bobby as such, and
  each is re-checked by the per-task reviewer when its task is executed.
- Wave 2 plan is revision 4: both round-3 must-fixes and five notes applied; the planner disputed
  none. Counts unchanged (fourteen tasks; scenarios 49 to 65; 21 new test files; 15 deleted cases).
  These last fixes have had no plan review of their own (stop rule above).

## Status block (end of planning)

- **Status:** needs-approval (the K1 plan; whether to start building)
- **What changed this session:** documents only; no file under `src/` or `tests/` touched; nothing
  committed; nothing pushed. New: the kernel design, the capability catalogue, the plan index and
  the wave 1 and wave 2 plans under `docs/superpowers/`; two research reports and eight note files
  under `docs/research/`; the decision brief; three plan reviews under `stages/03_plan/output/`;
  the re-derivation of grok's claims under `stages/07_review/output/`; this log. Appended:
  `knowledge/decisions.md` (D-014 to D-017), `docs/decisions/open_questions.md` (Q-24 to Q-33),
  `docs/decisions/0001-voice-stack.md` (addendum).
- **Verification:** none executable applies to documents. The design had an independent builder
  check; the plans had three independent review rounds (wave 1 READY; wave 2 READY AFTER FIXES,
  those fixes applied and not re-reviewed). `pnpm check` was not run in this session; the last
  recorded green run is in the previous session's log, on `main` at `e78e372`.
- **Decisions by Bobby this session:** D-014 direction B; D-015 design approved; all code by opus;
  D-016 owner gets a Hermes-style voice and text agent; D-017 negotiation live with the
  receptionist; voice should sound as real as possible, ElevenLabs first candidate.
- **Open with Bobby:** approve the K1 plan and say whether to start wave 0 and wave 1 (local
  commits on branch `k1/kernel`, no push). Defaults set by the planners that he may change:
  retention placeholders (730 days for records, 90 for call data), call caps (20 per number and
  500 in total per day), policy list limits, the wording of every fixed line.
- **Known limits:** no PostgreSQL server on this Mac, so two wave 1 proofs will report BLOCKED;
  the truth pass needs a model key; all research is search-grade.
- **Next step:** on his go-ahead, task 0 of the index (branch, supersession block, recipe, commit),
  then wave 1 task 1 with the subagent-driven skill.

## Build started (Bobby: "Yes, start building")

- Branch `k1/kernel` created from `main`. Wave 0 done: spec supersession block appended to the
  Phase 1a spec; this session's documents committed (`5de20e3`); `docs/agentic_recipe.md` written
  by a standard-tier agent and committed. The recipe lists as not verified: whether any scheduler
  targets this repository, whether the secret scanner is installed, hooks beyond the kill switch.
- Build ledger: `.superpowers/sdd/2026-11-13-k1-w1-uncontested-fixes/progress.md` (git-ignored
  scratch; the commits it names are the durable record). Rulings recorded there: three opus roles
  per task (test author, implementer, reviewer); agents never commit, the coordinator commits per
  task (a RED commit of the tests, then the implementation); no separate worktree; the three plan
  reviews stand as the pre-flight scan.
- Wave 1 task 1 (pricing-policy check, O-3): test author dispatched.
- **Wave 1 task 1 (pricing-policy check, O-3): complete**, commits `a5fce96..ebbd6b5`. Review:
  spec met, approved, tests frozen, guard untouched. Deferred minors in the ledger; the one that
  matters for D-017: a drifted policy now disables negotiation for every product and raises no
  owner task. To fix before negotiation goes live.
- **Wave 1 task 2 (age-based purge, O-6): complete**, commits `ebbd6b5..fbd25d5`. The implementer
  added a keep rule the plan lacked (a contact sharing a line with a kept contact is kept, or the
  erase would blank the kept contact's records); the reviewer confirmed it necessary and withheld
  approval until it had a test; the test author added the proof and two hash-erasure assertions,
  each shown to fail on mutation; scoped re-review approved. Recorded for the docs task: a call
  arriving between the purge's activity check and the erase can lose that call's new lead.
- Implementers' gate runs: `pnpm check` exit 0 with 1,601 then 1,623 tests; `pnpm sim:all` 49
  passed. Not yet re-run by an independent actor; that happens at the wave close.
- **Wave 1 task 3 (call caps, O-6): complete**, commits `fbd25d5..068cc8b`. Review: spec met,
  approved, tests frozen, guard untouched; a capped call is never silent, makes no model request,
  keeps the caller's words and still runs the emergency script; no bypass found. Coordinator's
  ruling on two of its minors: a small Task 3b before Task 4 (set the capped mode before the
  greeting is spoken; a non-outage failure of the cap check falls back instead of dropping the
  call; four missing proofs). Not yet dispatched.

## Handoff (Bobby asked for a prompt to continue in a new session)

- **Status:** working. Branch `k1/kernel`, HEAD `068cc8b` plus this log. No push, no remote.
- **Done:** wave 0; wave 1 tasks 1, 2 and 3, each with a test author, an implementer and a
  reviewer, all opus, tests frozen at a RED commit, coordinator commits.
- **Verification so far:** implementers' gate runs only (`pnpm check` exit 0 at 1,638 tests,
  `pnpm sim:all` 49 passed, at `068cc8b`); reviewers re-ran focused tests. No independent full gate
  run yet: that is the wave close.
- **Next, in order:** Task 3b (ledger ruling); Task 4 (test gaps N06, N11); Task 5 (real-PostgreSQL
  runner; BLOCKED outcomes expected, no server on this Mac); Task 6 (runtime role); Task 7 (docs,
  sonnet writer, with the deferred doc items from the ledger); wave close (independent gate run,
  test-count check, whole-wave review of the deferred minors); then wave 2 from
  `docs/superpowers/plans/2026-11-13-k1-w2-protocol.md` with a new ledger.
- **Where everything is:** ledger `.superpowers/sdd/2026-11-13-k1-w1-uncontested-fixes/progress.md`
  (rulings, per-task commits, every deferred minor); role contracts `roles.md` and task briefs
  `task-N-brief.md` in the same folder; plans and design under `docs/superpowers/`; decisions D-014
  to D-017 in `knowledge/decisions.md`.
- **Carry forward:** before negotiation goes live (D-017) a drifted policy must raise an owner
  task; the purge's activity-check race goes into `docs/limitations.md` and the README in Task 7;
  an index for the cap query belongs in wave 2's migration.
