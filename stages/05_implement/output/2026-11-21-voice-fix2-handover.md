# Voice harness, fix round 2 (the last): hand-over, stopped 2026-11-21 before completion

Stopped on Bobby's instruction (session pause). The implementer's account; nothing below was
verified by anyone else. The work is committed as a WIP commit on `lane/voice`.

Rulings being applied: the re-check section "Re-check of fix round 1 (2026-11-21)" in
`stages/07_review/output/2026-11-21-voice-loop-review.md` (VLR-14 High, VLR-15 to VLR-20), as
ruled by the coordinator (session log, 2026-11-21).

## State per ruling (code, tests and documents written for all; mutants only partly run)

1. VLR-14 caller ids, planned call count, refusal over the limit, default-limits test, runbooks:
   written. Mutants 0 to 10 killed; 11 to 18 not run.
2. VLR-16 scripted latency `not_judged`: written; mutants not run.
3. VLR-17 two bars (`barge_in_report_idle_p95_ms`, `barge_in_mid_stream_wait_p95_ms`),
   `--judge-mid-stream-wait`: written; mutants not run.
4. VLR-15 sample arithmetic: runbook section "Samples: why ten passes" and pins; mutants not run.
5. VLR-18 four runbook sentences, 404 `not_found`: done with tests; mutant not run.
6. VLR-20 per-round seed asserted `[1, 2, 3]`: mutants not run.
7. VLR-19: `docs/limitations.md` NOT edited (the coordinator does at the merge); row text below.
8. The undetectable case: in the runbook under "What a run does not prove".

Design choices: `plain_enquiry` is the one script that withholds its number; each barge-in script
has a second cut-in (so `--repeat 10` gives 20 idle and 20 mid-stream samples); with
`--report-via input` the idle bar is `not_judged`; a capped call is recognised by the greeting
sentence "I can take a message so the team can call you back." and fails the check
`brain_call_limit_reached`; report `schema_version` 3; `--max-barge-in-report-p95-ms` replaced
by `--max-barge-in-report-idle-p95-ms` and `--max-barge-in-mid-stream-wait-p95-ms`. Caller ids:
`+1`, one of 20 area codes (416 excluded), `555`, `0100` to `0199` (2,000 ids; first
`+12015550100`).

## What remains, in order

1. Finish the mutation run: mutants 11 to 34 of `mut2.py` (copied to the git-ignored
   `var/handover/voice-fix2/` in the main repository, with `bak/` = the reference sources and
   `mut2.log`). Run from the worktree, in the foreground or in chunks: the runner restores a file
   only if it exits normally. After any interruption, diff `src/voice_loop` and the two CLI files
   against `bak/`.
2. Run the voice unit and integration tests three times and `tests/security/import_boundaries*`
   on the final tree (never yet run together after the last edits; last full run mid-edit was
   14 failed, 298 passed; each failing file was fixed and passed alone afterwards).
3. `pnpm lint`, `pnpm typecheck`, `pnpm boundaries` again (all three were clean after the last
   source edit).
4. Proofread `docs/runbooks/voice_loop.md` whole (edited by patch). Do not change the first
   command line under "Run it": a test reads it.
5. The final report per ruling with `path:line`; then the reviewer's final re-check (no third
   round: anything left is a blocker or a registered limit), the whole gate alone, the merge.
   The merge with `w3/policy` conflicts in `docs/architecture.md` on one sentence (keep both rule
   names) and both lanes edit `scripts/import_boundaries/rules.ts` and `direct.ts`.

## Limits a run touches (`--repeat 10` = 70 calls; arithmetic, except where "observed")

| Brain limit (default) | Run reaches | Runs per rolling 24 h |
|---|---|---|
| `max_withheld_calls_per_day` (50) | 10 | 5 |
| `max_calls_per_day` (500) | 60 | 8 |
| `max_calls_per_number_per_day` (20) | 1 per number | 20 |

Observed: the runbook's command passed twice against the in-process brain at default limits.

## Text for `docs/limitations.md` (ruling 7; `[N]` = final counts, not yet known)

Row: `pnpm voice:loop`, the text-level robot caller and latency harness (`src/voice_loop/`,
`src/cli/voice_loop.ts`; `docs/runbooks/voice_loop.md`): 2026-11-21: implemented and tested in
simulation only. Text over HTTP against the brain app built inside the test process (scripted
model, embedded database, loopback port 0) and against a hostile server on loopback. Never run
against a brain process started with `pnpm brain`, a live model, audio, a speech vendor or a
carrier. With a scripted model no latency bar is judged; the mid-stream barge-in wait is
reported and not judged until the brain's interrupted-turn fix (BR-1). Each run makes real
stored calls that count against the brain's daily call limits (70 for `--repeat 10`: 10 with no
caller id, 60 with fictional numbers). A black-box harness cannot see what the brain stored for
an interrupted turn. Proving commands: `pnpm vitest run tests/unit/voice_loop
tests/integration/voice_loop` ([N] tests in [N] files) and `pnpm vitest run
tests/security/import_boundaries`. Next: a model key and a brain started with `pnpm brain`, then
a transport adapter and the bake-off (K2).

Amend line 1412 to: Measured voice latency, interruption quality, recognition accuracy. The only
timings are text-level and brain-only with a scripted model: the in-process tests of
`pnpm voice:loop` (row dated 2026-11-21), which judge no latency bar for a scripted model. No
timing of a live model, of audio or of a carrier exists.
