# K1 plan revision: proof before more kernel (2026-11-13)

Status: **the ORDER in this document is superseded (Bobby, 2026-11-15, D-045): the second
computer's order is followed (close wave 2, then waves 3 to 5 and K1 acceptance; no proof track
before wave 3). The lighter process by risk in this document still stands (same ruling).** Proof
items that are cheap and collide with nothing (CI, the PostgreSQL proofs) may run alongside; the
real-model run (P3) and the voice spike (P6) no longer come before wave 3. History: order and
lighter process were approved by Bobby in session on 2026-11-13 ("Yes, both", D-032); section 5
items 3, 4 and 7 were open then. Decision numbers in this document are the merged ones.

Why this exists: Bobby asked for the plan to take in two outside reviews of the repository at
`35252fc` (Devin; Grok, whose long form is `docs/IMPROVEMENT_PLAN.md` on the remote branch
`cursor/improvement-plan-87da`, PR 2). Both say the same thing: the code is sound, and the risk
is that about 27k lines of application code and 47k lines of tests have never met a real
language model, a real PostgreSQL server or a real phone call. This revision changes the ORDER
of the K1 plan (`2026-11-13-k1-kernel-index.md`); it does not change the kernel design
(D-014, D-015).

## 1. What I checked before taking the advice

Each claim below was checked against the tree at `35252fc`.

| Claim | Checked | Result |
|---|---|---|
| No CI: `pnpm check` runs only by hand | no `.github` directory | true |
| Real-PostgreSQL proofs never ran | `pnpm test:pg` exits 3 (BLOCKED) in every session log | true |
| Never a real model, never a real call | session logs, `docs/limitations.md` | true |
| The dialogue loop and the reply judge send `temperature`, and current models reject it | `src/receptionist/dialogue_loop.ts:99` (0.3), `src/adapters/reply_judge/anthropic.ts:145` (0); checked afterwards against the provider reference bundled with the coding tool (cached 2026-11-03) | **true.** Sampling parameters return a 400 on the current Opus, Fable and Sonnet 5 models, and any non-default value returns a 400 on Sonnet 5.5 and Haiku 5.5. With any current model, the first request of a call would fail. Not yet confirmed by a real request (that is P3). |
| `src/db/client.ts` has no pool error handler or timeouts | searched the file for them | true (`runtime_role.ts` has them; the main client does not) |
| The brain migrates the database at start-up by default | `src/cli/open_database.ts` (`DATABASE_MIGRATE` unset means migrate) | true |
| Docs contradict the code | `docs/architecture.md:47` says Node 22+ (code needs 26); `README.md:63-69` says the gate was "Not run"; `docs/limitations.md:102` says the append-only triggers are not `ENABLE ALWAYS` (migration 0005 made them so) | true: the docs are stale, the code is ahead |
| "Test calls count toward the caps", "audit protections not forced on" (Devin's list of gaps) | task 13b and migration 0005 | **already fixed in code**; Devin read the stale docs |
| Caller-ID match lets a spoofed number cancel or reschedule; caps are soft under concurrency; the app's database role can change negotiation policies | documented gaps | true, still open (wave 3 and K2) |
| One brain process; a restart drops live calls | by design in K1 | true, accepted for tens of calls a day |
| Docker is on this Mac | `/usr/local/bin/docker` exists | true. I did not start anything: creating a database login is Bobby's alone (invariant 12). |

Where the two reviews disagree: Devin would pause wave 3 and 4 until one real voice call is
measured; Grok's document keeps the wave order and moves only the cheap proofs forward. This
revision takes the middle: cheap proofs now, a measured voice spike on a test number as soon as
Bobby supplies an account, and waves 3 and 4 re-scoped from what the proofs show.

## 2. New order

**Step A. Close wave 2 (already authorised; lighter than wave 1's close).**
1. Scoped re-review of task 13b's second fix round (`df69d1f`).
2. The gate and scenarios from a fresh clone, by an actor who wrote none of it; exit codes
   recorded.
3. One whole-wave review that triages the deferred list in the ledger. Only findings that can
   lose a lead, erase or store data wrongly, or weaken authority are fixed; the rest are listed.

**Step B. Make the record true (docs only).**
1. `docs/limitations.md`, `docs/threat_model.md`, `docs/architecture.md`, `README.md`,
   `config/business/README.md`: rewritten against `main` (the brief already exists in the wave 2
   workspace).
2. `knowledge/decisions.md`: the wave 2 rulings as D-032 onward, each marked for Bobby to check,
   so he can overrule one line.

**Step P. Proof track (new; before wave 3).** Smallest first. Each item ends with a command and
its output in `docs/limitations.md`.
- **P1. CI.** A GitHub Actions workflow that runs `pnpm check`, the secret scan and
  `pnpm audit` on every push and pull request, with actions pinned to commit hashes. *Needs
  Bobby: his word to push it (invariant 8).*
- **P2. The model adapters speak the provider's current API.** Three-role loop (this is the
  request the whole product depends on). Facts from the provider reference (cached 2026-11-03),
  each to be re-read by the implementer before coding, and proven by P3:
  - Sampling parameters (`temperature`, `top_p`, `top_k`) are rejected: remove them from the
    dialogue request and the judge request.
  - Thinking is ON by default on current models, and its tokens count toward `max_tokens`. The
    judge asks for `max_tokens: 5` and the dialogue for a few hundred: with thinking on, both
    would be cut off before any answer, and every judgement would fail. The adapters must set
    thinking and effort deliberately per model family (off where the model allows it, lowest
    effort otherwise) and size `max_tokens` for it. Which models allow thinking off differs
    (Haiku 5.5 and Sonnet 5.5 have a way; Opus 5.5 does not), so this is also a latency question
    for voice.
  - Models that think return thinking blocks that must be replayed unchanged, and some check
    that the history was not edited. The kernel rewrites history on purpose (what the caller
    actually heard; dropped sentences). P2 must state, per model family, whether that is
    compatible, and prefer a configuration where no thinking blocks exist in the dialogue.
  - A `refusal` stop reason exists and must be handled as a controlled fallback, not a crash.
  - Tool definitions may be marked strict (schema-valid arguments guaranteed); forced tool
    choice is rejected on several models (the adapters do not use it).
  - The judge's model is configured separately from the dialogue model (`REPLY_JUDGE_MODEL`
    exists); the model names stay configuration that Bobby sets. P3 compares at least a fast
    model and a stronger one on delay and correctness so he can choose.
  - A contract test pins the request body for each supported family.
- **P3. One real-model run.** `pnpm eval:live` against the scripted callers that exist, once,
  with per-turn latency and token counts recorded (brain only). *Needs Bobby: a model key that
  he places himself; a small paid run he approves.*
- **P4. Real PostgreSQL.** `pnpm test:pg` (the booking race, the role grants, store-once).
  *Needs Bobby: a PostgreSQL 15+ login he creates (`PG_TEST_ADMIN_URL`), local Docker or
  otherwise; or his yes to a throwaway service container in CI (section 5).*
- **P5. Database connection safety.** Pool error handler and timeouts in `src/db/client.ts`;
  the brain does not migrate at start-up when the environment is production. Three-role loop.
- **P6. Voice spike on a test number.** One thin transport adapter, a new number that only Bobby
  calls, no client number, no customers, audio recording off, the AI disclosure first. Measure
  the delay from the end of the caller's speech to the first audio of the reply, and how often a
  read-back is reported heard. Its only deliverables are those numbers and a go or no-go on the
  cascaded design. *Needs Bobby: a vendor account and number (the reviews suggest Twilio
  ConversationRelay for the smallest first adapter; LiveKit as the other candidate), and his
  word for a real call.*

**Step C. Then the rest of K1, re-scoped from the results.**
- Wave 3 (identity, appointment types, tiers) and wave 4 (digits, untrusted text) keep their
  goals. Their file-level plans are written after P3 and P4, so they are sized by what the real
  model and the real database showed.
- Wave 5 (the evaluation harness) grows out of P3 instead of starting cold.
- Wave 6 (acceptance) is unchanged.

## 3. What stops, and what is frozen

- No new wording filters or phrase lists. The 63-word agreement list and the read-back fragment
  rules are frozen until P3 gives real-model numbers; changes after that are driven by measured
  re-ask and keypad rates.
- No further retention or deletion work before the first real call.
- `wip/round2-remediation` is not merged. Its O-2 and O-3 tests are compared with what `main`
  has; anything missing is copied; then the branch is retired on Bobby's word.
- Negotiation, the owner agent, the client's own number and recording stay behind the gates
  already written.

## 4. Process change (proposed)

Both reviews say the per-task process is outweighing the product. What the three-role loop found
in wave 2 (a made-up tool name in the audit, an emergency silenced by an outage, a confirmed
number overwritten) says it earns its cost where authority, money, personal data or safety are
touched. Proposal:

| Kind of work | Loop |
|---|---|
| Commit authority, money, personal data, emergency paths, auth, migrations | Unchanged: test author, RED commit, implementer, security reviewer (all opus) |
| Adapters, CI, measurement, tooling, wiring | Two roles: an implementer who writes tests first (opus), one independent reviewer (opus) |
| Docs, running gates, collecting output | One writer or runner (sonnet), spot-checked by the coordinator |
| Fix rounds | At most two per task before the coordinator rules the rest into a listed follow-up, unless the open finding is in the first row |

## 5. What needs Bobby's yes

1. **This order** (proof track before wave 3).
2. **The lighter process** in section 4. His standing instruction was three roles for every
   task; this relaxes it for the second and third rows only.
3. **CI and the database password.** A CI job that runs the PostgreSQL proofs needs a throwaway
   database with a password written in the workflow file. Invariant 12 says only Bobby creates
   login credentials, "local ones included". Either he allows that one throwaway case, or P4
   stays a command he runs.
4. **Negotiation timing.** D-017 says negotiation goes live with the receptionist. Both reviews
   advise turning it on only after the receptionist works on real calls. Recommendation: keep
   the code, switch it on later; this would amend D-017.
5. **The wave 2 rulings** marked "for Bobby to check": approve as one, or strike individual
   lines once they are in `knowledge/decisions.md`.
6. **Things only he can supply:** a model key (P3); a PostgreSQL login (P4); a vendor account and
   test number (P6); the client meeting (the business config is empty, so the receptionist can
   only take messages); a lawyer's answer on jurisdiction (recording notice, consent, retention).
7. **PR 2** (Grok's `docs/IMPROVEMENT_PLAN.md`): merge, or close in favour of this file.
   Recommendation: close; this file and the decisions log carry what was adopted.

## 6. Not adopted, and why

- "Pause all safety work until a voice call" (Devin): the wave 3 identity gap (a spoofed number
  can cancel or reschedule) must be closed before any real customer, so wave 3 is delayed behind
  the proofs, not dropped. The voice spike uses a test number only Bobby calls, which does not
  need it.
- "Move to pnpm 11" and other dependency moves: not now; one moderate advisory in a dev-only
  tool. CI's audit step will keep watch.
- A framework for the agent loop: no. The kernel's point is that code, not the model, holds
  commit authority.
