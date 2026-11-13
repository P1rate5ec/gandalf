# AI receptionists and front-office AI for trades and home services, state as of 2026-11-13

Method note: roughly 20 searches/fetches. Many pricing pages are gated (Avoca, Netic, Podium, Housecall Pro voice) and most review content is from competing vendors or affiliates, so treat third-party pricing as approximate. Numbers from vendors are labelled vendor-reported.

## 1. What does each product complete end to end on a call, and what does it hand to a human?

### Takeaway
The trades-specific products (Avoca, Sameday, Netic, Broccoli, Hatch, Podium "Larry", ServiceTitan Voice Agent, Housecall Pro CSR AI, Jobber Receptionist) all book into a real field-service system or calendar, triage emergencies by keyword or rules, and warm-transfer or alert a human. Generic receptionists (Rosie, Goodcall, Smith.ai, Upfirst, My AI Front Desk, Dialzara) mostly take messages, book via calendar, and text links. Public detail on quoting and payment is thin everywhere. Numa is an auto-dealership product, not this niche (dropped).

### Cited Findings
- Avoca: answers inbound leads, books jobs directly into CRM systems, follows up on outstanding estimates and revives unsold ones, runs marketing campaigns, "generates demand based on real-time technician capacity". Partners named: ServiceTitan, Nexstar Network, Clover — [Pulse 2.0](https://pulse2.com/avoca-125-million-raised-at-1-billion-valuation-to-power-services-economy-with-ai/). Third-party sources say it writes appointments and transcripts into ServiceTitan and books onto the dispatch board by tech availability (affiliate/competitor sources, unverified) — [b2bsalestools search result on Avoca](https://b2bsalestools-com.pages.dev/tools/avoca/)
- Sameday AI (HVAC focus): qualifies no-heat/no-cooling emergencies, splits residential vs commercial, routes maintenance/emergency/install differently, transfers true emergencies to the on-call tech per dispatch rules, books maintenance and estimates into the schedule, can mention add-ons after booking. Certified ServiceTitan app; also Housecall Pro, Service Fusion, Jobber, FieldPulse — [Sameday HVAC page](https://sameday.ai/industries/hvac)
- Netic: three modules. "Convert" handles inbound calls, texts, web chat and third-party leads 24/7 and books into field service systems such as ServiceTitan, using a real-time capacity engine before confirming; "Cultivate" runs predictive outbound SMS/email/call campaigns (maintenance plans, warranty renewals, replacements); "Empower" is analytics. Targets multi-location contractors — [Sacra](https://sacra.com/c/netic). In Aug 2026 Netic announced a deal with American Residential Services where Netic agents are built into ARS's platform and human specialists keep handling harder interactions (press release syndicated, aggregator-reported) — [Webull syndicated news](https://www.webull.com/news/15378916385301504)
- Broccoli: agents answer calls and book appointments, follow up on estimates, renew service memberships, reconnect with past customers, gather home/equipment/service-history info before a visit, and flag missed follow-ups after. Paid press release, so vendor-reported — [Finanzwire press release](https://finanzwire.com/press-release/broccoli-raises-52m-led-by-khosla-ventures-to-help-home-services-businesses-book-more-jobs-and-keep-customers-So2mNmsdWQy)
- Hatch (acquired by Yelp, announced Jan 2026): checks real-time availability and books or reschedules during the call; warm-transfers to a human with context; real-time ServiceTitan and AccuLynx sync; logs notes, dispositions, transcripts to CRM. The page does not say how pricing questions are answered — [Hatch call handling](https://www.usehatchapp.com/solutions/call-handling)
- Podium "Larry" (home-services AI Employee; the old /ai-employee/home_services URL redirects to it): books onto the dispatch board checking tech availability and the price book, quotes prices and presents the service fee upfront, filters urgent calls and routes emergencies (e.g. gas leak) to dispatch, texts maintenance members to book seasonal visits. Page does not describe payments — [Podium Larry page](https://homeservices.podium.com/ai/larry). The name "Jerry" in the brief did not appear; I did not verify whether Larry replaced it.
- ServiceTitan AI Voice Agent (inside Contact Center Pro): recognises customers from ServiceTitan data, checks real-time capacity, books jobs, confirms and reschedules; admins set per job type whether the agent may book, reschedule or cancel; live-escalation paths with context; call classification, sentiment, summaries — [ServiceTitan voice agent page](https://www.servicetitan.com/features/pro/contact-center/voice-agents), [ServiceTitan help: global settings](https://help.servicetitan.com/commercial/docs/configure-voice-agent-global-settings-in-contact-center-pro). Customers are responsible for call-recording and AI-disclosure law compliance (same help source family).
- Housecall Pro CSR AI: can book jobs and estimates, reschedule and cancel, each a separate permission; checks tech availability; if it cannot book it texts the owner and posts to the inbox. Escalation during hours: forward to a number, forward to a paid HCP Assist human agent, or end politely and send notes. After hours: call/text/private note. Emergency handling always on (only notification method configurable). Introduces itself as AI at call start. Texting, Spanish and some features are listed as coming soon/alpha; the article is internally inconsistent about booking maturity — [Housecall Pro help](https://help.housecallpro.com/en/articles/9740104-csr-ai-overview)
- Jobber Receptionist: books visits during the call using the account's online-booking settings; otherwise captures a work request or message that becomes a Jobber task; answers service questions from Jobber account data; owner-defined urgent keywords trigger transfer or text alert; texts back callers who hang up; owner can watch and take over text threads. It does not draft quotes (a "Receptionist Companion" for quotes is "coming soon"); the demo does not do real booking or live transfers — [Jobber AI receptionist page](https://www.getjobber.com/features/ai-receptionist)
- Rosie: answers, takes messages by question sets, filters spam, texts booking links; calendar booking and warm/live transfers only on the $149 tier; no native CRM, Zapier only; English and Spanish — [Rosie via Stork.ai (page checked 2026-10-31 per source)](https://www.stork.ai/en/rosie)
- Smith.ai AI plan: AI answers; a live human agent can take over a call for a flat $3 per call; native integrations include Clio and Zapier — [NextPhone (competitor) analysis](https://www.getnextphone.com/blog/smith-ai-pricing)
- Dialzara: 24/7 answering, appointment booking, lead qualification, routing, voicemail transcription, CRM/calendar integration, English and Spanish; outbound, SMS, chatbot are paid add-ons — [Dialzara pricing via search result](https://dialzara.com/pricing/)
- Probook (a16z-backed, $34M Series A): dispatch-centric platform with AI scheduling decisions, booking validation, customer outreach — adjacent to receptionists, used by TurnPoint, Del-Air, others — [Unite.ai](https://www.unite.ai/fi/probook-raises-34-million-series-a-to-bring-ai-into-the-operational-core-of-home-services/)
- Hearth's "Harper" AI receptionist adds financing-application follow-up (vendor content) — [Hearth](https://gethearth.com/7-reasons-your-ai-receptionist-isnt-working-and-the-fix-for-each/)

### Inferences
- Autonomy is gated by the system of record: the AI books only what the FSM/calendar's real-time capacity and job-type rules allow, and everything else becomes a task, message or transfer.
- Per-job-type permissions (ServiceTitan, Housecall Pro) are the common control pattern for "may book / reschedule / cancel".

### Gaps
- Goodcall, Upfirst, My AI Front Desk call-level behaviour was not fetched from primary pages. Netic and Avoca list no named public behaviours beyond marketing. No construction-specific (as opposed to HVAC/plumbing/home-service) entrant was found among sources fetched; Probook and Hearth Harper are the nearest adjacent finds.

## 2. Prices and quotes on the phone; negotiation guardrails

### Takeaway
No source shows any product negotiating price. The pattern is: state owner-configured fixed fees (dispatch/diagnostic fee) or approved ranges, and send anything needing assessment to a human or an estimate visit.

### Cited Findings
- Sameday shares "approved service fees and pricing ranges" and sends repairs/replacements needing assessment to the team for the final quote — [Sameday HVAC page](https://sameday.ai/industries/hvac)
- ServiceTitan agent has a per-account "Dispatch Fee Message": say a fee may apply without an amount, say no fee, or state the configured amount — [ServiceTitan help](https://help.servicetitan.com/commercial/docs/configure-voice-agent-global-settings-in-contact-center-pro)
- Podium Larry quotes prices and presents the service fee upfront using the price book — [Podium Larry page](https://homeservices.podium.com/ai/larry)
- Housecall Pro lets owners define how pricing questions are handled in a Customization tab; custom FAQ/pricing review needs a paid HCP Assist subscription for the human path — [Housecall Pro help](https://help.housecallpro.com/en/articles/9740104-csr-ai-overview)
- Jobber Receptionist creates work requests and does not draft quotes — [Jobber](https://www.getjobber.com/features/ai-receptionist)

### Inferences
- Table stakes: fixed, owner-configured fee statements. Differentiator: price-book-driven quoting (Podium). Discount negotiation: not found in any product.

### Gaps
- No published guardrail text on price/discount negotiation found for any product.

## 3. Booking confirmation, caller identification, change/cancel

### Takeaway
Caller recognition is by FSM customer data (ServiceTitan) or caller ID; changes/cancels are permissioned per job type in the two big FSM-native agents. Read-back and SMS-confirmation specifics were not documented in the sources reached.

### Cited Findings
- ServiceTitan agent recognises customers using ServiceTitan data, confirms and reschedules appointments, and cancel is a separate admin permission — [ServiceTitan voice agent page](https://www.servicetitan.com/features/pro/contact-center/voice-agents)
- Housecall Pro: book, reschedule, cancel as three separate permissions — [Housecall Pro help](https://help.housecallpro.com/en/articles/9740104-csr-ai-overview)
- Rosie texts booking links on the cheapest tier — [Rosie via Stork](https://www.stork.ai/en/rosie)

### Gaps
- Keypad entry, SMS-confirmation links and read-back procedures: not found in primary sources for any product.

## 4. Card payments by voice

### Takeaway
No trades receptionist product in the sources documents taking cards on the call. General voice-AI practice is an SMS payment link or DTMF capture that keeps digits away from the model.

### Cited Findings
- Common patterns: agent texts a Stripe-hosted link while the caller stays on the line; or DTMF capture where the agent gets only the result. Sources warn raw card numbers in transcripts violate PCI DSS. Mostly vendor marketing — [Ainora](https://ainora.lt/blog/ai-receptionist-take-payment-over-phone), [Telnyx](https://telnyx.com/voice-ai-agents/pci-compliant-payments.md), [Simbavoice](https://simbavoice.ai/resources/connecting-voice-agents-to-stripe-for-payments)
- Smith.ai lists a $1.00 per-call "payments" add-on on its live-agent plan (humans), not documented for the AI plan — [NextPhone](https://www.getnextphone.com/blog/smith-ai-pricing)
- Podium Larry page does not describe payment handling — [Podium](https://homeservices.podium.com/ai/larry)

### Gaps
- No trades product with documented in-call deposit capture found.

## 5. Pricing models and price points

### Takeaway
Three models: flat monthly with minute bundles (Sameday, Rosie, Dialzara, My AI Front Desk), per-call (Smith.ai, Upfirst, ServiceTitan), per-seat/unique caller (Goodcall). Enterprise-grade products (Avoca, Netic, Podium, Broccoli) hide price.

### Cited Findings
- Sameday: Launch from $449/mo with 500 min; Scale from $789/mo with 1,000 min; Enterprise custom; overage per-minute/per-message (vendor page; its own blog elsewhere says custom quote) — [Sameday](https://sameday.ai/industries/hvac)
- Avoca: no public price; third-party estimates $1,000-$5,000+/mo (unverified, competitor/affiliate sources) — [search summary of b2bsalestools / getmacha](https://www.getmacha.com/blog/avoca-ai-pricing-explained)
- ServiceTitan voice agent reportedly $2.75 per call and $0.10 per text (third-party, unverified); billing starts when the agent connects regardless of outcome (ServiceTitan help) — [ServiceTitan help](https://help.servicetitan.com/commercial/docs/configure-voice-agent-global-settings-in-contact-center-pro)
- Jobber Receptionist: sources conflict, $29/mo on pricing page vs $99/mo on features page; some say included in Plus; usage limits unstated — [Beside](https://www.beside.com/blog/jobber-ai-phone-answering) and search summary
- Housecall Pro: CSR AI voice price unpublished; chat included in all plans; base plans Basic $59, Essentials $149, Max $299 (annual) — [Housecall Pro pricing](https://housecallpro.com/pricing/)
- Podium: quote-only add-on; third-party estimate Core $399, Pro $599, 12-month contract (unverified) — [Podium home services page](https://homeservices.podium.com/ai/larry), [UseCarly](https://www.usecarly.com/blog/podium-ai/)
- Rosie: $49 (250 min), $149 (1,000 min), $299 (2,000 min), 7-day trial — [Rosie via Stork](https://www.stork.ai/en/rosie)
- Smith.ai AI plan: free 25 calls, $150/75 calls, $270/150, $500/300; overage about $2.17-$3.00 per call; live plan from $300/30 calls — [NextPhone](https://www.getnextphone.com/blog/smith-ai-pricing)
- Goodcall: per agent, by unique callers; tiers reported $59/$99/$199 (Lindy) or $79-$249 (CloudTalk); sources conflict — [Lindy](https://wf.lindy.ai/blog/goodcall-pricing)
- Upfirst: per call, $24.95 to about $299/mo; $1.50 overage on Starter; spam and sub-15s calls not billed — [CloudTalk](https://www.cloudtalk.io/blog/upfirst-ai-receptionist-pricing/)
- My AI Front Desk (now "Frontdesk"): $99/mo ($79 annual), 200 min; $0.25/min beyond — [Capterra/aggregators](https://www.capterra.com/p/10014488/My-AI-Front-Desk/)
- Dialzara: $29 (60 min), $99 (220), $199 (500), $349 (1,000); overage $0.35-$0.45/min; 7-day trial — [Dialzara pricing](https://dialzara.com/pricing/)

### Gaps
- Setup/time-to-live: Avoca estimates conflict (2 days to 8 weeks) from third parties; not found from vendor. Others not found.

## 6. Traction evidence (vendor-reported unless noted)

### Takeaway
Funding is concentrated in a few venture-backed home-services specialists; metrics are mostly vendor claims.

### Cited Findings
- Avoca: over $125M raised (Seed, A, B) at $1B valuation, April 2026; Series B led by Meritech and General Catalyst, Series A by Kleiner Perkins; eight-figure ARR in 2025; expects to book $1B of jobs in 2026; customers include Turnpoint, 1-800-GOT-JUNK?, Goettl — [Pulse 2.0](https://pulse2.com/avoca-125-million-raised-at-1-billion-valuation-to-power-services-economy-with-ai/). One aggregator cites 800+ customers (unverified) — [search summary](https://doolpa.com/news/avoca-125m-1b-valuation-ai-voice-agents-home-services-april-27-2026)
- Netic: $43M total ($20M Series A June 2025; $23M Series B Nov 2025 led by Founders Fund, reported ~$450M valuation); vendor page cites 91% booking rate and $75K average revenue per customer — [Sacra](https://sacra.com/c/netic), [Insurance Journal](https://www.insurancejournal.com/news/national/2025/11/13/847406.htm)
- Broccoli: $52M across Series A and B led by Khosla (round split sources conflict); 1,500+ businesses, 10M conversations, 2.5M appointments, 160 staff; customers Ace Hardware Home Services, Mr. Electric, Authority Brands; one multi-location customer claims 29% revenue rise (vendor-reported) — [Finanzwire](https://finanzwire.com/press-release/broccoli-raises-52m-led-by-khosla-ventures-to-help-home-services-businesses-book-more-jobs-and-keep-customers-So2mNmsdWQy), [Pulse 2.0](https://pulse2.com/broccoli-raises-52-million-across-series-a-and-series-b-led-by-khosla-ventures/)
- Sameday: 4M+ calls answered, 92% booking rate "in most channels", $2.5B revenue sold, 96% satisfaction (all vendor-reported); no funding found — [Sameday](https://sameday.ai/industries/hvac)
- Hatch: about $25M ARR as of Nov 2025, 70% YoY (reported Jan 2026); Yelp announced acquisition Jan 2026, reported $270M-$300M (sources conflict) — [Hatch search results](https://www.ai-market-watch.com/company/hatch)
- ServiceTitan: vendor webinar recap cites 70% booking rate including capacity issues, 90% excluding (April 2026) — [ServiceTitan blog](https://www.servicetitan.com/blog/webinar-recap-ai-virtual-agents-call-booking)
- Podium Larry customer claims (Premier Heating and Air response 12 min to 1 min; others) are vendor marketing — [Podium](https://homeservices.podium.com/ai/larry)
- Probook: $34M Series A (a16z) plus $6M seed (Sequoia); hundreds of locations — [Unite.ai](https://www.unite.ai/fi/probook-raises-34-million-series-a-to-bring-ai-into-the-operational-core-of-home-services/)
- My AI Front Desk: aggregator reports 4.9/5 from 29 G2 reviews (Sept 2026), but one Capterra review scores it low; small sample — [Capterra](https://www.capterra.com/p/10014488/My-AI-Front-Desk/)

### Gaps
- Rosie, Goodcall, Upfirst, Dialzara, Smith.ai customer counts/funding: not found. Sameday funding: not found.

## 7. Customer praise, complaints, reasons for switching off

### Takeaway
Independent first-hand reviews are scarce. What exists points to caller preference for humans, emotional or complex calls, voice quality, and cost unpredictability.

### Cited Findings
- Reddit-roundup (secondary) complaints: awkward on emotional calls, trouble with accents and noisy audio, callers wanting a person — [ciela.ai](https://ciela.ai/blogs/are-ai-receptionists-worth-it-reddit)
- Jobber community: a trades commenter said customers expect a real person; a firewood business reported some clients asking the receptionist to stop using AI (secondary summary; direct page returned 403) — [Jobber community](https://community.getjobber.com/discussions/operations-forum/ai-in-home-services-%E2%80%94-what%E2%80%99s-actually-working-for-you/9635)
- Advice to route upset callers (bills, workmanship) to a human — [Contractor Plus](https://contractorplus.app/blog/ai-receptionists-for-contractors-what-they-can-do-what-they-cant-and-what)
- A small-business test found up-front AI disclosure reduced complaints without reducing bookings (single anecdotal test) — [Lilach Bullock](https://www.lilachbullock.com/ai-phone-receptionist-small-business-test/)
- Vendor-listed failure reasons (Hearth, a competitor): per-call billing spikes, generic scripts, weak emergency detection, robotic voice, no field-service sync (re-entry), unannounced live-agent transfers — [Hearth](https://gethearth.com/7-reasons-your-ai-receptionist-isnt-working-and-the-fix-for-each/)
- Unsourced stat "40% abandon within 3 months" seen in a dental page: do not use — [swissmonkey](https://content.swissmonkey.io/?p=336)

### Gaps
- No direct G2/Capterra/Reddit text for Avoca, Sameday, Netic or Broccoli was retrieved; app-store reviews not searched.

## 8. Table stakes vs differentiators

### Takeaway (inference from findings above)
Table stakes: 24/7 answering; booking into the customer's own calendar or FSM; owner-defined emergency/urgent rules; transfer or alert to a human; transcripts and summaries; call forwarding from the existing number; AI disclosure; English plus Spanish. Differentiators: real-time capacity-aware booking tied to the dispatch board (ServiceTitan-certified: Avoca, Sameday, Hatch, Netic); outbound follow-up on open estimates and membership renewal (Avoca, Netic, Broccoli, Podium); price-book quoting (Podium); per-job-type allow/deny for book/reschedule/cancel (ServiceTitan, Housecall Pro); text-back and human take-over of SMS (Jobber); predictive outbound campaigns (Netic).

### Gaps
- Nothing found specific to a construction firm that also resells products (inventory/product Q&A, quote-to-order). All reviewed products target service dispatch, not retail-style product sales.
