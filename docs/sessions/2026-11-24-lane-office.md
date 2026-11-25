# Lane `office`: the back office (2026-11-24)

Builder session log. Branch `lane/f-office`, worktree `var/wt/f-office`, from `e049ce2`.
Plan: `docs/superpowers/plans/2026-11-24-finish-features.md`. Everything here is simulation:
drafts and local outbox rows; no message, payment or network call leaves the computer.

## Progress
- Schema `src/db/schema_office.ts`, migration `0012_office.sql` (generated; the hand-written
  block at its end holds the append-only payments triggers and the reversal key: keep it).
- Item 1, price book; item 2, estimates: done, tests green.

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
