**Council opinion, stage 1 (read-only; nothing run)**

## 1. Order, and what is real versus labelled

The risk today is integration, not features. Three lanes each rewrite `src/db/schema.ts` and `src/db/migrations/meta/_journal.json` (0008 follow-ups, 0010 owner agent) while the main tree holds an uncommitted 0007.

1. **Commit the main tree first** (visit number, `src/http/phone`, `src/cli/testdrive*.ts`), staging explicit files. Every lane merges onto that.
2. **Merge the receptionist remainder.** It has no migration and adds `record_request`, taking the public list to 18 (`tests/security/w2_r3_public_list_frozen.test.ts:34`).
3. **Merge the follow-up engine (0008)**, then add one ticker command and an outbox page with a settable clock so Bobby can watch each of the 22 fire.
4. **Merge the owner orchestrator (0010)**, text first (terminal and Assistant page).
5. **Add owner voice**, then skills, then computer control.

Faked, and labelled on screen and in `docs/limitations.md`:
- **Messages:** every send shows "NOT SENT, no provider". `src/services/automations/safe_dispatch.ts:11-15` already blocks transmit and `src/adapters/messaging/disabled.ts` refuses everything.
- **Telephony:** the browser test phone stands in.
- **Computer control:** `src/services/computer_use/simulated_desktop.ts`, unless a real driver lands.
- **Invoice reminders and the `open_for_counsel` items:** dry-run only.

Real from the start: tool schemas and tiers, byte-for-byte approvals, pricing in `src/domain/pricing/`, the public/owner split, the owner-created login, card redaction, and database rows for every state.

## 2. trentbalone

**Do not import it and do not run it beside the app today.** It is a Prisma/SQLite monorepo with its own store, gateway and governance. D-080's reasoning against Hermes (`knowledge/decisions.md:851`) applies equally: in-process gates are not a boundary. Its own notes say the web app's `permissions` columns are never enforced (`AGENTS.md:104-109`).

Copy as patterns into gandalf's own files (MIT licensed):
- **Compaction order** from `packages/trent-core/src/solo/compaction.ts:9-20`: prune tool results to stubs without a model call, then summarise under fixed headings, keep the tail verbatim, mark the summary untrusted.
- **Parking** from `solo/park.ts`: store the pending call and the run's own messages, and validate each entry on reload.
- **Ask-the-user** from `tools/clarify/index.ts` (up to five questions in one interruption) and `orchestrator/human-hook.ts:5-8` (a delegated child's question is blocked, so it must route through the parent).
- **Skill install** from `skills/git-install.ts:4-13`: full commit SHA only, sha256 per file, lands quarantined, released by a person.

Claimed versus working:
- **Skill search is not online.** `SkillsHub.search` reads a built-in catalogue.
- **`skills/SecurityScan.ts` is eight regexes in 37 lines.** Treat it as a lint, not a safety check.
- **Voice is push-to-talk only** (`apps/cli/src/repl/voice.ts`). Trent's scorecard records no wake word or barge-in (`02_plan/output/hermes-parity-scorecard-2026-10-03.md:80`), so it cannot speak first.
- **There is no computer use** (same file, line 87).
- **I found no "new session after two compactions" rule** in the files I read.

So do not reuse its voice code (gandalf has `src/adapters/voice/voicebox.ts`), its computer control or its orchestrator. The seam is ideas only. A later secret-free bake-off is the place for anything more.

## 3. Owner orchestrator

Keep the builder's schema (`src/db/schema_owner_agent.ts` in worktree `agent-a379953ec6c3c02fb`). It already has the rows: tasks, specialists, runs, sessions, steps, questions, events, skills and approvals.

- **Components:** the loop in `src/owner/`, an `OwnerToolRegistry` in `src/tools/owner/`, drivers in `src/adapters/computer/`, and a new `src/http/owner_voice/` with `src/cli/owner_voice_server.ts`. This is a separate port behind the admin login, never mounted in `src/http/phone` (invariant 1; `src/http/phone/app.ts:25` already says it imports no owner code).
- **Event stream:** `owner_agent_events` is append-only and each row carries `speak`. The page tails it by cursor.
- **Question by voice:**
  1. `ask_owner` inserts a question row and a `question` event, and the run goes to `waiting_owner`.
  2. The open owner page speaks it through the voice box, opens the microphone and posts the transcript.
  3. The row becomes `answered` with `answeredVia: voice`, and the run resumes from its checkpoint.
  4. If no page is open, `deliveredAt` stays null and the question waits on the Assistant page.
  
  Label this honestly: it speaks unprompted only while that page is open on this Mac.
- **Approvals are never given by voice.** `DECIDED_VIA` is `inspection_ui` and `owner_terminal` only (`vocabulary.ts`); keep it that way.
- **Compaction:** at a size threshold, prune then summarise and increment `compactions`. On the third trigger, write `handover`, close the session and insert `seq+1` with `priorSessionId`. The handover is recollection only; open questions and approvals are re-read from their rows.
- **Online skills:**
  1. Fetch text only, from an allow-listed host at a pinned commit.
  2. Hash it and insert it as `quarantined` with findings.
  3. Speak a `skill_quarantined` event.
  4. Bobby approves on the inspection UI.
  
  A skill is fenced instructions and grants no tools. A specialist's tools are still filtered by the owner registry.

## 4. The 30 under the 20-tool limit

The 30 are not tools.

- **Receptionist:** stays at 18 with two spare. The eight partly built ones (`src/domain/automations/registry.ts:2170-2844`: after-hours, overflow, intake, consultation booking, cancellation save, owner alert and the like) are behaviours of existing tools plus configuration. The other 22 are outbound. The receptionist only writes the booking, lead, hold or cancel row that triggers them.
- **Owner:** one `automations` tool with required `id` (enum of 30) and `action` (list, status, dry_run, switch, outbox). Add `dispatch_agent`, `ask_owner`, `specialists`, `skills`, `computer`, `web`, `desk_read` and `finish`, for about 10 in total.
- **Parameters:** make them required and nullable, not optional. The limit is 24 optional parameters per request (`tests/contract/llm/tool_budget.test.ts`, receptionist worktree).

## 5. Likeliest failures and the cheapest catch

1. **Lane merge breaks the schema or journal, or work is lost from the dirty tree.** Trial-merge all three in a scratch worktree, migrate a fresh database, and run `pnpm check` before building anything more.
2. **The first live call returns a provider 400.** The owner registry and specialist tool lists have no budget test, and the key exists only in Bobby's terminal. Extend `tool_budget.test.ts` to the owner registry and every specialist subset, then have Bobby run one live smoke turn per endpoint.
3. **The question, wait and handover loop hangs or forgets.** One scripted-model integration test with a tiny compaction threshold: a specialist asks, the runner is killed and restarted, the answer arrives, two compactions happen, the third session completes, and the approval rows are byte-identical.
