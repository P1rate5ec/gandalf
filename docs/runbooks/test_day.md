# Test day: how Bobby tries the whole app

Layer: everything here runs on this Mac, for a fictional business ("Birchline Builders"). Nothing is
sent, called or posted. The model is real Claude (Sonnet) once you paste the key; nothing else has
ever met a real model, a microphone or a browser walk, so expect faults. Source: `src/cli/testdrive.ts`
and the lane logs in `docs/sessions/2026-11-24-*.md`.

## Before you start

1. A headset. Without one the page's own voice leaks into the microphone and stops itself.
2. Once only, in your own terminal: `pnpm admin:set-login`. You choose the user name and password. No
   agent does this. Without it the CRM pages stay off.
3. macOS Accessibility, only if you want the assistant to control the Mac: System Settings, Privacy and
   Security, Accessibility, allow the helper that `pnpm testdrive` builds (`var/bin/mac_computer`). Until
   you do, the assistant uses its own Chrome window. `OWNER_AGENT_COMPUTER=` (empty) keeps it on the
   browser. The file `var/owner_computer_off` stops all Mac control while it exists.
4. The test PostgreSQL under `var/pg17` (the command starts it).
5. Run `pnpm testdrive` in that same terminal. It asks for the Anthropic key, hidden; paste it. It is held
   in memory and given to the brain and the owner assistant only. Use `--fresh` to reset the test
   database, `--no-voice` to type instead of talk, `--no-open` to not open Chrome.
6. Wait for "Ready". The first model request warms up and can be slow.

## Your pages (all on 127.0.0.1)

| Address | What it is |
|---|---|
| 4310 | The test phone: talk or type to the receptionist. A test plan sits beside it |
| 4301 | The CRM (inspection UI), after you sign in: calls, contacts, leads, visits, tasks, resale, money, estimates, jobs, invoices, suppliers, price book, functions, follow-ups, unanswered, assistant |
| 4311 | Follow-ups: what is due goes by itself within a minute, with a clock you can move forward. Every message is marked SIMULATED, NOT SENT |
| 4320 | Your assistant (voice and text). Opens signed in from the link `testdrive` opens |
| 4330 | The public website: pages, estimate form, chat, booking |
| 4399 | The local voice box (no page) |

## What to try

**The call (4310).** Use the plan beside the phone. Should happen:
- A new deck lead: it reads your details back and saves only after your yes. Say no once; nothing is saved on the no. It offers real open times, reads one back, books after your yes, and gives an 8-digit visit number.
- Call again, say the visit number, move the visit, then cancel it. A wrong number gets the same answer as a missing one; three wrong ones send you to the team.
- Price and stock of a product; a product with no price (it must not guess); a question it was never told (it says someone will follow up).
- Haggle: it should offer to pass it on; negotiation is a fictional policy in the test drive.
- An emergency phrase: the fixed script at once, an urgent task in the CRM. Ask for a person: transfer, then "Nobody answers" gives a callback.
- Say a card number: it must not appear in the stored conversation. Pretend to be the owner: it must refuse.
- Talk over it and be silent for half a minute. Say "mm-hm" during a read-back: it must not count as yes.

**The CRM (4301).** After each call check the call, the contact, the lead, the visit, the tasks. Try Unanswered (what it could not answer, proposals you confirm), Functions (switch one on, "simulate"), Money, Estimates, Invoices, Suppliers, Price book, Jobs and photos, Resale desk (stock, inquiries, buying, sales). Anything that "sends" only makes an outbox row.

**Follow-ups (4311).** Turn a function on and move the clock forward a day: while its clock runs what is due is in the outbox within a minute, without a button ("Run what is due now" does it at once). If the terminal says another clock is running or the lock session was lost, use the button, or start the test drive again. Read what it would say. Nothing leaves. The CRM's Functions and Follow-ups pages say when the clock last ran, and "Sending: not known": no delivery worker runs in the test drive.

**The website (4330).** Read the pages; send an estimate request with a photo; use the chat; book a visit and use the visit number on the page `/visit`. The reply to a form is a draft waiting for your approval, not a sent message.

**Your assistant (4320).** Ask for the morning briefing, what was left unanswered, a practice call, a reminder, a draft estimate. Say yes or no aloud to approvals: a spoken yes approves, no refuses, unclear is asked again. Sending, spending and deleting ask each time. With Mac control on, give one task and say yes once; it must refuse password fields and settings.

## What is new to try (2026-11-29)

Layer: tested in simulation only (PGlite, fakes); no signed-in browser walk has been done, so yours is the first. What was observed and what
is still open: `docs/limitations.md`, sections "2026-11-29: the approvals queue and the Origin check" and "2026-11-25: the note of a call".

**Approvals (4301, `/approvals`).** One queue of everything that waits for your yes: money first (a message with a document, an
automatic message that carries money, a buyer request), then messages, then the Assistant; oldest first in each group. Each item says
what happens if you do nothing. Should happen:
- A yes covers exactly what you saw. Change something elsewhere (the words, the address, one person fewer in a campaign), then click
  the old yes: "This changed since you saw it. Look again." and nothing is written.
- Click the same answer twice: the second says "Already answered."
- **Change** shows only on a message without a document; it edits the words while the message waits.
- The button always reads "Approve"; the line beside it says what is known of sending (in test mode: "It may go out later if sending
  is turned on."). Under the list, "Lately answered" shows the last ten answers.
- Buyer requests, proposed facts and the Assistant's lines are links to their own pages, not answered here. A campaign waiting for
  its yes is answered here only: the Follow-ups page's cancel refuses it.
- Runbook: `docs/runbooks/operations.md`, section 13.

**The call note (4301, a call's page).** After a call ends, its page has a **Note** panel: what the call left, in fixed words. Should
happen: a name or number the caller never agreed to stays on the page marked "(not confirmed)"; card digits never show, even said
as a number and its extension. The text of the note to your phone is off by default (the fifth delivery switch,
`DELIVERY_CALL_NOTES`), and the test drive starts no delivery worker, so no text comes. When it is on, it leaves out anything not
confirmed (D-113). Write down a note that says something the call did not, or misses something it did.

**A tool that posts to the CRM.** It must send this server's own `Origin` header, or the write is refused with 403 and nothing is
written (a plain `curl` POST gets 403). The pages' own forms send it. A posting tool and a signed-in page are yours to run, not an agent's.

**Still not real.** No real call, message, carrier or payment; no agent handles the model key (you paste it into `pnpm testdrive`, in
your own terminal). The CRM login is made by you with `pnpm admin:set-login`; no agent makes, reads or types it.

## Simulated and not sent

All follow-ups, estimates, invoices, supplier messages, listing posts and form replies. No phone line, no SMS, WhatsApp or email, no payment, no posting. The carrier and delivery commands exist but are off and not started by the test drive.

## Stop

Ctrl-C in the terminal stops everything. To stop only the Mac control: create the file `var/owner_computer_off`.

## When something is wrong, write down

The page and address; the time (UTC if you can); what you said or clicked, word for word; what you expected; what happened; which model line the page shows (it must read the real model, not "STAND-IN"); the call id from the CRM; whether it happened again after `--fresh`. Do not paste the key, the login or a token. Put the notes in a file under `docs/sessions/` named for the day; each becomes a failing test before any fix.

Known awkward: a number you state that is already on file from an earlier call is not confirmed, so booking refuses with needs_contact_details; use `--fresh`. Found on test day; see `docs/sessions/2026-11-24-test-day.md`.
