# Runbook: online invoice payment by link (Bobby only)

Lane payments, 2026-12-19, D-181 and D-182. **State: implemented and tested in simulation only.** The
provider adapter has never been run against the real provider (FL-371). Every step below is yours:
no agent creates the account, chooses or reads a key, sets the webhook, or turns this on.

## What it does

- From an issued invoice (phone: invoice, "Send pay link"; or the owner's assistant, tool
  `invoice_pay_link`, after your yes), the computer asks the payment provider for a hosted checkout
  page for exactly what is still owed. The amount is decided in `src/domain/pricing/`, in cents.
- The message carrying the page's address waits in Approve. Nothing goes to the customer until you
  approve it and delivery is on (`docs/runbooks/carrier.md`).
- The customer types the card on the provider's page. No card detail ever reaches Gandalf.
- The provider tells `pnpm carrier` when the page is paid or lapses (a signed event). The carrier line
  only writes the event down, once per event id. The owner's side (`pnpm phone:api`, the admin pages)
  applies it: a payment of method `card_online` on the invoice, exactly like one you record by hand,
  and a card on Today plus a push "A payment came in online."
- A payment that does not match (another amount or currency, the invoice paid another way or voided
  meanwhile) is **not** put on the invoice. The invoice shows "Paid online, not recorded"; decide at
  the provider (a refund is yours, there).

## What you do, once

1. **Account.** Open the business's own account at the provider (Stripe). Start in **test mode**.
2. **Key.** Create a restricted key that can only write Checkout Sessions (or use the test secret key
   while trying it). Never paste it into a chat or a file in git.
3. **Return page.** Pick an https page of the business's own where the customer lands after paying
   (for example the website's thank-you page).
4. **Webhook.** In the provider's dashboard add an endpoint at
   `<CARRIER_PUBLIC_URL>/payments/events` with these events only:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.expired`. Copy its signing secret (`whsec_...`).
5. **Environment** (the computer's `.env`, never git):

   | Variable | Who reads it | Value |
   |---|---|---|
   | `PAYMENTS_PROVIDER` | phone API, owner assistant, carrier | `stripe` (default `off`) |
   | `STRIPE_SECRET_KEY` | phone API, owner assistant | `sk_test_...`, `rk_test_...` (live later) |
   | `PAYMENTS_RETURN_URL` | phone API, owner assistant | your https return page |
   | `STRIPE_WEBHOOK_SECRET` | carrier | the endpoint's `whsec_...` |

   The phone API refuses to start if `PAYMENTS_PROVIDER=stripe` lacks the key or the return page, or a
   value is malformed (names only are printed, never a value). Both secrets are redacted in logs.
6. **Carrier.** The events arrive at `pnpm carrier`, which today needs voice or texts on and its
   Twilio settings to start (FL-375), and `DATABASE_URL` (the shared database, not the embedded one).
7. Restart `pnpm phone:api` and `pnpm carrier`. The phone API's start line says `pay links stripe`.

## Trying it (test mode)

1. Issue an invoice to a test customer whose number or email is yours. "Send pay link", approve the
   message, and let delivery send it (allow-list only you).
2. Pay with the provider's test card on its page. Within a beat the invoice shows "Paid online" and a
   `card_online` payment; Today shows the card.
3. Write down what you saw in `docs/limitations.md` before calling anything "working".

## Turning it off

Set `PAYMENTS_PROVIDER=off` (or remove it) and restart. No new page can be made; the carrier answers
404 at `/payments/events`. Pages already sent lapse by themselves within 23 hours; events that arrive
after that are refused and not recorded, so check the provider for any late payment.

## Never

- A card number in a message, a note or the assistant: the message itself tells the customer so.
- A live key before a test-mode run is written down.
- Turning on negotiation or discounts through this: the amount is always what is still owed.
