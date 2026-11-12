# Session 2026-11-12 — Phase 0 discovery and receptionist core

## Objective

Inspect the starting state, evaluate the voice stack, lock initial decisions, and build the
provider-independent core of the customer-facing receptionist with tests.

## Inherited claims re-derived

| Claim | Command | Result |
|---|---|---|
| Project root is empty / greenfield | `ls -la /Users/bobby/nick`; `git status` | Empty directory, not a git repository (02:41 local). Greenfield confirmed. |
| Provider credentials available locally | `env \| cut -d= -f1 \| grep -iE '<provider names>'` | None for telephony, speech or model providers. Live provider tests are blocked by external access. |
| Local toolchain | `node -v`, `pnpm -v`, `psql --version`, `docker --version`, `ffmpeg -version` | Node 26.13.0, pnpm 10.33.4, psql 17.11, Docker 29.9.2, ffmpeg 9.0.2, macOS `say`, local `whisper` CLI. |

## Log

- Read the rulebook (Read tool), the agent handoff, the methods router; loaded `method-product-app`.
- Handoff notes a weekly review is due (no 2026-W46 agenda); told Bobby once.
- Launched four background research agents (standard tier): managed voice platforms,
  speech-to-speech APIs, open frameworks and component models, recording/AI-disclosure law.
- `git init -b main`; copied the nine-stage template; wrote `CLAUDE.md`, `CONTEXT.md`.

(appended as the session proceeds)
- Research returned (4 reports, copied to `docs/research/`). All latency numbers in them
  are vendor claims; several primary pages could not be fetched and are flagged in each
  report. Nothing was measured.
- Wrote `docs/architecture.md`, `docs/threat_model.md`, `docs/decisions/open_questions.md`,
  `docs/decisions/0001-voice-stack.md`, the Phase 1a spec and plan, `knowledge/decisions.md`.
- Toolchain bootstrapped: `pnpm exec tsc --noEmit` exit 0; `pnpm exec vitest run` 1 passed;
  `pnpm exec biome check .` exit 0. Baseline commit `af2b469`.
- Wave 1 launched: three standard-tier agents (T-01..T-03, T-04..T-06, T-07..T-09), no
  shared files, no commits by agents.
- Wave 1 committed `0b4b136` (`pnpm check` exit 0, 845 tests). gitleaks flagged one fake
  key in a contract test; annotated as a fixture, re-scan clean (`d0cb106`).
- Wave 2a (deep tier) committed `d3190d5`: services + 18 public tools; `pnpm check` exit 0,
  951 tests. Agent-reported weaknesses carried to `docs/limitations.md`: confirm and commit
  are separate transactions; concurrency tests run on single-connection PGlite, not real
  Postgres; several files exceed 300 lines.
- Wave 2b launched: call session + simulator (deep tier), inspection UI + commands
  (standard tier), disjoint files.
- Wave 2b `9489a4a` (1053 tests), wave 3 `2923976` (1131 tests; brain HTTP API, 35 fixtures,
  4 parked failing fixtures from the fixture author).
- Repair of the 4 parked fixtures + template test database + README/runbooks `4f9f346`
  (`pnpm check` exit 0, 1163 tests, 67 s; `pnpm sim:all` 39/39 on four consecutive runs).
- Operator gaps `5e26e8e` (1191 tests).
- **Independent verification (deep tier, wrote no code): FAIL** at `5e26e8e`. 18 of 22
  requirements PASS, 4 FAIL (R-11, R-15, R-19, R-22); 71 held-out checks, 21 FAIL across
  9 findings; 32 of 32 mutations caught. AC-1 and the audio half of AC-2 BLOCKED.
  Verdict: `stages/06_verify/output/2026-11-12-phase1a-verdict.md`.
- **Security review (deep tier, read-only): 1 Critical, 3 High, 5 Medium, 6 Low.** C-1
  contact takeover by stated email/phone; H-1 shared "anonymous" identity; H-2 card numbers
  via keypad and tool arguments; H-3 negotiation floor recoverable in 16 offers.
  `pnpm audit --prod` exit 0. Report and proofs of concept: `stages/07_review/output/`.
- Spec supersessions recorded before remediation (`5e7e0c8`). Remediation by two deep-tier
  workers on disjoint files; combined tree: 1535 of 1536 tests pass, the one failure being
  a security test whose expectation R-10's supersession made obsolete (being rewritten).
- Bobby's instruction mid-session (quoted): "no give me the sole ability to create the
  username and password so i can create them". Stopped the local inspection server,
  deleted the throwaway password, added invariant 12 and D-012 (`62f4fd1`). The login
  becomes an interactive setup only he runs. Browser walk: overview page observed only;
  transcript, contacts and 375 px views NOT checked (signed-in walks are now his).
