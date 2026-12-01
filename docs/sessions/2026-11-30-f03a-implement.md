# 2026-11-30: F-03a Tasks 1-7, the implementer (lane/f03a2)

Role: implementer (Opus) of plan `docs/superpowers/plans/2026-11-25-wave1-f03a-tasks-leads-plan.md`,
read with the map `stages/03_plan/output/2026-11-29-f03a-map.md`. The red tests are frozen at
`c3182099` (a different agent); no test file was edited. Simulation only; no sign-in, no push.

## Built

- Task 1: `src/services/office/act_common.ts` (`ActRefusal`, `ActResult`, `isStale`); `TaskRow` gains
  `updated_at`, `due_at`, `hold_reason` (one reason per task by a subquery, a hold first: the key
  column is not unique per task); `LeadRow` gains `updated_at` (list and contact pages).
- Task 2: `task_acts.ts`: `finishTask`, `cancelTask`, `addTask`, `HOLD_REASONS`.
- Task 3: `urgent_close.ts`: `getUrgent`, `listUrgent`, `closeUrgent` (call, task, alerts locked in that
  order; the engine's `owner_acknowledged` once per call; the engine's urgent task of the same call closed).
- Task 4: `holds.ts`: `getHold`, `clearHoldMessage` (calls `clearUncertainStop` inside the
  transaction), `stopMessagesTo` (calls `consoleOptOut`); related hold tasks locked in id order.
- Task 5: `lead_steps.ts`: `stepsFor`, `stepLead`.
- Task 6 (Q-65): `ownerAlert` in `builders_calls.ts` makes no draft for a call named by an
  `owner_acknowledged` event.
- Task 7: `routes_tasks.ts`, `task_actions.ts`, `view_tasks.ts`, `form_body.ts` (a field sent twice is
  marked; the tasks and leads answers refuse it); `/tasks` and `/leads` carry the acts; the preview
  writes `urgent-N.html` and `hold-N.html` (one made-up held message seeded in memory).

## Runs

(filled in below as they happen)
