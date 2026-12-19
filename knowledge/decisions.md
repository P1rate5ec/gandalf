# Decisions (append-only)

Newer entries supersede older ones by a new entry, never by editing.

## 2026-11-12

- **D-001 ICM workspace with the product-app method's nine stages.** Rejected: ad-hoc repo.
- **D-002 Modular monolith in strict TypeScript, PostgreSQL, Drizzle, Fastify, zod, Vitest,
  Biome, pnpm.** Reasons and rejected options in `docs/architecture.md`.
- **D-003 PGlite as the default local and test database; real Postgres when `DATABASE_URL`
  is set.** A fresh clone runs the full suite with no service. Rejected: Docker-only tests.
- **D-004 The brain speaks text behind one transport seam.** `docs/decisions/0001-voice-stack.md`.
  Rejected as primary: managed platform dashboards; pure speech-to-speech.
- **D-005 Voice vendor not chosen.** Candidates and bake-off protocol in ADR 0001; needs
  accounts, which need Bobby's approval.
- **D-006 Negotiation ships disabled.** It activates only with one owner-approved policy
  version in `negotiation_policies`.
- **D-007 Audio recording off by default; AI disclosure in every greeting; every call
  treated as all-party consent** until the jurisdiction is known (Q-18 to Q-20).
- **D-008 No client fact is invented.** `config/business/business.yaml` ships empty of
  facts; unknown topics are answered as unknown with a follow-up task.
- **D-009 Confirmation authority is server-side ordering plus keypad on low confidence;**
  whether the caller meant "yes" by voice is the model's bounded judgment.
- **D-010 Node 26 is the minimum runtime** (built-in `Temporal` for timezone math).
- **D-011 The main session commits each wave with explicit files; implementing agents do
  not commit** (parallel agents share one working tree).
- **D-012 Only Bobby creates login credentials (his instruction, 2026-11-12).** The
  inspection UI moves from an `ADMIN_PASSWORD` environment variable with a fixed username
  to credentials he sets through an interactive command, stored as a salted hash. Agents
  never create or submit them. Supersedes the throwaway-password real-socket checks done
  earlier in this session.

## 2026-11-13

- **D-014 Direction B: LLM-first kernel, widened by tools (Bobby, in session, 2026-11-13).**
  The model leads every conversation; the product grows by adding tools and knowledge; code keeps
  the facts, the authority and the record. Word filters stop being the primary control. Rejected:
  A (grok's plan as written: keypad-only confirmation and literal transcript grounding, found in
  no product) and C (subscribe to a receptionist and build only the difference: nothing reusable).
  Evidence and options: `docs/superpowers/plans/2026-11-13-replan-decision-brief.md`. For this
  project the rulebook's "use a model only where needed" rule is set aside by Bobby's instruction
  of the same day. The design that carries this out is not approved yet.
- **D-015 LLM-first kernel design approved as written (Bobby, in session, 2026-11-13).**
  `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md`, including its ten author's
  calls: one business per deployment; bookings start as `draft` per appointment type; the model
  leads but does not compute prices or hold authority; a spoken yes established by a narrow reply
  check commits tier 2 and the model has no confirm tool; premature success in a tool-less reply is
  measured, not blocked; quotes carry a "confirmed in writing" line; a spoofed caller ID can add a
  new request but read or change nothing; the card disposition accepts a named residue; the owner
  side starts as a signed-in app; negotiation stays off until the resale phase. Approval covers the
  design, not any build step, push, account, key or call.
- **D-016 The owner gets a Hermes-style voice and text agent (Bobby, in session, 2026-11-13).**
  "i want the owner of the company to have a voice/text agent that can do tasks and handle all
  aspects that are online and use the computer etc things like that, sort of like a hermes agent,
  we could even plug hermes agent in and optimize it for this". Phase 3 of the kernel design is
  amended from "signed-in app, voice later" to this. Hermes Agent is evaluated as the runtime
  before anything is built. Coordinator's constraints, to be confirmed in that phase's design: the
  channel proves identity (never caller ID); the agent reaches the business only through the owner
  tool registry; sends, spends, deletes and price changes go through approvals; caller text
  reaches it as data. Bobby also confirmed the customer-facing call agent's plan and expects it to
  negotiate, make appointments and schedule.
- **D-017 Negotiation goes live with the receptionist (Bobby, in session, 2026-11-13).** "Yes,
  with receptionist ... it needs to be able to negotiate with customers and talk to suppliers and
  think of all the things that a construction company would need." Supersedes call 10 of the
  approved design (negotiation off until the resale phase): it is switched on in phase K2 once a
  pricing policy is approved. An accepted offer remains a proposal the owner confirms unless he
  and the client decide otherwise. The client-specific details are settled when Bobby meets the
  client. The caller types the receptionist must handle are listed in
  `docs/superpowers/specs/2026-11-13-receptionist-capability-catalogue.md` (a proposal, not a spec).
- **D-018 Wave 1 wrote code where the design said "documented" for the non-owner database role
  (coordinator, 2026-11-13; plan finding W1-B1).** The design (section 6) says the non-owner role
  is "documented". Wave 1 task 6 also added a `DATABASE_MIGRATE=off` switch, a grant builder with
  a privilege checker, and `pnpm db:grant-runtime`. Reason: every command ran migrations on
  start, so a role without `CREATE` could not start the brain at all, and hand-typed grants on a
  security boundary go wrong silently. Bobby can overrule; nothing here creates a role or a
  password (invariant 12).
- **D-019 A call is never dropped by a failed check or a failed greeting (coordinator,
  2026-11-13, under invariant 7; tasks 3b and 3c, added to wave 1 during the build).** A call-cap
  check that fails for a reason other than a database outage is treated as a capped call
  (code-spoken lines, capture, audit `spend_cap_check_failed`). A database error that is not an
  outage, during the greeting, ends in the disclosure, an apology and capture to the spool file
  (reason `greeting_failed`) instead of HTTP 500 and silence. Cost: a greeting bug is masked behind
  a spoken apology; the warning log and the spool reason are the signal. A non-outage error on a
  later turn is still not caught: the request fails with HTTP 500 when the turn had produced no
  output yet, or the stream ends with an error line when it had (open, in `docs/limitations.md`).
- **D-020 Real-PostgreSQL proofs stay BLOCKED; PGlite tests were added beside them, not instead
  (coordinator, 2026-11-13).** The build machine has no PostgreSQL server, so `pnpm test:pg` exits
  3 and the two-connection booking race and the runtime-role proofs have never run. Because that
  left the privilege checker and the grant command with no executed test at all, tests that run
  them against PGlite's catalog were added. They prove the checker's logic only. No document may
  cite them as proof that PostgreSQL enforces the grants.
- **D-021 Wave 1 was not closed until its whole-wave review's findings were fixed (coordinator,
  2026-11-13; task 8).** An independent review of the whole wave reproduced three ways to lose a
  lead or erase data wrongly. Decisions: `retention:purge --confirm` refuses while spool records
  are not imported; the age erase re-checks activity inside its transaction and never changes a
  row newer than the cutoff (the earlier ruling that left this race to an operator instruction is
  reversed); with `DATABASE_MIGRATE=off` a database whose tables or columns are behind the code is
  refused; the end of a call spools on any error. The policy-activation service moved to
  `src/services/owner/` behind a new import rule; an existing rule that the first attempt would
  have broken was kept, not loosened. With migration off and the database down at start the brain
  does not start, as with migration on; the carrier failover is the path.
- **D-022 Wave 2 stays open; its findings are fixed before it closes (coordinator on Bobby's
  instruction "do a full review … be a perfectionist", 2026-11-14).** Seven independent reviews ran
  on a second machine (`stages/07_review/output/2026-11-14-*.md`). The owed re-review of task 13b
  came back not approved, and the whole-wave review found the protocol safe but not live: a request
  made as the caller hangs up can stay pending for good. The wave closes only after tasks 13c
  (outage path) and 15 (end of call) are implemented, reviewed and gate-green. FOR BOBBY TO CHECK.
- **D-023 A real PostgreSQL server now exists for the proofs (coordinator, 2026-11-14; supersedes
  the "BLOCKED" state of D-020, not its rule).** On Bobby's "set everything up … full permission",
  PostgreSQL 17 was installed with Homebrew and a throwaway cluster created under the git-ignored
  `var/pg17`, listening on loopback only, with no password anywhere (trust authentication for the
  local OS user; the test harness's roles are NOLOGIN). `pnpm test:pg` first ran green there:
  46 proofs in 9 files. D-020's rule still holds: an embedded-database test is never cited as
  proof that PostgreSQL enforces anything. FOR BOBBY TO CHECK.
- **D-024 Rulings for task 13c, the outage path (coordinator, 2026-11-14).** Every turn captured
  in any spool record reaches the stored transcript exactly once, whether or not the call row
  already has turns and whether or not an earlier record for the call was imported; a record line
  leaves the spool only after a run applied its content. A resolved append is never lost to a
  rewrite by another process. A card number split across the outage boundary is redacted in every
  store at replay. A card number split across two fallback answers is never kept as a phone number
  and its read-back is redacted. Simulated and real never share a call row, in either direction.
  A record appended after a torn line is imported. Two replays at once never import a record
  twice (proved on real PostgreSQL). Caller input after the transport ended is screened and kept.
  FOR BOBBY TO CHECK.
- **D-025 No sampling parameter is sent to the language model (coordinator, 2026-11-14).** Both
  adapters sent `temperature`; the installed provider SDK's request type has no such field and the
  provider's reference says the API refuses it. The assertions that pinned the field as sent
  (`tests/contract/llm/anthropic_contract.test.ts`, `tests/contract/reply_judge/anthropic_reply_judge.test.ts`)
  are superseded and rewritten by the test author to assert its absence. Only a clean stop
  (`end_turn`, `tool_use`) is acted on; any other stop reason is an unusable response and no tool
  call from it runs. Not verified against the live API: that needs a key and is Bobby's.
  FOR BOBBY TO CHECK.
- **D-026 Money and lead rulings (coordinator, 2026-11-14).** One maximum for an amount in minor
  units and one for a quantity, equal to what the 32-bit columns hold, refused at the tool boundary
  before any write; an over-limit offer still leaves an owner task. Every configured fee carries a
  currency and a quote never mixes currencies. A configuration that can only yield
  `pricing_misconfigured` is refused at load. An offer above list price is accepted at the list
  price, never above it. Qualification is decided from the whole stored lead. No lead status is
  written that skips a guard; a booking the caller agreed to still commits, and the refused lead
  transition is recorded for the owner. FOR BOBBY TO CHECK.
- **D-027 Rulings for task 15, the end of a call (coordinator, 2026-11-14).** `/end` stays
  lock-free. After a call has ended nothing is proposed, executed or emitted; a turn that was in
  flight is settled when it returns; `propose` refuses an ended call; the start-up pass also closes
  a pending action on an ended call. An agreed action that failed for a reason the caller could
  still fix (a lost slot) is unfinished business at call end unless a later action of the same
  tool was confirmed. A "not heard" report that cannot be stored still clears the wait. An owner
  task never contradicts the stored record. FOR BOBBY TO CHECK.
- **D-028 Model tiers for this session (coordinator, 2026-11-14).** The plan index rule stands:
  every test author, implementer and reviewer is the deep tier; the standard tier does scans,
  document audits and gate runs. Bobby's general instruction of 2026-11-05 (prefer cheaper tiers)
  yields here to his project instruction of 2026-11-13 (code must be watertight), which is later
  and specific.
- **D-029 The 30 automation functions are in the plan (Bobby, in session, 2026-11-14).** "add all
  the functions from these pictures to the implementation plan we need": five screenshots of a
  public list of 30 small-business automations. All 30 are placed in
  `docs/superpowers/plans/2026-11-14-automation-functions-plan.md`. The roadmap changes in one
  way: phase 4 (the follow-up engine) becomes three steps, transactional, relationship and
  campaigns, and gains referral requests, reactivation, seasonal outreach, announcements, offers,
  no-show handling, proactive job status and the cancellation save. K2 gains an optional booking
  link on the missed-call text. Coordinator's calls, FOR BOBBY TO CHECK: the list was restated for
  a construction and resale business, and functions with no equivalent here (12, 22, 23; in part
  11, 13, 14) carry a nearest equivalent that is not built until he confirms it (Q-41); every
  function ships off; campaigns come last because marketing consent differs from transactional
  consent; nothing in this decision is a spec, and each family is specified when its phase starts.

- **D-030 Call caps, the boundary check and a second control for the two worlds (coordinator,
  2026-11-14).** A call with a withheld or unparseable caller ID counts against its own daily
  bucket (`limits.max_withheld_calls_per_day`, placeholder default 50) and not against the shared
  daily cap, so withheld calls can no longer put every caller on the scripted fallback; the two
  caps together bound the spend. The first time any cap trips in a window the owner gets one task
  saying which. Spoofing one customer's number can still cap that customer for the window: a cap
  cannot tell a spoofer from the caller without attestation from the transport, which arrives with
  the live phase; pinned as a known limit. The import-boundary check resolves every specifier as
  Node and TypeScript do, refuses non-literal `import()`, `require` and `createRequire` under
  `src/`, scans every source extension, is transitive from every public root, refuses `eval`,
  `new Function`, `vm`, `worker_threads`, `child_process` and `module` inside the public closure,
  and fails closed on anything it cannot parse or resolve. Because no import check can see a
  registry handed in by start-up code, invariant 1 gets a runtime control as well:
  `createCallSession` and `buildBrainApp` refuse a tool registry whose scope is not `public`, a
  registry must have a known scope, and the public tool list is frozen at module load.
  FOR BOBBY TO CHECK.
- **D-031 Rulings from the reviews of the first two fix tasks (coordinator, 2026-11-14).**
  Money and leads (approved): configured fees share one currency even when `locale.currency` is
  unset; the simulator's fixtures share the money limit; an over-limit offer never overwrites the
  owner task of a pending agreement and gets its own. Real-model edge (not approved until fixed):
  a database server that goes silent mid-query is bounded by a read deadline in the client layer
  and takes the outage path; a value with surrounding whitespace is refused; a duration is plain
  digits; a use-after-close is a programming error, not an outage; health recovers only on a
  successful query; an unterminated tool block is an unusable response; the start-up migration
  runs under the maintenance timeout. A lead's `qualified` guard binds the owner too in this
  phase; an owner override is a decision for the owner-agent phase. FOR BOBBY TO CHECK.

## 2026-11-15: the two computers' decisions brought together

Two computers each recorded decisions from D-022 onward for different things. The second
computer's D-022 to D-031 (above, dated 2026-11-14) were already pushed and are cited by its
documents, so they keep their numbers. The first computer's twelve decisions (dated 2026-11-13,
never pushed) follow as D-032 to D-043, each ending with a line that gives its old number. They are
OLDER than D-022 to D-031 above. Commit subjects `29bac4b` and `05f1380` and the git-ignored
ledgers on the first computer still use the old numbers.

Pairs where the two computers overlap or disagree. Nothing here is settled by the merge; each is
FOR BOBBY TO CHECK, and until he rules the later decision (2026-11-14) is the one followed.
**Settled by Bobby on 2026-11-15 (D-045):** the order of work (the second computer's; first and
fourth pairs below, as far as they concern order), the process (the lighter loop stands; third
pair) and PostgreSQL on the first computer (installed; second pair). The last two pairs are
still his to check.

- D-032 (close wave 2, then the proof track) and D-022 (wave 2 stays open until tasks 13c and 15
  are done). The first computer's triage review asked for two fixes before closing; the second
  computer's deeper reviews found a High liveness defect and did not approve task 13b. D-022 is
  followed: wave 2 is open.
- D-032's open point "the PostgreSQL proofs stay a command Bobby runs" and D-023 (a throwaway
  PostgreSQL 17 cluster with no password, set up on the second computer on Bobby's "full
  permission"). The proofs have run there. The first computer has no PostgreSQL server.
- D-032's lighter process by risk (Bobby, "Yes, both", 2026-11-13) and the 2026-11-14 session,
  which used three deep-tier roles for every fix task and recorded D-028 (model tiers). D-028 is
  about tiers, not the number of roles, so the two do not collide on paper; the second computer
  did not know of the lighter process.
- D-032's proof-track step "model adapters checked against the provider's current API" and D-025
  (no sampling parameter; only a clean stop is acted on). D-025 did part of that step.
- D-042 (task 13b; "the re-review found no speech input ... that returns before screening") and
  the second computer's re-review of task 13b, NOT APPROVED (D-022, D-024). D-042's rule stands;
  its statement that the code meets it is overtaken until task 13c is approved.
- D-038 (an unfinished request is one "not confirmed, not failed") and D-027 (an agreed action
  that failed for a reason the caller could still fix is unfinished business). D-027 narrows D-038.

- **D-032 Proof before more kernel: the order and the lighter process APPROVED by Bobby in session ("Yes, both", 2026-11-13); the other points below still open (coordinator's proposal, after
  Bobby asked for two outside reviews to be taken into the plan).** Devin and Grok reviewed the
  repository at `35252fc` and agree: the code is sound; the risk is that nothing has met a real
  model, a real PostgreSQL server or a real call, and that the per-task process is outweighing
  the product. Proposal in `docs/superpowers/plans/2026-11-13-k1-proof-first-revision.md`: close
  wave 2; make the status documents match `main`; then a proof track before wave 3 (CI; the model
  adapters checked against the provider's current API; one real-model run; the real-PostgreSQL
  proofs; database connection safety; a measured voice spike on a test number); freeze the
  wording lists until real-model numbers exist; a lighter loop for work that touches neither
  authority, money, personal data nor safety. Waiting on Bobby for: the order; the lighter
  process (it relaxes his three-roles-for-every-task instruction); whether a throwaway database
  password in a CI file is allowed under invariant 12; whether negotiation is switched on after
  the receptionist works on real calls (this would amend D-017); a model key, a PostgreSQL login
  and a vendor test number, which only he can supply. Checked before adopting: Devin's "test
  calls count toward the caps" and "audit protections not forced on" are already fixed in code
  (task 13b, migration 0005); he read stale documents, which is itself the finding.
  Approved: the new order (close wave 2; documents made true; proof track before wave 3) and the
  lighter loop (three roles only for commit authority, money, personal data, emergency paths,
  auth and migrations; two roles for adapters, CI, measurement and tooling; one writer for docs;
  at most two fix rounds outside the first group). NOT yet answered, so unchanged: a throwaway
  database password in a CI file (invariant 12 stands: the PostgreSQL proofs stay a command Bobby
  runs); negotiation timing (D-017 stands); PR 2.
  Number before the merge of 2026-11-15: D-022 on the first computer (never pushed under that number).
- **D-033 A judged "agreed" stands only on an allow-list of words (wave 2 task 7; decided by the
  coordinator on Bobby's behalf; for Bobby to check).** A reply not matched by the plain lists
  commits only if the judge says "agreed" and every word is on a fixed 63-word list with three
  positional rules (`src/domain/confirmation/reply.ts`). Reason: a deny list can never be
  complete, and a wrong "agreed" commits something the caller did not agree to while a wrong
  "hedged" costs one re-ask. Cost: true agreements that name anything are asked again; "mm-hmm" and
  "uh-huh" never commit by voice; sarcasm and a misheard digit that lands on a list word remain.
  Never measured against a real model.
  Number before the merge of 2026-11-15: D-023 on the first computer (never pushed under that number).
- **D-034 A spoken report is applied whole or not at all, and a failing embedded report is dropped
  (wave 2 task 8; decided by the coordinator on Bobby's behalf; for Bobby to check).** The turn's
  rewrite, the heard marking and the wait are one transaction, so a report that threw can be sent
  again. A report carried inside the next input that is refused or throws is dropped, audited by
  code only, and the input still runs (invariant 7: never lose the lead). Cost: a report lost to a
  transient error leaves that read-back unheard, so the caller is asked again or goes to the keypad.
  Number before the merge of 2026-11-15: D-024 on the first computer (never pushed under that number).
- **D-035 The model-call cap honours a plain spoken answer (wave 2 task 11; decided by the
  coordinator on Bobby's behalf; for Bobby to check).** Reply-check requests count toward
  `max_model_calls_per_call`. At the cap, a plain "yes" or "no" to a keypad prompt that was
  reported heard is still honoured, because the plain lists need no model call; anything else
  fails closed to the keypad. The plan would have hung up on a caller who had heard the prompt and
  agreed.
  Number before the merge of 2026-11-15: D-025 on the first computer (never pushed under that number).
- **D-036 Only the exact keypad digit acts (wave 2 task 12; decided by the coordinator on Bobby's
  behalf; for Bobby to check).** A keypad entry commits or declines only if, trimmed, it is exactly
  "1" or "2" followed by zero or more "#" and no longer than 32 characters (`decisiveDigit`).
  Anything else, such as "a1", is "other digits". Cost: a transport that pads or decorates the
  digit gets the read-back repeated; the transport contract must say what it sends.
  Number before the merge of 2026-11-15: D-026 on the first computer (never pushed under that number).
- **D-037 Caller details are never stored mid-call; the decision is made once at the end (wave 2
  task 13; decided by the coordinator on Bobby's behalf; for Bobby to check).** A details action
  closed by the system mid-call (lapse, never heard, commit refused as expired) raises the review
  task at once, saying nothing is stored; the store-or-not decision is made at the call's end by
  the latest details action, so details the caller later rejected are never stored. Cost: if the
  process dies after such a close and the call is never ended, the details are in the call record
  and the task, not on a contact.
  Number before the merge of 2026-11-15: D-027 on the first computer (never pushed under that number).
- **D-038 Every unfinished request is named (wave 2 task 13; decided by the coordinator on Bobby's
  behalf; for Bobby to check).** At every end path each tool whose latest action did not finish
  (not confirmed, not failed) is named in one follow-up task, not only the latest action of the
  call; close and settle run in one transaction, so a crash leaves the row proposed and the next
  start-up retries (invariant 7).
  Number before the merge of 2026-11-15: D-028 on the first computer (never pushed under that number).
- **D-039 Unverified phone values never go over an existing number or take one from another
  contact (wave 2 task 13; decided by the coordinator on Bobby's behalf; for Bobby to check).** When
  the contact already has a verified or raw number, or the number would move from another contact,
  no unverified phone value is stored; it stays in the call record and the review task says some
  details were not stored. Cost: a new unverified number for a known contact lives only in the call
  record and the task until someone confirms it. Wave 3 is told `phoneRaw` needs a verified marker.
  Number before the merge of 2026-11-15: D-029 on the first computer (never pushed under that number).
- **D-040 A periodic sweep closes orphaned read-backs, and one brain per database is assumed (wave 2
  task 13; decided by the coordinator on Bobby's behalf; for Bobby to check).** Start-up and the idle
  sweep close the pending actions of open calls with no session in this process; the periodic pass
  skips a call active within `idle_session_ms`. A second brain on the same database would void the
  first one's read-backs; this is documented in the runbook and `docs/limitations.md`, and listed
  for K2.
  Number before the merge of 2026-11-15: D-030 on the first computer (never pushed under that number).
- **D-041 Simulated calls are excluded from the caps by the `is_simulated` flag (wave 2 task 13b;
  decided by the coordinator on Bobby's behalf; for Bobby to check).** The flag is false on the HTTP
  start path and cannot be set by a caller or transport; rows marked true are not counted. The
  provider value was rejected as the test because the start body accepts any provider string, so a
  real call could claim to be the simulator and escape both caps.
  Number before the merge of 2026-11-15: D-031 on the first computer (never pushed under that number).
- **D-042 An outage never silences or downgrades an emergency (wave 2 task 13b; decided by the
  coordinator on Bobby's behalf; for Bobby to check).** The emergency check runs first in a turn,
  before any database access; the spool record carries an optional `urgent` flag and replay raises
  the urgent task; a keyed all-digit emergency number of three or more digits (for example 911)
  triggers the emergency path, which can raise one urgent task from a mis-keyed entry (the cost). Early
  exits that used to drop a caller's words unscreened now screen them first; the re-review found
  no speech input or keyed emergency number that returns before screening (exceptions: blank or
  silent input, input after the call ended, and a plain yes or no to the cap prompt).
  Number before the merge of 2026-11-15: D-032 on the first computer (never pushed under that number).
- **D-043 Read-back fragments get a shape check but no further wording filter (wave 2 task 4;
  decided by the coordinator on Bobby's behalf; for Bobby to check).** A model-supplied name or
  address must have the shape of one and pass the frozen guard with an empty ledger; a bare leading
  street number is exempt. Disguised commercial phrases inside a fragment can still be read back
  (listed in `docs/limitations.md`); each new filter costs false refusals and the design's answer is
  to measure with a real model.
  Number before the merge of 2026-11-15: D-033 on the first computer (never pushed under that number).
- **D-044 An unknown tool name is never stored (coordinator, 2026-11-15; finding F2 of the first
  computer's triage review).** When the model calls a tool the registry does not know, the
  `tool_unknown` audit row carries the name's length and the scope, never the name, whatever its
  shape. Before, a name that looked like a tool name (`[a-z_][a-z0-9_]*`, up to 64 characters) was
  stored verbatim; the model invents that text from what the caller said, so a caller's name or
  number could land in the append-only audit table, which no erase can reach. Cost: the audit no
  longer shows which made-up tool was tried, only that one was and how long its name was.
  FOR BOBBY TO CHECK.
- **D-045 Bobby's rulings on the order of work, the process and PostgreSQL (Bobby, 2026-11-15).**
  His words, quoted in full as they were relayed to this session by the coordinating session (he
  spoke there, not here): "Yeah, push the branches from the other computer. Uh, let's go with the
  other computer's wave 3 to 5 first. Uh, But yeah, keep you can keep doing the proof, the lighter
  loop. Uh, and yeah, you install the PostgreSQL. Uh, Just start the session and ask it to keep
  working until it's done." and "Make sure all the, but start a new session, not this one, or talk
  to it, and make sure that 30 new automation functions are all there."
  What this decides:
  1. **Order of work: the second computer's** (D-022, D-029 and the order-of-work table of
     `docs/superpowers/plans/2026-11-14-automation-functions-plan.md`): fix the review findings,
     close wave 2, then waves 3 to 5 and K1 acceptance with one real-model evaluation at
     acceptance; then K2, phase 3, phase 4 (engine, 4a, 4b, 4c), phase 6. This replaces the
     ordering part of D-032 (a proof track BEFORE wave 3). The rest of D-032 stands.
  2. **Process: the lighter loop by risk stands** (D-032): three roles only for commit authority,
     money, personal data, emergency paths, auth and migrations; two roles for adapters, CI,
     measurement and tooling; one writer or runner for docs and gate runs; at most two fix rounds
     outside the first group. Every code, test and review agent on the deep tier (D-028).
  3. **PostgreSQL is installed on the first computer too**, as a throwaway cluster the way D-023
     did it, with no password and no login created by an agent (invariant 12).
  4. **The four task branches** (`task/outage`, `task/model_edge`, `task/hanging`,
     `task/caps_boundaries`) are to be pushed from the second computer. That can only be done there.
  5. **All 30 automation functions stay in the plan.** Every file-level plan for a wave or phase
     names, by number, each function the automation plan assigns to it; none is dropped or merged
     away without his word. Functions 12, 22 and 23 still wait for his confirmation.
  **Not decided:** pushing `k1/kernel` from the first computer. He named only the other computer's
  branches; nothing is pushed from here until he says so.
  **A reading, not his decision (the coordinating session's, followed here):** "you can keep doing
  the proof" is taken to mean that proof items which are cheap and collide with nothing (the CI
  workflow file, the PostgreSQL proofs) may go on alongside, but no longer come before wave 3.
  The real-model run (P3) and the voice spike (P6) therefore wait for K1 acceptance and K2 unless
  he says otherwise.
- **D-046 A CI workflow file, written and reviewed but never run (coordinator, 2026-11-15; two
  roles under D-032 and D-045).** `.github/workflows/ci.yml` runs on push and pull request only,
  with a read-only token, no secret, and every action pinned to a commit hash: the gate
  (`pnpm check`, `pnpm sim:all`), the secret scan (gitleaks 8.30.1, checksum verified before
  unpacking), `pnpm audit`, and the real-PostgreSQL proofs against a `postgres:17` service pinned
  by digest. `tests/security/ci_workflow.test.ts` pins the file's exact shape. Rulings inside it,
  each FOR BOBBY TO CHECK:
  1. `pnpm audit --prod` fails on any advisory in a shipped dependency; `pnpm audit --audit-level
     high` fails on a high or critical one anywhere. A plain `pnpm audit` would be red from the
     first run on one moderate advisory in a development-only chain (esbuild through drizzle-kit).
  2. The PostgreSQL service uses trust authentication with no password and the image's default
     role; no agent chose or typed a credential (invariant 12). Its port is published as
     `5432:5432`, the documented form, so the passwordless server listens on the runner's
     interfaces for the life of the job. Accepted; the host-address form has not been seen to run.
  3. A superseded run of the same branch is cancelled, on `main` too.
  **What this is not:** proof that CI works. The file has never run on GitHub, and pnpm 10.33.4
  (the pinned version) has never run this repository. It starts running the moment a commit that
  contains it is pushed; on a private repository that uses the account's Actions minutes, which is
  why the push needs Bobby's word with this named. A repository setting only he can change:
  require approval before a workflow runs for an outside contributor's pull request.
- **D-047 Pushing `k1/kernel`: Bobby's word, the push GitHub refused, and a reading of how far
  his word goes (2026-11-15; relayed by the coordinating session, which holds his words).** Asked
  "Push the 3 local commits, which starts CI on GitHub for the first time?", he answered: "Yes,
  push them, And no need to keep asking, just keep doing what you need to do to finish the
  project."
  1. **What happened.** The coordinating session pushed `cd00519..fb56bf1` as a plain
     fast-forward, without force. GitHub refused it: the signed-in account's token may not create
     or update a workflow file (it lacks the `workflow` scope). Origin `k1/kernel` is unchanged at
     `cd00519`. Granting that scope is an interactive sign-in step and is Bobby's alone (invariant
     12); he has been asked to run `gh auth refresh -h github.com -s workflow`.
  2. **Not done, on purpose.** No switch to another signed-in account, no rewriting of history to
     drop or reorder the CI commit `cad23f9`, no force.
  3. **A reading, not his decision (the coordinating session's, followed here):** fast-forward
     pushes of `k1/kernel` to origin, without force, no longer need a fresh yes each time, and
     work need not stop to check in between tasks. The reading does NOT cover: a force push,
     merging into `main`, a deploy, a vendor or paid account, an API key, a real call, creating a
     login or credential, opening any `.env*` file, or deleting anything. Those keep their gates.
     FOR BOBBY TO CHECK.
- **D-048 `k1/kernel` pushed to `3efd65b` on Bobby's word typed in the session; the first CI run
  started no job (2026-11-15).** He typed "Yes, push", ran the sign-in step that adds the
  `workflow` scope himself, then typed "Done, push now". The push was a plain fast-forward
  (`cd00519..3efd65b`). GitHub then refused to start any of the four CI jobs (run 43804262695):
  "recent account payments have failed or your spending limit needs to be increased". No step ran,
  so D-046's "what this is not" still holds in full: nothing about the workflow, the gate on a
  runner, or pnpm 10.33.4 has been observed. Settling the account's billing is his alone
  (invariant 8). He also wrote "do whatever it is you need to do to finish this plan"; it is
  taken as "keep going without check-ins" and lifts none of the gates listed in D-047.
- **D-049 Bobby's direction for the project from here: a council decides and audits; he is to be
  out of testing; installs are allowed; features are to be current (2026-11-15, typed in the
  session).** His words, in order:
  "this is your codebase and you will maintain it for a long time, do what it is you need to
  finish this project to the point where i am not needed for testing, use llm council to figure
  out what is needed to do and i also want you to remember this is an ai native app that will be
  guided and run by ai so use karpathys llm council repo to decide how to go forward and audit
  what you have done so far and make sure the 30 automations are present and refined and think of
  anything else that might be needed by researching and reassessing what youre doing"
  "you have permission to install whatever you need and do whatever you need to push this project
  to the cutting edge of whats possible for the needs of this project make sure that all our
  features are cutting edge and up to date with the current bleeding edge"
  1. **Decided by him:** direction and audits come from an LLM council in the three stages of
     Karpathy's `llm-council` (independent first opinions, anonymous peer ranking, a chairman's
     synthesis); the goal is a product that AI can test end to end without him; the product is
     AI-native (guided and run by AI); the 30 automation functions must be present and refined;
     tools and dependencies may be installed without asking.
  2. **How the council is run here, and why it is not the repository itself (the coordinator's
     ruling, FOR BOBBY TO CHECK):** Karpathy's application sends each question to several vendors'
     models through one outside routing service and needs a key for it, which only Bobby can
     create (invariant 12), and it would send this repository's contents to those vendors. Until
     he creates such a key and says the contents may go there, the council runs the same three
     stages, with the same ranking prompt and the same averaging of ranks, on four Claude models
     as members, each with read access to the repository and web search, and the coordinating
     session as chairman. That is less diverse than a cross-vendor council; the record says so.
  3. **A reading, not his decision:** "install whatever you need" covers local tools and
     dependencies on this computer, each recorded. It does not lift: creating a vendor or paid
     account, an API key, a login or any credential; opening an `.env*` file; a deploy; a real
     call or message to a real person; a force push; a deletion. "Not needed for testing" is the
     target for the machinery; the first creation of keys and accounts stays his until he changes
     invariant 12 himself.
- **D-050 The council's direction is adopted (2026-11-15; under D-049, where Bobby said the
  council decides how to go forward). Record: `docs/council/2026-11-15-direction/README.md`.**
  Four members answered one question independently, ranked each other's anonymised answers
  (average ranks 1.50, 1.75, 2.75, 4.00) and the chairman wrote the final answer. What changes:
  1. **Order of work (changes D-045's order; FOR BOBBY TO STRIKE if he disagrees).** The
     evaluation harness (a caller played by a model, graded by code on the database end state,
     then by a calibrated judge) is built now. The first real-model run happens as soon as the
     model edge is fixed and a key exists, not at K1 acceptance; the voice spike follows; waves 3
     and 4 are then cut to what the measurements show. Wave 3 still lands before any real
     customer. His words in D-045 put waves 3 to 5 first; the deferral of the real-model run was a
     reading, and that reading is withdrawn.
  2. **The four absent branches get a limit: 2026-11-18.** Until then, work here stays in new
     files that cannot collide. After it, they are rebuilt here test-first: model edge, caps and
     boundaries, outage path, end of call. Wave 2 is not closed by declaring open items known
     limits (invariant 7).
  3. **The 30 functions become a typed registry with a counting test**, each with trigger, data,
     consent, stops, cap, switch and proving scenario. 12, 22 and 23 are refined, not dropped
     (FOR BOBBY TO CHECK): a lapsing product hold; a check-in plus a yearly maintenance reminder;
     a job anniversary with no offer. "Invoice reminders" (design, phase 4) is restored; the
     plan's "nineteen builds" is corrected to 18.
  4. **What stops:** detailed plans and plan reviews for waves that cannot start; review rounds
     for document-only changes; hand-written truth passes; hardening rare paths before a real
     call; single decisions queued for him (they are batched with defaults).
  5. **Not adopted:** replacing the reply judge with a claim the model emits (invariant 3).
  6. **What only he can do** is one sitting, listed in the record: push the branches, settle or
     waive the hosted CI, a spend-capped model key no agent reads, voice and messaging accounts
     with two test numbers, a bounded standing grant written by him into `CLAUDE.md`, and the
     batch of defaults.
- **D-051 The first recorded run of the local CI stand-in failed its secret scan on an invented
  test value; one fingerprint is ignored, history is not rewritten (coordinator, 2026-11-16; FOR
  BOBBY TO CHECK).** `pnpm ci:local --record` at `ef3926a`: gate, audit and PostgreSQL proofs
  passed; the secret scan found one item in the four new commits: a made-up token in a test of
  the stand-in's own redactor (`tests/unit/cli/ci_local.test.ts:1263`, rule `generic-api-key`).
  It is not a secret. The failed line stays in `docs/status/gate_runs.jsonl` as the record of
  what happened. Rulings: (1) the fixture is rewritten so it no longer matches; (2) the one
  historical finding is ignored by its exact fingerprint in `.gitleaksignore` (commit, file,
  rule, line), which is narrower than the path allowlist used once before in `.gitleaks.toml`;
  (3) the four unpushed commits are not rewritten to remove it, because the standing rule is no
  reset and no rebase; (4) nothing is pushed until a recorded run on a clean tree is green.
- **D-052 The owner's side starts as a tool server with an approvals inbox; nothing an agent
  sends can approve (coordinator, 2026-11-16, under D-050 step 10; FOR BOBBY TO CHECK).**
  Specification: `docs/superpowers/specs/2026-11-16-owner-tool-server-and-approvals.md`; review:
  `stages/07_review/output/2026-11-16-owner-tool-server-spec-review.md`. Rulings in it:
  1. Over the agent connection the server only reads, proposes, declines and switches
     unprotected functions off. Every other change is an approval answered by the owner himself
     against a frozen hash of what was proposed.
  2. "Doing less" is not harmless: switching off emergency routing or any function whose absence
     can lose a lead (10, 1, 26, 6, 21, 30, 19, 17, 16) needs his approval, and every switch-off
     raises a task for him.
  3. The approvals console is not a boundary against code running as his own OS user. No model
     client connects until the runtime is separated from the server and the repository (another
     OS user or machine); until then only a hand-driven client with no shell or file tools.
  4. Customer numbers and emails are masked in what an agent reads; unmasking one contact is an
     approval. Which model providers may receive names, addresses and transcripts is his decision
     and counsel's question.
  5. Only the pure rules are built now (new files); the rest waits for the frozen files.
- **D-053 The limit on the absent branches is brought forward to 2026-11-16; the stranded wave 2
  work is rebuilt on the first computer (coordinator, 2026-11-16, under Bobby's words typed that
  day: "make the resonable decisions for your questions and just dont stop until youre done and
  refined", "do not ask me for further questions").** D-050 set 2026-11-18 as the day after which
  the model edge, the caps and boundary work, the outage path and the end of call are rebuilt here
  if `task/outage`, `task/model_edge`, `task/hanging` and `task/caps_boundaries` have not reached
  the remote. On 2026-11-16 they had not (`git ls-remote --heads origin`), nearly every remaining
  step waits for the files they change, and the question "wait or rebuild" was the coordinator's
  open question to him. Ruling:
  1. Rebuild now, test first, in the council's order, in four lanes with their own worktrees and
     local branches named `rebuild/*` (never `task/*`, so nothing collides by name if he pushes
     the others later). Process by risk as in D-032 and D-045; every agent on the deep tier.
  2. The model-edge rebuild is wider than the absent branch: it also covers thinking and effort,
     `max_tokens` sizing, every stop reason, strict tool definitions and the reply judge (the
     council's step 5), checked against the provider's current reference.
  3. If the `task/*` branches reach the remote later: `k1/kernel` stays the line. Their tests are
     read; any proof they hold that this line lacks is ported as a new failing test first; their
     implementation is not merged over this one. Nothing on the other computer is deleted by an
     agent.
  4. Cost accepted: some work approved on the other computer (`r1-model-edge`) is done twice.
  FOR BOBBY TO CHECK (he can strike it; the rebuild is local commits and fast-forward pushes of
  `k1/kernel` only).
- **D-054 The model edge's rulings (coordinator, 2026-11-16; under D-053; FOR BOBBY TO CHECK).**
  Detail and the findings behind each: `stages/07_review/output/2026-11-16-model-edge-review.md`
  and `stages/05_implement/output/2026-11-16-model-edge.md`. Rulings:
  1. No sampling parameter is sent by either adapter.
  2. Thinking and effort are set per model from one capability table, with `low` as the default
     effort for the receptionist and the judge (`LLM_EFFORT`, `REPLY_JUDGE_EFFORT`).
  3. The model only ever sees what was spoken. When a message's spoken text differs from what the
     model wrote, its spoken form is sent back and its reasoning is dropped from there on.
  4. An empty model round is unusable only when the model is the only responder to the caller's own
     words and nothing has been said in the turn. (The first wording retried rounds in which code
     had already answered, and four conversation fixtures failed the gate.)
  5. Refusal fallbacks are on by default (`LLM_REFUSAL_FALLBACKS`).
  6. The spend meter charges the dearest model in the chain; a serving model outside the chain is
     charged at its own price.
  Nothing here has run against the real API. FOR BOBBY TO CHECK (he can strike any of it).
- **D-055 The database edge's rulings (coordinator, 2026-11-16; under D-031 and D-053; FOR BOBBY TO
  CHECK).** Detail: `stages/07_review/output/2026-11-16-db-edge-review.md`. Rulings:
  1. Limits and defaults for a live call: connect 2 s, statement 3 s, lock 1 s (below the
     statement timeout), read deadline 4 s, idle in transaction 5 s, maintenance 300 s for the
     offline commands. Table: `docs/database_roles.md`.
  2. A lock timeout and a statement timeout stay on the outage path for the caller (the lead is
     kept) but do not mark the database unhealthy.
  3. Driver errors are cleaned at the client's boundary, and every command prints a failure as
     class and code only.
  4. A connection the client has marked lost never goes back into the pool; it is always released
     for removal.
  5. The call-row lock takes `for no key update`.
  FOR BOBBY TO CHECK. Nothing was run against a deployed database.
- **D-056 The import-boundary check (coordinator, 2026-11-16; under D-030 and D-053; FOR BOBBY TO
  CHECK).** Detail: `stages/07_review/output/2026-11-16-boundary-check-review.md`. Rulings:
  1. Two rulings on the reader. This was the third hand-written reader to fail on the same class of
     defect, so imports are read by the parser that runs the code (the esbuild `tsx` uses, loaded
     from `tsx`'s own tree and checked against the lockfile), with the lexer as a second reader.
     Code-loading words are also looked for in esbuild's printed output.
  2. The rules apply to the union of the two readers.
  3. An allow-list of packages per layer replaces a deny-list.
  4. No file's import closure may hold both worlds; owner files are exempt, because invariant 1
     forbids the public world reaching owner code, not the reverse.
  5. Under `src/` only TypeScript modules are allowed.
  6. Named exceptions are a pinned table (one entry: the word `eval` in `src/cli/eval_live.ts`),
     never for a file of the receptionist, the public tools or the brain app.
  7. What a static check cannot see is registered in `docs/limitations.md`, and D-030's run-time
     control exists for it.
  FOR BOBBY TO CHECK.
- **D-057 The call caps and the run-time control (coordinator, 2026-11-16; under D-030 and D-053;
  FOR BOBBY TO CHECK).** Detail: `stages/07_review/output/2026-11-16-w2-r3-caps-and-scope-review.md`
  and `stages/04_failing_proof/output/2026-11-16-w2-r3-caps-and-scope-proofs.md`. Rulings:
  1. A correction of the coordinator's own brief. The brief asked that the run-time control refuse
     a registry holding any tool outside the public list, which is stricter than D-030 and broke 15
     existing tests. Withdrawn. The control checks that the registry is genuine and that its scope
     is a known, unchangeable `public`, not membership in the public list.
  2. The count has no upper bound on start time, so a call counts every stored row of its bucket in
     the window. A burst may be capped slightly early, which fails closed.
  3. The alert takes its lock without waiting, sets no limits of its own, and `end()` never waits
     on it. Alerts in flight are drained, with a bound, when the app closes.
  4. A forward clock jump over-capping callers is a registered limit with a runbook step, not
     fixed.
  FOR BOBBY TO CHECK.
- **D-058 Process rulings of the stranded-work rebuild (coordinator, 2026-11-17; FOR BOBBY TO
  CHECK).** Record: `docs/sessions/2026-11-16-rebuild-stranded-wave2.md`. Rulings:
  1. A lane is not called approved before the full gate has run on it. The first merge of the model
     edge was refused by the gate (four conversation fixtures) after the lane and its review had
     both been called approved.
  2. A test that can fail from machine load alone is a defect. A per-test timeout is a guard
     against hanging, not an assertion.
  3. Agents never stop or signal processes by name or pattern; they stop only child processes whose
     pid they hold. A test worker was killed twice by a signal from another lane's agent.
  4. The three safety rules from the incidents of 2026-11-16 stand: work only inside the lane's
     worktree; scratch work is real copies outside any checkout, never symlinks; destructive
     commands use absolute paths and a guarded `cd`, with no `rm -rf` on a relative path.
  FOR BOBBY TO CHECK.
- **D-059 The turn identity rule (coordinator, 2026-11-17; under D-024 and D-053; FOR BOBBY TO
  CHECK).** Record: `stages/07_review/output/2026-11-16-w2-13r-outage-review.md` ("Ruling: turns
  carry their stored identity", sharpened) and the outage proofs record (OP-24 to OP-28). Rule:
  every turn gets its id when the session creates it, from the id port; the live write uses that id
  as the row's id; the spool record carries it for every turn; at replay a turn is matched to a
  stored row by id only. An id that is a row of this call is that row (rewritten only if the
  record's text is a card redaction of the stored text; never duplicated); an id not in the
  database is inserted with that id; an id of another call, of this call's row of the other role, a
  malformed id or a repeated id is not trusted and the turn is treated as having none; a turn with
  no id (an older format) is stored unless an identical turn (same role and text) of the call is
  already there. Why: three of the four reviews of the outage path found a defect in the same
  place, replay inferring from text which stored row a spooled turn belongs to (by position, then by
  "one is a redaction of the other" with a budget, then with a cheap rule, then with a skeleton).
  Each fix closed its finding and the next review found a narrower one: lost words, masked ordinary
  numbers, cross-session rewrites. An id made once at creation is the only name that does not
  depend on what the text looks like, and it also closes two gaps found by the test author (a replay
  run in the middle of a call; a commit whose reply was lost). Alternative rejected: matching by a
  content digest alone, which cannot tell two identical turns ("yes" twice) apart and cannot see
  that a redacted row is the same turn as its unredacted text. Consequences: the comparison budget,
  the redaction-pair pass, the cheap rule and the skeleton were removed; a card split between two
  sessions of one call is a known limit (KL-1, KL-2: no session loads stored turns on resume).
  Tested in simulation and on a local PostgreSQL 17 server (300 rounds per variant of a live write
  racing a replay on one turn id, nothing lost, nothing doubled); never in a real call.
  FOR BOBBY TO CHECK.
- **D-060 Captured digits live in exactly two places, with migration 0006 (coordinator, 2026-11-17;
  under D-024; FOR BOBBY TO CHECK).** Record: the outage review (GR-1 to GR-3, HR-1 to HR-4), the
  outage proofs record (OP-30 to OP-33, round 5). Rule: captured digits live in the transcript turn
  (redacted by its id) and in the contact's phone fields, and nowhere else. A confirmed phone, raw or
  E.164, is never overwritten by an unverified save and never withdrawn; an unverified phone proven
  to be part of a card is always withdrawn, whatever else the contact holds; no task title, body or
  audit payload holds captured digits (an unreadable phone, name or email is described and pointed
  to the transcript); card redaction applies to every captured field at import; the need line of a
  callback task hides number sequences of seven or more digits. Why a migration: round 4's fix for
  "a confirmed number is never withdrawn" was too wide (once any number was confirmed, card digits
  saved later were never withdrawn: GR-1), and the round 5 author showed the defect is older: nothing
  recorded whether a raw phone was confirmed, so in the shipped configuration a second, ordinary
  number given after a confirmed one overwrote the confirmed raw number. A per-field marker was the
  only way to tell the two cases apart. `0006_contact_phone_raw_verified_at.sql` adds the nullable
  `contacts.phone_raw_verified_at`; nothing is rewritten and no grant changes. Consequence: a raw
  number confirmed before `0006` counts as unconfirmed (no backfill is possible, because nothing
  recorded the confirmation); no deployment exists, so no real record is affected. Registered, not
  fixed: HR-1 (High) to HR-4, and the limits in `docs/limitations.md`. FOR BOBBY TO CHECK.
- **D-061 The end of a call (coordinator, 2026-11-17; under D-027 and D-024; FOR BOBBY TO CHECK).**
  Record: the end-of-call proofs record (EC-1 to EC-16) and the outage review (ER-1 to ER-8). Rules:
  the end request takes no lock and never waits behind a turn in flight; after the end nothing is
  proposed, executed or emitted, and a turn in flight is settled when it returns, its words stored
  as a row whose kind is not speech; a confirmation commit refuses an ended call under the call's
  lock, and the agreed action becomes unfinished business with one owner task; a pending action on an
  ended call is closed at the end, at start-up and by the idle sweep; late input is accepted for a
  grace period (`late_input_grace_ms`, default 60,000 ms by the services' clock, from the end, not
  sliding) with 202 `call_ended`, then refused with 410 and a logged `late_input_refused`, and 404 for
  an unknown call; every spool append and capture retry is bounded at 10 s by an injected timer; a
  capture whose spool write failed is kept in memory and retried on the brain's tick (database first
  when it is back) and given up at 30 minutes after a last try, with error-level logs and no caller
  data; the keeper holds at most 500 ended calls. The grace is an optional `limits` field of the
  brain app, not a business setting, and the brain command does not pass it (a choice the proofs
  author made and the coordinator accepted; whether it should be configuration is for Bobby).
  Nothing was run in a real call. FOR BOBBY TO CHECK.
- **D-062 The loop's stop: the call-path lane was continued past three failed rounds (coordinator,
  2026-11-17; FOR BOBBY TO CHECK, he may overrule).** The rulebook (principle 18) sends a loop to a
  human with the evidence after three failed verification rounds. The call-path lane failed four
  (rounds 1 to 4 each ended "not approved"). The coordinator continued under Bobby's instruction not
  to stop and not to ask (the review record dates it 2026-11-16; D-053 quotes his words of that day),
  for two reasons written down so he can overrule them: no round repeated a failure (each closed
  everything before it and found something narrower: lost words, then masked numbers, then
  cross-session matching, then where captured digits are copied), and the lane as it stood was better
  than the kernel branch on every finding (the kernel branch still had R13B-1 to R13B-9, W2-1 to
  W2-4 and F1 open). Round 5 was declared the last; a check limited to GR-1 to GR-3 and the
  migration followed; the lane was merged as `b8ac220` with the verdict "approved with fixes" and
  everything still open written into `docs/limitations.md` (HR-1 to HR-4 and the registered limits).
  Wave 2 is not called closed while HR-1 (High by the rule) is open; its task (three roles) follows
  the merge. FOR BOBBY TO CHECK: he may overrule.
- **D-063 The call path's superseded tests, and a rule for refinements (coordinator, 2026-11-17; FOR
  BOBBY TO CHECK).** Test authors, not implementers, changed the following existing assertions; the
  reasons are in their proofs records. (1) End of a call, on the coordinator's ruling: the late input
  after `/end` that was a 404 is 202 `call_ended` with the words stored
  (`tests/integration/http/brain_spoken_end_sweep.test.ts`, test 1); an input waiting behind a report
  when `/end` arrives "writes nothing" became "is screened and kept: never spoken, no model call, no
  tool" (same file, test 2); silence after `/end` is 202 and stores nothing
  (`tests/integration/http/brain_calls.test.ts`); a mid-call review task that a later confirmation
  made untrue is no longer allowed to remain (`tests/unit/receptionist/details_never_stored_mid_call.test.ts`).
  (2) After round 2 and task 15 were implemented, the author edited three tests a newer ruling
  contradicted (`d03d8bf`): an existing test that an ended call's proposed row is never touched
  (superseded by EC-4); a held-out regression test that input after `/end` is refused with a 4xx
  (superseded by EC-8); and two of the author's own round 1 tests that proposed on a call the replay
  had already closed, which EC-3 refuses, were rebuilt on a sequence that can really happen; one
  order of the callback-task proof was dropped with a comment, because "the replay writer first, then
  the follow-up" cannot happen (replay ends the call it imports). (3) Round 4: four assertions on
  record turns were updated to expect the turn's id (`w1_finalize_failure`, two tests;
  `w1_greeting_failure`; `w2_13b_spool_once`), and the outage author rewrote its own OP-17 and OP-20
  for the identity rule. (4) Round 5: the one existing test that lists the columns an old database
  lacks (the schema gate test) was updated to expect `contacts.phone_raw_verified_at` (migration
  `0006`). Not superseded: an assertion that no row is marked interrupted after the end stands.
  The records number the end-of-call edits differently (four in the proofs record, "three" and "four"
  in the session log's two entries); the list above is the union of what they name. **The ruling: a
  refinement asked for after the proofs are frozen needs its own pins before the merge.** The
  coordinator asked for the need-line refinement (ordinary numbers kept, sequences of seven or more
  digits hidden) after round 5's proofs were frozen; the first version hid every digit, so "2
  bathrooms" lost its number. It was pinned only afterwards (49 tests at `3cb8684`, each shown to fail
  under its mutation, after the reviewer's mutation sweep found 13 of 23 surviving). That order was
  the coordinator's slip, recorded in the session log; from now on the pins come first. FOR BOBBY TO
  CHECK.
- **D-064 The line-owner move never drops a confirmed number: five cases and the locks (coordinator,
  2026-11-17 and 2026-11-18; under D-060 and D-062; FOR BOBBY TO CHECK).** Record:
  `stages/04_failing_proof/output/2026-11-17-w2-hr1-line-owner-move-proofs.md`, `...-round1-fix-proofs.md`
  and `2026-11-18-w2-hr1-round2-pins.md`; the reviews `stages/07_review/output/2026-11-17-w2-hr1-review.md`
  and `2026-11-17-w2-hr1-round1-check.md`. The rule: when a call from line N saves N for contact B
  while contact A holds N, A keeps every confirmed number it held.
  - Case 1 (A has no raw number) and case 4 (A's raw number differs and is unconfirmed, and N is
    confirmed): A's raw number becomes N, with N's confirmation time.
  - Case 2 (A's raw number is N as the same text; the same text only): the raw number stays, and its
    marker is the raw number's own or N's.
  - Case 3 (N is unconfirmed on A): A keeps its raw number.
  - Case 5 (A holds two confirmed numbers): the move does not happen. B keeps its own confirmed raw
    number and N stays on the call row only, for a confirmed and an unverified save alike.
  - Two saves at once must both succeed.
  The locks, in this order: the call row; an advisory lock on a hash of the number (no digits reach
  `pg_locks`); the call's own contact row; the number's other holder's row; then plain writes. The
  card-digit withdrawal also reads its contact under a row lock. The implementer added that lock
  without a proof; the reviewer reproduced the race on the round's base, and it was pinned before the
  merge, by the rule of D-063. Why the locks: the review reproduced on PostgreSQL 17 an unverified
  save, decided on an unlocked read, replacing the confirmed number the move had just given A. Found
  fixed without being named: on the base, a move that waited on an erased contact wrote the number
  back onto the erased contact. Consequences registered, not fixed: three deadlock cycles (two
  crossing saves, H1R-6; an erase against a save or a withdrawal on the erased contact's call,
  H1C-1; an import that settles with a second number against a save of that number): PostgreSQL
  aborts one side, nothing is half-written, the tool path tells the caller it did not go through and
  raises a callback task, and there is no retry. Also registered: H1R-7 (a confirmed save of a new
  number replaces the same contact's confirmed number of that kind), H1R-8 (the release audit says
  `line_owner_confirmed` on an unverified save), and case 5 makes a new contact, with a duplicate
  task, for every later call from that line. Layer: tested in simulation on this computer (the
  embedded database and a local PostgreSQL 17 test server); never a real call or a deployed
  database. FOR BOBBY TO CHECK.
- **D-065 Captured digits: the replay order, the withdrawn sentence, digit words, and the need line
  (coordinator, 2026-11-17 and 2026-11-18; under D-060; FOR BOBBY TO CHECK).** Record: the HR lane's
  proofs and reviews named in D-064. Rules:
  1. An earlier attempt's capture is never applied after a later attempt of the same session. The
     record's attempt number, capped at 999,999, is written on the import and merge audit rows.
  2. The fixed sentence "A phone number was given and then withdrawn because it matched payment card
     digits; see the call's transcript." goes once on each open or in-progress callback task of the
     call. It is added only for a number that was CAPTURED and then withdrawn, never for a candidate
     that was only read back (ruled when the review showed the two modes differ). It is the same in
     spool mode and with the database up. A new optional boolean `phone_withdrawn` on a spool record
     carries that fact; it is trusted from the local spool file, so a hand-made record can only add
     the sentence or remove the "could not be read" line.
  3. Digit words are read from the parser's own list only, and no read-back is offered for a
     candidate that is not digits. This was an older flaw, fixed here because it loses a lead: a
     caller saying "constructor", at a construction company, was read as a phone number.
  4. A fallback name is cut before a decimal digit of any script or before two or more consecutive
     digit words.
  5. The need line hides digit sequences of seven or more digits joined across spaces, the ruled
     punctuation and the word "and", with a run of leading "(" or "+" inside the mark, on the first
     8,192 characters of the summary (card redaction first).
  Accepted and registered: the over-masking (amounts of a million or more written with commas, year
  ranges, a unit number next to a street number: the rule fails closed and the transcript keeps the
  words); the separators and spellings the rule does not join; N1 (card redaction slows with the
  square of a long run of spaced digits). Layer: tested in simulation on this computer only.
  FOR BOBBY TO CHECK.
- **D-066 Superseded tests of this wave (coordinator, 2026-11-17 and 2026-11-18; under D-063; FOR
  BOBBY TO CHECK).** Changed by test authors on the coordinator's rulings, never by an implementer
  of a three-role lane:
  1. Seven pins in the HR lane: the OP-36 pin for case 4; four "kept" pins and the "two marks" pin
     of the long-number rule in `w2_13r6_mask_long_numbers.test.ts`; the KL-5 known-limit test in
     `w2_13r6_need_line.test.ts`, now closed. Each title is marked "(superseded by HR-n,
     2026-11-17)".
  2. Two fixtures in sweep A (`declined_then_hangup.yaml`, `voice_yes_then_keypad_one.yaml`): the
     fixed line is now expected.
  3. Three hang guards raised from 30 s to 300 s (a guard constant, no assertion).
  4. In sweep B, a two-role lane where the implementer writes the tests: four assertions of its own
     round-0 tests changed with the refusal wording and the release line (round 1), then the round-1
     tests of the seal were replaced when the seal was removed and four expectations changed with
     the two new refusal reasons (round 2). Each is listed in the lane's records
     (`stages/05_implement/output/2026-11-17-sweep-b-round1-fixes.md`, `...-round2-fixes.md`).
  FOR BOBBY TO CHECK.
- **D-067 The model edge's sweep, sweep A (coordinator, 2026-11-17; under D-054; FOR BOBBY TO
  CHECK).** Record: `stages/07_review/output/2026-11-17-sweep-a-review.md` and
  `2026-11-17-sweep-a-round1-check.md`; `stages/05_implement/output/2026-11-17-sweep-a.md` and
  `...-sweep-a-round1-fixes.md`. Rules:
  1. A tool name that is not a string is refused before anything but `typeof` reads it, in the
     registry and in the loop. One `tool_unknown` row `{ attempted_name_length: 0, name_type, scope }`
     is written; the history holds the placeholder `"invalid_tool_name"` and empty arguments.
  2. Every field of a model event is read exactly once, at one point. Why: the review showed a
     getter that answers a string and then a Proxy made the turn throw.
  3. The unusable reason and the refusal category are run-time lists the types are derived from,
     checked for the fallback's audit row AND the log line. Anything outside is not written; a
     refusal's category outside the set is `null`. Retries are unchanged.
  4. After a reply that could not be checked, a request never ends on an assistant message.
  5. A turn whose input code handled, and where the model then says nothing, ends with one fixed
     line, "Okay. What else can I help you with?". Never after a hang-up or transfer, in fallback
     mode or on an ended call; no retry and no audit row. The empty-reply rule for model-only turns
     is unchanged.
  No second fix round: SAC-1 to SAC-3 are Low with no path from the real adapter, and the reviewer
  said none blocks the merge if registered. Layer: tested in simulation with a scripted model; never
  a real model. FOR BOBBY TO CHECK.
- **D-068 The brain's start-up lock on its spool directory, sweep B (coordinator, 2026-11-17 and
  2026-11-18; under D-053; FOR BOBBY TO CHECK).** Record: `stages/07_review/output/2026-11-17-sweep-b-review.md`,
  `2026-11-17-sweep-b-round1-check.md`, `2026-11-18-sweep-b-round2-check.md`;
  `stages/05_implement/output/2026-11-17-sweep-b.md`, `...-round1-fixes.md`, `...-round2-fixes.md`.
  Rules:
  1. One brain per spool directory, by an exclusive lock file `brain.lock` (pid, host, a random
     token; on Linux the pid namespace and a start marker; mode 0600; no caller data). It is taken
     after the spool's start-up check and before the database and the listen.
  2. A taker that finds a dead holder breaks the lock only through an exclusive breaker file keyed
     by the dead holder's token (up to three levels for crashed breakers). Nobody renames or removes
     a lock it has not verified, and a failed read is never "changed".
  3. The refusal is one fixed line per reason (the reasons and their text are in
     `src/cli/brain_spool_lock.ts`). It names a pid, the host only when it is another host, and never
     a path.
  4. The lock is released last on close, and only when the spool is not writing and no capture work
     is outstanding, waited for under one 10 s bound. Otherwise it is KEPT with one warning line
     `spool_start_lock_kept`, and the late write still lands.
  5. **Nothing at shutdown may refuse a spool write.** Round 1 added a seal; the check showed it
     threw away a lead's words that the earlier code saved, and the coordinator ruled it removed
     (invariant 7: a late line landing is tolerated by design, a lost lead is not).
  6. `pnpm chat` writes a spool directory of its own. The coordinator's first, provisional ruling
     (chat takes the same lock) was withdrawn for the reviewer's, because a chat holding the lock
     would stop a crashed brain from restarting.
  7. `spool:replay` and `retention:purge` do not take or touch `brain.lock` and may run beside a
     brain. The rewrite lock shares the serialised break and stays pid-only.
  Merged after two fix rounds (the limit) with SBD-1 to SBD-3 registered. The reviewer's advice was
  to merge, because holding the lock out would leave two brains able to share one spool directory.
  Registered: the container limit, no start marker outside Linux, SBR-7, SBC-4, and that nothing was
  run on Linux or in a container. Layer: tested in simulation on this computer only. FOR BOBBY TO
  CHECK.
- **D-069 Process rulings of 2026-11-17 and 2026-11-18 (coordinator; FOR BOBBY TO CHECK).**
  1. A hang guard below the project's default is a defect waiting for load (under D-058, ruling 2):
     three were raised; the other load-sensitive tests are registered in `docs/limitations.md`.
  2. Lane gates were started beside the reviews and stopped unfinished at a load average of 123 to
     128 (one had already failed at a 30 s guard from load alone). From then on the order per lane
     was review, fix round, then the whole gate alone, then the merge. A gate that cannot pass for
     load proves nothing.
  3. The computer slept for 21 hours (a low-power sleep at 1 percent battery) with a gate in
     flight. That run (5 tests failed at bounds the sleep ran out) is void and was run again; the
     app was asked to prevent idle sleep.
  4. At most two fix rounds per lane held: the HR lane had one and four pins, sweep A one, sweep B
     two.
  5. The rule of D-063 applied twice: two rulings made on a test author's questions got their
     proofs before the freeze, and the implementer's unproven lock got its pin before the merge.
  6. The merge order was decided by readiness (sweep A, sweep B, the HR lane), each later lane
     brought up to date with the earlier ones and gated whole before its merge.
  7. N1 and the inherited-property look-ups outside the fallback (the spoken-email parser fails
     closed; the number-word classifier is not affected) were registered, not fixed.
  FOR BOBBY TO CHECK.
- **D-070 Wave 2 is closed (coordinator, 2026-11-18; under D-022; FOR BOBBY TO CHECK).** HR-1, the
  High finding wave 2 was held open for (D-062), is closed and merged. Every other finding of the
  wave is closed, pinned or registered in `docs/limitations.md`. The layer: tested in simulation on
  this computer (a scripted model, the embedded database, a local PostgreSQL 17 test server); never
  a real model, a real call, hosted CI or a deployed database; nothing run on Linux or in a
  container. The last recorded gate line (`docs/status/gate_runs.jsonl`, written by `pnpm ci:local
  --record`) is for commit `0590587` (the HR lane merged), passed: 459 test files, 7,755 tests
  passed and 1 skipped (7,756 in all), 65 fixtures, 348 commits scanned and no leaks, the audit job
  passed (`pnpm audit --prod`: 0 vulnerabilities; `pnpm audit --audit-level high`: a count of 1, as
  recorded), 26
  PostgreSQL files and 111 proofs. What is next is the council's order (D-050), unchanged. FOR
  BOBBY TO CHECK.
- **D-080 Do not install Hermes Agent as the owner agent (2026-11-22; FOR BOBBY TO CHECK).**
  D-016 asked for a Hermes-style owner agent and for Hermes Agent to be evaluated before it was
  built. The 2026-11-21 research and a check of the project's own security page on 2026-11-22
  agree. Hermes Agent says the only boundary against an adversarial model is the operating
  system, and that nothing inside the process (approval gate, redaction, allow-list) is
  containment. It does not model per-caller capabilities. Its approvals are answered in the
  chat. It can run model-written Python, write its own skills, and keep credentials in its
  home directory. Weekly releases and a Python runtime also sit outside this repository's
  one TypeScript gate. The owner assistant in this repository is therefore our own companion:
  typed actions, an allow-list, tier 2 approvals on the inspection desk, a kill switch, and no
  database or card data in the companion. Hermes Agent stays a candidate only for a later
  bake-off inside a secret-free workbench, which is not this round. The numbers D-071 to D-079
  were drafted on the unmerged `w3/policy` lane and are not in this file.
- **D-081 Caller ID is not authority for listing, moving, or cancelling (2026-11-22).**
  The public tools `get_my_appointments`, `cancel_appointment`, and `reschedule_appointment`
  file an owner task and speak one fixed line. They do not return an appointment id or a time,
  and they do not change a booking. A missing id and a real id get the same result. Booking a
  new appointment still goes through the read-back. This is the call-path form of wave 3's
  K-01. The unmerged `w3/policy` lane has a larger version of the same rule that is not merged
  here.
- **D-082 Card digits are joined across the whole call before a model sees them (2026-11-22).**
  A rolling buffer of at most 18 caller digits, including glued digit words and fillers such
  as "uh", redacts a Luhn-valid 13 to 19 digit window that spans turns or a keypad entry.
  The same pass runs again on the messages about to be sent. A phone number of 10 or 11
  digits is left alone unless later digits complete a card with it. Eight inputs with no
  digits clear the buffer.
- **D-083 Production does not migrate on startup, and a successful admin login is cached
  briefly (2026-11-22).** `NODE_ENV=production` refuses to open the database unless
  `DATABASE_MIGRATE=off`. `pnpm db:migrate` still migrates, as the owner. A successful scrypt
  check is remembered for 60 seconds as a hash of the stored login and the presented
  password. Failures are not cached, so a wrong password still pays for scrypt. The cache
  dies with the process and misses when the stored hash changes.
- **D-084 Local models and ElevenLabs sit behind the existing ports (2026-11-22).**
  `LLM_PROVIDER=openai_compatible` talks to an OpenAI-compatible base URL and does not send
  a temperature. The reply judge defaults to `claude-haiku-5-5` on the Anthropic path, not
  to the dialogue model. ElevenLabs is a voice adapter that reads `ELEVENLABS_API_KEY` from
  the environment. Tests use a fake fetch. No live call has been made.
- **D-086 Receptionist coverage (2026-11-24, implementer's rulings, for Bobby to confirm).**
  One capture tool, `record_request`, with a required closed `kind`; no new task kind. Appointment
  types come from `scheduling.types`; `draft` books nothing. After hours code refuses a transfer
  unless the call is marked urgent; unknown hours change nothing. An emergency queues one
  `owner_alerts` row (0011), never sent. Negotiation is switched only by `pnpm policy:activate`
  and `policy:deactivate`. A text read-back can be agreed to only by a message naming the delivered
  reply (`in_reply_to`); a number that sent STOP gets no automated text, and its words (an emergency
  included) go to the team unanswered; texts take at most half the live-call slots.

- **D-087 Owner agent (2026-11-24; FOR BOBBY TO CHECK).** The owner agent is
  one orchestrator that makes and dispatches specialists over durable rows. A gated act runs only
  after its exact payload bytes are approved, by click, typed yes or (his ruling, relayed) spoken
  yes. A spoken answer reaches the server only as sound: it is transcribed and matched there to
  the one request that was read out, once, within 60 seconds. The voice surface is its own server
  on 127.0.0.1:4320 with its own per-run token, not a page of the inspection UI. Models are Sonnet
  and, for cheap steps, Haiku. Skills are text only, quarantined, and admitted by hash; online
  skills are fetched by GET at a pinned commit instead of git clone. The agent's record expires
  after transcript_days and is erased with any contact whose id it holds.

- **D-088 One yes per task for the computer (2026-11-24; the owner's words: "one spoken yes per task
  sending spending and deleting needs asking").** A `computer_task` approval lets plain acts on the
  computer run for that task, at most 15 minutes, in memory only. Code judges every act from the
  element and window at that moment; sending, spending, deleting, permissions, terminals and
  anything unclear are asked exactly. FOR BOBBY TO CHECK: opening an app, and opening a short web
  address or an ordinary document, count as plain; looking is free and sends the screen's text to
  the model provider; a no to control holds for the rest of that task; signing in is asked, and
  password fields are never touched; the word lists cover English, French, Spanish, Portuguese,
  German, Italian and Dutch. The judge reads labels and can be fooled by a wrong one.

- **Resale desk (2026-11-24, lane `resale`, implementer's rulings, for Bobby to confirm; number given at
  merge).** Cost, place and origin live in owner-only tables beside `products`; the catalogue row holds what
  is for sale. A photo's description is a proposal; only the owner's confirmation makes a fact. Written
  offers use the phone's policy, with one ladder per person across messages, addresses he tied together
  and calls, and a cap per product over everybody; a repeated offer buys nothing and every answer that is
  not a price is one sentence. Buying limits are versioned and none is active by default. A sale with
  unknown tax has no total and no margin. The review trigger also covers a recorded sale. Photos go to the
  model provider only behind `OWNER_STOCK_DESCRIBER` and a yes each time. Rulings R1 to R16 in
  `docs/sessions/2026-11-24-lane-resale.md`.

- **D-085 Moving and cancelling a visit on a call (2026-11-24; added late, written on 2026-11-24 from
  `docs/sessions/2026-11-24-test-day.md` and `src/services/visit_number.ts`; FOR BOBBY TO CHECK).** The
  log refers to D-085 as the design of move and cancel, but the number was never entered here (D-086
  followed it). Bobby's ruling of the day: "the receptionist needs to be able to move and cancel
  appointments". This reverses D-081's owner-task-only outcome for moving and cancelling. Caller ID stays
  no authority. A visit is proven by the call that booked it, or by an 8-digit visit number given at
  booking (migration 0007, `appointments.visit_number`, unique among live visits). Three wrong numbers per
  call and thirty a day per door (website and chat; phone and texts, counted apart since D-097) end in the
  team getting every request, right number or not, so the answer tells a guesser nothing; a wrong and a
  missing number get the same answer. `scheduling.self_service_changes` takes `visit_number` (default) or
  `owner_task_only`. Visit numbers are erased with their visit. Layer: tested in simulation (16 of 16 in
  `tests/integration/tools/visit_number.test.ts`; run on a stand-in model, never Claude).

- **D-089 Lane turns (2026-11-24; implementer's rulings; FOR BOBBY TO CHECK; log
  `docs/sessions/2026-11-24-lane-turns.md`).** Only the fill-in line's presence is configuration
  (`voice.acknowledgements`; none approved, none said). "okay", "right", "mm-hm" are backchannels; "yeah" and
  "sure" are answers; a backchannel never confirms or voids a read-back (it is said again, twice, then the
  keypad). L-16 asks for the keypad at once when there is no caller ID. L-18: a wrong-number label counts only
  for a short quiet call. "$" is said "dollars". `lane/speech` was not merged; only its number-word idea was
  taken. A reply later than a human could have spoken is reported unheard, so it confirms nothing. The
  heard prefix on the phone is an estimate that errs short.

- **D-090 Lane carrier (2026-11-24; FOR BOBBY TO CHECK; log `docs/sessions/2026-11-24-lane-carrier.md`,
  rulings 1 to 17).** A signature proves the sender, not that a request is new: the call's state and a
  one-time ticket refuse replays. A transfer goes only to `CARRIER_TRANSFER_NUMBER`. A message goes only
  after its row is committed as `sending`; no clear answer is `unknown`; a trigger refuses to send a settled
  row again. Queued messages need the owner's approval of exactly those words. Unset quiet hours hold
  customers' messages; emergency alerts pass quiet hours and caps, never the switch or list. A reply to a
  text needs no consent beyond the text, has its own caps and is never tried again. Seeded and simulated
  contacts are never sent to. Off is `pass` in preflight. **For Bobby:** the owner alert holds no caller
  number or word (ruling 12); he may prefer the number in it (Q-51).

- **D-091 Lane website (2026-11-24; FOR BOBBY TO CHECK; log `docs/sessions/2026-11-24-lane-website.md`,
  rulings 1 to 11).** A web form is one ended `calls` row, no caller ID, not counted against call caps. The
  reply to a form is a draft in `outbound_messages`, not an engine message (the engine needs a consent only
  the owner writes, E-23). What a visitor states never selects another contact (a match is a "possible
  duplicate" task). Bad photos are dropped and said so; photos are served only behind the login. A booking
  link is a keyed hash over a record id and an end time: not revocable one by one; changing `SITE_LINK_SECRET`
  ends all. One calendar link live at a time; the purpose and the visit number never in a feed. Ruling 3
  (typed details saved as confirmed) is replaced by D-097's L3.

- **D-092 Lane office (2026-11-24; FOR BOBBY TO CHECK; log `docs/sessions/2026-11-24-lane-office.md`,
  rulings 1 to 19).** A form on the signed-in pages is the owner's own word; an agent must quote him word for
  word including the amount. Drafting is free; every act that counts is gated with number, version and total
  in the approved bytes. One currency (`locale.currency`); without it nothing is priced. A deposit is an
  amount or percent he named, tax `included` or `unknown`, credited on the final invoice (when tax is due on a
  deposit is his and an accountant's to say, Q-52). A payment is his record, never a card; wrong ones are taken
  back by a reversal row (append-only). Estimates never expire by themselves. Invoice reminders sit in the
  engine under their own switch, off. A supplier's words are stored as theirs and agreeing changes the record
  only. Job photos: bytes decide the type, 8 MB, location data not stripped. Messages released to the outbox
  are now governed by D-096.

- **D-093 Lane resale (2026-11-24; FOR BOBBY TO CHECK; log `docs/sessions/2026-11-24-lane-resale.md`, R1 to
  R16).** This is the number of the unnumbered "Resale desk" entry above. Cost, place and origin are owner-only
  tables beside `products`. One offer ladder per person; an offer no better than the last climbs no step.
  "Escalate", "stopped", "disabled" and "reject" are one sentence to the buyer. Another currency in the buyer's
  words is not judged. The owner may agree a price the policy would not (his word; since D-096 it needs his
  own words for the price). A buying counter is the opening share of the maximum, never the maximum; a
  purchase above the limit is recorded with a flag, not refused. With tax unknown a sale has no total or
  margin. Describing photos is effect `network`: asked each time.

- **D-094 Lane ownerside (2026-11-24; FOR BOBBY TO CHECK; log `docs/sessions/2026-11-24-lane-ownerside.md`,
  R1 to R18).** A new gated effect `owner_rule` covers anything that changes what the business says, sends,
  charges or may do; switching a function off is gated too. A gated tool's arguments carry the content the
  owner approves and the tool refuses if the stored row differs. Consent and opt-outs are read only for the
  assistant. The client's business file is written only by `pnpm onboard --client-file` at a terminal, never
  by the assistant; confirming a proposal writes the file first, the row second. Briefings and debriefs are
  read out by code, once a business day, only while an owner page is open. A standing task needs his yes and
  fires once, late, if missed. Practice calls run in a child process with no database or token. The Assistant
  page has no control; its link redirects to the owner's server. A proposal is inert, so the inspection role
  may write one.

- **D-095 Lane int (2026-11-24; log `docs/sessions/2026-11-24-lane-int.md`; FOR BOBBY TO CHECK).** Of nine
  failing tests, most were stale pins; two were product faults, both fixed: an unproven visit request left no
  team task when anything else was recorded (invariant 7; now `src/services/unproven_visit.ts` files one task
  per request), and a lost move had no customer on its task. `tests/support/schema_since.ts` derives what an
  older database lacks from drizzle's snapshots. Left open and registered: append-only tables guarded by
  triggers only (FL-60), and three small gaps in the idle sweep and tool-less requests.

- **D-096 Lane fixa (2026-11-24; FOR BOBBY TO CHECK; log `docs/sessions/2026-11-24-lane-fixa.md`; review
  findings H1, H3, H4, M1 to M6, L6, L9, L10, L12b).** A written estimate, change order, invoice or purchase
  request goes into the outbox as `pending_approval` and its document is `awaiting_release`; the one release is
  `approveOutboundMessage`, and in the same transaction the document becomes sent or issued (migration 0017).
  A gated tool may carry a `record` that code reads when the owner is asked and again when the act runs; a
  change refuses the yes. A price an agent sets must be in the owner's own words (price import, agreement
  price, buying limits); a standing task's text is not his word; an agent's tax class is the stored one. No
  deposit or progress bill after a live final; only issued ones are credited. A refund is capped at the sale's
  total, or its subtotal while tax is unknown. A message with no contact goes to its own address. Ready-made
  specialists for office and resale exist; a stored one is never overwritten. An approval over 12,000
  characters is refused in conversation.

- **D-097 Lane fixb (2026-11-24; FOR BOBBY TO CHECK; log `docs/sessions/2026-11-24-lane-fixb.md`, rulings
  1 to 6; review findings H2, M7 to M11, L1 to L5, L7, L8, L11, L12a).** Three database roles: the public
  processes (brain, site, carrier, deliver, spool:replay, calendar:link) run as the runtime role, which writes
  25 tables; `pnpm admin` runs as an office role (`pnpm db:grant-runtime --office`); owner, owner:server,
  onboard, retention:purge and contact:delete run as the owner role. Bobby creates the third role (Q-54).
  The reply a visitor asks for by submitting a form has a `consent_records` row (the older call-path record,
  Q-21); `message_consents` is untouched and a STOP still wins. A web booking leaves typed details
  unverified (replaces D-091's ruling 3). A call is kept at most five hours, a quiet one two minutes. A refused
  provider key uses up no try. `CARRIER_PORT` defaults to 4340 (it clashed with the owner's 4320). Visit
  number tries are counted before they are made. A one-word name is not taken out of the owner's words by an
  erasure; the owner reads those himself.


- **D-098 Lane fixc: fixes after the independent drive (2026-11-24; implementer's rulings; FOR BOBBY TO
  CHECK).** A caller whose stated number another record holds books and files on a separate,
  unverified record of their own; nothing attaches, nothing is disclosed and no message goes to it. A waiting
  draft about a visit that moved or was cancelled is withdrawn and drafted again; a released one is never
  touched. Reminder consent by a spoken yes is not decided, so nothing asks for it; the test drive alone can
  record a labelled fictional one. Site form limits are business configuration. An unknown value of a switch
  stops the start and says what is accepted. Details in `docs/sessions/2026-11-24-fix-c.md`.

- **D-099 Lane fixe (2026-11-25; implementer's rulings; FOR BOBBY TO CHECK; log
  `docs/sessions/2026-11-25-lane-fixe.md`).** `pnpm deliver --approve` is the owner's release, not sending: the
  guard test traces deliver's sending path without that one module, and the command's one form runs as the
  office role. A model sentence that only repeats what a tool said in the same turn (or that and a "soon") is
  dropped; anything else, and any question, is said whole. No privilege, approval or grant code changed.
- **D-100 Competitor and interface plan approved (Bobby, 2026-11-25, in chat: "approve all").** Approves
  `docs/superpowers/plans/2026-11-25-competitor-gap-and-ui-plan.md` with the coordinator's two changes shown to him just
  before: F-13 (up to three options on an estimate) moves into wave 2 beside F-05; new F-18 (a job photo update the owner
  can send the customer) joins wave 2. F-18's acceptance check is still to be written. It accepts the recommended answers:
  D1 the recorded gate before wave 1 merges and his real-model test drive before wave 2 starts; D2 interface hybrid (record
  pages server-made, no script, Astryx values and layout rules in our own CSS; the Assistant page alone with real Astryx
  parts), subject to the trial; D3 an agent may install Astryx and React into a throwaway folder outside the repository for
  UI-01 only; D4 the note to the owner after a call may carry the caller's name, number and what they wanted, to the owner's
  own allow-listed number only (answers Q-51); D5 a typed name, a tick and a recorded time are enough to accept an estimate
  for now, counsel before the first real customer; D6 a private network first (his account, his enrolment); D7 no iPhone app
  now, looked at again after two weeks on his phone; D8 payment links wait for the client's country and processor.
- **D-101 Digits held back until code knows they are not a card (Bobby, 2026-11-25, D9 of the same approval).** The model
  gets a placeholder after a few digits; code handles the number and reads it back. Closes the old D-082/L-14 gap once
  built. To be specified and built after lane `f-card` merges, with three roles. Not built.
- **Unchanged by D-100:** a spoken yes from the owner approves (his ruling of 2026-11-24); the plan's narrower idea for
  phone calls is not adopted. Approval of the plan is not approval to push, merge to `main`, deploy, call, message or pay.
- **D-102 Card round 2 (2026-11-25; coordinator's rulings; FOR BOBBY TO CHECK; log
  `docs/sessions/2026-11-25-lane-card.md`).** When digits are taken out as a possible card, a details read-back that is not
  confirmed and holds seven or more of them loses the number, and the caller is asked again; the same for one already lapsed
  or superseded, since the end of the call would store a lapsed one. A confirmed number is never touched. If the caller hangs
  up, the team's task says a number was given and not kept. The findings R2-1 to R2-8 of the second re-check are named
  (FL-90 to FL-97), not fixed: both fix rounds are used.
- **D-103 Wave 1 design approved (Bobby, 2026-11-25, in chat: "approve").** Approves
  `docs/superpowers/specs/2026-11-25-wave1-owner-workplace-design.md` with Q1 to Q5 as answered in its section 12: the owner's corrected
  number stays and the caller's becomes a task; buyer requests and facts are links in the queue; an answer is typed on Home and confirmed on
  the Assistant page; a call note goes by text message only; no "quoted" by hand. D1 stands: wave 1 merges only after a recorded gate passes.
- **D-104 Lane w1-f02, the clock (2026-11-25; implementer's rulings; FOR BOBBY TO CHECK; log
  `docs/sessions/2026-11-25-lane-w1-f02.md`).** Where the F-02 plan is silent: the clock's own lines, failed passes included, go to
  standard output (refusals and the lost lock to standard error); on the way out the lock is let go in words before its session
  closes, so the next clock need not wait for a socket; a signal that comes while the database is being opened is a stop, not a
  kill; a second signal ends the process at once, as in `pnpm deliver`; a stored time that is not a time reads as "do not agree" or
  "not known", never as fresh; in the test drive the page and the database close only after the pass under way is done, and a
  clock that will not start leaves the page up; the strip stands above the pages' other notes and "Sending" is always the neutral
  tone. Migration 0018 is generated, its policies name `public.follow_up_switches` by schema. **Fix round 1 (coordinator's
  rulings F1 to F8, after the security review):** `off` never goes over `on` (the way back is the owner role's, with every sender
  stopped); a follow-up queued before `DELIVERY_SINCE` is never delivered (Q-63, the cautious answer); "Test mode" is not said within
  ten minutes of an attempted real send, or when the ledger cannot be read; under "Sending: on" the two pages call a row "in the
  outbox", neither sent nor not sent; a pass that ended no row and threw on every one is a failed pass (`unexpected`); the test
  drive's page promises no minutes and its lost-lock line does not name `pnpm clock`. Pages must ask `readRunning`
  (`src/services/heartbeats.ts`), which reads the evidence, and not put `runningOf` together themselves.
- **D-105 The join of w1-f02 and w1-ui02 (2026-11-25; coordinator's rulings).** One label for a row of the outbox, "Prepared", in every
  state, so `outboxLabel` and `outboxNote` are gone; no page calls such a row sent or not sent. The clock's lines keep their words, in the
  new look. "Test mode: nothing is sent" is the one claim the pages' check lets through, whole, on the three pages that read
  `readRunning`, and only F-02's rule brings it up; their shell's foot and the line beside the button say the same thing. Every other
  page claims nothing ("Sending: not known").
- **D-108 A throwaway PostgreSQL for this run's proofs (Bobby via CTO, 2026-11-29, relayed into orch-gandalf's pane at 19:10).** "PG: YES
  for this run only": a throwaway server in the session scratchpad, bound to the loopback interface only, its address only in the environment of `pnpm test:pg`
  and `pnpm ci:local --record`, never in a file, log or commit; stopped and deleted at run end (it was, at 21:50). The team guard still
  refuses those two commands to the orchestrator ("admin DB runs are Bobby's"), so the proofs wait for Bobby to run them or to allow them.
- **D-109 D10 is option A (Bobby via CTO, 2026-11-29).** A small lane now: a complete phone number is not mixed with other digits, and
  inbound texts are screened for card numbers (FL-98, first). The full digit-withholding design
  (`docs/superpowers/specs/2026-11-25-digit-withholding-design.md`) is built before any live call.
- **D-110 D11 is option A (Bobby via CTO, 2026-11-29).** The gate job's limit goes from 30 to 90 minutes (`.github/workflows/ci.yml`, job
  `gate`), so a loaded Mac no longer fails the recorded run on time alone. Gate config: the orchestrator changes it, the test is written by
  another actor first.
- **D-111 Q-65 yes, Q-66 yes, Q-67 later (Bobby via CTO, 2026-11-29).** Q-65: once the owner has closed an urgent item, the follow-up engine
  does not raise it again. Q-66: the owner may lift by hand a clear STOP from a sender whose address cannot be read, in its own lane. Q-67:
  the "Estimate sent today" button stays until estimates are used for real.
- **D-112 Push and merge only on the CTO's word (Bobby via CTO, 2026-11-29, 19:15).** Within Bobby's push windows: `team-msg ready-to-push`
  first, then push or merge exactly the commit the CTO answers "APPROVED <commit>", the secret scan right before. No pull request merged on
  GitHub, no deploy, never a push of a branch whose push deploys. Also: work every remaining unit that needs no human, both workers carded,
  until only items needing Bobby are left; the 8 hour cap holds.
- **D-113 F-01 review S-8: page only (Bobby via CTO, 2026-11-29, under his delegation "make a reasonable decision on all other things").** A
  value the caller never agreed to (an expired or superseded details proposal) stays on the call-note page, marked "(not confirmed)", and is
  left out of the owner's text message. Why: those values are the model's own tool arguments; a text is easy to act on without the caveat
  (calling back a wrong number); D10 keeps digits tightly held. Narrows the approved design (D-103, spec section 7); can be undone. A failing
  test first proves the text leaves the unconfirmed number out.
- **D-114 The team guard after Bobby's fix (Bobby via CTO, 2026-11-29).** Lane worktrees under `var/wt/<lane>` follow the repo's normal rules
  for every role, so lanes run in parallel again, one worktree each, and still one migration lane at a time. The orchestrator may run
  `pnpm test:pg` and `pnpm ci:local --record` against its throwaway loopback-only server; workers may not; the address is never written down.
  A worktree is taken away only when it is clean and all its commits are on a remote, with the plain command (never forced); no branch is
  deleted. Session logs, decision records and reviews are committed as they are written and go with each ready-to-push.
- **D-115 Never wait on a block; lanes outside the repo for now (Bobby via CTO, 2026-11-29, 21:25).** When something blocks (a guard
  refusal, a stuck dialog, a failed fix round, a question for Bobby), the orchestrator takes the safe default, records it, sends it by
  team-msg and moves every idle worker to the next unit at once; both workers hold a card at all times. A blocked route is replaced only by
  one the guard allows that stays inside the repo's rules; the guard is never defeated. The work that leads to Bobby's own testing goes
  first. Until his `var/wt` guard patch, new lane worktrees live at `~/Documents/gandalf-lanes/<lane>`.
- **D-116 F-01's fix round 2 (orch-gandalf, 2026-11-29; coordinator's ruling, not Bobby's).** A number shown by the call note (caller ID or
  saved number) is shown only when no card-shaped Luhn number of 13 to 19 digits is formed by its digits, whole, after its 1 or country
  code, or joined with its extension; otherwise "a number not shown (it may be a card number)". For the 5-digit name rule and any caller's
  free text the note shows, CJK numerals and digit words count as digits. F-01 stays out of `main` until its nine edge tests pass.
- **D-117 Session end for a fresh restart (Bobby via CTO, 2026-11-29, 21:35).** No new units; workers finish their cards; everything worth
  keeping committed; one ready-to-push for every branch with unpushed commits; the handoff in `docs/sessions/RESUME-PROMPT.md`.
  Merges into `main` only for work that is finished, reviewed and gated; tonight none is (the full gates broke on machine load), so every
  branch is a push only.
- **D-118 D10's two-turn gap is closed, not a named limit (orch-gandalf, 2026-11-29 22:00; coordinator's ruling, not Bobby's).**
  `["my number is 424 242 4242", "42424299"]` must be redacted as on `main`: a window that starts at a complete phone's first digit (or
  right after its 1 / +cc group) and is a 13 to 19 digit Luhn number is redacted wherever it ends, inside a spoken group too, in one text,
  across turns and in the live trail. A frozen pin that this rule breaks and that `main` also redacts is changed by the test author to
  expect redaction (as D-1). Invariant 6 wins over keeping a phone.
- **D-119 D10 m-2: a window that holds the whole phone is redacted on Luhn alone, as on `main` (orch-gandalf, 2026-11-29; coordinator's
  ruling).** No brand-shape test decides that digits are kept (`card_brands.ts` header holds). The "ZIP whose joined digits pass Luhn" pin
  of `1f2ab78` now expects redaction. Named limit: a phone followed by digits whose joined window passes Luhn is masked, as `main` does today.
- **D-120 D10 m-3: inbound texts screened one message at a time is a named limit for now (orch-gandalf, 2026-11-29; coordinator's ruling).**
  Recorded as an FL row when FL-98 closes; it must be fixed (screen a new body with the previous body from the same address in a short
  window) before any carrier number takes texts. No carrier number takes texts today (invariant 8).
- **D-121 F-01 m-1: the reminder's note has one 500 ms deadline in total (orch-gandalf, 2026-11-29 22:00; coordinator's ruling).** Elapsed
  wall time from the start of `noteOf`; each read gets the time left; with none left the note is given up (savepoint rolled back,
  `call_note_unbuilt` logged, the emergency sent with its plain body). Rewording the ruling to "about N x 0.5 s" was not taken.
- **D-122 D10 rulings on the fresh review of `bcebd2a` (orch-gandalf, 2026-11-29 about 22:12; Bobby via CTO about 22:18: the default stands).** Report and rulings on
  `lane/d10-a` `72b4304`. Run-together `1`/`+cc` phones get the same start as spaced ones (R-3); card words in the held turns lift a phone's
  atomicity (R-4, the stricter reading); the live trail must be linear (R-5); a Luhn window that starts before the phone and holds all of
  it is redacted (R-7). With D-118 and D-119, D-109's second unit keeps only "a window that starts inside a phone or takes part of it is
  refused" (sent to Bobby; the brand-shape alternative is not taken unless he says so).
  Bobby via CTO adds: Luhn only, fail closed, as `main`; the over-masking (about 1 in 10 phone-plus-digits windows, e.g. a phone followed by
  a ZIP) is recorded as a named, measured limit in `docs/limitations.md` so the owner page can explain it later.
- **D-123 F-01: the note's caller free text is checked as a whole (orch-gandalf, 2026-11-29 about 22:20; coordinator's ruling).** Per-field digit
  counts (under 5 each) can still add up across lines of one text (three products and a name: 16 digits). The digits of all caller
  free-text fields one note shows (names, products, the request) are joined; when the joined digits reach 13, every such field reads "not
  shown". Built with m-1 in F-01 round 2 (still the last round: same unit, same rulings' intent). Also kept: 零 counted with 〇 to 九.
- **D-124 F-01 round 2 check: one last pass, round 3 (orch-gandalf, 2026-11-29 about 22:28; coordinator's ruling).** Report and rulings on
  `lane/w1-f01b` `a4cceb5`. The whole note text gets a final card check (caller free text hidden first, then numbers) (C-1); a number that
  passes alone but not with its extension is shown without the extension (C-2, invariant 7); the deadline gives up below 20 ms (C-4); the
  restore of `statement_timeout` is pinned (C-5); the call page's "Called from" gets the note's card check (C-6); C-3 and C-7 are named
  limits. If round 3 fails, F-01 parks and int2 is rebuilt from `k1/kernel` + F-04 only.
- **D-125 A card's remainder beside the mark is a named limit, its own unit after D10 (orch-gandalf, 2026-11-29 22:45; coordinator's
  ruling).** On `main` today, when a Luhn window takes a phone and the start of a card, the card's last digits stay beside the mark
  (`main`: "call me at [card number removed] 1111 1111"). D10's pins follow `main` (D-118 "as on main"). The fix (redact every digit of every
  Luhn window the rules allow, so no part of a card is left beside the mark) changes every caller of the redactor, so it is a unit of its
  own after D10 merges, test first; until then a named limit (FL row with D10's docs).
  CTO (22:50): D-125's unit is the very next one after D10 merges, ahead of the int2 rebuild. Rule for its RED (fail closed): after a mark,
  any digit run the masked window touches or that continues it (split by spaces, dashes, digit words, full-width digits) is masked too, so
  nothing remains beside the mark (at most a last 4, if the design wants one). qa writes it as an edge-case review.
- **D-126 D-125 folds into D10's round 2, the last (orch-gandalf, 2026-11-29 23:00; coordinator's ruling, changing the order the CTO set).**
  The D10 implementer (`6b12c4b`) left 9 frozen tests red, and most conflict over the remainder beside the mark (`[mark]99`,
  `[mark]11 1111 1111` from "as on main" against trail pins that leave no digit). Keeping D-125 apart would flip those pins twice. Rule
  (the CTO's, fail closed): after a mark, any digit run the masked window touches or that continues it (spaces, dashes, dots, digit words,
  full-width digits), in one text, across turns and in the trail, is masked too: no digit is left beside the mark. Pins: `complete_phone`
  487 and `phone_atomic`'s `[mark]99` expect no digit left; `text_card_screen` "the model sees both" flipped for D-119; the D-118
  text test asserts no request holds a card and the second text's digits never reach the model (the first request holding the phone alone
  is allowed); the N1 `dropped > 0` guard replaced by a meaningful one; HR-5e expects no phone fragment left. qa's edge-case review of the
  rule (split runs, dashes, digit words, full-width) is the attack step after GREEN. If round 2 fails, D10 parks.
- **D-127 F-01 qa edge review: 9 guards kept, 8 inputs named limits, no round 4 (orch-gandalf, 2026-11-29 23:25; coordinator's ruling).**
  All 8 still fail at `7ee8d8e`. Not leaks of the caller's card: (1-4) the request line shows only service names from the owner's own
  configuration (invariant 2; the fixtures configured services named like cards); (5) booking times are built by the system, not said by
  the caller (the joined-digit oracle reads dates and clocks as one run); (6-8) a labelled security code with no card beside it is shown, as
  `main`'s redactor treats a code without a card (FL row; hardening: hide caller words holding card words). The 9 passing cases are kept
  as guards in `call_note_invariants.test.ts`; the 8 inputs go into `docs/limitations.md`.
- **D-128 F-01 parks after round 3 (orch-gandalf, 2026-11-29 23:30; the rule of D-116 and D-124).** The fresh check of round 3
  (`lane/w1-f01b` `c3c3b8c`, report `stages/07_review/output/2026-11-29-w1-f01-round3-check.md`): do not merge. R3-1 (high, invariant 7): the
  whole-note check counts system-written digits (booking times, counts) and hides the call-back number in 16% of notes with one booking,
  42% with two; R3-2 (medium, invariant 6): it ignores digit words and CJK numerals; R3-3 (medium): C-2 only partly fixed. F-01 stays out of
  `main`; `lane/w1-int2` is rebuilt from `k1/kernel` + F-04 only. Resuming F-01 is Bobby's call, with the redesign in the report's ruling.
- **D-129 F-01 resumes as a new unit, F-01c (Bobby via CTO, 2026-11-29 23:35: "anything that gets blocked just keep the agents working").**
  Not a fourth round. Design: the whole-note card check judges only caller-spoken digits, joined across the caller's turns; system-written
  text (booking times, dates, the call-back number) is left out of the count. One shared digit normaliser and counter for every check
  (digit words, spaced, dashed, full-width digits), reusing D10's once its round 2 lands; F-01c is built on that result. RED first by qa,
  frozen: pins R3-1 (a note with a booking keeps its call-back number; system digits never trip the card check) and R3-2 (digit-word cards
  are caught), and keeps the nine tests of `7735929`. Opus implementer, then a fresh Opus check. At most 2 rounds; if it still fails, it
  parks for Bobby with the findings and F-01 stays out of `main`. Meanwhile `lane/w1-int2` is rebuilt from `k1/kernel` + F-04 only.
- **D-130 A glued group of 14 to 19 digits that holds a card is a named limit for now (orch-gandalf, 2026-11-29 23:35; coordinator's
  ruling).** Found by the lead's probe after D10 round 2: "my code is 41111111111111111", "ref 42424242424242421" and
  "my account 37828224631000512" (a whole card glued to one or two more digits) are kept on `main` and on `lane/d10-a` alike, unless the text
  has card words. Masking every 14-19 digit glued group with a Luhn window inside would hide most order and tracking numbers. Named limit
  (FL row with D10's docs) and its own unit after D10, test first (a narrower rule, such as windows that start at the group's first digit,
  measured for over-masking first).
- **D-131 The phone API is an owner-world server of its own, paired by digest (lane `wt/phone-api`, 2026-12-12).**
  `pnpm phone:api` composes the owner's assistant as `pnpm owner:server` does, on its own port (127.0.0.1 by
  default), and is not importable from public code (`owner/phone_api` is under the owner folder; a security test
  checks it). Paired phones and pairing codes live in `owner_agent_phone_devices` and
  `owner_agent_phone_pairing_codes` (migration 0019): named `owner_agent_...` so neither the public nor the office
  role may write them; only SHA-256 digests of codes and tokens are stored; a code lasts 10 minutes, is used
  once, and five wrong codes lock every open code. Codes are made only by `pnpm phone:pair`, which Bobby runs
  (invariant 12). Approvals from the phone are decided by each queue's own function, only when the bytes shown
  are the bytes there now, and the owner agent records them as `owner_phone` (a new `DECIDED_VIA` value; no
  database check names that column's values). Tasks typed on the phone are stored with source `assistant_page`
  (the source column has a check; no migration for a new value).
- **D-151 The product is named Gandalf, permanently (Bobby, 2026-12-12; lane `wt/rename`).** "Nick AI OS" is retired.
  Renamed where the name is shown or identifies the product: package name `gandalf`, page titles and headers,
  the test phone page, the owner page, the calendar feed PRODID, the Mac policy's own-page name and the native
  helper's matching check, the CLI window title, `ui:preview` data-step text, README, CLAUDE.md, CONTEXT.md.
  Left on purpose: dated records (`docs/sessions/*`, earlier decisions, stages output, plans), "Nick" as the
  owner's first name in fixtures, the database role names `nick_runtime`, `nick_owner`, `nick_office` and the
  Dockerfile user `nick` (a role or account rename needs a migration or a deploy step; own decision), and
  temp-directory prefixes in tests. (D-132 to D-150 are used on other lanes; D-151 was the next free number seen.)
- **D-152 Phone API server fixes from the app's side (lane `wt/server-fix`, 2026-12-13).** The phone's hash is
  always SHA-256 of exactly the `payload` bytes returned; for the assistant's approvals the server checks it
  against the shown bytes as they are now, then decides by the approval's stored hash (an approval not in the
  open list is never approved from the phone). `/healthz` names the highest version and all versions. `/today`
  links every item by id, with tabs `tasks`, `alerts`, `unanswered` added (old values kept) and alerts and
  callers' unanswered questions in `needs_you`. Stock requests carry `status` and are listed by `?status=`.
  Closing a task needs `seen.updated_at`. Photos the phone sends are cleaned (src/domain/images) before they are
  kept, and photo bytes are cleaned when served. Money words use the currency's own minor unit
  (`src/domain/pricing/currency_units.ts`); a phone payment in a currency whose minor unit is not a hundredth is
  refused, never rescaled. `events?after=0` is the last 50 ids, not the backlog. CI gains a `mobile` job
  (`npm ci --ignore-scripts`, typecheck, jest), allowlisted exactly in `tests/security/ci_workflow.test.ts`.
  Contract: docs/mobile/api-contract.md (v1 as built 7, 17 to 19; v2 tasks, stock, photos, minor units).
- **D-153 Phone API review fixes (lane `wt/review-fix`, 2026-12-13; review
  `stages/07_review/output/2026-12-13-phone-app-review.md`).** M1: neither runtime role may touch the phone tables
  at all: a ninth grant statement, `REVOKE ALL ON TABLE <every owner_agent_phone_* table> FROM <role>`, comes last
  for both kinds; the checker names a role holding any privilege there `reads_phone_secrets` (fixed by the grant
  command, like `create_on_public`); the schema gate reads those tables' columns from `pg_attribute` so the
  public processes still start. Pairing codes are stored as HMAC-SHA256 under a 32-byte key only owner processes
  hold (`var/phone_pairing.key`, or `PHONE_PAIRING_KEY_FILE`; made 0600 by the first `pnpm phone:pair`, read by
  `pnpm phone:api` at pairing time; refused when readable by others; the column keeps the name `code_sha256`).
  Device tokens stay SHA-256 of 32 random bytes (256 bits: nothing to search). M2 was already fixed by D-152 and
  is now also tested against a record changed or tampered after it was shown. m1: plain http only to exactly
  `localhost` or a private IPv4 literal (127/8, 10/8, 172.16/12, 192.168/16, 100.64/10), no userinfo. m3: `/me`
  `simulation` is true unless sending is known to be on, with `sending` added. m4: stop-everything answers
  `stopped_here` and `pending_elsewhere` (keeping `stopped`), through a new `stopEverything` on the surface. m5:
  device names are 1 to 60 in the schema and the service, and a bad name is a 400 that never counts toward the
  lockout. m6: phone tasks have source `owner_phone` (migration 0020 widens the check). m7: unknown refusals are
  outcome `refused`, `changed` only for a hash, version or content mismatch. n1: 5xx errors are logged by route
  pattern and error class only; n2: `/healthz` is 503 when not ready; n3: the office's two-decimal rule is
  `officeLedgerDecimal` in `src/domain/pricing/`; n4: `POST /unpair`; n6: `last_seen_at` at most once a minute.
  Contract: docs/mobile/api-contract.md, v1 as built 14 and 20 to 26. Re-run `pnpm db:grant-runtime` for both
  roles after this merges (Bobby).

- **D-154 (2026-12-13, phone app lane, orchestrator):** `.gitleaks.toml` allowlists three test files for the
  generic-api-key rule only: the RFC 6455 sample nonce in `tests/unit/http/carrier/websocket.test.ts`, a made-up
  lock token in `tests/integration/cli/preflight_spool.test.ts`, and a dummy `_API_KEY` in the removed
  `tests/integration/owner/m2_round4.test.ts` (history). gitleaks 8.30.1 flagged them on CI once the repository ran
  Actions; a full-history scan with that version and this config finds no leaks. Bobby made the repository
  public on 2026-12-13 after a full-history scan found no real secret.

- **D-160 (2026-12-13, orchestrator):** `.gitleaks.toml` gains one more AND-condition allowlist (path plus the
  exact value) for three non-secrets gitleaks' generic-api-key rule flags: the planted probe value quoted in the
  re-review report, the phone app's storage key name `gandalf.prefs.v1`, and the made-up Tailscale host
  `tail1234.ts.net` in a phone API test. Any other value in those files is still scanned.
- **D-159 Phone API, app and computer side made production ready (lane prodready, 2026-12-13).** Re-review leftovers:
  R1 the running server re-reads the pairing key whenever the file's device, inode, size, times or mode change,
  checked at every pairing before a code is compared (FL-168 closed); R6 the key is written to a temporary 0600
  file, fsynced, then hard-linked into place (`EEXIST`: another made it, use that); R5 `pnpm phone:api` refuses
  to start unless every migration in the journal is recorded in `drizzle.__drizzle_migrations` (by `created_at`,
  as drizzle decides), and refuses when that table cannot be read (`src/db/migration_check.ts`; phone:api only,
  as the owner role reads it); R2 the app refuses any answer whose `Response.url` is not on the paired origin
  (FL-169 kept for the platform's header handling). Hardening: a Host header allowlist (loopback names, a named
  bind address, `PHONE_API_ALLOWED_HOSTS`; `421 wrong_host`; `0.0.0.0` requires the list); in-memory token
  buckets per device (120, 4/s), per address for codes compared by `/pair` (10, 1/6 s, after the body is
  validated so a bad name costs nothing), and per address for wrong tokens (30, 1/2 s, after the lookup so the
  paired phone behind Tailscale's single address is never slowed), `429 rate_limited` + `Retry-After`; a
  server-made `X-Request-Id` on every answer (a caller's is ignored) and in every log line; warn lines for
  limits, error lines for 5xx, never a token, body, query or message; graceful shutdown on SIGTERM/SIGINT
  (finish requests, close the assistant, then the database; 15 s deadline; a second signal stops at once).
  App: `app.config.ts` over `app.json` (variants by `APP_VARIANT` with `.dev`/`.preview` suffixes, build
  numbers, `allowBackup: false`, blocked Android permissions for microphone, storage, media and overlay;
  identifiers stay the placeholder `app.gandalf.owner` for Bobby to replace), `eas.json` with development,
  preview and production profiles and no account fields, a recovery screen for a screen that throws (never
  shows the error's text), an accessibility walk of every screen in Jest, a `no_answer` wording for a timed-out
  change, and `npm audit` at zero by two overrides that keep SDK 58. CI's mobile job also runs
  `npm --prefix mobile run config:check` (`expo config --type public`, EXPO_OFFLINE=1, per variant), allowlisted
  in `tests/security/ci_workflow.test.ts`. BR-9/BC-9 left unskipped (no recorded decision for `skipIf(isRoot)`).
  Runbook: `docs/runbooks/phone_production.md`. Limitations FL-210 to FL-219.
- **D-155 The owner's writing style (lane `style`, 2026-12-13; Myco parity "it sounds like you").** A style is
  plain features learned by code, never a model-written blob: greeting shape ("Hi {name},"), closing phrase,
  tone (contractions and casual words against full forms and stiff words), length (weighted median words),
  emoji share, phrases of two or three common words seen in two or more messages, and words to avoid (common
  words he removed in two or more edits and never used himself). Sources and weights: his change to a waiting
  message 3 (the edit diff), a pasted sample 2, his own `owner_draft` approved as written 1; a code-written
  message approved unchanged teaches nothing; nothing is said from fewer than three. Customer data is stripped
  first (`src/domain/style/personal.ts`: contact names, capitalised mid-sentence words that are not common
  words, all digits, emails, links, street addresses, card numbers) and only features are stored
  (`writing_style_settings`, `writing_style_observations`, migration 0021, at most 200 kept); phrases and
  words come only from a fixed vocabulary, so a name or product that slips the stripping is still not kept.
  His own settings override each part and are refused if they hold a digit, link, card or stray brace. Off by
  default; off means nothing learned and nothing changed. Applying: models (a specialist granted
  `draft_message`) get bounded guidance that says facts and prices never come from it; code applies only
  additive, meaning-preserving transforms (greeting, sign-off before the STOP line, contractions made or
  spelled out), refuses any result whose digits, `{{placeholders}}` or STOP count changed, and drops additions
  to keep a short writer's text in one SMS. Where: the phone's and assistant's `draftMessage`, the office's
  outbox writer through `ServiceDeps.style_drafts` (set only by owner-side start-up, `src/cli/owner_deps.ts`),
  an explicit restyle of any waiting message (as the owner's change by the hash shown), and a styled **draft**
  version of a follow-up wording that he approves like any other. The public receptionist's drafts and
  automatic follow-up sends are never styled by code. Every styled draft waits for his yes to its exact
  bytes. Learning runs after the yes or change is committed, in a savepoint, and never fails his answer.
  Desktop: Settings > Your writing style (`src/http/admin/view_style.ts`, through `StylePort`). Phone: contract
  section "style", More > Your writing style.
- **D-156 Routines: "Say it once. It's done every week." (lane `recurring`, 2026-12-13).** The owner says or types
  "every Monday at 8, check unpaid invoices and tell me" and it runs on schedule. (1) A schedule is a strict
  structure, never free text (`src/domain/recurring/schedule.ts`): daily, weekly days (weekdays = Monday to
  Friday), day 1 to 28 of every month, the last day of every month, or the first to fourth or last weekday of
  every month, at one HH:MM in the business zone, stored with the zone; the next run is computed in UTC
  (Temporal's "compatible" rule: a wall time skipped by spring-forward runs an hour later, one that happens twice
  runs once, the first time). (2) Plain words are read by deterministic code (`parse.ts`), at the start or the
  end of the sentence; anything not understood or that could mean two things (1 to 6 without AM/PM, midnight,
  "every other", one-time words, two times, the 29th to 31st) gets one plain question, never a guess. A bare 7 to
  11 is the morning and 12 is noon: it is shown in the read-back. A model may propose a structure, but it passes
  the same gate (`checkSchedule`) and code writes the read-back. (3) Stored only when the owner confirms the exact
  read-back: the phone and the computer's page send back the read-back's SHA-256, the assistant's `save_routine`
  is a gated `owner_rule` step whose approval shows the read-back code wrote. (4) Runs: the clock's pass
  (`pnpm clock`, office role) marks due runs and moves the next run to the first after now, so runs missed while
  nothing ran are one run with a `missed` count, never N; a due time while the last run still waits or runs is
  folded into it (a partial unique index allows one live run per routine). The owner server (`OwnerDay` tick,
  owner role, the only process with a model) starts a due run as an owner-agent task of source `recurring` and,
  when it ends, stores its words as the run's result and records an owner event `routine_result` (migration 0022
  widens both checks). Every gate of the owner agent applies, so a routine that would message a customer or move
  money leaves a draft or an approval that waits; it never sends. (5) The tables are `owner_routines` and
  `owner_routine_runs`, deliberately not `owner_agent_*`: the clock and the inspection UI connect as the office
  role, which writes them and never the owner agent's own record; the public role only reads them. Accepted
  consequence: the office role can write a routine's instruction, which becomes an owner-agent request whose
  gated steps still ask (FL-182). (6) Surfaces: assistant tools `read_routine_words`, `save_routine`,
  `list_routines`, `routine_history`, `change_routine` and a ready-made `routines-desk`; phone contract section
  "recurring" and More > Routines; the computer's page `/routines` under Assistant. The older standing tasks
  (`set_standing_task`, `owner_agent_schedules`) stay as they were. (7) Retention: a routine's instruction and read-back and a
  run's answer are personal data (`retention_coverage.ts`, 91 columns). Erasing a contact blanks the routines
  that name them (whole name, number, email), deletes them and cancels their due runs, and blanks answers that
  name them; the age purge blanks routines deleted, and answers finished, before the call-data cutoff
  (`retention_owner_day.ts`).
- **D-157 (2026-12-13, lane `connections`):** Gandalf connects to Gmail, Google Calendar and QuickBooks Online
  ("use what you already have; you choose what it sees"), simulation only until Bobby connects. Each is a
  separate connection with its own grant, recorded **off** when connected, switched on and off, narrowed to
  the uses Bobby ticks (each use asks only its own scopes: Gmail `gmail.readonly` / `gmail.compose`;
  Calendar `calendar.calendarlist.readonly` with `calendar.events.freebusy` for busy times or
  `calendar.events.owned` for visits; QuickBooks `com.intuit.quickbooks.accounting`), and disconnected
  (revoked at the provider, deleted here either way). Connecting is only `pnpm connect <name>`, run by Bobby:
  OAuth 2.0 with PKCE S256 and a constant-time `state` check, on a loopback listener (127.0.0.1, random port
  for Google; `localhost` and a fixed registered port for Intuit), with his own client from
  `GOOGLE_OAUTH_CLIENT_FILE` / `QUICKBOOKS_CLIENT_FILE` (0600, or the matching environment variables); no
  agent creates or types them. Refresh tokens are sealed with AES-256-GCM under `var/connections.key` (0600,
  folder 0700, made only by `pnpm connect`) in `var/connections/<name>.grant`, bound to the name; they never
  reach the database, logs, pages or the phone. Vendors only behind `src/adapters/{oauth,google_gmail,
  google_calendar,quickbooks}` with fakes. Uses: Gmail mail in one label becomes inbox items and leads
  (through the inbound path, card numbers removed, STOP kept), replies are drafted for approval; Calendar
  busy times join booking's busy intervals, booked visits are drafted for approval; QuickBooks open invoices
  are listed next to Money (not in its totals; amounts to minor units in `src/domain/pricing` only when
  exact), overdue ones get a reminder drafted for approval. **Nothing is sent**: the Gmail port has no send;
  an approved reply or reminder becomes a Gmail draft, an approved visit a calendar event, each decided by
  the SHA-256 of the exact shown words and only while the connection and its use are on. Turning a use off
  deletes what it read and withdraws its drafts. Phone: section "connections" of the contract and approval
  kind `connection` (Face ID except calendar visits); mobile More > Connections; desktop Settings >
  Connections. Migration 0023 (tables `connections`, `connection_busy`, `connection_invoices`,
  `connection_seen`, `connection_drafts`). Limits FL-190 to FL-199; runbook docs/runbooks/connections.md.
- **D-158 Push alerts and hold-to-talk on the phone (lane `pushvoice`, 2026-12-13).** Push goes through the
  Expo push service (one adapter for APNs and FCM, `src/adapters/push/` with a port and a fake; Expo's
  current docs read 2026-12-13), off unless `pnpm phone:api` runs with `PHONE_PUSH=expo`; the optional
  `EXPO_ACCESS_TOKEN` (enhanced push security) is Bobby's and is sent only as a header. The phone sends
  its Expo push token only after the owner turns alerts on (`POST /push/token`); tokens are kept per
  device in migration 0024 (`owner_agent_phone_push_tokens`, `_messages`, `_items`; the `owner_agent_phone_`
  prefix closes them to both runtime roles by statement 9), dropped on unpair, on `DeviceNotRegistered`
  (ticket or receipt read 15 minutes later) and on turning off. A beat (default 20 s) in the phone API
  pushes what is new since the phone opted in (alerts, approvals, assistant questions, reminders,
  briefs, answers to phone asks), once per phone (keyed SHA-256 digests, no ids kept in the clear), in
  fixed words with no customer data, money or model text; urgent owner alerts only are time-sensitive.
  Limits per phone: ordinary every 2 minutes and 12 an hour, urgent every 15 s and 30 an hour; several
  things go as one. Voice: `POST /voice/hear` takes one WAV (iPhone, linear PCM 16 kHz) or M4A (Android,
  AAC) of at most 60 s and 2.5 MB, its length read from the file, heard through the existing voice port
  (`PHONE_VOICE=voicebox|elevenlabs`, off by default; the port gains an optional `media_type`, and the
  voice box refuses M4A unsent) and returns only the words, which the app puts in the Ask box for the
  owner to check before `POST /ask`. No spoken approvals from the phone: the route never reaches the
  owner voice desk, and approvals stay a tap and Face ID. `GET /voice/reply/:task_id` speaks a finished
  answer for a voice ask when the owner turned "Read answers aloud" on. Contract:
  docs/mobile/api-contract.md, section "pushvoice". Bobby's steps (Expo project, Apple Developer
  Program and APNs key, Firebase FCM V1 key, Expo access token, voice key): mobile/README.md.
- **D-161 Review fixes for the five 2026-12-13 lanes (review `stages/07_review/output/2026-12-13-myco-gaps-review.md`,
  2026-12-13).** F-1: a test holds the migration journal's times strictly increasing with `idx` and the tags in
  order (drizzle skips an older time for good). F-2: the public runtime role holds nothing on the owner's
  records (`connection_drafts`, `connection_invoices`, `connection_seen`, `owner_routines`, `owner_routine_runs`,
  `writing_style_...`): statement 9 of the public kind revokes them with the phone tables, the checker reports
  `reads_owner_records` (`checkRuntimeRole(query, roles, kind)`, default public), preflight and the schema gate
  skip them as they do the phone tables; `connections` and `connection_busy` stay readable for booking; no
  migration (grants are statements). F-3: a yes to a calendar visit rebuilds its words from the stored target
  (title, details, place, calendar name, time zone) and refuses any difference, as Gmail's do. F-4: the admin
  write inventory counts the style page's writes (29) and checks every table untouched. F-5: one lock file per
  connection (`var/connections/<name>.lock`, O_EXCL, stale after 2 minutes or a dead pid) around refresh,
  connect's write and disconnect; a refresh writes back only while the row is connected. Google's revocation
  ends the whole project permission, so while Gmail or Calendar is still connected the other's disconnect
  deletes its sign-in here but does not revoke (`revoked: "shared_grant_kept"`, contract addition), and both
  pages say they share one Google permission. F-6: Gmail reads one chosen label, by default one named
  "Gandalf", never the whole inbox; an emailed STOP opts out only from a contact's exact stored address, else
  it is held as uncertain with a task. F-7: erasure deletes the person's connection drafts and invoices;
  `pnpm retention:purge` ages the connection tables out. F-8 to F-11: the push beat is awaited on stop; answers
  are capped at 2 MB while streaming; spelled phone numbers and spoken emails are stripped before style
  learning; the routine reader asks about days in two places and today/tomorrow beside a repeat, and reads
  "every 15th". Found on a real PostgreSQL 16 and left for a decision (FL-227): the office role cannot DELETE,
  but the admin's connection and style paths delete rows. Limits FL-220 to FL-229.

- **D-162 The office role deletes from five tables of its own (FL-227, orchestrator, 2026-12-13).** On a real
  PostgreSQL the office role (`pnpm admin`, `pnpm clock`, `pnpm deliver --approve`) could not run the admin's
  Read now, Turn off, narrowing, Disconnect, or the style page's reset and learning: each deletes rows. Chosen
  over moving these to the owner role: the office role gets `DELETE` on exactly `OFFICE_DELETE_TABLES`
  (`connection_busy`, `connection_drafts`, `connection_invoices`, `connection_seen`,
  `writing_style_observations`, by exact name, found by an import walk from the office role's commands) and
  nowhere else. A tenth grant statement grants it for the office kind and revokes it for the public kind, so a
  role that was the office's loses it when given the public grants; `STATEMENT_COUNT` is 10 for both kinds and
  no default privilege carries `DELETE`. The checker keeps `excess_table_privileges` for `DELETE` on every other
  table and for `TRUNCATE`, `TRIGGER` and `REFERENCES` on all of them; a public role holding `DELETE` on one of
  the five is the new problem `deletes_office_records` (fixed by statement 10, so ignored before applying). The
  public runtime role gets nothing new. `officeDeleteTables()` refuses a list naming an undeclared,
  append-only, phone or owner-agent table. Proof: PGlite role tests and `tests/postgres/office_delete_role.pgtest.ts`
  on a throwaway PostgreSQL 16. Existing databases need `pnpm db:grant-runtime --office` re-run (FL-230).
  Limits FL-230 to FL-234.

- **D-163 Re-review fixes N-1 to N-6, and the mobile config check allows the microphone (orchestrator lane,
  2026-12-13).** From `stages/07_review/output/2026-12-13-myco-gaps-re-review.md`. N-1: both Google
  disconnects take one Google-wide vault lock (`google`, always before the connection's own lock; nothing
  takes them the other way round) around the sibling check, revoke, remove and record; only a sibling that is
  `connected` and whose saved sign-in reads back keeps the shared grant, so the second of two simultaneous
  disconnects, or one beside a `needs_reconnect` sibling, revokes. N-2: a stale vault lock is removed only by
  the waiter holding an O_EXCL breaker file named for that lock's exact text (the scheme of the spool's
  `lock_file.ts`, synchronous here), after reading that it is unchanged; nothing is renamed or put back, and a
  holder releases through the same path. Locks record host and pid namespace; one written elsewhere is judged
  by age only, and an empty lock or breaker file by age only. N-3: erasing a contact deletes a connection draft
  tied to their appointment always, and a draft or invoice found by address only when no other contact that is
  not erased holds that address; otherwise the rows stay and are counted as kept. The four counts are in
  `DeletionCounts`, the `contact_deleted` tombstone and the dry run. N-4: an emailed STOP matches one contact's
  stored address in full, letter case aside; forgery stays FL-224. N-5: `pnpm connect` help names the
  "Gandalf" label default. N-6: `stripPersonal` returns "" for text over 8000 characters (nothing learned)
  and bounds the spoken-email pattern's "dot" chains. Mobile (CI on PR 2): `config:check` requires
  `RECORD_AUDIO` to stay unblocked for hold-to-talk (D-158) and still requires storage and overlay to be
  blocked. N-7 not changed. Limits FL-235 to FL-239.

- **D-164 Setup: website import, the setup checklist and a practice call from the phone (lane onboard,
  2026-12-13).** Competitor parity P0 ("paste your website URL", "test call from the app") under invariant 2.
  (1) *Writer*: no overlay file. The existing `writeFacts` (src/config/business_file.ts) already validates the
  whole file, keeps comments and format, keeps the version before and refuses the client's own file without
  `--client-file`; website facts become ordinary fact proposals (new source `website`, with `source_url` and
  `import_id`, migration 0025, a check that ties the three together) and are written only by
  `confirmFact` on the owner's Accept of the exact `value_json` shown (phone, desktop Setup page through an
  `OnboardPort`, `pnpm onboard --website`). (2) *Reading*: a new adapter `src/adapters/website/` is the only
  code that connects; https on 443, public DNS names only (no IP literals, no local suffixes), every hop's
  name resolved once and every address checked against private, loopback, link-local, CGNAT, multicast,
  reserved, documentation and IPv4-in-IPv6 ranges (all must be public), the socket pinned to the checked
  address (DNS rebinding), the peer checked again, redirects re-checked and same-site only, identity encoding
  only, 1 MiB and 10 s a page, 8 pages, 4 MiB and 60 s in all, robots.txt per RFC 9309 (missing allows,
  unreachable allows nothing), no proxy. Off until `ONBOARD_WEBSITE=on` (nothing is fetched by default).
  (3) *Extraction* is deterministic (JSON-LD first, then headings, lists and sentences, a fail-closed hours
  reader); what the pages do not state is not proposed. A model (`ONBOARD_MODEL_READ=on`, off by default) may
  only point at `{path, url, quote}`; a pointer is kept only if the quote is on that page and the same rules
  read a value from it. (4) An import never replaces an open proposal from another source. (5) *Checklist*:
  done only on what was observed (file facts, a non-simulated call in 30 days, a paired phone, a live push
  token); a source that cannot be read is "Not known". Connections are optional. (6) *Practice call*: the
  existing `pnpm practice` child (scripted, no database, no secrets) now prints each call's transcript; the
  phone shows it line by line, labelled practice. Practice questions moved to
  `src/domain/onboarding/practice_questions.ts` unchanged. Phone contract section "onboard"; mobile More >
  Setup, Import from website, Practice call; desktop Home > Setup and a Home line until complete.
  Limits FL-250 to FL-259.
- **D-165 Live calls: the owner's word into a call through a queue the brain reads; missed-call text-back by
  approval; reply by text (lane livecalls, 2026-12-13).** Competitor parity (live call feed and take-over,
  missed-call text-back, two-way texting). The owner watches calls and chats in progress on the phone
  (`GET /live`, `GET /live/:id?after=`) and on the computer's page Live now (`/live`, Inbox), with the words so
  far (card numbers masked) and what the caller seems to want, read by code from what the call stored, never
  by a model. His word is a typed row in `live_call_requests` (migration 0026: `say` with at most 300
  characters, `wrap_up`, `take_over`, `hand_back`; one `wrap_up` per call), written by
  `src/services/office/live_feed.ts` (an owner folder; the phone API and the inspection pages import it, no
  public code does) after the spoken-claims guard with an empty ledger. The brain reads pending rows through
  `src/services/live_requests.ts` (shared, imports nothing of the owner's) at the call's next turn
  (`src/receptionist/owner_requests.ts`, after the emergency check), checks a line again with the call's own
  ledger (`src/domain/safety/owner_line.ts`), speaks it as "a message from the team", and records the outcome
  in `live_call_request_outcomes`, the one new table the public role may write; `live_call_requests` is
  read-only to it. "I'll call them back now" makes a callback task for the owner and the receptionist wraps up
  politely and ends the call; a web chat can be taken over (the model stays quiet; the visitor's page polls
  `/chat/updates`, which asks the brain's new `POST /v1/text/updates`) and handed back. Missed-call
  text-back is function 1 of the follow-up engine with a new setting `missed_call_text_back_sending`
  (`owner_approves_each`, the default, or `automatic`): waiting means a per-send approval standing on the
  approved template's id, so changed words void a waiting yes; a caller who never spoke is texted even when a
  recovered-call callback task exists, a caller who spoke and left a lead or task is not. The phone sets the
  switch, the mode and the words (`/text-back`; saving the words approves them). A reply by text from a
  thread (`POST /inbox/:contact_id/reply`) drafts into the outbox in reply to the contact's last text, refused
  after STOP and when STOP can't be read (fail closed), and waits in Approve like any message. Rejected: the
  owner world calling the brain over HTTP (a second credential and a path from owner code into the public
  process), and server-sent events (polling is enough at this scale and needs no long-lived connections).
  Limits FL-260 to FL-269.
- **D-166 Estimates from the phone, drafted from the price book, accepted by a signed link (lane quotes,
  2026-12-13).** The phone builds estimates through new owner routes (`/m/v1/quotes/...`,
  `src/owner/phone_api/routes_quotes.ts`) over new office services (`quote_builder.ts`, `quote_templates.ts`,
  `quote_draft.ts`, `quote_answers.ts`) that end in the existing `draftEstimate`/`reviseEstimate`, so every
  total is `src/domain/pricing/`'s. A price book line carries its code and no price; an own line carries a
  price; a line with neither is refused ("needs a price"). A markup ceiling `pricing.max_markup_percent` is
  checked by `checkMarkup` in the pricing domain. Templates keep title, terms and lines (codes for price book
  lines), not the customer or notes (migration 0027: `estimate_templates`). Draft-for-me
  (`adapters/estimate_drafter`, an owner folder; scripted fake and an Anthropic adapter, off by default) sees
  only codes, descriptions and units and the owner's words; a proposed code found in the price book becomes a
  priced line at the price book's price, anything else a `needs_price` line, and nothing is saved until the
  owner creates the estimate. Acceptance: a sent estimate's message carries `/e/<token>`, an HMAC-signed
  token (`SITE_LINK_SECRET`) naming one estimate version and an end time (`website.estimate_link_days`,
  never past the estimate's last day). The public site (`routes_estimate_link.ts` over neutral
  `src/services/quotes/`) shows only that version and writes only a row in the new public table
  `estimate_answers` (typed name, tick, time, keyed address hash, SHA-256 of the version shown); the owner's
  side settles answers when it next reads estimates (`applied` only if the version, state, date and hash
  still hold, else `stale`), marks the estimate accepted, leaves the lead to the owner, and raises the push
  "A customer answered an estimate." (tab `quotes`). Plan D5 stands: a typed name and tick are enough for
  now; ask counsel before the first real customer. Contract section "quotes". Limits FL-270 to FL-279.
- **D-167 Google reviews with approval, owner reports, and the weekly brief (lane reviews, 2026-12-13).**
  (1) Google reviews are a fourth connection, `google_business` ("Google reviews"), not a use on the Gmail or
  Calendar connection: the Business Profile may be managed by another Google account than the mailbox, its one
  scope (`business.manage`) is wide and needs Google's separate API approval, and switching or disconnecting it
  must not touch mail or calendar. It reuses the connections lane's PKCE loopback sign-in, sealed vault, lock,
  `pnpm connect` (plus `pnpm connect locations` to pick the one business read) and the on/off and use rules;
  its uses are `read_reviews` and `reply_reviews`, both off until he turns them on. Because Google's revoke ends
  the whole permission, the shared-grant rule of D-161/D-163 now covers every Google connection (Gmail, Calendar,
  Google reviews). The adapter (`src/adapters/google_business/`, port, HTTP, fake) uses the v4.9 reviews API
  (GA) with Account Management v1 and Business Information v1; the v1alpha Reviews API is noted as the
  successor (research `docs/research/2026-12-13-reviews.md`). Reviews and replies live in their own tables
  (migration 0028: `business_reviews`, `business_review_replies`, `weekly_brief_settings`), out of the public
  role's reach; card numbers in review text are redacted before storing. Code writes one reply per unanswered
  review (fixed sentences by rating band, styled by his writing style when on); his own words replace it as a
  new reply with a new hash. **No reply is posted without his yes**: a yes names the SHA-256 of the exact words
  shown, is claimed once, and posts only while `reply_reviews` is on; on the phone it is an `/approvals` entry of
  kind `review` with Face ID, on the desktop a same-origin form with the hash. A 1 or 2 star review without a
  reply is a low-rating alert until seen or answered, pushed once as an open signal (tab `reviews`). Turning
  "Read reviews" off or disconnecting deletes the reviews and replies kept here.
  (2) Owner reports are counted by SQL in `src/services/reports/report.ts`, never by a model: calls answered and
  missed, leads by source (email, website, phone, other), lead to estimate and to job, estimates sent and
  accepted, money invoiced and paid per currency in integer minor units (words only through
  `src/domain/pricing` `reportMoneyText`), overdue as of now, and the median first response for leads that did not
  come by phone; by Monday weeks or months in the business zone (`src/domain/reports`), demo rows left out.
  Phone (More > Reports: single-hue bar charts validated with the data-viz validator, each value as text, read
  out as one sentence, and a numbers table) and desktop (Reports page, same rules).
  (3) The weekly brief is its own setting (off by default; a day and a time in business time), not a routine:
  routines run his instruction through the assistant, while the brief must be built by code. It is built from
  last week's report and counts of what waits for him (approvals, messages, connection drafts, review replies,
  low reviews, tasks, alerts, questions), with no names or customer words, and sent once per due time as an
  owner event of kind `briefing` (pushed as "Your brief is ready." when push is on), guarded by the schedule
  fires table so two ticks never send twice. Contract section `reviews` in `docs/mobile/api-contract.md`.
  Limits FL-280 to FL-289.

- **D-168 The phone in the field: a sealed read cache, a queue of safe actions with replay keys, voice job
  notes, and the connection fixes V-1 to V-3 (lane field, 2026-12-13; recorded at integration 2026-12-14).**
  Offline, the phone shows the last answers it kept for Today, Inbox and threads, Jobs and each job with its
  notes, Contacts, Tasks and Alerts, always marked "Offline, last updated ...", sealed at rest with
  AES-256-GCM under a key in the Keychain / Keystore bound to each entry's name, and cleared on unpair
  (`mobile/src/offline/`; new dependency `expo-file-system`). Six safe actions may be queued while offline
  (a job note, a job photo, a task closed that is not urgent, stock taken in, a draft message, an alert
  acknowledged); each carries an `Idempotency-Key`, and the computer does each at most once per key and
  phone (`src/services/owner/phone_idempotency.ts`, migration 0029 `owner_agent_phone_idempotency`): a 2xx
  answer is kept seven days without its word fields and replayed, a refusal frees the key, a reused key is
  refused, a claim that never finished is answered `unsure` and never done twice. Money, approvals and
  anything behind Face ID take no key and are never queued: they need a live check of the exact bytes and
  Face ID at that moment. The queue sends in order and stops at the first refusal for the owner to decide,
  so his order is kept. Job notes are the owner's own (`owner_job_notes`, not shown to customers, card
  numbers refused, erased with the job's contact); a voice note is heard by `/voice/hear` and saved only
  after he confirms the words. Rejected: a general offline write-ahead of every action (money and approvals
  must not be done from a stale view) and keeping the answer's words for replays (personal words would sit
  in a cache table for a week). Connections: a chain of crashed lock breakers is swept (V-1, closes FL-240),
  a Google connect saves under the Google-wide lock (V-2, closes FL-241), and a disconnect that waits out
  the lock answers `409 busy` with plain retry words (V-3, closes FL-242). Contract section "field".
  Limits FL-290 to FL-295.

- **D-169 Round 2 combined on one branch (integration, 2026-12-14).** The five round 2 lanes (D-164 to
  D-168) are merged into `claude/round2-integration` off `main` in migration order. Migration journal:
  main's entries untouched, 0025 to 0029 appended with strictly increasing `when`; snapshots chained (each
  `prevId` is the previous snapshot, each holds the previous tables plus its own migration's), proved by
  `pnpm db:generate` printing "No schema changes". Shared code combines both sides (the phone API's route
  wiring, the push signals: estimate answers and low reviews, the phone's API interface and mock, the
  runtime role's no-access lists, the Google-wide lock now covering Google reviews). Tests that pinned a
  count or a list from one lane's view (admin writes, places, said fields, brain routes, role tables,
  retention coverage, the package allow-list) now name all five. Fixed at the root while combining: the
  reviews lane had not classified its columns for retention (now five personal, eight not); a low-review
  push opened Today (tab `reviews` was not a push link); the reviews page put `pnpm` commands in the
  page's own words (now in Details); the weekly brief's preview was marked as a person's words; the quote
  templates had an archive route but no control on the phone. Limits FL-310 to FL-313.
- **D-170 The phone app opens on the conversation, with a side drawer and a dark-first design system (lane
  `redesign`, 2026-12-14).** Bobby asked for the iPhone app to look and feel closer to a chat-first assistant
  app and an operations assistant app he likes; only their patterns are used, never names, logos, artwork or
  trademark colours. Decisions: (1) Home (`/`) is the conversation (Ask's logic moved to `HomeScreen.tsx`;
  `AskScreen.tsx` re-exports it and `/ask` shows it as its own page with Back, so alert and push links keep
  working). (2) A side drawer replaces the five-tab bar; its places come from `moreMenu.ts` through
  `drawerMenu.ts` (core Today, Inbox, Approvals; then Jobs, Money, Stock, Routines, Connections, Settings;
  then the rest in their groups), so a place added to `MORE_GROUPS` appears by itself. Every place is a page
  on top of Home with Back. (3) Home's stream: greeting, the brief as Gandalf's first message, up to two
  approvals as compact cards whose Approve and Decline appear only after the card is opened and every word is
  shown (digest of exactly those bytes; Face ID as on Approvals; the shared `useApprovalDecider` and
  `ApprovalBody` serve both), up to four needs-you cards with one action each, the assistant's questions, the
  chat with steps folded into the answer. (4) Composer pill: + (stock photo, job photo, job note), hold-to-talk
  mic, send arrow while typing, Stop while running; holding the mic shows a full-screen voice state using the
  recorder's metering when available. (5) Design system: dark first (light follows the phone), near-black
  canvas, surfaces instead of borders, neutral-ink primary actions, one lantern-amber accent, type scale and
  8-point spacing in `theme.ts`, haptics through `lib/haptics.ts`; documented in `docs/mobile/design.md`.
  (6) Recent chats are kept in memory only (no API added). (7) `/routines`, `/connections` and `/style` are
  now registered inside the pairing guard, and a test keeps every route but pairing there. No server or API
  change. Limits FL-300 to FL-309.
- **D-172 The phone app renders only what changed: shared answers, a subscribed poll beat, memoised rows
  and tuned lists (lane `perf`, 2026-12-14).** Bobby asked for "high fps refresh and smooth scrolling".
  Measured first (Jest render counts with React's `<Profiler>`; frame times on the Expo web export with the
  CPU slowed 4x), then: (1) `useResource` keeps the objects of everything that did not change in an answer
  read again (`lib/share.ts` `shareEqual`, list items matched by id), so a poll that finds nothing new
  renders nothing and one changed row renders that row; its returned object and functions are stable.
  (2) The live poll's tick and latest event are a subscription (`useLiveTick`, `useOnLiveTick`) instead of
  part of `useLive()`'s value, which now holds the approvals count and `refreshApprovals` only. (3) Inbox,
  Jobs, Contacts, Calls: memoised rows, stable `renderItem` and `keyExtractor`, `LIST_TUNING` (12 first,
  batches of 6, a window of 7, `removeClippedSubviews` on Android only); no `getItemLayout` because no row
  has a fixed height. (4) Today's needs list is a virtualised `FlatList` (it was a `ScrollView` over every
  row). (5) Home's stream pieces and Thread's messages are memoised with stable callbacks, so typing renders
  the composer only. (6) No dependency added: FlashList was not needed by the measurements. (7) A render-
  count budget test guards (1), (3) and (5); `mobile/scripts/scroll-perf.mjs` (not in CI) measures frames;
  practice-only long lists through `api/mockBulk.ts` (`__gandalfMockRows`, mock mode only). No server, API
  or look change. Numbers in `docs/mobile/performance.md`. Limits FL-325 to FL-329.
- **D-171 The phone app goes monochrome in dark and beige pastel in light, with springy motion (lane
  `palette`, 2026-12-14).** Bobby asked: "make the phone design, black and white or beige pastel/ white, and
  get to work on making this app beautiful and perky ... myco/grokbot ui mix". Patterns only; no names,
  logos, artwork or trademark colours. Decisions: (1) Dark is a true-black canvas (`#000000`), grey surfaces
  (`#121212`, `#1E1E1E`) and white ink; the accent is white. Only `danger` and `good` keep a soft,
  desaturated tint (rose, sage) so urgency reads at a glance, always with words beside it (FL-324).
  (2) Light is a warm cream canvas (`#F6F0E6`), white cards, warm near-black ink (`#1C1917`), a soft peach
  accent with a clay ink for text, sage for good and blush for danger. (3) The lantern amber is removed from
  the palette and every colour in `mobile/src` comes from it: switch thumbs (`thumb`, `webThumb`) and the
  report bars (`chart`) were the last hard-coded ones; a test fails on any hex outside `theme.ts`. Every
  text pair stays at WCAG AA 4.5:1 and graphics at 3:1, both palettes. The app icon and splash art are
  unchanged (FL-321). (4) Motion lives in `mobile/src/ui/motion.tsx`: `PressableScale` (press sinks to 0.96
  and springs back) on buttons, icon buttons, rows, chips, cards and drawer items; `Appear` (fade and spring
  up) on chat messages, the brief and the running steps; `TypingDots` for the step Gandalf is on; the
  drawer opens with a spring and its scrim fades with it. Only transform and opacity, native driver on the
  phone, React Native's `Animated`, no new dependency, list rendering untouched (another lane owns it).
  (5) Reduce Motion is asked at app start and followed; until the phone answers, and while it is on,
  nothing moves (FL-323). (6) Haptics: a light tap on send and on Approve (before Face ID), a selection tick
  on chips and opening the drawer, as before for the rest. Limits FL-320 to FL-324.

- **D-173 Hardening pass after the fast-track merge (2026-12-15).** bobby approved hardening the items
  deferred from PR 4. (1) A web chat's poll is not activity unless the owner's turn says or does something,
  so an open tab can't hold an idle call forever. (2) A call that ends just before the owner's turn tells the
  visitor the chat ended, not that the service is down. (3) An error answer frees the phone's replay key
  only when nothing was written: a route can say "nothing" (job photo, no folder yet) or "some" (stock
  intake after its item is written); otherwise a 4xx frees it and a 5xx keeps it, like a request that never
  finished, so a retry is never done twice. The sealed offline store forgets its key even if removing its
  files fails. A web chat whose call ended elsewhere is told so on its next poll. (4) An expired review
  reply is judged expired before its hash is compared (withdrawing posts nothing). (5) Unpair resets the
  phone's screen even if clearing the offline store fails. (6) Approve gives a selection tick, not an
  impact buzz, before Face ID. Records: FL-330 to FL-336 closed in simulation; FL-337 and FL-338 open.

- **D-174 The test drive finds PostgreSQL and is set up by one script per platform (2026-12-16).** Bobby asked
  for a one-click setup for Mac, Linux and Windows. (1) `findPgBin` replaces the fixed Homebrew folder:
  `GANDALF_PG_BIN` (used as given or refused by name), `pg_config`, PATH, Homebrew (`postgresql@17` first),
  the distribution folders, Program Files on Windows; an existing `var/pg17` takes its own major version,
  a new one needs 15 or later. (2) `pnpm testdrive --check` makes the database ready and reports the parts
  without a key. (3) `scripts/setup/` installs Node 26 and pnpm only into `var/` (checksum-verified
  download, after asking), never a system package without asking, never a login or a key; the cluster is
  the same throwaway one as D-045 (trust, 127.0.0.1:54329, no socket). Tested on Linux only
  (`docs/runbooks/setup.md`).

- **D-175 Pairing a phone is a button on the owner's assistant page (2026-12-18).** Bobby asked that
  pairing normally be a QR on the computer rather than a terminal command. The owner server (owner world,
  owner database role, 127.0.0.1 only, bearer token from the page's fragment, same-origin POST) gets
  `POST /api/phone/pair`, wired by `pnpm owner:server` to `makePairingOffer`: the same code, key and
  address rules as `pnpm phone:pair`, which stays. The page draws the QR from its modules (no image, so
  the CSP is unchanged) on a light square and shows the code to type and the address. Not on the
  inspection UI (`pnpm admin`): it runs as the office role, which by design cannot touch the phone tables
  (statement 9). Invariant 12 holds: a code is made only when Bobby presses the button on his own page.
- **D-189 Who holds a web chat is durable and rebuilt after a brain restart (lane chathold, 2026-12-19).**
  Closes FL-261. The record is the call's own rows: the last take-over or hand-back the brain carried out
  (`live_call_request_outcomes.outcome = 'said'`) on an open, non-simulated web-chat call
  (`heldWebChats` in `src/services/live_requests.ts`); no new table, no migration. The session's
  `ownerHolds` is only this process's copy. At a shutdown (`LiveCalls.endAll`) a held chat with nothing owed
  to storage is dropped without ending its call row (`suspendHeld`); anything else is ended as before. At
  start-up (`onReady`, after the orphan pass) `TextConversations.restoreHeld` gives each held chat a new
  session that takes up the same call id (`resumeHeld`, `src/receptionist/chat_hold.ts`): no greeting, no
  new row, held from the first turn, idle counted from the last stored turn. A chat nobody holds, one
  handed back, or one silent past the hold limit is closed instead. A failure never stops the start: that
  chat is answered by the receptionist as before. The receptionist reads the hold through the
  `LiveRequestsPort` it already had; it imports no owner code. Limits FL-342 to FL-346.
- **D-190 A held web chat has a 4-hour idle limit (lane chathold, 2026-12-19).** Closes FL-338.
  `HELD_CHAT_IDLE_MS` (4 hours, `src/domain/shared/chat_hold.ts`; `limits.held_idle_session_ms` overrides it
  and is never shorter than the ordinary limit) applies while the owner holds a web chat, in the brain's
  idle sweep and in the owner's live view, so both agree on when it is over. Reason: the owner may answer
  from a job site; 15 minutes of silence is ordinary for him, while a tab left open for hours is not a
  conversation. After a hand-back the 15-minute limit applies again. Limit FL-347.
- **D-177 The phone's Recent chats are read from the computer (2026-12-19, lane phoneroutes).** Closes FL-301
  and FL-302 in simulation. (1) Two read-only routes in the owner world, behind the paired phone's token:
  `GET /m/v1/ask/conversations` (paged by a `<last activity>_<id>` marker, newest activity first, a title
  that is the first question as one line of at most 80 characters, the last activity time, the number of
  turns, the newest turn's state) and `GET /m/v1/ask/conversations/:id` (the newest 100 turns, oldest
  first, without steps). (2) No table and no migration: a chat is the `owner_agent_tasks` rows that share
  a `conversation_id`; migration 0033 was not used. (3) Only chats in which the phone asked something are
  listed or opened; the computer page's, the terminal's, spoken ones and routine runs are left out
  (FL-350), so Recent shows what the owner did on the phone and a routine's run can't be continued as a
  chat by mistake. (4) On the phone the drawer asks for the list each time it opens and merges it with the
  session's chats, which stay as the fallback when the computer can't be reached or is older than the
  route. Opening a chat reads it again from the computer and polls a turn that is still live, so an answer
  that came while another chat was open shows there. Nothing of a chat is stored on the phone (FL-352).
  Alternatives not taken: keeping chats in the phone's sealed store (a second copy of the owner's words to
  erase and keep in step), and listing every source (clutter from routine runs).

- **D-178 Home's "Job note" saves the note on the job itself (2026-12-19, lane phoneroutes).** Closes FL-307
  in simulation. The direct route already existed (`POST /jobs/:id/notes`, lane field, D-168) and is one
  of the six queued actions (FL-291), so no route was added: Home's "Job note" now opens a sheet with a
  job picker (`GET /jobs`, kept offline by the read cache) and a note box, and saves through the same
  `job_note` action as the job's own screen (replay key, kept on the phone when the computer can't be
  reached). The box is no longer pre-filled with "Add a note to the job for " for the assistant; asking
  the assistant in words still works as any question does. Typed only; a spoken note stays on the job's
  screen (FL-354).
- **D-179 A written-draft check before the owner's yes and before anything goes by itself (2026-12-19).**
  Lane delsafety. Every written message to a customer is read by code (`src/domain/delivery/draft_check.ts`)
  for: a link to a host that is not the business's website (`website.address`), an allowed host
  (`messaging.allowed_link_domains`) or the owner's booking or review link; a phone number that is not the
  business's (`website.contact.phone_e164`, the hand-off number, `messaging.business_numbers_e164`) or the
  person's own; card details, gift cards, wire or money transfers and digital currencies; and payment asked
  for in a message that carries no estimate or invoice. The program's own "never send a card number"
  warning is read past. It says why in its own words (never a whole number, never a card). (1) A message
  that goes with no yes (an automatic follow-up) does not go when flagged: blocked `draft_flagged`, owner
  told by a task. (2) A one-by-one message shows the findings beside its Approve (desk) and in its payload
  (phone, so the hash covers them); a yes must name the findings it was shown (`flags_seen`), anything
  else is `changed`, none is `flagged`. The owner may still approve: the check informs, it does not decide
  for him. Unknown config allows nothing (invariant 2). Limits FL-360 to FL-362.

- **D-180 Card numbers at the last moment, and new words for a message that may hold one (2026-12-19).**
  Lane delsafety. (1) The delivery worker asks the one card rule (`card_address.ts`) once more of exactly
  what would leave for a customer; a match never goes (blocked `may_hold_card`, a task for the owner that
  quotes nothing); an error in the check refuses (FL-339). The owner's own alerts are not judged by it. (2)
  Words alone that may hold a card number can be replaced: an empty box on the desk, the change route on
  the phone; the new words are screened alone and beside the person's name, and words that may have held
  a card teach the writing style nothing. An address or name that may hold one is not mended by words
  (FL-340). (3) "Sending stalled": approved messages unsent past `messaging.stalled_after_minutes`
  (default 30) are said in the briefing and in the phone's `/today` as a count and the oldest age only
  (FL-363).
- **D-181 Online invoice payment by link, behind a payment port (lane payments, 2026-12-19).** From the
  competitor matrix gap "Take card payments" (P1). (1) Hosted checkout only: the customer types the card
  on the provider's page; no card detail reaches Gandalf, a prompt or a transcript (invariant 6). (2) The
  provider is a port (`src/adapters/payments/port.ts`) with a fake for tests and a Stripe-Checkout-shaped
  HTTP adapter (no SDK), off unless `PAYMENTS_PROVIDER=stripe` with `STRIPE_SECRET_KEY` and
  `PAYMENTS_RETURN_URL`, all set by Bobby (`docs/runbooks/payments.md`). (3) The amount is the invoice's
  remaining balance, decided by `payLinkAmount` in `src/domain/pricing/` in integer minor units, only
  for currencies the ledger keeps in hundredths, never for a disputed invoice; the owner's seen number,
  total and balance must still hold. (4) One open link per invoice; a new link, a manual payment or a
  void closes it and withdraws its unsent message. (5) The message carrying the link goes through the
  normal approval queue. (6) Phone: `pay_link` on invoice detail, `POST /invoices/:id/pay-link`
  (Face ID), `POST /invoices/:id/pay-link/seen`; assistant: `invoice_pay_link` (approval) on a
  `pay-links` desk. Migration 0031. Limits FL-370 to FL-379.

- **D-182 A payment provider's event is written by the public line and applied by the owner's side
  (lane payments, 2026-12-19).** As with estimate answers (D-166): `pnpm carrier` verifies the
  signature (`Stripe-Signature`, HMAC-SHA256, 5-minute tolerance; fail closed, 403 with no words) and
  only inserts into `payment_provider_events`, once per (provider, event id); the public role writes
  nothing else of payments. The owner's side (`settlePaymentEvents`, run before Today, the invoice and
  on the push beat) applies each event once (`payment_event_outcomes`), with the invoice locked: a paid
  page with exactly the link's amount and currency on a still-owed invoice becomes a payment of method
  `card_online`, recorded by `payment_provider`, through the same `putPayment` as a manual one;
  anything else is kept `unapplied` for the owner and the invoice is untouched. The owner is told by a
  Today card and a push in fixed words with no amount or name.
- **D-183 Estimate answers settle on the owner's timers; winning the lead stays one owner tap (2026-12-19,
  lane settler).** (1) FL-272: `settleAnswersTick` (src/services/office/quote_answers.ts) runs the same
  settling as a read, never throws, on the owner server's day tick (`OwnerDay.tick`, every 15 s; no change
  to `src/cli/owner_server.ts`) and on the phone API's 60-second tick (`ownerMinuteTick`,
  src/services/owner/minute_tick.ts, which also carries the weekly brief of D-167). Every answer is settled
  once whoever settles it, so the push "A customer answered an estimate." is raised once. Reading still
  settles. (2) FL-273: an acceptance does not mark the lead won (that edge stays the owner's). The phone's
  estimate carries `suggestion: mark_lead_won` while the estimate is accepted and the lead is neither won
  nor lost, computed from the records (nothing stored, so it cannot go stale). The tap
  (`POST /estimates/:id/lead-won`, `markLeadWon`) moves the lead through the lead machine as the owner and
  audits `lead_won_after_acceptance`; a second tap changes nothing; a lost lead is refused. No Face ID:
  no money moves and nothing reaches a customer.

- **D-184 Usage against the call caps; reviews purged by age (2026-12-19, lane settler).** (1)
  `GET /usage` (src/services/owner/usage.ts) counts this month's calls, chats, sent messages and the owner
  assistant's turns and tokens by SQL, and each configured call cap over the caps' own 24-hour window and
  rows. A cap at or over 80% (`USAGE_WARN_PCT`) is flagged and named in `warning`, which Today shows.
  There is no money spend cap in the code, and neither the receptionist's tokens nor a model price are
  recorded, so `spend` and `receptionist_tokens` are null ("Not measured yet"), never zero (FL-381). (2)
  FL-310: `retention.review_days` (default 730, a placeholder until Q-19) ends a stored Google review once
  its last change on Google, the review's or its reply's, is older; its kept replies go with it. Purged by
  `pnpm retention:purge` (dry run counts; `--confirm` deletes and audits `reviews_expired` with counts and
  the cutoff only) and after every read; a read does not keep a review already that old. Google is not
  touched.
- **D-185 Job checklists are the owner's own lines, with saved lists by job type (2026-12-19, lane
  jobsched).** For the competitor matrix row "Scheduling, dispatch, job checklists, time tracking" (P1).
  (1) A checklist line is one line of the owner's words (1 to 200 characters, no control character, no card
  number), at most 100 per job; removed lines keep their row out of view (the office role holds no DELETE);
  the words are blanked when the job's contact is erased. (2) A "template" is only what the owner saved from
  a job for that job's type (`jobs.service_id`); nothing is made up, a type with nothing saved offers
  nothing, and saved lines are added to a job only when he asks (lines it already has are skipped). (3) The
  tables are `owner_job_...` and the public role has no grant on them. (4) Adding and ticking may wait in the
  phone's field queue (replay key; the tick carries the time it was done); reorder, remove and templates
  need the computer. Limits FL-390, FL-391, FL-395.

- **D-186 Time tracking is the owner's own clock, UTC inside, corrections audited (2026-12-19, lane
  jobsched).** (1) There is no crew or staff record, so none is invented: only the owner is clocked, one
  clock at a time (a partial unique index decides a race); `worker` is kept on each entry for a later crew
  record (FL-392). (2) Entries are UTC instants; the office and the phone show and take wall times in the
  business's zone (a skipped wall time is refused, a repeated one is the earlier). (3) The job's total is
  the closed entries; the phone adds the running clock on screen. (4) Every clock in, clock out, correction
  and removal is one audit row with the times before and after; removing keeps the row. (5) Clock in and out
  may wait in the field queue with the time the owner tapped (at most seven days back, two minutes ahead);
  the phone always sends `at`, so a live send and its replay are the same bytes. Corrections are never
  queued. Limits FL-392 to FL-399.
- **D-187 Lead intake by code: notification emails, lead source, service area (lane leadintake, 2026-12-19).**
  (1) Lead-notification emails are parsed by code (`src/domain/lead_email/`), never a model. The source is
  decided from the From address alone: each marketplace's own domains (subdomains count) plus senders the
  owner lists in `lead_intake.senders`; a website form has no sender until one is configured. Mail that only
  looks like a notification is an ordinary email from its sender. Only labelled values are taken ("Phone:
  ..."), plus a name in a few fixed subject shapes; anything else is unknown. The customer in the body
  becomes the contact (matched by email or phone first), never the sender, and no reply is drafted to a
  marketplace. Card numbers are removed before parsing. (2) `leads.source` (migration 0034) is set by code:
  phone, website (chat or form), email, website_form or a marketplace; null on older rows, shown as phone
  when the lead has a call. It is shown in the CRM, on the phone and in reports (`sources`). (3) The
  service area is optional configuration (`service_area.zones` of postal prefixes and towns); absent means
  unknown. A place outside every zone is outside only when the owner says the list is complete. The
  public tool `check_service_area` (tier 0) speaks server-built words; a trip fee comes only from
  `tripFeeFor` in `src/domain/pricing` with a configured fee in the business currency. The client's
  `business.yaml` was not changed. Limits FL-400 to FL-402, FL-406 to FL-408.

- **D-188 Spam screening after a call, owner-blocked numbers, nothing deleted (lane leadintake, 2026-12-19).**
  (1) When a call ends, code screens it (`src/domain/spam/`): an emergency always wins (urgent, the
  emergency script heard, or any caller words the emergency lexicon matches); otherwise a number the owner
  blocked, a spam phrase in a short call (at most 4 caller turns) that left nothing and did not ask for a
  person, or `repeat_calls` earlier empty calls from the number in `repeat_window_hours`. A screen that
  cannot be read screens nothing. (2) A spam call is answered like any other; afterwards it gets no task,
  its summary starts with code's words, `calls.spam_reason` is set, and its lead and tasks are left out of
  the lists and reports and it is never texted back. Every reader treats an urgent call as not spam.
  (3) `blocked_numbers` (owner-only writes; the public role reads it) keeps every block: unblocking sets
  `unblocked_at` and lifts the `blocked_number` mark from that number's calls. The phone gets
  `POST /calls/:id/block`, `/unblock` and `/not-spam`; an urgent call's number is never blocked from it.
  Limits FL-403 to FL-405, FL-409.

- **D-191 A pay-link message carries its invoice; its stored checkout address is the only link let through (review fixes, 2026-12-19).**
  (1) The written-draft check counts a message named by `invoice_pay_links.message_id` as carrying its
  invoice. (2) Each payment adapter names its checkout hosts (`PaymentPort.link_hosts`, one table in
  `src/adapters/payments/port.ts`: Stripe `checkout.stripe.com`, the fake `pay.example.test`).
  `createPayLink` refuses and closes a page on any other host. The check reads past the stored address only
  where it stands whole in the words and is on its provider's host; every other link, number and word is
  checked as before. (3) A cancelled link whose page has not lapsed is the queue of pages to close: whoever
  holds the provider port closes them and sets `expires_at` to the moment it did (no migration). (4) A
  dispute is part of the pay-link decision under the invoice's lock, and pricing's `judgeOnlinePayment`
  keeps a payment on a disputed invoice unapplied (`invoice_disputed`). Limits FL-410, FL-411, FL-415, FL-418.

- **D-192 Spam needs a call that left nothing, a blocked number included (review fixes, 2026-12-19).**
  Amends D-188 (1): `blocked_number` applies only when the call left nothing; a lead, task or product request
  from a blocked number stays listed. An earlier call is empty for `repeat_caller` only with no contact,
  lead, visit, task or product request, the post-screen review tasks (`SCREENED_CALL_TASKS`) excepted.
  Limits FL-413, FL-414.
