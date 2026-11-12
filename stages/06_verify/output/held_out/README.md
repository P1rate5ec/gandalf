# Held-out checks (independent verifier, Phase 1a, head 5e26e8e)

Re-run from a fresh clone at the verified commit (never in the main checkout):

    git clone /Users/bobby/nick /tmp/v && cd /tmp/v && pnpm install --frozen-lockfile
    mkdir -p tests/held_out && cp <this dir>/tests/*.ts tests/held_out/
    pnpm exec vitest run tests/held_out < /dev/null          # expected today: 21 failed | 50 passed (71)
    for f in <this dir>/fixtures/*.yaml; do pnpm sim "$f"; done  # expected today: all 3 FAIL
    python3 -I <this dir>/mutate.py /tmp/v                   # 31 mutations; writes ../mutation_results.json

A failing held-out test is a finding against the spec, not a broken test. mutation_results.json is the
recorded run (all 31 CAUGHT; M32, the greeting mutation, was run by hand and was also caught).
