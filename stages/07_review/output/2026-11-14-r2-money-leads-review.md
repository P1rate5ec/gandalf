# Task r2-money-leads: independent review

Date: 2026-11-14. Reviewer: an opus agent that wrote neither the tests nor the code. Tree:
`task/money_leads` at `41e81ef` (proofs `3841eb6`, `593b6ce`; implementation `41e81ef`). Probes
and mutations were run in the reviewer's own clones. Rulings: D-026.

## Verdict: APPROVED, with four Low findings (none blocks; all ruled fixed in a follow-up round)

All seven rulings hold on every production path the reviewer could reach. Of 26 mutations, 20
were killed; the 6 survivors are code production cannot reach, two equivalents, and one gap in the
proofs (RM-2). No probe produced an over-limit write, a mixed-currency total, an acceptance above
list, a spoken zero for an unknown total, or a status that skipped a guard.

Evidence run by the reviewer: the 22 changed and new test files, 612 of 612; `tsc --noEmit` exit
0; `biome check .` clean; `pnpm boundaries` ok. Not run by the reviewer: the full gate, the e2e
suites, anything needing two real connections.

## Findings

| Id | Severity | Finding | Fix direction |
|---|---|---|---|
| RM-1 | Low | With `locale.currency` unset, fees in two different currencies load; every quote then fails `currency_mismatch` (`src/config/business.ts:221-234`). Fails closed, but quoting is silently off. Probe: `P1 loaded: true`, both quotes `currency_mismatch` | Refuse at load fees whose currencies differ from each other |
| RM-2 | Low (gap in the proofs) | Nothing proves general and product leads are unguarded: removing `kind !== "construction" \|\|` at `src/domain/lead/qualify.ts:97` leaves all 296 tests passing | A test where a general or product lead with no location or timing is scheduled with no refusal |
| RM-3 | Low (by reading) | The simulator's fixture schema has no money limit (`src/simulator/fixture_schema.ts:36,40`); an over-limit fixture fails with a driver error from the seed insert. Test tooling only | Use the shared limits in the fixture schema |
| RM-4 | Low (by reading) | `config/business/README.md:22,30` still describes fees without their own currency, the closed `applies_to`, or the rate that added tax needs | The documents pass |

Observations, not defects when written; the second was then ruled a defect:
- A lead already stored as `qualified` without details (from before this change, or blanked by
  retention) can still move forward; its back-edges into `qualified` are refused for every actor,
  the owner included, and details are added only through `create_lead` on the same call. No status
  becomes unreachable. A second refusal leaves one task, not two. The task body has no caller data.
- The over-limit path runs before the policy load and the round cap, so repeated over-limit offers
  each add an audit row and rewrite the same `offer_review` task; the same title-matched upsert
  lets an over-limit offer overwrite the body of an earlier "proposed agreement awaits your
  approval" task (the pending `product_requests` row is kept). Ruled: a pending agreement's task is
  never overwritten; the over-limit offer gets its own task.

## Mutations

| # | Mutation | Result |
|---|---|---|
| M1 | `toAmount` limit raised | killed (11 tests) |
| M2 | `addCents` without the limit | killed |
| M3 | accept at the offer instead of list | killed (14) |
| M4 | currency check skipped for per-unit fees | killed |
| M5 | `locale.currency` fee check removed | killed |
| M6 | added tax without a rate allowed | killed |
| M7, M14 | `?? 0` restored (tax included; tax added) | killed |
| M8, M15 | policy amounts, `quantity_above` without a maximum | killed |
| M9 | `isQuantity` without a maximum | killed |
| M16 | `multiplyCents` limit raised | killed (8) |
| M17 | service over-limit refusal removed | killed (13) |
| M18 | over-limit owner task dropped | killed |
| M26 | event stores list instead of the real offer | killed (the catching test's name was misleading) |
| M19, M25 | `missing` or `job_type` from the submission only | killed |
| M20 | walk ignores the guard | killed |
| M21 | refusal audit renamed | killed (34) |
| M22 | refusal owner task dropped | killed |
| M10 | domain escalation for an offer above the limit removed | survived: the service refuses first |
| M11 | quote's unit-price limit check removed | survived: list prices are 32-bit in the database |
| M13 | fee over the limit reported as `invalid_fee` | survived: the configuration schema caps fees |
| M12 | `bpsOfRoundHalfUp` without the limit | survived: equivalent (tax is at most its base and the sum is checked) |
| M23 | blank check without trim | survived: equivalent (input is trimmed before it is stored) |
| M24 | guard applied to every lead kind | **survived: RM-2** |

M10, M11 and M13 are defensive checks no production path reaches; ruled: pinned by direct
domain-level tests rather than removed.

## Per ruling, checked and found sound

1. Limits: both are 2,147,483,647 in `money_math.ts`; every arithmetic step goes through BigInt
   with `toAmount`; both tools cap quantity at 100,000; the amount parser rejects negatives,
   exponents, NaN, Infinity and more than two decimals; the service refuses above the limit before
   any write; the fee schema and every policy amount and quantity share the limits; no float; one
   place decides a price.
2. Currency: fees require a three-letter code; a fee in a currency other than `locale.currency` is
   refused at load; the quote compares each fee with the product inside the loop. Gap: RM-1.
3. Configurations that can only misprice: added tax needs a rate; `applies_to` is a closed enum.
4. Never above list: `unit = min(offer, list)`; stored unit price, total, deposit and pending
   approval are at list; the event keeps the real offer with reason `offer_above_list`; exactly at
   list is unchanged; concessions only lower the price; with no active policy negotiation is off.
5. Qualification merge: inside the transaction, after the call lock; blank input is "omitted".
6. Lead guards: only permitted edges, each with its guard; on refusal nothing is written but the
   audit row and one task; a booking commits (the refusal runs in a savepoint and returns); status
   write and audit in one transaction; lock order (call, then lead) is consistent everywhere found;
   `qualified` is the only route onward, so no path bypasses the guard.
7. Unknown never becomes zero: no `?? 0` remains in pricing, tools or speech.

Refactor: `tasks.ts` is identical to the old text apart from one rename; `intake.ts` re-exports
both moved modules; file sizes are 185, 102 and 227 lines.

Not checked: real concurrency (lock order was reasoned, not run); the inspection pages' rendering
of the new codes.
