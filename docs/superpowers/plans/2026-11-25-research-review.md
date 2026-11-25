# Review of the competitor research of 2026-11-25

Reviewer: Fable, 2026-11-25. I wrote none of the six reports and none of the code. I read all six,
re-checked in our code every "we have" and "we lack" that the plan rests on, and re-checked on the
web the competitor claims behind the top features. Nothing was run: no test, build, server or
install. Code paths are in the main checkout at `ef22aae`. Web checks used generic terms and public
pages only.

The plan is `2026-11-25-competitor-gap-and-ui-plan.md`, beside this file.

## 1. Overall judgement

The reports are honest about their limits and mostly right. Their weakness is the one they state:
nobody used any product, so every competitor fact is a vendor page, a review summary or a rival's
blog. Three things follow for the plan:

1. Trust the direction, not the numbers. Prices and booking rates are leads.
2. "Nobody does X" means "we did not find X". I found two such claims that were wrong (rows C-3 and C-4).
3. The inventory of our own product is the strongest report. Every code claim I re-checked held,
   with small errors of count.

## 2. Claims about our own code

| # | Claim (report) | Result | Evidence |
|---|---|---|---|
| A-1 | Nothing runs the follow-up functions on a timer; they fire only when someone presses run (inventory) | **Held.** This is the most important finding of the round | `runFollowUps(` is called in four places only: `src/http/admin/follow_up_actions.ts:107`, `src/services/follow_ups/board.ts:399`, `scenarios.ts:70`, `due_control.ts:85`. The owner server's timers (`src/cli/owner_server.ts:134,149`) resume agent runs and tick the daily briefing |
| A-2 | The owner gets no plain summary of an ordinary call (synthesis of 11-21, gap 5) | **Held.** | The stored summary is counts: "Caller turns: 4. Leads: 1. ..." (`src/receptionist/finalize.ts:65-82`). Only urgent calls alert the owner (`src/services/delivery/source_alert.ts`) |
| A-3 | A customer cannot accept an estimate; the owner records acceptance (inventory) | **Held.** | No accept route in `src/http/site`; no signature or option field in `src/db/schema_office.ts` |
| A-4 | No payment taking of any kind (inventory) | **Held.** | No payment folder in `src/adapters/` (18 folders, none for payment); the only hits for "stripe" are card-safety word lists |
| A-5 | No two-way calendar; one-way feed only (inventory) | **Held.** | No `googleapis`, CalDAV or OAuth anywhere in `src` |
| A-6 | No phone can reach the product: every server listens on this computer only (inventory, iPhone report) | **Held** for owner, site and test phone | `src/cli/owner_server.ts:132`, `site_server.ts:57`, `phone_server.ts:64`. The inspection and carrier servers take a host setting (`admin_server.ts:94`, `carrier_server.ts:200`) |
| A-7 | No home-screen app parts, no push (inventory) | **Held.** | No service worker, manifest or push code in `src` |
| A-8 | The inspection pages run no JavaScript (UI report) | **Held.** | `src/http/admin/app.ts:53`: `default-src 'none'; style-src 'self' 'unsafe-inline'`. Site, test phone and owner page allow script from our own address only (`site/security.ts:9`, `phone/app.ts:60`, `owner/http/app.ts:53`) |
| A-9 | "8 nav groups, 31 nav items" (UI report; repeated in my brief) | **Wrong.** 7 groups, 24 items | `src/http/admin/layout.ts:12-72`; the rendered `var/ui_preview/index.html` has 24 nav links |
| A-10 | 24 test files touch the inspection pages; about 9,470 lines of page code; owner page about 670 (UI report) | **Held.** | 24 files under `tests/` import `http/admin`; 9,469 and 666 lines counted |
| A-12 | Tasks, leads and contacts are read-only on the pages (inventory) | **Held.** | The admin has no task, lead or contact action; its writes are the follow-up, office, resale, photo, function, unanswered and desk actions (`routes_office.ts:52`, `routes_resale.ts:148`, `routes_follow_ups.ts:76-111`, `app.ts:275`) |
| A-13 | Search of contacts, leads and calls is on the pages (inventory, section 5: "TOOL, PAGE") | **Overstated.** The pages have one filter, on calls | `src/http/admin/app.ts:164`. Search is an owner tool only |
| A-14 | No view of text messages or web chats; no thread per person (UI report, 3.4 item 4) | **Held, and worse than stated.** Inbound texts and chats appear on no page at all | No view under `src/http/admin` reads inbound messages; a contact page lists calls, leads, visits and tasks only (`view_contacts.ts:155-230`) |
| A-15 | Approvals are spread over several places (UI report; FL-18) | **Held.** | The desk page, the follow-up outbox, office documents, the owner page and a command (`pnpm deliver --approve`) each approve something different |
| A-17 | Two separate colour sets for the inspection pages and the owner page (UI report, 3.4 item 11) | **Held.** | `OWNER_CSS` in `src/owner/http/page.ts` defines its own colours |

What I looked at with my own eyes: four screenshots (overview, assistant, estimates, desk). They
confirm the session log's reading. The pages are a dark engineering console: small capital letters
with wide spacing, a "READ-ONLY" badge, a breadcrumb that says "INSPECTION", tiles that count things
and offer nothing to do, decoration (arcs, a grid, corner ticks), and two unstyled grey buttons on
the one page that approves an action on the computer.

## 3. Claims about competitors, re-checked on the web

| # | Claim | Result | Source read today |
|---|---|---|---|
| C-1 | Jobber's receptionist answers calls and texts, books, texts back hang-ups, gives a summary, transcript and recording, lets the owner take over a text thread, transfers on urgent words, does not quote; quoting helper "coming soon" | **Held.** | getjobber.com/features/ai-receptionist |
| C-2 | Jobber's receptionist is a US$29 add-on | **Held, but it left out the limit.** The add-on covers about 30 conversations a month (one Jobber help page says 100); more cost about 79 cents each, per third parties. "Cheap" is true only for a quiet phone | search summary of Jobber help pages; not read on a live price page |
| C-3 | Jobber: "deposits, e-sign by name ... not described" (suites report, section 1) | **Wrong.** Jobber's help pages describe a customer approving a quote in its client hub, signing by drawing or typing a name, and "Approve & Pay Deposit" in one step. Signed approval with a deposit is standard even in the cheapest suite | help.getjobber.com (quote approvals; deposits on quotes), via search summary |
| C-4 | "No competitor was found with an owner-only voice assistant that acts" (receptionist report, 1.4 and table) | **Wrong, and contradicted by the suites report.** Jobber's mobile voice for admins creates quotes and sends invoices; ServiceTitan's Atlas takes spoken orders. An owner's voice that acts is not ours alone. What nobody was found doing is asking for a yes before it acts and controlling a computer | suites report section 1 and owner-agents report section 2 (their own fetched pages); I did not re-fetch |
| C-5 | Housecall Pro's AI "answers calls, texts and chats" (UI report 3.1) | **Wrong for texts.** Its help page says texting is "coming soon". The same page contradicts itself on booking ("coming soon" in one place, a working permission in another). Call log in the inbox and the "Test CSR AI" button held | help.housecallpro.com, CSR AI overview |
| C-6 | Hatch: outbound calls, estimate follow-up, missed-call follow-up, warm transfer with a spoken summary, one-click test calls, 40 or 46 languages | **Held** (both language figures are on the page) | usehatchapp.com/ai-voice |
| C-7 | Handoff: voice to estimate from US$119; up to five options per proposal on the US$239 plan; takeoff and MCP on the top plan | **Held.** E-signature is offered but the page does not say on which plan | handoff.ai/pricing |
| C-8 | JobTread: US$199 a month plus US$20 a user, every feature, e-signatures, customer portal, online payments, change orders | **Held.** | jobtread.com/pricing |
| C-9 | Square "Squaremates", 12 Nov 2026, free to US sellers, acts on multi-step tasks | **Held.** | squareup.com press page |
| C-10 | iPhone home-screen web apps: push since iOS 16.4 and only when installed; no background sync; sign-in with Face ID (WebAuthn); since iOS 26 any site added to the Home Screen opens as an app | **Held.** Page last updated 13 Oct 2026. It says nothing on background audio or the microphone with the screen locked | firt.dev/notes/pwa-ios |
| C-11 | CarPlay accepts voice-conversation apps since iOS 26.4; needs Apple's approval; at most three screens | **Held.** iOS 26.4 shipped 24 Mar 2026; one such app is confirmed shipped | 9to5mac, MacRumors, AppleInsider via search; Apple's entitlement page exists |
| C-12 | Astryx: MIT, "Currently in Beta", React 19, StyleX | **Held.** | github.com/meta/astryx and the clone's `README.md:11`, `packages/core/package.json` (0.7.18) |

## 4. Claims about Astryx, re-checked in the clone

| # | Claim | Result | Evidence (paths under the clone) |
|---|---|---|---|
| S-1 | A chat family with tool-call rows that show status, target and duration | **Held.** | `packages/core/src/Chat/ChatToolCalls.tsx`, `ChatToolCalls.doc.mjs:22,40` |
| S-2 | Templates for an inbox, a work item, an approvals-style console, an AI chat, a phone drawer | **Held.** | `packages/cli/assets/templates/pages/table-inbox`, `work-item-detail`, `incident-console`, `ai-chat`, `messaging-shell`; `packages/core/src/MobileNav`, `AppShell/AppShellMobileContext.tsx` |
| S-3 | Full quality needs Safari 26; Safari 17 to 25 "functional" with menus that may sit wrongly | **Held.** This matters: an iPhone not yet on iOS 26 is in the lower tier | `packages/cli/assets/docs/browser-support.doc.mjs:43-51,94` |
| S-4 | "About 228" places set inline styles | **Close.** I count 252 outside tests. Our owner page's rule forbids inline styles today, so this needs the spike | grep of `style={` in `packages/core/src` |
| S-5 | Astryx's style sheet cannot be used on hand-written pages | **Plausible, not proven.** The report marks it an inference. 295 of about 320 component files are client components; class names are produced by the build | `packages/core/src/serverSafeComponents.test.ts`; needs the spike |
| S-6 | A React app means "hundreds of transitive packages" | **Unverified, likely overstated for what runs in the browser.** Core has one dependency and three peers (React, React DOM, StyleX). Build tools would add more | `packages/core/package.json` |
| S-7 | The rules for showing agent states are unfinished | **Held.** | `docs/design/agentic-states.md` (authority: draft) |
| S-8 | No bottom tab bar for phones (not claimed, but the plan needs one) | Checked: none. The phone pattern is a drawer. A bottom bar would be ours | `packages/core/src` has `MobileNav` and `BottomSheet` only |

## 5. What stays unverified

- Every claim about Avoca, Netic, Broccoli, Sameday, Smith.ai, Podium, Workiz, ServiceTitan's Atlas and the general agent products. None is load-bearing for waves 1 and 2.
- Every price not listed in section 3, every review count, every booking rate.
- "Nobody combines contractor job records with a resale desk." Found by search, not by survey. Treat it as likely, not known.
- The native-iPhone facts the iPhone report took from memory: call-style ringing rules, audio with the screen locked, App Store rules on wrappers, account deletion and payments.
- Whether an installed web app keeps the microphone when the iPhone's screen locks. No source says. Only a test on a real phone settles it.
- Whether push to an installed web app stays reliable over weeks. Reports of lost subscriptions exist; no measurement.
- The size of Astryx's built files, and whether it loads under our content rules without loosening them. The clone has no built files.
- That any part of our product works outside simulation. Nothing in this review changes that: no real model, call, message or browser walk has happened.

## 6. Things the reports did not say that the plan needs

1. The owner's side is two separate programs with two ways in: the inspection pages (a password Bobby sets) and the Assistant page (a link with a one-time token, `src/cli/owner_server.ts`). A contractor will see that as two products. The plan treats this as a design fact, not a bug to fix in wave 1.
2. Our lead over the market is on paper only. Read-back, approvals by exact words, negotiation inside a policy and the resale desk exist in simulation. The competitors' weaker features have answered real calls. The first real-model run is worth more than any feature in the plan.
3. Most of what looks like "missing features" is missing reach: the function exists as an owner tool or a command, and no page lets a person do it (close a task, approve a message, see a text).
