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
- **D-023 A judged "agreed" stands only on an allow-list of words (wave 2 task 7; decided by the
  coordinator on Bobby's behalf; for Bobby to check).** A reply not matched by the plain lists
  commits only if the judge says "agreed" and every word is on a fixed 63-word list with three
  positional rules (`src/domain/confirmation/reply.ts`). Reason: a deny list can never be
  complete, and a wrong "agreed" commits something the caller did not agree to while a wrong
  "hedged" costs one re-ask. Cost: true agreements that name anything are asked again; "mm-hmm" and
  "uh-huh" never commit by voice; sarcasm and a misheard digit that lands on a list word remain.
  Never measured against a real model.
- **D-024 A spoken report is applied whole or not at all, and a failing embedded report is dropped
  (wave 2 task 8; decided by the coordinator on Bobby's behalf; for Bobby to check).** The turn's
  rewrite, the heard marking and the wait are one transaction, so a report that threw can be sent
  again. A report carried inside the next input that is refused or throws is dropped, audited by
  code only, and the input still runs (invariant 7: never lose the lead). Cost: a report lost to a
  transient error leaves that read-back unheard, so the caller is asked again or goes to the keypad.
- **D-025 The model-call cap honours a plain spoken answer (wave 2 task 11; decided by the
  coordinator on Bobby's behalf; for Bobby to check).** Reply-check requests count toward
  `max_model_calls_per_call`. At the cap, a plain "yes" or "no" to a keypad prompt that was
  reported heard is still honoured, because the plain lists need no model call; anything else
  fails closed to the keypad. The plan would have hung up on a caller who had heard the prompt and
  agreed.
- **D-026 Only the exact keypad digit acts (wave 2 task 12; decided by the coordinator on Bobby's
  behalf; for Bobby to check).** A keypad entry commits or declines only if, trimmed, it is exactly
  "1" or "2" followed by zero or more "#" and no longer than 32 characters (`decisiveDigit`).
  Anything else, such as "a1", is "other digits". Cost: a transport that pads or decorates the
  digit gets the read-back repeated; the transport contract must say what it sends.
- **D-027 Caller details are never stored mid-call; the decision is made once at the end (wave 2
  task 13; decided by the coordinator on Bobby's behalf; for Bobby to check).** A details action
  closed by the system mid-call (lapse, never heard, commit refused as expired) raises the review
  task at once, saying nothing is stored; the store-or-not decision is made at the call's end by
  the latest details action, so details the caller later rejected are never stored. Cost: if the
  process dies after such a close and the call is never ended, the details are in the call record
  and the task, not on a contact.
- **D-028 Every unfinished request is named (wave 2 task 13; decided by the coordinator on Bobby's
  behalf; for Bobby to check).** At every end path each tool whose latest action did not finish
  (not confirmed, not failed) is named in one follow-up task, not only the latest action of the
  call; close and settle run in one transaction, so a crash leaves the row proposed and the next
  start-up retries (invariant 7).
- **D-029 Unverified phone values never go over an existing number or take one from another
  contact (wave 2 task 13; decided by the coordinator on Bobby's behalf; for Bobby to check).** When
  the contact already has a verified or raw number, or the number would move from another contact,
  no unverified phone value is stored; it stays in the call record and the review task says some
  details were not stored. Cost: a new unverified number for a known contact lives only in the call
  record and the task until someone confirms it. Wave 3 is told `phoneRaw` needs a verified marker.
- **D-030 A periodic sweep closes orphaned read-backs, and one brain per database is assumed (wave 2
  task 13; decided by the coordinator on Bobby's behalf; for Bobby to check).** Start-up and the idle
  sweep close the pending actions of open calls with no session in this process; the periodic pass
  skips a call active within `idle_session_ms`. A second brain on the same database would void the
  first one's read-backs; this is documented in the runbook and `docs/limitations.md`, and listed
  for K2.
- **D-031 Simulated calls are excluded from the caps by the `is_simulated` flag (wave 2 task 13b;
  decided by the coordinator on Bobby's behalf; for Bobby to check).** The flag is false on the HTTP
  start path and cannot be set by a caller or transport; rows marked true are not counted. The
  provider value was rejected as the test because the start body accepts any provider string, so a
  real call could claim to be the simulator and escape both caps.
- **D-032 An outage never silences or downgrades an emergency (wave 2 task 13b; decided by the
  coordinator on Bobby's behalf; for Bobby to check).** The emergency check runs first in a turn,
  before any database access; the spool record carries an optional `urgent` flag and replay raises
  the urgent task; a keyed all-digit emergency number of three or more digits (for example 911)
  triggers the emergency path, which can raise one urgent task from a mis-keyed entry (the cost). Early
  exits that used to drop a caller's words unscreened now screen them first; the re-review found
  no speech input or keyed emergency number that returns before screening (exceptions: blank or
  silent input, input after the call ended, and a plain yes or no to the cap prompt).
- **D-033 Read-back fragments get a shape check but no further wording filter (wave 2 task 4;
  decided by the coordinator on Bobby's behalf; for Bobby to check).** A model-supplied name or
  address must have the shape of one and pass the frozen guard with an empty ledger; a bare leading
  street number is exempt. Disguised commercial phrases inside a fragment can still be read back
  (listed in `docs/limitations.md`); each new filter costs false refusals and the design's answer is
  to measure with a real model.
