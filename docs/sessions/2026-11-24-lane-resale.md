# Lane `resale` (2026-11-24)

Plan: `docs/superpowers/plans/2026-11-24-finish-features.md`. Branch `lane/f-resale`, base `e049ce2`.
Everything here is implemented and tested in simulation (PGlite, local fakes). Nothing is published, sent or
bought; no model, vendor or account was called; no login was made; the suite as a whole was not run (six lanes
share the computer).

## What works (tested in simulation), with its proving command

`V = node_modules/.bin/vitest run --maxWorkers=1`

| Part | Proof |
|---|---|
| 1 Stock intake: photos by magic bytes, size, random names; a description is a proposal only | `$V tests/unit/resale tests/contract/stock_describer tests/integration/resale/{photo_store,intake}.test.ts` |
| 2 Stock records, append-only movements, catalogue sees only what is for sale and never the cost | `$V tests/integration/resale/stock.test.ts` |
| 3 Listing drafts per channel, checked against the record, approved, exported | `$V tests/unit/resale/listing.test.ts tests/integration/resale/listings.test.ts` |
| 4 Buyers in writing, one ladder per person, product cap, holds, pickup and delivery | `$V tests/unit/resale/offers.test.ts tests/integration/resale/{conversations,requests}.test.ts` |
| 5 Buying side: buy leads, versioned limits, judgement, counter draft, purchase | `$V tests/unit/resale/buying.test.ts tests/integration/resale/buying.test.ts tests/integration/tools/record_request.test.ts` |
| 6 Sales, returns, receipt drafts; function 27 and the review trigger see a sale | `$V tests/unit/resale/sale_money.test.ts tests/integration/resale/sales.test.ts tests/integration/follow_ups/resale_reviews.test.ts` |
| 7 Desk view | `$V tests/integration/resale/desk.test.ts` |
| Owner tools, gates, provider limits | `$V tests/integration/resale/{owner_tools,devices}.test.ts tests/security/owner_agent_boundaries.test.ts` |
| Inspection pages, uploads, escaping, preview | `$V tests/integration/http/{admin_resale,admin_design}.test.ts tests/integration/cli/ui_preview.test.ts` |
| Retention and erasing | `$V tests/integration/resale/retention.test.ts tests/integration/db/retention_coverage.test.ts tests/integration/resale/conversations.test.ts` |
| Two worlds | `$V tests/security/{resale_boundaries,import_boundaries_fix1}.test.ts; pnpm -s boundaries` |
| Test drive seeds, fictional and marked | `$V tests/integration/cli/testdrive_resale.test.ts` |

## What does not, or is not shown

- The Anthropic describer was never run against the provider; only against a local fake server.
- The test drive was not started here: its seed is tested on PGlite, its spawn order is not.
- No page was walked in a browser (the login is Bobby's).
- Photo metadata (EXIF, place included) is not stripped: an export carries the photo as it was added, and a description
  request sends it. An export should be looked at before it is posted by hand.
- A lapsed hold is given back when the desk is read by the agent, when a request is decided or when the owner presses
  the button; there is no timer. An approved agreement's end is not in the hold reminder (that builder reads kind `hold`).
- A hold on a product with no stock record is not released by code: it has no units to give back.
- The check of an offer against the buyer's words reads amounts, not meaning: "I paid $80 for mine" contains 80.
  The owner sees every reply before it goes anywhere.
- Someone the owner never ties to a contact and who writes from new addresses gets a new ladder; what stops a row of them
  is the product's cap, counted over everybody, calls included.
- A phone call is judged without regard to what the same person wrote (the call's own counts are unchanged).
- Margins are before returns; what was given back is shown beside them, not subtracted, because the tax inside a refund
  and the fate of the returned unit are the owner's to say.
- A listing's closed vocabulary refuses many true sentences; text written by code from the record always passes.
- `goods_offered` is a new kind of `record_request`; the receptionist's prompt text was not changed.

## Settings, by name (all off or empty by default)

| Name | Where | Meaning |
|---|---|---|
| `resale.listing_channels` | business config | channels and their title and body lengths; none by default |
| `resale.aged_days` | business config | how old is too old; unset is unknown |
| `resale.offer_cap_per_product` (12), `resale.offer_cap_days` (7) | business config | offers on one product before code stops judging |
| `RESALE_DIR` (`var/resale`) | environment | photos, inbox, exports |
| `OWNER_STOCK_DESCRIBER` | environment | `anthropic` lets photos be described, each time with the owner's yes; unset is off |
| `OWNER_STOCK_DESCRIBER_MODEL` (`claude-sonnet-5-5`) | environment | the model asked; needs `ANTHROPIC_API_KEY` |

## Rulings (implementer's, for Bobby to check)

- R1. Owner-only records (`stock_items` and the rest of `src/db/schema_resale.ts`) sit beside `products`. Cost, location and
  provenance are never in `products`, so no receptionist read can reach them. `services/resale`, `adapters/photo_store` and
  `adapters/stock_describer` are owner folders in the import-boundary table.
- R2. `products.quantity_on_hand` is what is for sale (on hand minus held) and `is_active` is false when that is zero, so the
  receptionist's existing reads see available stock only.
- R3. No row is deleted: a photo taken out is marked and its file removed.
- R4. An offer no better than the person's last is answered as the last was and climbs no step.
- R5. "Escalate", "stopped", "disabled" and "reject" are one and the same sentence to the buyer. Whether an offer was below
  the minimum is on the owner's page only; no tool returns it.
- R6. Another currency named in the buyer's words is not judged; the owner answers.
- R7. The owner may agree a price the policy would not (his word, `agreement_propose`); it is still a request he approves.
- R8. A buying counter is the opening share of the maximum, never the maximum; asking prices at or below it are just "within".
- R9. A purchase above the limit is recorded with a flag; the owner is not stopped from buying.
- R10. With tax unknown a sale has no total, no net and no margin; nothing is guessed.
- R11. A sale to a known buyer links his one approved request for that product; with several he must say which; with none a
  fulfilled `order_inquiry` is written, so follow-up 27 and the past-buyer audiences know.
- R12. The review trigger (3, 9, 20, 28) also covers a recorded sale to a known buyer (`also_entities: ["sale"]`), and
  not one with any return. Its switch, template, consent and caps are unchanged.
- R13. Describing photos is effect `network`: the owner is asked each time, with the scripted describer too.
- R14. Resale tools have no optional argument and no union: the provider counts both across a specialist's tools. 19 tools,
  which is one whole specialist; a mixed specialist takes the ones it needs.
- R15. The pages take amounts in whole minor units, as the follow-up page does.
- R16. The inspection item page alone allows `img-src 'self'`; a photo is served with `sandbox` and `nosniff`.

## For the coordinator

- Migration `0012_resale` is generated; regenerate on merge and keep its marked custom block at the end.
- `_journal.json`, `schema.ts`, `retention_coverage` (64 columns), `layout.ts`, `ui_preview.ts`, `app.ts`,
  `tools/owner/index.ts`, `owner/compose.ts` and the boundary tables are touched here and by other lanes.
- `crm_tools.ts` now exports `outside`.

## Log

- Opened; read pricing, negotiation, catalogue, owner tools, admin pages, retention, follow-ups, boundaries.
- Items 1 to 7, owner tools, pages, seeds and retention built; each with its tests first or beside it.
- Every test file named above was run and passed on its own in this worktree. `admin_auth` first failed on its count of
  POST routes (now 7: the resale pages add two) and passes. `client_identifiers` timed out once at 20 s under load and passed
  alone with a longer limit; nothing here touches it. `tsc --noEmit`, `biome check .` and `pnpm -s boundaries` are clean.
