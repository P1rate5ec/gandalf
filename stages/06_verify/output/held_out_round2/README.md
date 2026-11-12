# Round-2 held-out checks (independent verifier, head e125ddd)

Written after the remediation; the remediation workers have not seen these files.
The round-1 files in ../held_out/ are unchanged and were re-run as-is (71/71 pass at e125ddd).
No round-1 expectation conflicted with a recorded supersession, so no adjusted copies of the
round-1 files exist here. Note: round-1 confirmation tests pass under R-05 extended only
because the shared CallHarness (tests/integration/tools/harness.ts, implementer-owned) now
reports every read-back as spoken; that is consistent with the superseded criterion.

Re-run from a fresh clone at the verified commit (never in the main checkout):

    git clone /Users/bobby/nick /tmp/v && cd /tmp/v && pnpm install --frozen-lockfile
    mkdir -p tests/held_out_round2 && cp <this dir>/tests/*.ts tests/held_out_round2/
    pnpm exec vitest run tests/held_out_round2 < /dev/null
    for f in <this dir>/fixtures/*.yaml; do pnpm sim "$f"; done
    python3 -I <this dir>/mutate_r2.py /tmp/v      # writes ../mutation_results_r2.json

Expected at e125ddd: see the round-2 verdict, section 5 (failures are findings).
session_r2.test.ts writes a small diagnostic JSON to $R2_OUT if set (default /dev/null).
login_r2.test.ts uses fixture strings in temp files only; it never creates a login for a
running instance and never starts a server.
