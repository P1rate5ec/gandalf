# Resume prompt (updated 2026-11-30 15:30; Bobby types "resume" to start the next session)

## FIRST (Bobby, 2026-11-30): the owner phone app from Handby, before D-137

- Bobby: "integrate these parts of handby into gandalf and we can duplicate and refine the ui my bro used"; iOS builds run on
  Codemagic ("we can use codemagic ... dont need xcode"). Read the design `docs/superpowers/specs/2026-11-30-owner-phone-app-design.md`,
  then the plan `docs/superpowers/plans/2026-11-30-owner-phone-app.md`, and run it from Task 0 with the team (qa RED, coder, fresh Opus review).
- Read the iPhone app first: `~/Documents/handby-upstream/ios/` (Peeyush Meher's github.com/Peeyushmeher/handby, Apache-2.0, pinned `ddb3507`;
  read-only reference, never edit it or run its installers). Also its `docs/approvals.md`, `relay/approvals.py`, `relay/pairing.py`, `codemagic.yaml`.
- Lanes: `lane/phone` (and `lane/phone-<unit>`) cut from `origin/k1/kernel`, worktrees `~/Documents/gandalf-lanes/phone*`. Never edit the
  main checkout while `pnpm testdrive` runs from it. Tasks 4 to 7 and 10 are auth and migrations: security review; migration number by CTO ruling.
- Not this lane: the test-day receptionist fixes (`docs/sessions/2026-11-30-test-day.md`) run as `lane/td-fix` under the brief
  `~/Documents/agent-team/templates/gandalf-testfix.md`; if that team is not running, they come right after Task 0 here.
- Bobby-only (one `team-msg needs-bobby`, then keep working): ask Peeyush, connect the repo to Codemagic, Apple account and bundle id,
  Tailscale and `tailscale serve`, running `pnpm owner:pair`, every push.

Continue the Nick AI OS build (repo `gandalf`) as coordinator (orch-gandalf): you plan, dispatch, rule and commit; you write no code.
Read, in order: `CLAUDE.md`, `CONTEXT.md`, this file, the session log `docs/sessions/2026-11-30-orch-resume.md` (the whole night),
the tail of `knowledge/decisions.md` (D-128 to D-135), the newest sections of `docs/limitations.md`, and `~/Documents/wiki/agent_os/handoff.md`.

## Standing instructions (Bobby, via the CTO; none is a standing approval for a new push)

- Push or merge only after `team-msg ready-to-push "<branch> <commit> <gates + exits> <what into what>"` and the CTO's "APPROVED <commit>",
  exactly that commit, `pnpm secrets` (gitleaks) right before; no force push, no GitHub PR merge, no deploy. After each push: `git push wiki`
  the same branches, update `~/Documents/wiki/git/gandalf/` (`branches.md`, `log.md`), run `python3 ~/Documents/wiki/scripts/sync/wiki_sync.py`.
- Load rules: every vitest run outside the gate is `lockf -k /tmp/gandalf-targeted.lock npx vitest run --maxWorkers=2 FILES`, one targeted run at
  a time per team; put that line on every card and subagent card. The full `pnpm check` (plus `pnpm test:pg`) runs only under
  `lockf -k /tmp/agent-team-gate.lock`, only for a merge candidate. `pnpm check:fast` for units in progress.
- Hot files: `team-msg fyi 'gandalf: touching <file>'` first: ci.yml, package.json, pnpm-lock.yaml, deps.ts, business.ts, admin route
  registration, knowledge/decisions.md, RESUME-PROMPT.md (edit it in its own commit at run end; cap 150 lines, 24,000 characters).
- `docs/limitations.md`: append rows, then `pnpm docs:archive` and `pnpm state`; no id may be dropped.
- Never touch `lane/up-*` branches or `~/Documents/gandalf-lanes/up-*` worktrees (gandalf-up's). Migrations one lane at a time, ruled by the CTO.
- Feature freeze: no resale, back office, campaigns or website features.
- Workers: coder-gandalf (Claude Opus) and qa-gandalf (Claude Sonnet), herdr panes; cards in a scratchpad `cards/*.md`, sent with
  `herdr agent prompt <agent> "..."`, reports in `/tmp/<agent>-<card>.txt` (DONE line at the top). Keep both carded: while the coder builds
  one unit, qa writes the next RED or reviews the last diff. Coders never write tests (the guard enforces it). No cross-family review now:
  a Claude review is never counted as cross-family; such items stay open for Bobby.
- Every Agent call names a model (opus for code, tests, security review; sonnet for mechanical work). The implementer never verifies.
- Subagent shell stays plain (no zsh array/parameter tricks). Agents never stash, checkout or reset in a shared worktree.
- The throwaway PostgreSQL (D-108) lives in a session scratchpad; its address is never written down anywhere.
- Each lane under `~/Documents/gandalf-lanes/` has its own `pnpm install --frozen-lockfile --offline` (a symlinked node_modules makes
  `pnpm boundaries` false-fail with about 881 hits). New worktrees go there, never under `var/wt`.

## Handoff: orch-gandalf, 2026-11-30 05:15 (auto run 21:52 to 05:50, ended by the run cap)

Every claim is "implemented and tested in simulation". Nothing real was sent, called or deployed. **Pushed this run** (all on the CTO's
APPROVED, mirrored to wiki): `main` fast-forwarded 4d0e7a0 -> `da2d1c7` (F-04 + k1; review `docs/reviews/2026-11-30-main-review-48cf22f-da2d1c7.md`),
and branches k1/kernel 40b69f0, w1-f04 06be0f8, k1-fix 7dd1861, d10-a a4b1882, w1-f01b c3c3b8c, w1-f01c b330093, rd2 46085ad, main-next da2d1c7.
**Pushed at 05:14** (CTO APPROVED, saved branches, never merged): k1/kernel `74427ff`, lane/m1-approvals `37ea396` (88e863e + a
`wip: round 3, not reviewed` snapshot of the Opus subagent's work), lane/m2-hash `2fc54a9`, lane/rd2 `3f6512c`.

### Lane table

| Branch (worktree) | Local tip | State | Next |
|---|---|---|---|
| `main` | `da2d1c7` | pushed | merge m-1, m-2 (both must-fix before any carrier number takes texts), then RD-2 |
| `k1/kernel` (main checkout) | `ff8a546` | merged origin 67a7474 (gandalf-up's lanes); this run's RD-2 Q2(b) ruling renumbered D-133 -> **D-135**; session log | ready-to-push as docs |
| `lane/m1-approvals` (`m1`) | `88e863e` | rounds 0-2 built (`a20aca7`, `36dd3a7`, `4fcb305`); has 1374d8d (`0adfa7b`), not 67a7474; qa's round-2 edge REDs `88e863e` (6 red) | round 3 (see 1) |
| `lane/m2-hash` (`m2`) | `28bb487` | rounds 1-2 + helper blocker fix `e462d1f`; merged m-1 at `28bb487` (owner_offers.ts keeps both checks) | see 2 |
| `lane/rd2` (`rd2`) | see log | spec revision 8 (after `013b9b8`); builds `c66d380`, `f2f926b`, `2a5fe91`; fresh review `be54a70` (fix first); checker rulings `3b50c41`; frozen REDs `5dfd289`, `5133f16`, `e825751`, `013b9b8` | last fix round (see 3) |
| `lane/w1-f01c`, `lane/d10-a`, `lane/w1-f01b` | pushed | replaced by RD-2 (D-132) / parked (D-131) | none |

### FIRST: D-137 (HIGH, invariant 6, Bobby via CTO), ahead of everything below and of RD-2's remaining rows

Separators that `normalizeSpokenText` keeps (U+034F, U+206A to U+206F, combining marks, tag characters, U+3164) let a full card past
`redact_card_numbers` and the registry's `CARD_DIGITS` scrub (screen, approval payload, stored steps, logs). Proven by gandalf-up's Opus
review; probes and review summary in `~/Documents/gandalf-lanes/up-probes/` (probe.ts, probe2.ts, probe2.mts, probe3.ts, probe4.ts,
`sec1-round2-review.md`, residual limit 1; read only, gandalf-up's). Rule (D-137): before any digit
counting, the shared normaliser removes every default-ignorable, every Cf, every Mn/Me, tag characters and Hangul fillers, and folds all
Unicode digits to ASCII; fail closed. Unit: RD-2 table rows per class (spec author), then REDs per class in the speech path (rd2) AND the
registry scrub (m2: `sha256_fields.ts`, `agent_redact.ts`), then the build in each lane. First REDs committed (frozen, wip): rd2 `89a8e48` `tests/unit/redaction_v2/d137_separators.test.ts` (44 red: every class
between every digit leaks; U+2063 and non-ASCII digits pass); m2 `18790c8` `tests/integration/owner/d137_registry_scrub.test.ts` (228 red
across scrubText, scrub, scrubKeeping, scrubStored, renderResult). Still to add: the RD-2 table rows per class (spec author).
Related (m-2, qa M2-Q6 `0d74171`, 6 red): control characters U+0001-U+0008 (Cc, not Cf) survive the scrub and the fence drops
them after, so compaction and the earlier-answer opening still join a split card into the model prompt; fold it into D-137's normaliser
(strip Cc too) or clean before the scrub on every path, as renderResult now does. Coordinate with gandalf-up.

### Open at the cap (check each first: what landed in its worktree, uncommitted)

1. **m-1 round 3** is built: `27e0e0b` on lane/m1-approvals (frozen REDs pass; acceptance 155 files, 2215 passed; mutants 4/4; on
   top of the earlier wip snapshot `37ea396`). Not reviewed. Next: an independent Opus review of m-1 (rounds 0-3), merge k1/kernel
   (74427ff+), merge-candidate gate (`pnpm check` + `pnpm test:pg` under the gate lock), ready-to-push into main. **FL id clash:** m-1
   round 3 took FL-183 and FL-184; RD-2's spec revision 8 also uses FL-183/FL-184. m-1 lands first, so RD-2 renumbers to the next free ids.
2. **m-2**: m-1's two drop_message guards now pass the shown hash (committed on lane/m2-hash after `28bb487`). qa card **M2-Q6** (edge review of the helper fix `7f1efbd..e462d1f`, new file
   `tests/integration/owner/hash_helper_edge2.test.ts`, report `/tmp/qa-gandalf-M2-Q6.txt`) may be in the worktree uncommitted: commit
   it frozen. Then: merge m-1's round 3 into m-2; an independent Opus review of m-2 (rounds 1-2 + `e462d1f`); gate; ready-to-push.
   Shared helper `src/services/owner/sha256_fields.ts`: gandalf-up (lane up-sec, D-134) adopts it; they were told the fixed commit and the
   interface changes (array hashes, `Sha256Server`). Whoever lands first owns it; the other rebases. Not fixed (noted): a hash in a
   specialist's brief is cut, because `dispatch` scrubs its arguments before any run exists.
3. **RD-2 last fix round** (D-132): the coder's build is `e94c844` on lane/rd2 (wip): every part A and B frozen RED passes;
   typecheck, lint, boundaries 0; full acceptance NOT finished; mutation skipped (cap). Report `/tmp/coder-gandalf-RD2-C2.txt`. Still red,
   outside the card, need rulings: the n1 reference equivalence (frozen reference predates the ruled rules: refresh the reference from
   the spec model?), cut_recheck control (a frozen test contradicts finding 8 / R2-2), D-137's REDs. Spec revision 8 `3f6512c` (spec L:
   TR and G 1 s CPU at 64K, the author's number, confirm; FL-184 13.8% vs 17.0%; its FL-183/FL-184 clash with m-1's). First: acceptance
   (lockf form) and mutants on `e94c844`. After the coder: a fresh Opus final review. If not clean, **park RD-2 for Bobby with the table**
   (`docs/design/2026-11-30-redaction-v2-rules.md`); no third round. If clean: merge k1/kernel, gate, ready-to-push.
4. The coder's earlier RD-2 builds came from an Opus subagent; it stood down with nothing uncommitted.

### Next units after those, in order

5. F-5 todos and the deferred named limits from the reviews (`stages/07_review/output/2026-11-30-*`).
6. Older open list (from the 2026-11-29 handoff, still open): registry GREEN (`lane/w1-reg`), F-03a REDs (`gandalf-lanes/f03a`), Q-66 lane,
   UI-03 Home, F-03b; Bobby's test day (`docs/runbooks/test_day.md`).

### Decisions this run (in `knowledge/decisions.md`)

D-131 D10 parked; D-132 RD-2 is one unit replacing D10c and F-01c (spec table, REDs, check, build with mutants, fresh review, at most 2
fix rounds, then park for Bobby). D-135 RD-2 Q2(b): two adjacent phones crossed by a Luhn window are masked (invariant 6 first, Luhn only,
named limit with its cost); the call note says "A number was removed for safety; please check the call recording or call back."

### For Bobby's morning list

- The narrower card-shape option for RD-2 Q2(b) (the CTO put it on the list).
- RD-2: park or ship depends on the final review after its last round.
- Named limits added this run: FL-171..FL-184 (RD-2 and m-1); read the new sections of `docs/limitations.md`.

### Run-end chores not done by this run (do them at the start)

- Stop and delete the throwaway PostgreSQL in the old session's scratchpad (`scratchpad/pg/data`), if still running.
- Old scratchpad worktrees (`/private/tmp/claude-501/.../scratchpad/{f0,k1}`, `/private/tmp/claude-501/d10main`): `git worktree prune` after
  checking they are clean.

## How to run the test drive

`pnpm admin:set-login` once (Bobby), then `pnpm testdrive` in Bobby's own terminal (it asks for the model key, hidden; `--fresh`,
`--no-voice`, `--no-open`). Guide: `docs/runbooks/test_day.md`. An agent never reads the key and never creates a login (invariants 6, 12).

## Only Bobby can

Paste the model key; run `pnpm admin:set-login`; grant macOS Accessibility; create the third database role (`docs/database_roles.md`) and
run `pnpm db:grant-runtime` on any real server; open accounts, buy a number, make a public address (`docs/runbooks/carrier.md`); say yes to
any push, merge to `main`, deploy, real call or real message (invariant 8); answer the open questions; revoke the key he once pasted in
chat; read every decision marked FOR BOBBY TO CHECK.

## Process rules

- D-032: proof first. A failing test (RED) before the code; implemented, deployed and verified are different claims.
- The lighter loop by risk: three roles (test author, a different implementer, a security reviewer) for authority, money, personal data
  and safety; two roles or one elsewhere; at most two fix rounds.
- The coordinator commits with explicit paths, messages ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Keep the session log current; finish with the wiki log entry and `python3 ~/Documents/wiki/scripts/sync/wiki_sync.py`.

## The gate

`pnpm check` in a lane under the gate lock, plus `pnpm test:pg` against a throwaway server; last full pass on `main`'s candidate: da2d1c7.
