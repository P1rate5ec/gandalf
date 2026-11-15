# Nick AI OS — workspace routing (Layer 1)

Read `CLAUDE.md` first. Stable references live in `references/` and `config/business/`
(Layer 3). Per-run output lives in each stage's `output/` and in `docs/sessions/`
(Layer 4). Never mix them.

| Task | Go to |
|---|---|
| New feature or phase | `stages/01_discovery` → `02_spec` → `03_plan` → `04_failing_proof` → `05_implement` → `06_verify` → `07_review` |
| Bug | `01_discovery` (reproduce) → `04_failing_proof` → `05_implement` → `06_verify` → `07_review` |
| Release, staging call, deploy | `stages/08_release` (human-only) |
| Wiki page, log, lessons, handoff | `stages/09_record` |
| Locked decisions (ADRs) | `docs/decisions/` and append-only `knowledge/decisions.md` |
| What the client still has to tell us | `docs/decisions/open_questions.md` |
| Follow-up, review, reactivation and status functions (the 30), by phase | `docs/superpowers/plans/2026-11-14-automation-functions-plan.md` |
| Plan deviations | `docs/plan_errata.md` |
| Honest state of the product | `docs/limitations.md` |
| Vendor research with sources | `docs/research/` |
| Architecture, data model, threat model | `docs/architecture.md`, `docs/threat_model.md` |
| Business facts the receptionist may state | `config/business/` (validated by schema; unknown stays unknown) |
| Security controls, conversation policy, thresholds | `references/` |

## Phases of the product

| Phase | Scope | Spec |
|---|---|---|
| 0 | Discovery, voice-stack evaluation, plan | `docs/decisions/`, `docs/research/` |
| 1 | Customer-facing receptionist + minimal CRM + inspection UI | `docs/superpowers/specs/2026-11-12-receptionist-core.md` |
| 2 | Owner-only voice endpoint | not started |
| 3 | Full CRM and business operations | not started |
| 4 | Website and infrastructure | not started |

Rules for every stage: approvals are recorded in the stage output; evidence is command
plus exit status plus output summary; nothing is invented ("unknown" is valid).
