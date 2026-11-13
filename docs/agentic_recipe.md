# Agentic recipe

Produced by rulebook Phase 1.5 (principle 21) for an existing repository. Inventory date
2026-11-13. Next review 2026-12-13. Existing stage contracts under `stages/` are not rewritten;
this recipe sits beside them. Every current task class is inherited at rung 0 or 1 with its
never-list cap recorded below.

## Factor sheet

| # | Factor | Value | Evidence |
|---|---|---|---|
| F1 | Outcome type | Product app: an AI phone receptionist and business operating system for one construction and resale business. A read-only inspection UI exists today | `CLAUDE.md`, `CONTEXT.md` |
| F2 | Stack | TypeScript strict on Node 26, Fastify, PostgreSQL through Drizzle (PGlite in tests), zod, Vitest, Biome, pnpm. Model provider behind `src/adapters/`; an Anthropic client exists and has never run against the real provider. No voice vendor chosen | `package.json`, `docs/limitations.md` |
| F3 | Risk class | Money, auth and personal data: pricing and negotiation, caller identity, call transcripts, retention. Never-list items apply | `CLAUDE.md` invariants 3, 4, 6; `docs/limitations.md` |
| F4 | Maturity and assets | Growing. `pnpm check` (format, lint, types, import boundaries, all tests) and `pnpm sim:all` exist and were green at `e78e372`. `pnpm secrets` and `pnpm audit --prod` exist outside the gate. No CI is running: the working clone has no remote on purpose, so there is no remote gate and no branch protection | `package.json`, k1 index "Global Constraints" |
| F5 | Team and approval surface | Solo owner (Bobby) approving in chat; a non-technical client behind him | `CLAUDE.md` invariants 8, 12 |
| F6 | Triggers available | None. Work starts only when Bobby asks in a session | session practice |
| F7 | Budget and limits | Subscription-bound. Routing is in "Budgets and caps" | k1 index "Global Constraints"; `~/.claude/CLAUDE.md` rule 4 |
| F8 | Runtime constraints | Local machine, not always on. No provider credentials on the machine. Secrets never in git, logs, prompts or transcripts. The session cannot read `.env*` files | `docs/limitations.md` L-11; `CLAUDE.md` invariant 6 |
| F9 | Data sensitivity | Customer and regulated: caller personal data, transcripts. No customer payloads into development-agent prompts. The wiki records locations, not values | `CLAUDE.md` invariants 2, 6; `~/.claude/CLAUDE.md` rule 3 |
| F10 | Repetition signal | Unknown. No prompt audit has been run | none |

## Inventory (2026-11-13)

| Kind | What exists | Source |
|---|---|---|
| Stage contracts | Nine stages, `stages/01_discovery` to `09_record`; `08_release` is human-only | `stages/*/CONTEXT.md`, `CONTEXT.md` |
| Subagent roles | Test author, implementer, reviewer, verifier, security reviewer. Defined by the stage contracts and the k1 index, not by agent definition files | stages 04 to 07; k1 index |
| Deterministic checks | `pnpm check`; `pnpm sim:all`; `pnpm boundaries` (`scripts/check_import_boundaries.ts`); `pnpm secrets` (runs `gitleaks`); `pnpm audit --prod` | `package.json` |
| Enforcement | Import-boundary check in the gate; kill switch file `~/.claude/PAUSE`; no branch protection (no remote) | `CLAUDE.md`, gate script |
| Gaming detectors | Test-count floor, skipped-test search, path filter on frozen test, guard, CI and lint files. Applied by the coordinator per wave, not by CI | k1 index "Loop" |
| Connectors and tool servers | None used by any stage | stage contracts |
| Schedulers, cron, CI, cloud routines targeting this repository | None known. Not exhaustively searched in the user configuration directory, other agent homes or system schedulers: not verified | see Gaps |
| Skills | None named by any stage contract or instruction file here | stage contracts |

## Components

| Component | Factor | Stage that loads it | Scope | Tier | Owner |
|---|---|---|---|---|---|
| Test author agent (writes failing proof, frozen for the implementer) | F3, F4 | 04_failing_proof | write: `tests/`, `scripts/` fixtures for its own unit only | opus | coordinator session |
| Implementer agent (no commit, never edits tests) | F3, F4 | 05_implement | write: source files named in the task | opus | coordinator session |
| Reviewer agent (third actor, records PASS or FAIL) | F3, F4 | 07_review | read | opus | coordinator session |
| Verifier agent (wrote none of the code under test) | F3, F4 | 06_verify | read plus run gates | opus | coordinator session |
| Security reviewer on every change touching money, auth, PII or secrets | F3, F9 | 07_review | read | opus | coordinator session |
| Research and docs agents | F1, F7 | 01_discovery, 02_spec, 09_record | write docs only; no code | sonnet | coordinator session |
| Gate runner (runs `pnpm check`, `pnpm sim:all`, collects exit codes) | F4, F7 | 05_implement, 06_verify | run only | sonnet | coordinator session |
| Import-boundary check in the gate | F3, F4 | 05_implement, 06_verify | read | none (script) | repository |
| Secret scan and dependency audit | F3, F8, F9 | 07_review | read | none (script) | repository |
| Gaming detectors per wave | F4 | 06_verify | read | coordinator | coordinator session |
| Kill switch `~/.claude/PAUSE` | F3, F5 | all | stops runs | none | Bobby |
| Wiki and session-log record | F5, F9 | 09_record | write: session log, wiki log; locations, not values | sonnet | coordinator session |
| Planning, judgment, final synthesis | F3, F7 | 03_plan, all | main session only | main model | Bobby |

No design or front-end skill, e2e visual gate or domain best-practice skill is added: the UI is
read-only and no stage loads such a skill. Whether one would help is under Gaps.

## Connector scopes

No connector is used by any stage, so none is attached. Any connector that appears is
read-only by default. A write scope would have to name its stage, approval policy and
idempotency key before use; none is granted. Customer data never goes to a connector.

## Verification gates and ladder placement

Rung 1 is the ceiling everywhere. With no running CI there is no remote gate: only the local
end-of-session gate exists, and no task class may pass rung 1. No task class is promoted past
its current rung by this document.

| Task class | Gate (worker cannot edit) | Rung |
|---|---|---|
| Docs edits, research, read-only reviews | Reviewer reads the diff; no code path touched | 1 |
| Feature implementation from an approved plan (test author, implementer, reviewer as three agents; the coordinator commits) | `pnpm check` and `pnpm sim:all` green; the task's frozen tests; gaming detectors; reviewer PASS | 1 |
| Money, auth and permissions, migrations, external messages, secrets, data deletion, existing tests, gate configuration | Same gate plus security reviewer; capped by the never-list | 1 permanently |
| Push, deploy, vendor accounts, keys, real calls, real messages, login creation | None. Bobby only (`CLAUDE.md` invariants 8 and 12) | 0 |

Stops: three failed review rounds on a task stops the wave and goes to Bobby with evidence.
A diff touching a frozen test, the guard files, CI or lint configuration is a gaming flag and
stops the task. Rollback is `git revert` on the wave commit, never a reset.

## Budgets and caps

| Item | Value |
|---|---|
| Routing | Main session plans and synthesises only. Every agent that writes code or tests: opus. Every review and verification: opus. Sonnet only for work that writes no code (docs, running gates, research) |
| Model per call | Every agent call names its model; none inherits |
| Concurrency cap | Six agents |
| Scheduled runs | None; no scheduler is used |
| Per-run turn, spend and time caps | Unknown. Runs are subscription-bound and no numeric cap is written in the files read |
| Real-model spend | Needs Bobby's approval of cost and a key; none is present |

## Gaps (looked for, not found) and fills

| Gap | Fill or trigger | Owner |
|---|---|---|
| No CI and no remote gate; no branch protection | Defer. Trigger: Bobby creates a remote. Until then rung 1 is the ceiling | Bobby |
| No real PostgreSQL on this machine; two wave 1 proofs report BLOCKED | Needs a Postgres instance and a test run (`docs/limitations.md`) | Bobby |
| No prompt audit (F10 unknown) | Run one; write a skill only after the same prompt has been typed three times | coordinator session |
| No model key; real-model evaluation (`pnpm eval:live`) not run | Gate: Bobby approves cost and supplies the key | Bobby |
| Legal questions Q-18 to Q-23 open | Counsel or Bobby; conservative defaults stand | Bobby |
| Subagent roles are defined in prose, not as agent definition files | Not verified whether enforcing definitions exist; defer | coordinator session |
| Whether a PostgreSQL or Drizzle best-practice skill is installed and would help | Not verified | coordinator session |
| `gitleaks` installed on this machine | Not verified; `pnpm secrets` depends on it | coordinator session |
| Schedulers, cron or external agents that target this repository | Not verified; check the user configuration directory, other agent homes and system schedulers before any run is resumed | coordinator session |
| Enforcing hooks for must-always rules (principle 17) | Not verified; only the import-boundary check and the PAUSE file are named in the files read | coordinator session |

## Review date and triggers

Next review 2026-12-13. Re-derive this recipe earlier on any of: a change of model or its
default effort, a stack change (for example a voice vendor chosen), a risk-class change, a
remote or CI created, a connector added, a scheduler added, or a prompt audit completed.
