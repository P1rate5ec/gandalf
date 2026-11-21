# The all-round capability map: what an AI system can usefully do for a construction-and-resale business, laid over this plan

Dated 2026-11-21. Research only: nothing here is a decision, a spec or a client fact. All web
sources were read on 2026-11-21 with generic search terms; nothing identifying the project, the
client or the owner was sent to any outside service.

**How to read the evidence tags.** `[P]` primary (the publisher's own page, fetched today).
`[S]` second-hand (a search summary, a vendor or law-firm write-up, or a secondary site quoting a
study). `[NV]` not verified today (background knowledge or a claim I could not check). Most
numbers about contractors come from software vendors' surveys of their own customers; they show
direction, not size.

**What was audited.** `CONTEXT.md` (phases), the 30-function plan
(`docs/superpowers/plans/2026-11-14-automation-functions-plan.md`), the registry
(`src/domain/automations/registry.ts`, 30 functions, 19 builds including invoice reminders), the
receptionist catalogue, the kernel design section 6, the follow-up engine and job-record spec, the
owner tool server spec, the open-questions register (Q-01 to Q-50) and the council's direction of
2026-11-15.

---

## 0. The short version

1. **The plan is a very good receptionist plus a marketing-automation list written for
   appointment businesses.** Of the 30 functions, 7 are the receptionist, 4 are one review request,
   6 are campaigns, and none touches the four places a small contractor actually loses money:
   slow estimates, unpaid change orders, slow collection, and material prices. The catalogue
   (2026-11-13) sees most of these as *calls to take a message about*; nothing in a phase turns
   them into work the system does.
2. **Every outbound function hangs on records the owner must keep current by hand** (job created,
   quote sent, job complete, no-show), each as an approval in a console. For a non-technical owner
   on a building site that is the most likely way phase 4 stays dark. The missing piece is not
   another function; it is a daily voice debrief and a morning briefing that keep the records true
   as a side effect.
3. **If the client is in the Caribbean, the text channel is WhatsApp, not SMS.** The largest
   programmable-messaging vendor's own country pages say two-way SMS is not supported in Jamaica
   or Trinidad and Tobago `[P]`. The word "WhatsApp" does not occur anywhere in this repository.
   The engine's consent, STOP, sender-registration and cadence rules were written for North
   American SMS and need a second reading against WhatsApp's template and 24-hour-window rules
   before K2 messaging is designed.
4. **Connect to the money systems; do not build them.** Invoice records, payments, bookkeeping,
   e-signature and calendars have mature systems of record with APIs and, in 2026, vendor-run MCP
   servers. The plan's "invoice records" and "quote and invoice drafts" (phases 4a and 6) should
   be adapters onto whatever the client's accountant already uses.
5. **The commodity half of the 30 is now a cheap add-on inside field-service suites** (AI
   receptionist, missed-call text-back, quote follow-up, review requests) `[S]`. What is worth
   years of maintenance here is what those suites do not do: the authority design, a resale desk
   with policy-bound negotiation, an owner agent, and a fit to a market the suites do not serve.

---

## 1. The evidence base (numbers used below)

| # | Claim | Figure | Source and quality |
|---|---|---|---|
| E1 | Share of business calls that go unanswered | 28% (call-tracking vendor average); 44% (another vendor, 2026, 70M calls); the widely repeated 62% traces to a January 2016 sample of 85 businesses | `[S]` all three. No contractor-specific study found. Treat "roughly a quarter to a half" as the honest range |
| E2 | Speed of response to an inquiry | Oldroyd, McElheran, Elkington, "The Short Life of Online Sales Leads", HBR 2011: firms replying within an hour were about 7 times as likely to qualify the lead as those replying an hour later; 23% of audited firms never replied | Citation `[P]` (university archive); the figures `[S]`, repeated consistently by secondary sources. 2011, web leads, not contractors |
| E3 | Consumers and reviews | 97% read reviews of local businesses; 71% use Google for it; use of AI tools for local recommendations rose from 6% (2025) to 45% (2026); recency matters (74% care only about the last three months; 47% avoid a business with fewer than 20 reviews) | BrightLocal Local Consumer Review Survey 2026, 1,002 US adults, Feb 2026. First three `[S]` from the publisher's page via search; last two `[S]` from a secondary summary |
| E4 | Where remodelers' work comes from | 37% of leads from client referrals and 37% from existing and returning clients (attributed to a US home-builders' association; undated) | `[S]`, undated. Direction is consistent across sources: most work is referral and repeat |
| E5 | Slow payment in construction | Subcontractors report 56 days average wait after a pay application (survey of 800+); 96 days by another vendor's measure; a 125-firm survey estimates slow payment as a 14% hidden cost | `[S]`, US, mostly commercial subcontracting. Not small residential |
| E6 | Small-business receivables | US small firms with outstanding invoices are owed about US$17,500 on average (survey of 2,487, Jan 2025); average 27.9 days to be paid, 7.8 days late (accounting vendor data, Q4 2025) | `[S]` vendor research |
| E7 | Online payment on the invoice | "Up to 2x" and "up to 4x" faster (two accounting vendors' marketing); 7 days against 18 (a lender's internal data); about 15% more invoices paid within 30 days (one report) | `[S]`, all vendor. Direction consistent, size unknown |
| E8 | Change orders | 97% of trade contractors start some change-order work before approval; 83% of specialty contractors report cash-flow harm from change orders not fully paid; only 1 in 3 say their process works | Dodge/Clearstory 2026 `[S]`. Larger firms; no small-contractor figure found |
| E9 | AI use among contractors | 48% of 248 home-service pros "actively use" AI; 25% of 1,000 residential contractors; 12% have it embedded in a process. Top uses: communication, quoting, marketing | Three vendor surveys, 2026 `[S]`. The 25% and 12% are the sober ones |
| E10 | Callers and AI | 61% to 85% prefer a human across four surveys; 87% say a company using generative AI must offer access to a person (Gartner, Aug 2026, n=3,566); 59% accept an AI call if they can escalate | `[S]`. One vendor survey (n=107) found 61% would rather book a home service through a voice agent than wait for a callback |
| E11 | AI take-off and estimating | A June 2026 peer-reviewed case study found AI take-off faster but needing estimator oversight on complex elements; a vendor reports 81.6% on its own 15-plan residential benchmark; **no independent accuracy data exists for estimates from photos** | `[S]`; the gap is itself the finding |
| E12 | AI bookkeeping | Receipt extraction claimed at 95 to 99% by vendors; one hands-on tester measured about 80%; categorisation 85 to 95% claimed, unmeasured | `[S]`, no independent study found |
| E13 | Field-service suites' own AI | One suite sells an AI receptionist add-on (reported at US$29 to US$99 a month, 30 to 100 conversations); another bundles AI chat on every plan and prices voice on request | `[S]`, sources disagree on price |
| E14 | SMS in the Caribbean | Jamaica: two-way SMS not supported, no number portability, no domestic long code, alphanumeric sender (one-way) supported. Trinidad and Tobago: two-way not supported; one operator overwrites sender IDs | Twilio country guidelines `[P]`, fetched today. Other vendors not checked |
| E15 | WhatsApp platform rules | General-purpose AI assistants barred from the business platform since 15 Jan 2026; a business's own customer-service AI is not the target `[S]`; service messages only inside a 24-hour window after the customer writes; per-message charging for service messages resumes 1 Oct 2026 | Meta developer pricing page `[P]` for the window and dates; the "own customers still allowed" reading is from third-party guides `[S]` and must be checked against the terms |
| E16 | Review rules | The US consumer-review rule bars conditioning an incentive on a positive review and suppressing negative ones; warning letters went out Dec 2025; replies posted through the Google profile API are moderated since April 2026 | Law-firm summaries `[S]`; Google change log `[S]` |

---

## 2. Coverage table

Columns: what AI does reliably today and at what autonomy (**A** acts alone inside rules,
**D** drafts for approval, **H** only helps a human); where the plan has it; and the verdict.
"Buy" names a category of existing tool to connect to, never a product recommendation.

### 2.1 Demand

| Item | AI today, autonomy | In the plan | Build or buy | Verdict |
|---|---|---|---|---|
| Answer the phone, after hours and overflow | Reliable for capture, FAQs from configured facts, booking; weakest on accents, noise, digits, and callers who want a person (E10). **A** for capture, **D** above | Functions 6, 21, 30, 19, 17, 10; K1/K2 | Built here; suites sell it as an add-on (E13) | **Planned, core.** Keep. Transfer to a human belongs in the first live slice, not later (E10) |
| Missed-call text-back | Trivial and effective; the value is E1 times E2. **A** | 1, 26; K2 | Built here | **Planned.** In the Caribbean it is a WhatsApp template or a one-way SMS, not a two-way SMS (E14) |
| Two-way text conversations (SMS) | Reliable. **A** for capture | K2 "text-message provider" | Messaging provider behind the adapter | **Planned, but assumes SMS.** See 2.8 and section 6 |
| WhatsApp text, voice notes, photos, location pins, documents | Text reliable; voice-note transcription is ordinary ASR (accent risk); image understanding good for "what is this, roughly how big", not for measuring. **A** capture | Nowhere. `outbound_messages.channel` is `sms` or `email` | WhatsApp Business Platform through a provider, behind `src/adapters/messaging` | **Missing. Rank 1** |
| Facebook and Instagram direct messages | Same kernel over Meta's messaging APIs. **A** capture | Nowhere | Meta APIs | **Missing. Rank 9** |
| Marketplace buyer messages | No general API for an individual seller's Marketplace chats `[S]`; partner-only listing APIs. **H** (drafts the owner pastes) or routed to WhatsApp by a line in the listing | Phase 5 "buyer replies in writing" (no channel named) | Not buyable | **Planned in name; the channel is unsolved.** Design phase 5 around "message us on WhatsApp" in every listing |
| Email inquiries | Triage and draft replies are reliable. **D**, or **A** for a first acknowledgement | 16 names email for the first reply only | Mail API (the owner's existing mailbox) | **Partly planned.** Rank 9 with the unified inbox |
| Web form | Trivial | 16; phase 6 | Any form to a webhook | Planned; too late in phase 6. A one-page form is a K2-sized job |
| Web chat | Works, but on a site with little traffic nobody uses it | 16; phase 6 | — | **Planned, low value.** Replace with a click-to-WhatsApp button |
| Walk-ins and jobs agreed on site, logged later | Voice note from the owner becomes a lead or job. **D** | Nowhere | Built on the owner agent | **Missing.** Part of rank 3 |
| Lead capture and qualification | Built and proven in simulation | 19 (built), 4 | — | Planned, core |
| Speed-to-lead on every channel | **A** | 16 (split over three phases; the council gave it one owner) | — | Planned |
| Rough prices from configured ranges | Reliable if and only if the range is data | Catalogue section 1; Q-25 | — | Planned |
| Pre-visit brief from the call, the photos and the address | Vision plus summary, reliable as a brief, not as a measurement (E11). **A** (it is a read) | Photos are *captured* (catalogue section 1); nobody reads them | Built on the owner agent | **Missing.** Part of rank 2 |
| Estimate and proposal drafting from a price book | Assembly from the owner's own line items and rates is reliable; inventing quantities from photos is not (E11). **D**, always | Phase 6 "quote and invoice drafts", one line; `record_quote_sent` records that a quote left, nothing writes one | Estimating lives in field-service and estimating tools; if the client has one, connect | **Missing in substance. Rank 2**, and far too late in phase 6 |
| Material take-off from plans | Faster with oversight on drawings; unproven for small residential work (E11). **H** | Nowhere | Buy (take-off tools) if ever | **Do not build.** Not for a small contractor |
| Estimate follow-up | **A** on an approved cadence | 8, 27, 12 | — | Planned; one of the three highest-value functions |
| Proposal acceptance and e-signature | A link the customer opens, reads and accepts, with an audit record. Reliable | Nowhere | Buy (e-signature) or a simple recorded acceptance; legal weight is the jurisdiction's | **Missing.** Part of rank 2 |
| Deposit request with a payment link | Reliable; never by voice | Catalogue: "payment links later"; Q-17 | Buy (payment gateway links) | **Missing. Rank 5** |

### 2.2 Delivery

| Item | AI today, autonomy | In the plan | Build or buy | Verdict |
|---|---|---|---|---|
| Booking estimate visits, pickups, deliveries | Reliable behind the read-back | 17, 21; K1 wave 3, K2 | Calendar behind the adapter (Q-15) | Planned |
| Reminders and no-show rebook | **A** | 2, 13, 24 | — | Planned |
| Crew and subcontractor scheduling | Optimisation is not the problem at this size; telling people and getting a yes is. **D** for the plan, **A** for the day-before confirmation | Catalogue section 7 lists "confirm they are on for a date" as a possible call; in no phase, not in the registry | Field-service suite if the client has one | **Missing. Rank 14** |
| Job record | — | Specified (phase 3 recommended, undecided in `CONTEXT.md`) | — | Planned. Decide the phase; everything waits on it |
| Daily log, site photos, voice notes into the job | Transcription plus filing is reliable; the photo log is the proof in every later dispute. **A** filing, **D** anything sent | `job_events` deferred; no photo or note intake from the owner side | Photo-documentation apps exist (buy if the crew already uses one) | **Missing. Rank 6** |
| Change orders | Capturing the request, drafting the priced change from the price book, getting written acceptance before work starts. **D** (money) | Catalogue section 2: the customer's request is captured for the owner to price. No document, no acceptance, no link to the invoice | Field-service suite, or built on the estimate build | **Missing. Rank 6** (E8) |
| Subcontractor messages | Capture is planned; outbound is not | Catalogue sections 5 and 7 | — | Partly planned |
| Supplier quotes, stock and lead time; purchase list from an estimate | Sending the same request to several suppliers and tabulating the answers is reliable. **D** to send, **H** to choose; never accepts a price | Catalogue section 7 (as calls, "later"); phase 6 "supplier messages" | — | **Planned as a sentence, in no build. Rank 7** |
| Material price checks and a living price book | Reliable as a table the owner corrects; web prices are sparse in small markets `[NV]` | Nowhere | — | **Missing.** Part of rank 7 |
| Delivery confirmations and chasing | Inbound capture planned; outbound chase is a templated message. **A** on an allowlist | Catalogue sections 4 and 7 | — | Partly planned |
| Permits and inspections | Deadline tracking and document checklists: reliable. Filing with an authority: no. **H** | Inspector calls captured (catalogue section 5) | — | **Missing as tracking.** Part of rank 11 |
| Safety | Toolbox-talk text and checklists are easy; judging a site from photos is not safe to rely on. **H** | The receptionist refuses safety advice (catalogue section 8); correct | — | **Leave out**, beyond renewal reminders |
| Weather | Forecast-triggered proposals to move outdoor work and tell customers. **D** | Nowhere | Weather API | **Missing. Rank 13** |
| Customer status updates | **A** on owner-recorded events | 18 | — | Planned; depends on events nobody records yet (rank 3, rank 6) |
| Punch list and completion sign-off | A checklist from the debrief; customer acceptance by link. **D** | "Mark complete" is an owner approval; no punch list | — | **Missing.** Part of rank 6 |
| Warranty and defects | Capture planned; check-in planned | Catalogue section 2; 22 | — | Planned |

### 2.3 Money

| Item | AI today, autonomy | In the plan | Build or buy | Verdict |
|---|---|---|---|---|
| Invoices | Drafting from the accepted estimate plus accepted change orders: reliable. **D** | Phase 6 drafts; phase 4a "waits for invoice records" | **Buy: accounting is the system of record** | **Planned as a build; should be a connector. Rank 4** |
| Payment reminders | **A** on an approved sequence | Extra item `invoice_reminders`, tier 4, **each send approved** | Accounting suites send reminders themselves (E7) | Planned. The per-send approval will make it unused; see 4.2 |
| Payment links, deposits, receipts | Reliable | Not built ("payments stay human", Q-17) | Buy (gateway) | **Missing. Rank 5** |
| Job costing | Light version (receipts and hours against a job, margin at the end): workable. Full costing: buy. **H** | Nowhere | Accounting or field-service suite | **Missing. Rank 12**, light version only |
| Receipt capture | Photo to amount, supplier, job: good with review (E12). **D** | Nowhere | Accounting suites include it | Part of rank 12; prefer the accounting tool's own |
| Bookkeeping hand-off | A monthly pack for the accountant. **D** | Nowhere | Accounting | Comes free with rank 4 |
| Payroll hours | Crew check-in by message, a weekly sheet. **H**; never pays | Nowhere | Time-tracking tools | Part of rank 14; low priority |
| Tax documents and filing dates | Reminders only. **H** | Nowhere | Accountant | Part of rank 11 |
| Cash-flow view | "Who owes us, what is due, what is booked": reliable as a read over the accounting data. **A** (read) | Phase 6 "reporting", one word | Read through the connector | **Missing. Rank 12** |

### 2.4 Resale

| Item | AI today, autonomy | In the plan | Build or buy | Verdict |
|---|---|---|---|---|
| Stock from photos | Listing drafts from photos are proven at scale but misidentify items; a person reviews (competitor report in `docs/research/reports/`). **D** | Phase 5 | — | Planned |
| Pricing | Comparables in a small island market are thin `[NV]`; the owner's policy is the authority. **D** | Pricing policy and negotiation engine (K1, K2; D-017) | — | Planned, strong |
| Listings across marketplaces | No general listing API for individual Marketplace sellers `[S]`; cross-posting tools carry account risk. **D** (text and photos ready to post), or the owner agent's browser at the owner's risk | Phase 5 "listing drafts" | — | Planned as drafts; correct. Do not promise auto-posting |
| Buyer conversations and negotiation | Text negotiation inside a policy is the right place for it: buyers haggle in messages. **A** to counter, owner confirms | K2 (voice first, D-017) | — | Planned. Recommend text before voice; see 4.3 |
| Holds, pickup, delivery | **A** capture, owner approves | Catalogue section 3; 12 (hold lapse) | — | Planned |
| "Tell me when you get one" (wanted list) | Match new stock to recorded requests and message the asker. **A** on a service basis, since they asked | Nowhere (product-inquiry leads exist; nothing matches them to new stock) | — | **Missing; cheap; better than function 11.** See 4.1 |
| Sourcing and the buying side | Judging an offered lot against buying limits. **D** | Phase 5 | — | Planned |
| Returns and faults | Capture; policy answers | Catalogue section 3 | — | Planned |

### 2.5 Reputation and growth

| Item | AI today, autonomy | In the plan | Build or buy | Verdict |
|---|---|---|---|---|
| Review requests | **A**, to every completed job (E16) | 3, 9, 20, 28 (one build, four switches) | — | Planned; one switch is enough |
| Review monitoring and replies | Drafting replies is reliable; the platform moderates API replies (E16). **D** | Nowhere | Profile API (access by request) | **Missing. Rank 10** |
| Local search profile (hours, services, photos, posts) | Keeping it in step with `config/business/` is mechanical. **D** | Nowhere | Profile API | **Missing. Rank 10** (E3: AI recommendations now draw on it) |
| Referrals | **A** ask; a reward is money | 15 | — | Planned; fold into the post-job check-in |
| Reactivation, seasonal, announcements | **D** per run | 5, 11, 7, 29, 25, 23 | Any broadcast tool | Planned, last, and over-represented. See section 4 |
| Social content from job photos | Before-and-after posts and captions: reliable as drafts. **D**; needs the customer's permission for their property | Nowhere | — | **Missing. Rank 15** |
| Website | A small static site generated from the business facts and the photo log | Phase 6 | Buy (site builder) or generate | Planned; do not build a CMS |
| Ads | Drafting is easy; spend is money and a new risk class | Nowhere | Agency or platform tools | **Leave out** until the owner asks |

### 2.6 The owner's own load

| Item | AI today, autonomy | In the plan | Build or buy | Verdict |
|---|---|---|---|---|
| Approvals inbox | — | Specified (2026-11-16) | — | Planned, strong; watch the approval count (4.2) |
| Morning briefing | Reliable as a read over the system's own data | Nowhere explicit; `list_inbox` is the raw material | — | **Missing. Rank 3** |
| End-of-day voice debrief that updates records | Transcribe, extract proposed updates, present them as one batch of approvals. **D** | Nowhere | — | **Missing. Rank 3** |
| Inbox triage and drafted replies | Reliable. **D** | Phase 3 in spirit ("handles the online side") | Mail connector | Partly planned; rank 9 |
| Calendar | Reliable | Adapter seam (Q-15) | Calendar connector | Planned |
| Documents (certificates, quotes on request) | Sending a stored document to a proven requester | Catalogue section 1; Q-33 | File store | Planned |
| Reports | Weekly "what the system did and what it earned" | E-17 outcome measures; phase 6 "reporting" | — | Partly planned; fold into the briefing |
| Compliance, licence, insurance, vehicle and tax-date reminders | Trivial and valuable; a missed insurance renewal is an existential risk for a contractor. **A** (reminders to the owner only) | Nowhere | — | **Missing. Rank 11** |
| Hiring | Applicant capture | Catalogue section 5 | — | Planned; enough |
| Training material | Turning the owner's voice notes into "how we do it" pages | Nowhere | — | **Leave for later**; it falls out of rank 8 |

### 2.7 Operating the AI system itself

| Item | In the plan | Verdict |
|---|---|---|
| Onboarding the business's facts | Council step 10 (an interviewing agent that fills `config/business/`) | Planned |
| Learning what it could not answer | Nowhere | **Missing. Rank 8** |
| Monitoring, per-call score, kill switch | Council step 9 | Planned |
| Cost caps | Call caps built; send and spend caps specified | Planned |
| Backups and a restore drill | Council "nobody had planned" list | Named, in no step. Give it an owner before the first real customer |
| Human hand-off | Transfer target Q-12; callback fallback built | Planned; move transfer into the first live slice |
| Audit | Append-only audit built | Planned, strong |
| Surge handling (a storm, a viral listing) | A-01 assumes tens of calls a day | **Missing.** Part of rank 13 |

### 2.8 What the table says in one paragraph

The receptionist, the authority design and the follow-up engine are well covered. The owner's
side is specified as tools and approvals but not as a working day. The middle of the business
(estimate, change, collect, buy materials) is covered only as messages taken. The channel plan
assumes SMS. The systems the business already keeps its money in are not connected.

---

## 3. The fifteen most valuable missing capabilities, ranked

Risk classes: **M** money, **PD** personal data, **X** external messages, **S** safety.

### 1. WhatsApp as a first-class channel (text, voice notes, photos, pins, documents)
- **Why.** Where WhatsApp is how customers, suppliers and crews already talk, a receptionist that
  only handles calls and SMS is absent from most of the conversation. In at least two Caribbean
  markets the mainstream route for two-way SMS does not exist (E14). Voice notes and photos are
  how a homeowner describes a job.
- **Smallest first version.** A WhatsApp adapter beside the SMS one; inbound text and media to the
  same kernel; the missed-call text-back as an approved template; voice notes transcribed and
  treated as caller text; a location pin stored as the job site.
- **Phase.** K2, as the text transport. Decide before the engine's queue and sender task is built.
- **Risk.** X, PD. **Depends on.** The client's region and existing WhatsApp number (Q-18, Q-13);
  the owner creating the business account and passing platform verification; template approval;
  a reading of E-13, E-14, E-16 and E-19 against the 24-hour window and paid templates (E15).

### 2. Estimate and proposal drafting from the owner's voice, the photos and a price book, with acceptance by link
- **Why.** Speed of the written estimate is the contractor's version of speed-to-lead, and it is
  the top stated use of AI among contractors after communication (E9). Function 8 chases an
  estimate; nothing helps write it, so the chase starts days late.
- **Smallest first version.** A price book in `config/business/` (line items, units, rates, in
  minor units); after a site visit the owner dictates the scope; the system assembles a draft
  from price-book lines only, flags anything it has no rate for, and produces a document; the
  owner approves; the customer gets a link to read and accept; acceptance writes the quote-sent
  and accepted events the engine already wants. No quantity is taken from a photo (E11).
- **Phase.** 3, with the owner agent, not 6. **Risk.** M, X. **Depends on.** The job record and
  `record_quote_sent`; the pricing module (invariant 4); a price book from the client; the legal
  weight of an electronic acceptance in the jurisdiction.

### 3. The owner's working day: a morning briefing and an end-of-day voice debrief
- **Why.** Twelve functions wait on `mark_job_complete`, and more on quote-sent, no-show and job
  events; each is a console approval today. The debrief turns two minutes of talking into a batch
  of proposed updates approved at once. The briefing (today's visits, quotes waiting, money owed,
  deliveries due, what the receptionist took overnight) is the product the owner experiences.
- **Smallest first version.** Briefing: a fixed read-only summary sent each morning to the
  owner's proven channel. Debrief: a voice note in, proposed record changes out, each an approval
  under the existing rules, presented as one list.
- **Phase.** 3, as the first use of the tool server. **Risk.** PD. **Depends on.** The owner tool
  server and approvals inbox; an owner channel that proves identity (design section 6); OW-01
  stays intact, so batch approval happens in the console or an equivalent verified surface, not
  over the agent.

### 4. Connectors to the systems of record: accounting, calendar, contacts, mail, files
- **Why.** Invoices, payments and the customer list already live somewhere. A second copy here is
  a reconciliation job for life. See section 5.
- **Smallest first version.** Read-only accounting connector: customers, invoices, balances. Then
  invoice drafts written *into* the accounting system for the owner to send from there.
- **Phase.** 3 (read), 4a (drafts). **Risk.** M, PD. **Depends on.** What the client uses (Q-15,
  Q-16, Q-17); credentials only the owner creates (invariant 12); adapters (invariant 5).

### 5. Payment links, deposit requests and receipts
- **Why.** The surest way to shorten collection is to make paying one tap (E7), and a deposit
  taken at acceptance is the difference between a booked job and a hopeful one.
- **Smallest first version.** On an accepted proposal or a sent invoice, the owner approves a
  link created through the gateway; the payment webhook marks it paid, stops reminders and sends
  a receipt. No card detail ever passes through the model or a transcript (invariant 6).
- **Phase.** 4a, with invoice reminders. **Risk.** M. **Depends on.** A gateway that serves the
  client's country (section 6); rank 4; counsel on deposits.

### 6. Job documentation and change orders: photo log, notes, written change approval, punch list
- **Why.** Work started on an unapproved change is the classic unpaid work (E8). A dated photo
  log is the cheapest insurance a contractor can hold.
- **Smallest first version.** Photos and voice notes sent by the owner or a named crew member are
  filed to the job as `job_events`. A change request becomes a one-line priced draft from the
  price book; the customer accepts by link before work starts; the accepted change is added to
  the invoice draft. A punch list is a checklist closed at completion.
- **Phase.** 3 for the log; 4a for change orders. **Risk.** M, PD. **Depends on.** Ranks 2 and 3;
  `job_events` (deferred today).

### 7. The supplier desk: requests for prices, stock and lead time; purchase list; delivery chasing
- **Why.** Materials are the largest cost line and prices move. For a business that also resells,
  buying well is half the margin. The catalogue already takes suppliers' calls; nothing asks them.
- **Smallest first version.** From an accepted estimate, a materials list; one templated message
  to an allowlisted set of suppliers; replies tabulated for the owner; the chosen prices update
  the price book. The system never accepts a price or places an order.
- **Phase.** 4a (it uses the engine's allowlist and queue). **Risk.** M, X. **Depends on.** Rank
  2's price book; Q-28; the outbound allowlist (E-08).

### 8. Harvesting the questions it could not answer
- **Why.** Invariant 2 makes "I do not know, someone will follow up" the right answer on day one
  and the wrong answer on day ninety. Every unknown is a proposed fact; answered once, it is
  never asked again. This is how the system becomes the employee who knows the business.
- **Smallest first version.** Each unknown-fact event is grouped; the weekly briefing lists the
  top five with the owner's answer as a proposed `config/business/` change, approved as any other.
- **Phase.** K2 (the events), 3 (the loop). **Risk.** Low; the answer becomes a spoken business
  fact, so it is approved. **Depends on.** The onboarding agent's config-writing path.

### 9. One inbox: email, Facebook and Instagram messages, marketplace enquiries
- **Why.** Leads arrive wherever the customer already is; the resale side lives on social
  platforms. An unanswered direct message is a missed call that nobody counts.
- **Smallest first version.** The business page's messages and the business mailbox routed to the
  kernel as text conversations with the same tiers; marketplace listings carry a line sending
  buyers to WhatsApp.
- **Phase.** K2 for the page messages if the client sells there; otherwise 5. **Risk.** X, PD.
  **Depends on.** Rank 1's adapter pattern; platform approval for the messaging permissions.

### 10. Local search profile and review replies
- **Why.** Nearly everyone reads reviews, recency is what counts, and AI answers now draw on
  profiles (E3). The plan asks for reviews four times and never reads one.
- **Smallest first version.** A weekly check that hours, services and phone on the profile match
  `config/business/`; a drafted reply to each new review for approval; a low rating raises a
  complaint task and stops outbound messages to that customer (the engine's `complaint_open`).
- **Phase.** 4b. **Risk.** X (public text). **Depends on.** Profile API access (by request,
  E16); Q-35.

### 11. Compliance and renewals calendar
- **Why.** Licence, liability insurance, vehicle, permit expiry, tax dates, subcontractors'
  certificates, warranty end dates. Trivial to build, costly to miss.
- **Smallest first version.** A table of dated obligations entered once; reminders to the owner
  at set intervals; shown in the briefing.
- **Phase.** 3. **Risk.** Low. **Depends on.** Rank 3.

### 12. The money view: who owes what, receipts to jobs, margin per job, the week ahead
- **Why.** A small contractor is usually owed real money without a list of it (E6), and rarely
  knows which jobs made money.
- **Smallest first version.** A read over the accounting connector in the briefing: overdue by
  customer, due this week, deposits outstanding. Later: a receipt photo filed to a job; margin on
  completion.
- **Phase.** 3 (read), 6 (costing). **Risk.** M (read-only), PD. **Depends on.** Rank 4.

### 13. Weather and storm mode
- **Why.** Outdoor work moves with the forecast; in a hurricane region one storm produces more
  calls in a day than the system's assumptions allow for in a month, and it is exactly the day
  the owner cannot answer.
- **Smallest first version.** A forecast check each morning that proposes moves for outdoor jobs
  with the customer message drafted. A storm switch the owner turns on: a storm-specific
  greeting from code, damage triage questions, photo intake, a ranked queue, raised caps.
- **Phase.** 4a (forecast), K2 hardening (storm mode). **Risk.** S, X. **Depends on.** A weather
  source; the emergency lexicon; caps the owner can raise (Q-42).

### 14. Crew and subcontractor coordination
- **Why.** The day-before "are you on for tomorrow" and the morning "the job moved" are messages
  the owner types by hand on a building site.
- **Smallest first version.** For each scheduled job with named people, a confirmation the day
  before on an allowlist; a no-reply raises a task; a schedule change sends one notice.
- **Phase.** 4a. **Risk.** X, PD. **Depends on.** People attached to jobs; the allowlist; Q-28.

### 15. Content from the job photo log
- **Why.** Most work comes by referral and reputation (E4); finished-job photos are the raw
  material and they already sit in the photo log from rank 6.
- **Smallest first version.** On completion, a before-and-after draft with a caption for the
  owner to post; with the customer's recorded permission; the same pair added to the website's
  portfolio.
- **Phase.** 6. **Risk.** X, PD (a customer's home). **Depends on.** Rank 6; a photo-permission
  record.

**Also missing, smaller:** the resale wanted list (2.4); a one-page web form before phase 6;
surge caps; a backup and restore drill with an owner.

---

## 4. What I would cut, merge or postpone

### 4.1 From the 30

| Item | Recommendation | Reason |
|---|---|---|
| 23, job anniversary | **Cut** | Imported from salons and gyms. No evidence a construction customer values it; if it carries an offer it is tier 4 per send |
| 11, re-engagement at 30, 60 and 90 days | **Cut for construction; replace on the resale side with the wanted list** | Nobody rebuys a roof in 30 days. A buyer who asked for an item wants one message when it arrives; that is a service message they requested, not a campaign |
| 25, new-service announcement | **Cut as a function**; keep the ability to run one approved broadcast | It is a single use of the campaign tool, not a standing automation |
| 7 and 29; 5 | **Merge into one "past-customer broadcast" build; postpone to last** | Three audiences of the same few hundred people. On WhatsApp each is a paid marketing template needing opt-in (E15). An owner with a small list can send a broadcast himself |
| 9, 20, 28 | **Merge into 3: one switch** | Already one trigger. Four switches for one message is confusion in the owner's settings |
| 13, 24 | **Merge into 2: one switch** | Same; the spec already notes that 24 off does not stop 2's rebook |
| 14, cancellation save | **Fold into the reschedule path; no switch** | The council reduced it to "offer to move the visit". That is a sentence in the cancel flow, not a function |
| 12 | **Keep only the hold-lapse message** (as the council ruled) | — |
| 15, referral request | **Fold into the post-job check-in (22); postpone any reward** | A reward is money per send and, tied to reviews, a legal risk (E16) |
| 26, booking link | **Postpone indefinitely** | An estimate visit is negotiated, not picked from a grid; the conversation already books by text |

Net effect: 30 switches become about twelve things an owner can understand, and the engine
loses no capability.

### 4.2 Design choices that will stop planned functions being used

- **Approval of each send for invoice reminders** (registry, `owner_approval: "each_send"`).
  A reminder the owner must approve every time is a reminder he sends himself. Recommend: approve
  the sequence once per invoice, with the amount frozen from the invoice record and re-read at
  send; a changed amount reopens the approval. This is a ruling for the owner and security review,
  not for research.
- **One approval per record change on the owner side.** Sound as a rule; unusable as a daily
  experience without the batch in rank 3. Count the approvals a normal week produces before
  phase 3 is called done.
- **The opt-out keyword hold.** The spec already estimates that a few percent of ordinary replies
  ("can you stop by Friday?") freeze all follow-up to that customer. On WhatsApp the platform's
  own block and report controls do part of this job; revisit once the channel is decided.

### 4.3 Outside the 30

| Item | Recommendation | Reason |
|---|---|---|
| Negotiation by voice first (K2, D-017) | **Keep the policy engine; switch it on in text before voice** | Haggling over used goods happens in messages; text gives time to check policy, a written record and no latency pressure. This reverses an owner decision and is his to make |
| Outbound calls placed by the agent (catalogue section 7) | **Postpone without a date** | Acceptance of AI calls is conditional (E10); messages do the same job more cheaply and with a record |
| Web chat (phase 6) | **Cut**; a click-to-message button instead | Low traffic; one more surface to guard |
| A booking page | **Cut** | See 26 |
| Building invoice records and invoice drafting in this product | **Replace with the connector (rank 4)** | A system of record exists |
| Material take-off from plans; photo-to-price estimates | **Do not start** | No independent evidence of reliability (E11); a wrong number is a money error with the business's name on it |
| Ads management, payroll, safety judgement | **Leave out** | New risk classes for little return at this size |
| The 30/60/90 thresholds, birthdays, loyalty offers (Q-39, Q-41) | **Stop asking the client about them** | Meeting time is scarce; see section 7 |

---

## 5. Integration-first findings

**Principle.** This product is the business's front desk, memory and assistant. It should own
conversations, leads, the authority rules, the job timeline and the price book. It should
connect to, and never replace, the following.

| System of record | Category to connect to | Connector routes that exist (2026) | Notes |
|---|---|---|---|
| Invoices, payments received, customers' balances, tax | Small-business accounting | Vendor REST APIs with OAuth; vendor-published MCP servers from at least two major accounting vendors (one open-source and local since an Oct 2025 preview plus a hosted connector; one listed as generally available) `[S]` | Read first. Write only drafts. Which package the client's accountant uses decides this (Q-16) |
| Card and wallet payments | Payment gateway with hosted links | Gateway APIs and webhooks; a vendor-hosted MCP server exists for the largest global processor (preview; moving to agent-scoped keys by Dec 2026) `[S]` | That processor may not serve the client's country; see section 6. The adapter (`src/adapters/`) must not assume it |
| Appointments | The owner's existing calendar | Calendar APIs; first-party MCP connectors | Q-15. The internal calendar stays the source for the double-booking proof; sync outward |
| Mail | The business mailbox | Mail APIs; first-party MCP connectors | Draft-only at first |
| Messaging | WhatsApp Business Platform (cloud API) through a provider; Meta's page and Instagram messaging APIs; SMS where it works | Provider REST APIs and webhooks | Behind `src/adapters/messaging`. Service messages only inside 24 hours of the customer's last message; templates otherwise (E15) |
| Voice over WhatsApp | The platform's business calling API | Available through several telephony providers since 2025 to 2026; customer-initiated calls are free to the business `[S]`; country availability `[NV]` | Worth one line in the K2 bake-off: in a WhatsApp market many "calls" are WhatsApp calls |
| Proposals and acceptance | E-signature | APIs across the category | A recorded acceptance by link may be enough; the jurisdiction's electronic-transactions law decides |
| Local profile and reviews | The search platform's business-profile API | Access by application, reviewed within about 14 days; reviews, replies (moderated since April 2026) and posts `[S]` | Start the application early, like sender registration |
| Jobs, schedule, estimates (only if the client already has one) | Field-service or construction-management suite | One suite: GraphQL with OAuth, built for marketplace apps. Another: REST with webhooks, on its top plan only. A construction-focused one: its own query language over one endpoint, with webhooks `[S]` | If the client has none, do not introduce one; the job record here is enough. If he has one, it is the system of record for jobs and this product reads it |
| Site photos | Photo-documentation app or a shared drive | APIs; drive connectors | Only if the crew already uses one |
| Marketplaces | — | An auction marketplace has a full listing API; the dominant local-classifieds marketplace exposes listing APIs to approved partners only, and nothing general for buyer chats `[S]` | Listing drafts plus a person posting is the honest design |
| Weather | Forecast API | Many | Trivial |

**Three rules for connectors, from this repository's own design.**
1. A third-party MCP server is a tool the owner's agent may *read* through. It never gains
   approval authority (OW-01) and its output is marked data, not instruction.
2. Every write to an outside system is a proposed act with a frozen payload, approved in the
   console, exactly as the owner tools are.
3. Credentials for each are created by the owner (invariant 12) and scoped read-only until a
   write is needed.

**The buy-versus-build line, stated once.** A field-service suite with its AI add-on would
deliver the receptionist, the text-back, quote follow-up, reminders and review requests for a
small monthly fee (E13). Those suites are built for North American payments and SMS; whether any
serves the client's country is `[NV]` and is question 1 in section 7. If one does and the client
would accept it, the honest comparison should be written down before phase 4 is built. If none
does, that is the strongest reason this product exists.

---

## 6. Regional notes if the client is in the Caribbean

**All of this is general research, not a client fact. Every line needs the client's
confirmation and, where marked, counsel's.**

| Topic | What the research says | What it changes here |
|---|---|---|
| Messaging apps | WhatsApp is described as universal across the region in a 2025 UN trade-body deck, which also models 60 to 85% of sellers in four countries as informal online sellers working through social platforms `[S]`. No per-country WhatsApp usage percentage was found `[NV]`. Social-media identities equal roughly 55 to 71% of the population in three countries (2025 to 2026) `[S]` | Rank 1. The owner's surface should also be WhatsApp-shaped (phone, patchy data), not a desktop console alone |
| The business's existing WhatsApp number | Small businesses typically run the free business app on the owner's own number `[NV]`. Whether the app and the platform API can share a number in the client's country is `[NV]` | Parallel to Q-14 (forward or port): keep his number in the app and give the assistant its own, or move the number to the platform |
| SMS | Jamaica and Trinidad and Tobago: no two-way SMS through the largest vendor; one-way alphanumeric sender works; one operator overwrites sender IDs (E14) `[P]`. Barbados: two-way "limited" `[S]`. No specific SMS-marketing statute found for Jamaica `[S]` | Missed-call text-back cannot rely on a reply by SMS. US sender registration (the council's "carrier registration, days to weeks") is a US requirement and likely not the relevant gate; WhatsApp business verification and template approval are |
| WhatsApp rules and cost | 24-hour service window; templates outside it, each approved and paid; per-message charges for service messages again from 1 Oct 2026; general-purpose assistants barred, business assistants not targeted (E15) | The day 2, 5, 10 cadence is three paid templates per estimate. STOP and HELP (E-14) need a WhatsApp equivalent (block, report and opt-out buttons). Opt-in must be recorded for anything the business starts |
| Telephony | The region's English-speaking countries are inside the North American numbering plan (+1 with a national area code). Jamaica: inbound and outbound voice supported by the vendor checked; a local address proof is required for a number; no number portability; emergency calls cannot be placed through it `[P]`. Availability of local numbers in other islands `[NV]` | "Port the number" (Q-14) may be impossible; conditional forwarding from the mobile operator (Q-13) becomes the only route and must be tested on the actual operator. A US number is an international call for local customers. The emergency script must say "call the local emergency number", never offer to connect |
| WhatsApp calls | Many customers call over WhatsApp rather than the phone network `[NV]`. A business calling API exists (section 5) | Ask what share of his "calls" are WhatsApp calls. If high, the voice transport bake-off needs that path |
| Payments | The largest global processor lists 46 countries for accounts and says outlying territories of supported countries are not supported `[S]`; I could not confirm any English-speaking Caribbean state on the list `[NV]`. Regional gateways exist (card gateways in several islands; a bank's hosted gateway; a mobile wallet in Jamaica; a national instant-payment system launched in Barbados in 2025) `[S]`. A card-network survey reports strong benefits among SMEs that accept digital payments `[S]`. Cash and bank transfer remain normal `[NV]` | The payment adapter must be gateway-neutral. A "pay by bank transfer, send the slip" flow (photo of a transfer receipt matched to an invoice, confirmed by the owner) is likely needed beside card links |
| Currency and tax | Local currency plus US dollars in daily use `[NV]`; consumption taxes differ by state `[NV]` | The pricing module already carries a currency per amount; confirm dual-currency quoting and the tax rule |
| Data protection | Jamaica: Data Protection Act 2020 in force with 2024 regulations, little enforcement reported as of Feb 2026. Barbados: 2019 Act in force since 2021, modelled on the GDPR. Trinidad and Tobago: 2011 Act only partly proclaimed as of Feb 2025. Bahamas: a 2003 Act. Cayman: 2017 Act in force since 2019 `[S]` | Q-18 and Q-38 go to local counsel, not US counsel. The existing compliance note (`docs/research/2026-11-12-compliance.md`) is US and Canada in emphasis and does not cover this |
| Connectivity and power | Mobile coverage is no longer the main barrier; affordability and skills are (regional mobile-industry report, Aug 2026) `[S]`. Outages after storms `[NV]` | Hosting stays in the cloud; the owner's and crew's surfaces must work on a phone with poor data; media uploads must resume; the callback fallback (invariant 7) matters more, not less |
| Language and speech | Caribbean English and the English-lexicon creoles differ from the speech the recognisers were trained on. A 2025 paper reports poor recogniser performance on Jamaican Patois and built the first sizeable corpus (about 43 hours); a Dec 2025 paper builds a redundant pipeline for Caribbean-accented emergency calls because single recognisers were not trusted `[S]`. No published error rate for commercial recognisers on conversational creole was found `[NV]`. Spanish, French and Haitian Creole, Dutch and Papiamento matter by island | Add locally recorded callers to the voice bake-off (ADR 0001, Q-49) as a pass or fail gate, including digits, names and place names. The emergency screen is keyword-based (`references/emergency_lexicon.yaml`): it needs local words and must be tested on local speech, since a missed emergency word is a safety failure |
| Addresses | Informal addresses, landmarks and districts in place of street numbers and postal codes `[NV]` | Qualification requires a location (D-026): accept a pin or a described location; Q-03's "postal codes, radius" may not fit |
| Seasons | Atlantic hurricane season runs June to November `[NV]`; there is no winter | Functions 7 and 29's examples ("winterising") do not apply; the season is storm preparation and repair. Rank 13 |
| Time | Most of the region does not observe daylight saving `[NV]` | No change (invariant 11); a test case |

---

## 7. Ten questions for the client meeting that would most change the build order

1. **Where is the business, and how do customers reach you today: phone calls, WhatsApp
   messages, WhatsApp calls, Facebook or Instagram, walk-ins?** Roughly what share each?
   (Decides rank 1, the K2 transport, and whether SMS matters at all.)
2. **Which number do customers know, is WhatsApp on it, and who is your mobile operator?**
   (Forwarding, the WhatsApp number decision, Q-13, Q-14.)
3. **Walk me through your last three jobs from first contact to final payment. Where did you
   wait, chase, or lose money?** (Tests this report's ranking against his reality; replaces Q-34.)
4. **How do you write an estimate today, how long after the visit does the customer get it, and
   do you have a price list?** (Rank 2; whether a price book exists to load.)
5. **How do you get paid: cash, transfer, card, deposit up front? Who is owed to you right now,
   and how do you know?** (Ranks 5 and 12; the gateway; Q-17.)
6. **What do you or your accountant use for invoices and books, and is there any other software
   in the business (calendar, a job app, spreadsheets)?** (Rank 4; build versus connect; Q-15,
   Q-16.)
7. **When a customer asks for extra work mid-job, what happens? When did you last do extra work
   you were not paid for?** (Rank 6.)
8. **Who are your regular suppliers and crew, and how do you reach them? How often do you check
   material prices before quoting?** (Ranks 7 and 14; Q-28.)
9. **The resale side: what do you sell, where do you list it, how do buyers contact you, and how
   much do you come down on price in a typical sale?** (Phase 5's channel; text-first
   negotiation; Q-10, Q-27, Q-31.)
10. **What would you want to be told every morning, and what are you never willing to let a
    machine say or do in your name?** (Rank 3; the never-list; Q-29, Q-30, Q-32.)

Questions the register holds that I would *not* spend meeting time on: Q-39 and Q-41 (offers,
birthdays, the 30, 60 and 90 day thresholds), Q-40 (a booking page), and the per-function
choice in Q-34.

---

## 8. Proposed order, if the findings are accepted

Not a plan; an input to the next council or to the owner.

| When | Add | Change |
|---|---|---|
| Before K2 messaging is designed | Confirm the region; add the WhatsApp adapter to K2's scope; add local-accent audio to the bake-off; move transfer-to-human into the first live slice | Re-read E-13, E-14, E-16, E-19 and the "carrier registration" item against the chosen channel |
| K2 | Unknown-question events (rank 8); a one-page web form; storm switch | Negotiation in text first (owner's decision) |
| Phase 3 | Briefing and debrief (rank 3); price book and estimate drafts with acceptance (rank 2); photo log (rank 6); read-only accounting connector (rank 4); renewals calendar (rank 11) | Decide that the job record is phase 3; count approvals per week as an acceptance measure |
| Phase 4a | Payment links and deposits (rank 5); change orders (rank 6); supplier desk (rank 7); crew confirmations (rank 14); forecast proposals (rank 13) | Collapse the 30 switches (4.1); invoice reminders approved per invoice, read from the accounting system |
| Phase 4b | Profile upkeep and review replies (rank 10) | Referral folded into the check-in |
| Phase 4c | — | One past-customer broadcast build; 23, 11 (construction) and 25 cut |
| Phase 5 | Wanted list; page and marketplace message routing (rank 9) | Listings as drafts; "message us on WhatsApp" in every listing |
| Phase 6 | Content from the photo log (rank 15); job margin (rank 12) | No web chat, no booking page, no invoice build; the site is generated from the business facts |

---

## 9. What this research did not do

- It verified two things at a primary source today: the SMS capabilities for two countries
  (E14) and the WhatsApp service-window and pricing dates (E15). Everything else is second-hand.
- It found no independent measurement of: unanswered-call rates for contractors; the effect of
  estimate turnaround on win rate; photo-based estimating accuracy; AI bookkeeping accuracy;
  WhatsApp usage by Caribbean country; commercial speech recognition on Caribbean creoles.
  Where the report leans on these, it says so.
- It did not check any vendor's availability in a specific Caribbean country beyond the two
  pages above, nor any price.
- It did not read the two long competitor and voice reports in `docs/research/reports/` in full;
  it checked that their headline findings (a system of record under the model; prices stated,
  never negotiated; resale AI proven only in listings) are consistent with this one.
- It is not legal advice. Every consent, review, payment and data-protection point is for
  counsel in the client's jurisdiction.

---

## 10. Sources (all accessed 2026-11-21)

**Calls, response time, callers and AI**
- Missed-call statistics, secondary compilations (source of the 28%, 44% and 2016 62% figures): https://justcall.io/blog/missed-call-statistics.html ; https://www.callrail.com/blog/missed-calls-costing-your-business ; https://www.beside.com/blog/missed-calls-cost-small-business `[S]`
- Oldroyd, McElheran, Elkington, "The Short Life of Online Sales Leads", Harvard Business Review 89 (2011), p. 28. Archive record: https://scholarsarchive.byu.edu/facpub/9711 `[P]` for the citation; figures via https://blog.hubspot.com/sales/how-to-handle-the-ticking-time-bomb-that-is-an-inbound-lead `[S]`
- Gartner, 4 Aug 2026, 87% want access to a human: https://www.gartner.com/en/newsroom/press-releases/2026-08-04-gartner-survey-finds-87-percent-of-customers-say-companies-using-genai-for-customer-service-must-provide-access-to-a-human-agent0 `[S]`
- Verint, State of Customer Experience 2026: https://www.verint.com/blog/ai-vs-human-customer-service-paradox/ `[S]`
- No Jitter on the Metrigy studies: https://www.nojitter.com/customer-experience/consumers-overwhelmingly-prefer-human-agents-in-the-era-of-ai ; https://www.nojitter.com/ai-automation/consumers-warming-to-ai-customer-service-agents `[S]`
- Invoca, B2C Buyer Experience Report 2026: https://www.invoca.com/reports/b2c-buyer-experience-report-2026 `[S]`
- Telnyx consumer survey, home and field services (n=107, vendor): https://telnyx.com/resources/voice-ai-home-field-services-consumer-survey `[S]`

**Reviews, referrals, discovery**
- BrightLocal, Local Consumer Review Survey 2026: https://www.brightlocal.com/research/local-consumer-review-survey/ `[S]`; secondary summary: https://www.pinmeto.com/news/brightlocal-local-consumer-review-survey-2026/ `[S]`
- Referral share for remodelers (attributed to a home-builders' association, undated): https://modernize.com/contractor-resources/articles/how-repairs-often-lead-to-referrals `[S]`
- Roofing homeowners survey 2026: https://www.roofingcontractor.com/articles/84506-survey-of-homeowners-demonstrates-how-contractors-can-build-their-business `[S]`
- Consumer review rule enforcement: https://www.arnoldporter.com/en/perspectives/blogs/consumer-products-and-retail-navigator/2026/01/ftc-warning-letters-over-consumer-review-rule ; https://www.crowell.com/en/insights/client-alerts/keeping-it-real-ftc-targets-fake-reviews-in-first-consumer-review-rule `[S]`
- Business profile API: https://developers.google.com/my-business/content/faq ; https://developers.google.com/my-business/content/change-log ; reply moderation: https://www.seroundtable.com/google-local-review-replies-moderated-41203.html `[S]`

**Money**
- Rabbet, 2025 Construction Payments Report: https://rabbet.com/reports/construction-payments-2025 `[S]`
- Billd, 2025 National Subcontractor Market Report: https://billd.com/pdf/Billd_2025_National_Subcontractor_Report.pdf ; coverage: https://www.constructiondive.com/news/subcontractors-cash-flow-profit-payment/746232/ `[S]`
- Siteline, State of Subcontractor Billing 2025: https://www.siteline.com/blog/siteline-report-reveals-deepening-crisis-in-construction-payments-and-offers-a-blueprint-for-faster-cash-flow `[S]`
- QuickBooks, Small Business Late Payments Report 2025: https://quickbooks.intuit.com/r/small-business-data/small-business-late-payments-report-2025/ `[S]`
- Xero on online payments and time to be paid: https://www.xero.com/us/guides/online-payment-services-get-you-paid-faster/ `[S]`
- Bluevine on invoice payment speed: https://www.bluevine.com/blog/small-business-late-payment-gaps `[S]`
- Dodge and Clearstory, change orders 2026: https://www.businesswire.com/news/home/20260623740974/en/ ; https://www.clearstory.build/gc-industry-report `[S]`
- Undocumented change orders, practitioner note: https://companycam.com/resources/blog/what-an-undocumented-change-order-actually-costs-and-why-it-keeps-happening `[S]`

**AI in the trades; estimating; bookkeeping**
- Housecall Pro, "The AI Advantage" (June 2026): https://www.housecallpro.com/wp-content/uploads/2026/06/062026-HCP-The-AI-Advantage-report.pdf `[S]`
- ServiceTitan, residential contractors and AI (2026): https://www.servicetitan.com/press/servicetitan-report-finds-74-of-residential-contractors-see-ai-as-key ; https://www.servicetitan.com/guides/the-update-2026-state-of-ai-in-the-trades `[S]`
- Jobber, Home Service Trends: https://getjobber.com/home-service-trends/ `[S]`
- Suites' AI receptionist add-ons compared (third party): https://sagnikbhattacharya.com/blog/csr-ai-jobber-receptionist-plumbers-compared `[S]`
- AI take-off case study (Associated Schools of Construction, 2026): https://easychair.org/publications/paper/pkrRp `[S]`; "Are AI takeoffs accurate in 2026": https://www.constructconnect.com/blog/are-ai-takeoffs-accurate-in-2026 `[S]`; testing advice: https://www.forconstructionpros.com/construction-technology/automation-and-ai/article/22975238/buildvision-ai-test-ai-takeoff-tools-before-using-them-for-bids `[S]`
- AI bookkeeping, practitioner notes: https://dev.to/pirateprentice/quickbooks-ai-in-2026-what-actually-works-a-bookkeepers-field-notes-ng9 ; https://beancount.io/forum/t/booke-ai-vic-ai-docyt-which-ai-bookkeeping-tool-actually-works/136 `[S]`

**Connectors**
- Accounting MCP servers, review: https://chatforest.com/reviews/accounting-bookkeeping-mcp-servers/ ; https://glama.ai/mcp/servers/intuit/quickbooks-online-mcp-server `[S]`
- Field-service APIs: https://www.jobtread.com/integrations/open-api ; https://help.housecallpro.com/en/articles/8505035-where-to-find-an-api-developer ; https://apitracker.io/a/jobber `[S]`
- Marketplace partner APIs: https://developers.facebook.com/docs/marketplace/partnerships/ ; seller tools: https://about.fb.com/news/2026/03/facebook-marketplace-new-meta-ai-tools-make-selling-faster-and-easier `[S]`
- WhatsApp business calling: https://developers.facebook.com/documentation/business-messaging/whatsapp/calling ; https://www.twilio.com/en-us/changelog/whatsapp_business_calling_available ; https://telnyx.com/release-notes/whatsapp-business-calling-telnyx `[S]`

**Regional**
- Twilio SMS guidelines, Jamaica: https://www.twilio.com/en-us/guidelines/jm/sms `[P]`
- Twilio SMS guidelines, Trinidad and Tobago: https://www.twilio.com/en-us/guidelines/tt/sms `[P]`
- Twilio voice guidelines, Jamaica: https://www.twilio.com/en-us/guidelines/jm/jamaica--voice-guidelines---twilio `[P]`; regulatory: https://www.twilio.com/en-us/guidelines/jm/regulatory `[S]`
- Third-party SMS guides (Barbados, Jamaica): https://www.sent.dm/resources/barbados-sms-guide ; https://www.sent.dm/resources/jm-sms-guidance `[S]`
- Meta, pricing policy for AI providers on the WhatsApp Business Platform (window, dates): https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers `[P]`
- Reporting on the general-purpose assistant bar: https://techcrunch.com/2025/10/18/whatssapp-changes-its-terms-to-bar-general-purpose-chatbots-from-its-platform ; third-party reading: https://respond.io/blog/whatsapp-chatbot-policy-2026 `[S]`
- UNCTAD working-group deck, Jamaica (2025): https://unctad.org/system/files/non-official-document/wgecde2025_p11_jamaica.pdf `[S]`
- DataReportal country reports: https://datareportal.com/reports/digital-2026-trinidad-and-tobago ; https://datareportal.com/reports/digital-2027-barbados ; https://datareportal.com/reports/digital-2025-jamaica `[S]`
- GSMA, The Mobile Economy Caribbean 2026: https://www.gsma.com/about-us/regions/latin-america-and-the-caribbean/mobile-economy-caribe/ `[S]`
- Payments: https://thefintechtimes.com/fintech-landscape-in-the-caribbean-jamaica-in-2026/ ; https://en.wikipedia.org/wiki/WiPay ; https://www.jamaicaobserver.com/2025/08/12/caribbean-countries-urged-move-towards-new-payment-systems/ ; https://www.mastercard.com/news/latin-america/en/newsroom/press-releases/pr-en/2026/january/mastercard-s-study-found-that-92-of-smes-that-accept-digital-payments-save-time-and-money ; processor availability: https://stripe.com/en-fr/global ; https://support.stripe.com/questions/stripe-availability-for-outlying-territories-of-supported-countries `[S]`
- Data protection: https://practiceguides.chambers.com/practice-guides/data-protection-privacy-2026/jamaica ; https://www.akingump.com/en/insights/blogs/ag-data-dive/jamaica-adopts-expansive-data-protection-law ; https://www.legal500.com/firms/50143-lennox-paton/c-bahamas/news-and-developments/a-regional-perspective-on-privacy-caribbean-data-protection-laws-and-the-case-for-reform-in-the-bahamas `[S]`
- Speech: "Towards Robust Speech Recognition for Jamaican Patois Music Transcription" (2025): https://arxiv.org/abs/2507.16834 ; "TRIDENT: A Redundant Architecture for Caribbean-Accented Emergency Speech Triage" (Dec 2025): https://arxiv.org/abs/2512.10741 `[S]`
