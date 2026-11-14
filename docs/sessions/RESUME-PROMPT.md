# Resume prompt (written 2026-11-13, end of session; paste this to start the next one)

Continue the Nick AI OS build (repo `/Users/bobbymeher/Documents/gandalf`, branch `k1/kernel`)
as coordinator: you plan, dispatch, rule and commit; you write no code yourself.

Read first, in order:
1. `~/Documents/wiki/agent_os/handoff.md` (the weekly review for 2026-W46 is due; say so once).
2. `docs/superpowers/plans/2026-11-13-k1-proof-first-revision.md` (the approved new order).
3. `knowledge/decisions.md`, D-022 (what Bobby approved and what is still open).
4. `.superpowers/sdd/2026-11-13-k1-w2-protocol/progress.md` (the ledger; read its last 40 lines,
   then search it for "RESUME" and "follow-ups").
5. The last 60 lines of `docs/sessions/2026-11-13-k1-build-continued.md`.

## Where things stand

- **Wave 2: every task (1 to 13 and the carried-in 13b) is complete and security-reviewed.**
  Last code commit `df69d1f`; the coordinator's gate there: `pnpm check` exit 0 with 3,490 tests,
  `pnpm sim:all` 65 passed. Simulation only: no real model, real call or real PostgreSQL yet.
- **Pushed:** `origin` is Bobby's private GitHub repository `gandalf`. `main` and `k1/kernel` were
  pushed at `35252fc`. Everything after that is local only (plan revision, D-022, session log).
  **Do not push without Bobby's word in the session.**
- **The wave is not closed.** Three background agents were running when the session ended and
  may have been cut off. Check for their work before re-dispatching:
  1. *Docs pass* (sonnet): brief `.superpowers/sdd/2026-11-13-k1-w2-protocol/docs-pass-brief.md`.
     Look at `git status` for uncommitted edits under `docs/`, `knowledge/`, `README.md`,
     `config/business/README.md`. If present and coherent, spot-check against the code and commit
     with explicit paths; if partial, re-dispatch a sonnet writer with the same brief.
  2. *Whole-wave triage review* (opus, read-only): it leaves no files. If its report is not in
     the ledger, re-dispatch (the prompt's shape: triage every deferred item in the ledger into
     fix / owned later / document / drop; then look only at the seams between tasks).
  3. *Fresh-clone gate* (sonnet runner): logs, if any, are under the session scratchpad
     (`.../scratchpad/w2-gate/`), which may no longer exist. If no result is in the ledger,
     re-run: fresh clone of `df69d1f`, `pnpm install --frozen-lockfile`, `pnpm check`,
     `pnpm sim:all`, `pnpm test:pg` (expected exit 3, BLOCKED), record exit codes.
- Then record the wave as closed (ledger, session log, verdict file
  `stages/06_verify/output/2026-11-13-k1-w2-verdict.md`), and ask Bobby before pushing.

## The approved plan from here (D-022, "Yes, both")

Order: close wave 2 → make the status documents true → **proof track before wave 3** → waves 3
to 6 re-scoped from what the proofs show.

Proof track:
- **P1 CI**: GitHub Actions running `pnpm check`, the secret scan, `pnpm audit`; pinned actions.
  Needs Bobby's word to push.
- **P2 model adapters speak the provider's current API** (three-role loop). Checked against the
  provider reference: sampling parameters (`temperature`) are rejected by current models;
  thinking is ON by default and counts toward `max_tokens` (the judge's `max_tokens: 5` and the
  dialogue's few hundred would be cut off before any answer); thinking blocks must be replayed
  unchanged and some models check for edited history, which the kernel edits on purpose; a
  `refusal` stop reason must be handled. Load the `claude-api` skill before briefing it.
- **P3 one real-model run** (`pnpm eval:live`, latency and tokens recorded). Needs a model key
  that Bobby places himself, and his approval of a small paid run.
- **P4 real PostgreSQL** (`pnpm test:pg`). Needs a login Bobby creates (`PG_TEST_ADMIN_URL`).
  Docker is installed on this Mac, but no agent creates a database login (invariant 12).
- **P5 database connection safety** (pool error handler and timeouts in `src/db/client.ts`; no
  migrate-at-start in production). Three-role loop.
- **P6 voice spike on a test number** only Bobby calls. Needs a vendor account and his word.

Process, sized by risk (also saved in memory as `lighter-loop-by-risk`):
- commit authority, money, personal data, emergency paths, auth, migrations: test author (opus) →
  RED commit, frozen → implementer (opus) → security reviewer (opus);
- adapters, CI, measurement, tooling: implementer writes tests first (opus) + one reviewer (opus);
- docs and gate runs: one sonnet writer or runner, spot-checked;
- at most two fix rounds outside the first group; every Agent call names its model.

Frozen: no new wording filters or phrase lists (the 63-word agreement list stays as it is until
P3 gives real numbers); no more retention or deletion work before a first real call.

## Still open with Bobby (do not assume answers)

1. A throwaway database password in a CI workflow file: allowed under invariant 12, or do the
   PostgreSQL proofs stay a command he runs? (Until he answers: they stay his.)
2. Negotiation timing: both outside reviews advise switching it on only after the receptionist
   works on real calls; that would amend D-017. (Until he answers: D-017 stands.)
3. PR 2 (Grok's `docs/IMPROVEMENT_PLAN.md`): merge or close. Recommendation: close.
4. The wave 2 rulings marked "FOR BOBBY TO CHECK" in the session log (the docs pass writes them
   into `knowledge/decisions.md` as D-023 onward so he can strike single lines).
5. `.env.example` needs the two names `REPLY_JUDGE_MODEL` and `REPLY_JUDGE_TIMEOUT_MS` added by
   him; no agent opens any `.env*` file.
6. Only he can supply: a model key, a PostgreSQL login, a vendor account and test number, the
   client meeting (the business config is empty), a lawyer's answer on jurisdiction.
7. `wip/round2-remediation`: compare its O-2 and O-3 tests with `main`, copy what is missing,
   then retire it on his word.

## Standing rules that did not change

No push, deploy, vendor account, API key, real call or login creation without Bobby's word.
Agents never change git state; the coordinator commits with explicit paths. Never edit
`src/domain/safety/spoken_claims_guard.ts`, `price_context.ts` or `tests/unit/safety/`. Keep the
ledger and a session log current; finish with the wiki log entry and
`python3 ~/Documents/wiki/scripts/sync/wiki_sync.py`. Stop and ask only for something
irreversible, security-sensitive, leaving the machine, or a plan so broken every path is a guess.
