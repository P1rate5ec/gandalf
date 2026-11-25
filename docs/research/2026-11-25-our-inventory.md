# Our product inventory for the competitor gap analysis (2026-11-25)

Repo `gandalf`, branch `k1/kernel`, commit `ef22aae`. Read-only pass over `src/`, `config/`, migrations and the documents named in the brief. Nothing was run, so every "built" below means "the code exists and is wired", never "observed working". The project's own layer rule: everything is implemented and tested in simulation; no real call, message, payment, browser walk, microphone, deployed database or live-model run has ever happened (`docs/limitations.md`, FL-1, FL-9, FL-55, section 2026-11-24).

**Reading the tables.** State: BUILT-SIM (built, simulated only), PARTLY (what is missing is stated), SEAM (a port or adapter with nothing real behind it), ABSENT (no code found). Reach: PAGE (admin CRM, 4301), SITE (public website), PHONE (test phone page), ASST (owner Assistant page/voice), TOOL (owner voice/text tool), CLI (command only), CALL (receptionist tool on a call). Outside: what must come from Bobby, the client or a vendor.

**Where the code contradicts the documents.**
1. `src/domain/automations/registry.ts` still says `not_built` for 19 entries and `partly_built` for 9; the engine in fact runs 26 triggers (`src/domain/automations/run/runnable.ts:8-37`). Code wins (FL-80).
2. Nothing runs the follow-up engine on a timer. `runFollowUps` is called only from the admin "run" button (`src/http/admin/follow_up_actions.ts:107`), the owner tool `try_function`/board (`src/services/follow_ups/board.ts:399`), and the test-drive due page (`due_control.ts:85`). `pnpm deliver --loop` only re-checks rows already queued (`src/services/delivery/source_follow_up.ts:71`, `rebuild`); the owner server's `setInterval`s (`src/cli/owner_server.ts:134,149`) run reminders, standing tasks and briefings, not the 30 functions. The docs do not say this plainly. In production a function fires only when a person or the agent presses run, unless someone adds a scheduler.
3. The test-day runbook lists "estimates, jobs, invoices, suppliers, price book" as CRM pages: true, and they have forms, but the docs' "money" claims are bookkeeping only (see section 7).

---

## 1. Receptionist voice and text

| Feature | State | Evidence | Outside needs | Reach |
|---|---|---|---|---|
| LLM-first dialogue brain (model picks tools; code checks every claim) | BUILT-SIM | `src/receptionist/dialogue_loop.ts`, `model_turn.ts`, `reply_check.ts`; `src/domain/safety/spoken_claims_guard.ts`, `money_claims.ts` | `ANTHROPIC_API_KEY` or local OpenAI-compatible model; never run against a real model except Bobby's test day | CALL |
| Business facts only from config/DB; unknown stays unknown | BUILT-SIM | `src/tools/public/get_business_info.ts`; `config/business/business.yaml` is empty (10 lines, all comments) | Client answers (Q-01..Q-54) | CALL |
| Public tool set | BUILT-SIM | `src/tools/public/`: create_lead, save_caller_details, find_appointment_slots, book/reschedule/cancel_appointment, get_my_appointments (visit number), get_business_info, search_products, get_product_quote, request_product_hold, evaluate_offer (negotiation), request_callback, request_confirmation_message, record_request (13 request classes: supplier, subcontractor, job-status question, warranty, complaint, delivery change, invoice question, applicant, goods offered, other), report_urgent_situation, transfer_to_human, pass_to_team, end_call | none | CALL |
| Read-back then explicit yes before any write; backchannel ("mm-hm") not a yes; card digits redacted | BUILT-SIM | `src/domain/confirmation/`, `src/receptionist/confirmation_flow.ts`, `src/domain/safety/redact_card_numbers.ts`, `card_stream.ts` | Real audio to prove | CALL |
| Barge-in, spoken fill-in, speech rendering of amounts/times | PARTLY | `src/domain/speech/render.ts`; `renderForSpeech` runs only in the test phone's `/api/speak` (FL-2); the carrier and owner voice app do not call it | Real-call tuning | PHONE |
| Languages | PARTLY (English only) | `locale.languages` defaults `["en"]` (`src/config/business.ts:133`); `src/domain/speech/caller_language.ts` only detects a named other language and says it is not handled; no translation, no multilingual voice | Client decision on languages | CALL |
| Fixed greeting, recording notice, AI disclosure | BUILT-SIM | `src/receptionist/greeting.ts`. `recording_enabled` only changes the spoken notice; no call audio is recorded or stored (no audio column in `src/db/schema.ts`) | Counsel (Q legal section) | CALL |
| Call limits, silence handling, model-call caps, spend caps with owner alert | BUILT-SIM | `src/config/business.ts:204-215`, `src/domain/spend_caps/`, `src/services/spend_cap_alerts.ts` | none | config |
| Provider-outage fallback (callback capture, voicemail, spool and replay) | BUILT-SIM | `src/receptionist/fallback_flow.ts`, `src/adapters/spool/`, `pnpm spool:replay` (`src/cli/spool_replay.ts`) | none | CLI |
| Test phone with microphone, local Whisper and Kokoro voice box | BUILT-SIM | `src/http/phone/`, `src/adapters/voice/voicebox.ts`, `scripts/voicebox` | Headset; local model install | PHONE |
| ElevenLabs voice | SEAM | `src/adapters/voice/elevenlabs.ts`, tested only against a fake network (D-084) | key | none |
| Caller-ID as identity | ABSENT by design | D-081: caller ID is not authority to list, move or cancel; visit number is | none | CALL |

## 2. Telephony and channels

| Feature | State | Evidence | Outside | Reach |
|---|---|---|---|---|
| Inbound voice (Twilio ConversationRelay over WebSocket, signed webhooks) | BUILT-SIM | `src/http/carrier/app.ts:191-258` (`/twilio/voice`, `/after`, `/relay`), `relay_call.ts`, `src/adapters/carrier/twilio/`; started by hand on loopback with made-up settings only (FL-12) | Twilio account, number, public HTTPS address, vendor acceptance of wire format (FL-9, FL-10) | CLI `pnpm carrier` |
| Transfer to a human, no-answer fallback | BUILT-SIM | `voice_calls.ts:233` (dial), `/twilio/dial-result`; `transfer_number` setting | a staffed number | CALL |
| Voicemail | PARTLY | `/twilio/voicemail`, `/recording` create a task "Voicemail left, N seconds"; audio stays at the carrier, no transcript (FL-15) | provider transcription | none |
| Inbound SMS and WhatsApp | BUILT-SIM | `src/http/carrier/texts.ts` (`whatsapp:` prefix handling), shared brain text route `src/http/brain/text_routes.ts` | Twilio number; WhatsApp sender (no templates built, FL-14) | CLI |
| Outbound SMS, WhatsApp, email (Resend + Svix status webhook) | BUILT-SIM, off by default | `src/adapters/messaging/twilio_messages.ts`, `resend_email.ts`, `svix_webhook.ts`; delivery worker `src/services/delivery/worker.ts`; gated by owner approvals and allow-lists | Twilio, Resend accounts; Bobby's yes | CLI `pnpm deliver`; approve with `--approve <id> --by <name>` (no admin page, FL-18) |
| Inbound email | ABSENT | only `/email/status` delivery webhook (`src/http/carrier/app.ts:284`); `inbound_messages.channel` allows `sms`, `email` but no route reads email | n/a | none |
| MMS / photos by text | ABSENT | photos in texts are not fetched (FL-15) | | none |
| STOP/START handling, consent per channel | BUILT-SIM | `src/services/text_opt_out.ts`, `message_consents`, `message_opt_outs`; a STOP blocks replies until the owner records an opt-in (FL-17) | counsel | PAGE (`/follow-ups` consent/opt-in forms) |
| Web chat | BUILT-SIM | `src/http/site/routes_chat.ts` (`/chat`, `/chat/open`, `/chat/messages`) over the brain's text route; no streaming (FL-23); never seen in a browser (FL-22) | deployed site | SITE |
| Facebook, Instagram, Google Business, marketplaces messaging | ABSENT | grep finds no code | | none |
| Live human takeover console (owner reads a live call/chat and steps in) | ABSENT | transfer exists; no live-listen or chat-takeover surface found | | none |

## 3. Booking and calendar

| Feature | State | Evidence | Outside | Reach |
|---|---|---|---|---|
| Open slots from weekly windows, slot length, buffer, min lead, max days ahead, closed dates | BUILT-SIM | `src/domain/scheduling/generate_slots.ts`, `types.ts:10-18` | client hours (Q-xx) | CALL, SITE, TOOL |
| Book, move, cancel on a call; visit number; three wrong numbers go to the team | BUILT-SIM | `src/tools/public/*appointment*.ts`, `src/services/visit_number.ts`, `appointment_changes.ts` | | CALL |
| Public booking page and signed booking links | BUILT-SIM | `src/http/site/routes_booking.ts` (`/book`, `/b/:token`); links cannot be revoked one by one (FL-29) | `SITE_LINK_SECRET` | SITE |
| Move/cancel by visit number on the web | BUILT-SIM | `src/http/site/routes_visit.ts` (`/visit`) | | SITE |
| Appointment types (site visit, estimate, etc.) | BUILT-SIM | `src/domain/scheduling/appointment_types.ts`, table `appointment_types`; owner `set_visit_type` | | PAGE (`/follow-ups` form), TOOL |
| Outbound ICS calendar feed (subscribe in a calendar app) | BUILT-SIM, unobserved | `src/http/site/routes_calendar.ts:13` (`/calendar/:token.ics`), `pnpm calendar:link`, table `calendar_feeds`; no real calendar tried (FL-28) | | CLI link, then the feed |
| Two-way sync with Google/Outlook/Apple calendar, availability from a real calendar | ABSENT | no googleapis, no CalDAV, no OAuth code | accounts | none |
| Per-crew or per-resource calendars, travel time, service-area routing, capacity | ABSENT | one availability grid (`AvailabilityRules`); no resource or travel fields | client rules | none |
| Reminders before a visit | PARTLY | trigger `reminder_before_visit` runnable but needs a timer and a recorded consent; nothing on a call asks for consent (FL, f-fixc note) | | PAGE run |

## 4. Emergency triage and transfer

| Feature | State | Evidence | Outside | Reach |
|---|---|---|---|---|
| Deterministic emergency screen (lexicon, whole-word) then fixed script, before the model | BUILT-SIM | `src/domain/safety/emergency_screen.ts`, `references/emergency_lexicon.yaml` (96 lines), `pnpm` lexicon check `src/cli/emergency_lexicon.ts` | client's own emergency list and script wording | CALL |
| Urgent task and owner alert escalation (text first person, then second, until acknowledged) | BUILT-SIM | `src/services/urgent.ts`, `src/services/delivery/source_alert.ts`, `src/domain/delivery/alert_steps.ts` | Twilio, owner numbers allow-list | CLI `pnpm alerts --ack`, TOOL `acknowledge_alert` |
| Emergency script cut off is not repeated (FL-5); alert text contains no number or call words (FL-19) | open limits | `docs/limitations.md` | Q-51 | |
| Transfer to a human on a real line | BUILT-SIM | see section 2 | | CALL |
| Dispatch of a crew/on-call technician by rota | ABSENT | no on-call roster code | | none |

## 5. Lead capture and CRM

| Feature | State | Evidence | Outside | Reach |
|---|---|---|---|---|
| Contacts, leads, calls, tasks, appointments, product requests, job sites | BUILT-SIM | `src/db/schema.ts`, migrations 0000-0017 (about 70 tables) | | PAGE (read-only lists) |
| Lead capture from calls, texts, web chat, estimate form | BUILT-SIM | `src/tools/public/create_lead.ts`, `src/services/website/submissions.ts` | | CALL, SITE |
| Duplicate detection | PARTLY | a possible-duplicate task; merge is by hand, no merge function (`src/services/contacts.ts:151`, FL-f-fixc) | | TOOL (task only) |
| Lead pipeline stages | PARTLY | lead machine advances only as a side effect of booking, estimate and job events (`src/services/lead_status.ts` used by `booking.ts`, `intake.ts`, `office/estimates.ts`, `follow_ups/owner_jobs.ts`); no page, tool or CLI to set a status by hand; a lead from a booking stays `new` (FL-25) | | none |
| CRM edit (change a contact, note, tag) | PARTLY | owner tools create/complete tasks, book/move/cancel visits (`src/tools/owner/crm_tools.ts`); no contact edit tool or form found | | TOOL |
| Search contacts/leads/calls | BUILT-SIM | `crm_tools.ts` (search_contacts, search_leads, list_calls, get_call) | | TOOL, PAGE |
| CRM import/export, bulk upload | ABSENT | limits doc: "CRM import/export" lacks | | none |
| Delete or erase a person; retention purge | BUILT-SIM | `src/cli/contact_delete.ts`, `src/cli/retention_purge.ts`, `src/services/retention_*.ts` | | CLI |
| Product catalogue for the receptionist | PARTLY | rows come from `pnpm seed` (fictional) and confirmed resale stock; no catalogue import page or CSV (`src/services/catalog.ts`, `src/services/demo_seed.ts`) | client catalogue | PAGE `/products` read-only |

## 6. The 30 follow-up functions (all ship OFF; every message lands in a SIMULATED outbox)

Switch and "simulate" are on `/functions` (PAGE), tools `show_functions`, `switch_function`, `try_function` (TOOL). A **runnable trigger** means a builder exists and `runFollowUps` evaluates it (`runnable.ts`); it still has no timer (see contradiction 2) and only really sends if the delivery worker, carrier, consent and approval are all on.

| # | Function | Trigger id(s) | Runnable? | Notes |
|---|---|---|---|---|
| 1 | Missed-call text-back | `missed_call` | Yes | shared with 26; needs SMS carrier |
| 26 | Missed-call text with booking link | `missed_call` | Yes | link only if site address and `SITE_LINK_SECRET` set; FL-26: proof scenarios do not exist |
| 2 | Appointment reminder + no-show rebook | `reminder_before_visit`, `no_show_rebook` | Yes | no-show must be marked by the owner (`mark_no_show`) |
| 13 | Class/other appointment reminders | `reminder_other_appointment_types` | Yes | needs visit-type set |
| 24 | No-show follow-up | `no_show_rebook` | Yes | shares 2's trigger (switch 24 off does not stop it while 2 is on) |
| 22 | Rebooking reminder after last visit | `check_in_after_completion`, `yearly_maintenance`, `warranty_check`, `second_phase_mentioned` | Yes | needs job marked complete by owner |
| 4 | New lead follow-up | `new_lead_not_reached` | Yes | |
| 8 | Estimate follow-up day 2/5/10 | `estimate_day_2_5_10` | Yes | owner must record "estimate sent" (`record_estimate_sent`) |
| 27 | Quote follow-up (products) | `product_quote_day_2_5_10` | Yes | owner records quote sent |
| 12 | Hold not gone ahead | `hold_not_gone_ahead`, `hold_about_to_lapse` | Yes | |
| 15 | Referral request | `referral_after_job` | Yes | needs an approved referral offer policy (E-06) |
| 5 | Reactivation, quiet customers | `past_customer_inactive` | Yes, campaign | audience prepared as a run; sent only if owner approves the run |
| 11 | Cold-lead re-engagement 30/60/90 | `cold_lead_30_60_90` | Yes, campaign | |
| 7 | Seasonal reactivation | `pre_season` | Yes, campaign | |
| 29 | Pre-season outreach | `pre_season` | Yes, campaign | shares 7's trigger |
| 25 | New service announcement | `announcement_run` | Yes, campaign | |
| 23 | Anniversary and repeat-customer offer | `job_anniversary`, `repeat_customer_offer` | Yes | offer needs approved policy; no birthdays collected |
| 3, 9, 20, 28 | Review request (after completion, Google link, once per job, blocked by complaint) | `review_after_completion` | Yes (one shared trigger) | review link from config (Q-35); FL-26 proof scenarios missing |
| 18 | Job status updates | `job_event_sendable` | Yes | owner adds job events |
| 14 | Cancellation save | `cancel_request_on_call` | NOT RUNNABLE: inbound on the call | owner task only (`follow_ups/sequence_tasks.ts`) |
| 6, 21, 30 | After-hours answering, after-hours booking, on-site workers | `call_after_hours`, `booking_after_hours`, `call_forwarded_busy_or_no_answer` | NOT RUNNABLE: handled on the live call by the receptionist | |
| 16 | New-inquiry instant response | `first_reply_call` (call) and `first_reply_written` (form/text) | Written side runnable | |
| 19 | Client intake qualification | `intake_on_call` | on call only | |
| 17 | Consultation booking | `booking_on_call` | on call only | |
| 10 | Emergency routing and priority | `emergency_screen`, `owner_alert` | alert runnable; screen on call | |
| extra | Invoice reminders (outside the 30) | `invoice_due` | Yes | own switch on `/invoices`; `auto_x_invoice_reminder_no_payment` not built (FL-33) |

Count: 26 runnable triggers, 8 inbound-only. Owner controls (PAGE `/follow-ups` forms and TOOL): templates draft/approve, offer policies, announcements, campaign run prepare/approve/cancel, settings, quiet hours/timezone, consent, opt-out/in, complaints, job create/start/complete/cancel/event/next phase, send approve/decline. Needs from outside: carrier account to send anything real; owner's consent records (a phone booking records none, so reminders do not go until the owner records consent); per-business wording and caps (Q-30s).

## 7. Estimates, change orders, invoices, payments, deposits, price book

| Feature | State | Evidence | Outside | Reach |
|---|---|---|---|---|
| Price book (code, unit, cost, price, tax class), CSV check and import | BUILT-SIM | `src/services/office/price_book.ts`, `src/domain/office/price_book_csv.ts`; admin actions `price-book-save/use/import` (`office_actions.ts:33-57`) | owner's prices, tax, markup (Q-52/53) | PAGE `/price-book`, TOOL `price_book_*` |
| Estimates: draft from lines, versions, revise, print view, send, "sent myself", open job | BUILT-SIM | `src/services/office/estimates.ts:200-560`; pages `/estimates/new`, `/:id`, `/:id/revise`, `/:id/print` | | PAGE, TOOL |
| Estimate acceptance by the customer (online accept, e-signature) | ABSENT | acceptance is the owner recording a state (`stepEstimate` to `accepted`, line 330); no customer-facing accept link or signature | | none |
| Estimate expiry | PARTLY | `valid_until` stored, an accept after it is refused; nothing expires by itself (FL-36) | | |
| Change orders (draft, step, send, invoice) | BUILT-SIM | `src/services/office/change_orders.ts`; `/jobs/:id/change-order`, `/change-orders/:id` | | PAGE, TOOL |
| Invoices: from job, change order, or deposit; issue, void, dispute; print; reminders | BUILT-SIM | `src/services/office/invoices.ts:229-564`, `invoice_drafts.ts`; `office_job_actions.ts:79-189` | | PAGE, TOOL |
| Deposits | PARTLY | deposit invoice draft exists (`invoice-deposit`); deposit defaults and tax timing are the owner's open questions (FL-36) | Q-52/53 | PAGE, TOOL |
| Taking payment (card, ACH, payment link, Apple Pay) | ABSENT | no Stripe/Square code (zero hits for stripe in `src`); only `recordPayment` with methods cash, cheque, e_transfer etc. (`src/domain/office/vocabulary.ts:69`); payment adapter named in CLAUDE.md invariant 5 has no implementation; cards never reach the system by design | processor account | PAGE `payment-record` form, TOOL `payment_record` |
| Money view: owed by age, estimates out, unbilled change orders, month invoiced/received | BUILT-SIM | `src/services/office/money.ts:101` | | PAGE `/money`, TOOL `money_view` |
| PDF generation | ABSENT | print-styled HTML only | | PAGE print |
| Accounting export or sync (QuickBooks, Xero), tax filing | ABSENT | no code | | none |
| Approvals on every outgoing document: exact words and address shown, yes releases it | BUILT-SIM | `src/services/office/release.ts`, `outbound_approval.ts`; fixed H1/H3 in fixa | | PAGE, TOOL `outgoing_*`, CLI |

## 8. Jobs, scheduling, crew, time, job costing

| Feature | State | Evidence | Outside | Reach |
|---|---|---|---|---|
| Job record: scheduled, in_progress, completed, cancelled; events; next-phase date | BUILT-SIM | `src/db/schema_jobs.ts:32-90`, `src/domain/jobs/machine.ts`; actions `job-create/start/complete/cancel/event/next-phase` | | PAGE (`/follow-ups` forms, `/jobs`), TOOL `create_job` etc. |
| Job from an accepted estimate | BUILT-SIM | `estimates.ts:560` | | PAGE, TOOL `estimate_open_job` |
| Job schedule (start/end dates, multi-day, phases, Gantt) | ABSENT | job has only started/completed/next_phase timestamps | | none |
| Crew, assignments, dispatch, on-site check-in, GPS | ABSENT | no tables or code (grep: no timesheet, gps, time_entry) | | none |
| Time tracking, payroll | ABSENT | | | none |
| Job costing, actual vs estimate, margin per job | ABSENT | price book stores `cost_minor` but no cost roll-up per job; only resale has margins (FL-44) | | none |
| Permits, inspections, subcontractor records, punch lists, daily logs | ABSENT | "subcontractor" appears only as a call class (`record_request.ts:41`) | | none |
| Complaints and warranty | PARTLY | table `complaints` open/close blocks review requests; no warranty or service-ticket tracker | | PAGE form |
| Client portal for job progress | ABSENT | only `/visit` (visit number) and signed booking link | | none |

## 9. Suppliers and purchase orders

| Feature | State | Evidence | Outside | Reach |
|---|---|---|---|---|
| Supplier records | BUILT-SIM | `src/services/office/suppliers.ts`; `/suppliers`, `/suppliers/new` | | PAGE, TOOL |
| Purchase requests (free-text items, needed-by, per job): draft, send for approval, "sent myself", close | PARTLY | `src/db/schema_office.ts:376`: `items` is text, no quantities, prices or totals, so not a priced PO | | PAGE, TOOL |
| Supplier replies recorded and settled; delivery plans (expected window) | BUILT-SIM | `supplier_words.ts`, `deliveries.ts`; actions `supplier-words`, `delivery-plan` | | PAGE, TOOL |
| Supplier calls into the receptionist (order, backorder, delivery change) | BUILT-SIM | `record_request` classes `supplier`, `delivery_change` | | CALL |
| Supplier price lists, quote comparison, reorder alerts, receiving against PO, bills/AP | ABSENT | | | none |
| Supplier email/text parsing by an agent | ABSENT | agents cannot pass on a supplier's email or text (FL-35) | | none |

## 10. Photos

| Feature | State | Evidence | Outside | Reach |
|---|---|---|---|---|
| Customer photos on the website estimate form | BUILT-SIM | `src/http/site/routes_estimate.ts`, `src/services/website/photos.ts`; HEIC refused, metadata re-packed not scrubbed (FL-24) | | SITE; PAGE `/photos/:id` |
| Job photos: upload, describe by model, remove | BUILT-SIM | `src/http/admin/routes_photos.ts:63-121`, `src/services/office/photos.ts`, tools `job_photos_list`, `job_photo_describe`, `job_photo_remove`; no resize, no location stripping, no phone upload (FL-34) | model key | PAGE `/jobs/:id/photos`, TOOL |
| Photo-to-estimate (model reads a photo and quotes) | ABSENT | description only; no pricing from images | | none |
| Photos by text/MMS | ABSENT | FL-15 | | none |

## 11. Resale desk (buying and selling products)

| Feature | State | Evidence | Outside | Reach |
|---|---|---|---|---|
| Stock intake from photos with model describer, confirm/discard | BUILT-SIM | `src/services/resale/intake.ts`, `src/adapters/stock_describer/`; actions `intake`, `describe`, `confirm`, `discard` | `ANTHROPIC_API_KEY` | PAGE `/resale`, TOOL |
| Listing drafts, approve, export, record published, withdraw | BUILT-SIM | `src/services/resale/listings.ts`; actions `listing-*` | | PAGE, TOOL |
| Posting to marketplaces (Facebook, Kijiji, eBay, Craigslist) | ABSENT | no connector; export text only, the owner posts by hand; EXIF not stripped (FL-41) | | none |
| Inbound buyer messages | PARTLY | the owner records inquiries (`inquiry`); no marketplace inbox or channel feed (`conversations.ts`) | | PAGE, TOOL `inquiry_record` |
| Buyer offers judged by an offer policy; agreements; holds; handover/booking | BUILT-SIM | `src/domain/pricing/evaluate_offer.ts`, `src/services/resale/requests.ts`; actions `agreement`, `request-*`, `handover`; no timer for lapsed holds (FL-42) | owner buying/negotiation policy | PAGE, TOOL |
| Buying side: seller leads, judge an offer against limits, decline | BUILT-SIM | `buying.ts`; actions `buy-lead`, `buy-judge`, `limits-*`; table `buying_limits` | | PAGE, TOOL |
| Sales, returns, purchases, margin | BUILT-SIM | `sales.ts`, `movement.ts`; margin is null when tax unknown (FL-44) | | PAGE `/resale/sales`, TOOL |
| Receptionist sells/quotes products on a call | BUILT-SIM | `search_products`, `get_product_quote`, `request_product_hold`, `evaluate_offer` | | CALL |

## 12. Website

Public site, `pnpm site` (loopback bind, `src/cli/site_server.ts:57`); no deployed address, never opened in a browser by an agent (FL-22).

| Page | What a visitor can DO |
|---|---|
| `/` home | read; links to estimate, booking, chat |
| `/services`, `/area`, `/privacy` | read only (content comes from config; unknown is shown as unknown) |
| `/products` | read the catalogue: price only if the catalogue has one; stock shown as in/out/unknown |
| `/contact` | read; links to `/visit` and `/chat` |
| `/estimate` | FORM: name, contact, job description, photos, consent; creates an inquiry, lead, call-like record and a reply draft awaiting owner approval (no auto-send) |
| `/book`, `/b/:token` | FORM: pick an open slot, book; gets an 8-digit visit number; signed link variant works for a few days |
| `/visit` | FORM: visit number to move or cancel a visit; per-address wrong-number limit, memory-only counter (FL-75) |
| `/chat` | chat with the automated assistant (opens with `/chat/open`, posts `/chat/messages`); not streamed |
| `/calendar/:token.ics` | calendar feed for the owner |
Not present: online payment, customer login or portal, quote acceptance, blog or CMS, gallery of finished work, SEO tooling, multi-page editing. The site text is code/config, not an editor.

## 13. Owner assistant

Separate server `pnpm owner:server` (127.0.0.1 only, per-run token, `src/cli/owner_server.ts:132`), CLI `pnpm owner`, plus the CRM's read-only `/assistant` page. Built by us; Hermes Agent is not used (D-080).

| Feature | State | Evidence | Outside | Reach |
|---|---|---|---|---|
| Orchestrator with specialist sub-agents (front-desk, follow-ups, office, resale ready-made; create/extend specialists) | BUILT-SIM | `src/owner/agent.ts`, `ready_made.ts`; tools `dispatch`, `create_specialist`, `extend_specialist` | live model | ASST, CLI |
| Tool count and domains | BUILT-SIM | about 150 tools under `src/tools/owner/`: CRM (search, tasks, book/move/cancel), follow-ups (switches, settings, campaigns, wordings, outbox), office (estimates, price book, jobs, change orders, invoices, payments, suppliers, deliveries, photos), resale (stock, listings, inquiries, buying, sales), facts (`propose_fact`, `confirm_fact`, `next_business_question`), unanswered, offer/negotiation policy, alerts, files, shell, browser, computer, skills, schedules, practice | | TOOL |
| Approvals: exact bytes hashed; click, typed or spoken yes; send/spend/delete ask every time | BUILT-SIM | `src/owner/approvals.ts`, `src/domain/approvals/hash.ts`, `owner_agent_approvals`; spoken yes `src/owner/voice_desk.ts` (D-088) | | ASST |
| Voice (talk to the assistant, spoken approvals) | BUILT-SIM, never with a mic | `/api/hear`, `/api/speak`, `/api/voice/*` in `src/owner/http/app.ts`; local Whisper + Kokoro | headset, local voice box | ASST |
| Computer use: own Chrome window (`browser_open`, `screen_read`, `computer_act`) and real Mac control, one spoken yes per task; password fields and settings refused | BUILT-SIM, unproven | `src/adapters/computer/chrome_driver.ts`, `mac_driver.ts`, `native/mac_computer`; judge reads labels, nine weak points (FL-57); Accessibility not granted (FL-56); container driver not built (FL-58) | macOS permission, Bobby | TOOL |
| Sandboxed file, shell and code (`read_file`, `write_file`, `run_command`, `run_code`) | BUILT-SIM | `src/adapters/computer/sandboxed_shell.ts`, `workspace_fs.ts`, `sandbox_profile.ts` | | TOOL |
| Web skills search with quarantine/admit | BUILT-SIM | `src/tools/owner/skill_tools.ts`, `src/domain/owner_agent/skill_scan.ts` | | TOOL |
| Briefing and evening debrief (counts and times built by code, never model figures) | BUILT-SIM | `src/services/owner_day/briefing.ts`; tick in `owner_server.ts:134`, `briefing_at` setting | | ASST, TOOL |
| Reminders and standing tasks (repeat by weekday and time) | BUILT-SIM | `set_reminder`, `set_standing_task`, `src/domain/owner_agent/schedule.ts` | | TOOL |
| Memory | PARTLY | no preference/long-term memory store found; continuity is run checkpoints, compaction (max 2 per session then a linked new session, `src/owner/compaction.ts`) and workspace files | | TOOL |
| Push notification to the owner's phone | ABSENT | alerts are SMS/WhatsApp through the delivery worker only; no push or mobile app | carrier | CLI/TOOL |
| Triggers: inbound events waking the assistant (new lead, missed call) | ABSENT | only timers for reminders and briefing; no event subscription | | none |
| Practice calls (assistant plays a caller to test the receptionist) | BUILT-SIM | `src/adapters/practice/`, `pnpm practice`, tool `run_practice_calls`; facts only (FL-51) | | CLI, TOOL |

**Assistant page UI** (`src/owner/http/page.ts`): a text box and send, a microphone orb, stop, "fresh" session, live steps and a state panel, an approvals waiting panel with answer buttons (`/api/approvals/:id`), drivers and control status. It acts (talk, approve), unlike the CRM's `/assistant`, which is read-only (tasks, runs, waiting answers, link to the owner page).

## 14. Analytics, reporting, ROI

| Feature | State | Evidence | Reach |
|---|---|---|---|
| CRM overview with receptionist activity counts | BUILT-SIM | `src/http/admin/views.ts:102` | PAGE `/` |
| Money view (owed by age etc.) | BUILT-SIM | section 7 | PAGE |
| Daily briefing/debrief counts | BUILT-SIM | `briefing.ts` | ASST |
| Per-turn latency and token metrics, voice-loop latency reports | BUILT-SIM | `src/receptionist/metrics.ts`, `src/voice_loop/latency_report.ts` | CLI `pnpm voice:loop` |
| Call conversion, lead-source, ROI, cost per lead, missed-call recovery value, trend charts, exports | ABSENT | grep finds no funnel or ROI code | none |
| Spend per call vs cap | PARTLY | caps enforced and alerted; no spend report page (`src/services/spend_caps.ts`) | none |

## 15. QA of calls, corrections, knowledge learning

| Feature | State | Evidence | Reach |
|---|---|---|---|
| Call record with turns and tool invocations, shown in the CRM | BUILT-SIM | `/calls/:id` (`view_call.ts`), tables `call_turns`, `tool_invocations` | PAGE |
| Unanswered-question harvest (fact, product, service, area gaps) with counts | BUILT-SIM | `src/services/owner_day/unanswered.ts` | PAGE `/unanswered`, TOOL `list_unanswered` |
| Owner confirms a proposed fact, written to the business file with the old version kept; running servers do not reread the file until restarted | BUILT-SIM | `src/services/owner/facts_apply.ts`, `src/cli/onboard.ts` header | PAGE `/unanswered/propose`, TOOL `propose_fact`/`confirm_fact`, CLI |
| Automatic learning from calls | ABSENT by design | nothing changes without the owner's yes | |
| Scored QA of live calls (sentiment, grading, flag-for-review) | ABSENT | no score fields; the reply judge checks replies at run time (`src/adapters/reply_judge/`) but outputs no per-call grade for the owner | none |
| Offline evaluation: scripted and model caller scenarios, rubric, hard rules, calibration | BUILT-SIM | `evals/`, `src/evals/`, `pnpm eval:callers`, `pnpm eval:live`; no real-model acceptance run yet | CLI |
| Transcript review and correction ("say it this way next time") | PARTLY | only via a fact proposal; no per-turn correction UI | |

## 16. Onboarding

| Feature | State | Evidence | Reach |
|---|---|---|---|
| Guided interview (19 questions), proposals confirmed by typed yes | BUILT-SIM | `src/domain/onboarding/interview.ts`, `pnpm onboard`; prices/tax/scheduling still need JSON `propose_fact` (FL-50) | CLI, TOOL |
| Business file schema and README | BUILT-SIM | `src/config/business.ts`, `config/business/README.md` | file |
| Import from website/Google profile/existing price list | PARTLY | price-book CSV only | PAGE |
| Self-serve sign-up, trial, billing for our own customers | ABSENT | single deployment per business | none |
| Preflight check of settings, roles, ports | BUILT-SIM | `pnpm preflight` (`src/cli/preflight.ts`) | CLI |

## 17. Integrations

| Area | State | Evidence |
|---|---|---|
| LLM: Anthropic, local OpenAI-compatible | BUILT-SIM | `src/adapters/llm/` |
| Telephony/SMS/WhatsApp: Twilio | BUILT-SIM, never connected | section 2 |
| Email send: Resend | BUILT-SIM, never connected | `resend_email.ts` |
| Voice: ElevenLabs, local Whisper/Kokoro, Twilio-side speech | SEAM / BUILT-SIM | section 1 |
| Calendar: outbound ICS only | PARTLY | section 3 |
| Payments, accounting (QuickBooks/Xero), CRM import, Zapier/webhooks out, e-signature, Google Business reviews, marketplaces | ABSENT | no code for any; "payment" is a named adapter seam only |
| Generic API for third parties | ABSENT | brain API is internal bearer-token (`BRAIN_API_TOKEN`) |

## 18. Roles, users, multi-tenant

| Feature | State | Evidence |
|---|---|---|
| Single owner login for the CRM (Basic, scrypt hash file, created by Bobby with `pnpm admin:set-login`) | BUILT-SIM | `src/http/admin/login_store.ts`, `auth.ts` |
| Staff users, roles, per-user permissions, audit by user | ABSENT | one login; approvals take a free-text name (`--by`); `audit_events` table records actor labels |
| Owner server auth | per-run token only (FL-58) | `src/cli/owner_server.ts` |
| Database roles: owner, runtime, office (three) | BUILT-SIM, not run on a real PostgreSQL beyond local tests | `docs/database_roles.md`, `src/db/runtime_role.ts`; FL-46, FL-60, FL-73 |
| Multi-tenant (many businesses in one deployment) | ABSENT | no tenant column; business is one config file; one process per business |

## 19. Security, compliance, consent

| Feature | State | Evidence |
|---|---|---|
| Two-world split (public vs owner) with import-boundary check | BUILT-SIM | `scripts/check_import_boundaries.ts`, `tests/security/` |
| Card data kept out of model and storage, including split and spoken digits | BUILT-SIM | D-082, `src/domain/safety/redact_card_numbers.ts`; fixd gaps unreviewed |
| Append-only audit and triggers; runtime role limits | PARTLY | FL-60: several append-only tables guarded by triggers only |
| Consent records (web form, texts), opt-out/in, quiet hours, contact timezones | BUILT-SIM | tables `consent_records`, `message_consents`, `message_opt_outs`, `contact_timezones`; a call asks for no consent (f-fixc) |
| Retention purge and erase a person | BUILT-SIM | `retention_*`, `contact_delete`; run as the owner role once owner-agent tables exist (FL-47) |
| Threat model and independent reviews | BUILT-SIM | `docs/threat_model.md`, `stages/07_review/output/`; owner agent and turns lane not independently reviewed (FL-59, FL-79) |
| Recording consent and disclosures | PARTLY | notice text only; no recording exists |
| Legal items (telemarketing rules, CASL/TCPA, call recording law, privacy) | OPEN | "open_for_counsel" in the registry; left to counsel (open_questions legal section) |
| Penetration test, SOC 2, HIPAA, PCI scope | ABSENT | |

## 20. Notifications to the owner

| Channel | State |
|---|---|
| Emergency alert texts to first and second person until acknowledged | BUILT-SIM (needs Twilio) |
| Urgent task, CRM task list, approvals waiting on the Assistant page | BUILT-SIM |
| Morning briefing, evening debrief, reminders (spoken/shown in assistant) | BUILT-SIM |
| Email, push, Slack, daily digest by email | ABSENT |

## 21. Mobile

No mobile app, no PWA manifest or service worker found, no push. All pages carry a viewport meta (`layout.ts`) so they render on a phone, but every server binds `127.0.0.1` (admin has a host option; owner, site, phone bind loopback), so a phone cannot reach them without a tunnel nobody has set up. The Swift helper `native/mac_computer` is a Mac driver, not a mobile app.

## 22. Deployment, ops, observability

| Feature | State | Evidence |
|---|---|---|
| Dockerfile (uid 10001, `/healthz`), production runbook, no auto-migrate in production | BUILT, container never started (limitations 2026-11-22) | `Dockerfile`, `docs/runbooks/production.md` |
| `/healthz`, `/readyz` on brain, admin, owner, site, carrier | BUILT-SIM | `src/http/brain/app.ts:425`, `admin/app.ts:295`, `owner/http/app.ts:151` |
| Structured logs (pino) with secret scrubbing | BUILT-SIM | `src/adapters/logging` |
| Metrics export, tracing, error tracking, dashboards, alerting | ABSENT | no prometheus, OpenTelemetry or error-tracker code |
| CI | PARTLY | `.github/workflows/ci.yml` exists; hosted CI has never completed a job; local gate `pnpm ci:local --record`; last recorded gate `bb9afd1`, none for 2026-11-24 commits (FL-81) |
| Backups and restore | runbook only; restore onto a deployed database never done |
| Multiple process model | brain, carrier, deliver worker, admin, owner, site as separate commands; calls live in one process's memory so a restart drops live calls (FL-16) |
| Public hosting, TLS, DNS, domains | ABSENT; all Bobby's |

## 23. Internationalisation

English only. Currency and timezone are configuration (one currency per business, D-026); `locale.languages` is a list but the prompt is English and no translated site, UI strings, or multilingual prompts (`src/receptionist/prompt.ts`, `other_language.ts`). Non-English callers are told in English that the line speaks only the configured languages.

---

## 24. Screens: admin CRM (`pnpm admin`, test drive 4301; behind Basic login; writes are same-origin POSTs ending in a redirect)

| Screen | Can DO | Read-only? |
|---|---|---|
| `/` Overview | see counts | read-only |
| `/calls`, `/calls/:id` | filter, open a call, read turns and tools | read-only |
| `/contacts`, `/contacts/:id` | read | read-only |
| `/leads`, `/appointments`, `/tasks`, `/products`, `/offers` | read | read-only (no edit, no create, no close task) |
| `/desk` | approve/deny computer-use approvals, kill switch | actions |
| `/assistant`, `/assistant/open` | read tasks/runs/waiting; link to the owner page | read-only |
| `/unanswered` | "look" (harvest), propose a fact | actions |
| `/functions` | switch a function on/off, simulate | actions |
| `/follow-ups`, `/follow-ups/outbox/:id` | run due, settings, templates, campaigns, offers, jobs, consent, opt-out/in, complaints, timezone, no-show, approve/decline sends | actions (about 30 forms) |
| `/resale`, `/stock`, `/stock/:id`, `/inquiries`, `/inquiries/:id`, `/buying`, `/sales`, `/resale/photos/:id` | intake photo, describe, confirm, list, offers, holds, handover, buy leads, limits, purchases, sales, returns | actions |
| `/money` | read | read-only |
| `/estimates`, `/new`, `/:id`, `/:id/revise`, `/:id/print` | draft, revise, step, send, sent myself, open job | actions |
| `/jobs`, `/jobs/:id`, `/change-order`, `/invoice`, `/photos` | change orders, invoice drafts, upload and manage photos | actions |
| `/invoices`, `/new`, `/:id`, `/:id/print`, `/change-orders/:id(/print)` | issue, void, dispute, record/take back payment, reminders | actions |
| `/suppliers`, `/new`, `/:id`, `/request`, `/words` | save, draft/send purchase request, record replies, plan delivery | actions |
| `/price-book`, `/import` | edit item, import CSV | actions |
| `/photos/:id`, `/job-photos/:id` | view one picture | read-only |
| `/healthz`, `/readyz` | status | |

Other surfaces: **Test phone** (4310): place a call by voice or typing, see the call record beside it, scenario plan; no login, loopback only. **Follow-ups due page** (4311): run what is due, move the clock, try a function, record consent (test drive only). **Owner Assistant page** (4320): see section 13. **Site**: section 12.

## 25. Client answers still gating everything

`config/business/business.yaml` is empty. Every service, hour, price, tax, area, escalation rule and review link is unknown (`docs/decisions/open_questions.md`, Q-01..Q-54). A competitor comparison on "knows my business" must treat us as a framework awaiting data.
