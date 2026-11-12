# Compliance research: inbound AI voice receptionist (construction + resale)

Compiled 2026-11-12. NOT legal advice. A checklist of questions and conservative defaults for an engineer, to be confirmed by client's counsel.

Tags: claims are [primary] (regulator/statute/official page fetched), [secondary] (law-firm/vendor/blog summary), [not found] (could not verify; item is background knowledge only and must be checked). Rule status: IN FORCE / PENDING / UNCLEAR.
Fetch limits: several primary pages returned 403/404/redirects (FCC docs, Justia, eCFR, ICO). Primary-source coverage is therefore thin; most items are [secondary]. Everything marked [not found] must be verified before reliance.

## 1. Call recording consent

**US federal.** One-party consent: federal Wiretap Act, 18 U.S.C. 2510, 2511. [secondary: RCFP https://www.rcfp.org/introduction-to-reporters-recording-guide/ ] IN FORCE. A business answering the call is a party, so federal law is satisfied by its own consent; state law is the issue.

**All-party / two-party states.** Lists disagree between sources (secondary):
- Kilpatrick Townsend (2024): CA, CT, DE, FL, IL, MD, MA, MT, NV, NH, OR, PA, WA (13). https://ktslaw.com/en/Blog/GlobalPrivacy-and-CybersecurityLaw/2024/7/Wiretap-Laws-in-the-United-States
- RCFP: CA, DE, FL, IL, MD, MA, MI (third-party recordings only), MT, NH, PA, WA (about 11); CT and NV all-party for phone calls only; MO and OR all-party for in-person only. https://www.rcfp.org/introduction-to-reporters-recording-guide/
- Disagreement: Oregon (phone vs in-person), Connecticut/Nevada (phone), Michigan, Missouri. Treat all of the union as all-party: CA, CT, DE, FL, IL, MD, MA, MI, MT, NV, NH, OR, PA, WA.
- Statute citations: [not found] in any fetched source (neither source gave section numbers). From background knowledge only, UNVERIFIED, to be checked by counsel: CA Penal Code 632; FL Stat. 934.03; PA 18 Pa.C.S. 5704; WA RCW 9.73.030; MD Cts. & Jud. Proc. 10-402; IL 720 ILCS 5/14-2; MA G.L. c.272 s.99; MT MCA 45-8-213; NH RSA 570-A:2; NV NRS 200.620; CT Gen. Stat. 52-570d; DE 11 Del. C. 1335; OR ORS 165.540; MI MCL 750.539c. Status: IN FORCE (laws exist), applicability/wording UNCLEAR.
- Interstate calls: strictest rule generally prudent (KTS, secondary). Caller location is often unknown, so a business in a one-party state should still use all-party handling.
- Notice methods recognized: verbal notice at start, written/verbal consent, repeating beep (KTS, secondary).

**Canada.** One-party consent: Criminal Code s. 184(2)(a), s. 183.1; a participant may record own call; third-party interception is an offence under s. 184(1). [secondary: Toronto Defence Lawyers/criminalnotebook search results; statute pages https://laws-lois.justice.gc.ca/eng/acts/C-46/section-184.1.html found but not read] IN FORCE. Separately, PIPEDA and provincial laws (Alberta PIPA, BC PIPA, Quebec Law 25) govern collection/use/retention of the recording as personal information. PIPEDA principle details: [not found] (OPC page fetched only listed headings https://www.priv.gc.ca/en/privacy-topics/privacy-laws-in-canada/the-personal-information-protection-and-electronic-documents-act-pipeda/ ). Quebec Law 25 fully in force since Sept 2024 [secondary: vendor/blog results; legisquebec P-39.1 link not read]; whether notice or express consent is needed for recording is UNCLEAR across sources. Common practice: notify at call start, state purpose, set retention period [secondary].

**UK/EU.** UK ICO: callers must be told the call is recorded and why; recorded message is good practice; further privacy info (retention, lawful basis) may be provided by other means (e.g., website link); recording not always proportionate; retention set by purpose, shortest necessary. [secondary via search snippets of ico.org.uk workplace-monitoring and right-to-be-informed pages; the pages were not fetched directly]. GDPR/UK GDPR legal basis (Art. 6) and transparency (Art. 13) apply: [not found] in fetched primary text; background knowledge only. IN FORCE.

**Conservative "works everywhere" default:** play a disclosure at the very start before any recording ("This call is answered by an AI assistant and may be recorded and transcribed to take your message..."); offer an opt-out; if caller declines, stop recording and storing audio (handle by taking a message in structured notes or hand to a human); log that notice was played, with timestamp; do not record before the notice finishes; record minimum necessary (transcript only, if audio is not needed).

## 2. AI disclosure

**FCC Feb 2024 declaratory ruling (FCC 24-17, CG Docket 23-362).** Holds AI-generated voices are "artificial or prerecorded voice" under the TCPA (47 U.S.C. 227(b)(1)), requiring prior express consent for covered calls. IN FORCE per secondary summary [secondary: https://econsent.org/posts/ai-voice-agents-tcpa-rules-october-2026/ ; FCC PDF fetch (https://docs.fcc.gov/public/attachments/FCC-24-17A1.pdf) returned unreadable binary, so primary text NOT read]. Inbound applicability: the TCPA restrictions on artificial voices apply to calls the business makes; sources frame the ruling around outbound calls, and no source says it covers inbound calls answered by AI. Conclusion: likely does NOT apply to inbound-only answering, but this is [secondary inference] and UNCLEAR; confirm with counsel. Caveat: McLaughlin Chiropractic v. McKesson (June 2025) means courts need not defer to FCC interpretation [secondary, econsent.org].

**FCC NPRM FCC 24-84 (Aug 2024, 89 FR 73321).** Proposed an "AI-generated call" definition and disclosure at start of calls and in consent language; outbound-focused. PENDING; Fall 2025 Unified Agenda "Next Action Undetermined" (RIN 3060-AM12); no adopting order found as of Oct 2026 [secondary: econsent.org; FR notice https://www.federalregister.gov/documents/2024/09/10/2024-19028/implications-of-artificial-intelligence-technologies-on-protecting-consumers-from-unwanted-robocalls surfaced in search, content not read]. Separate FCC 26-67 (adopted Sept 30, 2026) on consent revocation, reportedly effective Nov 25, 2026 [secondary; sources conflict on details] UNCLEAR.

**State AI/bot disclosure (secondary unless noted):**
- California B&P Code 17941 (SB 1001, 2018): bot disclosure required when a bot is used to incentivize a sale or influence a vote; clear and conspicuous disclosure gives safe harbor. IN FORCE. Scope (sales/commercial) is a legal question; AB 410 (2025-26) would amend; status [not found]. Sources: https://california.public.law/codes/business_and_professions_code_section_17941 , https://legiscan.com/CA/bill/AB410/2172
- Utah AI Policy Act (SB 149, eff. May 1, 2024; narrowed by SB 226 in 2025; sunset extended to July 2027 by SB 332): disclose AI when clearly asked; proactive disclosure for high-risk interactions (health/finance/legal advice); safe harbor if disclosed at start and throughout. Fines up to $2,500 per violation. IN FORCE [secondary: https://fpf.org/blog/chatbots-in-check-utahs-latest-ai-legislation/ ; enrolled SB 226 at https://le.utah.gov/Session/2025/bills/enrolled/SB0226.pdf surfaced, not read].
- Maine LD 1727 (2025 Chatbot Disclosure Act): disclose when consumers could be misled into thinking they talk to a human; effective date reported inconsistently (Sept 2025 vs Oct 2026). UNCLEAR [secondary: https://fpf.org/blog/the-chatbot-moment-mapping-the-emerging-2026-u-s-chatbot-legislative-landscape/ ].
- New York AI companion law (GBL 1700-1703, eff. Nov 5, 2025): customer-service systems excluded. Not applicable. [secondary: Manatt]
- Colorado AI Act (SB 24-205): about high-risk consequential decisions, not simple receptionist disclosure. Effective date moved to June 30, 2026; a May 2026 source reports enforcement stay (federal magistrate, Apr 27, 2026) and AG non-enforcement commitment; later status [not found]. UNCLEAR / likely not applicable. [secondary: https://www.privacyworld.blog/2026/05/the-colorado-ai-act-hits-a-wall-litigation-legislative-uncertainty-and-an-enforcement-standstill/ ]
- Illinois/Nevada 2025 laws concern AI in mental-health care; not relevant. No Illinois customer-service AI disclosure law found.
- Others may exist in late 2026; coverage is a moving patchwork [secondary: Orrick https://www.orrick.com/en/Insights/2026/04/2026-State-Chatbot-Laws-Key-Provisions-and-Regulatory-Trends ]. Not systematically verified.

**EU AI Act Art. 50(1):** providers of AI systems that interact directly with people must ensure people are informed they are dealing with an AI unless obvious from context. Applicable from 2 Aug 2026 (IN FORCE, enforceable by national authorities); the AI Omnibus (Reg. (EU) 2026/1744, in force 27 July 2026, per Goodwin) did not change this; its deferrals cover high-risk systems (2 Dec 2027 / 2 Aug 2028) and a grace period to 2 Dec 2026 for marking of generative output on systems already on the market. Fines up to EUR 15M or 3% turnover (Art. 99(4)). [secondary: https://www.goodwinlaw.com/en/insights/publications/2026/08/alerts-technology-dpc-eu-ai-act-transparency-obligations-now-in-force ; official OJ text not read]. A voice AI needs the disclosure; "obvious from context" should not be relied on over a phone line. Whether provider vs deployer carries the duty: counsel.

**Conservative default:** always disclose AI in the first sentence of every call, every jurisdiction.

## 3. Outbound follow-ups and texts

- TCPA / 47 C.F.R. 64.1200: AI-voice outbound calls = artificial voice: prior express consent for informational calls to wireless numbers; prior express written consent for marketing; identify business and give number at call start; telemarketing needs automated opt-out. IN FORCE [secondary: econsent.org; eCFR fetch redirected, primary NOT read].
- Revocation: reasonable time not exceeding 10 business days [secondary]; FCC 26-67 changes UNCLEAR.
- Transactional vs marketing SMS: transactional (e.g., confirmation requested by caller) needs consent tied to the number the caller provided; marketing needs written consent. Exact lines [not found] in primary text; counsel to confirm. FCC "one-to-one consent" rule reportedly effective Jan 27, 2026 per a vendor blog; this may conflict with court history. UNCLEAR, [secondary, unverified].
- 10DLC: unregistered US A2P 10DLC traffic reported blocked by major carriers since about Feb 2025; brand and campaign registration required [secondary: vendor blogs only, e.g., https://www.dailystory.com/blog/10dlc-registration-for-sms-marketing/ ; carrier/TCR primary NOT read]. Treat as IN FORCE as a carrier policy, verify with the SMS provider.
- Do-Not-Call: FTC TSR/FCC rules; calling window 8am-9pm recipient local time (FTC page confirmed only the 8am/9pm abusive-conduct reference for telefunders; full text not read). Established-business-relationship rules [not found].
- CASL (Canada): consent required for commercial electronic messages; ISED overview https://ised-isde.canada.ca/site/canada-anti-spam-legislation/en [primary, overview only]. Exemptions for responding to inquiries, ID and unsubscribe details [not found] in fetched text; counsel.
- Conservative default: outbound only after owner approval AND documented caller consent captured on the inbound call (timestamp, number, purpose, wording); AI disclosure at start; identify business; honor "stop" on any channel immediately; scrub against DNC lists (US) and internal suppression list; only 8am-9pm local; no marketing messages by default.

## 4. Data retention and privacy

- CCPA/CPRA, PIPEDA, GDPR caller rights (access, deletion, correction; business thresholds, e.g., CCPA applies only above revenue/data-volume thresholds a small contractor may not meet): [not found] in fetched primary text. Background knowledge only; counsel to confirm applicability.
- ICO: retention set by purpose; shortest necessary; no fixed period (secondary, ICO snippets).
- Config defaults: `recording_enabled` (default off until jurisdiction known), `audio_retention_days` (30), `transcript_retention_days` (90), `contact_record_retention_days` (counsel), `legal_hold` flag, `delete_on_request` workflow with 30-day SLA and identity check by callback to the number on file, access-request export (JSON/PDF of transcript + metadata), audit log of access/deletion, encryption at rest, role-based access.
- PCI DSS: storing CAV2/CVC2/CVV2/CID in any audio file after authorization violates the sensitive-authentication-data requirement even if encrypted (PCI SSC FAQ https://www.pcisecuritystandards.org/faqs/1210/ [secondary: search snippet; page not read]); PCI DSS v4.0 Req. 3.3.1.2 [secondary]. Supplement: https://listings.pcisecuritystandards.org/documents/protecting_telephone-based_payment_card_data.pdf. Default: agent never asks for card numbers by voice; use hosted payment link by SMS/email or human handoff; add PAN/CVV detector that redacts transcripts and stops recording if digits resembling a card are spoken; if payments ever taken by phone, use pause/resume recording or DTMF masking.

## 5. Emergency calls

Primary sources: [not found]. No fetched regulator source addressed an automated business receptionist. Conservative policy (engineering, not legal): detect emergency keywords (fire, gas smell, collapse, injury, electrical shock, flooding, carbon monoxide); immediately say "Hang up and call your local emergency number (911 in US/Canada, 999 UK, 112 EU)"; never promise dispatch, arrival time, or advice beyond that; flag to owner via urgent SMS; log; never block or delay a request to talk to a human; do not present the business line as an emergency line; counsel to review liability wording (construction hazards such as gas, structural, electrical). Status UNCLEAR.

## 6. Client questions and defaults

### Jurisdiction questions for client (max 12)
1. Which US states / Canadian provinces / countries is the business located in, and where do callers call from (any in CA, FL, IL, WA, PA, MD, MA, MT, NH, CT, NV, OR, MI, DE; Quebec; UK/EU)?
2. Do you want audio recordings, transcripts only, or neither? Why (disputes, quotes, training)?
3. Who counts as a "caller" (consumers, other businesses, subcontractors)? Any callers under 16/18?
4. Do any calls involve card payments or deposits, and how are they taken today?
5. Will the AI follow up by SMS/email, and are those confirmations only (transactional) or ever promotional?
6. Will outbound calls ever be marketing/solicitation, or strictly return-calls to people who asked?
7. Does the company already have a privacy policy, and a person responsible for privacy requests?
8. What is your annual revenue / volume of consumer personal data (state privacy-law thresholds)?
9. Is the business regulated beyond contracting (e.g., licensing bodies requiring record retention)?
10. Required record retention for jobs/quotes/contracts (tax, warranty, licensing)?
11. Which SMS provider / number type will be used (10DLC vs toll-free vs short code)?
12. Do callers ever report emergencies or safety hazards, and who is on call?

### Conservative default policy (configuration until answered)
- `ai_disclosure_first_utterance: true`, all calls.
- `recording_notice_first_utterance: true`; `record_before_notice: false`; `recording_enabled: false` until jurisdiction confirmed (transcript-only fallback).
- `recording_opt_out: allowed`; declined call: no audio stored, minimal notes only, or transfer to human.
- `all_party_consent_mode: true` everywhere.
- Retention: audio 30 days, transcript 90 days, configurable; deletion-on-request workflow; access export.
- PCI: never collect card data; redact; hosted payment links only.
- Outbound: `outbound_enabled: false` unless owner approves each follow-up AND caller consent was captured; hours 8am-9pm local; DNC/suppression scrub; stop-word handling.
- SMS: transactional-only by default, registered 10DLC (or provider-approved) number, opt-out text "Reply STOP".
- Emergency script as in section 5; urgent alert to owner.
- Collect only name, callback number, job/site details; no sensitive data (health, SSN, ID).
- Log notice-played timestamps, consent events, deletions; no secrets/PII in application logs.

## Sources
- RCFP recording guide: https://www.rcfp.org/introduction-to-reporters-recording-guide/ (fetched 2026-11-12) [secondary]
- Kilpatrick Townsend wiretap laws: https://ktslaw.com/en/Blog/GlobalPrivacy-and-CybersecurityLaw/2024/7/Wiretap-Laws-in-the-United-States (2026-11-12) [secondary]
- Criminal Code ss. 184/184.1: https://laws-lois.justice.gc.ca/eng/acts/C-46/section-184.1.html (surfaced in search; not read) [primary, unread]
- OPC PIPEDA: https://www.priv.gc.ca/en/privacy-topics/privacy-laws-in-canada/the-personal-information-protection-and-electronic-documents-act-pipeda/ (fetched; headings only) [primary]
- ISED CASL: https://ised-isde.canada.ca/site/canada-anti-spam-legislation/en (fetched; overview only) [primary]
- ICO snippets: https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/employment/monitoring-workers/specific-data-protection-considerations-for-different-ways-or-methods-of-monitoring-workers , https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/individual-rights/individual-rights/right-to-be-informed/ (search snippets; not fetched) [primary, unread]
- FCC 24-17 PDF: https://docs.fcc.gov/public/attachments/FCC-24-17A1.pdf (fetched; unreadable) [primary, unread]
- Federal Register NPRM: https://www.federalregister.gov/documents/2024/09/10/2024-19028/implications-of-artificial-intelligence-technologies-on-protecting-consumers-from-unwanted-robocalls (search result only)
- econsent.org TCPA summary: https://econsent.org/posts/ai-voice-agents-tcpa-rules-october-2026/ (2026-11-12) [secondary]
- Goodwin EU AI Act Art. 50: https://www.goodwinlaw.com/en/insights/publications/2026/08/alerts-technology-dpc-eu-ai-act-transparency-obligations-now-in-force (2026-11-12) [secondary]
- California B&P 17941: https://california.public.law/codes/business_and_professions_code_section_17941 (search result) [secondary mirror]
- Utah: https://fpf.org/blog/chatbots-in-check-utahs-latest-ai-legislation/ , https://le.utah.gov/Session/2025/bills/enrolled/SB0226.pdf (search results)
- Colorado: https://www.privacyworld.blog/2026/05/the-colorado-ai-act-hits-a-wall-litigation-legislative-uncertainty-and-an-enforcement-standstill/ [secondary]
- State chatbot laws: https://fpf.org/blog/the-chatbot-moment-mapping-the-emerging-2026-u-s-chatbot-legislative-landscape/ , https://www.orrick.com/en/Insights/2026/04/2026-State-Chatbot-Laws-Key-Provisions-and-Regulatory-Trends [secondary]
- 10DLC: https://www.dailystory.com/blog/10dlc-registration-for-sms-marketing/ [secondary, vendor]
- PCI: https://www.pcisecuritystandards.org/faqs/1210/ , https://listings.pcisecuritystandards.org/documents/protecting_telephone-based_payment_card_data.pdf [primary, snippets only]
- FTC TSR guide: https://www.ftc.gov/business-guidance/resources/complying-telemarketing-sales-rule (fetched partially)
