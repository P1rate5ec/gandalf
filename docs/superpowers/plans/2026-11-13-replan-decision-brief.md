# Re-plan decision brief — grok's plan weighed against the code and the market

Dated 2026-11-13. Author: the coordinating Claude session. Status: **for Bobby's decision; nothing
is built or changed by this document.** Once a direction is picked it becomes a design doc, then
spec supersessions, then a plan.

Inputs:

- Grok's critique and re-plan brief: `stages/07_review/output/2026-11-13-grok-independent-critique.md`,
  `docs/superpowers/plans/2026-11-13-grok-replan-brief.md`.
- Independent re-derivation of grok's code claims:
  `stages/07_review/output/2026-11-13-grok-claims-rederived.md`.
- Competitor research: `docs/research/reports/AI receptionist competitor landscape 2026.md`, with
  the five note files behind it in `docs/research/research_notes/AI receptionist competitor landscape 2026/`.
- Bobby's instruction of 2026-11-13: this is an LLM-first project; set the rulebook's
  "use a model only where needed" rule aside; the product should handle almost everything an AI
  can do in a business.

How far to trust the research: five researchers, about 115 searches and fetches between them, most
read at search-summary level with few full pages opened. Funding, booking rates and prices are
vendor-reported unless marked. It is good enough to see what the market converged on; it is not
good enough to quote a number to a client.

## 1. Bottom line

1. **Grok is right about what is broken, and its facts hold.** An independent reader confirmed 16
   of its 17 code claims outright and the 17th in substance. One is worse than grok said: a
   confirmed save from a matching caller ID overwrites already-verified contact details, not only
   empty ones (`src/services/contacts.ts` 285-286).
2. **Grok's diagnosis matches what the leading agent companies publish.** Every vendor that
   publishes detail lets the model lead the conversation and uses code to bound what it may *do*.
   None uses a word filter on speech as the main control for money or authority, and one voice
   vendor admits a filter cannot un-say audio that has already started playing. So: do not
   implement the agreed supersession for O-1, O-4 and O-5 (the wider filters).
3. **Grok's remedy goes further than the market and further than an LLM-first product should.**
   Keypad-only confirmation for everything, tool arguments that must literally appear in the
   transcript, and number-by-number equality checks on speech were found in no product and no
   vendor design. They would be novel engineering on the layer that already ate two review rounds,
   and with real speech recognition (vendor-published error on phone numbers and names runs about
   15 to 50 percent) the literal checks would misfire.
4. **The project is aimed at the wrong prize.** The successful products in this niche do not win on
   inbound safety grammar. They win on being live, booking into a real calendar, texting back
   missed calls, and chasing open estimates. None negotiates prices and none takes a card on a
   call. Twenty thousand lines exist here and no real model, real database or real call has run.
5. **My recommendation is option B below:** keep the sound core, replace filters with structure,
   tier controls by harm instead of applying the strictest one everywhere, get one real call
   working, then widen across the business by adding tools in the order the market has proven.

## 2. Grok's plan, item by item

| # | Grok's item | My position | Why |
|---|---|---|---|
| 1 | The model never sees a digit stream; rolling-Luhn fix dropped | **Agree, simplified.** Never take a card by voice at all. Keypad digits never reach the model raw. Long spoken digit runs are masked before the model request is built. The redactor stays as a last line only | No trades product takes cards on a call; the documented pattern elsewhere is a payment link or a carrier side channel the agent cannot hear. One managed platform puts keypad digits into model history and its own community flags that as a compliance problem. The model still has to hear ordinary numbers (addresses, times, quantities, a callback number); it should collect a phone number conversationally and the server normalises and reads it back |
| 2 | The server speaks every number from the tool's `say`; model text with a number is replaced; freeze the phrase lists | **Agree on the principle, change the mechanism.** Prices, slots and read-backs are spoken by code from the tool result (one platform ships exactly this: a tool result carries the exact message to say). Do not blanket-replace any model sentence containing a number. The model simply has no way to author a money figure: money is a typed reference to a tool result. Freeze the phrase lists as a last line and stop maintaining them | "Replace anything with a number" would hit square footage, years, dates and quantities on nearly every construction call. The court ruling on a chatbot's wrong fare (the business owns what its bot says) is the reason this control is worth having at all |
| 2b | Outcome guard: no "you're booked" before the tool result | **Agree.** In a round that calls a tool, hold speech until the tool returns, or speak outcomes from the tool result | One voice vendor names this exact failure and prescribes the same fix. The checker confirmed the code streams text before tools run |
| 3 | Every consequential confirm is keypad 1 or 2; the model may not call `confirm_action` | **Disagree as a universal rule; agree on the bug fixes.** Tier by harm (section 4). Booking an estimate visit: spoken yes after a read-back, plus a text recap. Changing or cancelling an existing record, or anything about price: step-up or owner approval. Fix the fail-open default, confirm the proposal the caller heard, fix `/spoken`, make confirm and commit one transaction | Keypad-only confirmation was found nowhere. Market practice is an owner setting per job type for "may book, may reschedule, may cancel", with everything else turned into a task or a transfer. A wrong estimate visit is cheap and reversible; a cancelled job is not. Uniform strictness makes the common call worse without protecting the rare dangerous one any better |
| 4 | Caller ID is a hint, not an identity | **Agree fully.** Public calls never stamp a field verified, never overwrite, never cancel or reschedule on caller ID alone; they open an owner task. Fix the lock-out and the overwrite | Every source treats caller ID and carrier attestation as a risk signal only. A later text-message code to the number on file can relax this |
| 5 | Tool arguments must be grounded in the caller's words | **Agree on the risk, change the mechanism.** Do not string-match against the transcript. The server extracts the caller's offer into a session value and `evaluate_offer` uses that value, not the model's number. Conditions come from a fixed list and go to the owner. Free text (purpose, details, address) is length-capped, cleaned, and treated downstream as quoted data, never as instructions. Move stored-injection (T-17) into Phase 1 | Literal grounding was found nowhere; the published equivalent is "actions take parameters from validated session variables, not conversation text". The one attack class with several real, disclosed cases is a payload planted in a lead or form field that later attacks the staff-side assistant. That is exactly `create_lead.details` read by the future owner assistant |
| 6 | One vertical slice with real audio and a real model before more safety work | **Agree. This is the most important item.** | It is the only thing that can invalidate the layer two review rounds were spent on. Needs Bobby's gates: a model key, then a test number |
| 7 | Uncontested fixes (O-3, O-6, O-7, O-8, missing rows in the findings table) | **Agree.** Small, cheap, do them | Nothing disputes them |
| 8 | Defer negotiation, the inspection UI and retention until a real call has completed | **Partly.** Stop reviewing the negotiation engine and leave it disabled; no competitor negotiates by AI, so it is a differentiator to earn later, most naturally on the resale side. Do not polish the inspection UI, but it is the seed of the owner's approvals screen | Bobby wants more breadth, grok wants less. Sequencing reconciles them; cutting does not |
| 9 | Keep scripted fixtures; add five where the model misbehaves with legal tools; real-Postgres concurrency test | **Agree, and add the missing layer:** simulated callers played by a model, scored by a second model, with hard rules still checked by code | Scripted tests prove the server around a model. The published recipe at the leading companies is simulated callers plus a judge plus deterministic checks, and red-team cases kept as regression tests |

One place the research did **not** support my own first view: I expected to reopen the decision
against speech-to-speech voice. A leading agent company reportedly keeps the speech-to-text, model,
text-to-speech chain as its production default because speech-to-speech still hallucinates too
much. ADR 0001 stands as written, with speech-to-speech kept as the reference in the bake-off.

## 3. What the successful competitors do

Full detail and sources are in the research report. The points that change this plan:

- **Table stakes:** answer every call, say it is an AI, book into the owner's real calendar,
  owner-defined urgent keywords, transfer or text the owner, transcripts, forward from the existing
  number. The whole of this is sold for roughly $29 to $449 a month.
- **Autonomy is an owner setting, per job type:** may book, may reschedule, may cancel. When the
  AI may not, the call becomes a task, a message or a transfer.
- **Prices on the phone:** owner-configured fees or approved ranges; final quotes go to a human.
  No public material anywhere mentions discount negotiation.
- **Payments:** none of the trades products takes a card on the call.
- **Where they differentiate, and where the money went:** outbound follow-up on open estimates,
  instant response to new leads, missed-call text-back, booking onto the dispatch board. The
  follow-up specialist was acquired for a reported $270M to $300M; the largest inbound player
  raised at a reported $1B valuation. All vendor- or press-reported.
- **Order they add capability in:** phone, then follow-up, then scheduling, then back office.
- **Owner side:** incumbents keep the owner inside a logged-in app. Draft-then-approve is the norm
  for anything that sends or costs money. No product was found where the owner phones or texts an
  agent that then acts, and none documents how such a channel would be authenticated. The new
  pattern in 2026 is a connector that lets the owner's own assistant read and update the business.
- **Owners' own limits:** surveys show owners delegate writing, marketing and bookkeeping and keep
  finances and customer trust; in one survey about one in seven would let an agent spend up to a
  preset limit.
- **Resale:** marketplaces auto-draft listings from photos and auto-answer availability questions;
  crosslisting tools send rule-based offers. No tool was found that negotiates or auto-accepts on
  its own.
- **Gaps in the market:** no construction-specific entrant and no product that handles both
  service calls and product or resale calls. That gap is the honest case for building this.
- **What has actually gone wrong in the world:** a business held to its bot's wrong statement;
  outbound dialling abused for toll fraud; lawsuits over transcribing a call before telling the
  caller; payloads in lead fields attacking the staff-side assistant. Not found: any incident of
  appointment tampering by spoofed caller ID against a small business, or of card data leaking
  through a voice agent's transcript.

## 4. What "LLM-first" should mean here

My proposal, for Bobby to correct:

**The model leads every conversation and decides what to do next. The product grows by giving it
more tools and more knowledge, not by scripting flows. Code keeps exactly three things: the facts,
the authority, and the record.**

- *Facts:* prices, stock, hours and availability come from data. The model phrases them; it cannot
  author them. (This keeps invariants 2 and 4. It is also what every successful product does.)
- *Authority:* every tool has a harm tier, and the tier decides what it takes to commit.
- *Record:* what was said, what was done, on whose approval.

What goes: policing the model's wording as the primary control (R-11 and its supersessions, the
rolling card window). What changes: invariant 3 stops being "read-back and confirmation for every
consequential detail" and becomes the tier table.

| Tier | Examples | What it takes | Owner setting |
|---|---|---|---|
| 0 Read | hours, services, stock, slot search | nothing | on or off per topic |
| 1 Capture | lead, callback request, message for the owner | nothing on the call; text recap to the caller | always on |
| 2 Reversible commit | book an estimate visit, hold a product | spoken yes after a read-back spoken by code; text confirmation | off, draft for owner, or act and notify, per job type |
| 3 Change to an existing record | cancel, reschedule, change contact details | step-up (code texted to the number on file, or keypad) or an owner task; owner task is the default | off by default |
| 4 Money and price | agree a price, discount, deposit, refund, payment | owner approval, always; a payment is a link, never a card read aloud | never autonomous |

Honest note on tier 3: the texted-code step-up is my inference from how identity is proven
elsewhere. No vendor documents it for a voice agent, so it is new engineering to be tested, and the
owner task stays the default until it is. Tiers 0, 1, 2 and 4 match what shipping products do.

The same ladder (off, draft for approval, act and notify) then applies to every later capability:
follow-up texts, quotes, invoices, listings. It is one mechanism instead of one safety module per
feature, which is what makes "almost everything" affordable.

## 5. Three ways to go

**A. Harden, then widen (grok's plan as written).** Fix the receptionist's safety structurally with
keypad confirms and literal grounding, run the vertical slice, resume the phases afterwards.
Trade-off: the smallest change to the plan and the strictest inbound call, but it spends the next
stretch on controls no competitor ships, makes every booking a keypad exercise, and reaches breadth
last.

**B. LLM-first kernel, widen by tools (my pick).** Keep the domain, services, database and audit
code. Replace the filters with structural speech and the tier table. Go live on the low tiers
quickly, then add capability in the market's proven order:

1. *Truth pass.* A real model against the existing fixtures plus simulated callers; the
   uncontested fixes; the structural changes written as spec supersessions first. Needs a model key.
2. *Live receptionist.* A test number, the voice bake-off, then real calls on tiers 0 to 2:
   answer, capture, emergency, transfer, book estimate visits, text recap, missed-call text-back.
   Rolled out test number first, then after-hours or overflow, then all calls.
3. *Owner app and approvals inbox.* A signed-in web app where the owner talks to a private agent,
   sees the day, and approves or declines drafts. Lead text reaches that agent as quoted data only.
   A connector so the owner's own assistant can read the business. Owner voice comes after, once
   there is a sound way to prove it is him.
4. *Follow-up engine.* Instant lead response, estimate chasing, reminders, review requests,
   invoice reminders: drafted, approved, sent, each with its own ladder setting. Texts before
   calls. Outbound dialling and transfers get a destination allowlist, international calling off,
   and spend caps from day one, because that is where real money has been lost.
5. *Resale desk.* Stock from photos, listing drafts, buyer message replies, offers judged by the
   pricing policy that already exists, always as a proposal to the owner. Marketplace rules limit
   automation (one large marketplace banned third-party autonomous agents in February 2026), so
   this starts as drafts the owner posts, not a bot acting on the marketplaces.
6. *Back office and website.* Quote and invoice drafts, supplier messages, reporting, web chat.

Trade-off: reuses most of what exists and matches how the winners are built, but it rewrites the
confirmation and speech layer once more and drops work already done on the filters.

**C. Buy the commodity, build the difference.** Put a subscription receptionist (or a
field-service package with its own AI receptionist and connector) on the phone for tens to a few
hundred dollars a month, and build only what nobody sells: the owner's assistant, the resale desk,
and the glue. Trade-off: the client gets a working phone line in days and the cost is small, but
almost none of the existing code is used, the public and owner separation becomes the vendor's
promise, the product cannot do service and resale calls in one place, and nothing reusable is built
for a second business.

Why B: if this is meant to become something Bobby can run for more than one business, the kernel is
the asset and C builds none of it. If it is only ever for this one client and speed matters most, C
is the rational choice and I would say so. A is B with stricter controls than the evidence supports.

## 6. What Bobby needs to decide

1. Which direction: A, B or C. This is the only decision that blocks the re-plan.
2. Whether the tier table in section 4 is right, especially tier 2 (a spoken yes is enough to book
   an estimate visit) and tier 3 (owner task by default).
3. Whether "LLM-first" means what section 4 says: the model leads, but does not compute prices or
   hold authority.
4. Gates, when the time comes and not before: a model key (cost), a test number and voice
   accounts, a text-message provider, and the client's jurisdiction (Q-18), which decides the
   recording and transcription notice.

## 7. What is not known

- No independent data on how often AI receptionists lose leads, double-book or falsely confirm.
- No named production phone agent discloses its model, and no case study exists of a small trades
  business with a custom-built agent.
- Confirmation rules for sends in the big field-service assistants are undocumented, not absent.
- Coverage of the "AI employee" products, Canadian sources and several named vendors was thin.
- Everything about this product on a real call (latency, recognition of names and numbers, whether
  callers accept it) is unmeasured.
