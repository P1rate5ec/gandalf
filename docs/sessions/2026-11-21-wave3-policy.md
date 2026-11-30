# Session 2026-11-21: wave 3 (policy) re-anchored and started

Coordinator session on `k1/kernel` (the main session plans, dispatches, rules and commits; it
writes no code).

## Bearings

- Git: `k1/kernel` at `1f89b89`, clean, equal to `origin/k1/kernel`.
- Last recorded gate (`docs/status/gate_runs.jsonl`): commit `333c1c6`, passed, complete: 469
  files, 7,937 tests passed and 1 skipped, 65 fixtures, 353 commits scanned with no leaks, audit
  passed, 26 files and 111 PostgreSQL proofs. `1f89b89` is the gate line itself.
- The inspection UI lane (`rebuild/ui`) is merged as `333c1c6`, gated and pushed. Its own session
  log (`2026-11-17-inspection-ui-redesign.md`) stops before the merge; this line records it.
- The PostgreSQL 17 test cluster under `var/pg17` (the loopback test server) is running. The computer is on
  mains; load about 1.7.
- Read: the rulebook, the hand-over (generated 2026-11-12, stale), `CONTEXT.md`, the resume
  prompt, the council's answer, the K1 index, the wave 3 draft plan's scope and design choices.
  No daily note for today.

## Bobby's word for this session (2026-11-21, in chat)

- "for this run id like you to run all agents and subagents on fable ... only for this run dont
  make it a hard rule". So every agent of this session runs on `fable`, in place of opus and
  sonnet (D-028 and global rule 4 stand again after this session). Not saved as a memory.
- "continue gandalf where you got stopped ... be a perfectionist ... maintain this repo for the
  long run ... the best voice assistant/top employee of the company".

## Plan

1. Wave 3 is next in the council's order (step 7): the draft plan
   `docs/superpowers/plans/2026-11-15-k1-w3-policy.md` was anchored at `cd00519`, before the wave 2
   lanes. It is re-anchored against `1f89b89` in the lane `var/wt/w3` (branch `w3/policy`), read
   by a second agent that wrote none of it, then built task by task under three roles (authority
   and personal data).
2. In parallel, a read-only survey of what the council's steps 8 to 10 and the follow-up engine's
   queue and sender (E-21 to E-27) have in code and in specification, and which of them can be
   built beside wave 3 without touching its files.
3. Loop check (principle 17): an executable check exists (`pnpm check`, `pnpm sim:all`,
   `pnpm test:pg`), units are the plan's tasks, rollback is a lane, more than four rounds are
   ahead: the loop is the index's `## Loop` contract with the rules of D-058, D-063 and D-069.

## Log

- Lane `var/wt/w3` created on branch `w3/policy` from `1f89b89`.
- Dispatched (both `fable`, in the background): a planner that re-anchors the wave 3 draft in
  the lane and recommends, task by task, build now or defer (it writes only the plan file, no
  code, no git change); a read-only survey of steps 8 to 10, E-21 to E-27, the evaluation
  harness's first-run command and the registered sweep list.
- **The survey came back** (read-only, `fable`). What it established: no voice code exists; the
  seam is the brain's HTTP API and nothing in the repository drives it as a transport would;
  operations has no doctor command, kill switch, traces, housekeeping or backups; the owner
  specification has task 1 built and tasks 2 to 9 open (task 3 onward needs a migration and
  roles that only Bobby creates); E-21 to E-27 are all unbuilt but a claim-time planner behind a
  queue port needs no migration; the first real-model run is one command
  (`pnpm eval:callers --live --repeats 1 --max-usd 30`, after `--dry-run` and `--calibrate`)
  and waits only for a key; migration number `0006` is taken, so wave 3's migration is `0007`.
  It also listed limits that would hurt a first live call and are in no plan: a database error
  that is not an outage after the greeting leaves the caller in silence; L-17 ("Goodbye." sent
  with `end_call` is dropped); SEC-9; CR2-2; `hours.weekly` validated and never read (CORE-11).
- **Ruling: three side lanes beside wave 3, in files wave 3 does not touch** (two roles each: the
  implementer writes the tests first, one independent reviewer; all `fable` this session):
  `lane/sweep-c` in `var/wt/sweep-c` (SBD-1, SBD-2, SBD-3, SAC-3, H1C-4, and N1 only if it can be
  made linear with identical output or fail closed); `lane/voice` in `var/wt/voice` (a text-level
  robot caller and latency harness over the brain's HTTP seam on loopback, `pnpm voice:loop`,
  council step 8's harness code); `lane/doctor` in `var/wt/doctor` (`pnpm doctor`, a read-only
  pre-call check, the first piece of council step 9). Held back: the kill switch (it sits in
  `src/receptionist/` beside wave 3's changes); the claim-time planner (three roles; after the
  first wave 3 tasks are moving); owner-spec task 3 onward (migration order, Bobby's roles).
- Dependencies installed in the four lanes from the lockfile (`--frozen-lockfile`; the offline
  store lacked three tarballs, so they were fetched from the registry: same versions as locked).
- Implementers told not to run the whole suite: the coordinator runs each gate alone (D-063).
- **The wave 3 plan re-anchored** (in the lane, 1,615 lines, uncommitted until reviewed). The
  planner's proposal: Part A now (tasks 1, 2a, 4, 3a, 3b, 5a, 5b with migration `0007`, 5c, 9,
  10); 2b, 6, 7 and 8 deferred with conditions; 4b and a new 5d (the durable verified marks)
  held for Bobby. Two real contradictions named: K-08 (no number move, no overwrite) against the
  merged line-owner move of D-064; K-08's "no durable mark" against D-060's marks. An
  independent plan reviewer (`fable`, wrote none of it) is attacking the plan, the cut and the
  K-08 resolution before any test author starts; no ruling is final before its report.
- **Bobby, in chat (2026-11-21):** "i need the voice agent to be able to talk like real and do
  all the things we talked about but also we need an owner voice agent to be able to control the
  computer/vps/vm and do everything that an ai is capable of doing for a business, this needs to
  be an all rounded tool, run research agents again to see what we might be missing". Four
  research agents dispatched (`fable`, generic search terms only, nothing about the client or
  the repository sent out), each writing one report under `docs/research/` in the lane
  `var/wt/research`: a voice that sounds real; an owner agent that operates a computer, a server
  or a virtual machine safely; everything an AI can do for a construction and resale business
  against the 30 functions and the phases; what the products on the market for trades do.
- **Sweep C implemented and committed in its lane** (`d380789`): SBD-1 (one line), H1C-4, N1
  (card redaction made linear with identical output, proven against the old implementation kept
  only in a test), pins for SBD-3 and SAC-3. SBD-2's sentence needed one existing pinned constant
  changed; **ruling:** the constant pins the very line the item changes, so it is changed with
  it (the implementer stopped and asked, as told; the coordinator applied its prepared patch).
  The implementer's account only: focused files green, lint, typecheck, boundaries 0. Under
  independent review now (the card change as a security review, with the reviewer's own
  differential fuzzer).
- **`pnpm doctor` implemented and committed in its lane** (`3e118a3`): fifteen lines, a pure core
  under `src/services/doctor/`, read-only transactions, no value printed. Tested on the embedded
  database only; never against a PostgreSQL server. Under independent review now, including
  runs against the local test cluster in a scratch database of the reviewer's own.
- **Three of four research reports are in** (`var/wt/research/docs/research/2026-11-21-*.md`,
  uncommitted): a voice that sounds real; the market's products; the all-round capability map.
  None measured anything; most sources are second-hand. The findings that change the plan:
  the transport must be told what the brain just asked (digits are lost at turn ends); a
  backchannel would void a read-back; tool turns are silent; code-spoken lines are in written
  form and phone-menu register; emails and exact addresses should not be taken by voice; text
  acceptance does not predict voice; the owner's alert cannot wait for phase 3; draft-only
  booking reads as an answering machine; no onboarding path exists; the text channel in the
  Caribbean is probably WhatsApp, not SMS; the 30 functions miss estimates, change orders,
  deposits and supplier pricing. The capability map also proposes cutting and merging functions:
  NOT acted on (D-045 item 5: none is dropped without Bobby); it goes to him as a batch.
- **The wave 3 plan's independent review: READY WITH CORRECTIONS** (in the lane,
  `stages/07_review/output/2026-11-21-w3-plan-review.md`; about 170 anchors checked, 3 wrong).
  Five High: a spoken-line oracle on a customer's stored details (W3P-1); the owner never sees
  the details given on the call (W3P-2); no linking or de-duplication across calls, so an
  ordinary repeat caller makes up to five contacts and nine tasks in five calls (W3P-3); the
  card-digit withdrawal still writes a linked contact (W3P-4); deferring booking types rests on
  one configuration flag (W3P-5).
- **Rulings (each FOR BOBBY TO CHECK), sent to the planner to fold in with every finding:**
  1. The cut is reversed: the whole wave is built (Part A, then 2b, 7, 8, 6). Reason: the
     market research (draft-only booking; one type must really book at go-live) and Bobby's
     word today that the receptionist does everything discussed. 4b and 5d stay held for him.
  2. Until task 7 lands the call server refuses to start with scheduling enabled; task 7
     replaces that with "no scheduling without a configured type".
  3. K-08 stands over D-064 (the approved design is the authority): a call writes only a
     contact it created, no number move, a contact with no creating call refuses. Added: link by
     line, one open review task per contact across calls, no double task. Q-W3-17 goes to Bobby
     with this as the default.
  4. One spoken line and one identical result whatever the record holds; the owner's pages
     show what was given on this call (a new task 5e); the withdrawal guarded; a lead is not
     "verified" when the call did not create its contact.
  5. Every code-spoken line this wave writes is in a receptionist's register, in one table,
     with variants, for Bobby to check.
- **The fourth research report is in** (the owner's operator agent). Its recommendation: do not
  put authority in Hermes Agent (its own security policy says the only boundary against an
  adversarial model is the operating system); build an owner desk of our own over the tool
  server, with approvals on a code-rendered page behind a passkey; give "control the computer"
  a throwaway virtual machine per job with no secret inside it and default-deny egress, where
  Hermes Agent and an agent SDK compete in a bake-off (closes Q-44); voice is conversation,
  never identity or approval.
- **The coordinator's synthesis written and merged with the four reports** (`28d39c6`, documents
  only): `docs/research/2026-11-21-synthesis-what-we-are-missing.md`. It names ten gaps, the
  owner agent's working design, six proposed changes to things Bobby decided (none acted on,
  each with a default) and the order it adds to the council's.
- **Two more lanes from the synthesis, both needing no account:** `lane/speech` in
  `var/wt/speech` (a pure speech-rendering layer in new files under `src/domain/speech/`: money,
  numbers, times, dates, phone numbers spoken as a receptionist would, with an exact mapping
  back to the source text so a heard prefix can be reported; two roles); `lane/claim` in
  `var/wt/claim` (the follow-up engine's claim-time planner behind ports, E-21 to E-27, channel
  neutral; three roles; the test author is writing the frozen tests and a types-only contract
  first, and lists every silence of the specification it resolved for the coordinator to
  confirm before the tests are frozen).
- Held until the voice harness lane and wave 3 have landed (same files): the `expect` hint on
  `turn_end`, the `say` flags and barge-in ruling, the tool-turn acknowledgement line, the
  rewrite of the existing fixed lines.
- **Sweep C's review: APPROVED WITH FIXES** (`3f77352` in the lane). The card redaction: no
  difference from the old function over 4,704,498 span-level runs and 550,000 texts, no
  Luhn-valid window left outside a span. One Medium (SCR-1): the sentence the coordinator had
  ruled into the `starting` refusal told an operator to remove breaker files when "this refusal
  repeats"; the reviewer reproduced two brains on one spool directory from following it. Fix
  round 1 sent (the wording, the stale runbook steps, three test gaps, one more inherited
  property read in `number_words.ts`). **Registered, not fixed (SCR-6, existed before the lane):** a
  digit word glued to digits (`four111 1111 1111 1111`) is not redacted; it changes what counts
  as a card and gets its own three-role task.
- **The voice harness built and committed in its lane** (`7462a42`; the implementer's account:
  17 files and 784 tests green three times, lint, typecheck, boundaries 0; run in process only,
  never against a separate brain process). It reported, about the brain: a streaming turn whose
  client drops the connection stays locked (the model is not aborted, the next input gets 409,
  the spoken report does not answer), from a reconstructed snippet that was not re-run. Under
  independent review, which is asked to reproduce that and find the cause: it decides whether
  an interruption can work on a real call. The implementer edited two existing security tests
  additively to register its boundary rule; the reviewer judges it.
- **The doctor command's review: NOT APPROVED** (`51103c9`). Three High: `pnpm doctor` runs
  pnpm's own built-in command and never the check (DR2-1); an unknown model id's value is
  printed (DR2-2); every database line passes for a role that cannot write a call (DR2-3). What
  held on the local PostgreSQL server: nothing written (the write-ahead log position unchanged
  over five runs, one connection, read-only blocks only), always bounded. **Rulings:** renamed
  `preflight`; `skipped` separated from `unknown`, and `unknown` fails in both modes; the grants
  read from their one source; the lock lines agree with what a start would be told; the gate
  line passes when only records and documents changed since the gated commit. Fix round 1 sent.
- **The wave 3 plan revised and committed in the lane** (`e1ac067`, 2,422 lines): every review
  finding applied (two with a planner's note), one serial lane of sixteen tasks, a spoken-lines
  table of eleven lines and an acceptance table of seven repeat-caller cases. **Rulings on what
  it left open:** D-060 is kept (a task body never carries captured digits; in an outage the
  callback task points at the transcript in fixed words, Q-W3-27); Q-W3-19's default stands (an
  `act` booking on a call that did not create its contact is allowed on details confirmed on
  that call). Registered, not closed: the timing difference between "a record exists" and "no
  record" (the reads are equal, one write differs).
- **Wave 3 started:** task 1 (the decisions D-071 onward, the supersession block, the
  inventory, the baseline from the gate record) with one writer; task 2a (coercion notes, their
  start-up audit, the start-up refusal while scheduling is enabled) with an implementer who
  writes the tests first. Both `fable`, same lane, disjoint folders.
- **Sweep C re-checked after fix round 1: APPROVED for the gate** (`998f922`, re-check
  `c3c4734`, brought up to date with `k1/kernel` as `ba6326a`). Its whole gate is NOT run yet:
  the machine's load was 9 to 12 with six or more agents at work, and a gate beside them proves
  nothing (D-063). It runs alone when the machine is quiet, then the merge.
- **Wave 3 task 1 committed in the lane** (`b5e0b2d`): decisions D-071 to D-079 (the
  coordinator's, each FOR BOBBY TO CHECK except the baseline rule), the supersession block, the
  index line, an inventory of 184 files. The inventory corrects the plan's lists in sixteen
  places (task 4's forced rewrites are 10 of the 18 named, plus one the plan called safe; tests
  the plan called example swaps run the real tier-3 tools). The baseline is taken from the gate
  record at `333c1c6`, not from a new run: a run of the lane's gate is owed.
- **Wave 3 task 2a committed in the lane** (`be0ddc0`; the implementer's account: 21 new tests,
  90 files and 2,123 neighbouring tests green, twelve mutations killed). Deviations it stated:
  `runCli` never prints an error's message, so the refusal goes through a new wrapper with a
  forced exit; the transform sits on a private schema because an existing test walks the
  exported one. Under independent review. The task 4 test author is at work with the
  inventory's corrections.
- **A process incident.** Two agents (the 2a implementer and the claim test author) each synced
  their tree into one generically named folder in the shared scratchpad that neither had made.
  Both noticed, restored it and moved to folders of their own; neither worktree was touched and
  neither lost work by its own account. **Rule added to every brief from here:** a scratch copy
  goes in a folder the agent creates itself with a unique name.
- **The voice harness's review: APPROVED WITH FIXES** (`b41e7e3`). The boundary change and the
  two additive security-test edits judged clean (128 planted imports refused both ways). VLR-1
  (High): the harness passes a brain whose every turn stream is cut before `turn_end`. Fix
  round 1 sent (thirteen findings). **About the brain, reproduced with its cause (BR-1, High for
  a live call):** a streaming turn whose client closes the connection stays locked until the
  model finishes or times out, because a running generator queues its `return()` until the next
  `yield` and nothing connects the HTTP close to the model's abort; the next input gets 409 and
  the sentence the caller heard is never stored. What a transport can do today (reproduced):
  stop audio locally, report the prefix, keep reading to `turn_end`. BR-3 (a report that
  arrives just after `/end` is refused) and BR-5 (a turn nobody reported is stored as heard in
  full) go with BR-1 into their own lane, after sweep C merges (same file).
- **The claim planner's tests written, red** (516 tests in 8 files, a types-only contract; a
  throwaway model outside the repository passes all of them and 33 wrong implementations die).
  Of the author's fifteen readings of the specification, thirteen confirmed and two changed:
  over-long inbound text is a hold, never cut and treated as ordinary; no hand-written SHA-256
  (the hasher is injected into the pure planner; the built-in one lives outside `src/domain`).
  The tests are frozen after that adjustment. Found in the existing engine, not fixed here: it
  would send the owner alert unbounded on an absent history list; `already_sent` ignores
  status; the channel set is hard-coded in three places.
- **The speech-rendering layer built and committed in its lane** (`9fb71dc`; the implementer's
  account: 703 tests, lint, typecheck, boundaries 0). With default options a bare `$` is left as
  written (never guessed). Its note moved by the coordinator to
  `docs/reference/speech_rendering.md` (the boundary check refuses a non-source file under
  `src/`). It listed eleven oddities in today's formatting helpers (a seven-digit number grouped
  3-3-1; a 16-digit run spaced out by the address helper; two decimals forced for every
  currency). Under independent review with the reviewer's own exhaustive oracles.
- **The pre-call check's fix round 1 committed** (`ad75d60`): renamed `pnpm preflight`; the
  twelve rulings applied by the implementer's account, with proofs on the local PostgreSQL
  server for six kinds of session. Back with the same reviewer.
- **Bobby, in chat: "make sure to keep pushing and merging at periodic intervals, so work is not
  lost".** Done at once: `k1/kernel` (documents only since the last recorded gate) and the six
  lane branches (`lane/sweep-c`, `lane/doctor`, `lane/voice`, `lane/speech`, `lane/claim`,
  `w3/policy`) pushed to origin as backups, after a secrets scan of all of them. From here a lane
  branch is pushed whenever it gains commits, and each lane is merged as soon as its gate passes.
  Read as not covering a merge to `main`. The scan flagged two made-up strings in test fixtures
  (a fixed UUID as a lock token in the pre-call check's tests; a secret-looking hostile value in
  task 2a's audit test); neither is a credential; each lane's `.gitleaksignore` got a dated
  entry (FOR BOBBY TO CHECK) and the second fixture is to be rewritten so it no longer matches.
- **Machine load 110** at 11:49 with ten agents and their mutation runs: no gate can run; sweep
  C still waits.
- Since the last entry: task 4 implemented (`7e38934`), security-reviewed (approved with fixes;
  T4-1 High stays open until 3a: a spoofed caller ID can still list, move and cancel an
  appointment, unreachable on a real call only because 2a refuses to start with scheduling on),
  pins and T4-6 fixed (`eee6dab`, `1be1aae`); task 2a fix round 1 (`fd8692a`) in re-check; task
  3a's test author at work; the claim planner implemented (`edcb2b5`, nine files) and under
  security review; the voice harness in its last fix round (VLR-14: the prescribed run exhausts
  the withheld-caller limit); the pre-call check's round 2 (`bcea627`) in final re-check.

## Pause and restart on other models (2026-11-21, about 12:05)

- **Bobby, in chat:** stop all agents safely, save their work, and continue with sonnet and opus
  agents by need ("as were close to the fable limit now"; then "i mean restart all the work").
  The one-session instruction to run every agent on fable is OVER: from here global rule 4 and
  D-028 apply again (opus for code, tests, reviews of authority, money, personal data and
  security; sonnet for mechanical work, gate runs and documents).
- The model limit was reached while the agents were stopping: two stopped with a hand-over (the
  voice implementer; the task 3a test author), three ended on the limit (the claim test author,
  the task 2a final reviewer, the speech implementer) without one.
- **Saved and pushed, per lane:**
  - `lane/voice` `32270ff` WIP: fix round 2 written, not verified; hand-over
    `stages/05_implement/output/2026-11-21-voice-fix2-handover.md` (mutants 11 to 34, three full
    test runs, proofreading, the final re-check remain; the `docs/limitations.md` row text is in it).
  - `w3/policy` `cca611f` WIP: tasks 3a and 3b test drafts, about half done, NOT a RED commit;
    hand-over with the coordinator's ten rulings:
    `stages/04_failing_proof/output/2026-11-21-w3-task3a-test-author-handover.md`. Task 2a fix
    round 2 is committed (`ded4ae9`); its final check was not completed. Task 4 is complete
    (`1be1aae`) with T4-1 open until 3a.
  - `lane/claim` `760efcd`: implementation and security review committed; the new frozen tests
    for CLM-1 to CLM-9 were NOT written (nothing in the lane from that attempt). The rulings are
    in this log's entry above ("Claim planner") and repeated in the resume prompt.
  - `lane/speech` `eb92bab`: implementation and review (NOT APPROVED) committed; fix round 1 not
    started in the lane.
  - `lane/doctor` `e1634a5`: APPROVED for the gate; waits for its gate and merge. Limits L1 to L6
    are worded in its review file for `docs/limitations.md`.
  - `lane/sweep-c` `ba6326a`: APPROVED; its whole gate started alone at 12:08.
  - Scratch material copied to the git-ignored `var/handover/` (the voice mutation runner and
    reference sources; the 3a author's reference implementation; the claim author's model and
    `mutate.py`, for a security reviewer only, never an implementer; the 2a re-check directory).
- **Rulings made today that a continuing agent needs (claim planner, after its security review):**
  CLM-1 an inbound event naming no contact whose address has no normal form is kept and counts
  against this contact (C3 amended; an un-normalisable opt-out naming ANOTHER contact still does
  not hold this one); CLM-2 the owner task is raised before the runner closes an owner alert on
  its own re-check's refusal; CLM-3 (FOR BOBBY AND COUNSEL) the STOP confirmation at most once
  per opt-out event, fixed occurrence constant keyed on the STOP event's id, one configured
  template id, facts required, within 24 hours and never after `latest_at`; CLM-4 possibly
  transient faults (hasher threw or malformed; facts reader failed or a required list absent)
  are `failed` attempts retried then dead-lettered with an owner task, the owner alert raising
  its urgent task on the first fault; refusals on the merits stay terminal skips; this
  supersedes the frozen cases pinning `hash_unavailable` and `facts_incomplete` as skips; CLM-5
  the row carries `claims`, past `max_claims` (default 5) the planner answers dead with an owner
  task; the idempotency key is passed on every transmission; CLM-6 an own-key history row in
  `failed` or `cancelled` does not make a claim `already_sent`; CLM-7 a pin per non-equivalent
  surviving mutant; CLM-8 the reason joins the dedupe key for customer triggers, the port
  de-duplicates among open tasks only; CLM-9 the sender comment reworded.
- **Speech rendering, rulings for its fix round 1:** every High and Medium of the review fixed
  as it specifies; the governing rule is "rendered only on positive evidence, otherwise left as
  written with a note"; SPR-1 magnitude words rendered properly ("grand", "k" left); SPR-2
  `ddd-dddd` a phone number only on positive evidence; SPR-3 the protected-run pass rebuilt on
  the redactor's group-and-gap grammar without the Luhn test, with a property test tying the two
  (do not edit the redactor); SPR-4 is NOT fixed here (the pricing helper must name the currency:
  its own three-role task; a wiring precondition in the document); SPR-5 and SPR-6 three new
  heard-prefix functions (by segment index, by word count, by heard text compared as keyed
  words) returning `{ prefix, segmentsHeard, complete }`, a segment heard when its last letter
  or digit is; SPR-9 identifiers and emergency numbers digit by digit; SPR-12, 14, 15 as the
  review; no default tuned to a region: day-part boundaries and bare years made configurable, a
  "Decide per business" list in the document; all Low findings fixed unless a fix would guess;
  the 20 surviving mutants pinned; a golden diff of the old tables (only finding rows may change).
- **Gates and merges after the pause (the machine quiet, one run at a time):** sweep C's lane gate
  at `ba6326a`: tests, simulator, audit and PostgreSQL passed; its secrets job failed on three
  made-up strings on OTHER lanes (the scan reads every branch), now ignored by dated entries on
  `k1/kernel` (`ffe6a7d`, FOR BOBBY TO CHECK). Sweep C merged (`7639d24`), recorded gate PASSED
  (478 files, 8,145 tests, 65 fixtures, 401 commits, 111 PostgreSQL proofs), pushed. The
  pre-call check brought up to date and merged (`933c01b`); recorded gate PASSED (499 files,
  8,488 tests, 65 fixtures, 402 commits, 27 files and 121 PostgreSQL proofs), pushed. For this
  second lane one gate was run, on the merged tree, which is the same tree as the lane after it
  was brought up to date. Owed: `docs/limitations.md` (sweep C's items closed; SCR-6; the
  pre-call check's row and limits L1 to L6 from its review file).
- **Agents restarted on opus and sonnet** from the hand-overs: wave 3 (the 3a and 3b test author;
  2a's final check), the claim planner's test author, the speech fix round (all opus); the voice
  harness's remaining runs (sonnet).
- **The voice harness's fix round 2 completed** by a sonnet agent (`abfdbe8`): 35 of 35 mutants
  killed, 312 tests in 17 files three times, the runbook proofread; in final re-check (opus).
- **Wave 3 task 2a CLOSED** after its final check (opus; `stages/07_review/output/2026-11-21-w3-task2a-final.md`
  in the lane). Limits L-2A-1 to L-2A-4 for `docs/limitations.md`. **Carried into task 3a's
  implementer brief (it changes the loader):** T2A-16, the YAML library prints a Node warning
  quoting file text on stderr beside the one line (an unquoted value starting with `!`, a list
  used as a key): `parseYaml(text, { logLevel: "error" })` plus a child-process test, before any
  real call; and the three unpinned properties (a lower-case hyphenated key, a topic id before
  an unknown key inside a topic, admin's login-before-configuration order) go to the test author
  as pins.

## After the restart: second rounds on opus (afternoon)

All agents below ran on opus. Claims are each agent's own until its reviewer reports.

- **Claim planner (`lane/claim`).** Round-2 tests RED and frozen at `a289502` (182 of 834 red; contract
  C2 to C13 amended). The coordinator accepted the author's readings: a broken hasher is a fault (the
  owner is told, then `markFailed`); own-key rows `skipped` and `dead` still block, only `failed` and
  `cancelled` are retried; `claims` 0 is `row_invalid`; the retry limit is checked before the claim
  limit; `MAX_CLAIMS` is 5; a facts reader that rejects is `facts_incomplete`. Carried concern: a
  retried `cancelled` attempt is safe only if cancelling also closes the queue row. Round-2
  implementation `ef9c5af` (implementer: 1,159 of 1,159 under `tests/unit/automations`). Security
  re-review running. The STOP confirmation rules (C11) are FOR BOBBY AND COUNSEL TO CHECK.
- **Wave 3, tasks 3a and 3b (`w3/policy`).** Tests RED and frozen at `81e1214` (127 of 299 red; 32 of
  33 of the author's mutants killed). The coordinator confirmed the author's nine readings, including
  two service files outside the plan's list (`countCompletedInvocations`, `isTaskOfCall`) so that
  `src/tools/` reads no table directly. A formatting-only commit of three frozen fixtures by the
  coordinator (biome; no value changed). Implementation `6d9be75`, which also carries T2A-16 (the
  YAML library's warnings kept off stderr, one child-process test) and the four evaluation scenarios.
  The coordinator ran the PostgreSQL race proof on the local server: 3 of 3. Security review running;
  T4-1 is NOT called closed until it reports. FOR BOBBY TO CHECK with T4-2: a change request from a
  call that confirmed nothing is filed under no contact.
- **Speech (`lane/speech`).** Fix round 1 `f6dd459` (implementer: 1,060 tests; 349 of 6,084 golden rows
  changed, each by a finding). Re-check running; asked to rule on bare 24-hour times ("14:00" is now
  left as written) and on emergency numbers always digit by digit ("110 volts").
- **Voice harness (`lane/voice`).** Final re-check `93e850e` NOT APPROVED: VLR-21 High (a call cut
  short before the script's point counted as completed). The coordinator authorised a THIRD, narrow
  round beyond the usual two (FOR BOBBY TO CHECK): `57e91d8` (`scripts_cut_short`, totals expected
  from the plan, caller ids confined to the fictional block, per-day and per-number limits).
  Verification of that round only is running; nothing further is authorised: what remains is a
  blocker or a registered limit.
- Private models of test authors are kept in `var/handover/` (git-ignored), for reviewers only.

## Later the same afternoon: two more merges

- **Voice harness MERGED** (`3ab2a39`): the check of the third round APPROVED it for the gate (VLR-21
  closed; VLR-26, VLR-27 Low open). Merge conflicts in `README.md` and `package.json` (both sides
  added a command): both kept. The recorded gate FAILED once at `3ab2a39` on two timing tests with
  the load near 100 (reviewers' mutation runs), then PASSED at `da0cbbc`: 521 files, 8,849 tests.
- **Claim planner MERGED, not wired** (`5d80d05`): second security review APPROVED WITH FIXES (CLM-15,
  CLM-16 High, both in the coordinator's own amended rule C3). Last round under the coordinator's
  twelve rulings (one class "cannot be attributed": holds as uncertain, one owner task per event,
  never voids a consent): RED `1a53312` (222 of 1,342 red), implementation `316f240`, final check
  APPROVED for the gate as an un-wired module and NOT SAFE TO WIRE AS BUILT: CLM-24 (the hold closes
  every claimed row for good; it must defer), CLM-25 to CLM-27 Medium, limits L1 to L10 and binding
  requirements BR-1 to BR-10 in `stages/07_review/output/2026-11-21-claim-planner-final-check.md`.
  Recorded gate PASSED at `5d80d05`: 542 files, 9,866 tests, 65 fixtures, 27 files and 121 proofs.
  FOR BOBBY TO CHECK: merging before CLM-24 is fixed (queued as the first task before any wiring);
  hold or only tell the owner (counsel); the rules set on writers, lease and sender.
- **Wave 3, 3a and 3b:** security review APPROVED WITH FIXES; T4-1 closed on the call in the lane;
  T3-1 and T3-2 Medium carried in the plan to tasks 5c, 5e and 7; Lows fixed in `13fc66d` (both
  coercion proofs on PostgreSQL: 4 of 4 by the coordinator); a check of that round is running.
  FOR BOBBY TO CHECK: the failure line "Someone from the team will follow up" when the callback
  task's write also fails; the three questions at the end of the 3a/3b review.
- A fifth made-up key-shaped string (in a review report) was added to `.gitleaksignore` (`cbe8c36`).
- Documents pass by a sonnet agent (`f8b6c75`): limitations, README counts, CONTEXT, resume prompt.

## Pause at Bobby's word (about 16:30): "pause safely and then push and merge"

No agent is running. Every branch is pushed and every worktree is clean. Read as not covering a
merge to `main` (296 commits behind `k1/kernel`); Bobby was asked.

- `k1/kernel` holds today's four merges (sweep C, the pre-call check, the voice harness, the claim
  planner un-wired), the last recorded gate PASSED at `5d80d05`.
- `w3/policy` (not merged): the check of the Low fixes was stopped INCOMPLETE (`3d3571f`,
  `stages/07_review/output/2026-11-21-w3-task3ab-lows-check.md`): 11 of 18 mutants run; T3-5 partly
  closed (`follow_up` in the kept kinds); N1 to N5 Low; N1 FOR BOBBY TO CHECK (the follow-up promise
  with nothing behind it). NEXT: a verifier finishes the list "What remains" (opus), a small fix for
  T3-5/N1/N3/N4, then task 5a and 5a2 (one implementer, no behaviour change; T4-8 carried), 5b ...
- `lane/speech` (not merged): the re-check was stopped INCOMPLETE
  (`stages/07_review/output/2026-11-21-speech-rendering-recheck.md`); already found SPR-31 High (one
  leading-zero time turns every other bare time in the text into 24-hour: "until five in the
  morning"), SPR-32 High (a labelled security code beside a card-like run is spoken), SPR-33 to
  SPR-37 Medium. NEXT: this is fix round 2, the LAST: first let a reviewer finish the list "What
  remains" so the round gets every finding at once, then the fix (opus), then a final check.
  Reviewer's recommendation on bare "14:00": hours 13 to 23 with two-digit minutes are a time,
  except by ratio, score and verse words; never feeding a whole-text rule.
- Queued, unchanged: CLM-24 before any wiring of the claim planner; the brain's interrupted turn
  (BR-1, BR-3, BR-5); SCR-6; SPR-4; the voice seam's contract; the owner side; onboarding;
  functions 31 onward; the forty research questions.
