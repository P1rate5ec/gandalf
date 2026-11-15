# What a construction company's voice receptionist needs to handle

Dated 2026-11-13. Author: coordinating session, at Bobby's request ("it needs to be able to
negotiate with customers and talk to suppliers and think of all the things that a construction
company would need"). Status: **a proposal and a meeting agenda, not a spec.** The specifics are
settled when Bobby meets the client; nothing here is a client fact (invariant 2). It feeds the K2
design. The tiers are those of `2026-11-13-llm-first-kernel-design.md` section 5.2.

How to read "When": **K2** = live with the receptionist. **K2 as a message** = in K2 the agent
takes it properly and hands it to the owner, because the records it would need (jobs, orders,
invoices) only exist from phase 3 or later. **Later** names the phase that makes it self-serve.

## 1. People who want work done

| Caller wants | What the agent does | Authority | When |
|---|---|---|---|
| A quote for a renovation, build, repair or addition | Finds out what, where, when, how big, residential or commercial, whether drawings or photos exist; captures contact details; books an estimate visit or passes a request | Capture; booking tier 2 | K2 |
| To know if you do that kind of job, in their area | Answers from the configured service list and area; says it doesn't know otherwise and promises a follow-up | Read | K2 |
| A rough price ("what does a deck cost?") | States only configured starting prices or ranges, with "confirmed in writing after a visit"; never invents one | Read | K2, once the client supplies ranges |
| An emergency (flood, storm damage, something unsafe) | Speaks the emergency script, raises an urgent task, alerts the owner, offers a person | Code, not the model | K2 |
| To send photos, plans or an address pin | Texts a link or number to send them to and attaches them to the lead | Capture | K2 with messaging |
| To check you are licensed, insured, bonded; references | Answers from configured facts; sends the certificate by text or email if the client allows | Read | K2 |
| Financing, deposits, payment terms | Answers from configured policy; never takes a card; payment is a link | Read; money tier 4 | K2 as policy answers; payment links later |

## 2. Existing customers

| Caller wants | What the agent does | Authority | When |
|---|---|---|---|
| "When is the crew coming?" / job status | Takes the question and gets it to the owner now; later answers from the job schedule after proving who is asking | Tier 3 (discloses a record) | K2 as a message; self-serve with step-up after phase 3 |
| To move or cancel a visit | Request to the owner; later done on the call after a texted code | Tier 3 | K2 as a request; step-up in K2 |
| A change to the job (extra work, different material) | Captures the change in detail as a change request for the owner to price | Capture; price tier 4 | K2 as a message |
| To report a problem, defect or warranty claim | Captures what, where, since when, photos; flags urgency; never admits fault or promises a remedy | Capture | K2 |
| An invoice copy, a receipt, what they owe | Takes the request; later sends the document after proving who is asking | Tier 3 | K2 as a message; later phase 6 |
| To complain | Listens, records it accurately, offers a person, raises a high-priority task | Capture, transfer | K2 |
| To let the crew in (gate code, key, pets, parking) | Records the access note against the job and alerts the owner | Capture | K2 as a message |

## 3. People buying or selling products (the resale side)

| Caller wants | What the agent does | Authority | When |
|---|---|---|---|
| "Do you have it, how much, what condition?" | Answers from the catalogue: stock, price, fees, tax | Read | K2, once the catalogue is loaded |
| To make an offer or haggle | **Negotiates inside the owner-approved policy:** counters from list toward the target, gives concessions only in approved ranges (quantity, bundle, timing, condition), never goes below the minimum or reveals it, escalates what it cannot accept. An accepted offer is "agreed, subject to the owner's confirmation" | Tier 4: owner confirms | **K2 (D-017)** |
| To hold an item, arrange pickup or delivery | Hold request to the owner; pickup or delivery slot from configured rules | Capture; booking tier 2 | K2 |
| To sell or offer goods to the business | Captures what, condition, quantity, asking price, photos by text; later judges the asking price against the owner's buying limits | Capture; buying is tier 4 | K2 as a message; negotiation on the buying side in phase 5 |
| Returns, refunds, faults | Captures the request; answers from configured policy; never grants a refund | Tier 4 | K2 as a message |

## 4. Suppliers and deliveries

| Caller wants | What the agent does | Authority | When |
|---|---|---|---|
| To confirm or change a delivery (time, site, who receives) | Records it against the job or order, reads it back, alerts the owner at once; never accepts a changed price or quantity | Capture | K2 as a message; matched to orders after phase 3 |
| To report a backorder, substitution or price change | Records it exactly, flags the affected job, alerts the owner; agrees to nothing | Capture; any acceptance tier 4 | K2 |
| To quote on something the owner asked about | Takes the figures and terms as the supplier states them, marked as the supplier's words | Capture | K2 |
| Accounts: an unpaid invoice, a statement, credit terms | Takes the message for the owner; confirms no payment detail by phone | Capture | K2 |
| A sales pitch | Takes a short message or asks for it by email, per the owner's preference; does not book the owner's time unless he allows it | Capture | K2 |

## 5. Subcontractors, trades and site people

| Caller wants | What the agent does | Authority | When |
|---|---|---|---|
| A subcontractor about a job: availability, access, delays, a problem on site | Records it against the job, flags urgency, alerts the owner; later answers schedule questions for known subcontractors after proving who is calling | Capture; schedule disclosure tier 3 | K2 as a message |
| A subcontractor asking about payment | Takes the message; discloses nothing | Capture | K2 |
| Someone looking for work | Captures trade, experience, tickets, area, contact; files it as an applicant | Capture | K2 |
| An inspector, the municipality, a utility locate | Records the appointment or instruction exactly, reads it back, alerts the owner at once | Capture | K2 |
| An architect, engineer, designer, property manager, insurance adjuster, realtor | Identifies the project and the question, takes it accurately, routes it; books a call with the owner if he allows | Capture; booking tier 2 | K2 |
| A neighbour of a job site (noise, parking, damage) | Records it calmly and exactly, raises a high-priority task, never admits fault | Capture | K2 |

## 6. Everyone else

| Caller | What the agent does | When |
|---|---|---|
| Robocalls, scams, cold marketing | Ends the call politely and quickly; no task unless the owner wants a log | K2 |
| Wrong numbers | Says so and closes | K2 |
| Someone asking for a named person | Transfers if a target is configured and the hours allow; otherwise takes a message | K2 |
| Someone who wants a human, is upset, or is confused | Transfers, or promises a callback and raises the task | K2 |
| A caller who does not speak English | Offers a callback in their language as a task, until other languages are added | K2; more languages later |

## 7. Calls the agent places itself

Not in K2. These belong to the follow-up phase (phase 4), start as texts before calls, and need
the owner's approval per kind of call, a list of numbers it may dial, and spend caps.

- To customers: confirm tomorrow's visit, chase an open estimate, ask for a review, remind about
  an unpaid invoice.
- To suppliers: ask for stock, price and lead time on a list of materials; confirm a delivery
  window; chase a late order. The agent gathers and reports; it does not place or accept an order.
- To subcontractors: confirm they are on for a date; pass on a schedule change.

Added 2026-11-14 (D-029): the full list of follow-up, review, referral, reactivation and status
functions, each placed in a phase, is in
`docs/superpowers/plans/2026-11-14-automation-functions-plan.md`. It widens phase 4 into three
steps (transactional, relationship, campaigns).

## 8. What it will not do, whatever the caller says

Take a card number; state a price that is not in the data; agree a price, discount, refund or
change order on its own; admit fault or liability; give safety or building-code advice; tell one
caller about another's job, address or account; change a booking or a record on caller ID alone;
pretend to be a person.

## 9. To settle when Bobby meets the client

The existing register (`docs/decisions/open_questions.md`, Q-01 to Q-23) still applies. Added by
this catalogue:

1. Which kinds of caller matter most to him, and which calls he most hates missing.
2. The services, the area and any starting prices or ranges he is willing to have said aloud.
3. Appointment types (estimate visit, pickup, delivery, a call with him) and which the agent may
   book by itself.
4. The pricing policy for products: list price, the target, the lowest he would take, what earns
   a concession, and when he wants to be asked. Whether a deal at or above his target may close on
   the call or always waits for him.
5. Who his regular suppliers and subcontractors are, and what the agent may tell them.
6. How he wants to be alerted (text, call, the owner agent) and for what, at what hours.
7. What a caller may be told about an existing job, and how they prove who they are.
8. Whether the business buys goods offered by callers, and his limits.
9. Whether the agent may place calls or send texts on his behalf, to whom, and when.
10. Which documents may be sent on request (insurance certificate, quote copy, invoice).
