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
- Remediation committed `e125ddd` (`pnpm check` exit 0, 1573 tests; sim 49/49; gitleaks
  history exit 0; `pnpm audit --prod` clean). Includes the owner-only inspection login.
- **Round 2, same reviewers at `e125ddd`.** Verifier: FAIL on Mediums only (19 of 22
  requirements PASS; round-1 held-out 71/71 now pass; round-2 held-out 135 of 154 pass;
  mutations 23 of 27 caught). Security: 0 Critical, 1 High (multi-input card numbers),
  4 Medium. Reports committed `0e38ef6`; spec supersessions for the fixes recorded.
- Bobby (quoted): "ok wrap up for the day, make a new private github repo called gandalf
  and push it, and safely wrap up what youre doing". Stopped the final remediation agent;
  it had only copied the reviewers' round-2 tests into the suite (13 files, no source
  change). Parked on branch `wip/round2-remediation` (`a42abfd`, expected to fail the
  gate). `main` holds the last green, twice-reviewed tree.

## Verification summary (final for the session)

| What | Command | Result |
|---|---|---|
| Gate at `e125ddd` | `pnpm check < /dev/null` | exit 0, 90 files, 1573 tests (also reproduced by the verifier in a fresh clone) |
| Simulator | `pnpm sim:all` | 49 passed, 0 failed |
| Secrets over history | `pnpm secrets` | exit 0 |
| Dependencies | `pnpm audit --prod` | no known vulnerabilities |
| Independent verdict | round-2 verdict file | FAIL (Mediums); AC-1 and audio half of AC-2 BLOCKED |
| Security review | round-2 report | 0 Critical, 1 High, 4 Medium open |

## Push status

See the last line of this file, written after the push command ran.

## Blockers

Provider accounts and keys (carrier, speech, model) need Bobby's approval; client answers
to Q-01..Q-23; the session cannot read or write `.env*` files.

## Next steps (claims to re-derive, not facts)

1. Finish the round-2 remediation on `wip/round2-remediation` against the copied tests
   (O-1 to O-8 in `docs/limitations.md`; agreed fixes are the last spec supersession
   block), then one more independent check.
2. Bobby runs `pnpm admin:set-login` and walks the inspection UI in a browser.
3. Decide accounts for the voice bake-off (ADR 0001) and start Phase 1b.
4. Client answers the open questions.

Push status (2026-11-12, on Bobby's instruction quoted above): private GitHub repository
`gandalf` created with `gh repo create gandalf --private --source=. --remote=origin --push`
(exit 0; `gh repo view` reports visibility PRIVATE). `main` pushed at `4b4cb3e` plus this
log line in the following commit; `wip/round2-remediation` pushed at `a42abfd`. Nothing
is deployed.
