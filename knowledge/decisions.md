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
