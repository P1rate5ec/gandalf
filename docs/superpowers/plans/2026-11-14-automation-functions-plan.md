# The 30 automation functions: where each lands in the plan

Dated 2026-11-14. Author: coordinating session, on Bobby's instruction in chat ("add all the
functions from these pictures to the implementation plan we need"; D-029).

**Checkable source (added 2026-11-15, council D-050):** the 30 functions as typed data, with a
test that counts them, are `src/domain/automations/registry.ts` (`tests/unit/automations/`); the
engine and job-record spec is `docs/superpowers/specs/2026-11-15-follow-up-engine-and-job-record.md`.

**Status: planned, not specified.** This document places every function in a phase, names what it
is built from and what it waits for. It is not a spec: each family below gets its own spec and
file-level plan (stages 02 and 03) when its phase starts, as the kernel design requires for every
phase after K2 (`docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md`, section 6).
Nothing here is switched on by being listed. Every function ships **off** and is turned on per
deployment by an owner setting.

**Source.** Five screenshots Bobby shared in the session: slides 2 to 6 of a seven-slide public
post listing 30 automations for small businesses, grouped by trade (clinics and home services,
gyms, law firms, salons, contractors). Slides 1 and 7 were not shared. The list is a source of
ideas, not of facts: no claim it makes about results is repeated here.

**How the list was read.** This product serves one business per deployment, and the first is a
construction company that also resells products. Functions 26 to 30 are written for contractors
and apply as they stand. The other 25 are written for other trades; each is kept and restated as
the function it becomes for this business. Where a function has no honest equivalent, that is
said in its row and the nearest one is offered **for Bobby to confirm**, not assumed.

## 1. What already exists or is already planned

The 30 functions reduce to seven families. Much of the first two is the product already.

| Family | Functions | State |
|---|---|---|
| A. Answering the phone | 6, 10, 16, 17, 19, 21, 30 | The kernel built in K1 (lead capture, qualification, booking behind a read-back, the emergency screen). Live answering is K2 |
| B. Missed-call text-back | 1, 26 | Already in the K2 roadmap; the booking link is new |
| C. Appointment lifecycle | 2, 13, 22, 24 | Reminders are in phase 4; no-show handling and the rebooking reminder are new |
| D. Lead and estimate follow-up | 4, 8, 12, 27 | "Instant lead response" and "estimate chasing" are in phase 4; the day 2, 5, 10 cadence is new |
| E. Reviews and referrals | 3, 9, 15, 20, 28 | Review requests are in phase 4; referral requests are new |
| F. Reactivation and announcements | 5, 7, 11, 23, 25, 29 | **New.** Marketing messages; not in any phase until now |
| G. Status updates and saves | 14, 18 | **New.** Proactive job status; the cancellation save |

So the change to the roadmap is this: **phase 4 (the follow-up engine) grows from five functions
to a three-step phase**, and K2 gains the booking link as an option on the text-back.

- **4a, transactional** (about something the customer already asked for): reminders, no-show
  follow-up, estimate and quote follow-up, review requests, job status updates, the cancellation
  save. Also **invoice reminders**, which the design lists for phase 4 (design section 6) and this
  plan had not placed (added 2026-11-15): not one of the 30; no payment is taken by voice or text;
  it waits for invoice records. In the registry it is `EXTRA_ITEMS`, counted apart from the 30.
- **4b, relationship** (one customer, after a finished job): referral requests, the rebooking
  reminder.
- **4c, campaigns** (many past customers at once): reactivation, seasonal and pre-season outreach,
  new-service announcements, offers.

4c is last on purpose. A campaign is a marketing message and needs a different consent basis from
a transactional one (Q-18, Q-21, and Q-38 below). It is also the only family where one mistake
reaches hundreds of people.

## 2. Every function, placed

Tiers are the kernel's harm tiers (design section 5.2): 0 read, 1 capture, 2 confirmed on the
call, 3 change to an existing record, 4 money and price (owner approval, always).

### A. Answering the phone

| # | As listed | What it is here | Phase | Built from | Waits for |
|---|---|---|---|---|---|
| 6 | After-hours AI voice receptionist | The receptionist answering outside configured hours | K2, rollout step 2 (after-hours or overflow) | The kernel; hours from `config/business/` | Voice transport and bake-off (ADR 0001); a test number; hours (Q-04); forwarding (Q-13, Q-14) |
| 21 | AI receptionist for after-hours booking | The same call, ending in a booked or requested visit | K2 | `book_appointment` behind the read-back; appointment types `draft` or `act` (K1 wave 3) | Appointment types and which may be booked without him (Q-26) |
| 30 | AI receptionist for on-site workers | The receptionist answering when the owner and crew are on a site and cannot pick up (overflow, busy and no-answer forwarding) | K2, rollout step 2 | The kernel; conditional forwarding on the existing number | The carrier's forwarding options (Q-13) |
| 16 | New inquiry instant response | An inbound call is answered at once (K2). A written inquiry (text, web form, email) gets an immediate written reply and a task | K2 for calls; 4a for texts; phase 6 for the web form and chat | The kernel over a text transport; `create_lead` | A messaging provider; the website (phase 6) |
| 19 | Client intake qualification | Finding out what, where, when, how big, residential or commercial; a lead is qualified from what is stored | **Built** (K1), corrected 2026-11-14 (D-026) | `create_lead`, `src/domain/lead/qualify.ts` | Services and service area from the client (Q-02, Q-03) |
| 17 | Consultation booking system | Booking an estimate visit or a call with the owner | K1 wave 3 (types), K2 (live) | `book_appointment`, the scheduling rules, the double-booking constraint (proved on PostgreSQL 2026-11-14) | Q-26; calendar in use (Q-15) |
| 10 | Emergency call routing and prioritization | Emergency words are caught by code before anything else; the script is spoken, an urgent task raised; in K2 the owner is alerted and the call can be transferred | Screen and urgent task **built** (K1); alert and transfer in K2 | `src/domain/safety/emergency_*`; the urgent task; transfer | The urgent policy (Q-06); a transfer target (Q-12); how he wants to be alerted (Q-29) |

### B. Missed-call text-back

| # | As listed | What it is here | Phase | Built from | Waits for |
|---|---|---|---|---|---|
| 1 | Missed call text-back | A call that was not answered, or that dropped before a need was captured, gets one text inviting a reply or a call back; the reply opens a text conversation with the same kernel | K2 (already in the roadmap) | The messaging adapter (`src/adapters/messaging`, a stand-in today); call caps; the text transport | A messaging provider; consent wording (Q-21); permission to text (Q-32) |
| 26 | Missed call text-back with booking link | The same text carrying a link to book. Until a booking page exists, the text invites a reply and the conversation books by text | K2 without the link; the link in phase 6 | As above, plus a booking page | A booking page (Q-40); the website phase |

### C. Appointment lifecycle

| # | As listed | What it is here | Phase | Built from | Waits for |
|---|---|---|---|---|---|
| 2 | Appointment reminder + no-show rebook | A reminder before a booked visit (confirm, move or cancel by reply); after a missed visit, one message offering to rebook | 4a | Appointments and their `no_show` status (exists in the schema); the follow-up engine (section 3) | Reminder timing and who marks a no-show (Q-36) |
| 13 | Class booking reminders | There are no classes. Kept as: a reminder for **every** configured appointment type (estimate visit, pickup, delivery slot, a call with the owner), not only the estimate | 4a, same build as 2 | As 2 | Q-26, Q-36 |
| 24 | No-show follow-up and rebooking | The second half of 2, as its own switch | 4a | As 2 | Q-36 |
| 22 | Rebooking reminder (4-6 weeks after last visit) | There is no routine repeat visit in construction. Nearest equivalent, **for Bobby to confirm**: a check-in a configurable time after a finished job (a warranty check, seasonal maintenance, a second phase the customer mentioned) | 4b | Job records (phase 3); the follow-up engine | Whether the client wants it, and the interval per service (Q-41) |

### D. Lead and estimate follow-up

| # | As listed | What it is here | Phase | Built from | Waits for |
|---|---|---|---|---|---|
| 4 | New patient lead follow-up | A new lead who has not booked or been reached gets a follow-up, then a task for the owner | 4a | Leads and their statuses (exist); the follow-up engine | Cadence and wording (Q-37) |
| 8 | Estimate follow-up at day 2, 5, 10 | After an estimate is sent, a message on day 2, day 5 and day 10. It stops at the first reply, booking, decline or opt-out, and the owner sees the outcome | 4a | The lead status `quoted` (exists); the follow-up engine | The cadence as listed, off until he approves it (Q-37); quotes recorded in the system (phase 3 or 6) |
| 27 | Quote follow-up sequence | The same sequence for a product quote on the resale side | 4a, same build as 8 | Product requests and quotes (exist) | Q-37 |
| 12 | Free trial to paid member follow-up | There is no trial. Nearest equivalent, **for Bobby to confirm**: following up a customer who got a quote, or put a hold on a product, and has not gone ahead. That is 8 and 27 | 4a, no separate build | As 8 and 27 | His confirmation that nothing else was meant |

### E. Reviews and referrals

| # | As listed | What it is here | Phase | Built from | Waits for |
|---|---|---|---|---|---|
| 3 | Post-visit review request | One function: after a job is marked complete, one message asking for a review, with the link from configuration | 4a | Job completion (phase 3); the follow-up engine | The review link and platform (Q-35) |
| 9 | Google review automation | The same function with Google as the configured platform | 4a, same build | As 3 | Q-35 |
| 20 | Post-case review request | The same function ("case" is "job") | 4a, same build | As 3 | Q-35 |
| 28 | Job completion review request | The same function, as listed | 4a | As 3 | Q-35 |
| 15 | Referral request automation | After a completed job, one message asking whether they know someone who needs work done. A reward, if any, is the owner's and comes from configuration | 4b | Job completion; the follow-up engine | Whether he wants it, and any reward (Q-39) |

Rule for the spec, to be checked against the review platform's own policy before any build: the
request goes to every customer whose job completed, never only to those expected to be pleased,
and nothing is offered in exchange for a review.

### F. Reactivation and announcements (campaigns)

| # | As listed | What it is here | Phase | Built from | Waits for |
|---|---|---|---|---|---|
| 5 | Reactivation for patients who haven't visited in 6+ months | Past customers with no job or contact for a configurable time (six months as listed) get one message | 4c | Contacts and job history; the campaign rules (section 3) | Marketing consent and the list (Q-38) |
| 11 | Inactive member re-engagement (30, 60, 90 days) | There are no members. Kept as: the same reactivation with a configurable set of thresholds; on the resale side, buyers who have not bought for that long | 4c, same build as 5 | As 5 | Q-38; whether 30, 60 and 90 days suit a construction customer at all (Q-41) |
| 7 | Seasonal reactivation (pre-summer, pre-winter) | A message to past customers before a season, about the work that season brings (decks and exteriors before summer; roofs, insulation and winterising before winter) | 4c | As 5; the services from configuration | Q-38; which seasons and services (Q-02) |
| 29 | Pre-season outreach to past customers | The same function, as listed for contractors | 4c, same build as 7 | As 7 | Q-38 |
| 25 | New service announcement to past clients | A one-off message to past customers when the owner adds a service or, on the resale side, a product line | 4c | As 5 | Q-38; the owner writes or approves each announcement |
| 23 | Birthday and loyalty offers | The product does not collect birthdays and should not start without a reason. Nearest equivalent, **for Bobby to confirm**: a repeat-customer offer, or a message on the anniversary of a finished job. Any offer is a price and is the owner's | 4c | As 5; the pricing policy for any offer | Whether he wants offers at all, and their terms (Q-39) |

### G. Status updates and saves

| # | As listed | What it is here | Phase | Built from | Waits for |
|---|---|---|---|---|---|
| 18 | Case status update automation | Proactive job updates to the customer: the crew's arrival, a milestone reached, a delay. Sent only to the contact on the job | 4a, after phase 3 | Job records and schedule (phase 3); the follow-up engine | What a customer may be told about a job (Q-30) |
| 14 | Cancellation save agent | There are no memberships. Kept as: when a caller cancels a visit or backs out of a job or an order, the agent offers to move it first, records the reason, and alerts the owner. It never offers a discount or a concession by itself | K2 on the call (as a request to the owner); 4a for the follow-up | The tier 3 owner task (K1 wave 3); the reschedule path | Whether he wants the offer to move made before the cancellation is taken (Q-41) |

## 3. What all of it is built on: the follow-up engine

Families C to G share one engine. It gets one spec, written before 4a starts. The rules it must
meet are known now, because they come from the invariants in `CLAUDE.md`, not from any one
function.

1. **Off until switched on.** One owner setting per function, default off. An unset or unreadable
   setting means off (invariant 7).
2. **Code decides who, when and whether; the model does not.** The audience of every message is
   computed from the database by deterministic code: the trigger, the wait, the quiet hours in the
   business timezone, the stop conditions. A model may draft wording for the owner to approve; it
   never chooses a recipient or a time.
3. **Facts come from data** (invariant 2). A message states a time, a price, a link or a name only
   from configuration or the database. A function whose fact is missing does not send.
4. **Consent and opt-out are recorded, and checked on every send.** A transactional message goes
   only to a customer about their own appointment, quote or job. A marketing message (family F,
   and the offer in 15 and 23) goes only to a contact with recorded consent of the kind the
   client's jurisdiction requires. A stop word from the recipient ends everything to that number,
   at once and for good, and is stored. No consent record means no send.
5. **Nothing leaves without an approval the owner gave** (invariants 7 and 8). Transactional
   functions run on an approved template and an approved cadence. Every campaign in 4c is previewed
   to the owner with its audience count, its text and its cost, and sends only on his approval of
   that run.
6. **Money stays where it is decided** (invariant 4). Any offer, discount, reward or deposit named
   in a message is tier 4: it comes from an owner-approved policy version or it is not sent.
7. **Exactly once.** Each send has an idempotency key (function, recipient, trigger). The schedule
   lives in a database table with claim, lease, retry count and a dead-letter state, never in a
   file or in memory. A crash or a re-run sends nothing twice.
8. **Bounded.** Per-function and per-day send caps and a spend cap, an allowlist of destinations
   for anything that is not a customer's own number, and a stop when a provider fails. The call
   caps of K1 are the model.
9. **Texts before calls.** Every function starts as a text. An outbound call placed by the agent
   is a later, separate decision (Q-22, Q-32).
10. **A reply comes back to the same kernel.** A customer who answers a follow-up is talking to the
    receptionist over text, with the same tools, tiers and read-backs as on a call.
11. **Everything is on the record.** Each send, skip, stop and failure is an audit event saying
    which function, which approval and which consent record allowed it. No message text or
    personal data goes to the logs.
12. **Testable without sending.** A dry run lists what would be sent to whom and why. The
    simulator covers every function before a provider is attached.

## 4. Order of work

Nothing below starts before the kernel is sound. That is the current work: wave 2 is being closed
and the findings of the 2026-11-14 reviews fixed.

| Order | Work | Functions it delivers | Gate |
|---|---|---|---|
| 1 | K1: close wave 2; waves 3 to 5; acceptance | 19 (done), 17 (types), 10 (screen, done) | Kernel acceptance; one real-model evaluation (needs a model key) |
| 2 | K2: live receptionist, then messaging | 6, 21, 30, 16 (calls), 10 (alert and transfer), 1, 26 (without the link), 14 (on the call) | Voice and messaging accounts, a test number, Q-04, Q-13, Q-18, Q-21, Q-26 |
| 3 | Phase 3: owner agent and approvals inbox; job records | Nothing by itself; 3, 18, 22 and every approval in phase 4 depend on it | His accounts and logins (invariants 8 and 12) |
| 4 | Phase 4, the engine (section 3) | None by itself | Its own spec, plan and review |
| 5 | Phase 4a, transactional | 2, 13, 24, 4, 8, 27, 12, 16 (texts), 3, 9, 20, 28, 18, 14 (follow-up); invoice reminders (not one of the 30) | Q-35, Q-36, Q-37 |
| 6 | Phase 4b, relationship | 15, 22 | Q-39, Q-41 |
| 7 | Phase 4c, campaigns | 5, 11, 7, 29, 25, 23 | Q-38, Q-39; counsel's word on marketing consent in the client's jurisdiction |
| 8 | Phase 6: website | 26 (the link), 16 (web form and chat) | Q-40 |

Phase 5 (the resale desk) is unchanged and sits where the design puts it; functions 27, 11 and 25
reach the resale side through it.

## 5. Count

All 30 are placed. Eighteen distinct builds serve them, because several are one function under
different trade names: 3, 9, 20 and 28 are one; 2, 13 and 24 are one; 8, 27 and 12 are one; 5 and
11 are one; 7 and 29 are one; 1 and 26 are one text with an optional link; 6, 21 and 30 are one
receptionist in three situations. (Corrected 2026-11-15: this sentence said "nineteen"; the seven
groups above cover 19 functions and leave 11 single ones, so 7 + 11 = 18. The count is computed by
`tests/unit/automations/registry.test.ts`, which also checks this sentence.) Three have no honest equivalent for this business as listed and
carry a nearest equivalent for Bobby to confirm (12, 22, 23). Three more are kept in a changed
form because the thing they name does not exist here (11 has no members, 13 no classes, 14 no
memberships).

## 6. New questions (added to `docs/decisions/open_questions.md`)

Q-34 to Q-41, each with a safe default of "off" or "not sent". They are for Bobby and, where they
are business facts, for the client.
