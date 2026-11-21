# K1 Kernel and Truth Pass — Implementation Plan (index)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to
> implement the wave plans task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Re-found the receptionist on the LLM-first kernel (harm tiers, code-spoken facts and
outcomes, server-established agreement, caller ID as a hint, card numbers never taken) and run it
against a real model.

**Architecture:** One modular TypeScript monolith, unchanged in shape. The model loop keeps leading
the call; the tool registry gains tiers; a reply check and the keypad, not the model, establish
that a caller agreed; tool results carry the words the server speaks. Six waves, each with its own
failing proof, implementation, independent verification and commit.

**Tech Stack:** TypeScript strict on Node 26, Fastify, PostgreSQL through Drizzle (PGlite in
tests), zod, Vitest, Biome, pnpm. No new dependency is expected; any that a wave wants is a
plan change that returns to Bobby.

**Spec:** `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md` (approved, D-015).
Requirements K-01 to K-15 are defined there. Executors read it with their wave plan.

## Global Constraints

- `CLAUDE.md` invariants 1, 2, 4 to 13 hold. Invariant 3 is reworded only in wave 6.
- No push, deploy, vendor account, key, real call or login creation. The working clone has no
  `origin` remote on purpose.
- The gate is `pnpm check` (format, lint, types, import boundaries, all tests). `pnpm sim:all`
  runs the scenarios. Both must be green at the end of every wave.
- Whoever implements a task does not write or edit that task's tests, and does not verify it.
  Tests and scenarios are written or rewritten in the failing-proof step by a different actor and
  are frozen for the implementer.
- Implementing agents do not commit (D-011). The coordinating session commits each wave with
  explicit file paths on branch `k1/kernel`, never `git add .`.
- Every subagent call names its model. **All code is written by `opus`: every implementer and
  every test author, in every wave (Bobby, 2026-11-13: "i hope youre using opus agents to write the
  code as i want the code to be watertight").** Every review and verification is `opus` too.
  `sonnet` is used only for work that writes no code: docs edits, running gates and collecting
  their output, research.
- Files stay under about 400 lines; a file that would pass it is split in the same task.
- Money stays in `src/domain/pricing/` in integer minor units; commit authority stays in
  `src/domain/confirmation/`; the tier check lives in `src/tools/registry.ts` and nowhere else.
- Time is UTC inside. No secret, card number or personal data in logs, fixtures or commits.
- The spoken-claims guard (`src/domain/safety/spoken_claims_guard.ts`, `price_context.ts`) and its
  tests are not edited by any wave (K-11).

## Review Focus

Failure modes the design implies that no requirement's proof names. Each is assigned to the wave
that owns the code and must appear there as a test.

1. The reply-check model is slow, down or returns something outside the four values while a
   read-back is pending: the reply counts as unclear and the caller is asked for 1 or 2; the call
   never stalls and nothing commits. (Wave 2)
2. The caller says "yes" over the read-back before it finished playing (the transport reports it
   interrupted): nothing commits; the read-back is offered again. (Wave 2)
3. A spoken "yes" and a keypad 1 arrive back to back for the same action: exactly one commit, the
   second is a harmless no-op. (Wave 2)
4. The call ends, or the process restarts, with a read-back still pending: nothing is committed,
   the action is closed, and the owner gets a task saying the caller did not finish. (Wave 2)
5. `book_appointment` names an appointment type the configuration does not define, or the type's
   setting is unreadable: the tool asks for a valid type or behaves as `draft`; it never books.
   (Wave 3)

## Shared interfaces (pinned here; wave plans must use these names)

```ts
// src/tools/registry.ts
export type ToolTier = 0 | 1 | 2 | 3 | 4;
export interface ToolDefinition<Args, Payload = Args> {
  name: string;
  scope: "public" | "owner";
  description: string;
  args: z.ZodType<Args>;
  tier: ToolTier;                 // replaces `consequential: boolean`
  payload?: z.ZodType<Payload>;   // required when tier === 2
  execute(ctx: ToolContext, args: Args): Promise<ToolResult>;
  commit?(ctx: ToolContext, payload: Payload): Promise<ToolResult>; // required when tier === 2
}
export interface ToolResult {
  status: ToolStatus;
  code?: string;
  data?: Record<string, unknown>;
  /** Words the server speaks to the caller itself. Replaces `say` and the `speak_verbatim` effect. */
  speak?: string;
  effects?: SessionEffect[];      // transfer | end_call | mark_urgent | caller_asked_for_human
}
export interface ConfirmRequest { action_id: string; source: "reply_check" | "dtmf"; dtmf_digits?: string }

// src/domain/confirmation/reply.ts
export type ReplyVerdict = "agreed" | "declined" | "changed" | "unclear";
/** Fixed-list match for plain answers; undefined means "not a plain answer, ask the judge". */
export function classifyPlainReply(text: string): ReplyVerdict | undefined;

// src/adapters/reply_judge/port.ts
export type ReplyJudgeFailure = "timeout" | "aborted" | "provider_error" | "bad_answer"; // added in wave 2 task 7 (review)
export interface ReplyJudgement { verdict: ReplyVerdict; /** provider failure, timeout or out-of-set answer */ failed: boolean; /** set exactly when failed; never text */ failure_kind?: ReplyJudgeFailure }
export interface ReplyJudge {
  /** Never throws: a failure, timeout or out-of-set answer returns { verdict: "unclear", failed: true }. */
  judge(input: { read_back: string; reply: string }, signal: AbortSignal): Promise<ReplyJudgement>;
}

// src/services/pending_actions.ts
/** The call's one pending action, if its read-back was heard in full. At most one action is pending per call. */
export function latestHeard(deps: ServiceDeps, call_id: string): Promise<PendingActionRow | undefined>;

// session state (src/receptionist/session_core.ts)
/**
 * Set only when the transport reports that the turn ending in this action's read-back, re-ask or
 * keypad prompt was heard (the whole read-back content covered). Cleared at the start of every turn.
 */
awaitingReplyFor: string | undefined;

// src/services/contacts.ts (wave 3)
export interface CallConfirmedDetails {
  contact_id: string; name?: string; phone_e164?: string; email?: string; confirmed_at: Date;
}
export function getConfirmedDetailsForCall(deps: ServiceDeps, call_id: string): Promise<CallConfirmedDetails | undefined>;
```

Tier of each existing public tool:

| Tier | Tools |
|---|---|
| 0 | `get_business_info`, `find_appointment_slots`, `search_products`, `get_product_quote`, `end_call` |
| 1 | `create_lead`, `request_callback`, `request_confirmation_message`, `transfer_to_human`, `report_urgent_situation`; `request_product_hold` from wave 3 |
| 2 | `save_caller_details`, `book_appointment`; `request_product_hold` until wave 3 |
| 3 | `cancel_appointment`, `reschedule_appointment`, `get_my_appointments` |
| 4 | `evaluate_offer` |
| removed | `confirm_action` (wave 2) |

Pending-action statuses after wave 2: `proposed`, `confirmed`, `declined`, `superseded`, `expired`,
`failed` (the existing `cancelled` value is renamed to `declined`; the order in the database enum
is whatever the migration yields and is not relied on). `requires_dtmf` stays as a column but is
no longer read or written. Audit `confirmed_by` is `voice` or `dtmf`.

Clarifications from the wave planners (2026-11-13):

- Tier 2 must define `commit` and `payload`. During wave 2 only, tier 3 may also define them
  (`cancel_appointment` and `reschedule_appointment` keep their commits until wave 3 makes them
  owner tasks); tiers 0, 1 and 4 may not. Wave 3 narrows the committable tiers to tier 2 alone.
- `scheduling.self_service_changes` keeps its current default through wave 2; wave 3 removes the
  permissive value. Nothing is live in between.
- `ServiceDeps.db` already accepts a transaction handle, so the single-transaction commit adds no
  field; inside it only the transaction's own deps may be used.
- Wave 1 adds no migration; wave 2's migration is `0004`.
- Internal names introduced by a wave plan and not listed above are that wave's own and are not
  shared interfaces.

Model-facing keypad event after wave 4: `[keypad: the caller pressed N keys]`, never the digits.

## Waves

Order is fixed. Each wave has its own plan file, written against the code as it stands when the
wave starts. Waves 1 and 2 are planned in detail now. Waves 3 to 5 are listed here with their
requirements and interfaces and are planned in detail when the wave before them is committed,
because their file-level steps depend on code that wave 2 rewrites.

| Wave | Plan file | Covers | Depends on |
|---|---|---|---|
| 0 | this file, task 0 | Spec supersession block; `docs/agentic_recipe.md`; branch | — |
| 1 | `2026-11-13-k1-w1-uncontested-fixes.md` | K-13 | 0 |
| 2 | `2026-11-13-k1-w2-protocol.md` | K-01 (tier field and registry rules), K-02, K-03, K-04, K-05, K-06, K-07, K-11; review focus 1 to 4 | 1 |
| 3 | `2026-11-15-k1-w3-policy.md` (re-anchored at `1f89b89` on 2026-11-21, reviewed by an independent reader, `stages/07_review/output/2026-11-21-w3-plan-review.md`, and revised under the coordinator's rulings D-071 to D-079; the whole wave is built; tasks 4b and 5d are held for Bobby; STILL NOT APPROVED BY BOBBY) | Rest of K-01 (appointment types, `draft` and `act`), K-08, K-12, product holds to tier 1, tier 3 as owner task only; review focus 5 | 2 |
| 4 | written when wave 3 is committed | K-09, K-10 | 3 |
| 5 | written when wave 4 is committed | K-14 (simulated-caller harness; `pnpm eval:live`) | 4 |
| 6 | this file, tasks 6a to 6d | K-15, whole-branch verification, security review, the truth pass | 5 |

### Task 0: Records before code

**Files:**
- Modify: `docs/superpowers/specs/2026-11-12-receptionist-core.md` (append one supersession block)
- Create: `docs/agentic_recipe.md`

- [ ] **Step 1:** Create branch `k1/kernel` from `main` (`git switch -c k1/kernel`). Expected:
  `git branch --show-current` prints `k1/kernel`.
- [ ] **Step 2:** Append to the Phase 1a spec a block dated 2026-11-13 stating: R-05, R-06, R-08,
  R-11 (including R-11a and R-11b), R-15 and R-16 are superseded by K-01 to K-12 of the kernel
  design; the round-2 supersessions for R-15 (rolling window) and R-11b (wider filter) are
  withdrawn before being built; this block changes behaviour as well as narrowing it, on Bobby's
  approval D-015; and the list of tests and scenarios known to be affected (design section 8).
- [ ] **Step 3:** Write `docs/agentic_recipe.md` from the rulebook's Phase 1.5 template: factor
  sheet with evidence, inventory, component table, verification gate per task class (`pnpm check`,
  `pnpm sim:all`), ladder placement (everything at rung 0 or 1; money, auth, migrations, card data
  capped at rung 1), model routing and the concurrency cap of six, gaps, review date. Link it
  from `CLAUDE.md` in wave 6, not now.
- [ ] **Step 4:** Commit the two files with this session's documents:

```bash
git add docs/superpowers/specs/2026-11-12-receptionist-core.md docs/agentic_recipe.md \
  docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md \
  docs/superpowers/plans/2026-11-13-k1-kernel-index.md \
  docs/superpowers/plans/2026-11-13-k1-w1-uncontested-fixes.md \
  docs/superpowers/plans/2026-11-13-k1-w2-protocol.md \
  docs/superpowers/plans/2026-11-13-replan-decision-brief.md \
  docs/superpowers/plans/2026-11-13-grok-replan-brief.md \
  docs/research/reports docs/research/research_notes \
  docs/sessions/2026-11-13-replan-research.md docs/sessions/2026-11-13-grok-supervised-review.md \
  stages/07_review/output/2026-11-13-grok-independent-critique.md \
  stages/07_review/output/2026-11-13-grok-claims-rederived.md knowledge/decisions.md
git commit -m "docs: LLM-first kernel design, K1 plan, research and supersessions"
```

### Waves 3 to 5: what their plans must deliver

**Wave 3, policy.** `scheduling.appointment_types` in the business configuration (id, spoken name,
optional slot length, `booking: draft | act`, default `draft`); `book_appointment` takes
`appointment_type`; `draft` records an owner task with the requested slot and speaks a "passed to
the team" line that never contains "booked"; `self_service_changes` accepts only
`owner_task_only` and a file with the old value is coerced and audited; cancel, reschedule and
`get_my_appointments` become owner-task-only and lose their commits and disclosures; contact
details move to "confirmed on this call" with no durable verified mark, no overwrite, no number
move, and an owner review task on a mismatch; `request_product_hold` becomes tier 1;
`evaluate_offer` refuses an amount the ledger does not hold as caller-stated; the takeover
regression is rewritten under the supersession. Proofs: K-01, K-08, K-12 in the design.

**Wave 4, hygiene.** Caller free text stored with its source, capped and cleaned; inspection pages
render it as plain text; the data-block helper; keypad digits classified by the server and never
sent to a model; a tier-0 tool that asks the caller to key in a phone number, captured and read
back by code; the single-turn rule of thirteen or more digits with only separators or filler
sounds between them; card-mention mode; the end-of-call scan of stored turns and tool arguments.
Proofs: K-09, K-10.

**Wave 5, evaluation.** `src/eval/` with a caller-simulator port, a judge port and scripted
stand-ins; goals and end states restated from the 49 scenarios; hard-rule checks in code; a
report with task completion, premature-success rate, invented-fact rate, tool-argument accuracy,
reply-check accuracy and time to first sentence; `pnpm eval:live` repointed to it and refusing to
run without a provider. Proof: K-14.

### Wave 6: records and acceptance

- [ ] **Task 6a (docs, `sonnet`, then an independent read):** reword `CLAUDE.md` invariant 3 to
  the tier table and add the principle from design section 2; link the recipe; update
  `docs/architecture.md`, `docs/threat_model.md` (every row re-derived against the code),
  `docs/limitations.md` (new dated section; open-findings table with dispositions for O-1 to O-8,
  R2-L2, R2-L3, R2-L6 and the accepted residues), `README.md`, `CONTEXT.md` phase table.
- [ ] **Task 6b (verification, `opus`, an actor who wrote none of the code):** fresh clone of the
  branch; `pnpm install --frozen-lockfile`; `pnpm check`; `pnpm sim:all`; each K requirement's
  proof run and recorded as PASS, FAIL or BLOCKED with command and exit status; mutation spot
  checks on the reply check, the tier check and the single-transaction commit. Output:
  `stages/06_verify/output/<date>-k1-verdict.md`.
- [ ] **Task 6c (security review, `opus`, a different actor again):** the kernel against the
  threat model, with O-1's disposition judged explicitly. Output:
  `stages/07_review/output/<date>-k1-security-review.md`.
- [ ] **Task 6d (truth pass, needs Bobby's model key):** `pnpm eval:live` against a real model;
  report stored under `stages/06_verify/output/`; the bar for premature success is set from this
  first run and recorded as a decision. Reported as NOT RUN until the key exists.

## Loop

- **Unit:** one task of a wave plan. **Check:** that task's tests, then `pnpm check`.
- **Round:** failing proof by the test author, implementation by a different actor, review by a
  third. A task is done only when the reviewer records PASS.
- **Stops enforced by the coordinator, not by the worker:** three failed review rounds on one task
  stops the wave and goes to Bobby with the evidence; any diff that touches a frozen test, the
  guard files, CI or lint configuration is a gaming flag and stops the task; the test count may
  not fall between the start and end of a wave except by the list of rewritten tests recorded in
  the supersession block; a wave that needs an interface not pinned above stops and returns to
  this file.
- **Rollback:** each wave is its own commit on `k1/kernel`; a failed wave is reverted with
  `git revert`, never a reset.
- **Human gates:** this plan before any code; the model key before task 6d; anything in
  `docs/limitations.md` "Gates that need Bobby".

## Self-review record

- Spec coverage: K-01 waves 2 and 3; K-02 to K-07 and K-11 wave 2; K-08 and K-12 wave 3; K-09 and
  K-10 wave 4; K-13 wave 1; K-14 wave 5; K-15 wave 6. Design section 5.3 item 4 (measure
  premature success) is task 6d. No requirement is without a wave.
- The five review-focus lines are each assigned to a wave.
- Waves 3 to 5 are deliberately not detailed to file level here; see "Waves".
