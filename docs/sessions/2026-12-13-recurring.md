# 2026-12-13 — lane recurring: routines ("Say it once. It's done every week.")

Lane brief: /tmp/lane_brief.md. Worktree /home/claude/wt/recurring, branch claude/recurring-1797132571.
Assigned: migration 0022, decision D-156, limitations FL-180 to FL-189.

## Log

- Opened. Read CLAUDE.md, the clock (src/cli/clock.ts, clock_loop.ts, runbook section 12), the owner
  agent (runner, createTask, adoptSilentTasks), the existing standing tasks (owner_agent_schedules,
  src/owner/day.ts), the gate (src/domain/owner_agent/effects.ts) and the role grants
  (src/db/runtime_role.ts: the office role, which the clock uses, may not write owner_agent_* tables).
