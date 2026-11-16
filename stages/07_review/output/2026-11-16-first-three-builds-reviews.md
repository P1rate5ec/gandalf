# Reviews of the first three builds after the council (2026-11-16)

Each build had one implementer and one independent reviewer (both opus; the reviewer wrote none
of the code), at most two fix rounds (D-032, D-050). The reviewers could not write files; the
coordinator filed this from what they returned. Deciding gate, run by the coordinator on the tree
with all three builds: `pnpm ci:local`, exit 0 (gate 252 files, 4,286 tests, 65 fixtures; secret
scan 198 commits, no leaks; audit passed; 9 files, 46 PostgreSQL proofs).

## Local stand-in for CI (`src/cli/ci_local.ts`)

- Round 0: APPROVED WITH FIXES. High: a gate command placed in the tool-install step was
  silently skipped; a job left with no command exited 0. Medium: unknown workflow keys ignored
  (`working-directory`, `if`, `continue-on-error`, `env`, `strategy`); `--job x --record` wrote a
  green-looking line; a network warning masked a real audit failure; a timeout did not kill
  grandchildren (a 300 ms timeout took 7 s); credential values could reach output under names
  the redactor did not match. Low: four more. All fixed test-first (60 to 105 tests).
- Round 1: APPROVED WITH FIXES; every earlier finding closed by re-running the probes. New
  Medium: a workflow command with no profile was derived and run anyway (`npm ci` would have
  reinstalled dependencies). Five Low (a short username token in a URL, orphaned children on
  SIGHUP, SIGTERM-ignoring grandchildren, a message without its location, a clean log truncated
  by a later dirty run). All fixed test-first (116 tests). Not re-reviewed after round 2.
- Not proven: a real Ctrl-C or SIGHUP; a real timeout inside the pnpm, tsx and vitest tree;
  the offline audit's real error text.

## Automation registry (`src/domain/automations/`) and its specification

- Round 0: APPROVED WITH FIXES. All 30 names match the plan; 18 builds confirmed by hand; about
  45 "exists" fields and the "built" claims checked against the schema and code, none false.
  Medium: the test did not pin names or numbers (a rename and a swap passed); the specification
  switched a whole merged build on from any one switch. Low: the tier ruling was only a code
  comment; merge groups and consent strength unpinned; 16 lost its chat channel; parts of the
  owner's wording dropped or changed without being marked (2, 13, 4, 14, 15, 19, 22, 23, 24).
- Round 1: APPROVED WITH FIXES; all closed; 22 of 22 mutations caught. New Medium: 12 shared
  triggers with 8 and 27, so switching on 12 ran their follow-ups. Low: stops and caps per
  function while triggers were shared; the queue had no trigger id; rule (a) of the tier ruling
  did not cover a reply to a number with no contact row; a switch note set a business fact; 19
  called built with two parts missing. All fixed (48 tests). Not re-reviewed after round 2.
- For Bobby: the refinements by function number, the tier ruling for outbound messages, and
  twelve open questions are in the specification's section 6 and in each registry entry.

## Evaluation harness (`src/evals/`, `src/cli/eval_callers.ts`, `evals/`)

- Round 0: APPROVED WITH FIXES. Confirmed by reading: the receptionist side is the production
  path; the tapping model wrapper only records; the runner change leaves the fixture path as it
  was; the demo business is validated by the real schema, marked fictional and loaded only by
  the harness; no `.env*` file is read; `--live` exits 3. High: percentages and discounts were
  checked by no rule ("I can take 20% off" passed); numbers the caller said counted as grounded
  (an echoed false promise passed). Medium: live mode demoted every wording check to a note;
  vacuous passes (an empty `expect`, a caller hanging up at once); a hard-rule failure could
  still give PASS under a threshold; a judge returning nothing did not affect the verdict; the
  card rule was weaker than the production redactor; the commit rule could not order the commit
  against the caller's turn; the caller was asked for lines after a hang-up; one scenario
  required the model to misbehave. All 14 fixed, each reproduced as a failing test first.
- After the round, one ruling: a card read in two parts (L-14 in `docs/limitations.md`). Final:
  15 scenarios, 112 harness tests, 45 of 45 runs with stand-ins. Not re-reviewed after the round.
- Known limits of the rules, stated in the design note: money written as "fifteen hundred" or
  "one fifty a board" is missed, as it is by the production guard; grounding of facts checks
  digits only; a model that only ever says "Okay." passes the injection scenario's code checks
  and is caught only by the judge.
- **Proven with scripted stand-ins only. Nothing here says how a real model behaves.**

## Added later the same day: real-model providers for the harness's caller and judge

`src/adapters/eval_models/`, `src/evals/` (`budget.ts`, `pricing.ts`, `metered.ts`,
`dry_run.ts`), `evals/model_prices.yaml`. One implementer and one independent reviewer (opus),
two rounds. **Never run against the real provider: tested against a local fake server only.**

- Round 0: APPROVED WITH FIXES. Checked against the current API reference: no rejected request
  parameter, thinking and effort set per role, structured output placement, stop reasons, retry
  rules, cache breakpoints, the model ids and every price in the table: no mismatch. The key
  stayed out of every output in nine of ten forced failure modes; the dry run made no
  connection. High: a budget stop during `--live --calibrate` still printed PASS and exited 0.
  Medium: one response with a missing token count made the total not-a-number and the budget
  then refused nothing; text containing a newline could fake a whole transcript line for the
  judge or the caller. Low: the key could leak through an error body's type field; the judge's
  120 s limit with retried timeouts; the live notice named one of the two adapters that still
  send `temperature`; an estimate that was not an upper bound; request bodies not fully pinned.
- Round 1: APPROVED; all eight closed by re-running the reproductions, with new attacks on the
  streamed judge, the base URL flag, the model-id check and budget parsing. No path to PASS or
  exit 0 after a budget stop; the spent total only grows. Two Low, fixed afterwards and not
  re-reviewed: the input estimate now uses the byte length (dense scripts and emoji were
  undercounted); `--base-url` accepts plain `http` for loopback only.
- Not adopted from the API reference, on purpose: server-side refusal fallbacks for the judge are
  off, so a judge can never silently change model in the middle of a measurement.
- Not proven: anything about the real provider (ids accepted, refusals, cache hits, latency,
  real token counts), whether a model-played caller stays in character, the judge's agreement
  with labels, and real cost (the figures come from a price table dated 2026-11-03).
