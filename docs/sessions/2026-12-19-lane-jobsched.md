# 2026-12-19 lane jobsched: job checklists and time tracking

Competitor matrix row "Scheduling, dispatch, job checklists, time tracking" (P1, Partial). Owner world
only. Ranges: FL-390..FL-399, D-185..D-186, migration 0032. Claim: implemented and tested in simulation
only (PGlite, jest with the practice computer); no PostgreSQL, real phone, browser walk or staging.

## What was there

A previous agent left the backend uncommitted: migration 0032 and snapshot, `src/db/schema_jobsched.ts`,
`src/domain/jobs/work.ts`, `src/services/office/job_checklists.ts`, `src/services/office/job_time.ts`,
the office view `src/http/admin/view_job_work.ts` (with actions in `office_job_actions.ts` and the job page
in `pages_office.ts`), phone routes `src/owner/phone_api/routes_jobsched.ts`, the four replayable routes in
`routes_field.ts`, runtime-role and retention lists, and tests. Checked: its tests passed (73), `pnpm
db:generate` reports no schema drift, boundaries ok. Fixed one type error (`work.ts` destructuring under
`noUncheckedIndexedAccess`) and one biome format; kept the rest.

## What was built in this session

- Phone: `mobile/src/api/jobsched.ts` (types, routes interface, wall-time helpers for the business's zone,
  clock face), client methods in `mobile/src/api/client.ts`, practice computer `mobile/src/api/mockJobsched.ts`
  (wired in `mock.ts`), `GandalfApi` extends `JobschedApi` (`types.ts`).
- Field queue: four new safe kinds (`checklist_add`, `checklist_tick`, `clock_in`, `clock_out`) in
  `mobile/src/offline/queue.ts`; checklist and time kept in the read cache (`offlineApi.ts`, `cache.ts`).
- Job screen: `mobile/src/screens/parts/JobWork.tsx` (checklist card, clock card with running timer, total,
  entry corrections and removal), placed in `JobScreen.tsx` above the notes.
- Docs: `docs/mobile/api-contract.md` section "jobsched" (and the field section's key list),
  competitor matrix row, `docs/limitations.md`, `knowledge/decisions.md` D-185 and D-186.

## Proof

- `npx vitest run tests/unit/domain/jobs tests/integration/phone_api/jobsched.test.ts tests/integration/http/admin_jobsched.test.ts tests/unit/db/runtime_role.test.ts tests/integration/db/retention_coverage.test.ts`: 5 files, 73 passed.
- `npx vitest run tests/integration/phone_api/field.test.ts tests/integration/phone_api/v1.test.ts tests/integration/phone_api/jobsched.test.ts`: 3 files, 59 passed.
- `pnpm typecheck`: clean. `pnpm boundaries`: ok. `npx biome check` on the changed server files: clean.
- `cd mobile && npx tsc --noEmit`: clean. `npx jest src/__tests__/jobsched.test.tsx src/__tests__/field.test.tsx src/__tests__/client.test.ts`: 127 passed; `a11y`, `photos`: 43 passed; `screens`, `screens_v2`, `redesign`, `render_budget`, `perf`: 80 passed; `pushvoice`: 17 passed.

## Left open

FL-392 (no crew record: owner only, no crew assignment), FL-396 (no dispatch board), FL-397 (overlapping
entries not flagged), FL-398 (timer clock source), FL-399 (no time export, no hours on invoices). Not
verified by an independent reviewer yet.
