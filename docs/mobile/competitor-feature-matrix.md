# Gandalf app feature matrix: Myco and competitors

Researched 2026-12-12 from vendor pages and third-party roundups (no live product tested). Features and UX only, no branding. "Gandalf today" comes from a read of the repo (`src/`, `docs/limitations.md`); everything Gandalf has is **tested in simulation only**, nothing has met a real call or real customer.

Priority: **P0** = in the first app release, **P1** = soon after, **P2** = later or optional.

## 1. What makes Myco easy (copy the pattern, not the look)

1. **Talk to it like a person.** Text or voice-note the assistant; no dashboard to learn. In our app: a chat screen is the home screen, with a mic button.
2. **It texts you first.** Proactive nudges ("3 quotes went quiet", "deposit late") instead of you going looking. In our app: push notifications that open straight into a ready-to-approve card.
3. **Nothing goes out without your OK.** Every client message is a draft you approve or edit with one tap.
4. **Three-step setup.** Connect email, tick calendar and mail, accept terms. Free tier with no card. In our app: pair phone to the computer by QR, connect Google or Microsoft, done.
5. **Plain-language recurring jobs.** "Every Monday, check unpaid invoices and tell me."
6. **Learns your voice.** Drafts sound like the owner after the first week.
7. **You choose what it can see.** Per-app connect and disconnect switches.
8. **Morning and weekly brief.** One message with today's calendar, what's due and drafts waiting.

Competitors' ease patterns worth stealing: train the receptionist from your website URL and be live in minutes (Rosie, Upfirst, Marlie); reuse settings you already entered so it is "ready day one" (Jobber); watch a live AI conversation and take it over (Jobber); test the receptionist by calling it from the app (Quo).

## 2. Feature matrix

### Owner assistant (Myco's core)

| Feature | Who has it | How it works / UX | Gandalf today | Priority |
|---|---|---|---|---|
| Chat with your assistant by text or voice note | Myco, Lindy | iMessage/WhatsApp/SMS/web; voice notes accepted | Have: owner agent and owner chat/voice desk (`src/owner/`), computer-only | **P0** (phone chat screen) |
| Proactive alerts to the owner | Myco | Assistant texts first when something needs you | Have: owner alerts and heartbeats, queued not sent | **P0** (push notifications) |
| Approve or edit every outgoing message | Myco, Lindy, Jobber (takeover) | Draft shown, reply/tap to approve or edit | Have: approvals desk (`src/domain/approvals`) | **P0** (approval cards) |
| Morning brief / weekly brief | Myco | Calendar + inbox + due items + drafts | Have: day view (`src/owner/day.ts`) | **P0** brief, P1 weekly |
| Plain-language recurring tasks | Myco | "Every Monday check..." then texts results | Partial: automations engine exists; owner can't define new ones in words | **P1** |
| Learns your writing style | Myco | Drafts sound like you | Gap | P1 |
| Choose which apps it can see | Myco, Lindy | Per-app connect/disconnect | Partial: computer-use grants and owner switches | **P0** (settings screen) |
| Ask your business questions ("who owes me?") | Housecall Pro Analyst/Accountant AI, Jobber AI Chat | Natural-language answers from your records | Have: owner agent tools over CRM, money, jobs | **P0** |
| Buy things for you with approval of each total | Myco Pay | Wallet connector, approve every total | Gap (spend caps exist) | P2 |
| Web and long-document research | Myco Ultra | Assistant researches on request | Partial: computer-use browser tools | P2 |
| Group chats with clients and team | Myco paid tiers | Assistant in a shared thread | Gap | P2 |

### Customer-facing receptionist (competitors' core)

| Feature | Who has it | How it works / UX | Gandalf today | Priority |
|---|---|---|---|---|
| 24/7 AI phone answering, FAQ from business data | All receptionists (Rosie, Goodcall, Upfirst, Smith.ai, Quo, Allo, Jobber, Housecall Pro, Workiz, Podium) | Forward your line or port number | Have: voice receptionist, facts from `config/business/` only | **P0** (app shows it) |
| Call summaries, transcripts, recordings | Nearly all | Texted/emailed/shown in app | Have: call record, spoken report | **P0** (calls list + detail) |
| Live call feed / listen in / take over | Jobber (chat takeover), Rosie app | Watch a live AI conversation, take over | Gap | P1 |
| Book appointments during the call | Most (often higher tier) | Google Cal, Calendly, Acuity, FSM schedule | Have: booking with read-back and caller confirmation | **P0** |
| Warm transfer to owner, urgent-keyword escalation | Most; Marlie texts on-call tech | Transfer on "burst pipe", emergencies | Have: emergency lexicon, owner alerts, fallback transfer | **P0** (urgent push + call back) |
| Missed-call text-back | Allo, Jobber, Quo | Auto text to callers who hang up | Partial: text channel has no provider yet | **P0** |
| SMS/text conversations with customers | Most | Two-way text inbox | Partial: text channel, no provider | **P0** (inbox) |
| Spam filtering, spam not billed | Rosie, Upfirst, Smith.ai | Screen robocalls | Built, tested in simulation (D-188, 2026-12-19): rule-based spam screening after the call (blocked numbers, repeat empty calls, phrases), never for an urgent call; block / unblock / not spam from the phone | P1 |
| Multilingual (English + Spanish, some French) | Most | Caller's language | Partial: other-language handling | P1 |
| Train from website URL, live in minutes | Rosie, Upfirst, Marlie | Paste URL, agent learns | Built, tested in simulation (D-164, 2026-12-13): the owner gives his URL (phone, desktop Setup page, `pnpm onboard --website`); a few pages are read safely and each fact is shown with its page and words for him to accept or reject; nothing is learned without his yes. Off on a computer until `ONBOARD_WEBSITE=on` | **P0** onboarding pattern |
| Test call from the app | Quo | Call your own agent to try it | Built, tested in simulation (D-164): More > Setup > Practice call runs a scripted practice conversation on the computer and shows it line by line, labelled practice. Not a phone call: no carrier is involved | **P0** |
| Caller memory (knows repeat customers) | Allo, Avoca | Recognises returning callers | Have: caller id + contacts | P1 |
| Service-area check, trip-fee quote | Marlie | Checks address, quotes fee | Built, tested in simulation (D-188, 2026-12-19): the receptionist checks a postal code or town against the configured area and states a trip fee only from pricing; unknown until the owner configures it (FL-407) | P1 |
| Human answering-service backup | Smith.ai, Ruby, Abby | Live agent when AI can't | Gap (fallback is callback/voicemail) | P2 |
| Web chat widget | Avoca, Podium, GHL | Same agent on website | Partial: site server | P2 |
| Pick a voice / voice cloning | Upfirst (40+ voices), Sameday | Choose agent voice | Gap | P2 |

### Leads, quotes, jobs, money (field-service tools)

| Feature | Who has it | How it works / UX | Gandalf today | Priority |
|---|---|---|---|---|
| CRM: contacts, leads, lead status | Jobber, Housecall Pro, Workiz, Thryv, GHL | Client list fed by calls and forms | Have: contacts, lead status, CRM tools | **P0** |
| After-hours lead replies | Myco, receptionists | Drafted reply in your voice | Have: follow-up engine + drafts | **P0** |
| Quote/estimate builder with templates, e-signature | Jobber, Housecall Pro, ServiceTitan | Build on phone, client signs | Partial: estimate tools, price book CSV; no e-sign | **P0** quote, P1 e-sign |
| AI-drafted quotes and line items | Jobber "draft for me", Housecall Pro, ServiceTitan | Describe job, AI fills quote | Partial: owner agent + pricing domain | P1 |
| Quote follow-up when client goes quiet | Myco, Jobber, Avoca | Auto nudge after N days | Have: quote follow-up builders | **P0** |
| Appointment reminders, confirmations, no-show rebooking | Myco, Jobber, most FSM | Day-before text, reschedule | Have: visit follow-ups, appointment changes | **P0** |
| Invoices and invoice chasing | Myco (QuickBooks), Jobber, Housecall Pro | Flag overdue, prepare reminders | Have: invoice follow-up builders, money tools | **P0** |
| Take card payments, tap-to-pay, auto-pay | Jobber, Housecall Pro, Podium | Pay link or tap phone | Built, tested in simulation (D-181, D-182, 2026-12-19): pay link for an invoice through a payment adapter (hosted checkout, off until Bobby sets it up, `docs/runbooks/payments.md`), sent through Approve, signed webhook records the payment; no tap-to-pay or auto-pay | P1 (via payment adapter) |
| Customer financing | Housecall Pro (Klarna, Wisetack) | Offer financing on quote | Gap | P2 |
| QuickBooks / FreshBooks sync | Myco, Jobber, Housecall Pro | Two-way accounting sync | Gap | P1 |
| Scheduling, dispatch, job checklists, time tracking | Jobber, Housecall Pro, Workiz, ServiceTitan | Calendar, assign crew | Partial: jobs, scheduling, calendar domain; since 2026-12-19 (lane jobsched, simulation only) per-job checklists with saved lists by job type and the owner's own clock (in/out, running timer, total, audited corrections) on the phone's job screen and the office job page. No crew record, so no crew assignment or crew time (FL-392); no dispatch board (FL-396) | P1 |
| Voice job notes from the field | Jobber AI Voice, Workiz "Hey Genius" | Speak to update a job | Partial: owner voice desk | **P0** (mic everywhere) |
| Job photos, upload retry on weak signal | Housecall Pro, Jobber | Camera into job, queued upload | Have: lead photos, photo store | **P0** (camera + offline queue) |
| Review requests after the job | Myco, Sameday, Jobber add-on, Podium | Thank-you text with review link | Have: review follow-up builders | **P0** |
| Reply to Google reviews with approval | Myco, Podium, Thryv, GHL | Draft reply, approve | Gap | P1 |
| Lead ingestion from Yelp/Angi/web forms | Workiz | Parses lead emails | Built, tested in simulation (D-187, 2026-12-19): lead emails from HomeStars, Angi, Yelp, Thumbtack, Houzz, Google Local Services and website forms become leads with their source; layouts not yet checked against real emails (FL-400) | P1 |
| Marketing campaigns, social posts, newsletters | Myco connectors, Jobber add-on, GHL, Podium | Approve each post | Partial: owner campaigns in follow-ups | P2 |
| Reporting / owner analytics | ServiceTitan, Jobber, Housecall Pro | Dashboards, custom reports | Partial: owner console | P1 |

### Product resale (nobody else does this)

| Feature | Who has it | How it works / UX | Gandalf today | Priority |
|---|---|---|---|---|
| Stock list, listings from photos, offers, holds | None found (closest: price books) | Snap photo, AI describes, owner approves listing | Have: resale desk, stock describer (fake only) | **P0** (unique strength) |

### Platform, setup and integrations

| Feature | Who has it | How it works / UX | Gandalf today | Priority |
|---|---|---|---|---|
| Native iPhone and Android app | Jobber, Housecall Pro, Rosie, Quo, Ruby, Abby (Myco has none) | Push, calls, approvals on phone | Gap: owner server is 127.0.0.1 only | **P0** |
| Phone pairs to the computer | None (our model) | QR pairing; code from a command Bobby runs (invariant 12) | Gap | **P0** |
| Gmail/Outlook, Google/Apple calendar | Myco, most | Connect in setup | Partial: calendar link CLI | **P0** |
| Jobber / FSM connectors, Zapier, MCP | Myco (Jobber), Allo, Sameday, Avoca, Jobber MCP | Native connectors, Zapier fallback | Gap | P2 |
| Free tier, usage credits, low-credit warning | Myco, Lindy, Quo | Metered, warned before running out | Built, tested in simulation (D-184, 2026-12-19): More > Usage shows the call caps used this month with a warning on Today at 80%; model spend is "not measured yet" (FL-381) | P1 (usage screen) |
| Offline use in the field | Poorly documented everywhere | Queue actions, sync later | Gap | P1 |

## 3. Where Gandalf can win

Nobody combines a real voice receptionist, a Myco-style owner assistant (brief, nudges, approve-everything) and a field-service core in one phone app, and nobody handles product resale. Myco has the ease but no phone app, no receptionist and no core records; the field-service tools have the core but bolt AI onto a dashboard. Gandalf already has most of both halves in simulation, so the app's job is mainly to put them on the phone with Myco-level simplicity.

## 4. Gaps to build for the app (in order)

1. Mobile API on the owner server reachable from the phone, plus QR pairing (P0).
2. App shell: chat home with mic, approvals inbox, push notifications, calls list, contacts, jobs/quotes, resale camera (P0).
3. Messaging provider live for missed-call text-back and two-way SMS (P0, needs Bobby's OK for any paid account or number).
4. Onboarding: connect Google/Microsoft, train from website URL, test call (P0).
5. Plain-language recurring tasks and writing-style learning (P1).
6. Payments adapter, QuickBooks sync, e-signature, Google review replies (P1).

## Sources

Myco: myco.com/lp/small-business, myco.com, myco.com/pricing, myco.com/apps, myco.com/ai-information, myco.com/blog/meet-myco, myco.com/join/small-business. Receptionists: heyrosie.com/llms.txt, upfirst.ai, smith.ai/pricing, quo.com/blog/best-ai-phone-answering-services, techloy.com/8-best-ai-receptionists-for-home-services-in-2026, withallo.com/blog/best-ai-receptionists-for-contractors (vendor-biased). Field service: getjobber.com/pricing-plans, getjobber.com/hclp/ai-receptionist, usecarly.com (Jobber, Workiz, Podium posts; third-party), housecallpro.com/resources/february-2026-product-updates, servicetitan.com/pricing, botpenguin.com/blogs/gohighlevel-ai-pricing, lindy.ai/pricing, thryv.com. Some prices are third-party estimates and conflict (Jobber receptionist); check before relying on them.

## Pricing snapshot

- Myco: Free (1,000 credits), Starter $19, Pro $49, Ultra $99 per month; 20% off yearly.
- Receptionists: Rosie $49 to $299; Upfirst from $24.95; Goodcall $79 to $249; Smith.ai AI $150 to $500; Quo AI $25 to $199 plus phone plan; Allo $45 plus $45 AI; Sameday $449+; Avoca quote-only.
- Field service: Jobber $29 to $149 (annual) plus receptionist add-on; Housecall Pro $59 to $299; Podium $399+; GoHighLevel $97+ plus $50 AI; Lindy from $29.99/user.
