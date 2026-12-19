# 2026-12-19: complete what was missing (orchestrated, seven lanes)

Bobby asked on a voice call to find everything missing in Gandalf and complete it, with five to eight
agents, on a new branch; later the same night: push and merge once checks pass, no deploy.

Everything here is **implemented and tested in simulation only** (PGlite, fakes, jest). Nothing real was
called, sent or deployed.

## How
Gap list from `docs/limitations.md` open rows, `docs/mobile/competitor-feature-matrix.md` P1 rows and the
progress report. Seven lanes in worktrees off main (Fable agents, cut off by Fable's usage limit after
10 to 15 minutes; finished by Opus agents). Combined on `claude/project-thread-9osrae` on top of main
with PRs 10 and 11. Chathold's D-175/D-176 renumbered D-189/D-190 (PR 11 took D-175). Migration
snapshots chained 0029 -> 0031 -> 0032 -> 0034 (0030 and 0033 unused); `drizzle-kit generate` makes
nothing, `drizzle-kit check` passes. Independent review (an agent that wrote none of it): merge after
fixes; 1 blocker and 6 minors fixed with tests (FL-410 to FL-416), see `2026-12-19-review-fixes.md`.

## Lanes (logs `docs/sessions/2026-12-19-lane-*.md`)
| Lane | Closed | Decisions |
|---|---|---|
| chathold | FL-338, FL-261 | D-189, D-190 |
| phoneroutes | FL-301, FL-302, FL-307 | D-177, D-178 |
| delsafety | FL-339, FL-340, draft check, sending-stalled notice | D-179, D-180 |
| payments | pay links (matrix gap) | D-181, D-182 |
| settler | FL-272, FL-273, FL-310 (age), usage screen | D-183, D-184 |
| jobsched | job checklists, time tracking | D-185, D-186 |
| leadintake | lead emails, service area, spam screening | D-187, D-188 |
| (coordinator) | FL-337, FL-322: biome covers `mobile/` | |

## Proof
`pnpm typecheck`, `pnpm boundaries`, `npx biome check .` clean; mobile `tsc` clean and jest 31 suites,
485 tests passed; each lane's own tests as in its log. Full root gate: CI on the pull request.

## Still needs Bobby
Payment provider account and keys (`docs/runbooks/payments.md`), service area values in
`config/business/`, `pnpm db:migrate` then `pnpm db:grant-runtime` on real databases (migrations 0031,
0032, 0034), and real-device checks.

## Cross-lane fixes
Five guard tests failed on the combined branch (each lane passed alone); fixed without loosening a rule:
- `check_service_area` (leadintake) took three optional parameters, so the public registry sent 25
  optional parameters across strict tools; the provider's limit is 24 (Claude docs, structured
  outputs, schema rules: "Optional parameters 24 ... across all strict tool schemas"). Its input is
  now two required parameters, `place_kind` (postal_code, town, address) and `place`, with the old
  per-kind lengths kept; the limit in `tests/contract/llm/tool_budget.test.ts` is unchanged.
- `retention_coverage.ts`: classified the 15 new columns. Personal: `blocked_numbers.phone_e164`
  (pin 109 -> 110). Not personal: `calls.spam_reason`, `leads.source` (fixed codes), the pay links',
  provider events' and event outcomes' provider names, ids, URL, states, currencies and codes.
  **Open:** blocked numbers are neither purged by age nor erased with a contact; needs a decision
  (a block that expires lets a spammer back).
- Grants pins: jobsched put `owner_job_checklist_items`, `owner_job_checklist_templates` and
  `owner_job_time_entries` in `PUBLIC_NO_ACCESS_NAMES` on purpose (owner only, D-185, D-186) but left
  the pins; now 14 (runtime_role_check) and 20 (preflight_db_reads).
- `view_approvals.ts`: the change-words page's `said` now holds the shown contact name (`name`), not
  an expression. `view_job_work.ts`: the checklist sentences named the job's service with sentence
  case (`label`) of `list.job_type`; now `words(job.service_id)` as the jobs list does ("every fence
  job"), test text updated.
Proof: the five tests, `tests/integration/leadintake/`, `admin_jobsched`, `admin_approvals*`,
`tests/security/` (BR-9/BC-9 fail as root only), `tests/integration/payments/`, `tests/unit/db/`,
`pnpm typecheck`, `pnpm boundaries`, `npx biome check .`.
