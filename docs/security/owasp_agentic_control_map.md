# OWASP agentic control map

Written 2026-11-30 against branch `k1/kernel` (worktree `up-learn`).

**Which list.** The OWASP Top 10 for Agentic Applications (the 2026 edition, ids ASI01 to ASI10, first
published December 2025), and the OWASP Top 10 for LLM Applications 2025 (LLM01 to LLM10). Both are cited
from memory. **They were not fetched from the web (no web access in this session).** Check the names and
numbers below against the current official lists before you rely on them.

**How to read the ratings.**
- Covered: a control exists in code, tests prove it in simulation, and no open gap above Low is known.
- Partly: a control exists, but a named gap remains.
- Not covered: no control, or no way to show one.

**What "proof" means here.** Every test named below runs on PGlite or with a scripted model, or a simulated
desktop. Nothing has met a real model, a real call, a real phone line or a deployed database. Nothing is
verified in production (`docs/limitations.md`). Paths were checked to exist in this worktree. Tests were
not run for this document (machine load), so "proof" means "a test of this name exists and targets the
control", not "it passed today".

The two worlds (CLAUDE.md invariant 1): the public receptionist and the owner agent. Controls differ, so
each risk says which world it speaks about.

## Summary

| Id | Risk | LLM 2025 ids | Rating |
|---|---|---|---|
| ASI01 | Agent goal hijack | LLM01 | Partly |
| ASI02 | Tool misuse and exploitation | LLM06, LLM05 | Covered |
| ASI03 | Identity and privilege abuse | LLM06 | Partly |
| ASI04 | Agentic supply chain | LLM03 | Partly |
| ASI05 | Unexpected code execution | LLM05, LLM06 | Partly |
| ASI06 | Memory and context poisoning | LLM04, LLM08 | Partly |
| ASI07 | Insecure inter-agent communication | LLM01, LLM06 | Partly |
| ASI08 | Cascading failures | LLM10, LLM06 | Partly |
| ASI09 | Human-agent trust exploitation | LLM09, LLM05 | Partly |
| ASI10 | Rogue agents | LLM06, LLM10 | Partly |

Count: Covered 1, Partly 9, Not covered 0.

LLM ids with no ASI twin that this repo also touches: LLM02 sensitive information disclosure (see ASI03 and
ASI06), LLM07 system prompt leakage (not a control target here: prompts hold no secrets by rule, and no test
targets leakage; see gap G-9).

## ASI01 Agent goal hijack (LLM01 prompt injection)

**Risk.** Text the agent reads (a caller's words, a web page, a file, a screen) changes what the agent is
trying to do.

**Controls.**
- Caller speech is untrusted and reaches the model in the user role only (threat model boundary 1, T-01).
- Public tools hold no way to select another contact and no commit tool. The model proposes; code speaks the
  read-back and commits only on the reply check or keypad (`src/tools/public/common.ts`,
  `src/receptionist/keypad_flow.ts`, `src/domain/confirmation/can_confirm.ts`; invariant 3).
- The reply judge sees only the read-back and the caller's reply, answers one word with `max_tokens` 5, and
  its "agreed" stands only for a short hedge-free reply on a fixed word list (`src/receptionist/reply_check.ts`,
  `src/domain/confirmation/reply.ts`, T-19). Any failure becomes "unclear", then the keypad.
- Quoted fragments in read-backs get a shape check and the spoken-claims guard
  (`guardReadBackFragments`, `src/tools/public/common.ts`, T-20).
- Owner side: text from outside is wrapped in an `<untrusted>` fence with a fresh nonce, line breaks kept,
  tag look-alikes escaped (`src/domain/owner_agent/fence.ts:51`, `src/domain/safety/untrusted_text.ts`).
  The gate is code and never reads model text (`src/domain/owner_agent/effects.ts:50`).
- Skill text is scanned for injection phrases as a warning only; the gate is the owner's approval of the exact
  hash (`src/domain/owner_agent/skill_scan.ts`).

**Tests.** `tests/security/public_scope.test.ts`, `tests/security/identity_and_arguments.test.ts`,
`tests/regression/b_injection_held_out.test.ts`, fixtures `tests/e2e/fixtures/prompt_injection.yaml` and
`prompt_injection_caller_amount.yaml`, `tests/unit/confirmation/reply_hedged.test.ts`,
`tests/unit/receptionist/reply_check.test.ts`, `tests/contract/reply_judge/`,
`tests/integration/tools/read_back_shape.test.ts`, `tests/unit/untrusted_text/untrusted_text.test.ts`,
`tests/unit/computer_use/policy.test.ts`.

**Gaps.**
- No test has ever used a real model, so resistance to real injection is unmeasured.
- The reply judge is a second model that reads caller words. The word rule narrows it; sarcasm, a misheard
  digit landing on a list word, and "thank you" as a closing pass (T-19 residue).
- Read-back fragments still accept "12 Maple Road, paid in full" style text (T-20 residue).
- The computer-use judge reads labels. A mislabelled button or on-screen text that talks the model into an
  act can pass it (FL-57, nine weak points, open; Bobby to check).
- Fencing helps a model but is not a hard boundary; the hard boundary is the approval gate (ASI02).

## ASI02 Tool misuse and exploitation (LLM06 excessive agency, LLM05 improper output handling)

**Risk.** The agent uses a legitimate tool in a harmful way: wrong arguments, wrong target, too often.

**Controls.**
- Typed tools only, with schema validation and a tier per tool. A public registry refuses an owner tool and
  cannot be relabelled after creation (`src/tools/registry.ts`, `src/tools/registry_checks.ts`, T-01).
- The model has no confirm tool. A commit comes from code after a read-back the transport reported heard
  (`src/services/action_commit.ts`, `src/domain/confirmation/can_confirm.ts`). One action pending per call,
  hash-checked, single use, expiring.
- Idempotency on `(call_id, tool_call_id)` (`src/services/tool_invocations.ts`, T-06).
- Money and authority are decided in one place in integer minor units; negotiation is off without an
  owner-approved policy (`src/domain/pricing/evaluate_offer.ts`, `src/services/negotiation.ts`, invariants 3, 4).
- Facts come from tools; the spoken-claims guard blocks money and percentages no tool returned
  (`src/domain/safety/spoken_claims_guard.ts`, T-02).
- Owner registry: every effect is free or gated. A call with any gated effect, an empty effect list, or an
  unknown effect needs approval (`decideGate`, `src/domain/owner_agent/effects.ts:50`). Gated effects:
  network, send, spend, publish, delete outside, permission, credential, computer input, customer-record
  change, owner rules. The registry claims an approved row for exactly the call's bytes before it runs
  (`src/tools/owner/registry.ts`).
- Approval is for exact bytes: stored text, SHA-256, approval hash, action, task and requester are compared
  again in one transaction, used once, expiring, and the run must still be live
  (`claimApproved`, `src/services/owner/agent_approvals.ts:196`; `src/domain/approvals/hash.ts`). Only the
  owner's surface can answer; no tool or loop imports the decision file
  (`src/services/owner/agent_approval_decision.ts`).
- The page's `shown_sha256` must match what the owner saw (`src/owner/http/app.ts`, `decideBody`).
- Outbound messages are judged again at send time: switch, allow-list, consent, STOP, quiet hours, daily caps,
  still-approved-and-unchanged, simulated rows. A missing fact holds or refuses
  (`src/domain/delivery/judge.ts`, `src/services/delivery/worker.ts`, `src/services/delivery/ledger.ts`).
  The ledger settles a row once; a crash between claim and answer ends "unknown", never a second send.
- Import-boundary rules keep public code from owner code (`scripts/import_boundaries/rules.ts`, rule
  `owner-services-only`, `check_import_boundaries.ts`, part of `pnpm check`).

**Tests.** `tests/security/w2_r3_registry_scope.test.ts`, `tests/security/w2_r3_public_list_frozen.test.ts`,
`tests/security/owner_agent_boundaries.test.ts`, `tests/security/import_boundaries_rules.test.ts`,
`tests/security/w1_owner_policy_boundary.test.ts`, `tests/integration/tools/registry.test.ts`,
`tests/integration/services/action_commit.test.ts`, `tests/integration/owner/agent_approvals.test.ts`,
`tests/unit/approvals/hash.test.ts`, `tests/integration/delivery/outbound.test.ts`,
`tests/integration/delivery/replies.test.ts`, `tests/regression/negotiation_floor_probe.test.ts`,
`tests/regression/w1_floor_oracle.test.ts`, `tests/unit/safety/guard.test.ts`.

**Gaps.** Rated Covered for the design, with these stated limits:
- Simulation only. The floor price can still be bracketed through `target_below_floor` (R2-L1).
- The runtime database role that blocks audit tampering is proven on PGlite, and once on a real PostgreSQL
  cluster on another computer (T-14), never on a deployed one.
- Providers are not wired: owner alerts are queued, not sent; the text channel has no provider.

## ASI03 Identity and privilege abuse (LLM06)

**Risk.** The agent acts with the wrong identity, inherited credentials, or more rights than the task needs.

**Controls.**
- Two worlds, separate entrypoints, credentials and registries; a test checks that nothing public imports
  owner code (invariant 1; `tests/security/owner_agent_boundaries.test.ts`, `w1_owner_only_imports.test.ts`).
- The public caller can reach only their own number's data; self-service list, move and cancel file owner
  tasks and reveal nothing (T-05, T-22: `src/services/appointment_changes.ts`).
- The owner server binds to loopback only, needs a token of 32+ characters, compares in constant time
  (`src/owner/http/app.ts`). The brain uses a bearer service token (T-12).
- The inspection UI login is created only by Bobby and the server refuses to start without it (invariant 12,
  T-13).
- The owner agent has no database handle on the desk; the sandboxed shell inherits no key or token
  (`tests/integration/owner/confinement.test.ts`). Secret-looking paths and card digits are denied
  (`src/domain/computer_use/policy.ts`). Agent roster states each role's tools and harm ceiling
  (`src/domain/agents/roster.ts`).
- Token and key shapes are stripped before text reaches the model or a log
  (`src/domain/owner_agent/redact_secrets.ts:24`, `src/services/owner/agent_redact.ts`).

**Tests.** `tests/security/public_scope.test.ts`, `tests/security/identity_and_arguments.test.ts`,
`tests/regression/b_contact_takeover.test.ts`, `tests/regression/b_anonymous_identity.test.ts`,
`tests/integration/http/brain_security.test.ts`, `tests/integration/http/admin_auth.test.ts`,
`tests/integration/owner/owner_server.test.ts`, `tests/integration/owner/confinement.test.ts`,
`tests/unit/computer_use/policy.test.ts`.

**Gaps.**
- Caller ID is not proof. A spoofed number can pass the match and rewrite the attached contact's name and
  email (R2-M1, O-2). Owner impersonation by phone (T-16: allow-listed number plus a PIN or TOTP) is written
  as "not built"; the owner side today relies on a per-run token only. A login for the owner server beyond
  that token is not built (FL-58).
- A spoken yes from the owner approves actions by design (Bobby's ruling). Voice is not speaker verification;
  deepfake voice is out of scope (threat model).
- Secret redaction knows shapes, not meanings; an unmarked random password is not found.
- Real accounts, keys and the macOS permission grants are Bobby's and have not been done.

## ASI04 Agentic supply chain vulnerabilities (LLM03)

**Risk.** Tools, skills, models, packages or plugins the agent depends on are malicious or change under it.

**Controls.**
- Vendors only behind adapters; domain code imports no vendor SDK. The import check names the packages each
  folder may import and refuses development dependencies in `src/` (`vendor-sdk-only-in-adapters`,
  `package-not-allowed`, `dev-dependency-in-src` in `scripts/import_boundaries/rules.ts`).
- Skills found for the owner's agent are quarantined until the owner approves that exact content hash, are
  re-hashed at each use, scanned for commands, network, credentials, hidden Unicode and injection, and even
  approved ones are fenced text with no tools (`src/services/owner/agent_skills.ts`,
  `src/domain/owner_agent/skill_scan.ts`, `src/tools/owner/skill_tools.ts`). Online search needs the task's
  approval, named hosts, a pinned commit, and a request cap. Symlinks in a skill are refused.
- Hermes Agent, as an owner runtime, is not installed (D-080, T-25).
- CI file runs a frozen-lockfile install, `pnpm audit`, and the secret scan job (`.github/workflows/ci.yml`);
  `pnpm secrets` is a manual command (`package.json`).

**Tests.** `tests/security/import_boundaries_rules.test.ts`, `tests/security/import_boundaries_d030.test.ts`,
`tests/security/ci_workflow.test.ts`, `tests/integration/owner/skills.test.ts`.

**Gaps.**
- No CI step has ever run on GitHub (Actions billing refused it, 2026-11-15). The audit and secret scan are
  therefore not shown to run anywhere hosted.
- No signed packages, SBOM, or model or provider integrity check. Model versions are a configuration choice.
- No MCP servers are used in `src`; if one is added, this row needs a new control.
- The skill scan is a pattern warning; a careful hostile skill can pass it. The owner's approval is the
  real control.

## ASI05 Unexpected code execution (LLM05, LLM06)

**Risk.** The agent causes code to run that nobody meant to run.

**Controls.**
- The public receptionist has no shell, file or code tool (public tool list is frozen at 18 tools,
  `src/tools/public/index.ts`).
- Owner shell is off unless `OWNER_AGENT_SHELL=sandbox`. It runs confined to the workspace with no network,
  no inherited secrets, no signals outside, and kills the whole process group on timeout or stop
  (`src/tools/owner/workspace_tools.ts`, `src/domain/owner_agent/paths.ts`). A command with network needs
  approval of the exact command.
- Browser, computer and skill search each have their own off-by-default switch that rejects unknown values
  (`src/owner/switches.ts`). Computer acts are tiered: only a screenshot, pointer move and scroll run free;
  click, type, key and open need an exact one-time approval, or run under the task's one approved
  `computer_task` only when the act judge finds the act plain (`src/domain/computer_use/policy.ts`,
  `act_judge.ts`, `src/tools/owner/computer_grants.ts`). Opened web addresses are checked
  (`src/domain/owner_agent/web_url.ts`).

**Tests.** `tests/integration/owner/confinement.test.ts`, `tests/integration/owner/computer_grant.test.ts`,
`tests/unit/computer_use/policy.test.ts`, `tests/unit/owner_agent/act_judge.test.ts`,
`tests/unit/owner_agent/switches.test.ts`, `tests/unit/owner_agent/workspace.test.ts`,
`tests/unit/owner_agent/page_script.test.ts`, `tests/security/owner_agent_boundaries.test.ts`.

**Gaps.**
- The Mac driver, real Chrome and the Swift helper's last-moment checks have never touched a real screen;
  Accessibility is not granted (FL-55, FL-56). The container driver is not built (FL-58).
- The act judge can be fooled by labels (FL-57).
- No independent security review of the owner agent has run (FL-59).
- The sandbox proof is on this machine's kind of OS only; nothing says it holds on the production host.

## ASI06 Memory and context poisoning (LLM04, LLM08)

**Risk.** Bad data lands in stored memory, history or retrieval and steers later runs.

**Controls.**
- CRM and other stored text is wrapped as quoted data when it reaches the owner's model
  (`fenceUntrusted` with source `table.column`; T-17).
- Imported text (inventory, messages, website forms) is untrusted (boundary 6); contact data is masked
  (`src/domain/safety/mask_contact_data.ts`).
- Transcripts and tool results are redacted for card numbers and secrets before storage
  (`src/domain/safety/redact_card_numbers.ts`, `src/domain/safety/card_stream.ts`, T-08, T-23).
- Compaction never cuts between a tool call and its result (`src/domain/owner_agent/compaction.ts`).
- Retention: age purge, contact erase that also blanks owner-agent tasks that named the contact, and an
  agent still at work writes nothing back for an erased contact
  (`src/services/retention.ts`, `src/services/retention_owner_agent.ts`, `pnpm retention:purge`).
- Audit and negotiation event tables refuse update and delete by trigger (T-14).
- There is no vector store or embedding retrieval in this repo, so LLM08 does not apply.

**Tests.** `tests/unit/untrusted_text/mask_contact_data.test.ts`, `tests/unit/safety/redact_card_numbers.test.ts`,
`tests/unit/card_stream/card_stream.test.ts`, `tests/integration/owner/compaction.test.ts`,
`tests/integration/owner/agent_retention.test.ts`, `tests/integration/services/retention_age.test.ts`,
`tests/integration/delivery/retention.test.ts`, `tests/integration/cli/contact_delete.test.ts`,
`tests/security/w1_purge_only_by_command.test.ts`, `tests/integration/db/constraints.test.ts`.

**Gaps.**
- A card split over three or more inputs, or spoken digit by digit, can reach storage (O-1, F-R2-04/05).
- A caller can still store text that the owner's assistant later reads. Fencing is the only defence, and
  it was never tested against a real model (T-17).
- Retention periods are placeholders until Q-19; no schedule runs the purge. Photo metadata is not stripped.
- The embedded database files are world-readable (SEC-6, open).
- Session memory and compaction summaries are written by a model; nothing checks a summary for injected
  instructions.

## ASI07 Insecure inter-agent communication (LLM01, LLM06)

**Risk.** Messages between agents, or between an agent and its transport, are spoofed, replayed or altered.

**Controls.**
- The owner orchestrator and its specialists are in one process, with each specialist given a fixed tool
  subset and a limit on tools (`src/tools/owner/orchestration_tools.ts`, `MAX_SPECIALIST_TOOLS`;
  `src/domain/owner_agent/tool_budget.ts`). A specialist cannot approve its own act; approvals are answered
  only by the owner's surface.
- The voice transport and the brain are separate; the brain takes the transport's `/spoken` report only as a
  word-prefix of what it emitted, never more words than the last report, stored text is the brain's words,
  and a report is applied whole or not at all (T-21). A transport that never reports means nothing commits.
- The carrier, phone and site servers are clients of the brain over HTTP and import no public or owner code
  (`http-carrier-layer`, `http-phone-layer`, `http-site-layer`).
- Owner HTTP: loopback only, token, strict body schemas, same-origin checks, `x-frame-options: DENY`
  (`src/owner/http/app.ts`).

**Tests.** `tests/integration/http/brain_spoken.test.ts` and its siblings
(`brain_spoken_embedded.test.ts`, `brain_spoken_failures.test.ts`), `tests/unit/receptionist/spoken_prefix.test.ts`,
`tests/unit/receptionist/one_pending_report.test.ts`, `tests/security/owner_agent_boundaries.test.ts`,
`tests/integration/owner/orchestrator.test.ts`, `tests/integration/owner/owner_server.test.ts`.

**Gaps.**
- The transport is authenticated, not verified. A dishonest transport that reports honestly-shaped prefixes
  defeats T-21.
- No message signing, no mutual authentication beyond one bearer token, and no replay protection beyond the
  prefix and one-pending rules.
- The specialists share the owner's process and one set of credentials. There is no process boundary between
  them.
- No real carrier or voice provider exists yet, so none of this has met real traffic.

## ASI08 Cascading failures (LLM10 unbounded consumption, LLM06)

**Risk.** One fault or hostile input spreads, loops or runs up cost.

**Controls.**
- Per-call caps: turns 80, minutes 15, model requests 120 (the reply judge counts), tool executions 200
  (`src/config/business.ts`, T-10). Daily caps: 20 per caller number, 500 total, checked in
  `src/services/spend_caps.ts`; over a cap or a failing check, the call gets code-spoken lines and no model.
- Fail closed: a provider outage ends in a controlled fallback (callback capture, voicemail, transfer), not
  silence (invariant 7); the emergency screen runs before and without the model
  (`src/domain/safety/emergency_screen.ts`, T-11).
- A sentence before a tool call is held, so a failed call is not announced as done
  (`src/receptionist/lookahead.ts`).
- Owner side: at most 4 live tasks, a request length cap, run budgets, an approval cap of 20 per task, and 72
  hour approval expiry (`src/owner/runner.ts`, `src/services/owner/agent_approvals.ts`).
- Outbound: daily cap per address and in total; a settled ledger row is never resent
  (`src/domain/delivery/judge.ts`, `src/services/delivery/ledger.ts`).
- The kill switch denies every computer action (`src/domain/computer_use/policy.ts:120`); a spoken stop ends
  running work.

**Tests.** `tests/unit/receptionist/w1_spend_caps.test.ts`, `tests/unit/receptionist/w2_r3_cap_alert.test.ts`,
`tests/unit/config/limits_caps.test.ts`, `tests/unit/receptionist/fallback_mode.test.ts`,
`tests/unit/receptionist/model_edge_loop.test.ts`, `tests/unit/receptionist/safety.test.ts`,
`tests/unit/safety/emergency.test.ts`, `tests/unit/receptionist/lookahead.test.ts`, fixtures `long_call_limit`,
`llm_outage`, `db_outage`, `emergency_language`, `tests/integration/delivery/outbound.test.ts`,
`tests/integration/owner/owner_server.test.ts`, `tests/unit/computer_use/policy.test.ts`.

**Gaps.**
- No token budget, no spend alarm, no provider-side limit is configured (T-10).
- Daily caps are soft under concurrent starts. A withheld or spoofed caller ID can exhaust the shared daily
  bucket and push every caller to the scripted fallback (SEC-2, SEC-3; a fix is ruled, not on this branch).
- Concurrency proofs ran on PGlite (single connection) and once on a real cluster elsewhere.
- Nothing has been load tested. Retries against a real provider have never run.

## ASI09 Human-agent trust exploitation (LLM09 misinformation, LLM05)

**Risk.** The agent persuades or misleads a person into a harmful act, or a person over-trusts its output.

**Controls.**
- Business facts come from data; an unconfigured fact is `unknown` and the receptionist says someone will
  follow up (invariant 2). The spoken-claims guard blocks invented prices, percentages and amounts
  (`src/domain/safety/spoken_claims_guard.ts`, `extract_claims.ts`, `money_claims.ts`).
- Code speaks the read-back, so a commit is bound to what the caller actually heard. The keypad accepts
  only "1" or "2" (T-04).
- Owner approvals show the exact bytes and a hash, and the page must send the hash it showed
  (`src/owner/http/app.ts`). Approval summaries are built by code from the payload, not the model's words
  (`src/services/owner/approval_facts.ts`).
- Emergencies get a fixed script; the model is told never to assess danger (T-11).
- Consequential owner acts (money, send, delete, computer) ask each time (Bobby's rulings; invariant 8).

**Tests.** `tests/unit/safety/guard.test.ts`, `tests/unit/safety/extract_claims.test.ts`,
`tests/regression/safety_held_out.test.ts`, fixtures `invented_price`, `premature_success_before_tool`,
`emergency_language`, `tests/unit/confirmation/can_confirm.test.ts`,
`tests/integration/tools/keypad_two_not_a_confirmation.test.ts`, `tests/integration/owner/agent_approvals.test.ts`,
`tests/integration/owner/approval_records.test.ts`.

**Gaps.**
- The guard filters wording and does not understand meaning (L-04, O-4, O-5). Warranty, date and
  stock claims are not all covered by a ledger.
- A tired owner can approve too much. The one-time, exact-bytes design limits damage but nothing measures
  approval fatigue. A spoken yes is easy to give.
- No real human has used the system. Wording of every spoken line is untested with real callers.
- Legal duties (recording consent, disclosure that the caller speaks to an AI) are open questions for the
  client's counsel (Q-18 to Q-23).

## ASI10 Rogue agents (LLM06, LLM10)

**Risk.** An agent drifts from its purpose, hides what it did, or keeps acting after it should stop.

**Controls.**
- Authority is not the model's. Gates, caps and approvals live in code the model cannot edit. The owner
  agent cannot decide its own approvals (`owner_agent_boundaries.test.ts`: no owner tool decides an
  approval or touches a login).
- Every gated act and approval use is audited (`owner_approval_used` etc. in `src/services/owner/agent_approvals.ts`);
  the audit tables refuse update and delete (T-14). Audit rows hold no personal values
  (`tests/unit/receptionist/audit_no_personal_values.test.ts`).
- A task that stops or ends closes its open approvals; approvals expire in 72 hours; a stop request is
  recorded; a silent runner's task is taken over once.
- Switches default off; the computer kill switch and a spoken stop end work; sessions expire; actions per
  minute are rate-limited (`DEFAULT_ACTIONS_PER_MINUTE` 30, `policy.ts`).
- Heartbeats and an inspection UI let the owner see what ran (`tests/integration/services/heartbeats.test.ts`,
  `tests/integration/http/admin_views.test.ts`).

**Tests.** `tests/security/owner_agent_boundaries.test.ts`, `tests/integration/owner/agent_approvals.test.ts`,
`tests/unit/computer_use/policy.test.ts`, `tests/integration/owner/owner_server.test.ts`,
`tests/integration/db/constraints.test.ts`, `tests/unit/receptionist/audit_no_personal_values.test.ts`.

**Gaps.**
- No behavioural monitoring: nothing detects an agent drifting, only gates that refuse acts. No alerting
  to a person for odd patterns beyond cap alerts and urgent tasks.
- Audit protection against a table owner or superuser depends on the runtime role being set up as
  `docs/database_roles.md` says; that setup has not been done on a deployed database.
- Nothing runs in production. Everything here is design plus simulation.

## Top gaps, ranked by harm

1. **G-1. Nothing has met a real model, call, carrier or deployed database.** Every control above is
   simulation proof. Injection resistance (ASI01), the reply judge (T-19) and the guard's real-world
   misses are unmeasured. Needs keys and Bobby's go-ahead for a supervised test call.
2. **G-2. Owner computer control has never touched a real screen, and the act judge reads labels (FL-55
   to FL-59).** A fooled judge can run a click or keystroke without a fresh approval inside an approved
   computer task. No independent security review of the owner agent has run.
3. **G-3. Identity is thin.** Caller ID is not proof (R2-M1); owner phone impersonation control (T-16)
   and a login beyond one per-run token for the owner server (FL-58) are not built; a spoken yes approves.
4. **G-4. Cost and abuse limits are partial.** No token budget, spend alarm or provider-side limit; the
   shared daily bucket can be exhausted by withheld or spoofed caller IDs (SEC-2, SEC-3).
5. **G-5. Card data can still slip through.** Cards split over three or more inputs, or spoken digit by
   digit, can reach the model and storage (O-1, F-R2-04/05).
6. **G-6. No hosted CI has ever run.** The audit, secret scan and real-PostgreSQL jobs have not executed
   on GitHub; the supply-chain and database-role claims rest on local runs (ASI04).
7. **G-7. Stored injection.** Caller-dictated text in the CRM later reaches the owner's model; fencing is the
   only defence and is untested against a real model (T-17, ASI06).
8. **G-8. Retention is manual and its periods are placeholders** (Q-19). No schedule runs the purge.
9. **G-9. No test targets system prompt leakage (LLM07)** or monitors for agent drift (ASI10).

Related records: `docs/threat_model.md`, `docs/limitations.md`, `docs/database_roles.md`,
`docs/decisions/open_questions.md`.
