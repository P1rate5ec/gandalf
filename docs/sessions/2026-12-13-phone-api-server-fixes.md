# 2026-12-13 phone API server fixes (lane `wt/server-fix`)

The mobile engineer's list of server mismatches, fixed test-first in `src/owner/phone_api/` with the contract
(`docs/mobile/api-contract.md`) updated for each. Decision D-152. Not pushed, not merged.

1. Assistant approvals hashed over the bytes the phone is shown (invisible characters spelled out, card
   numbers removed); decisions checked against those bytes, then decided by the stored hash.
2. `/healthz`: `version` 2 and `versions` [1, 2].
3. and 4. `/today`: ids on every link; tabs `tasks`, `alerts`, `unanswered`; alerts and unanswered questions in
   `needs_you`; `counts.alerts`, `counts.unanswered`.
5. `GET /stock/requests?status=`, each with `status` and `hold_ends`.
6. `POST /tasks/:id/close` needs `seen.updated_at` (`409 changed`).
7. Photo bytes for stock and jobs, job photo upload, metadata removed on the way in and out (FL-165 narrowed).
8. Currency minor units (`src/domain/pricing/currency_units.ts`); payments in non-hundredth currencies refused.
9. `events?after=0`: the last 50 ids.
10. CI `mobile` job.

Claims: implemented and tested in simulation only (PGlite); nothing run against a real phone or Postgres here.
BR-9 and BC-9 fail when the suite runs as root (they expect a chmod to bite); CI runs as a normal user.
