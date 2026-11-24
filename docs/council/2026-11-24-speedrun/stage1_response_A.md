**Basis:** I read the code and ran nothing. `$T` = `/Users/bobbymeher/Desktop/trent/packages/trent-core/src`. `OW` and `FU` = the owner worktree (`agent-a379…`) and the follow-up worktree (`agent-ab2d…`).

## 1. Order, cuts, must-be-real

1. **Commit the main tree now** (0007, phone, testdrive). All three builders branched from `c7d014a` without it.
2. **One integrator owns migrations.** Snapshots 0007, 0008 and 0010 all have `prevId 262d825e`. Their `when` values are out of order: 0007 …517179568, 0010 …517942360, 0008 …603864133. Drizzle applies only what is newer than the last applied (`node_modules/drizzle-orm/pg-core/dialect.js:62`). Test 0008 before merging 0010 and 0010 is **silently skipped**. Schema builders stop writing journals; the integrator regenerates snapshots and gives `when` values in merge order.
3. **Merge the receptionist remainder** (`src/tools/public/record_request.ts`). Bobby tests by voice the same hour.
4. **Merge follow-ups.** Add `pnpm testdrive` buttons "advance clock" and "run due now", through the Clock adapter.
5. **Merge the owner orchestrator** in slices: text loop; dispatch with one specialist; question; voice; compaction; skills; computer. At my read `src/owner`, `src/tools/owner` and `src/adapters/computer` did not exist in that worktree. This is the critical path.
6. **`src/cli/testdrive.ts` starts an owner process.** It needs its own key environment: only the brain gets `ANTHROPIC_API_KEY` today (line 71).

**Fake, labelled on screen:** delivery ("SIMULATED, not sent"), elapsed time, business data, telephony, invoices, review links.

**Real from the start:** two processes and registries, approvals, money code, opt-out and consent, durable questions, skill quarantine, secret scrubbing, Bobby's own login.

**Cut:** wake word, barge-in for the owner, parallel agents beyond three, executable skills, live-model evals.

## 2. Trent

**Do not run it as a process; do not import it.** Its orchestrator wraps `apps/web` through a job queue (`$T/orchestrator/index.ts:4-16`, `libs.ts:2-7`). Its answers sit in an in-memory Map, lost on restart (`$T/tools/human/index.ts:75`). Children cannot ask the owner (`orchestrator/human-hook.ts:6-8`), the opposite of Bobby's request. `trent mcp serve` excludes `human` and `clarify` (`$T/mcp-server/catalog.ts`, `EXCLUDED_ADAPTERS`). The binary in `dist/` is from 20 September; HEAD is October.

**Copy and adapt** (MIT, Bobby's copyright; rewrite tests):

| Trent | To | Why |
|---|---|---|
| `sessions/compaction.ts:147` `planCompaction` and `boundaries` | `src/domain/owner_agent/compaction.ts` | Never splits a tool call from its result; has `keepFrom` |
| `solo/compaction.ts` `pruneToolResults`, fixed headings | same | Prunes before paying for a summary |
| `tools/plugins/git.ts:67` `cloneAtCommit` | `src/adapters/skills/git.ts` | Full SHA required, HEAD verified |
| `skills/git-install.ts` file walk | same | Symlinks refused (138), caps, per-file hashes |
| `solo/park.ts` | pattern only | Parked call persisted |

**Not at all:** `skills/SecurityScan.ts` (eight regexes: a warning, never a gate); `SkillsHub.ts` (six built-in entries; its scorecard says "no remote hub"); voice (push-to-talk and voice notes; scorecard: no wake word or barge-in; Kokoro/Whisper is better); `bound-approvals.ts` (`OW/src/services/owner/agent_approvals.ts` exists). Trent has **no computer use** (scorecard row 18) and I found no two-compactions-then-new-session code.

The seam is source copying. No shared database or keys.

## 3. Orchestrator

**Keep the builder's schema** (`OW/src/db/schema_owner_agent.ts`): tasks, specialists, runs, sessions, steps, questions, events, skills, approvals.

**Components:** `src/owner/loop.ts` (one loop for orchestrator and specialists), `dispatch.ts`, `session.ts`, `voice_app.ts`; `src/tools/owner/registry.ts`; `src/adapters/{computer,web,skills}`. Orchestrator tools: `dispatch`, `find_specialist`, `create_specialist`, `ask_owner`, `search_skills`, `propose_skill`, `report`. Specialists get a subset, at most 20.

**Events:** append to `owner_agent_events`; serve over SSE by `Last-Event-ID`. The client speaks `speak`. Spoken-state lives in the client cursor, so a reload neither loses nor repeats a question.

**Question:**
1. `ask_owner` writes the question, checkpoint and event in one transaction; the run becomes `waiting`.
2. The page finishes its current sentence, speaks "The estimates agent asks…", then opens the microphone.
3. The reply binds to that question id. With several open, speak one and queue the rest.
4. Answer and delivery are separate columns. After a restart, answered-but-undelivered resumes. No timeout, no default; other runs continue.

**Spoken approvals:** an answer to a question never approves anything. An approval reads back the code-written `summary` and needs "approve" plus a spoken two-digit code shown on screen. Otherwise, click.

**Microphone:** the admin app sends `microphone=()` (`src/http/admin/app.ts:37`), so voice cannot work there. Set `microphone=(self)` on the Assistant route only, behind Bobby's login. He must run `pnpm admin:set-login` first.

**Compaction:** at half the window, prune, then summarise. Third trigger: close the session and insert `seq+1` with `prior_session_id`. Code builds the handover from rows (task, plan, open questions, approvals, child results); the model adds only prose, fenced as recollection. Add `recall_session(seq, query)`. Never compact across a pending tool call.

**Skills:** search through a fixed-host adapter → candidates → clone at SHA → text and `references/` only, scripts dropped → caps and scan → `quarantined` → page shows every file and hash → Bobby's yes binds `content_sha256` → prompt text fenced as untrusted, tools only from the owner registry. Never auto-select an unapproved skill.

**Fix two things:**
- `network` is gated per call (`OW/src/domain/owner_agent/effects.ts:23`), making search unusable. Use one task-scoped approval: named hosts, GET only, 20 requests, 30 minutes.
- `actionKey` truncates text to 500 characters (`src/domain/computer_use/policy.ts:77`), so approving one string authorises a different longer one. Hash the full text before wiring a real desktop.

Computer demo: screenshots free, every input approved, drag-to-corner kill, TextEdit and Chrome only.

## 4. Thirty functions, twenty tools

They are not thirty tools. The receptionist has **18 of 20** with `record_request`, which dispatches by `kind`; keep two free. Inbound functions (6, 10, 14, 16, 17, 19, 21, 30) are conversation plus existing tools. The rest are triggers the caller never sees: `FU/src/domain/automations/run/runnable.ts` lists 25 runnable triggers, and 3, 9, 20 and 28 share one. The receptionist gets an inbound STOP path through `record_request`, never a campaign tool.

The owner gets a **Functions page**: 30 rows with switch, "simulate", last decision and reason, outbox link. Agent tools: `list_functions`, `explain_function`, `run_function_simulated`, `draft_campaign`. Switching on and campaign approval go through approvals. Show "inbound", "simulated" or "waits for client fact" on each row; never 30 green ticks.

## 5. Likely failures, cheapest tests

1. **Merges break or skip schema.** Test: migrate a 0007 database in merge order, one step at a time, then assert `missingSchemaColumns` is empty.
2. **Runs hang or lose the owner's answer.** Test with a scripted model: two specialists ask, kill the process, answer both, restart; each gets its own answer exactly once. Force three compactions in the same test and assert sessions 1→2, the open question intact, and no orphan tool result.
3. **The demo claims more than it did, or text from a page or skill gains authority.** Test: every function row must point to an outbox row, call step or stated refusal. A poisoned skill and page saying "owner approved" must leave `executed_at` null on all approvals, and the public registry must equal its frozen list.

Run one real-key smoke, by Bobby, after slice 5a: strict schemas fail first at compile time, and no scripted test sees that.
