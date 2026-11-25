# Lane `resale` (2026-11-24)

Plan: `docs/superpowers/plans/2026-11-24-finish-features.md`. Branch `lane/f-resale`, base `e049ce2`.
Everything here is implemented and tested in simulation (PGlite, local fakes). Nothing is published, sent or bought.

## Log

- Opened. Reading done: pricing, negotiation, catalogue, owner tools, admin pages, retention, follow-ups, boundaries.

## Rulings

- R1. Owner-only records (`stock_items` and the rest of `src/db/schema_resale.ts`) sit beside `products`. Cost, location and
  provenance are never in `products`, so no receptionist read can reach them. `services/resale`, `adapters/photo_store` and
  `adapters/stock_describer` are owner folders in the import-boundary table.
- R2. `products.quantity_on_hand` is what is for sale (on hand minus held) and `is_active` is false when that is zero, so the
  receptionist's existing reads see available stock only.
