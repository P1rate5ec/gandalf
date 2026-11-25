# Assumptions and open questions register

Dated 2026-11-12; rows were added on 2026-11-13, 2026-11-14 and 2026-11-15 (each block says when). Nothing here is invented: every row is either a question for the client
or a safe default the system uses until the question is answered. Defaults live in
`config/business/` so answering a question is a data change, not a code change.

Status: `open` (no answer), `default` (running on the safe default), `answered`.

## Business

| ID | Question | Safe default until answered | Status |
|---|---|---|---|
| Q-01 | Legal business name and the name the receptionist should say | With no business name the greeting uses the unnamed thanks line (`src/receptionist/greeting.ts`); nothing refuses a call while it is unset | open |
| Q-02 | Construction services offered, and jobs you do not take | Receptionist takes the inquiry and promises a callback; states no service list | default |
| Q-03 | Service area (cities, postal codes, radius) | Captures job location; never says "we cover that" | default |
| Q-04 | Business hours, holidays, timezone | Timezone unset blocks booking; hours "unknown" means callback only | open |
| Q-05 | Languages callers use | English only; other languages get a callback task | default |
| Q-06 | Emergency policy: what counts as urgent, who is called, at what hours | Any danger language triggers the generic emergency script (advise local emergency services) plus an urgent task; no diagnosis | default |
| Q-07 | Estimate workflow: site visit or phone, duration, who attends, lead time | Creates an estimate request for the owner; books a visit only when availability rules exist | default |
| Q-08 | Appointment rules: bookable days and hours, slot length, buffer, max per day, who is the resource | No rules means no self-service booking; a callback is created instead | default |
| Q-09 | Pricing: list prices, taxes, deposits, refund rules, who may discount | No price is spoken unless it is in the catalog; negotiation disabled | default (the negotiation part is partly answered by D-017; see Q-27) |
| Q-10 | Product categories, where inventory lives (spreadsheet, POS, nothing), how often it changes | Empty catalog; product questions become product-inquiry leads | default |
| Q-11 | Delivery or pickup options, fees, areas | Unknown; receptionist does not promise delivery | default |
| Q-12 | Who takes transferred calls, on which number, during which hours | No transfer target means callback or voicemail fallback | open |

## Existing tools and accounts

| ID | Question | Safe default | Status |
|---|---|---|---|
| Q-13 | Mobile carrier and plan for the existing number; does it support conditional call forwarding | No change to the real number (requires Bobby's approval and the client's) | open |
| Q-14 | Keep the number on the cell (forward to the AI line) or port it | Recommend forwarding first: reversible in seconds from the handset | open |
| Q-15 | Calendar in use (Google, Apple, paper) | Internal calendar in the CRM; adapter seam ready | default |
| Q-16 | Email, accounting, existing contact list to import | None assumed; import is a Phase 3 workflow | default |
| Q-17 | Payment method today (cash, e-transfer, card terminal) | No payment links; payments stay human | default |

## Legal and privacy (for the client's counsel; not resolved in code)

| ID | Question | Conservative default | Status |
|---|---|---|---|
| Q-18 | Operating jurisdiction (country, state or province) | Treat every call as all-party-consent: announce AI and recording at the start | open |
| Q-19 | May calls be recorded; may transcripts be kept; for how long | Audio recording **off**; transcripts kept 90 days (`retention.transcript_days`), business records 730 days after their last change (`retention.record_days`, a placeholder until this is answered), audio 30 days (`retention.audio_days`: validated, not used while recording is off); deletion workflow provided | default |
| Q-20 | Required AI-disclosure wording | Greeting always says the caller is speaking with an automated AI assistant | default |
| Q-21 | Consent basis for confirmation texts or emails | Only sent when the caller asks on the call; only transactional content; sending is disabled until a messaging provider and consent wording are approved | default |
| Q-22 | Outbound follow-up calls by AI | Not built in Phase 1; owner-approved only (see also Q-32, texts and calls on his behalf) | default |
| Q-23 | Who is the privacy contact for access and deletion requests | Unknown; requests become owner tasks | open |

## Engineering assumptions (mine; override freely)

| ID | Assumption | Why | Invalidated by |
|---|---|---|---|
| A-01 | Low volume: tens of calls a day, at most a few at once | Small business with one cellphone | Measured concurrency above ~5 |
| A-02 | One business, one tenant | Single client | A second client or brand |
| A-03 | Callers are on mobile phones in noisy places | Construction | Call recordings showing otherwise |
| A-04 | The owner is not technical and will use voice and a simple web page | Brief says little online infrastructure | Client feedback |
| A-05 | Staging and production telephony will use a separate new number, never the client's real number, until launch is approved | Reversibility | Client insists on a direct cutover |

## Added 2026-11-13 (from the receptionist capability catalogue; for Bobby's meeting with the client)

| ID | Question | Safe default until answered | Status |
|---|---|---|---|
| Q-24 | Which kinds of caller matter most, and which calls he most hates missing | Every caller type is taken as a message with a task | open |
| Q-25 | Starting prices or ranges he is willing to have said aloud for construction work | None is said; an estimate visit or callback is offered | default |
| Q-26 | Appointment types (estimate visit, pickup, delivery, a call with him) and which the agent may book by itself | No types configured; booking requests go to the owner (D-015 call 2: bookings start as `draft` per appointment type) | default |
| Q-27 | Product pricing policy: list, target, lowest acceptable, what earns a concession, when to ask him; may a deal at or above target close on the call | Negotiation disabled; offers are passed to the owner | partly answered (D-017: an accepted offer stays a proposal the owner confirms unless he and the client decide otherwise; negotiation goes live in K2 once a pricing policy is approved); the policy itself is still open |
| Q-28 | Regular suppliers and subcontractors, and what the agent may tell them | Nothing is disclosed; their calls are taken as messages | default |
| Q-29 | How and when he wants to be alerted, and for what | A task in the inspection pages; no alert is sent | default |
| Q-30 | What a caller may be told about an existing job, and how they prove who they are | Nothing is disclosed; the request goes to the owner | default |
| Q-31 | Does the business buy goods offered by callers, and within what limits | Offers to sell are taken as messages | default |
| Q-32 | May the agent place calls or send texts on his behalf, to whom, and when | No outbound calls or texts (see also Q-22, outbound calls by AI) | default |
| Q-33 | Which documents may be sent on request (insurance certificate, quote copy, invoice) | None is sent | default |

## Added 2026-11-14 (from the 30 automation functions; `docs/superpowers/plans/2026-11-14-automation-functions-plan.md`)

| ID | Question | Safe default until answered | Status |
|---|---|---|---|
| Q-34 | Which of the 30 functions he wants for this client, and in what order | Every function is off | default |
| Q-35 | The review platform and link; is every customer asked after a completed job | No review request is sent | default |
| Q-36 | How long before a visit a reminder goes out; who marks a visit as missed | No reminder is sent; a visit is a no-show only when the owner marks it | default |
| Q-37 | The follow-up cadence for new leads, estimates and product quotes (the list says days 2, 5 and 10), and what stops it | No follow-up is sent | default |
| Q-38 | The consent basis for marketing messages to past customers, and which past customers may be contacted | No marketing message is sent | default |
| Q-39 | Does he want offers or rewards (referral, repeat customer, job anniversary), and on what terms | No offer or reward; no birthday is collected | default |
| Q-40 | Is there a booking page a text can link to | No link; the text invites a reply or a call back | default |
| Q-41 | The functions with no direct equivalent here: is a check-in after a finished job wanted (22) and after how long; do the 30, 60 and 90 day thresholds suit past customers (11); should the agent offer to move a visit before taking a cancellation (14); was anything else meant by "free trial to paid" (12) and "birthday offers" (23) | None of these is built until he confirms it | open |

## Added 2026-11-15 (raised in the session logs and decisions, not yet asked; for Bobby)

| ID | Question | Safe default until answered | Status |
|---|---|---|---|
| Q-42 | The per-call and per-day caps (`limits.max_calls_per_number_per_day` 20, `limits.max_calls_per_day` 500) are numbers the client may care about: do they suit his volume | 20 calls per number and 500 calls per day, from `src/config/business.ts` | default |
| Q-43 | For `pnpm test:pg` against anything other than a local throwaway cluster (a staging or production PostgreSQL 15 or later): a server and a superuser login that only he creates (invariant 12) | Local proofs need no login from him: both computers have a throwaway PostgreSQL 17 cluster with no password (D-023, D-045), 46 proofs green on each. Without a server the command prints BLOCKED and exits 3 | partly answered (D-023, D-045); open for a deployed server |
| Q-44 | Hermes Agent is to be evaluated as the owner agent's runtime before the owner phase is built (D-016): when, and what counts as a pass | Nothing is built for the owner agent until the evaluation is done | open |
| Q-45 | The limits on a pricing policy's lists (6 conditions, 4 quantity breaks, 4 bundles, 4 SKUs per bundle) and the wording of every fixed line the agent speaks (for example "Prices are confirmed in writing."): do they suit him | The planners' defaults stand: the list limits in `src/domain/pricing/policy_schema.ts` (`POLICY_LIST_LIMITS`) and the lines in `src/config/business.ts` | default |
| Q-46 | The rulings made on his behalf during the K1 build (marked FBTC, "for Bobby to check", in the build logs): has he read and accepted them | They stand as made; they are recorded in D-018 to D-021 and the build ledger, and the unrecorded ones are listed in `stages/07_review/output/2026-11-14-docs-audit.md` (DOC-91 to DOC-107) | open |
| Q-47 | Keep the git-ignored build ledger (`.superpowers/sdd/2026-11-13-k1-w1-uncontested-fixes/`) until he has read the rulings in it, or delete it | Kept, not deleted (`docs/sessions/2026-11-13-k1-build-continued.md`) | open |
| Q-48 | D-013 (proposed in the grok-supervised review log, never confirmed): the working clone has no `origin` remote and pushes happen only from a supervisor step after his word | Not established; see `docs/sessions/2026-11-13-grok-supervised-review.md` and DOC-77 in the audit. Today the clone has an `origin` remote and the push rule is in `knowledge/decisions.md` (the reading of fast-forward pushes of `k1/kernel`, marked for him to check) | open |
| Q-49 | Voice-stack bake-off gates from the ADR 0001 addendum of 2026-11-13: is ElevenLabs' current low-latency model tried first, and must candidates be tested over a real 8 kHz phone call, including a noisy mobile | No vendor is chosen (D-005); nothing is run until he opens a voice-vendor account for each candidate, a test number is provided and he chooses the voice; see `docs/decisions/0001-voice-stack.md` | open |
| Q-50 | The grok review's opinion to defer negotiation and the inspection UI: does he agree for each | Negotiation: answered by D-017 (it goes live in K2 once a pricing policy is approved; see Q-27). Inspection UI: not answered; it is built and stays as is (`docs/limitations.md`, "Inspection login") | partly answered (D-017); open for the inspection UI |

## Added 2026-11-24 (raised in the finishing lanes' logs; no answer is assumed; for Bobby, and for the client where it says so)

Source of each row: the lane log named in the last column of the safe default. Everything here is a question, not a decision; the defaults are what the code does today (tested in simulation only).

| ID | Question | Safe default until answered | Status |
|---|---|---|---|
| Q-51 | Should the emergency alert to the owner hold the caller's number (and a word of what was said)? Lane carrier ruled it holds neither | The alert text holds no number and no word of the call (`docs/sessions/2026-11-24-lane-carrier.md`, ruling 12; D-090) | answered 2026-11-25 (D-100): yes, to the owner's own allow-listed number only; not built yet (F-01) |
| Q-52 | When is tax due on a deposit: when it is received or on the final invoice? Needs the owner and an accountant | A deposit's tax status is `included` or `unknown`; it is credited on the final invoice; nothing computes tax timing (`...-lane-office.md`, ruling 8; D-092) | open |
| Q-53 | The office's own numbers: deposit defaults, payment terms, markups, the tax rates, how long an estimate stays valid, and whether estimates should expire by themselves | Unset: no prices, no due days, tax not included; estimates never expire on their own (`...-lane-office.md`, rulings 3 and 7) | open |
| Q-54 | The third database role, for the inspection server (`nick_office`): when does Bobby create it on a real server (`docs/database_roles.md`) | No such role exists. On a real server only the test cluster is used; `pnpm db:grant-runtime ... --office` has not run against a server (`...-lane-fixb.md`, ruling 1; D-097) | open |
| Q-55 | May the receptionist ask on the call whether the caller agrees to reminders and record that as consent? Only the owner console writes the follow-up engine's consent today (E-23 in `docs/superpowers/specs/2026-11-15-follow-up-engine-and-job-record.md`). Overlaps Q-21 | The engine sends nothing without a consent the owner recorded; a reply to a web form uses the older call-path record (`...-lane-fixb.md`, ruling 2; D-097) | open |
| Q-56 | After a person texts STOP, should START turn replies back on by itself, and should "cancel my visit" count as an uncertain STOP? | Replies stay held until the owner records an opt-in or clears the hold (`...-lane-carrier.md`, "What does not") | open |
| Q-57 | The client's quiet hours and daily caps for customer messages (all and per person) | Unset quiet hours hold every customer message; emergency alerts pass quiet hours and caps, never the switch or list (`...-lane-carrier.md`, ruling 11) | open |
| Q-58 | Will the client use WhatsApp at all? It needs approved templates and sends nothing outside 24 hours of the person's last message | No templates; such a message comes back refused (`...-lane-carrier.md`) | open |
| Q-59 | Should photos (estimate form, job photos, stock photos) lose their location data? Today none is stripped; a stock description request sends the photo as it is | Not stripped (`...-lane-office.md` ruling 15, `...-lane-resale.md`, `...-lane-website.md`) | open |
| Q-60 | Resale: should a purchase above the buying limit be refused instead of flagged? Should margins be shown after returns (the tax inside a refund and the fate of a returned unit are his to say)? | Flagged, not refused (R9); margins before returns, returns shown beside them (`...-lane-resale.md`) | open |
| Q-61 | The calendar feed: names and area only, or full details? And is "one booking link cannot be ended alone, only all of them" acceptable? | Feed shows first name and area (`website.calendar_details`: `first_name_and_area`); links end only by changing `SITE_LINK_SECRET` (`...-lane-website.md`, rulings 8 and 9) | open |
| Q-62 | The short fill-in lines the receptionist says while a tool runs ("One moment."): who approves the client's wording | None configured in `config/business/business.yaml`; the test drive has three fictional ones (`...-lane-turns.md`, ruling 1) | open |
| Q-63 | Should words queued before `DELIVERY_SINCE` never be sent, once a clock and a sending worker run? (F-02 plan, C5) | Never sent: built 2026-11-25 (F-02 fix round 1, the cautious answer, his to change): a follow-up queued before it stays in the outbox whatever date it was carried out. The first real start is still with `pnpm deliver` stopped (a runbook step) | open |
| Q-64 | Call notes by text: (a) should website forms, chats and texts also text the owner? (b) a name and number stay on the owner's phone and with the phone company after the person is erased here: accept, or send notes without them (also for counsel)? (c) on an urgent call the alert reminder and the note repeat the same facts: accept? | (a) no; (b) as designed, off by default; (c) yes | open; ask before the first real send |
| Q-65 | Once the owner has closed an urgent item, may the follow-up engine stop raising it again (today: within a minute, for up to 24 hours)? It changes one of the 30 functions, a safety alert (F-03a plan, C4) | It raises it again, and the page says so | open; asked 2026-11-25 |
| Q-66 | A clear STOP from a sender whose address cannot be read holds every follow-up and nothing lifts it. May the owner lift one by hand? (F-03a plan, B1; recommended yes, its own lane) | Nothing lifts it | open; asked 2026-11-25 |
| Q-67 | The existing "Estimate sent today" button marks a lead quoted with no estimate on file, against Q5 of the wave 1 design. Remove it now or when estimates are used for real? (F-03a plan, B2; recommended: then) | The button stays | open; asked 2026-11-25 |
