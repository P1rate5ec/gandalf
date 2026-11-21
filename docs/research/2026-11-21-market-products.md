# Market products: AI receptionists and "AI employee" products for trades and small businesses

Dated 2026-11-21. All sources were accessed on 2026-11-21 (list in section 11). Author: a research
agent; no code or configuration was changed.

**How to read this.** Pages were fetched and summarised by a small model, so every number is a
second-hand extraction of the page; re-check before quoting to anyone. Claim tags:
**[vendor]** the vendor's own page or marketing; **[competitor]** a page written by a company that
sells a rival product; **[user]** a user's own words (forum, review site); **[independent]** a paper,
benchmark or test by someone who does not sell the product; **[not verified]** I could not check it.
Most "best AI receptionist" articles are written by vendors and are treated as [competitor].
Reddit and the Jobber community forum refused direct fetches (HTTP 403 or no results), so user
quotes from them come through search snippets or a competitor's article and are marked so.
Nothing here is legal advice. No client fact is stated or implied.

Project status words follow invariant 9: **built (simulation)** means tested in simulation with a
scripted model only; **planned** names the file or function number; **lacks** means no plan found.

## 1. Summary

1. The market has settled on a standard small-business package: answer in a couple of seconds,
   capture the lead, book on a calendar, transfer on urgent keywords, text the owner a summary, text
   back a caller who hung up, filter spam, speak English and Spanish, go live the same day from the
   website and Google listing. It costs USD 49 to 300 a month for a small shop, or about USD 2 to 3
   a call; the venture-funded tier tied to ServiceTitan costs a four-figure sum a month.
2. What the market does badly is exactly what this project has built its kernel around: saying only
   true things, confirming details before committing, admitting what it does not know, not losing a
   lead when something fails, and leaving a record. Independent evidence says voice agents complete
   far fewer grounded tasks than the same model does over text, and the named failures are
   confirmation, spelling of names and multi-part requests.
3. What this project does badly, relative to the market, is everything the owner touches and
   everything about speed: no alert reaches the owner, no onboarding path exists other than editing
   configuration, bookings start as drafts, nothing about the voice has ever been measured, and
   only English is handled. An owner comparing this with a USD 149 product on day one would see a
   slower, quieter product that books less.
4. Nobody on the market negotiates within an owner's policy, treats suppliers, subcontractors and
   inspectors as first-class callers, or shows where each spoken fact came from. Those three are the
   positioning.

## 2. Product comparison: AI phone receptionists for trades and home services

Prices in USD. "n/s" = not stated on the page I read.

| Product (type) | On the call | Integrations | Onboarding | Owner controls | Price | Reported problems |
|---|---|---|---|---|---|---|
| **Jobber Receptionist** (inside a field-service suite) | Answers calls and texts 24/7; books through the account's online-booking settings or creates a request; transfers or text-alerts on owner-chosen urgent keywords; texts back callers who hang up; several calls at once. A "Companion" that drafts quotes from the owner's own calls is marked coming soon [vendor] | Jobber only; needs a Jobber number [competitor] | "Ready on day one" from the account's profile, services and forms; forward the existing number; no setup call [vendor] | On/off for calls and texts from the phone; greeting; rules; keyword list; summary, transcript and recording per conversation; live takeover of texts [vendor] | USD 99/month add-on, included in the Plus plan [vendor pricing page]. A competitor reports USD 29 for 30 conversations then USD 0.79 each [competitor]. The two disagree: **not verified** | "A form with a voice"; "I have a booking with no idea what it's for"; an electrician turned it off over "the frustrations in the customers voice"; "which is all an answering machine would do" [user, via competitor]. "They all hang up as soon as they hear AI receptionist"; cannot take emails or addresses reliably [user, via search snippet]. Support said it could not be trained (may be outdated) |
| **Housecall Pro CSR AI** (inside a suite) | Answers calls and chat 24/7; books onto the schedule; on "I want a person" gathers details and sends the call to a chosen number or a paid human assist rep. Text is "alpha" or "coming soon" on the same page. Emergency handling, languages and price answers: n/s [vendor] | Housecall Pro only | Forward calls; "live in minutes"; uses existing settings [vendor] | Greeting and **a switch for whether to disclose AI**; hours, services, scripts, voice, booking and escalation rules; call log; a dashboard of jobs booked and revenue [vendor] | Not published; sold separately; a competitor guesses USD 200 to 500/month [not verified] | Few reviews of the voice agent itself. One forwarding number; no texting yet [competitor] |
| **ServiceTitan Voice Agent** (inside a suite) | Books straight to the dispatch board using technician capacity, job type, location and skills; recognises existing and member customers; confirms and reschedules; transfers to a live agent when outside its rules; outbound calls and texts to new leads; texts on ServiceTitan numbers only [vendor] | ServiceTitan only | "About 20 minutes"; job types, dispatch-fee wording and a self-serve knowledge base [vendor] | Recordings, transcripts, summaries, call classification, scorecards; side-by-side comparison with human agents [vendor] | Usage-based, "from USD 2.75 per call" per a vendor podcast (search snippet only; **not verified**) | No independent review found. Pilot figures (70% overall booking rate) are the vendor's. The platform's cost is the standing complaint on review sites |
| **Avoca** (dedicated, venture-funded) | Inbound calls, texts, chat; books into the CRM; escalates emergencies to people; outbound speed-to-lead and win-back campaigns; call scoring and coaching of human agents [vendor] | ServiceTitan (certified), Housecall Pro, FieldRoutes badges | Sales-led; a "human in the loop" deployment is mentioned [vendor] | Analytics and coaching dashboards | Not published; third parties estimate USD 1,000 to 3,000/month [not verified] | No independent reviews found. Aimed at multi-location operators, not a one-crew builder |
| **Sameday AI** (dedicated) | Answers, books into the field-service schedule after checking open windows, hands off by rule; outbound estimate follow-up, win-back and review campaigns; call scoring; English and Spanish [vendor, via competitor] | ServiceTitan, Housecall Pro, Jobber, FieldRoutes, Service Fusion; lead sources (Google Local Services, Yelp, Thumbtack, Angi) | Demo-led; one prospect was told about two weeks [competitor] | Shared inbox, live transcripts, iOS app | From USD 449/month for 500 minutes; USD 789 for 1,000; overage rate unpublished [competitor, read 2026-11-15] | Almost no independent reviews; "cost was high for a shop his size" [user, via competitor] |
| **Rosie** (dedicated, small business) | Message-taking by scenario; books on the calendar and texts the caller during the call (middle plan up); warm transfer with a briefing; "waterfall" transfer that tries several numbers (top plan); spam detection; English and Spanish on every plan; website chat widget [vendor] | Zapier; no native trade CRM listed | Self-trains from the Google profile and website "in minutes"; forward the number; top plan adds training from uploaded documents and assisted onboarding [vendor] | iOS and Android apps; summaries, transcripts, recordings; custom FAQ answers; 10+ voices | USD 49 (250 min), 149 (1,000 min), 299 (2,000 min) a month; 7-day trial; overage n/s [vendor] | No usable user reviews found (review sites nearly empty). Booking and transfers are not on the USD 49 plan |
| **Goodcall** (dedicated, small business) | Sorts new, existing, urgent and spam callers; books on Google Calendar and texts details; transfers with a backup; self-service links; stock and order look-ups when a store system is connected [vendor] | Google Calendar, HighLevel, custom tools (count limited by plan) | A builder agent ("Gabi") writes the phone agent from a description, website or Google listing; **runs practice calls on tricky cases and shows results; the owner approves before publishing** [vendor] | **Plain-language edits, flag a bad call and say what to change, roll back a version**; custom weekly metrics; lead by text and email | USD 79 (100 unique callers), 129 (500), 299 (2,000) a month; repeat callers, spam and wrong numbers not counted [vendor] | No independent test found |
| **Smith.ai AI Receptionist** (AI with human back-up) | Intake by playbook; booking; warm transfer; spam list; payment collection (listed, mechanism n/s); English and Spanish; hand-off to a North American human receptionist [vendor] | Clio, Salesforce, HubSpot, Zapier and others | "About 15 minutes"; **Quality Studio: simulated test scenarios and test calls with suggested fixes before go-live**; paid plans add assisted setup [vendor] | Dashboard with a quality index; structured summary after each call; recording and transcript | Free 25 calls; USD 150/75 calls; 270/150; 500/300; overage USD 2.17 to 3.00 a call; 30 days' notice to cancel [vendor] | Billing is the top complaint: "transfers calls to live agents without my consent which will raise my bill"; charges after cancellation; real callers flagged as spam; human quality "hit or miss" [user, via a trade review site, 2026-05] |
| **Marlie** (dedicated, trades) | Answers in "under 2 seconds"; books into Housecall Pro, Jobber or Google Calendar; texts emergencies to the on-call technician [competitor/affiliate] | Housecall Pro, Jobber, Google Calendar | Self-serve, 14-day trial | n/s | From USD 49/month for 250 minutes, USD 0.35/min over [competitor]; **not verified** | No independent reviews found |
| **Quo "Sona"** (inside a small-business phone system) | Answers, takes messages, routes | The phone system's own CRM links | In the phone app | App, call summaries | 10 calls free on every plan, then USD 25 for 40 calls; seat about USD 19 to 23 [vendor, via search] | Sources disagree on languages [not verified] |
| **GoHighLevel Voice AI** (general platform that agencies configure) | Inbound and outbound calls, data capture, booking, workflows; quality depends on the agency that built it | The platform's CRM and automations | Built by an agency or by the owner | Whatever the agency exposes | USD 97/month per account "unlimited" for inbound Voice AI subject to fair use, phone charges extra; or pay-per-use: engine USD 0.045/min plus voice plus model; outbound and agent-studio flows always metered [vendor help article] | Pricing is confusing enough that guides contradict each other; no independent quality data |
| **Podium AI Employee** (business-messaging suite) | Calls, text, email, web chat, social in one inbox; replies to new leads at once; qualifies; books; reminders; re-engages past customers [vendor] | Its own inbox, calendar and customer records | Playbooks; plain-language feedback; a sandbox for testing changes [vendor] | "AI Studio" with escalation rules | Not published; base plans reported at USD 399 to 599/month with the agent as an add-on [not verified] | "Voice AI struggles with handling fast talkers or people who interrupt a lot" [user, review site]; cost, annual auto-renewal and cancellation complaints [user summaries] |
| **Ruby** (human answering service with AI assistance) | People answer; AI adds transcripts, sentiment and call-flow help | Common CRMs | Assisted | App and portal | USD 250/month for 50 minutes up to USD 1,725 for 500 [competitor reading of the public page, 2026-11] | Cost per minute; overage unpublished |
| **Hearth "Harper"** (inside a contractor financing tool) | Answers, flags urgency, syncs to the app, follows up financing applications [vendor] | Hearth's quotes, contracts and financing | Free setup call | App summaries | Not published | Vendor material only |

Two general voice-agent platforms that agencies build on (Vapi, Retell, ElevenLabs, Bland, Twilio)
are covered in `docs/research/2026-11-12-managed-platforms.md` and are not repeated.

**What the table shows.** (a) The suites win on booking because they own the schedule; the
stand-alone products win on set-up time and price. (b) No product names suppliers, subcontractors,
inspectors or neighbours as callers; all are built for "a homeowner who wants a visit". (c) None
advertises negotiation; none advertises a read-back; one (Housecall Pro) offers the owner a switch
to hide that the agent is an AI. (d) Independent reviews of the voice agents hardly exist; nearly
every performance figure is the vendor's own.

## 3. "AI employee" and business-agent products

| Product | What it really delivers | Limits | Price |
|---|---|---|---|
| **Marblism** (seven named agents: assistant, social, leads, SEO, receptionist, website, legal drafts) | Drafts and scheduled routine work; each agent "checks in daily" for the owner to approve [competitor review, 2026-11-17] | 50 "hours of AI work" a month shared by all agents; 10 to 30 minutes a day of owner review; takes no payments; lead-generation results are the main disappointment; loses context on multi-step instructions [competitor paraphrase of user reviews] | USD 24/month yearly, USD 44 monthly |
| **Sintra** (twelve "helpers") | Content and task helpers linked to about 15 apps | A fixed credit pool; reviewers say both this and Marblism "suggest, but don't execute" [competitor] | About USD 39 for one helper, USD 97 for all [older coverage; not verified] |
| **Lindy** (assistant across inbox, calendar, meetings; a texting interface; computer use for apps without a connector) | Inbox triage, drafting, scheduling, meeting notes; workflows the owner builds | The free plan and published credit numbers were removed in 2026; billing complaints on a review site [third-party reviews; not verified in detail] | USD 49.99, 99.99, 199.99 a month |
| **QuickBooks agents** (payments, accounting, customer, payroll, sales tax, business tax in beta) | Drafts invoice reminders the owner reviews; categorises and reconciles; flags errors; finds leads in the inbox and drafts follow-ups; "each agent pauses where human review is essential" [vendor; trade press] | Works only inside the vendor's own books; the "12 hours a month saved" figure is the vendor's | Bundled in the accounting plans |
| **Suite assistants** (Jobber Copilot; Housecall Pro's analyst, coach, marketing, help and accountant assistants; ServiceTitan Atlas) | Plain-language questions over the business's own data, advice, drafted marketing; Atlas is described as able to take actions in the suite [vendor, trade press] | Read-and-advise more than act; no independent assessment found | Mostly included in the plan |
| **General computer-use agents** (ChatGPT agent, Claude Cowork and browser extension, Gemini, Manus, Comet) | Operate a browser or desktop for the owner: forms, look-ups, cross-tab work | One vendor-run capability test (2026-08) scored the best at 18 of 20 and found **transactions the weakest category (average 0.43 of 2)**; a university report tested five agents (results not retrieved). In short: good at gathering, unreliable at paying, booking and submitting [third-party; one is a vendor] | USD 20 to 200 a month |
| **Self-hosted personal agents** (OpenClaw, Hermes Agent) | An always-on assistant the owner messages; inbox, follow-ups, a morning briefing, scripts and browser | Broad account and machine access is a serious attack surface; vulnerabilities were recorded in 2026 [secondary sources; not verified against the vulnerability database]; always-on use produces unpredictable bills | Free software plus model usage |

**Reading.** The honest state of the "AI employee" is a drafting-and-suggesting assistant with a
daily approval ritual. The products that act without asking are the weakest at the consequential
step. The pattern that works, across QuickBooks and Marblism alike, is *draft, show, approve, then
send*, which is the approvals inbox this project already plans for phase 3. The owner agent should
be sold as "it prepares everything and you say yes from your phone", not as autonomy. The evaluation
of Hermes Agent as its runtime (Q-44) should weigh the security findings above before anything else.

## 4. Feature frequency, with this project's status

Frequency across the thirteen receptionist products in section 2: **table stakes** = most have it;
**differentiator** = a few have it and sell on it; **nobody does well** = absent or reported broken.

| Capability | Market | This project |
|---|---|---|
| Answers every call at once, several at a time, 24/7 and after hours | Table stakes | Planned K2 (functions 6, 21, 30). Kernel built (simulation); no voice transport exists |
| Lead capture and qualification | Table stakes | Built (simulation): `create_lead`, function 19 |
| Booking on a real calendar during the call | Table stakes; best in the suites | Built (simulation): `book_appointment`, `find_appointment_slots` on an internal calendar. External calendar sync: lacks (Q-15, adapter seam only). Appointment types start as `draft` (Q-26) |
| Urgent keyword detection with transfer or text alert | Table stakes | Screen and urgent task built (simulation), function 10. Alert and transfer: planned K2; today no alert is sent (Q-29) |
| Live transfer to a person | Table stakes | `transfer_to_human` emits the action (simulation); never run on a carrier |
| Warm transfer with a briefing; try several numbers in turn | Differentiator (Rosie, Goodcall, Smith.ai) | Lacks |
| Summary, transcript and recording per call, pushed to the owner | Table stakes | Transcript and inspection pages built (simulation). Recording off by default (Q-19). Push to the owner: lacks before phase 3 |
| Text-back to a missed or hung-up caller | Table stakes | Planned K2 (functions 1, 26); outbox only |
| Text to the caller during or after the call (link, confirmation) | Common | `request_confirmation_message` built to an outbox (simulation); nothing can send |
| Photo intake by text | Rare | Planned in the capability catalogue, section 1 ("K2 with messaging") |
| Spam and robocall screening that does not bother or bill the owner | Table stakes | Catalogue section 6 planned. Today every wrong number raises an owner task (limitation L-18) |
| English and Spanish | Table stakes | Lacks. English only; other languages become a callback (Q-05), and code does not enforce even that (L-16) |
| Recognises a returning caller | Common in suites | Partly built (simulation): `get_my_appointments` by caller ID; no greeting by name by design |
| Same-day onboarding from website and Google listing | Table stakes for stand-alone products | Lacks. Facts are hand-written configuration |
| Practice calls and a test studio for the owner before go-live | Differentiator (Smith.ai, Goodcall, Podium) | Simulator and evaluation harness are built for developers (simulation); nothing owner-facing |
| Plain-language changes by the owner, with versions and roll-back | Differentiator (Goodcall, Podium) | Lacks; nearest is the phase 3 owner agent |
| Owner mobile app | Common (Rosie, Sameday, Jobber, Quo) | Lacks; a read-only inspection UI exists |
| Dashboard of booked jobs and revenue; weekly metrics | Common | Lacks |
| Outbound follow-up: estimate chasing, reviews, win-back | Differentiator moving to table stakes (Sameday, Avoca, ServiceTitan, Podium) | Planned phase 4a to 4c (functions 2 to 5, 7 to 9, 11 to 15, 18, 20, 22 to 25, 27 to 29); registry and engine rules built as data (`src/domain/automations/`) |
| Instant reply to web, text and lead-marketplace inquiries | Differentiator (Avoca, Sameday, Podium, LeadTruffle) | Planned: function 16 (4a for texts, phase 6 for web). Lead-marketplace intake: lacks |
| Web chat with the same agent | Common | Planned phase 6 |
| Prices or ranges spoken | Mixed; most avoid or give ranges | Built (simulation): only configured prices, with a spoken-claims guard (`src/domain/safety/spoken_claims_guard.ts`) |
| Payment link or payment by phone | Rare (Smith.ai lists it) | Deliberately not by voice; links "later" (catalogue section 1) |
| Reschedule or cancel by the caller | Common in suites | Built (simulation) but in conflict with the design (L-13, L-15); wave 3 changes it to an owner task |
| Read-back of details and a server-checked confirmation before commit | **Nobody advertises it** | Built (simulation): the confirmation protocol, wave 2 |
| Says "I don't know" and promises follow-up rather than guessing | Nobody does well (the top worry in every buyer's guide) | Built (simulation): invariant 2, `get_business_info`, fact ledger |
| Controlled fallback when the model or database fails | Nobody states it | Built (simulation): fixtures `llm_outage`, `db_outage`; spool and replay |
| Chasing an urgent alert until a person acknowledges it | Nobody states it; a public 30-day test lost two emergencies this way | Lacks |
| Audit trail of what was said, on which fact, under which approval | Nobody | Built (simulation): append-only audit, `docs/database_roles.md` |
| Negotiation within an owner-approved policy | **Nobody** (one template page and two hackathon projects) | Built (simulation): `evaluate_offer`, `src/domain/pricing/`; live in K2 once a policy is approved (D-017) |
| Supplier, subcontractor, inspector and neighbour calls handled as such | Nobody | Planned K2 as messages (catalogue sections 4 and 5) |
| Outbound calls to suppliers for stock, price and lead time | Nobody as a product | Planned phase 4 (catalogue section 7) |
| Owner-facing agent that acts with approvals | Emerging; mostly drafts | Planned phase 3 (D-016); approval states exist as domain code (`src/domain/approvals/`) |
| Handling interruptions, fast talkers, noisy lines, addresses and emails | Nobody does well | Not built; nothing about voice has been measured |

## 5. Where the market fails, with evidence

1. **Voice agents fail grounded tasks far more often than text agents.** A peer-reviewed benchmark
   (tau-Voice, 278 tasks, March 2026, presented at a 2026 machine-learning conference) found the best
   voice agents completed 31 to 51% of tasks on clean audio and 26 to 38% under realistic audio,
   against 85% for a reasoning model over text; 79 to 90% of failures came from agent behaviour, and
   the authors name the errors: spelling a name when authenticating, asking for confirmation before
   an irreversible change, keeping track of a multi-part request [independent]. The benchmark's
   maintainer later reported the best voice model at 67% [vendor of the benchmark; indicative].
   *Consequence:* a server-side read-back and commit is the right answer to the named failures, and
   a kernel accepted over text says little about how it performs over voice.
2. **Booking is the weakest task even by a vendor's own numbers.** One vendor's published benchmark:
   55 to 75% of bookings completed directly on the calendar, 80 to 92% when a texted booking link is
   the fallback; a booking call averages about 15 exchanges [competitor's own data, 2026-10].
3. **Rigid intake.** "A form with a voice"; "a booking with no idea what it's for" [user, via
   competitor]. The suites inherit their booking form's questions.
4. **Wrong or invented answers when the facts are thin.** Every buyer's guide names confident wrong
   answers on price and coverage as the most dangerous failure; a former service adviser: "The
   client now has an inaccurate quote for work"; a builder of call-centre systems: "I wouldn't let an
   LLM go near doing a quote" [user, public forum]. A business was held to its chatbot's wrong fare
   advice by a Canadian tribunal [reported; widely cited].
5. **Callers hang up on a machine that hides what it is, and on a slow one.** A public 30-day test
   at a three-engineer heating firm: 214 calls, 89 bookings or call-backs, 41 hang-ups inside ten
   seconds (19%); posing as a person raised hang-ups, disclosing the AI in the first sentence and
   offering a person within 15 seconds lowered them [third-party write-up, product unnamed, undated;
   one case]. A builder reported "2.5s+ silent periods" from stacked delays [user]. A measurement
   quoted second-hand put median time to first audio at the caller's ear at 1.3 to 1.7 seconds
   across five platforms, about half a second worse than the platforms' own logs [not verified].
6. **Urgent calls reach nobody.** In the same test, two real emergency call-outs went unanswered
   because nobody looked at the dashboard until Monday.
7. **Addresses, names and emails.** A caller "fired a plumber whose AI receptionist couldn't
   understand my address"; a voice-bot builder: no transcriber "is going to reliably transcribe most
   emails correctly" [user].
8. **Upset or frightened callers.** The agent keeps trying to book; it "can lose you the sale"
   [same 30-day test; vendor article on five caller types].
9. **Billing surprises.** Per-call and per-minute charges, paid transfers, spam counted, 30 days'
   notice, charges after cancellation [user, Smith.ai reviews; pricing pages].
10. **It is only as good as its upkeep.** Vendors themselves recommend about 15 minutes a week of
    transcript review; owners who do not do it get the failures above.

### Where this project's caution could make it worse, and what to do

| Risk from the caller's or owner's side | Why it bites | What to do |
|---|---|---|
| A long opening (AI disclosure, recording notice, business name) | The 19% hang-up figure is inside ten seconds | One sentence under six seconds that names the business, says it is an AI assistant and offers help. Put any recording notice in the same sentence. Offer a person as soon as one is asked for. Measure hang-ups in the first ten seconds from day one |
| Read-back on everything makes a 15-exchange booking longer | Callers are on a job site or in a car | One combined read-back per commit (name, address, time in one breath), never one per field. Use the texted confirmation as the second check instead of a second spoken one. Set a budget: a simple booking in under two minutes, measured |
| Draft bookings and owner tasks instead of a booked visit | "Which is all an answering machine would do" | At go-live at least one appointment type (the estimate visit) must be in `act` mode with real availability rules; make this a go-live checklist item, not a later tuning step |
| "I don't have that information" too often | "It couldn't answer the question", so the caller rings a competitor | Track the unknown rate per call and per topic; show the owner the week's unanswered questions with a one-tap way to supply the answer; aim for a complete fact sheet before go-live (section 7) |
| No price ever spoken for construction work | Callers ask "roughly how much" first | Ask the client for ranges he will stand behind (Q-25) and speak them with the fixed line; this is a revenue item, not a nicety |
| Owner approval on every negotiated deal | A buyer on the phone will not wait a day | Alert the owner at once with accept, counter, decline in one tap; tell the caller when to expect the answer; allow a policy version under which deals at or above target close on the call (Q-27 already asks this) |
| Changes to a visit become owner tasks (wave 3) | Every suite lets a caller move a visit | Keep the task, but send a texted code so the change can complete on the same call (the catalogue's "step-up in K2"); do not ship the task-only form as the end state |
| English only | Spanish is on the USD 49 plan elsewhere | See item 8 in section 8 |
| Robotic or delayed speech from extra server checks | The spoken-claims guard and the reply judge both sit in the turn | Give the voice bake-off a caller-side latency budget (first audio under about one second at the ear, measured over a real phone line) and treat a miss as a release blocker; speak a short code-owned acknowledgement while tools run |
| Every wrong number becomes a task | An owner who sees noise stops reading | Record without a task (L-18) and put the count in the daily digest |

## 6. Onboarding and day two

**What the best products do** [vendor pages]:

- *Facts in:* read the Google listing and website (Rosie, Goodcall); read the account's services and
  booking settings (Jobber, Housecall Pro); a builder agent interviews the owner by text or voice and
  writes the greeting, questions and steps (Goodcall); uploaded documents and policies on a higher
  plan (Rosie).
- *Proof before go-live:* practice calls on tricky cases with the results shown (Goodcall);
  simulated scenarios and test calls with suggested fixes (Smith.ai); a sandbox (Podium).
- *Phone:* keep the number and forward it, all calls or only unanswered after some rings or after
  hours (Jobber); a new local number is offered as well.
- *Day two:* a text and email per lead (Goodcall); summary, transcript and recording per call
  (nearly all); a mobile app (Rosie, Jobber, Sameday); flag a bad call and say what to change, with
  roll-back (Goodcall); a dashboard of jobs booked and revenue (Housecall Pro); custom weekly metrics
  (Goodcall). I found no vendor documenting a scheduled daily or weekly digest by that name
  [not verified]; the dashboards stand in for it.

**Recommended onboarding for this project (one working day, no engineer needed by the end).**

1. **Draft the fact sheet from public sources.** An importer reads the business's website and
   public listing and proposes entries for `config/business/`: name, hours, services, area,
   licences. Every proposed fact is marked *unconfirmed* and is not speakable.
2. **A 20-minute owner interview** (text or voice) that walks the open questions in order of caller
   impact: hours and timezone (Q-04), services and jobs refused (Q-02), area (Q-03), who takes a
   transfer and when (Q-12), what counts as urgent and how he is alerted (Q-06, Q-29), appointment
   types and which book without him (Q-26), ranges he will have said aloud (Q-25), languages (Q-05).
   Each answer confirms or replaces a drafted fact. This keeps invariant 2 intact: the scrape only
   saves typing; the owner's confirmation is what makes a fact speakable.
3. **A readiness score** that says in plain words what the receptionist cannot yet do ("cannot book:
   no availability rules", "cannot transfer: no number"), computed from the configuration schema.
4. **Ten practice calls** run by the existing simulator and evaluation harness against the
   confirmed facts (a quote request, an emergency at night, a price question with no range, a
   supplier changing a delivery, an angry caller, a wrong number, a caller who changes the time
   mid-sentence, a caller who asks if it is a robot, a hard address, a request for a person), with a
   one-page result the owner reads. Then **three calls he makes himself** to a test number.
5. **Forwarding set-up with a test,** starting with unanswered and after-hours calls only (the
   reversible option the plan already recommends, Q-14), and a written "how to turn it off in ten
   seconds" card.
6. **A go-live checklist** he signs: facts confirmed, one appointment type in `act` mode, transfer
   number answered a test, alerts received on his phone, fallback heard once (kill the model in the
   test and hear the call-back capture), disclosure wording approved.

**Recommended daily experience.**

- *Per call, at once:* a text to the owner with who, what, where, how urgent, what was promised and
  a link to the transcript. Urgent calls use a different channel or sound and **repeat until
  acknowledged**, then fall to a second contact.
- *Daily, one message at a set time:* calls taken, visits booked, leads waiting on him, promises due
  today (call-backs the agent promised), questions it could not answer, spam and wrong numbers as a
  count. Reply-to-act where an approval is waiting.
- *Weekly:* calls, bookings, leads by source, median answer time, hang-ups in the first ten
  seconds, transfer success, the top five unanswered questions with a prompt to supply answers, and
  any call where a fallback fired. This is the report no competitor documents and it turns the
  project's audit trail into something the owner sees.
- *Corrections:* the owner replies to any summary with "that was wrong, we do not do roofs"; the
  system proposes the configuration change, re-runs the practice calls, and applies it on his yes.

## 7. Trust and safety practices worth copying (practice, not legal advice)

- **Say it is an AI in the first sentence, and never deny it.** The public test above found this
  lowered hang-ups; laws cited in the sources (Utah on request, California for sales bots, an FCC
  ruling that AI voices count as artificial for outbound-call consent) point the same way. One
  competitor offers a switch to hide it; do not copy that. This project's default (Q-20) is right.
- **Recording notice in the same breath,** and treat every call as needing all-party consent until
  the jurisdiction is known (Q-18). Keep recording off until the client decides (Q-19); offer the
  owner transcripts and summaries meanwhile.
- **A person on request, early.** State the option in the opening or grant it the first time it is
  asked; when no one is available say so and give a time for the call-back. Never loop.
- **Emergencies:** fixed wording spoken by code, advice to call the emergency services for danger to
  life, no diagnosis, an urgent alert that is chased until acknowledged, and a test of that path on
  the go-live checklist. Owner-chosen keywords (as Jobber offers) on top of the built-in lexicon.
- **Prices as ranges with a fixed caveat,** never a figure the data does not hold; an agreement is
  "subject to confirmation". Already the project's rule.
- **Complaints:** acknowledge, record exactly, do not argue or admit fault, offer a person, raise a
  high-priority task, and tell the caller what happens next and when. Train the upset-caller case as
  its own practice call.
- **Outbound consent:** texts before calls, consent recorded and checked per send, a stop word that
  ends everything, the sender responsible for the list. Vendors push this onto the customer
  ("the user is responsible for consent"); the project's engine rules 4 and 5 are stronger.
- **Spam marked, not argued with;** the owner can mark a number so it never rings again.
- **Billing honesty:** a flat price with no charge for spam, wrong numbers or transfers removes the
  market's loudest complaint.

## 8. The top 12 things this project is missing

Ranked by effect on the client's revenue or the caller's experience.

| # | Missing | Evidence | Smallest first version | Phase |
|---|---|---|---|---|
| 1 | **A measured, natural voice path** (time to first audio at the caller's ear, barge-in, noisy mobile, addresses) | Hang-ups in ten seconds; "2.5s+ silent periods"; interruption complaints; tau-Voice | A bake-off scored from the caller's side over a real phone line with a pass mark (first audio about one second, clean barge-in, 20 hard addresses and names), using the existing fixtures as scripts | K2, first task; add a voice-layer check to K1 acceptance criteria |
| 2 | **Instant owner alert and per-call summary on his phone** | Table stakes; two emergencies lost because nobody looked at a dashboard | One outbound text per call to one owner number from a template; urgent ones repeat until acknowledged, then a second contact | K2 (do not wait for phase 3) |
| 3 | **Transfer that works and fails gracefully** (briefing, second number, back to the agent on no answer) | Table stakes; waterfall and warm transfer are selling points | Cold transfer to one number with a timeout that returns the caller to the agent, which takes the call-back and alerts the owner; add a spoken one-line briefing next | K2 |
| 4 | **Bookings that are booked** (an `act` appointment type at go-live; sync with the calendar he really uses) | "All an answering machine would do"; suites book to the board | Estimate visit in `act` mode with availability rules; one-way push of booked visits to his calendar through the adapter seam | K1 wave 3 (types), K2 (live, sync) |
| 5 | **Missed-call and hang-up text-back** | Table stakes; texted link lifts booking completion from 55-75% to 80-92% by one vendor's data | One text for a call that ended before a need was captured; replies come back to the same kernel | K2 (functions 1, 26) |
| 6 | **Onboarding in a day** (draft facts from public sources, owner interview, readiness score) | Table stakes for stand-alone products | A script that proposes `config/business/` entries marked unconfirmed, plus a fixed interview checklist over the open questions | Before K2 go-live |
| 7 | **Owner-facing practice calls and a go-live checklist** | Smith.ai, Goodcall, Podium sell on it | Ten scenarios run through the existing harness with a one-page result; three real test calls | End of K1 (harness exists), used at K2 go-live |
| 8 | **Spanish, or at least a code-enforced language hand-off** | On every plan at Rosie and Smith.ai; L-16 | Detect a non-English opener in code and speak one fixed bilingual line promising a call-back, with a task; full Spanish after the English path passes | K2 (hand-off), after K2 (Spanish) |
| 9 | **Texting during the call** (confirmation, a link to send photos, the address pin) | Rosie texts during calls; photos matter for construction quotes | Send the confirmation text on the call; one reply address for photos that attaches to the lead | K2 with messaging |
| 10 | **The owner's correction loop** (flag a call, say what to change, see the test re-run, roll back) | Goodcall, Podium; "cannot be trained" was a top Jobber complaint | Reply to a summary with a correction; it becomes a proposed configuration change the owner approves after the practice calls pass | Phase 3; a manual version in K2 |
| 11 | **Quiet handling of spam and wrong numbers, with a daily digest and weekly report** | Spam is about one in five engaged calls by one vendor's data; L-18 | No task for a wrong number or spam; counts in one daily message; a weekly report from data already stored | K2 |
| 12 | **Instant reply to written and marketplace leads, and web chat** | Avoca, Sameday, Podium, LeadTruffle sell on speed-to-lead | A forwarding address that turns an emailed lead into a lead record and one text reply | Phase 4a (function 16), phase 6 |

Not on the list, on purpose: a mobile app (texts and the correction loop cover the first year),
payment by phone (rare, and against invariant 6), call scoring of human staff (a product for call
centres), and field-service suite integrations (one deployment with its own CRM does not need them
until the client names a tool he already uses).

## 9. The top 8 ways to be clearly better than the market

1. **"It never tells a caller something untrue."** Facts only from confirmed data, a guard on spoken
   prices and terms, and an honest "I'll have someone confirm that". Build on: invariant 2, the fact
   ledger, the spoken-claims guard. Prove it: publish to the owner a weekly count of statements
   checked and questions deferred, and run a standing price-probe test.
2. **Details right the first time.** One combined read-back, confirmed by the server before
   anything is committed, plus a texted copy. This answers the named tau-Voice failures and "a
   booking with no idea what it's for". Build on: the wave 2 confirmation protocol.
3. **No lead lost, and no emergency unseen.** Controlled fallback when a provider fails, a spool
   that replays once, and urgent alerts chased until a person acknowledges. Build on: fixtures
   `llm_outage` and `db_outage`, the urgent task; add the acknowledgement chase (item 2 above). Test
   it on the go-live checklist where the owner can hear it.
4. **Honest about what it is, quick to give a person.** AI stated in the first sentence, never
   denied, a person or a timed call-back on request, upset callers handled as their own case. The
   one public test supports this as better for conversion as well as for trust.
5. **It can negotiate, inside the owner's rules.** No competitor offers it; forum opinion says a
   model should not go near a quote. A policy with list, target and floor decided in code, proposals
   the owner confirms in one tap, and a floor that probing cannot recover is a real capability for
   the resale side. Build on: `evaluate_offer`, `src/domain/pricing/`, the floor-probe regression.
6. **It understands a builder's whole phone, not only new customers.** Suppliers changing a
   delivery, a subcontractor's delay, an inspector's appointment, a neighbour's complaint: recorded
   exactly, read back, routed with the right urgency, nothing agreed. Later, outbound calls to
   suppliers that gather stock, price and lead time. Build on: catalogue sections 4, 5 and 7.
7. **Everything on the record, and the owner approves what matters.** Each commitment traceable to
   the fact, the confirmation and the approval behind it; money and changes go through an approvals
   inbox on his phone. Build on: the append-only audit, `src/domain/approvals/`, the phase 3 plan.
   The "AI employee" market shows draft-show-approve is what owners will actually trust.
8. **It gets better every week from its own gaps.** The questions it could not answer come back to
   the owner as a short list to fill in, each correction is tested on the practice calls before it
   goes live, and the price is flat with no charge for spam or transfers. Build on: `unknown`
   handling, the simulator and evaluation harness, items 6, 7, 10 and 11 above.

## 10. Positioning

A phone agent and back office built for one building and resale business, not a generic booking
bot: it answers every call as an AI and says so, speaks only facts the owner has confirmed, reads
details back before anything is booked, hands urgent calls to a person and keeps alerting until
someone responds, and keeps the lead even when a provider is down. Unlike the receptionists sold to
trades today, it knows that half a builder's calls are suppliers, subcontractors and inspectors, it
can bargain over a product inside limits the owner sets and approves, and it leaves a record of
every promise it made and why. It will not be the cheapest way to stop missing calls; it is the one
an owner can trust with his name, his prices and his calendar.

## 11. Five findings that most change the plan

1. **Text-layer acceptance does not predict voice.** Voice agents complete roughly a third to
   two-thirds of grounded tasks that the same class of model completes at 85% in text. K1's real-model
   evaluation is over text; K2 needs its own pass mark over a real phone line before any caller hears
   it, and the kernel's server-side confirmation is the right design for the failures the benchmark
   names.
2. **The owner's alert cannot wait for phase 3.** A text per call and a chased urgent alert are
   table stakes, and the absence of exactly this lost two emergencies in the one public field test.
   Move a minimal owner notification into K2.
3. **Draft-by-default booking will read as "an answering machine".** At least one appointment type
   must really book at go-live, with a texted confirmation, and changes should complete on the call
   with a texted code rather than end as tasks.
4. **There is no onboarding path, and the market's is under a day.** A fact importer plus an owner
   interview plus practice calls is cheap because the simulator and evaluation harness exist; without
   it the receptionist will say "I don't know" often enough to lose callers.
5. **The differentiators are real and unoccupied; the price anchor is low.** Nobody offers
   negotiation, supplier and subcontractor handling, read-back or an audit trail; small-business
   products cost USD 49 to 300 a month. The plan should bring the supplier and negotiation work
   forward in K2 as the reason to choose this product, and stop competing on anything the USD 149
   product already does adequately beyond matching it.

## 12. Not verified

Jobber Receptionist's price (the vendor's pricing page says USD 99 a month; a competitor says USD 29
for 30 conversations); ServiceTitan's per-call price; Housecall Pro, Avoca, Podium and Hearth prices;
Marlie's features and price; languages for Jobber, Quo and Housecall Pro; the second-hand latency
measurements (1.3 to 1.7 seconds at the ear; 720 ms and 850 ms medians); the results of the
university agent report; vulnerability identifiers for the self-hosted agents; whether any vendor
sends a scheduled daily or weekly digest; anything behind a sign-in. No product was called or
tested by me. No contractor thread on Reddit could be retrieved; forum quotes from the Jobber
community come through search snippets and one competitor's article and may predate product updates.

## 13. Sources (all accessed 2026-11-21)

Vendor pages
- https://www.getjobber.com/features/ai-receptionist (undated)
- https://www.getjobber.com/pricing/ (undated)
- https://www.housecallpro.com/features/csr-ai/ (undated)
- https://servicetitan.com/features/pro/voice-agent (undated)
- https://www.avoca.ai/ (undated)
- https://heyrosie.com/pricing (undated)
- https://www.goodcall.com/ and https://www.goodcall.com/pricing (undated)
- https://smith.ai/ai-receptionist and https://smith.ai/pricing/ai-receptionist (undated)
- https://www.podium.com/product/ai-employee (undated)
- https://help.gohighlevel.com/support/solutions/articles/155000006652 (rates effective 2026-05-20)
- https://gethearth.com/7-reasons-your-ai-receptionist-isnt-working-and-the-fix-for-each/ (2026-07-03)
- https://sierra.ai/blog/tau-voice-benchmarking-real-time-voice-agents-on-real-world-tasks (via search; maintainer's update)

Competitor-written analyses (read for facts they cite, not for their verdicts)
- https://www.usecarly.com/blog/jobber-ai-receptionist/ (2026-10-21)
- https://www.getnextphone.com/blog/sameday-ai-review (2026-11-15)
- https://www.getnextphone.com/blog/ai-answering-service-downsides (2026-10-05)
- https://aiassistant.co/blog/five-callers-that-break-ai-receptionists (2026-08-28)
- https://crevio.co/blog/marblism-review (2026-11-17)
- https://www.webvise.io/blog/ai-receptionist-build-vs-buy (2026-06-22)
- https://www.techloy.com/8-best-ai-receptionists-for-home-services-in-2026/ (via search)
- https://www.cloudtalk.io/blog/rosie-ai-review/ (2026-09-09, via search)
- https://www.beside.com/blog/housecall-pro-ai-phone-answering (via search)

Independent or third-party
- https://arxiv.org/abs/2603.13686 (tau-Voice, 2026-03; via search and a citing article)
- https://contractortoolstack.com/software/smith-ai/ (updated 2026-05-08)
- https://www.lilachbullock.com/ai-phone-receptionist-30-day-test/ (undated)
- https://news.ycombinator.com/item?id=47487536 (2026; first 100,000 characters read)
- https://decodo.com/blog/agentic-capability-report (2026-08, via search; the publisher is a vendor)
- https://cltc.berkeley.edu/wp-content/uploads/2026/06/AgentWatch.pdf (2026-06, via search; results not retrieved)
- https://www.techradar.com/pro/software-services/jobber-crm-review (2026-06, via search)
- https://www.dlapiper.com/en-cl/insights/publications/2026/01/ai-disclosure-laws-on-chatbots-are-on-the-rise-key-takeaways-for-companies (2026-01, via search)
- https://www.accountingtoday.com/news/intuit-debuts-ai-agents-for-quickbooks (via search)
- https://www.servicetitan.com/podcasts/mastering-servicetitan/henry-cheng-interview (via search; per-call price)

User forums and review sites (via search snippets; direct fetch refused)
- https://community.getjobber.com/discussions/operations-forum/what-do-customers-think-about-jobbers-ai-receptionist/9584
- https://community.getjobber.com/discussions/operations-forum/i-love-the-ai-receptionist-even-though-it-isnt-quite-what-i-really-need-yet-/7720
- https://community.getjobber.com/discussions/operations-forum/jobber-ai-receptionist/2735
- https://www.g2.com/products/podium/reviews

Searches that returned only summaries (pricing of Quo, Allo, Lindy, Sintra, Ruby, Marlie,
LeadTruffle, OpenClaw and Hermes Agent) are reflected in the tables with their caveats.
