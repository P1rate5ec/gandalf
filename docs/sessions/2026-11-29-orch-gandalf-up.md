# 2026-11-29 orch-gandalf-up: the agentic-engineering upgrade backlog

Sub-orchestrator beside `orch-gandalf` (brief: `~/Documents/agent-team/templates/gandalf-up.md`, Bobby's
"Full parallel now", 22:00). Backlog: `~/Documents/magnetic/docs/strategy/2026-11-29-gandalf-improvement-backlog.md`,
treated as a proposal: every unit is planned here, test first, reviewed. Run cap 8 h (start 22:20).
Workers: `coder-gandalf-up` (Claude, Sonnet), `qa-gandalf-up` (Grok). Kimi is out (limited to 07:51Z).

## Ground and limits (from the brief)

- Mine: branches `lane/up-<slug>` cut from `origin/k1/kernel`; worktrees `~/Documents/gandalf-lanes/up-<slug>`.
  Never the main checkout, `var/wt/`, non-`up-` lanes, `k1/kernel`, `lane/w1-*`, `lane/d10-*`, F-01, D10, F-04
  or the redaction paths in `src/receptionist`.
- At most 2 code lanes at once; at most 4 subagents at once (count logged below); no migrations; heavy gates
  under `lockf -k /tmp/agent-team-gate.lock`.
- Hot files touched only on my branch and named in each ready-to-push: `.github/workflows/ci.yml`,
  `package.json`, `pnpm-lock.yaml`, `src/services/deps.ts`, `src/config/business.ts`, admin route
  registration, `knowledge/decisions.md`, `docs/sessions/RESUME-PROMPT.md`.
- 🔑 items (a key, a spend, a real call or message, an account, credentials) are built up to the key and parked
  with `team-msg needs-bobby`.

## Loop check (rulebook principle 17)

Each unit has an executable check (its frozen RED test plus the fast gate), is a checkable unit, rolls back
cheaply (a lane branch), and there are far more than four rounds ahead: the relay is the loop. Runner-enforced
stops: the frozen test, two failed fix rounds per unit, the 8 h cap (cto-watch).

## Lane table (this run)

Relay per unit: RED by qa (Grok) → lead checks and commits → GREEN by coder (Sonnet; Opus subagent if the
code is security-sensitive) → edge-case pass by qa → lead review + gate → commit. Tooling and docs units are
not authority, money, personal data or safety, so they run the two-role loop (lighter loop by risk); units
that touch the receptionist's or owner agent's model input get an Opus review.

### Part 1: scope and process

| Unit | Lane | Goal | RED (qa) | GREEN | Gate | Hot files |
|---|---|---|---|---|---|---|
| G1 | `lane/up-gate` | `pnpm check:fast`: biome on changed files, tsc, boundaries, `tests/security`, and vitest on tests affected since the merge-base with `origin/k1/kernel`; falls back to the full suite when config/manifests change; target under 5 min | `tests/unit/scripts/check_fast.test.ts` | coder | the RED test, `pnpm typecheck`, `pnpm lint`, a timed real run | `package.json` |
| G2 | `lane/up-gate` | `pnpm gate:nightly`: the full suite under the machine lock (`ci:local --record`, refuses on a dirty tree), with a launchd template that is written, not installed | `tests/unit/scripts/gate_nightly.test.ts` | coder | RED test, fast gate | `package.json` |
| G3 | `lane/up-gate` | `pnpm eval:nightly`: the real-model evals with a hard spend cap, built up to the key (proven with the scripted model only) | `tests/unit/cli/eval_nightly.test.ts` | coder | RED test, fast gate | `package.json` |
| D1 | `lane/up-docs` | `pnpm state`: generate `STATE.md` (what is true now) from `gate_runs.jsonl`, `limitations.md`, `decisions.md`, `open_questions.md`, the branch list | `tests/unit/scripts/gen_state.test.ts` | coder | RED test, fast gate | `package.json` |
| D2 | `lane/up-docs` | `CLAUDE.md` and `CONTEXT.md` as short maps; the phase table moves to the generated state | doc test: line caps | coder (docs) | RED test | none |
| D3 | `lane/up-docs` | archive closed limitations and old decisions into dated files, no id lost (a test resolves every FL and D id) | `tests/unit/docs/archive_ids.test.ts` | coder | RED test | `knowledge/decisions.md` (later, sequenced) |
| D4 | `lane/up-docs` | a test caps `RESUME-PROMPT.md` at 150 lines; lands only after orch-gandalf's handoff use | `tests/unit/docs/resume_cap.test.ts` | none (test only) | the test | `RESUME-PROMPT.md` (read only) |

### Part 2: context engineering (after part 1's first two units; lanes `lane/up-ctx-*`)

C1 cache-prefix determinism test (system prompt and tool list byte-identical across turns and calls; facts
serialised with sorted keys). C2 cache hit-rate metric per call. C3 pinned-facts block built by code each turn
(Opus review: model input). C4 measure tool-choice errors (simulator). C5 consolidate overlapping receptionist
tools, only on C4's evidence. C6 deferred tool loading for the owner agent. C7 compaction eval (with and
without). C8 a code-built changed-since digest for the owner. C9 short tool responses with a detailed mode.

### Part 3: evals (lanes `lane/up-evals-*`)

E1 synthetic caller generator (dimension tuples, sampled, deduplicated). E2 binary judges per failure mode.
E3 judge validation plumbing (labelling page, TPR/TNR, held-out split). E4 voice simulation harness without
paid TTS (🔑 parts parked). E5 red-team scenarios as plain tests. E6 known-bad receptionists (one per failure
mode, must fail). E7 release-unit tags on every eval run and trace.

### Parts 4 to 10: plan only (built after parts 1 to 3, on the CTO's word)

Written as units below once parts 1 to 3 are under way.

## Subagents running

| Time | Count | Who |
|---|---|---|
| 22:20 | 0 | none |

## Log

- 22:20 bearings: brief, ORCH-AUTO, TEAM, gandalf, STRATEGY, CLAUDE.md, RESUME-PROMPT (orch-gandalf owns
  F-01 round 2, D10, F-04; its lanes listed there), backlog and assessment. `agent-limits`: kimi limited,
  claude and grok ok. Inbox empty. Lane `lane/up-gate` cut from `origin/k1/kernel` `48cf22f`, worktree
  `~/Documents/gandalf-lanes/up-gate`, `pnpm install --frozen-lockfile --prefer-offline` exit 0.
- Ruling: the brief names `coder-gandalf-up` as Claude on Sonnet; the project memory "Opus writes all code"
  predates it. The brief (Bobby, today) wins for tooling and docs units; security-sensitive code goes to an
  Opus subagent, as the brief says.
