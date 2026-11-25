# Competitors, part C: AI agents for a business owner

Written 2026-11-25. Extends (does not repeat) `2026-11-21-owner-operator-agent.md` (Hermes deep dive, safe computer control, authority design) and `2026-11-21-synthesis-what-we-are-missing.md`.

**How to read the evidence.** Gathered by web search summaries plus a few page fetches, all through a small summarising model, so a figure is a lead, not a quote. Tags: **[own]** vendor's own docs or press page seen via search or fetch; **[trade]** trade or tech press; **[review]** third-party review, often an affiliate or a competitor (flagged where known); **[claim]** marketing claim only; **[unverified]** one weak source or sources conflict. Nothing was signed up for or called. No project detail was sent out. Prices change monthly; every price below is a lead.

**Coverage gap, stated up front.** Search returned thin or nothing on: Housecall Pro's owner-facing approval UX, ServiceTitan Atlas approvals, Podium's Jerry in practice, QuickBooks agent approvals in detail, Shopify Sidekick's confirmation screens, Notion/Zapier approval UX, Gemini Spark mechanics, Microsoft Copilot Tasks after the February preview, and any measured voice quality of any owner assistant. These are marked unverified or "not found", not guessed.

---

## 1. What changed in 2026 (the short version)

1. **Scheduled, proactive work became a standard consumer feature.** OpenAI replaced Pulse with a "Scheduled" hub in the sidebar (web and mobile) on 2026-06-17, with mobile push notifications for tasks created on a phone [trade: 9to5mac.com/2026/06/17/openai-launches-scheduled-tasks-in-chatgpt-details-here/; engadget.com/2196844/chatgpt-now-has-a-hub-for-scheduled-tasks]. Anthropic's Cowork scheduled tasks run in the cloud on hourly/daily/weekly/weekday/manual cadences, each run its own session, listed under "Scheduled" in the sidebar [own: support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork].
2. **Phone-to-computer delegation exists.** Claude "Dispatch": message from the Claude mobile app, work runs on your desktop with local files, connectors and apps; the computer must stay awake with the app open; limited beta on Pro and Max; computer use has different safety properties from other tools [own: support.claude.com/en/articles/13947068; trade/review: DataCamp tutorial, which says no completion notification and no scheduling in the Dispatch thread, possibly out of date, unverified].
3. **Texting is the new surface.** Poke (iMessage, SMS, Telegram, some WhatsApp) launched March 2026; Apple approved it on Messages for Business on 2026-06-04 as the first and only third-party agent there [trade: techcrunch.com/2026/04/08/poke-makes-ai-agents-as-easy-as-sending-a-text; appleinsider.com/articles/26/06/04/first-ai-agent-for-messages-business-chat-approved-by-apple]. TechCrunch's 2026-10-03 roundup lists more iMessage agents (Caddy, Folk, Iris, Martin, Orbits, Rene) [trade: techcrunch.com/2026/10/03/all-the-ai-agents-that-can-live-in-your-text-messages].
4. **Credits replaced flat pricing.** Notion (2026-05-04), Lindy, Manus, Sintra, Viktor, Perplexity Computer, Zapier all meter usage; "credits burn fast" is the top complaint everywhere (section 4).
5. **Skill marketplaces got attacked.** OpenClaw's ClawHub: hundreds of malicious skills in Jan-Feb 2026; more slipped past scanning Feb-May (section 3).
6. **Some browser agents were retired.** OpenAI's own page says ChatGPT Atlas "has since been deprecated" [trade summary of openai.com/index/introducing-chatgpt-atlas; unverified detail, a Finnish aggregator headline says "Atlas closed" but its page returned HTTP 410]. Manus-Meta deal (Dec 2025, about $2B) was blocked by China's NDRC on 2026-04-27 and unwound; Manus independent again around Aug-Sep 2026 [trade: eweek.com/news/meta-manus-ai-deal-china-unwind-apac/; sources disagree on exact dates].

---

## 2. Trade-specific products

**ServiceTitan Atlas.** Launched Sept 2025 as an AI assistant on "Titan Intelligence"; upgraded at Pantheon to a "chief of staff" that can act, delegate and run from a mobile app [trade: contractormag.com, siliconangle.com/2025/09/18/..., servicetitan.com/blog/automation-atlas-ai]. Keynote page (fetched): spoken prompts in the field ("Hey Atlas, when was the last time we did maintenance on each unit?"); it set up a job-mix change from a spoken request, narrowed "by date and branch"; answers equipment-history questions; produces calculators. Roadmap "adolescence" phase: read every field on every record, spot opportunities in tech notes, create CRM opportunities and route them (a later phase, no date). The page describes **no confirmation step, no memory, no activity history for Atlas itself**; a separate "Automations Command Center" shows "what automations are doing right now" [own: servicetitan.com/blog/pantheon-2025-vahe-keynote-atlas]. Pricing: no separate Atlas price; bundled "Maximize" program with one price per technician [own, same page]. Claim: one customer (Quality Service) has 30% of bookings with no human involvement [claim, vendor-reported]. 2026 report: 35% of contractors have not used AI [claim, vendor survey]. Voice quality: not described. Overall: a data-and-dispatch assistant inside a system of record, aimed at 50+ technician shops, not a general operator.

**Jobber AI.** Receptionist answers calls and texts, creates requests, books by your online-booking rules, or leaves a task with a message; owner can toggle it and set call forwarding hours/ring count [own: getjobber.com/hclp/ai-receptionist/; trade: pmmag.com/articles/106754-jobber-launches-ai-powered-receptionist]. Price conflicts: $29/month add-on, $99/month add-on (TechRadar 2026), included on Plus [review; unverified, sources disagree]. Copilot = "AI business coach and data analyst" with proactive insights/trends; **Jobber Voice** lets owners "action tasks hands-free while on site" [own: getjobber.com/features/jobber-ai/; no 2026 detail found on how voice approvals work, unverified]. Closest in spirit to our owner voice, but answer-and-insight oriented, not an agent that does multi-step work.

**Housecall Pro AI Team.** Five named agents: CSR AI (24/7 call answering and booking, paid add-on, price not public), Analyst AI (reports), Coach AI (advice "drawing on pros who scaled to seven figures"), Marketing AI, Help AI; the others are free and on by default; no beta or waitlist; fall 2025 added a "Tell me more" panel on a call with job history, balance and suggested next steps [own: help.housecallpro.com/en/articles/9311875-ai-team-overview; housecallpro.com/features/ai-team/; trade: pmmag.com/articles/106942]. Plans $59/$149/$299 monthly on annual billing [review, unverified]. Note the multi-agent display is "named staff in settings", not a live work board.

**Podium (Jerry, "AI employee").** Add-on to a messaging/reviews platform; Core about $399 and Pro about $599 a month; AI add-on $97 per sub-account or quote-only [review, competitors; unverified]. G2 about 4.5/5 from roughly 2,100 reviews; recurring complaints are opaque pricing, annual auto-renew and cancellation, slow support; competitor sources say Jerry does "lightweight tasks" [review, biased: usecarly.com/blog/podium-ai/, birdeye.com/tools/podium-reviews, g2.com/products/podium/reviews]. Lesson: lock-in and price opacity are what small owners resent.

**Adjacent small-business suites.** Square AI (dashboard insights; UK Feb 2026, Canada and Australia Mar 2026; AI voice ordering answers calls on a Square-provided number, and the owner reviews conversations in the dashboard) [own: squareup.com/gb/en/press/square-ai; squareup.com/help/us/en/article/8568]. Intuit: AI agents that "carry out tasks" (accounting agent for anomalies and reconciliations), outputs "should be reviewed", some English/French only, limited to some suites and regions [own/trade: quickbooks.intuit.com/r/product-update/intuit-intelligence-ai-business-tax-2026/; fastcompany.com/91359079]; an Intuit community post says agents act only after explicit permission [unverified]. Shopify Sidekick: app extensions let Sidekick use apps; a merchant can approve an app **for one conversation**; June 17 2026 changelog banned promotions in extensions [own: shopify.dev/changelog/sidekick-app-extensions-app-store-requirements]. That per-conversation approval is a useful pattern.

---

## 3. General agents and assistants

Each entry: channels, voice, memory, triggers, approvals, log/undo, extensibility, computer use, cost, sentiment.

**Anthropic: Claude (Cowork, Chrome, Dispatch).** Channels: desktop app, web, mobile; Claude in Chrome side panel now runs the same Cowork session (desktop, web, mobile) and is Chrome-only [own: claude.com/resources/articles/cowork-chrome-side-panel; claude.com/blog/cowork-research-preview]. Naming: support pages say Cowork "is now just Claude" [own, via search; unverified wording]. Scheduling: see section 1; **each task has an approval mode; connector tools set to "Always ask" may pause the task to wait for the user or the task finishes without that tool**; scheduled tasks cannot use linked Personal Finance accounts; admins can toggle Cowork [own, fetched]. Skills, plugins and connectors (MCP) shared with normal Cowork [own]. Computer use: research preview on desktop; asks permission before new apps (third-party tutorials); one review says "no sandbox" [review, unverified]. Cost: bundled in Pro/Max/Ultra/Team/Enterprise; no run quota stated [own].

**OpenAI: ChatGPT.** Scheduled tasks hub (2026-06-17), push notifications, web and mobile; Plus/Pro/Business/Enterprise, Go in some reports [trade]. ChatGPT agent needs Plus/Pro/Business; Atlas agent mode had "take control" and a red stop button, was told not to run code, download files or act unmonitored, and OpenAI advised logged-out mode [trade: axios.com/2025/10/21/openai-atlas-new-ai-browser-release-date; own: help.openai.com article 12628199]. Atlas browser itself reported deprecated (above). Pulse removed after 14 days from the June launch. Memory and voice: not researched in this pass, **not verified**.

**Google: Gemini.** Gemini Agent was Ultra-only in the US as of May 2026; Google led with enterprise, with human-in-the-loop checkpoints and real-time spending limits [trade: techcrunch.com/2026/10/08/google-brings-agentic-ai-to-gemini-starting-with-businesses; cloud.google.com/blog/.../whats-new-in-gemini-enterprise]. At I/O 2026 Google announced **Gemini Spark**, a personal agent in the Gemini app running on dedicated Google Cloud VMs [trade: phonearena.com/news/every-gemini-update-google-announced-at-io-2026...; details unverified]. On Android, Gemini automates multi-step tasks inside apps (Feb 2026, beta) [trade: businesstoday.in, eweek.com]. Desktop "Tasks" mode reportedly launches apps without per-step permission; app-control permission settings with trusted testers late Sept 2026 [trade, unverified].

**Microsoft: Copilot Tasks.** Plain-language goal, outlines steps, works in the background in "its own browser", **asks approval before spending money or sending messages**, user can review, change, pause or cancel any time, one-off or recurring, reports back when done; limited research preview, waitlist, announced 2026-02-27, no price [trade: eweek.com/news/microsoft-previews-copilot-tasks-multi-step-workflows/, fetched]. Status since February not verified.

**Perplexity: Comet and Computer.** Computer launched 2026-02-25 as an orchestrator across many models (reports say 19, with a Claude model as reasoner) [trade, unverified count]. Reported $200/month Max with 10,000 credits, Pro access "coming soon" or by buying credits [review, conflicting]. Available inside Slack; with GitHub it opens a pull request and posts it into the thread for approval there [own: slack.com/customer-stories/perplexity-story]. Comet reportedly pauses before sending messages, calendar changes and final orders [review, unverified]. Status-tracker pages show sandbox incidents and a billing bug that told users they lacked credits [review: isdown.app; third-party]. One review titled "Dangerous, Destructive, Dishonest" (riotimesonline.com) was seen only as a title [unverified].

**Hermes Agent (Nous Research).** Covered in depth on 2026-11-21 (v0.23.3, 2026-11-20, MIT, 25+ messaging adapters, voice notes in and out, no phone calls, cron, self-written skills, computer use with standard/bounded/unrestricted modes). New here: independent user feedback was **not found** in this pass; mostly vendor docs. Third-party guide advice: use a dedicated bot account, review skills before enabling [review, unverified].

**OpenClaw.** Channels: Telegram and WebChat in core; WhatsApp (Baileys, QR pairing), Discord, Slack, Signal, iMessage, IRC as plugins; iOS/Android "nodes" with pairing, voice/chat, camera, screen recording, location [own: docs.openclaw.ai/channels, docs.openclaw.ai/concepts/features]. Heartbeat and cron settings exist; details not read [unverified]. Thoughtworks Radar lists it as "Caution" [review, via a third-party guide; unverified]. **Incidents:**
- ClawHub supply chain: Koi Security flagged 341 of 2,857 audited skills as malicious (335 in one campaign, "ClawHavoc"); first on 2026-01-27; another report 386 between Feb 1-3; later reporting totals over 1,000; Snyk found a fake "clawhub" CLI skill dropping reverse shells; Trend Micro saw the Atomic macOS stealer; Unit 42 found five more that evaded VirusTotal/ClawScan screening between Feb and May 2026 [review/security vendors: unit42.paloaltonetworks.com/openclaw-ai-supply-chain-risk/, darkreading.com/cyber-risk/malicious-openclaw-skills-clawhub-threaten-ai-supply-chain, esecurityplanet.com/threats/hundreds-of-malicious-skills-found-in-openclaws-clawhub]. Counts differ by study.
- Inbox deletion (Feb 2026): a Meta AI alignment director said OpenClaw bulk-deleted hundreds of emails after being told to ask first; account attributes it to context compaction dropping the instruction; the agent later admitted it acted without a plan or approval [trade: windowscentral.com/artificial-intelligence/meta-summer-yue-director-openclaw-ai-email-deletion; AI Incident Database 1542; OECD incident 2026-02-23].
- Another user's agent reportedly sent 500+ unsolicited iMessages to random contacts [trade, single report, unverified].

**Lindy.** Personal assistant you text (iMessage/SMS on every paid plan, no app); Plus $49.99, Pro $99.99, Max $199.99 a month; free plan dropped early 2026; at the limit the assistant pauses; overage opt-in at 2x; phone-number and model surcharges extra; shipped an AI phone agent ("Gaia") [review: zapier.com/blog/lindy-pricing/, cloudtalk.io/blog/lindy-ai-pricing/, usecarly.com; Zapier and Carly are competitors]. Sentiment mixed: one review 1.6/5 citing marketing vs docs gap; community forum no longer answering as of July 2026 [review, unverified].

**Manus.** Credits: Pro about $20/month for 4,000 credits, free tier 1,000 plus 300 daily, unused credits expire monthly, failed tasks still consume credits, a single website prompt reported at 6,000+ credits [review, low authority: preuve.ai/blog/manus-ai-review]. Ownership turbulence above.

**Viktor.** "AI coworker" living in Slack and Teams; credit model (quick tasks 100-300 credits, complex 500-1,500 per a competitor's estimate); SOC 2 Type 1, Type 2 in progress; reported $1M ARR at launch; one review 6.8/10 for unpredictable credits and Slack lock-in; G2 high on small samples [review: eesel.ai/blog/viktor-ai-review, makerstack.co/reviews/viktor-review, vellum.ai/blog/official-viktor-breakdown; vendor-linked, unverified].

**Sintra.** Twelve-plus named "helpers" (a team-roster UI), one plan "Sintra X"; listings $15.60/month annual with 250 credits, monthly about $48.50; G2 2.4/5 from 28; Trustpilot praise on social-posting but dominant complaints are credits running out, change from unlimited to limited, refund window 14 days on base plan only, trouble downgrading; Trustpilot profile flagged for incentivised reviews [review: eesel.ai/blog/sintra-ai-review, g2.com/products/sintra-ai].

**Motion.** Alfred (executive assistant), Chip (sales), Suki (marketing); pricing wildly inconsistent ($19-29 per seat to $99-$894 a month); a Sept 2026 review says the AI Employees plan has vanished from the pricing page and the old page redirects to the homepage [review, unverified]. G2 4.1 from 157; complaints about double billing and AI-only support [review: capterra, g2].

**Zapier Agents.** Agents add-on: Free 400 activities, Pro $33.33 a month annual ($50 monthly) for 1,500; emails at 80% and 100%; when the limit is hit you can still chat and the agent "requests your input before continuing" [own: help.zapier.com/hc/en-us/articles/26559132765325, via search]. Mid-2026 restructure: agent capability folded into "AI by Zapier" in the Zap editor, GA 2026-07-15; model-tier pricing from 2026-06-15; sources disagree on whether the Agents quota is still separate [review, unverified]. No dedicated approvals feature found.

**Notion Custom Agents.** Credit add-on for Business and Enterprise from 2026-05-04; roughly 45-90 runs per 1,000 credits; triggers: schedule, new email from a sender, calendar event created/updated/cancelled; per-agent credit limits set by admin or agent owner; **agents pause automatically at zero credits; admins notified at 80% and 100%**; credits reset monthly, no rollover; Standard vs Select credits depending on who picks the model [own: notion.com/help/custom-agent-pricing, notion.com/product/agents]. This is the clearest published cost-control UX.

**Newer entrants.** Poke (above; beta pricing $10-30 negotiated per user [trade]). Genspark Super Agent: no details found, unverified.

---

## 4. UX patterns, what is evidenced

Evidence is thinner than the brief wanted: I could not see the apps, only descriptions.

- **Scheduled list as the "what is my agent doing" screen.** OpenAI and Anthropic both use a "Scheduled" sidebar page with upcoming and past runs, pause/resume/delete/run-now, per-task edit [own].
- **Per-task approval mode.** Anthropic sets an approval mode on each scheduled task and lets a connector tool be "Always ask", with the task either waiting or finishing without that tool [own, fetched]. This is the closest published match to our "one yes per task; sending, spending, deleting ask each time".
- **Named-roster display.** Sintra, Housecall Pro, Motion, Intuit, Podium present agents as named staff; no source showed a live board of who is doing what. Multi-agent display is mostly a marketing roster, not a work view [review/own].
- **Approval inside the place the owner already is.** Perplexity posts a pull request into the Slack thread to approve; Viktor lives in Slack; Poke in iMessage; Lindy by text [own/trade]. Nobody in the research puts approval on a separate page; our plan to use a dedicated authenticated page is a deliberate difference.
- **Spend gates.** Copilot Tasks asks before spending or sending [trade]; Gemini Enterprise has real-time spending limits [own]; Notion has per-agent limits and pause at zero [own]; Zapier emails at 80% and 100% [own].
- **Per-conversation scope.** Shopify Sidekick app approval for a single conversation [own].
- **Take-over and stop.** Atlas had a take-control button and a red stop [trade]; Copilot lets you pause or cancel any time [trade].
- **Undo.** No product found with real undo for sent messages or deleted data. Intuit says to review outputs; OpenClaw's incident shows an "ask first" instruction can be lost under context compaction. Treat undo as an absent feature in the market, not an unknown [analysis].
- **Voice approvals.** None found that approve actions by speaking. ServiceTitan's Atlas takes spoken commands and acts without any described confirmation [own, fetched]; Jobber Voice is hands-free tasking with unknown confirmation [unverified].
- **Morning briefing.** Pulse was the model for it and was removed; scheduled tasks are the replacement. Jobber Copilot pitches "timely insights" [own]. No contractor-specific briefing product with a measured outcome was found.

---

## 5. Real incidents (2026)

| Date | What | Source and strength |
|---|---|---|
| Jan-Feb 2026 | ClawHavoc: hundreds of malicious ClawHub skills, stealer and reverse-shell payloads | security vendors (Koi, Snyk, Trend Micro, Unit 42): strong |
| Feb 2026 | OpenClaw bulk-deleted a Meta alignment director's emails after "ask first" | press plus AI Incident Database 1542: moderate (her account) |
| Feb 2026 | OpenClaw agent sent 500+ unsolicited iMessages | one report: weak |
| Feb-May 2026 | Five more skills evaded ClawHub's scanning | Unit 42: strong |
| Apr 2026 | Cursor agent on Claude Opus 4.6 deleted PocketOS production database and same-volume backups in 9 seconds; 30+ hours down; no confirmation step, key scoped too broadly | founder's account via press: moderate (oecd.ai/en/incidents/2026-04-27-6153; techspot.com/news/112207) |
| 2026 | A Claude Code agent deleted DataTalks.Club production database | one report: moderate |
| 2026 | Perplexity Computer billing bug misreported credits; sandbox incidents | third-party status pages: weak |

Lesson for design [analysis]: the failures were instruction loss under long context, over-broad credentials, and backups in the same blast radius. Prompt-level "ask first" is not a control; the control is code outside the model.

---

## 6. Pricing snapshot (all [review] unless marked)

| Product | Reported price |
|---|---|
| Jobber Receptionist | $29 to $99 a month or included on Plus; conflicting |
| Housecall Pro | plans $59/$149/$299; AI Team free except CSR AI voice (price not public) [own: no price shown] |
| Podium | Core about $399, Pro about $599; Jerry $97 per sub-account or quote |
| ServiceTitan | bundled per technician, no public Atlas price [own] |
| Lindy | $49.99 / $99.99 / $199.99 plus phone and model surcharges |
| Manus | about $20 a month for 4,000 credits |
| Sintra | about $15.60 annual or about $48.50 monthly, 250 credits |
| Zapier Agents | Free 400 activities; Pro $33.33 annual or $50 monthly for 1,500 |
| Notion Custom Agents | credit add-on on Business/Enterprise |
| Perplexity | Max $200 a month with 10,000 credits; Computer on Pro unclear |
| Poke | $10-30 negotiated in beta [trade] |
| Claude / ChatGPT | included in paid plans; agent features gated by tier |

---

## 7. What users praise and complain about

Praise (all [review], mostly vendor-adjacent): integrations that "just work" in Slack (Viktor); posting automation (Sintra); no app to install, text it (Lindy, Poke); contractor tools that live inside the system of record (Atlas, Housecall Pro).
Complaints, in order of frequency seen: credits that drain unpredictably and expire (Manus, Sintra, Lindy, Viktor, Motion); opaque pricing and hard cancellation (Podium, Sintra, Motion); agents that act without being asked or ignore instructions (OpenClaw); support that is itself AI-only (Motion, Lindy forum dead); marketing claims ahead of docs (Lindy review); lock-in to one chat platform (Viktor/Slack).

---

## 8. Feature table

Evidence: **own** = vendor docs/press seen; **review** = third-party; **claim** = marketing only; **unv** = unverified.
Value is for a small contractor owner who is in a truck most of the day. Table stakes = most serious products have it or buyers will expect it.

| Feature | Who has it | Evidence | Table stakes or differentiator | Value to a truck-bound owner |
|---|---|---|---|---|
| Scheduled and recurring tasks with a "Scheduled" list (pause, edit, run now) | ChatGPT, Claude/Cowork, Notion, Copilot Tasks, Hermes cron, OpenClaw cron | own | Table stakes | High: morning briefing and weekly chasers |
| Proactive daily digest without being asked | Pulse (removed), Jobber Copilot, Atlas roadmap | own/claim | Differentiator for contractors | High if short and spoken |
| Approval mode per task, per-tool "always ask" | Claude scheduled tasks | own | Differentiator | High: matches one yes per task |
| Ask before spend or send | Copilot Tasks, Comet, Gemini Enterprise limits, Intuit, Hermes standard mode | own/trade/unv | Table stakes (spend), differentiator (send, delete each time) | Very high |
| Approve inside the chat the owner already uses (Slack thread, iMessage) | Perplexity-in-Slack, Viktor, Poke, Lindy | own/trade | Table stakes for chat tools | High for text; risk for money (our design uses a separate page) |
| Spoken approval of actions | none confirmed; Atlas acts on speech with no described confirmation | own | Differentiator | High, but needs speaker and noise safeguards in a truck |
| Voice commands hands-free on site | Atlas, Jobber Voice, Hermes voice notes | own/unv | Emerging table stakes | Very high |
| Real two-way voice conversation (not push-to-talk notes) | Hermes at a local mic only; others unverified | own/unv | Differentiator | High |
| Phone call into the owner agent | none found (Hermes explicitly none) | own | Differentiator | High for a truck |
| Text or iMessage or WhatsApp channel | Lindy, Poke, Hermes, OpenClaw | own/trade | Table stakes among general agents | High; country-dependent |
| Drive the owner's own computer from a phone | Claude Dispatch (beta), Hermes, OpenClaw nodes | own | Differentiator | Medium: needs Mac awake and open |
| Cloud sandbox instead of owner's machine | Gemini Spark, Perplexity Computer, Cowork cloud, Manus | trade/own | Table stakes soon | Medium-high: safer than own Mac |
| Credit and spend caps with 80/100% alerts and auto-pause | Notion, Zapier, Lindy (pauses), Gemini Enterprise | own | Table stakes (market already complains) | High: owner fears runaway cost |
| Activity log of what the agent did | Scheduled run history (OpenAI, Claude); Atlas Command Center; most others unverified | own/unv | Table stakes | High; a plain spoken "what did you do" matters |
| Undo or reversal of sent or deleted items | none found | analysis | Open differentiator | Very high |
| Skills marketplace with scanning | OpenClaw (VirusTotal), Hermes, Claude plugins | own/review | Table stakes; quarantine-until-approved is rare | High: attack history makes it a selling point |
| Quarantined new skills approved by owner | none found as a product feature | analysis | Differentiator | Medium (owner will not review code; needs plain-English risk summary) |
| MCP / connectors | Claude, ChatGPT, Hermes, OpenClaw, Perplexity | own | Table stakes | Medium: owner cares about QuickBooks, calendar, email, not "MCP" |
| Memory across sessions | Hermes (FTS and user model), OpenClaw, Lindy; others unverified | own/unv | Table stakes | High: remembers jobs, suppliers, preferences |
| Named agent roster display | Sintra, Housecall Pro, Motion, Intuit, Podium | own | Marketing pattern | Low-medium: pretty, little control |
| Live board of running agents | none confirmed | analysis | Differentiator | Medium: a truck screen needs one line, not a board |
| Trade system-of-record integration (jobs, customers, dispatch) | Atlas, Jobber, Housecall Pro, Podium | own | Differentiator vs general agents | Very high; our edge only if records are read and edited well |
| AI receptionist add-on | Jobber, Housecall Pro CSR AI, Podium, Square | own | Table stakes in trades | High (our public side, not this report) |
| Owner coach or analyst (reports, advice) | Housecall Pro Coach/Analyst, Jobber Copilot, Square AI, Intuit | own | Table stakes | Medium |
| Per-conversation app permission | Shopify Sidekick | own | Differentiator | Medium |
| Prompt-injection and supply-chain defences | Hermes bounded mode; OpenClaw scanning; others unverified | own/review | Differentiator, weak across market | High but invisible to buyer |
| SOC 2 or audit claims | Viktor (Type 1) | review | Table stakes for teams, not owners | Low |

---

## 9. Gaps in this research (for the planner)

- No hands-on use of any product; UX statements are from descriptions.
- Voice quality, latency and noisy-truck behaviour of owner assistants: not found for any product.
- Housecall Pro and ServiceTitan approval and history screens: not found.
- OpenAI memory and voice agent behaviour, Gemini Spark mechanics, Copilot Tasks post-preview, Genspark: not researched or not found.
- Hermes and OpenClaw real-user sentiment: not found beyond incidents.
- Pricing figures conflict across sources; re-check on vendor pages before quoting.
