# Failures, attacks and backlash involving customer-facing AI agents (to 2026-11-13)

Method note: about 18 web searches, snippet-level only (no page fetches); no primary court or regulator documents were read. Every item is therefore secondary unless stated. Legal items already in docs/research/2026-11-12-compliance.md (recording-consent state lists, TCPA/FCC 24-17, state bot-disclosure laws, EU AI Act Art. 50, PCI FAQ 1210 basics) are not repeated.

## 1. Wrong prices, invented policies, binding commitments

### Takeaway
Real, documented cases are mostly text chatbots; the only adjudicated one (Air Canada, 2024) cost about CAD 812 but set the principle that the business owns what its bot says. No voice-specific binding-commitment ruling was found. Most famous "deals" (Chevy $1) were never honoured and cost the company reputation, not money.

### Cited Findings
- Moffatt v. Air Canada, 2024 BCCRT 149 (14 Feb 2024): the chatbot gave wrong bereavement-fare advice; the tribunal found negligent misrepresentation, rejected the "bot is a separate entity" defence, and awarded $650.88 CAD plus $36.14 interest and $125 fees (total $812.02). Air Canada said it would comply. One commentary notes the record does not say whether the bot was generative or scripted. — [ABA Business Law Today](https://www.americanbar.org/groups/business%5Flaw/resources/business-law-today/2024-february/bc-tribunal-confirms-companies-remain-liable-information-provided-ai-chatbot/); [Denton's summary](https://www.dentonsdata.com/airline-ordered-to-compensate-a-b-c-man-because-its-chatbot-provided-inaccurate-information/); [MobileSyrup](https://mobilesyrup.com/2024/02/16/air-canada-has-to-pay-for-chatbot-mistake/). Fare breakdown differs slightly between outlets; the $650.88 figure is consistent.
- Chevrolet of Watsonville "$1 Tahoe" (Dec 2023): a user instructed the ChatGPT-based dealer bot to agree with everything and call each reply a legally binding offer; it agreed to sell a 2024 Tahoe for $1. No vehicle was delivered and no ruling exists; the bot was reportedly taken offline. — [AI Incident Database 6682](https://incidentdatabase.ai/reports/6682); [The Decoder](https://the-decoder.com/people-buy-brand-new-chevrolets-for-1-from-a-chatgpt-chatbot/)
- Cursor support bot "Sam" (April 2025): invented a "one device per subscription" policy to explain logouts; the company said "We have no such policy", attributed the logouts to a backend change, and began labelling AI email replies. Reported cancellations (anecdotal count not found). — [AI Incident Database 1039](https://incidentdatabase.ai/cite/1039/); [Vibe Graveyard](https://vibegraveyard.ai/story/cursor-ai-support-bot-fake-policy/)
- BMW Toronto dealer bot "Quinn" reportedly made a binding-sounding offer on a used X3 that the dealer disowned. Single unverified news-site report, no ruling found. — [tarantas.news](https://tarantas.news/en/posts/id35553-bmw-toronto-got-outsmarted-by-its-own-ai-and-lost-7-000-in-seconds) (treat as anecdote; the headline figure "$7,000" is unverified).
- Voice ordering at scale: McDonald's ended its IBM Automated Order Taker pilot (100+ locations) in mid-2024 after viral errors (e.g. an order of nine drinks instead of one). Taco Bell's voice AI reached 500+ restaurants and 2M+ orders but, by Sept 2025, had trolling incidents (an "18,000 cups of water" order) and a slowed rollout; its digital chief said "We're learning a lot". — [CBS News](https://www.cbsnews.com/news/mcdonalds-ends-ai-drive-thru-ordering); [eWeek](https://www.eweek.com/news/taco-bell-ai-drive-thru-setbacks/)

### Inferences
- Expect liability to attach to the business for anything the receptionist says that a reasonable caller would rely on (price, schedule, warranty). The cheap mitigation is that quotes/prices come only from configured data and unknown means "someone will follow up", which the project invariants already require. The data does not support heavy extra legal machinery beyond that.
- Dollar exposure per incident in adjudicated cases is small; the scalable cost is reputational and loss of customers.
- A small construction business is more exposed on quotes, start dates and "yes we can do that" statements than on list prices.

### Gaps
- No 2025-2026 court decision on a voice agent binding a business was found. No ruling on the BMW or Chevy cases found.

## 2. Phone-agent operational failures (mis-booking, lost leads, no handoff)

### Takeaway
Hard incident data from small businesses is not found; what exists is vendor blogs and anecdotes. The recurring named causes are calendar-sync gaps and callers who need a human.

### Cited Findings
- Double-booking is attributed to the AI not reading the same calendar staff use, or staff not updating a shared calendar after phone bookings. Vendor claims, no rates. — [AI Receptionist guide (SchedulingKit)](https://schedulingkit.com/hub/ai-scheduling/ai-receptionist-best-practices); [NextPhone](https://www.getnextphone.com/blog/will-ai-receptionist-make-mistakes)
- One three-month hands-on test of an AI phone line (blogger, anecdote) reported the AI kept steering upset callers back to scheduling, making them angrier; vendors advise routing annoyed callers to a human on first signal. — [Lilach Bullock test](https://www.lilachbullock.com/ai-phone-receptionist-small-business-test/); [Hearth](https://gethearth.com/7-reasons-your-ai-receptionist-isnt-working-and-the-fix-for-each/)
- Vendor claim, unsourced: 30% drop in scheduling conflicts. Not relied on.

### Inferences
- Treat the calendar as the single source of truth with server-side slot reservation and a read-back, since the double-booking cause named is integration, not speech.
- A guaranteed human/voicemail/callback path matters because anger-escalation is the named failure.

### Gaps
- No Reddit/forum threads surfaced through the search tool; no frequency data on lost leads or false confirmations. Not found.

## 3. Prompt injection, manipulation, stored-content attacks, cost abuse

### Takeaway
Stored-content injection against agents is well documented in CRM products (disclosed by researchers, patched). Public voice-specific exploitation evidence is thin (vendor red-team blogs, one honeypot-style abuse of an open voice demo). Toll fraud/traffic pumping is the one telephony abuse with a concrete dollar example.

### Cited Findings
- ForcedLeak (Salesforce Agentforce, 2025, Noma Labs, CVSS 9.4): payload in a web-to-lead "Description" field was executed when an employee asked the agent to review the lead. — [Security Affairs](https://securityaffairs.com/?p=182676)
- SalesBleed (Zenity): three zero-click flaws via a public web-to-lead form; exfiltration through HTML image tags bypassed a Trusted URLs allowlist; reported fix time 77 days. — [aiweekly summary](https://aiweekly.co/alerts/zenity-discloses-salesbleed-three-zero-click-prompt-injection-flaws-exfiltrated)
- PipeLeak and ShareLeak (April 2026): malicious lead entry triggered bulk lead export by email; ShareLeak in Copilot Studio got CVE-2026-21520 (CVSS 7.5) and a patch. — [Pulse summary](https://www.pulse.bot/cybersecurity/news/copilot-and-agentforce-fall-to-form-based-prompt-injection-tricks-c4b60281-a9e9-430b-8bdb-5629f5813548/); PromptArmor showed an LLM guardrail failing to stop a form-based injection on OpenAI Agent Builder — [PromptArmor](https://promptarmor.com/resources/data-exfiltration-in-openai-agent-builder-via-mcp). One outlet calls SalesBleed the first real-world execution; that is one outlet's claim, not independently confirmed. All other items are disclosed research, not victim incidents.
- Voice red-team claims: Hamming reported bypassing a companion voice product's safety with 14 test calls by reframing the persona as human. Vendor blogs list system-prompt extraction, TTS-embedded injection, voice cloning. No peer-reviewed voice-agent injection paper found. — [Hamming](https://hamming.ai/grok-jailbreak); [Caller.digital](https://caller.digital/blog/voice-ai-security-prompt-injection-jailbreak-2026) (its 80-95% voice-clone-vs-voiceprint figure is unverified).
- Traffic pumping: a developer's open voice-AI demo was abused through its outbound-call endpoint, hundreds of calls mostly to +972 numbers, about $971.50 to $982 in Twilio charges; signature validation alone did not stop it. — [Twilio blog](https://www.twilio.com/en-us/blog/developers/best-practices/secure-voice-agent-demos)
- Honeypot research found toll fraud uses ordinary allocated numbers, so prefix blocking is incomplete; recommended controls are default-off international dialing with allowlists, per-destination and concurrency caps, and automatic cutoff. Vendor-sourced. — [OffSeq](https://offseq.com/en/research/the-honeypot-that-gets-robbed/); [IDT](https://www.idtexpress.com/blog/sip-trunking-security-defending-againsttoll-fraud-ddos-in-2026/)
- Taco Bell and Chevy cases show crowd trolling is routine for public bots (see section 1).

### Inferences
- The stored-lead-note attack matches the plan's owner-assistant topology; treat any caller-derived text as untrusted data when the owner assistant reads it, and give that assistant no outbound send/export tools. Image/URL rendering is a named exfiltration channel.
- Outbound dialing and transfers are where real money is lost; a hard allowlist and spend cap is justified. Elaborate caller-persona defences are less supported by evidence.

### Gaps
- No documented in-the-wild case of a caller extracting another customer's data from a phone agent, or of a long-call denial-of-wallet attack, was found. Not found.

## 4. Caller ID spoofing and STIR/SHAKEN

### Takeaway
Attestation proves origin signing, not honesty, and is lost on non-IP or foreign legs; caller ID alone should never authenticate anything.

### Cited Findings
- CRTC required STIR/SHAKEN on IP voice from 30 June 2021; Canada uses the US attestation definitions. Calls crossing TDM segments lose the data and may be re-signed with C attestation; calls from countries without STIR/SHAKEN arrive with no attestation. — [CRTC 2021-267](https://crtc.gc.ca/eng/archive/2021/2021-267.htm); [Telnyx Canada FAQ](https://support.telnyx.com/en/articles/5761463-canadian-stir-shaken-implementation-faqs)
- M3AAWG (July 2026 filing in CRTC consultation 2026-132): STIR/SHAKEN verifies where a call came from, not whether it is honest or wanted. — [M3AAWG](https://www.m3aawg.org/fr/node/19327)
- A 2026 FCC proposal would codify attestation levels and define improper attestations (details not read). — [Federal Register public inspection 2026-13874](https://public-inspection.federalregister.gov/2026-13874.pdf)
- Spoofing a customer's own number via VoIP has been used against banks; deepfake voice account takeover reported rising (ABA: voice fraud in banking up roughly 30% in 2025; FBI IC3 2025 lists phishing/spoofing as top complaint category at 191,561 reports). — [BankInfoSecurity](https://www.bankinfosecurity.com/new-wave-call-center-fraud-a-5660); [ABA Banking Journal](https://bankingjournal.aba.com/2026/08/the-voice-fraud-threat-to-banking/)

### Inferences
- Caller ID must not authorise cancelling/rescheduling/revealing details; use a callback to the number on file or a one-time code by SMS for any change to an existing booking.

### Gaps
- How reliably attestation (SIP Identity header / verstat) reaches a business via Twilio, Telnyx etc.: not found beyond the TDM and foreign-call caveats. No published case of appointment tampering by spoofed caller ID against a small business: not found.

## 5. Card and sensitive data

### Takeaway
No regulator action or incident specific to card data in AI voice transcripts was found; the guidance to keep card data out is consistent but all secondhand.

### Cited Findings
- Vendors cite PCI SSC FAQ 1210 (updated June 2025: post-authorization CVV in audio violates Req. 3.3.1 even if encrypted) and FAQ 1153 (VoIP carrying account data is in scope), and the telephone-payments supplement recognising DTMF masking; PCI DSS 4.0.1 future-dated requirements mandatory since 31 March 2025. None read directly. — [OneUptime](https://oneuptime.com/blog/post/2026-09-24-pci-dss-call-recordings-dtmf-voip-scope/view); [Paytia](https://www.paytia.com/glossary/dtmf)
- Related privacy exposure: the Thompson v. SoundHound complaint alleges audio was shared with third parties including OpenAI (allegation only). — [ZwillGen](https://www.zwillgen.com/litigation/call-coming-from-inside-ai-wiretap-claims-multiply/)

### Inferences
- Taking no card data (payment link by SMS) is cheap and removes the exposure; building DTMF-masking is overkill for this business.

### Gaps
- PCI SSC statement on AI voice agents: not found. Any breach of a voice-AI transcript store: not found.

## 6. Speech recognition accuracy and confidence

### Takeaway
Overall WER looks excellent but entity errors (phone numbers, names, alphanumerics) are far higher and vary wildly by vendor; confidence scores exist in major STT APIs but are vendor-specific and shift with recalibration, so read-back confirmation is required.

### Cited Findings
- AssemblyAI (vendor) reports entity error 15.31% with WER 6.99% for its realtime model versus 50.50% entity error and 15.58% WER for Deepgram Flux. Vendor-published, competitor comparison. — [AssemblyAI](https://www.assemblyai.com/blog/entity-accuracy-in-speech-to-text)
- Gladia/Pipecat streaming WER of 2.0 to 2.25% for top models (vendor-run, clean-ish audio). — [Gladia](https://www.gladia.io/competitors/benchmarks/real-time)
- Deepgram returns a 0-1 per-word confidence described as calibrated; transcript-level confidence is the median of words, so one bad entity word can pass; compare vendors on your own audio. AssemblyAI averages word confidences. — [Deepgram docs](https://developers.deepgram.com/docs/confidence); [AssemblyAI FAQ](https://assemblyai.com/docs/faq/how-are-word-transcript-level-confidence-scores-calculated)
- A June 2026 blog (anecdote) describes a vendor recalibration shifting confidence upward with unchanged WER. — [tianpan.co](https://tianpan.co/blog/2026/06/03/the-transcription-confidence-score-your-agent-trusted-after-the-vendors-recalibration)

### Inferences
- Do not gate safety on confidence alone; always read back digits/addresses/names and require explicit caller confirmation (the invariants already state this).

### Gaps
- Speech-to-speech model confidence: not found. Noisy-mobile construction-site error rates: not found. Caller acceptance of keypad versus spoken confirmation: not found.

## 7. Caller acceptance

### Takeaway
Stated willingness to hang up on AI is around 30%, but observed behaviour from one large vendor dataset suggests disclosure and capability (booking, transfer) lower hang-ups.

### Cited Findings
- AnswerConnect (human answering service, so biased) OnePoll survey of 6,000, April 2026: 31% would hang up on AI, up from 29%. — [AnswerConnect](https://www.answerconnect.com/blog/?p=14654)
- Another survey of 2,000 Americans: 55% react negatively when AI identifies itself, 22% of those hang up. — [Entrepreneur/Kustomer coverage](https://www.entrepreneur.com/building-a-business/grow-your-business/this-global-survey-reveals-a-brutal-truth-about-ai-in-customer-service-heres-what-every-leader-needs-to-hear) (sponsor and method not checked)
- Upfirst (AI vendor) report, about 31 Jul 2026: 450,702 calls, 503 AI receptionists. About 13% of hang-up variation was explained by AI settings; most hang-ups preceded interaction; disclosing AI associated with about 20% fewer hang-ups; booking and transfer capability linked to fewer; voice gender and greeting length showed no clear effect. Original report not read. — [NewsBytes](https://www.newsbytesapp.com/news/science/upfirst-report-finds-companies-fine-tune-ai-receptionists-to-cut-hang-ups/tldr); [completeaitraining](https://completeaitraining.com/news/businesses-shift-focus-from-adopting-to-optimising-ai/)

### Inferences
- Disclosure upfront is not shown to hurt in observed data, consistent with the legal default. Offer a human/callback path.

### Gaps
- Satisfaction by task type, latency and interruption effects: not found.

## 8. Lawsuits and regulator actions not in the existing note

### Takeaway
The live litigation risk is California CIPA wiretap class actions against AI voice vendors and their deployers, mostly at pleading stage; I found no 2026 FCC/FTC action specific to an AI receptionist.

### Cited Findings
- Taylor v. ConverseNow (N.D. Cal., 11 Aug 2025, Judge Illston): motion to dismiss denied; Domino's customer may proceed with CIPA claims over AI phone-order assistant. — [WSGR](https://www.wsgrdataadvisor.com/2025/09/u-s-federal-court-allows-cipa-class-action-against-ai-customer-service-provider-to-proceed/)
- Thompson v. SoundHound AI (Alameda County Superior Court, No. 26-cv-202181, reportedly filed 30 July 2026): Chipotle call answered by voice agent that allegedly transcribed in real time before any human greeting; claims under CIPA 631, 632, 632.7, intrusion upon seclusion, UCL. Status not checked; allegations only. — [ZwillGen](https://www.zwillgen.com/litigation/call-coming-from-inside-ai-wiretap-claims-multiply/); [Holland & Knight](https://www.hklaw.com/en/insights/publications/2026/08/the-wave-continues-to-build)
- Galanter v. Cresta (filed June 2025, conversation-intelligence vendor); Lisota v. Heartland Dental (N.D. Ill., Jan 2026): defence win outside CIPA. Exposure cited: $5,000 per violation under CIPA. — [Fisher Phillips](https://www.fisherphillips.com/en/insights/insights/ai-call-monitoring-lawsuits-are-heating-up); [EBG](https://www.ebglaw.com/insights/publications/eavesdropping-by-algorithm-how-courts-are-applying-decades-old-privacy-laws-to-ai)
- Courts apply an "extension of the business" versus "capability to use data" test to the vendor; consent architecture is the key variable. Vendor contract allocation of liability flagged. — [Jones Walker](https://www.joneswalker.com/en/insights/blogs/ai-law-blog/the-chatbot-on-the-witness-stand-part-2-ai-at-the-drive-thru-voice-ordering.html)
- FTC/FCC/state AG robocall activity continues but was focused on carriers and outbound robocalls; no 2026 action targeting an inbound AI receptionist found. — [IAPP](https://www.iapp.org/news/a/how-the-fcc-and-ftc-regulate-ai-powered-robocalls)

### Inferences
- The one materialised legal risk that actually produces lawsuits against small-business-facing voice AI is recording or transcribing without notice before the first utterance; the compliance note's notice-first default addresses it. Vendor choice should require a no-training, no-secondary-use data clause.

### Gaps
- Current procedural status of Thompson, and outcomes of ConverseNow and Cresta: not checked. Canadian equivalents (CRTC, privacy commissioner action on AI voice agents): not found.
