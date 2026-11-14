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
- **Wave-close steps, all three finished after this prompt was first written:**
  1. Fresh-clone gate (independent runner, `df69d1f`): `pnpm check` exit 0 with 3,490 tests,
     `pnpm sim:all` 65 passed, `pnpm test:pg` exit 3 BLOCKED.
  2. Docs pass: committed (`29bac4b`); decisions D-023 to D-033 added for Bobby to check. The
     coordinator only spot-checked it.
  3. Whole-wave triage review (opus): wave 2 is fit to build on; no path commits without the
     caller's agreement. **Two fixes are required before ANY real caller, including the P6 test
     call, and are NOT done:**
     - **F1:** the owner task behind "someone will follow up" is overwritten by later callback
       tasks (four call sites use the default task match). Lead-loss class: three-role loop.
     - **F2:** an unknown tool name invented by the model can be written verbatim into the
       append-only audit table (`tool_unknown`). Personal-data class: three-role loop.
     Details, file and line, and the smallest fixes are in the ledger (search "F1").
  4. Still to write: the verdict file `stages/06_verify/output/2026-11-13-k1-w2-verdict.md`; one
     docs correction (the limitations file must not claim the emergency check runs before any
     database access: the embedded report touches the database first; that is P5's work).
- **Next actions, in order:** F1 and F2 (start with their test authors); the verdict file; then
  the proof track. Ask Bobby before pushing anything.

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
  migrate-at-start in production; a connect timeout counts as an outage; prove the emergency
  script is not delayed by a database host that stops answering, including when a report rides
  in on the input). Three-role loop.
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
