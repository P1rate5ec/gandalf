# Round 2 proofs of concept (security re-review of e125ddd)

Written as assertions of the claimed control, so each test FAILS while the weakness exists
(`admin_dos.test.ts` only measures and prints).

Placement in a scratch clone of e125ddd:
- `spoof.test.ts`, `floor_bracket.test.ts`, `admin_dos.test.ts`, `arg_carriers.test.ts`, `backfill.test.ts` -> `tests/poc2/`
- `poc2_card_splits.test.ts` -> `tests/unit/receptionist/` (imports `./support.js`)

Run: `pnpm exec vitest run <file> --silent=false < /dev/null`.
`admin_dos.test.ts` uses an in-memory login record built from the repository's own test
fixture constants and Fastify `inject`; it opens no socket and writes no login file.
