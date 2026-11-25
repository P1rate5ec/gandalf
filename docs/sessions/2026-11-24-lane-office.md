# Lane `office`: the back office (2026-11-24)

Builder session log. Branch `lane/f-office`, worktree `var/wt/f-office`, from `e049ce2`.
Plan: `docs/superpowers/plans/2026-11-24-finish-features.md`. Everything here is simulation:
drafts and local outbox rows; no message, payment or network call leaves the computer.

## Progress
- Schema `src/db/schema_office.ts`, migration `0012_office.sql` (generated; the hand-written
  block at its end holds the append-only payments triggers and the reversal key: keep it).
- Item 1, price book; item 2, estimates: done, tests green (`7710ecd`).
- Item 3, change orders; item 4, deposits, invoices, payments, and invoice reminders in the
  follow-up engine: done, tests green (`c7bb65c`).
- Item 5, supplier desk; item 6, photo log: done, tests green.
- Item 7, money view; fictional test-drive data; retention of the office.

## Rulings made
1. A form on the signed-in inspection pages is the owner's own word. An agent has to quote the
   owner: the excerpt must stand word for word in a request of the same conversation or in an
   answer to a question, and must hold the amount (and the markup percent). It is a wording
   filter; the owner's yes to the exact total is the second guard.
2. Drafting is free; every act that counts is gated, with the number, version and total in the
   approved bytes. A changed document refuses the old yes.
3. The price book, estimates and invoices use the business's one configured currency
   (`locale.currency`). Without it nothing can be priced.
4. A sent estimate needs a lead or a product request, so that `quote_sent` has a place. A lead
   that lacks its place or timing refuses the sending (the lead machine's own guard).
5. The outbox row of a document is `approved` (the owner said yes to it) and stays unsent.
6. Taking back an approved or sent estimate (a new version) is gated; changing a draft is not.
7. No automatic expiry: past its last day an estimate is neither sent nor accepted, the list
   says so, and the owner marks it expired or makes a new version.
8. A deposit is an amount or percentage the owner named; its tax status is `included` (or
   `unknown`), and it is taken off the final invoice (`credited_minor`). Whether tax is due on
   a deposit when it is received is a question for the owner and an accountant.
9. An agreed estimate or change order is copied into an invoice with its own tax, never priced
   again; documents of two currencies or tax statuses do not go on one invoice.
10. A payment is the owner's record of money that came in: cash, cheque, e-transfer, bank
   transfer, other. There is no card method and no card field. A wrong one is taken back by a
   reversal row; the table is append-only (database triggers).
11. A voided invoice frees its change orders. A deposit counted in a live final invoice cannot
   be voided first.
12. Invoice reminders: `EXTRA_ITEMS` is now in the decision engine's trigger index under its
   own switch, with no function number. The issued invoice's id stands where an offer policy's
   version stands, so a payment, a dispute or a void after the owner's yes stops the send. The
   registry says `partly_built`: the scenario `auto_x_invoice_reminder_no_payment` is not built.
   The engine's two old tests that held the trigger unknown were changed on purpose.
13. What a supplier said is stored as their words. An agent may only quote a captured call or
   the owner; an amount has to be in the words. A backorder, a substitution or a price change
   raises a task that holds links and no words (so an erase has nothing to miss there).
   Agreeing changes the record only: never the price book, an estimate or an invoice.
14. A supplier call is linked by the code of the task `record_request` made; matching by the
   caller's number is a hint shown to the owner, not an identity.
15. Photos: bytes decide the type (JPEG, PNG, WebP), 8 MB at most, random names, folder 0700,
   files 0600, no link followed, hash checked on every read. They go up on the inspection page
   only; only that page's CSP allows images. Location data inside a photo is not stripped.
16. A file of a removed photo goes at once from the page, and with the confirmed
   `contact:delete` / `retention:purge` after an erase (or an agent's removal).
17. The money view counts fictional rows and says so. Days late are whole 24-hour days past
   the end of the due day.
