# 2026-12-19 lane payments: online invoice payment by link

Lane `payments`, branch `lane/payments`. Ranges FL-370..FL-379, D-181..D-182, migration 0031.
Resumed from a previous agent cut off mid-work; its uncommitted work (adapters, migration 0031 and
snapshot, schema, pricing, services, tests) was checked, kept, formatted and committed.

**State: implemented and tested in simulation only.** No real provider, account, key, call or message.

## Checked on resume

- Migration: only `0031_payments.sql` and `meta/0031_snapshot.json` added; the journal gains one entry
  (idx 31, tag `0031_payments`; 0030 belongs to another lane); the snapshot's `prevId` is 0029's id and
  adds exactly the three new tables. `pnpm db:generate` afterwards: "No schema changes".
- The previous agent's 28 tests passed as found.

## Built

- Port, fake, Stripe-Checkout-shaped HTTP adapter and signed-event reader: `src/adapters/payments/`
  (`port.ts`, `fake.ts`, `stripe_checkout.ts`, `stripe_webhook.ts`, `from_settings.ts`).
- Settings, off by default: `src/config/payments_env.ts` (`PAYMENTS_PROVIDER`, `STRIPE_SECRET_KEY`,
  `STRIPE_WEBHOOK_SECRET`, `PAYMENTS_RETURN_URL`; both secrets in `SECRET_KEYS`), wired in
  `src/config/env.ts`.
- Money: `src/domain/pricing/pay_link.ts` (`payLinkAmount`, `judgeOnlinePayment`).
- Data: `src/db/schema_payments.ts`, `payments` method `card_online` / recorder `payment_provider`
  (`schema_office.ts`, `vocabulary.ts`), `payment_provider_events` in the public write list.
- Services: `src/services/payments/` (`pay_links.ts`, `events.ts`, `settle.ts`, `link_rows.ts`);
  `putPayment` in `src/services/office/invoices.ts` is now the one place a payment is put on an invoice.
- Carrier: `POST /payments/events` (`src/http/carrier/app.ts`, wired in `src/cli/carrier_server.ts`).
- Phone API: `pay_link` on invoice detail, `POST /invoices/:id/pay-link`, `.../pay-link/seen`
  (`routes_v2_office.ts`), Today card (`routes_v1.ts`), push kind `payment` (`signals.ts`, settled on
  the beat in `notifier.ts`), port in `PhoneApiDeps`, built in `src/cli/phone_api_server.ts`.
- Owner tool `invoice_pay_link` (`office_job_tools.ts`), `payments` device (`src/owner/compose.ts`,
  `src/owner/types.ts`, `src/tools/owner/types.ts`), desk `pay-links` (`src/owner/ready_made.ts`).
- Phone app: `mobile/src/screens/InvoiceScreen.tsx` (state card, "Send pay link"), client, practice
  computer, types, refusal words.
- Docs: `docs/mobile/api-contract.md` section "payments", `docs/runbooks/payments.md`,
  `docs/limitations.md` (FL-370..FL-379), `knowledge/decisions.md` (D-181, D-182).

## Proof (run alone; the full gate was not run, per the lane rules)

- `npx vitest run tests/unit/payments tests/integration/payments tests/integration/http/carrier/payment_events.test.ts tests/integration/phone_api/pay_links.test.ts tests/unit/db/runtime_role.test.ts tests/unit/owner/push_words_and_clips.test.ts`: 9 files, 76 passed.
- Related existing: `npx vitest run tests/integration/office/invoices.test.ts tests/integration/http/carrier tests/integration/delivery/cli.test.ts tests/integration/phone_api/v2.test.ts tests/unit/config tests/integration/db/runtime_role_check.test.ts`: 24 files, 384 passed.
- `npx vitest run tests/security tests/integration/owner`: all passed but BR-9 and BC-9 (root-only, known).
- `cd mobile && npx tsc --noEmit && npx jest src/__tests__/pay_link.test.tsx src/__tests__/screens_v2.test.tsx src/__tests__/money.test.tsx src/__tests__/a11y.test.tsx src/__tests__/client.test.ts`: 5 suites, 165 passed.
- `pnpm typecheck`, `pnpm boundaries`: clean. `npx biome check` on changed files: clean.

## Left (see docs/limitations.md)

FL-371 adapter never run against the provider; FL-374 declined message leaves the page open until it
lapses; FL-375 carrier needs voice or texts to start; FL-376 no admin-page button; FL-377 refunds not
read; FL-378 events applied only when the owner's side reads; FL-379 separate `pay-links` desk.
Independent review and a security review of the webhook route are still to do (invariant 10).
