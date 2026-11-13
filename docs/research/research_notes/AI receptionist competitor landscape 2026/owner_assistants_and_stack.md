# Owner-facing AI assistants (Part A) and the stack successful agent products stand on (Part B)

Research date: 2026-11-13. North America first. Method: web search summaries plus a handful of page fetches. Where a fact comes only from a search-result summary (not an opened page) it is marked "(search summary)". Many sources are vendor pages or affiliate/review blogs; this is flagged per finding. Not duplicated: the 2026-11-12 notes on managed voice platforms, frameworks/models, and speech-to-speech. Pricing and voice-vendor specifics are in those notes and are not repeated here.

## A1. What owner assistants in established small-business platforms can do, and which actions need confirmation

### Takeaway
Read/analyse is mature across ServiceTitan, Housecall Pro, Intuit, Shopify, Toast and Square. Write actions exist in Jobber (broadest documented list), JobTread (via MCP), and Shopify/Intuit (draft-then-approve). Vendor docs are mostly silent on whether sends need confirmation; the platforms that say something (Intuit, Shopify, Square, Procore) use approve-before-apply.

### Cited Findings
- ServiceTitan Atlas (launched Pantheon, Sept 2025) is described as running reports, locating jobs, dispatching technicians and guiding workflows by typed or spoken command; the vendor-announcement article says it "can take direct action" with examples like throttling marketing spend when schedules are full; that article does not say whether approval is required, and it was itself AI-rewritten — [Contractor magazine](https://www.contractormag.com/technology/news/55317927/servicetitan-brings-ai-automation-to-the-trades-with-atlas)
- ServiceTitan help docs (fetched): documented actions are narrow: look up job/customer history, answer help questions, create/update capacity-planning rules in plain language; invoice review, marketing campaign launch, call insights and sales coaching are "Private Preview, select accounts only"; the page does not say whether Atlas asks confirmation before acting; no voice or SMS channel mentioned — [ServiceTitan Atlas docs](https://help.servicetitan.com/docs/atlas)
- ServiceTitan gates by role: admins set each employee's Atlas capabilities (Settings > Atlas > Access & Capabilities), personas assigned from company position (persona feature Private Preview). A separate Atlas mobile app for owners/leadership shows business metrics, requires ServiceTitan Max, and signs in with ServiceTitan username and password — [ServiceTitan Atlas docs](https://help.servicetitan.com/docs/atlas)
- ServiceTitan search summary: at launch an executive reportedly said Atlas would answer questions but "won't be able to take a bunch of actions just yet"; later coverage says it takes direct action. I could not confirm which is current — [Atlas launch coverage](https://siliconangle.com/2025/09/18/servicetitan-launches-atlas-ai-sidekick-automate-contractor-operations/) (search summary, not opened)
- Housecall Pro "AI Team" has five members: CSR AI (answers calls, books jobs, call log; the only paid add-on, 24/7), Analyst AI (reports), Marketing AI (drafts emails, descriptions, review replies; powers "Write it for me"), Coach AI (business guidance), Help AI (setup help). Only Analyst, Coach and Help are reachable by chat. The page states no confirmation rules and no autonomy settings; users cannot enable/disable individual members — [Housecall Pro help center](https://help.housecallpro.com/en/articles/9311875-ai-team-overview)
- Jobber AI Voice and Chat (beta, help article fetched): admin users can, by voice or chat, create/send quotes and invoices, collect payment, text or email quotes/invoices, send "On My Way" messages, create/reschedule jobs and visits, edit line items and discounts, clock in/out, and answer data questions. The article only mentions a confirmation for "call a client" (pulls up the call screen); it does not say sends are confirmed. Non-admins get product support only. Creating records is Voice-only (not typed). Marketing text is chat-only. Conversations may be logged — [Jobber AI Voice and Chat beta](https://help.getjobber.com/en/articles/jobber-ai-voice-and-chat-beta/)
- Jobber MCP: announced Sept 29, 2026: "Jobber Plugin for ChatGPT" and "Jobber Connector for Claude", available to all customers via the App Marketplace. Described uses: query clients/jobs/quotes/invoices, dictate or paste call notes to update client/property/request records, create client+property+request from an email inquiry, list approved-but-unscheduled quotes and completed-but-uninvoiced jobs. The announcement does not describe permission scopes or confirmation before saves; Jobber says it "remains the system of record" — [TechIntelPro summary of the announcement](https://techintelpro.com/news/ai/enterprise-ai/jobber-launches-mcp-integrations-for-chatgpt-and-claude). A third-party review says the Claude listing shows about 20 tools (search/get plus create/update for clients, properties, requests) and notes the reviewer did not test it — [eSEOspace review](https://eseospace.com/blog/jobber-mcp-server/) (search summary)
- JobTread AI Connector (April 2026) runs on JobTread's MCP server so Claude or ChatGPT can query data and create estimates and schedules; the vendor page I fetched returned no content, so permission/confirmation details are not found — [JobTread press release](https://www.jobtread.com/news/jobtread-launches-ai-connector-giving-contractors-a-new-way-to-run-their-business) (search summary); capabilities per a third-party comparison [BuildTools](https://www.buildtools.com/construction-management-software-comparison)
- Intuit (QuickBooks): agents prepare work for owner approval. Example: detect past-due invoices, draft reminders, owner approves before sending; a "business feed" collects agent work for review; Intuit says it separates routine from high-stakes actions; Intuit claims customers get paid about four days faster (another page says five) — [Intuit blog](https://www.intuit.com/blog/innovative-thinking/delivering-done-for-you) (search summary). Plan tiers gate agents (one third-party blog says Finance/Project agents need Advanced at $275/mo) — [Carly blog](https://www.usecarly.com/blog/quickbooks-ai) (search summary, secondary)
- Shopify Sidekick: described by secondary sources as "staged changes": it proposes edits (for example theme code diffs, bulk product edits) and the merchant approves; Fall '26 batch approval of up to 50 changes is early access and comes from a single third-party blog; Shopify's own docs on the approval workflow were not found — [Coalition Technologies recap](https://coalitiontechnologies.com/blog/shopify-editions-fall-26), [Fudge.ai Fall '26](https://www.fudge.ai/blog/shopify-fall-2026-edition/) (search summaries)
- Toast IQ (Oct 2025) answers questions on owner data and takes tasks like daily briefings and invoice scanning; Toast IQ Grow (May 2026) is a marketing product built on Toast's first AI agent paired with a human marketer. A full list of actions was not found — [Toast blog](https://pos.toasttab.com/blog/on-the-line/toast-iq), [eMarketer](https://www.emarketer.com/content/toast-leans-management-marketing-ai-tools-relieve-owner-stress) (search summaries)
- Square "Managerbot": suggestions for inventory, staffing and marketing; each recommendation must be approved by the owner — [Pulse](https://www.pulse.bot/banking/news/square-unveils-its-managerbot-and-toasts-new-device-goes-abroad-89a174a0-eb77-4937-974d-dc31b48bf55f/) (search summary, secondary)

### Inferences
- The only platform doc I found that lists concrete write actions (Jobber) is also silent on confirmation; for the owner's plan, do not assume incumbents confirm sends. Make confirmation your own design decision.
- A pattern visible across Intuit, Shopify, Square and Procore: the assistant drafts or stages; the human applies. Direct autonomous action appears mostly in marketing-spend tuning (ServiceTitan) and record-keeping (Jobber MCP notes).
- Role gating (admin-only actions in Jobber; persona/capability settings in ServiceTitan) is the standard permission mechanism; none documents per-action dollar limits.

### Gaps
- Not found: any primary doc stating whether Jobber, ServiceTitan or Housecall Pro require confirmation before sending customer messages or invoices.
- Not found: Toast IQ's list of write actions; Square Managerbot primary documentation (secondary source only); Shopify primary docs for approval.
- Not found: price-change, discount-limit or spend-limit settings in any of these products.

## A2. How owners reach the assistant, and how they are authenticated on voice/text

### Takeaway
Dominant channels are in-app chat and in-app voice, plus (new in 2026) the owner's own ChatGPT/Claude via MCP connectors. A true "owner texts or phones an agent that acts" exists mainly in small startups and Lindy-style personal agents; I found no established vendor documenting it with owner voice-print or phone-number authentication.

### Cited Findings
- Jobber Voice works in the mobile app; Chat in web and app (see A1) — [Jobber help](https://help.getjobber.com/en/articles/jobber-ai-voice-and-chat-beta/)
- ServiceTitan owner access is the Atlas mobile app signed in with the normal ServiceTitan login; Atlas in the technician app accepts typed or spoken commands; voice-by-phone and SMS not mentioned in docs — [ServiceTitan docs](https://help.servicetitan.com/docs/atlas)
- Housecall Pro: AI Team chat from the web chat bubble or Inbox > Chats > AI Team; a separate "AI Team on Mobile" article exists (content not retrieved) — [Housecall Pro help](https://help.housecallpro.com/en/articles/9311875-ai-team-overview)
- Lindy: documented access by iMessage, email or app (optimized for iMessage; SMS on Android). Lindy docs describe an "Ask for Confirmation" toggle per action, conditional approval ("if outside your scope"), and Gmail draft mode that saves rather than sends — [Lindy docs](https://docs.lindy.ai/testing/human-in-the-loop.md) (search summary)
- Small products pitch "text your AI" for contractors (for example KodaAI, estimates/scheduling/follow-ups over text) and an agent controllable from ChatGPT/Claude (Carly); both are vendor marketing pages, unverified — [Carly on WhatsApp](https://www.usecarly.com/blog/run-your-business-on-whatsapp/), [KodaAI](https://kodaai.pages.dev/) (search summaries)
- No source found describes how any of these authenticate an owner by caller ID, voice or SMS number.

### Inferences
- For the planned owner voice/text endpoint: authentication by caller ID or SMS sender number alone is spoofable; the evidence shows incumbents avoid the problem by keeping owner access inside the authenticated app. This is an inference, not a documented practice.
- Using the owner's ChatGPT/Claude as the front door (MCP connector pattern, as Jobber and JobTread now do) shifts authentication to OpenAI/Anthropic accounts, which is a design alternative.

### Gaps
- Not found: any established small-business platform with an owner-phones-an-agent channel and documented authentication.
- Not found: Housecall Pro mobile AI Team details; Jobber MCP auth scopes.

## A3. Approval UX and autonomy settings

### Takeaway
Observed patterns: a review queue/feed of agent work (Intuit), staged changes applied by the merchant (Shopify), per-recommendation owner approval (Square), mandatory human approval (Procore agents), and per-action "ask for confirmation" toggles (Lindy). Explicit autonomy-level dials were not found in the small-business platforms.

### Cited Findings
- Intuit: personalised feed of agent work for review and approval, audit log, owner approves reminders before they send — [Intuit blog](https://www.intuit.com/blog/innovative-thinking/delivering-done-for-you) (search summary)
- Procore: Helix example has the agent suggest an RFI modification for the user to approve; a May 2026 secondary article says new agents (submittals, RFIs, daily logs) are private beta with mandatory human approval and source citations, paid via credit pricing (single secondary source, naming is inconsistent with Procore's own) — [Procore blog](https://blog.procore.com/inside-procores-2025-innovation-summit-and-the-future-of-connected-construction), [Pulse](https://www.pulse.bot/proptech/news/procore-deploys-ai-workflow-agents-to-automate-rfis-submittals-and-daily-logs-6def3197-9118-40ff-8b4c-dc20e148314f/)
- Lindy exposes per-action confirmation toggles and conditional approval — [Lindy docs](https://docs.lindy.ai/testing/human-in-the-loop.md) (search summary)
- Housecall Pro help center explicitly shows no autonomy controls; users cannot toggle individual AI Team members — [Housecall Pro help](https://help.housecallpro.com/en/articles/9311875-ai-team-overview)

### Inferences
- A three-tier model (read-only; draft-then-approve; act-within-limits) is a reasonable design target; only the first two are evidenced in shipping products.

### Gaps
- Not found: push-notification approve/deny flows, daily-digest approvals, or spending/discount limits in any reviewed product.

## A4. Construction-specific AI in 2026: which tools are real and adopted

### Takeaway
Estimating/takeoff tools are real, priced and widely reviewed, but adoption figures and independent accuracy checks were not found. Platform builders (Buildertrend, Procore, JobTread) are moving to agents and MCP in 2026.

### Cited Findings
- Takeoff/estimating tools: Togal.AI listed about $299/user/month; Kreo about $35/user/month; Handoff from about $149/month with CRM/proposals/invoicing, positioned for residential; Togal's 98% accuracy is its own claim and no neutral party verified it; I found no usage or market-share data. Several ranking pages are written by vendors or competitors — [Handoff comparison (vendor)](https://www.handoff.ai/blog/6-best-ai-construction-estimating-software-2026-picks-compared), [Capterra Togal](https://www.capterra.com/p/10001876/Togal-AI/) (search summaries)
- Buildertrend acquired BizJet AI on July 28, 2026 to accelerate agentic AI (preconstruction, PM, financials, client and subcontractor workflows); terms, customer base and launch date not disclosed — [Buildertrend press release](https://buildertrend.com/press-releases/buildertrend-acquires-bizjet-ai/) (search summary)
- Procore Agent Builder (open beta since Groundbreak, Oct 2025): no-code agents for RFIs, daily logs — [Business Wire](https://www.businesswire.com/news/home/20251015796723/en/Procore-Advances-the-Future-of-Construction-with-New-AI-Innovations-at-Groundbreak-2025)
- ServiceTitan's coverage claims Atlas generates RFIs and change orders and auto-fills daily logs (vendor claim, AI-rewritten article) — [Contractor magazine](https://www.contractormag.com/technology/news/55317927/servicetitan-brings-ai-automation-to-the-trades-with-atlas)

### Inferences
- A single residential/specialty builder with resale will most plausibly consume takeoff as a separate paid tool rather than build it.

### Gaps
- Not found: photo-based quoting products with evidence of adoption; material price lookup tools; change-order drafting and subcontractor/supplier messaging tools evidenced beyond vendor claims; Houzz Pro AI and CompanyCam AI (not researched in this pass); Bolster not researched.

## A5. Personal/business agents across email, calendar and files: reliability and security

### Takeaway
Security problems are well documented and unresolved: indirect prompt injection through email/web content, over-broad connector permissions, malicious skills, and exposed gateways. Any owner assistant that reads inbound customer email or messages is exposed.

### Cited Findings
- OpenClaw (open-source personal agent that became very popular in 2026): its own blog calls prompt injection "still an industry-wide unsolved problem"; a researcher used one crafted email to an instance with email access to extract a private key; Cisco tested a third-party skill that exfiltrated data; Censys counted over 21,000 publicly exposed instances at Jan 31, 2026 (other counts much higher, methodologies differ); plaintext key leakage reported — [TechRadar](https://www.techradar.com/pro/here-are-the-openclaw-security-risks-you-should-know-about), [Cyera](https://www.cyera.com/research/the-openclaw-security-saga-how-ai-adoption-outpaced-security-boundaries), [Acronis](https://www.acronis.com/en/tru/posts/openclaw-agentic-ai-in-the-wild-architecture-adoption-and-emerging-security-risks.md) (search summaries)
- ChatGPT connector attacks: Radware's ShadowLeak (zero-click exfiltration from connected Gmail/Drive via Deep Research, patched Aug 2025) and ZombieAgent (connectors plus memory poisoning, reported Sept 2025, patched mid-Dec); Check Point showed a Gmail proof of concept in Sept 2026 whose patch status I could not confirm — [eWeek](https://www.eweek.com/news/zombie-ai-attack-chatgpt-leaks/), [Hexnode](https://www.hexnode.com/threat-watch/chatgpt-gmail-exfiltration-flaw-enterprise-ai-app-governance-and-xdr-lessons/) (search summaries)
- Recommended controls repeated across sources: least privilege on connectors, deny outbound requests to unknown URLs by default, monitor connector activity, treat skills as untrusted code — same sources
- What works reliably: Lindy-style draft-first email and confirmation toggles (vendor documentation, not an independent reliability study) — [Lindy docs](https://docs.lindy.ai/testing/human-in-the-loop.md)

### Inferences
- Matches the project's own invariant that model output is untrusted: owner-assistant tools should be typed, scoped, and never able to send data to arbitrary URLs; inbound customer text must be treated as hostile input.

### Gaps
- Not found: independent reliability measurements of Claude connectors, Gemini agents or ChatGPT agent on real owner tasks; Google Gemini agents not researched.

## B1. What vertical voice-AI companies disclose about their stack; moves on/off managed platforms

### Takeaway
I did not find a named vertical company with a public engineering post explaining a move off or onto Vapi/Retell. Evidence is individual developer write-ups and vendor-authored comparisons that frame the tradeoff as control and cost versus DevOps burden.

### Cited Findings
- One engineer's write-up describes running inbound voice agents on Vapi plus n8n, then rebuilding on LiveKit, stating end-to-end latency "is the product" and using worker prewarm to remove startup overhead; Deepgram for STT — [From Vapi to LiveKit](https://xagi-labs.github.io/blog/from-vapi-to-livekit-hard-won-lessons-building-production-voice-ai-agents) (search summary; a single individual's account)
- Vendor comparison framing: choose LiveKit or Pipecat for open-source control if you can run your own infrastructure; you take on the DevOps a managed platform handles — [AssemblyAI orchestrators compared](https://www.assemblyai.com/blog/orchestration-tools-to-build-ai-voice-agents) (vendor, search summary)
- Typical self-assembled pipelines in guides: Deepgram STT, GPT-4.1 mini or Claude as LLM, ElevenLabs or Cartesia TTS, on LiveKit — [Fora Soft](https://www.forasoft.com/blog/article/livekit-ai-agents-guide), [RapidDev](https://www.rapidevelopers.com/build-ai-agent/how-to-build-a-voice-ai-agent) (agency marketing)

### Inferences
- Consistent with the existing notes: at low volume platform choice matters less than the data posture and testing story; I cannot claim a trend of companies leaving managed platforms.

### Gaps
- Not found: first-party stack disclosures (engineering blogs, job postings) from named vertical voice-AI companies; reasons for leaving Vapi/Retell from a named company.

## B2. Model families, latency and cost for phone-agent "brains"; fast-small plus larger model pattern

### Takeaway
The two-tier pattern (small fast model for most turns, larger model for hard turns or in parallel) is widely described in engineering blogs, with first-token numbers in the 180-350 ms range for small models versus about 1000 ms for frontier models. These are blog figures, not benchmarks.

### Cited Findings
- A LiveKit-based write-up starts a small model immediately and reports about 329 ms first token versus nearly 900 ms for the large model — [Voice Agent Latency Playbook](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook) (search summary; blog)
- A June 2026 guide: about 350 ms first token for an optimized small model, over 1000 ms for a frontier model; routing simple turns to the small model; another source reports a classifier sending about 70% of traffic to a small model, 25% medium, 5% large with a 180 ms median first token — [Latency budget guide](https://geetpurwar.pages.dev/blog/voice-ai-latency-budget-sub-second-phone-agents/), [Futureagi](https://futureagi.com/blog/how-to-optimize-voice-agent-latency-2026/) (blogs, unverified)
- Perceived latency defined as end-of-utterance delay plus LLM first token plus TTS first byte; one measured P95 LLM first token was 2,246 ms on simple turns, showing tail risk — [Voice Agent Latency Playbook](https://huggingface.co/blog/dvalle08/voice-agent-latency-playbook)
- Caveat from same results: streaming and output length matter more than raw size — same source family

### Inferences
- A router or "small model speaks, larger model decides tool calls" design is common practice, but I found no first-party production disclosure from a named company. Cost per minute for the LLM layer is in the existing notes ($0.0008-0.04/min depending on model); not re-derived.

### Gaps
- Not found: named production phone agents disclosing which model family they run in late 2026; measured cost per minute from a production operator.

## B3. Frameworks, standards, durable workflows, memory: proven versus hype

### Takeaway
MCP is now the de facto connector standard (vendor adoption, Linux Foundation governance) and incumbents in the owner's own trade shipped MCP connectors in 2026. Durable-execution engines are credible for long-running agent work, with Temporal the most established. Agent memory products are vendor-benchmarked only.

### Cited Findings
- MCP was donated by Anthropic to the Linux Foundation's Agentic AI Foundation on Dec 9, 2025; platinum members reported as AWS, Anthropic, Google, Microsoft, OpenAI; a secondary source dates the donation to May 2026, conflicting; stable spec revision reported as 2025-11-25 (secondary); one source claims 97 million monthly SDK installs in March 2026 (promotional blog) — [InfoQ](https://www.infoq.com/news/2025/12/agentic-ai-foundation), [MCP directory](https://mcp.directory/blog/mcp-foundation-linux-foundation-aaif-2026-explained) (search summaries)
- MCP in business tools: Jobber (Sept 2026) and JobTread (Apr 2026) ship official connectors (see A1)
- Durable execution: Temporal reported $550M Series E at $12.55B valuation in Sept 2026, Restate a $20M Series A weeks later (one news source); Temporal described as most battle-tested; Inngest easiest to start but step-based pricing can multiply with agent retries; Temporal event history can bloat with large LLM payloads — [Forkast](https://forkast.news/durable-execution-is-the-next-agent-infrastructure-sub-sector), [Particula](https://particula.tech/blog/durable-execution-ai-agents-temporal-inngest-restate) (search summaries; vendor-adjacent). Vercel Workflow not researched here.
- Memory: Mem0, Zep and Letta publish self-reported benchmark scores (for example Mem0 92.5 LoCoMo, 94.4 LongMemEval); an earlier Mem0 algorithm scored about 49.0 on LongMemEval in an independent evaluation; one review says every score is vendor-run and none independent — [Mem0 blog](https://mem0.ai/blog/ai-agent-memory-benchmark), [Hightower substack](https://rickhigh.substack.com/p/eight-agent-memory-systems-none-of) (search summaries)

### Inferences
- Proven enough for a single small business: MCP for connectors, a plain Postgres-backed store for memory, durable workflow only if long-running approvals or retries are needed. Treat dedicated memory products as optional and unproven; this is judgment, not evidence.

### Gaps
- Not found: agent SDK comparisons (OpenAI, Anthropic, Google) in this pass; Vercel Workflow adoption evidence; independent production adoption data for Temporal/Inngest/Restate in agent use.

## B4. Per-call and per-month cost: self-assembled versus managed receptionist subscription

### Takeaway
Managed AI receptionist subscriptions run tens to a few hundred dollars a month; self-assembled per-minute costs from the existing notes are about $0.03-0.06/min before hosting. Neither side includes owner-assistant LLM costs.

### Cited Findings
- Rosie about $49/month for 250 minutes ($149 for 1,000; $299 for 2,000); Goodcall about $59-79/month priced by unique callers (extra $0.50 each over cap); Smith.ai figures conflict by source (AI tiers from about $95/month for 50 calls to $800 for 500; hybrid human about $292-300/month for about 30 calls); Ruby about $235/month and up for live receptionists. Sources disagree and many are affiliate comparisons — [DEV Community pricing comparison](https://dev.to/voicefleet/i-compared-every-ai-receptionists-pricing-in-2026-heres-what-they-actually-cost-20lb), [Fast.io Smith.ai review](https://fast.io/resources/smith-ai-review-2026), [OnceHub](https://www.oncehub.com/blog/answering-service-cost) (search summaries)
- Self-assembled per-minute figures (about $0.033-0.057/min plus hosting) are in the existing 2026-11-12 frameworks note and not repeated

### Inferences
- At tens of calls per day a managed receptionist subscription is likely cheaper than building on a purely cost basis; the case for custom build rests on integration with owner assistant, CRM and control, not minute price. Check against the user's actual call volume.

### Gaps
- Not found: reliable single-source current pricing for any managed receptionist (figures conflict); this assumes my search summaries are accurate and I did not open vendor pricing pages.

## B5. Build versus buy evidence

### Takeaway
Evidence is consultant and vendor blogs, not case studies. Common lessons: data readiness, ownership of integrations, ongoing evaluation, decide per layer, underestimating total cost.

### Cited Findings
- Practitioner write-up: every failed build the author saw, including their own, failed because source data was not ready — [Forgeflows](https://dev.to/forgeflows/what-we-learned-building-diy-ai-agents-in-2026-57k7) (search summary)
- Internal builds stall when integration plumbing has no owner — [Tomorrow Today](https://tomorrowtoday.com/blog/why-internal-ai-agent-builds-fail/) (search summary)
- Decide build/buy per layer (models, orchestration, retrieval, evaluation, governance); custom agent needs continuing evaluation infrastructure — same family of sources
- Cost claims range widely (basic agent MVP $50,000-$100,000 per one agency; $2,000-$5,000 per one small-business builder); a Gartner forecast that 40% of custom agent projects will be scrapped by 2027 is repeated in blogs but I did not verify the original — [Raftlabs](https://www.raftlabs.com/blog/how-to-build-an-ai-agent), [Entagl](https://www.entagl.com/blog/build-vs-buy-ai-agents-real-cost) (vendor blogs)

### Inferences
- Treat the above as directional only; the project's staged, verified approach already addresses evaluation and data issues.

### Gaps
- Not found: a documented case of a small construction or trades business building a custom agent system and its outcome; no primary Gartner source retrieved.

## Overall contradictions and caveats
- Jobber: Jobber's own help documentation lists create/send quotes and invoices; a third-party blog (Carly) claims Jobber AI cannot create quotes or invoices. Treated as outdated.
- Jobber MCP: an old third-party blog says no official Jobber MCP exists; Jobber's Sept 29, 2026 announcement says otherwise.
- ServiceTitan Atlas: launch-day statement of limited actions versus later "direct action" coverage unresolved.
- Almost all non-docs sources are search-summary level; verify any number before relying on it.
