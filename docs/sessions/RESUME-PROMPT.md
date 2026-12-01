# Resume prompt (updated 2026-11-30 21:50; Bobby types "resume" to start the next session)

Continue the Nick AI OS build (repo `gandalf`) as coordinator: you plan, dispatch, rule and commit docs; you write no code.
Read, in order: `CLAUDE.md`, `CONTEXT.md`, this file, the session log `docs/sessions/2026-11-30-phone-app.md` on `lane/phone`
(`git show origin/lane/phone:docs/sessions/2026-11-30-phone-app.md`; the whole evening), the tail of `knowledge/decisions.md` on each lane
(D-138..D-150 live on lane branches until merged: D-138..D-144, D-146..D-149 on `lane/phone-srv`; D-145 on `lane/td-fix`; D-150 on
`lane/d137-redeep`), and `~/Documents/wiki/agent_os/handoff.md`. Review reports are in `docs/reviews/2026-11-30-evening/` on `k1/kernel`.

## What changed on 2026-11-30 evening (read first)

- **GitHub moved.** `origin` is the private repo `P1rate5ec/gandalf` (Bobby, 2026-11-30). Token: `GITHUB_TOKEN` in
  `/Users/bobbymeher/Documents/hindu/gtt.env`; a URL-scoped credential helper in the repo config sources it (never print it).
  `old-origin` = DreadpiratePickles/gandalf, push disabled. The wiki mirror remote `wiki` is unchanged.
- **Push and merge** follow Bobby's standing word of 2026-11-29 (memory `standing-push-word-k1-kernel`): lanes and merges into
  `k1/kernel` / `main` after review and a passing gate, never force; gitleaks first and the push only if gitleaks exits 0
  (merge every lane's `.gitleaksignore`; see the session log's `push_lanes.sh`), then the same refs to `wiki`, update
  `~/Documents/wiki/git/gandalf/`, run the wiki sync. Deploys, real calls/messages, paid accounts, credentials, deletes: Bobby each time.
- **Disk**: 162 GB of `/private/tmp/claude-501` belongs to the PQP project's session scratch (not ours). Gandalf's scratch and 25 lane
  worktrees were deleted at wrap-up; branches are all on origin. Recreate a worktree with
  `git worktree add ~/Documents/gandalf-lanes/<name> <branch>` + `pnpm install --frozen-lockfile --offline`.
- **Load**: the Mac (10 cores) ran at load 33-45 with ~14 agents; keep to about 6 agents, each review at most 3-4 locked runs.

## Standing rules (unchanged)

- Targeted tests: `lockf -k /tmp/gandalf-targeted.lock npx vitest run --maxWorkers=2 FILES`. Full `pnpm check` (+ `pnpm test:pg` against a
  throwaway Postgres whose address is never written down; never `var/pg17`) only for a merge candidate, under `lockf -k /tmp/agent-team-gate.lock`.
- Three roles for auth, money, personal data, safety: RED test author → a different implementer → a fresh Opus reviewer. Implementers never
  edit tests. Every Agent call names a model (opus for code/tests/security; sonnet for mechanical). Subagent shell stays plain.
- `docs/limitations.md`: append rows, `pnpm docs:archive`, `pnpm state`; FL ids are unique across lanes (highest used: FL-216).
- Never touch `lane/up-*` / `~/Documents/gandalf-lanes/up-*`, `~/Documents/handby-upstream`, or the main checkout's code while
  `pnpm testdrive` runs from it. Feature freeze: no resale, back office, campaigns or website features. Only Bobby pairs a phone or
  runs `owner:pair` (invariant 12).

## Lane table (all tips on origin; `k1/kernel` = a41af8df on origin)

| Lane | Tip | State | Next |
|---|---|---|---|
| `k1/kernel` | a41af8df (origin) | m-1 + main da2d1c7 reconciled (+ D-114 doc scrub); `pnpm check` 0 (14,437); test:pg NOT run on the reconcile | run test:pg once |
| `lane/k1-int` | a8b1db0f | k1/kernel + REG-GREEN merge 4f5ba0bd + biome format; gate result in the session log | if gate 0: push `lane/k1-int:k1/kernel` |
| `lane/reg2` | d157dc5d | REG-GREEN, reviewed clean, follow-ups done | merged via k1-int |
| `lane/m2-hash` | 2c7c0b87 | m-2 rounds 1-4 + D-137 normaliser; round 4 built (1,699 + check:fast 15,248), verifier stopped at wrap-up | fresh verify of 2c7c0b87, then merge; then port D-150 |
| `lane/td-fix` | 629085a5 | test-day F-1..F-5, O-1, free guard last round (final review: keep, FL-214..216) | merge td-fix-f7 in, gate |
| `lane/td-fix-f7` | 08e064a6 | F-7 (D-145) + S-1/S-2/S-6 + R11 built; security review stopped at wrap-up (draft `f7-security-review.md`) | fresh F-7 review |
| `lane/td-trial` | 8b85c07d | trial merge td-fix-f7 → td-fix; `fact_ledger.ts` 3 independent hunks kept both; tests not run | use as the td merge candidate after F-7 review |
| `lane/phone-srv` | 76987d30 | Tasks 3-7, D-146..D-149 + F3 + double-click rule; check:fast full 0 (14,187); D-149 security review stopped | fresh D-149 review (incl. double-click), then Task 10 server |
| `lane/phone-ios` | 5f1e9c55 | Tasks 1-2, 8-9, review-2 minors, Task 10 phone Stop; review 2 clean; written, not built | Codemagic run; signed resume after the server contract |
| `lane/phone` | a23d6110 | plan/spec, D-138..D-144, runbook Task 12, the session log | merge phone-srv + phone-ios when reviewed |
| `lane/d137-redeep` | 9b01a350 | D-137 in receptionist stores (reviewed: fix first → D-150); D-150 REDs 5b7f4e69; **wip** D-150 impl 9b01a350, not reviewed | finish D-150 (check:fast), fresh review; then port `digit_normal_form.ts` to m2 and rd2 |
| `lane/rd2` | d6316bbd | RD-2 rounds; D-137 normaliser 3432575e; **wip** wiring stores the normal form (violates D-150); **wip** rulings tests d6316bbd | triage 29 unreported failures (masks `exp 12/29`, ISO datetimes); D-150 port; not near merge |
| `lane/f03a2` | f00848b9 | F-03a on the reconciled base; REDs c3182099; **wip** implementation f00848b9, not green | finish Tasks 1-7, gate, fresh review |

## Open for Bobby

1. Re-point Codemagic at `P1rate5ec/gandalf` (it was connected to the old repo); then the first `ios-test` run and Task 11's screenshot review.
2. The token is a broad classic token (admin:org, admin:enterprise, repo delete) in a mode-644 file: a fine-grained token for this repo only,
   and `chmod 600 ~/Documents/hindu/gtt.env`.
3. Rulings: D-145 (no counter price without an owner policy), D-146, D-147, D-149 A/B (voice-approved terminal typing before the first
   pairing, or Mac-only), D-139/D-144 confirmation; Peeyush, Apple account, bundle id, Tailscale, app icon, file sending.
4. FL-215 (free guard over-blocks when a topic id is a common word) must be fixed before a real business file is loaded; FL-194 before a real client file.
5. Before pairing: `touch var/owner_computer_off`, then `pnpm owner:pair` (`sudo -v` presence check; Task 12 runbook `docs/runbooks/phone_app.md`).
6. 14 old worktrees under `~/Documents/gandalf/var/wt` (~6 GB) were left because testdrive runs from the main checkout; two old worktrees
   (`gandalf-lanes/f01-qa`, `var/wt/w1-f01`) have uncommitted changes from earlier sessions. The PQP project's 162 GB scratch is its own.

## Order for the next session

1. If `lane/k1-int`'s gate passed: push it to `k1/kernel` (origin + wiki). 2. Fresh verify m-2 (2c7c0b87) → merge. 3. Fresh F-7 review →
merge td-trial (td-fix + F-7) after a full gate → k1. 4. Finish D-150 on d137-redeep → review → merge; port to m2 and rd2.
5. Fresh D-149 review → Task 10 server (`/phone/stop` exists in the contract; signed resume per R8; `pairUrl` must carry `u=` and `n=`).
6. F-03a finish. 7. RD-2 triage. Merge `k1/kernel` into `main` only after test:pg passes on it.
