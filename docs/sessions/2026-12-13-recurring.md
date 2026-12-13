# 2026-12-13 — lane recurring: routines ("Say it once. It's done every week.")

Lane brief: /tmp/lane_brief.md. Worktree /home/claude/wt/recurring, branch claude/recurring-1797132571.
Assigned: migration 0022, decision D-156, limitations FL-180 to FL-189.

## Log

- Opened. Read CLAUDE.md, the clock (src/cli/clock.ts, clock_loop.ts, runbook section 12), the owner
  agent (runner, createTask, adoptSilentTasks), the existing standing tasks (owner_agent_schedules,
  src/owner/day.ts), the gate (src/domain/owner_agent/effects.ts) and the role grants
  (src/db/runtime_role.ts: the office role, which the clock uses, may not write owner_agent_* tables).
- Built (see D-156): `src/domain/recurring/` (schedule, plain-words reader, next run in UTC with
  Temporal, read-back), migration 0022 (`owner_routines`, `owner_routine_runs`, widened task source and
  event kind checks), `src/services/recurring/` (propose, save by read-back hash, list, pause, resume,
  run now, delete; the clock's `fireDueRoutines`), `src/services/owner/routine_runs.ts` (owner server
  starts and collects runs as owner-agent tasks of source `recurring`), clock pass, OwnerDay tick,
  briefing line, assistant tools and the `routines-desk`, phone routes (`routes_recurring.ts`, contract
  section "recurring"), the computer's `/routines` page, phone More > Routines (two screens, client,
  mock, jest), retention (instruction, read-back and run answer are personal; erase and age purge).
- Fixes found by the existing suites, none loosened: import boundaries (run carrying moved under
  services/owner), admin POST list extended to the six routine posts, `said` list extended with
  `instruction` and `result`, places list, spoken-tools reachability (stray-field refusal moved into the
  tool's record step), page-claims watch (lede reworded), retention coverage (88 -> 91 personal columns,
  with purge code and a test).

## Commands (final, Node 26, --maxWorkers=1)

| Command | Exit | Counts |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | 0 | |
| `pnpm lint` | 0 | |
| `pnpm typecheck` | 0 | |
| `pnpm boundaries` | 0 | import boundaries: ok |
| `vitest run tests/unit tests/security` | 1 | 398 files (2 failed, 396 passed); 9059 tests (2 failed, 9056 passed, 1 skipped). The two are BR-9 and BC-9 (container runs as root; expected) |
| `vitest run tests/integration/{recurring,owner,phone_api,http,cli,db,services,office}` | 0 | 259 files (258 passed, 1 skipped); 2880 tests (2857 passed, 23 skipped) |
| `mobile: npm ci --ignore-scripts` | 0 | |
| `mobile: npm run typecheck` | 0 | |
| `mobile: npm test` | 0 | 9 suites, 210 tests |

Not run: `pnpm test:pg` (no Postgres here; FL-180), the rest of `tests/integration` outside the folders
above, any real model, phone or clock process.

## What is left

- Bobby: after migration 0022, re-run the runtime grants for both roles (`pnpm db:grant-runtime` and
  with `--office`) so the clock and the inspection UI may write the two new tables.
- Routines run only with `pnpm clock` and `pnpm owner:server` (with a model) both running (FL-181).
- Open: FL-180 to FL-188 in `docs/limitations.md`. Nothing pushed; no credentials created.
