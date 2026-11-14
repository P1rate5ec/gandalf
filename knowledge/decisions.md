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
- **D-022 Proof before more kernel: the order and the lighter process APPROVED by Bobby in session ("Yes, both", 2026-11-13); the other points below still open (coordinator's proposal, after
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
