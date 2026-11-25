# Plan for approval: competitor gaps, the new interface, iPhone or browser

For Bobby, 2026-11-25. Written by the independent reviewer (Fable), who wrote none of the research
and none of the code. Evidence: `2026-11-25-research-review.md`, beside this file. **Approved by Bobby on
2026-11-25 (D-100, D-101) with two changes: F-13 moves into wave 2; F-18, a job photo update for the
customer, joins wave 2. Nothing here is built yet.**

## One-page summary

**Where we stand.** We are not short of features. On paper we do more than Jobber's receptionist:
read-back before saving, approvals by exact words, negotiation inside your policy, a resale desk, an
assistant that can use the Mac. We are short of three other things:

1. **It has never run.** No real model, call or message. Every competitor's weaker product has answered real calls.
2. **The loop does not close without you at a keyboard.** You get no plain note after a call. Follow-up messages fire only when someone presses "run". A customer cannot accept an estimate. Texts and web chats appear on no page.
3. **The screens are an engineer's console.** 24 menu items, labels like "turns" and "inspection", count tiles with nothing to do, two separate programs for the owner, and no way to reach any of it from a phone.

**What I recommend.**

- **Wave 0 (already open):** finish the resume list's items 1 to 4, then your own test drive with a real model. No new feature is merged before the gate passes; wave 2 does not start before your test drive.
- **Wave 1, "it tells me and I can act":** new shell with six places, a Home that lists what needs you, one Approvals queue, a plain note after each call, a clock that runs follow-ups by itself, and buttons to close a task or fix a contact. Seven items.
- **Wave 2, "one thread, one job, one yes from the customer":** Inbox with calls, texts and chats per person; Job page with stages; customer accepts an estimate by link; Assistant page that shows live what the agent is doing; Schedule; reach from your phone. Six items.
- **Later, each needs your word:** deposits by payment link, calendar sync, second language, call recording, accounting export, estimate options, results report, push alerts.
- **Not building:** marketplace auto-posting, crew GPS and time clocks, takeoff from plans, call scoring, outbound voice campaigns, financing, a skills shop, an iPhone app now.

**Interface route.** Hybrid. Record pages stay as they are built today (made on the server, no
JavaScript) and take Astryx's measurements, colours and layout rules in our own style sheet. The
Assistant page, which already runs script, is rebuilt with the real Astryx components. A half-day
trial in a throwaway folder proves or kills this before any page changes.

**iPhone.** Stay in the browser, added to the Home Screen, with an ordinary phone call and text as
the hands-free and urgent channel. Decide again after two weeks on your own phone.

## Decisions for you (eight)

| # | Decision | My answer | If yes | If no |
|---|---|---|---|---|
| D1 | Do the gate and your first real-model test drive come before wave 2? | Yes | Wave 1 starts once the gate passes; wave 2 waits for your test notes, which will reorder it | We keep adding to something never run; the first real call finds everything at once |
| D2 | Interface route: hybrid, full React app, or our own pages only? | Hybrid | Record pages keep running no script; Astryx Beta risk is held to one screen | Full React: four to six weeks, 24 test files rewritten, script on every page. Own pages only: safest, but the Assistant stays hand-built |
| D3 | May an agent install Astryx and React into a throwaway folder outside the repo for the trial (UI-01)? It downloads public packages; nothing of ours leaves | Yes | Half a day gives real sizes and a yes or no on D2 | D2 is decided on inference |
| D4 | The note after each call (F-01): may it carry the caller's name, number and what they wanted? Today's urgent alert carries neither (Q-51) | Yes, to your allow-listed number only | You can call back from the text, as with every competitor | The note says "new call, open the app"; you must open a page to act |
| D5 | Customer accepts an estimate by link (F-05): is a typed name, a tick and a recorded time enough for now? | Yes; ask counsel before the first real customer | Buildable now with no outside account | Wait for an e-signature vendor and the client's country |
| D6 | Reach from your phone (F-07): a private network (Tailscale) on your Mac first, or a hosted server? | Private network first | Your phone only; needs your account and the Mac awake | Hosted: works when the Mac sleeps, puts the owner side on the public internet, needs a security review first |
| D7 | iPhone app? | Not now | No Apple account, no review, updates in minutes | 99 USD a year, a second code base, days of review per release |
| D8 | Deposits by payment link (F-08): build now against a pretend processor, or wait for the client's country and processor? | Wait | No money code written for the wrong processor | It is ready sooner but may be redone |

Smaller defaults I will assume unless you strike them: the product follows the device's light or
dark setting; "Nick AI OS" stays as the name; the words "inspection" and "read-only" leave the
screen; all 30 functions stay (D-045), shown under eight plain headings without merging any.

## Step 1. What the review changed

Held: nothing fires follow-ups on a timer; no plain call summary; no customer acceptance; no
payments; no calendar sync; no page shows texts or chats; no phone can reach us; the record pages
run no script. Corrected: the menu has 24 items in 7 groups, not 31; Jobber does take a signed
approval with a deposit (the research said it was not described), so F-05 is table stakes; an
owner's voice that acts is not unique to us (Jobber, ServiceTitan); Jobber's 29 USD covers about 30
conversations; Housecall Pro's texting is still "coming soon". Details and sources are in the review.

## Step 2. What to build, and what not

**Table stakes we lack** (most small-shop products have them):

| Rank | Gap | Who has it | Plan |
|---|---|---|---|
| 1 | A plain note to the owner after each call | All | F-01 |
| 2 | Follow-ups that fire by themselves (missed-call text, reminders, estimate chasers) | Jobber, Hatch, Workiz | F-02 |
| 3 | One thread per customer with the call transcript | Jobber, Podium, Housecall Pro | UI-04 |
| 4 | Customer approves an estimate online | Jobber, JobTread, Handoff | F-05 |
| 5 | A home that says what needs me | Jobber, Housecall Pro, Shopify | UI-03 |
| 6 | Use it from a phone | All | F-07 |
| 7 | Deposit or payment by link | Jobber, JobTread, Housecall Pro | F-08, later |
| 8 | Bookings land in the owner's calendar | Most | F-09, later |

**Differentiators to push further** (we have them in simulation; the screens hide them):
read-back before saving (show "confirmed with the caller" beside each detail); approvals that show
the exact words (F-04); negotiation inside your policy; the whole phone, suppliers included; job
records and a resale desk in one product; an assistant that shows each step and waits for a yes
(UI-06). The work is to make them visible and then prove them on a real call.

**Deliberately not building:**

| Not building | Why |
|---|---|
| Auto-posting to marketplaces | Their accounts and rules; export stays, you post |
| Crew GPS, time clock, payroll, dispatch board with drag and drop | Built for ten-truck service firms; no crew facts known |
| Takeoff from plans, photo-to-price | Accuracy unproven anywhere; invariant 2 forbids a model inventing a price |
| Call scoring and coaching | For firms with phone staff |
| Outbound voice campaigns | Telemarketing law; a real call needs your word each time (invariant 8) |
| Customer financing; our own card handling | Card data never reaches us (invariant 6); a processor's hosted page only |
| Skills shop; named "AI team" roster | Attack history; decoration without control |
| Sign-up, billing, many businesses in one install | One client first |
| Learning from calls without your yes | Invariant 3 |

## Step 3. The interface

### Route: hybrid

1. **Record pages** (everything except the Assistant) stay server-made with no script. One shared style sheet takes Astryx's values from `packages/core/src/theme/tokens.stylex.ts` and `packages/themes/neutral/src/neutralTheme.ts` and its layout rules from `docs/design/`. The inspection pages, the owner page and the public site then share one set of colours and sizes.
2. **The Assistant page** becomes a small React page built with real Astryx parts (`packages/core/src/Chat/`), compiled to plain files served from our own address.

Reasons. Astryx's style sheet works only on markup its React parts produce, so "Astryx without
React" means copying its values, which is safe and free. Record pages with no script are a security
property we chose, and 9,469 lines with 24 test files sit behind them. Astryx is 0.7 Beta and changes
pixels between small releases; one screen is a sensible place to carry that. The one thing Astryx
does that we cannot quickly copy is the agent conversation with step rows, and that is the one page
that already runs script. A contractor on weak signal gets the fastest thing there is: a plain page.

**What would change my mind.** If the trial shows Astryx parts render on the server to plain pages
with no script, use real Astryx parts for every page and still ship none. If you want a
drag-and-drop schedule and live updates everywhere, go full React and accept script on every page.
If the trial fails, the Assistant is also hand-built to Astryx's anatomy.

**UI-01, the trial (half a day, outside the repo, needs D3).** One mock Assistant page: conversation,
three step rows, one waiting approval, phone drawer. Pass when: it loads under the owner page's
content rules of today (`src/owner/http/app.ts:53`) plus local fonts, with every violation listed;
script is under 250 KB and styles under 60 KB compressed; it is usable in Safari 17 and Safari 26
(you open it on your phone); a second test renders a table page to plain HTML with no script; the
number of installed packages is recorded.

### Who uses it

The owner: on a phone between jobs (what needs me, who called, approve, talk to the assistant) and at
a desk in the evening (estimates, invoices, money, stock). Later an office helper at a desk.
Customers see only the public site and their estimate link.

### Six places (from 24 menu items)

| Place | Holds today's pages |
|---|---|
| **Home** | Overview, Tasks, Unanswered (as a card), every approval (Desk, follow-up outbox, documents, assistant) |
| **Inbox** | Calls, call detail, texts, web chats, Contacts, resale Inquiries (as a filter) |
| **Schedule** | Appointments, job start dates, deliveries, follow-ups due |
| **Jobs** | Leads (stage "new"), Estimates, Jobs, change orders, job photos, Suppliers and purchase requests |
| **Money** | Money, Invoices, payments, resale Sales |
| **Shop** | Resale desk, Stock, Buying, Products, Offers |
| **Assistant** (button on every screen) | Assistant, Desk sessions, runs |
| **Settings** (gear) | Functions ("Automatic messages"), follow-up wording, consent and quiet hours, Price book, "What it knows" (facts and unanswered questions), login |

### Key screens

```
HOME (desk)                                   Thu 26 Nov
Needs you (4)
 ! Burst pipe, Maria Lopez, 8:14    [Call back] [Open]
 > Approve text to J. Chen: "Your estimate..."  [Approve and send] [Change] [No]
 > Estimate E-1042 accepted by D. Park, 4,200    [Open job]
 ? It could not answer: "Do you do roofing?" x3  [Answer]
Today: 2 visits, 1 delivery, 3 follow-ups go out at 10:00
Since yesterday: 9 calls, 2 booked, 1 missed and texted back
```
```
INBOX                      | MARIA LOPEZ   555-0142   [Call] [Text]
[All][Needs reply][Urgent] | Call, today 8:14, 3 min        Booked
 Maria Lopez  8:14 urgent  |  Summary: burst pipe under sink; wants
 J. Chen      Tue  text    |  someone today. Confirmed with caller:
 Web chat     Mon  booked  |  name, number, address.
 Supplier: Acme  Mon       |  > Transcript (open)   > Details (steps)
                           | Text, 8:20, us: "We have you for 10:00"
                           | Job: Kitchen leak, visit Thu 10:00  [Open]
```
```
SCHEDULE   [Day][Week][List]   Week of 23 Nov
Thu 26   10:00 Site visit, Lopez, Elm St       booked on call
         14:00 Delivery, Acme, lumber          expected
Fri 27    9:00 Job starts: Park deck
Goes out: Fri 9:00 estimate reminder to Chen  [Hold]
```
```
JOB: Park deck                                  [Message] [Add photo]
(1) Asked  (2) Estimate sent  (3) Accepted  [4 Scheduled]  5 Working  6 Invoiced  7 Paid
Next step: confirm start date                   | Customer D. Park
Estimate E-1042 v2  4,200  accepted 24 Nov      | Site 14 Oak Rd
Change orders (0)   Invoices: deposit 1,260 owed| Start Fri 27 Nov
Photos (6)  Supplier requests (1)               | Owed 1,260
Activity: 24 Nov accepted by link; 22 Nov sent  |
```
```
ESTIMATE (owner)                 PROPOSAL (customer's link, public site)
Lines from the price book        [Business name]  Estimate E-1042
 Deck boards  40 x 22.00           For D. Park, 14 Oak Rd
 Labour       2 days               Deck, 12 x 16: 4,200 incl. tax
Total 4,200  Valid to 8 Dec        Valid until 8 Dec
[Preview as customer]            [ ] I accept this estimate
[Send for my approval]            Name ________   [Accept]
                                  Questions? [Call] [Message]
```
```
APPROVALS (inside Home; own page when more than five)
Money first, then messages, then computer steps. Oldest on top.
 Send text to J. Chen (555-0199), estimate reminder
 "Hi John, your estimate for the fence is ready..."
 Expires in 22 h. If you do nothing: not sent.
 [Approve and send]  [Change]  [No]
```
```
ASSISTANT                              (o) Talk   [ STOP ]
You: Draft an estimate for the Park deck.
Assistant: Working on it.
  v Looked up price book: deck boards      done   0.4 s
  v Drafted estimate E-1042                done   1.1 s
  o Waiting for you: send to D. Park?      [Yes] [No]
[ Type a task ..................... ] [Send]
Running now: 1 task. Today: 3 done, 0 failed.
```
```
PHONE (390 wide)                       PUBLIC SITE
Nick AI OS            (gear)           [Name]   Services  Products  Contact
Needs you (4)                          We build decks, fences, ...
 ! Burst pipe, M. Lopez                [Get an estimate]  [Book a visit]
   [Call back]  [Open]                 Call 555-0100, answered day and night
 > Approve text to J. Chen             Chat with us (says it is automated)
   [Approve]  [No]                     Unknown facts are never shown as known
[Home][Inbox][ (o) ][Jobs][More]
```

### Visual direction

| Aspect | Rule | Astryx source |
|---|---|---|
| Light and dark | Follow the device; light must read in sunlight | colour pairs in `packages/themes/neutral/src/neutralTheme.ts` |
| Colour roles | Page, surface, card; two text tones; one accent; four states | `packages/core/src/theme/tokens.stylex.ts` |
| One main action | One filled button per group; the rest quiet | `docs/design/color-emphasis.md` |
| States | Always colour plus a word or icon; a waiting item never shifts the page | `docs/design/system-states.md`; `packages/core/src/Banner`, `Badge`, `EmptyState` |
| Type | System fonts (no download); 14 px at a desk, 16 px on touch; six roles | `docs/design/typography-hierarchy.md`, `mobile-typography.md` |
| Density | 4 px spacing steps; 36 px controls at a desk, 44 px touch targets | `docs/design/control-rhythm.md`, `spatial-hierarchy.md` |
| Edges and depth | Borders lead; shadows only on things that float | `docs/design/elevation-hierarchy.md` |
| Motion | 125 and 300 ms, one curve, none for decoration; off when the device asks | `docs/design/motion.md`, `reduced-motion.md` |
| Layouts | Home: `dashboard-alert-rail`; Inbox: `table-inbox`; Job: `work-item-detail` with `Stepper` and `MetadataList`; Approvals: `incident-console`; Assistant: `ai-chat` with `ChatToolCalls`; Settings: `settings-sidebar`; shell: `shell-side-nav`, `MobileNav` | `packages/cli/assets/templates/pages/`, `packages/core/src/` |

Drop from the present look: violet glows, the grid and arcs, corner ticks, wide-spaced capitals,
"INSPECTION" and "READ-ONLY", the word "turns", the heat map by UTC hour, count tiles with no
action, unstyled buttons. Astryx has no bottom bar for phones; ours is our own.

### Wording rules

Use the contractor's words: call, customer, estimate, job, visit, "waiting for you". Never: turn,
tool call, outbox, runtime, simulated (say "Test mode: nothing is sent"). Buttons say what happens:
"Approve and send". Every waiting item says what happens if you do nothing. Times in the business's
own time zone, never UTC. Money with its currency. An unknown fact reads "not set", never a guess.
Technical detail lives under "Details". `tests/unit/http/admin_tone.test.ts` already checks wording
and grows a banned-word list.

### Bars

Accessibility: contrast 4.5 to 1 in both themes (extend `tests/unit/http/admin_contrast.test.ts`);
no state by colour alone; all actions by keyboard; visible focus; 16 px inputs on touch; no sideways
scroll at 320 px. Speed: a record page under 60 KB compressed with no script; the Assistant under
250 KB of script. These are my proposed bars.

### Checking screens without a login

`pnpm ui:preview` already renders every record page from made-up data to files, with no server and
no login (`src/cli/ui_preview.ts`). Each new screen joins it, in light and dark, at 390 and 1440
wide; an agent other than the builder reads the screenshots against the wireframes. The Assistant
gets the same with a scripted run in place of a model. The signed-in walk stays yours (invariant 12).

## Step 4. iPhone or browser (to discuss)

**Recommendation: browser, added to the Home Screen; a phone call and a text for hands-free and urgent.**

Two facts decide it. First, no phone can reach the product today in any form; reach and sign-in are
most of the work, and both paths need them. Second, the two things only a native app does well
(voice with the screen locked or in the car, alerts that break through silence) are both given by an
ordinary call or text, which the receptionist needs a phone company for anyway.

Prerequisites, all yours: a private-network account and a stable address (D6); a sign-in for the
owner side beyond today's one-run token (FL-58), by passkey with Face ID, enrolled by you (invariant
12); a messaging account for the text fallback. One point for your ruling: on a phone call, a spoken
yes proves less about who is speaking than in the signed-in app. I would let a call approve small
things and send a link for send, spend and delete.

**What would change it:** alerts missed in real use despite the text fallback; you want voice with
the screen locked and a call will not do; photos on sites with no signal; a crew of several people;
a second client.

**Tests on your phone that settle the thin evidence:** does the microphone survive a screen lock in
the installed web app; does push still arrive after two weeks; does the Assistant work on your iOS
version.

## Step 5. The waves

Risk classes: A authority, M money, P personal data, S safety, none. Classed items get three roles
(test author, different builder, security reviewer), all Opus. Size: S under a day, M one to three
days, L up to a week.

### Wave 0: the existing open list

Resume items 1 to 4 (card gaps review, independent re-check, the suite, the recorded gate, test
drive boot) come first and are not replaced. Item 5, your real-model test drive, comes before wave 2.
Items 6 to 9 run alongside. UI-01 touches nothing in the repo and can run now.

### Wave 1

| Id | You get | Why | Size | Risk | Needs | Now? | Passes when |
|---|---|---|---|---|---|---|---|
| UI-01 | A yes or no on Astryx | D2 | S | none | D3 | Now | The five trial measures are written down |
| UI-02 | Six places, light and dark, phone bottom bar, plain words | Every competitor; your request | M | none | none | Now | All 39 preview pages reachable in two taps; contrast and wording tests pass in both themes |
| UI-03 | Home lists what needs you, each with its button | Jobber, Housecall Pro | M | A | UI-02, F-04 | Now | A made-up urgent call, approval and accepted estimate each show on Home with a working action |
| F-01 | A plain note per call ("Maria Lopez, burst pipe, booked Thu 10:00, call back 555-0142"), on Home and by text | All | M | P | D4 | Page now; text needs a messaging account | The note is built by code from saved records, never model wording; a test call's note matches its records |
| F-02 | Follow-ups run by themselves on a clock | Jobber, Hatch | S | A | none | Now | With one function on and the clock moved, the message appears in the test outbox with no button pressed; with it off, nothing does |
| F-03 | Close a task, set a lead's stage, correct a contact from the page | Basic | M | P | UI-02 | Now | Each change shows on the page and in the audit record with who did it |
| F-04 | One queue for every approval, exact words shown, approve in place | Our differentiator; FL-18 | M | A, M | UI-02 | Now | A message approved here leaves the queue once and cannot be approved twice; changed words need a new approval |

### Wave 2 (after your test drive)

| Id | You get | Why | Size | Risk | Needs | Now? | Passes when |
|---|---|---|---|---|---|---|---|
| UI-04 | Inbox: one thread per person with calls, texts, chats, summary, transcript | Jobber, Podium | L | P | F-01 | Now | A made-up person with a call, a text and a chat shows as one thread in time order |
| UI-05 | Job page with stages from asked to paid, and a Schedule | Jobber, JobTread | L | none | UI-02 | Now | A job's stage changes when its estimate is accepted and its invoice paid; the week shows visits, starts and deliveries |
| F-05 | Customer opens a link, reads the estimate, accepts by name | Jobber, JobTread, Handoff | M | A, M | D5 | Now in test; real sending needs a messaging account | Acceptance records name, time and the exact version; a changed estimate voids it; an expired or altered link is refused |
| UI-06 | Assistant shows each step live, what it waits for, and a stop | Astryx; our differentiator | M | A | UI-01 | Now, scripted | A scripted run shows steps with status and time; an approval waits; STOP ends it |
| F-06 | A weekly results line: calls answered, booked, missed and recovered, estimates accepted | ServiceTitan, Hatch | S | none | F-01 | Now | Figures equal a count of the records |
| F-07 | Open it on your phone, sign in with Face ID | All | M | A | D6; your account and enrolment | Blocked on you | Your phone opens Home over the private address; an unenrolled phone cannot |

### Later, needs your word

F-08 deposit by payment link (M; a processor account and the client's country). F-09 calendar sync
(the client's calendar account). F-10 second language (the client's country). F-11 call recording
(counsel, phone company). F-12 accounting export, a file first (the client's accounting tool). F-13
up to three options on an estimate. F-14 take over a text thread yourself. F-15 push alerts on the
phone. F-16 priced purchase orders and job costing. F-17 new lead or missed call wakes the assistant.

### Non-goals of this plan

No change to the 30 functions. No merge of the two owner programs' sign-in before passkeys. No real
call, message, deploy, account or login by an agent. No money logic outside `src/domain/pricing/`.
No import from the owner side into the public side: the customer's estimate link (F-05) lives on the
public site and reads one signed record.
