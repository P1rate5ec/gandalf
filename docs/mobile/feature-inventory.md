# Gandalf owner-facing feature inventory (for the phone app)

Date: 2026-12-12. Source: code read only; nothing was run. Everything below is **built in simulation** unless the Maturity column says otherwise (CONTEXT.md phase table; `docs/limitations.md`). Nothing has been proven with a real call, message, model, browser or payment. Phone contract: `docs/mobile/api-contract.md` v1.

Legend. Kind: R read, A action. Maturity: SIM built in simulation, PART partial, STUB stub. Admin routes are in `src/http/admin/` (record pages, one login, Bobby-made). `svc` = `src/services/`, `dom` = `src/domain/`. "Phone fn" = existing function the phone API should call (all take `ServiceDeps` first unless noted; the admin handlers in the named file show the exact call and the `SEEN_CHANGED` / sha guards).

Note: `pnpm phone:api`, `phone:pair`, `phone:devices`, `phone:unpair` named in the contract are **not in package.json yet** and there is no `mobile/` directory or `src/http/phone_api`. `src/http/phone/` is the caller test phone, not the owner phone API.

Important mismatch to fix first: `AUTOMATION_FUNCTIONS[].owner_name` in `src/domain/automations/registry.ts` still holds the generic template names (clinic, gym, law wording: "New patient lead follow-up", "Free trial to paid member follow-up", "Class booking reminders", "Case status update automation", "Birthday and loyalty offers"). The construction-specific plain names are in `BUILDS` (same file) and `docs/superpowers/plans/2026-11-14-automation-functions-plan.md`. The phone `Automation.name` and `plain` should come from `BUILDS[f.build]` / the plan text, not `owner_name`. `status` is `not_built` for 19 and `partly_built` for 8 entries (and the code wins; the field is stale, FL-79).

---

## 1. Today

| Feature | Where | Reads / writes | R/A | Maturity | Phone fn |
|---|---|---|---|---|---|
| Daily briefing, plain words | `/` (home) `src/http/admin/app.ts`; owner server speaks it `src/owner/day.ts` | calls, appointments, tasks, approvals, invoices, alerts | R | SIM | `buildBriefing` (`svc/owner_day/briefing.ts`), `callLines`; `dayTimes`, `sayBriefing` (`src/owner/day.ts`) |
| Overview counts and latest calls | `/` | calls, leads, tasks | R | SIM | `getOverview` (`svc/inspection.ts`) |
| What needs you (approvals, tasks, urgent calls, alerts) | `/`, `/approvals`, `/tasks` | pending approvals, tasks, owner_alerts | R | SIM | `listWaitingFollowUps` (`svc/follow_ups/waiting.ts`), `listApprovals` (`svc/office/approvals.ts`), `listApprovals` (`svc/owner/agent_approvals.ts`), `listTaskRows` (inspection), `listOwnerAlerts` |
| Owner alerts (urgent call etc.) list and acknowledge | `pnpm alerts` `src/cli/owner_alerts.ts`; owner tools `list_owner_alerts`, `acknowledge_alert` | owner_alerts | R+A | SIM | `listOwnerAlerts`, `acknowledgeOwnerAlert` (`svc/owner/owner_alerts.ts`); urgent: `acknowledgeUrgentCall` (`svc/follow_ups/owner_consent.ts`) |
| Mark urgent call handled / complete urgent task | owner tools `acknowledge_urgent_call`, `complete_urgent_task`; admin `/follow-ups/acknowledge` | tasks, urgent calls | A | SIM | `acknowledgeUrgentCall`; `svc/urgent.ts` |
| Upcoming appointments | `/appointments` | appointments | R | SIM | `listAppointmentRows` (inspection); `upcomingAppointments` (`svc/owner/crm_search.ts`) |
| Appointment actions: book, move, cancel, no-show, visit type, find slots | owner tools `book_appointment`, `move_appointment`, `cancel_appointment`, `mark_no_show`, `set_visit_type`, `find_slots`, `handover_book` (`src/tools/owner/crm_tools.ts`, `job_tools.ts`) | appointments, calendar | A | SIM | `svc/owner/crm_acts.ts`, `svc/appointment_changes.ts`, `markNoShow`, `setAppointmentType` (`svc/follow_ups/owner_jobs.ts`), `bookVisit` (`svc/website/bookings.ts`) |
| Tasks list and complete/create | `/tasks`; owner tools `list_tasks`, `create_task`, `complete_task` | tasks | R+A | SIM | `listTaskRows`; `openTasks` (`crm_search.ts`); `svc/tasks.ts` (`upsertTaskForCall`) |
| Reminders and standing tasks | owner tools `set_reminder`, `set_standing_task`, `list_schedules`, `cancel_schedule` | owner agent schedules | R+A | SIM | `svc/owner/agent_schedules.ts` |
| Unanswered questions callers asked (look, propose answer) | `/unanswered`, `POST /unanswered/look`, `/unanswered/propose`; tools `list_unanswered`, `dismiss_unanswered`, `next_business_question` | calls, fact proposals | R+A | SIM | `harvestUnanswered`, `listUnanswered` (`svc/owner_day/unanswered.ts`), `proposeFact` (`svc/owner_day/facts.ts`) |
| Heartbeat: is the clock and worker alive | `/clock` view `view_clock.ts`; `/readyz` | heartbeats | R | SIM | `readBeats`, `readRunning` (`svc/heartbeats.ts`); `checkDatabase` (`svc/readiness.ts`) |
| Stop all computer control and tasks | `POST /desk/kill`; contract `POST /stop-everything` | desk, agent tasks | A | SIM | `ComputerDesk.kill()` (`svc/computer_use/desk.ts`), `requestStop` (`svc/owner/agent_tasks.ts`) |

## 2. Inbox

| Feature | Where | Reads / writes | R/A | Maturity | Phone fn |
|---|---|---|---|---|---|
| Calls list, newest first (urgent flag, masked number) | `/calls` | calls | R | SIM | `listCallRows` (inspection) |
| Call detail: transcript, summary, notes, details, urgent, unproven visit | `/calls/:id`, `/calls/:id/…` (views `view_call*.ts`) | calls, turns, contacts | R | SIM | `getCallView` (inspection); `list_call_lines`, `get_call` tools |
| Contacts list and detail | `/contacts`, `/contacts/:id` | contacts | R | SIM | `listContactRows`, `getContactView`; `searchContacts` (`crm_search.ts`) |
| Delete a contact (erase, with preview) | `pnpm contact:delete` `src/cli/contact_delete.ts` | contacts + all linked | A | SIM | `previewContactDeletion` (inspection); `svc/retention_erase.ts`. **Computer only** (destructive, offline maintenance role) |
| Leads list and search | `/leads`; tool `search_leads` | leads | R | SIM | `listLeadRows`, `searchLeads` |
| Messages waiting (outbox: drafts, simulated, sent, failed) | `/follow-ups`, `/follow-ups/:id`; tools `list_outbox`, `read_outbox_message`, `list_waiting_messages` | outbox, deliveries | R | SIM | `listOutbox`, `getOutboxMessage`, `followUpsView` (`svc/follow_ups/console.ts`); `listDeliveries` (`svc/delivery/list.ts`) |
| Edit / release / drop an outgoing message | approvals `message/approve|drop|change`; tools `draft_message`, `release_message`, `drop_message`, `outgoing_list/release/drop` | outbox, approvals | A | SIM | `approveShownFollowUp`, `declineShownFollowUp` (`waiting.ts`); message port (`src/cli/message_port.ts`); `svc/outbox.ts` |
| Inbound texts and web chat (customer side, read only) | site `/chat`; carrier inbound `src/http/carrier/app.ts` | inbound_messages | R | SIM | `svc/follow_ups/inbound_messages.ts` |
| Resale buyer inquiries and conversations | `/resale/inquiries`, `/resale/inquiries/:id` | conversations | R+A | SIM | `listConversations`, `conversationRecord`, `closeConversation` (`svc/resale/conversations.ts`) |

## 3. Approve

All approvals are by exact bytes (invariant 3): approve with the sha the owner saw. Three queues exist today; the phone should merge them into `GET /approvals`.

| Feature | Where | Reads / writes | R/A | Maturity | Phone fn |
|---|---|---|---|---|---|
| Owner-agent proposals (money, delete, send, computer act), approve or decline with sha | owner server `POST /api/tasks/:id/approve|decline` `src/owner/http/app.ts`; `src/owner/approvals.ts` | owner_agent approvals | R+A | SIM | `listApprovals`, `getApproval`, `isIntact`, `claimApproved` (`svc/owner/agent_approvals.ts`); `agent_approval_decision.ts`; `approval`, `gatedCall` (`src/owner/approvals.ts`) |
| Follow-up message approve/decline | `POST /approvals/follow-up/approve|decline` | outbox | A | SIM | `approveShownFollowUp`, `declineShownFollowUp` |
| Campaign run approve/cancel (audience shown, sent only on yes) | `POST /approvals/campaign/approve|cancel` | campaign runs | A | SIM | `approveCampaignRun`, `cancelCampaignRun` (`owner_campaigns.ts`); `campaign_shown.ts` |
| Message approve / drop / change text | `POST /approvals/message/approve|drop|change`; `GET /approvals/message/:id` | outbox | R+A | SIM | message port; `svc/delivery/shown.ts` |
| Offer send approve/decline (referral reward, repeat offer) | tools `use_offer_policy`; admin `/follow-ups/offer-*` | offer policies | A | SIM | `approveSend`, `declineSend`, `createOfferPolicy`, `activateOfferPolicy` (`owner_offers.ts`) |
| Estimate / change order / invoice / purchase request sends (owner yes before it goes out) | office pages, `POST /office/*-send` | estimates, change orders, invoices, purchase requests | A | SIM | `sendEstimate`, `sendChangeOrder`, `issueInvoice`, `sendPurchaseRequest`; shown views `svc/office/approval_views.ts`; `listApprovals` (`svc/office/approvals.ts`) |
| Resale holds: approve/reject/cancel buyer request, release lapsed hold | `POST /resale/request-approve|request-reject|request-cancel|release-lapsed` | requests | A | SIM | `decideRequest`, `cancelRequest`, `releaseLapsed`, `openRequests` (`svc/resale/requests.ts`), `requestsWaiting` (`desk.ts`) |
| Computer-use requests, approve or deny each | `POST /desk/:id/approve|deny` (`app.ts:290`) | simulated desk | A | SIM (no real click; Accessibility never granted) | `ComputerDesk.approve(id)`, `.deny(id)`, `.view()` |
| Facts the assistant proposes about the business (confirm/drop) | tools `list_fact_proposals`, `confirm_fact`, `drop_fact`; `pnpm onboard` | fact proposals, `config/business` | R+A | SIM | `confirmFact`, `declineFact` (`svc/owner/facts_apply.ts`); `proposeFact`. Writing the business file is **computer only** (restart required) |

## 4. Ask (owner assistant)

| Feature | Where | Reads / writes | R/A | Maturity | Phone fn |
|---|---|---|---|---|---|
| Ask / say (text) | `POST /api/say`, `GET /api/tasks/:id`, `POST /api/tasks/:id/stop`, `GET /api/state`, `GET /api/events` in `src/owner/http/app.ts`; `pnpm owner` terminal chat `src/cli/owner_chat.ts` | agent tasks, conversation | A | SIM (no live model run) | `ask`, `runAgent` (`src/owner/agent.ts`); `createTask`, `getTask`, `listTasks`, `conversationSoFar`, `requestStop` (`agent_tasks.ts`); `eventsAfter`, `lastEventId` (`agent_events.ts`) |
| Answer a question the assistant asks | tool `ask_owner`; `POST /api/tasks/:id/answer` (line 209) | agent_questions | A | SIM | `svc/owner/agent_questions.ts` |
| Voice in/out (push to talk, speak reply, voice desk) | `POST /api/hear`, `/api/speak`, `/api/voice/next`, `/api/voice/spoken`; `src/owner/voice_desk.ts` | WAV, speech adapters | A | SIM (no microphone run) | `voice_desk.ts`; speech adapters `src/adapters/` |
| Assistant activity view (what it did and asks) | `/assistant`, `/assistant/open` | tasks, events | R | SIM | `getAssistantView` (`svc/owner_day/assistant_view.ts`) |
| Specialists, skills, schedules, workspace files, run code/command, browser, computer act | tools `create_specialist`, `extend_specialist`, `list_specialists`, `dispatch`, `admit_skill`, `quarantine_skill`, `search_skills`, `allow_skill_search`, `read_file`, `write_file`, `edit_file`, `list_files`, `search_files`, `run_command`, `run_code`, `browser_open`, `screen_read`, `computer_act` | agent_specialists, agent_skills, workspace | A | SIM; run_command/run_code/computer_act/browser are **computer only to configure**; phone only sees the result and the approval | `svc/owner/agent_specialists.ts`, `agent_skills.ts`; `src/tools/owner/workspace_tools.ts`, `computer_grants.ts`, `browser_tools.ts`; `src/domain/computer_use/*` |
| Practice calls (simulated calls, one-page results) | tool `run_practice_calls`; `pnpm practice` | simulator, business file | A | SIM | `src/cli/practice.ts`, `src/simulator/runner.ts`. Phone could trigger via `run_practice_calls` through Ask |
| Ready-made prompts | `src/owner/ready_made.ts` | none | R | SIM | `ready_made.ts` (Ask suggestions) |
| Conversation compaction, model choice | `src/owner/compaction.ts`, `pnpm owner:models` (`src/cli/owner_models.ts`) | agent | A | SIM | internal; model choice **computer only** |

## 5. More > Jobs (and estimates, leads)

| Feature | Where | Reads / writes | R/A | Maturity | Phone fn |
|---|---|---|---|---|---|
| Jobs list / job detail (notes, estimates, invoices, change orders, photos) | `/jobs`, `/jobs/:id` | jobs and related | R | SIM | `listJobs`, `getJob` (`svc/office/job_views.ts`); `invoicesOfJob`, `changeOrdersOf`, `photosOfJob`, `requestsOfJob`; tool `show_job_desk`, `jobs_list`, `job_get` |
| Create job, start, complete, cancel, add event, set next-phase date | admin `/follow-ups/job-create`; tools `create_job`, `add_job_event`, `set_next_phase` | jobs, job_events | A | SIM | `createJob`, `startJob`, `markJobComplete`, `cancelJob`, `addJobEvent`, `setNextPhaseDate` (`owner_jobs.ts`); state machine `dom/jobs/machine.ts` |
| Estimates list / detail / print | `/estimates`, `/estimates/:id`, `/estimates/:id/print` | estimates | R | SIM | `listEstimates`, `getEstimate` (`estimate_views.ts`) |
| Draft, revise, step (approve/accept/decline/expire), send, "I sent it myself", open job from estimate | `/estimates/new`, `/office/estimate-*` | estimates, price book | A | SIM | `draftEstimate`, `reviseEstimate`, `stepEstimate`, `sendEstimate`, `estimateSent`, `openJobFromEstimate`; tools `estimate_*` |
| Record estimate sent / product quote sent / set hold end | `/follow-ups/estimate-sent|quote-sent|hold-end`; tools `record_estimate_sent`, `record_quote_sent`, `set_hold_end` | follow-up triggers | A | SIM | `recordEstimateSent`, `recordProductQuoteSent`, `setHoldEnd` |
| Change orders: list, detail, draft, step, send, sent myself, print | `/change-orders/:id`, `/jobs/:id/change-order`, `/office/change-order-*` | change_orders | R+A | SIM | `listChangeOrders`, `getChangeOrder`, `draftChangeOrder`, `stepChangeOrder`, `sendChangeOrder`; tools `change_order_*` |
| Job photos: list, add (upload + stage), describe, remove (undo) | `/jobs/:id/photos`, `POST /jobs/:id/photos`, `/jobs/:id/photos/:photo/:act` `routes_photos.ts`; tools `job_photos_list`, `job_photo_describe`, `job_photo_remove`; `pnpm` `src/cli/photo_sweep.ts` | job_photos | R+A | SIM (describer never run on a real photo; metadata not stripped, FL-42) | `photosOfJob`, `addPhoto`, `readPhoto`, `describePhoto`, `removePhoto`, `sweepRemovedPhotos` (`svc/office/photos.ts`) |
| Suppliers: list, detail, save, record supplier's words, settle | `/suppliers`, `/suppliers/:id`, `/suppliers/new`, `/suppliers/:id/words`; `/office/supplier-*` | suppliers | R+A | SIM | `listSuppliers`, `getSupplier`, `saveSupplier`; `svc/office/supplier_words.ts`; tools `suppliers_list`, `supplier_*` |
| Purchase requests to suppliers (draft, send, sent myself, close) and delivery plan/close | `/suppliers/:id/request`, `/office/purchase-*`, `delivery-plan`, `delivery-close` | purchase_requests, deliveries | A | SIM | `draftPurchaseRequest`, `sendPurchaseRequest`, `stepPurchaseRequest`, `listPurchaseRequests`; `svc/office/deliveries.ts`; tools `purchase_request_*`, `delivery_*` |
| Leads → estimate visit booking links; calendar subscription link | `pnpm calendar:link` `src/cli/calendar_link.ts`; site `/book/:token`, calendar feed | booking links, calendar token | A | SIM | `createCalendarLink`, `revokeCalendarLink`, `showCalendarLink` (`svc/owner/calendar_links.ts`), `createBookingLinks`. **Create/revoke: computer only (token is a secret)**; phone may show |

## 6. More > Money

| Feature | Where | Reads / writes | R/A | Maturity | Phone fn |
|---|---|---|---|---|---|
| Money view: owed, overdue, ages, paid this month | `/money` (`view_money.ts`); tool `money_view` | invoices, payments | R | SIM | `moneyView`, `ageOf`, `AGES` (`svc/office/money.ts`) |
| Invoices list with balances / detail / print | `/invoices`, `/invoices/:id`, `/invoices/:id/print` | invoices, payments | R | SIM | `listInvoices` (+`OWED`), `getInvoice` (`svc/office/invoices.ts`); tool `invoices_list`, `invoice_get` |
| Draft invoice (blank, from job, from change order, deposit) | `/invoices/new`, `/jobs/:id/invoice`, `/office/invoice-draft|job|change-order|deposit` | invoices | A | SIM | `svc/office/invoice_drafts.ts`, `lockUnbilled` (change_orders) |
| Issue invoice, "sent myself", void, dispute | `/office/invoice-issue|sent-myself|dispute`; tools `invoice_issue`, `invoice_void`, `invoice_dispute` | invoices | A | SIM; money, needs Face ID | `issueInvoice`, `invoiceIssued`, `voidInvoice`, `setInvoiceDisputed` |
| Record payment / take payment back | `/office/payment-record|payment-take-back`; tools `payment_record`, `payment_take_back` | payments | A | SIM; needs Face ID | `recordPayment`, `reversePayment`; `invoice_credits.ts`; `svc/office/undo.ts` |
| Invoice reminders (draft, owner yes to each) | `/office/invoice-reminders`; trigger `invoice_due` | outbox | A | SIM | `invoiceReminders` (`svc/office/reminders.ts`), `builders_invoices.ts` |
| Price book: list, search, save item, use/not use, check and import CSV | `/price-book`, `/price-book/import`, `/office/price-book-*`; tools `price_book_*` | price_book | R+A | SIM | `listPriceBook`, `searchPriceBook`, `savePriceBookItem`, `setPriceBookItemActive`, `checkPriceBookCsv`, `priceBookChanges`, `importPriceBookCsv`, `businessCurrency`. CSV import best as **computer** (file), phone can edit single items |
| Sales and returns (resale money) | `/resale/sales`, `POST /resale/sale|return` | sales, returns | R+A | SIM | `listSales`, `recordSale`, `returnsOf`, `recordReturn`, `PAYMENT_METHODS`, `RETURN_REASONS` (`svc/resale/sales.ts`) |
| Pricing, deposits, discounts rules | `src/domain/pricing/` (never in the phone; money shapes `{minor,currency}`) | n/a | R | SIM | `src/domain/pricing/*` |
| Spend caps (model spend alerts) | `svc/spend_caps.ts`, `spend_cap_alerts.ts` | spend | R | SIM | not exposed on any page today; gap |

## 7. More > Stock (resale desk)

| Feature | Where | Reads / writes | R/A | Maturity | Phone fn |
|---|---|---|---|---|---|
| Desk at a glance (holds, offers, margins) | `/resale`, `?currency=` | stock, requests | R | SIM | `resaleDesk`, `requestsWaiting` (`svc/resale/desk.ts`); tool `resale_desk` |
| Stock list / item detail | `/resale/stock`, `/resale/stock/:id`; tool `resale_find` | stock | R | SIM | `listStock`, `stockRecord` (`svc/resale/stock.ts`) |
| Stock from photos: add photo, describe, confirm, adopt product, change, facts, discard | `POST /resale/photo`, `/resale/intake|describe|confirm|adopt|change|facts|discard`; tools `stock_intake`, `stock_describe`, `stock_confirm`, `stock_change`, `stock_photos` | stock, photos | A | SIM (photo describer never run for real) | `proposeItem`, `addPhoto`, `addPhotoFromInbox`, `describeItem`, `discardProposal`, `photoBytes` (`resale/intake.ts`); `confirmItem`, `adoptProduct`, `changeStock` |
| Listings: draft, approve, mark published, withdraw, export text, stale | `/resale/listing-draft`; tool `listing_draft`, `listing_step` | listings | R+A | SIM (cannot post anywhere) | `draftListing`, `approveListing`, `recordPublished`, `withdrawListing`, `exportListing`, `itemListings`, `staleListings`, `listingChannels` |
| Buyer inquiries, agreements, close conversation | `/resale/inquiry|agreement|conversation-close`; tools `inquiry_record`, `agreement_propose` | conversations | A | SIM | `recordInquiry`, `proposeAgreement`, `closeConversation` |
| Offers / holds on items: approve, reject, cancel, release lapsed, handover booking | `/resale/request-*`, `release-lapsed`, `handover`; tools `request_step`, `handover_book` | requests | A | SIM (no timer for lapsed holds) | `lockRequest`, `heldFor`, `decideRequest`, `cancelRequest`, `releaseLapsed`, `bookHandover`, `openRequests` |
| Buying: leads, facts, judge by limits, decline, record purchase | `/resale/buying`, `/resale/buy-lead|buy-facts|buy-judge|buy-decline|purchase`; tools `buy_lead`, `buy_lead_step`, `purchase_record` | buy_leads | R+A | SIM | `addBuyLead`, `updateBuyLead`, `judgeBuyLead`, `declineBuyLead`, `recordPurchase`, `listBuyLeads`, `judgementsOf` |
| Buying limits: draft, activate, turn off | `/resale/limits-draft|limits-activate|limits-off`; tool `buying_limits` | buy limits | A | SIM | `draftLimits`, `activateLimits`, `activeLimits`, `limitsFacts`, `limitLines`, `listLimits` |
| Stock movement | `svc/resale/movement.ts` | stock | A | SIM | `move` |
| Products callers are quoted from; product offers | `/products`, `/offers` | products | R | SIM | `listProductRows`, `listOffers` |
| Website product page, sale and return records | site `/products` | products | R | SIM | `src/http/site/app.ts` |

## 8. More > Automations (follow-up engine)

Engine: `src/services/follow_ups/`, `src/domain/automations/`; every function ships **off**, behind the owner's switch, into a **simulated** outbox; clock runs each minute (`pnpm clock`). Runnable triggers (26) in `src/domain/automations/run/runnable.ts`; the on-the-call ones (14, 6, 21, 30, 16 call side, 19, 17 call side, 10 screen) are not engine-run.

| # | Plain name (from BUILDS and plan) | Registry status | Runs as |
|---|---|---|---|
| 1 | Missed-call text-back | not_built (code exists: `missed_call`) | engine, SIM |
| 2 | Appointment reminders (before visit) | not_built (code exists) | engine, SIM |
| 3 | Review request after a finished job | not_built (code exists) | engine, SIM |
| 4 | New lead not booked or reached: follow-up | not_built (code exists) | engine, SIM |
| 5 | Reactivation of past customers | not_built (code exists) | campaign, owner approves audience |
| 6 | Receptionist answering after hours | partly_built | on the call (public receptionist) |
| 7 | Seasonal outreach (pre-season) | not_built (code exists) | campaign |
| 8 | Estimate follow-up at day 2, 5, 10 | not_built (code exists) | engine |
| 9 | Review automation (same build as 3, 20, 28) | not_built | engine |
| 10 | Emergency routing, owner alert, transfer | partly_built | on the call; `owner_alert` trigger |
| 11 | Cold lead / lapsed buyer re-engagement (30, 60, 90 days) | not_built (code exists) | campaign |
| 12 | Product hold: not gone ahead / about to lapse | not_built (code exists) | engine |
| 13 | Reminders for other appointment types | not_built (code exists) | engine |
| 14 | Cancellation save (move before cancel, owner alerted) | partly_built | on the call + owner task |
| 15 | Referral request after a job (needs referral_reward policy) | not_built (code exists) | engine, tier 4 |
| 16 | First reply to every inquiry | partly_built | `first_reply_written`; no proof scenario (FL-79) |
| 17 | Consultation / estimate visit booking | partly_built | on the call and site |
| 18 | Proactive job status updates | not_built (code exists: `job_event_sendable`) | engine |
| 19 | Intake and qualification on the call | partly_built | on the call |
| 20 | Review request (same build as 3) | not_built | engine |
| 21 | Receptionist for after-hours booking | partly_built | on the call |
| 22 | Post-job check-in, warranty check, second phase, yearly maintenance | not_built (code exists) | engine |
| 23 | Job anniversary; repeat-customer offer (needs policy) | not_built (code exists) | campaign |
| 24 | No-show follow-up and rebooking | not_built (code exists: `no_show_rebook`) | engine |
| 25 | New service announcement to past customers | not_built (code exists) | campaign |
| 26 | Missed-call text with booking link | not_built; no proof scenario (FL-79) | engine |
| 27 | Product quote follow-up (day 2, 5, 10) | not_built (code exists) | engine |
| 28 | Job completion review request (same build as 3) | not_built | engine |
| 29 | Pre-season outreach (same build as 7) | not_built | campaign |
| 30 | Receptionist for on-site workers | partly_built | on the call |
| extra | Invoice reminders (`invoice_due`), outside the 30 | built SIM | engine; own switch |

| Feature | Where | Reads / writes | R/A | Maturity | Phone fn |
|---|---|---|---|---|---|
| List all 30 with on/off, last run | `/functions`; tool `show_functions` | registry + switches | R | SIM | `functionsBoard` (`svc/follow_ups/board.ts`), `AUTOMATION_FUNCTIONS`, `BUILDS`, `EXTRA_ITEMS` |
| Switch a function on/off | `POST /functions/:number/switch`; tool `switch_function`; owner server switches `src/owner/switches.ts` | automation_switches | A | SIM | `setSwitch`, `setExtraSwitch` (`owner_switches.ts`); `ownerSwitchProblems`; `engine/switches.ts` |
| Try (simulate) a function against sample data | `POST /functions/:number/simulate`; tool `try_function`; `ui:preview` | scenarios, simulated outbox | A | SIM | `simulateFunction` (`board.ts`), `svc/follow_ups/preview.ts`, `dry_run.ts`, `scenarios.ts` |
| Run now / due-control (test drive) | `POST /follow-ups/run`; `pnpm clock`; `/advance`, `/run` in `src/http/phone/due_app.ts` | queue | A | SIM | `createDueControl` (`due_control.ts`), `clock_loop.ts`, `run.ts` |
| Settings per function (quiet hours, caps, wording, templates) | `POST /follow-ups/setting`, `template-draft`, `template-approve`; tools `list_follow_up_settings`, `set_follow_up_setting`, `list_wordings`, `draft_wording`, `use_wording` | settings, templates | R+A | SIM | `setSetting`, `createTemplateDraft`, `approveTemplate`; `run/settings.ts`, `run/templates.ts`; `templateById` |
| Campaigns: announcement, prepare run, approve, cancel | `/follow-ups/announcement|run-prepare|run-cancel`; tools `add_announcement`, `prepare_campaign`, `start_campaign`, `cancel_campaign`, `list_campaigns` | campaign runs | A | SIM | `addAnnouncement`, `prepareCampaignRun`, `approveCampaignRun`, `cancelCampaignRun` |
| Offer policies (referral reward, repeat customer) | `/follow-ups/offer-draft|offer-activate`; tools `draft_offer_policy`, `list_offer_policies`, `use_offer_policy` | offer policies | R+A | SIM | `createOfferPolicy`, `activateOfferPolicy` |
| Consent and opt-outs per contact | `/follow-ups/consent`, tools `show_consent`; stop confirmation | consent | R+A | SIM | `recordConsent`, `revokeConsent`, `consoleOptOut`, `recordOptIn`, `clearUncertainStop`; `show_consent`; `svc/text_opt_out.ts` |
| Complaints open/close; contact event; timezone for a contact | `/follow-ups/complaint-open|complaint-close|contact-event|timezone` | complaints, contacts | A | SIM | `openComplaint`, `closeComplaint`, `recordContactEvent`, `setContactTimezone` |
| Sequence history | tool `show_history`; `/follow-ups/:id` | outbox | R | SIM | `assistantHistory` (`business_reads.ts`), `getOutboxMessage` |
| Negotiation policy (off unless owner-approved version active) | `pnpm policy:activate|deactivate|show`; tools `show_negotiation`, `use_negotiation_policy`, `turn_off_negotiation` | negotiation_policies | R+A | SIM | `previewNegotiationPolicy`, `saveDraftNegotiationPolicy`, `deactivateNegotiationPolicy`, `listNegotiationPolicies` (`negotiation_policy_admin.ts`). **Activate with a file: computer only** (`--by`, `--confirm`); phone can show and turn off |

## 9. More > Settings

| Feature | Where | Reads / writes | R/A | Maturity | Phone fn |
|---|---|---|---|---|---|
| Settings and More menus (everything you can set up) | `/settings`, `/more` (`view_more.ts`, `places.ts`) | n/a | R | SIM | `places.ts` is the navigation source |
| Business facts the receptionist may state | tools `show_business_facts`, `propose_fact`; `pnpm onboard` | `config/business/` | R+A | SIM | `proposeFact`, `confirmFact`, `declineFact`; `src/config/business_file.ts` (`previewFacts`, `readBusinessFile`) |
| Onboarding interview (guided questions, exact value shown, "yes" saves) | `pnpm onboard`, tool `next_business_question`; `src/domain/onboarding/interview.ts` | `config/business/` | A | SIM. **Computer only** the file write (restart needed, `RESTART_NOTE`); phone can run the Q&A through Ask | `INTERVIEW`, `parseAnswer`, `parseHours`; `nextBusinessQuestion` tool |
| Carrier and messaging settings (SMS, WhatsApp, email channels, sender, delivery floor) | `pnpm carrier`, `pnpm deliver` (`src/cli/carrier_settings.ts`, `src/config/carrier_env.ts`); `docs/runbooks/carrier.md` | env, deliveries | R (state), A on computer | SIM, never a real send. **Computer only**: accounts, keys, numbers, DNS are Bobby's (invariant 8) | `channelsOf`, `deliverySettings`, `floorOf`; `svc/delivery/*`; phone shows `/me.drivers` only |
| Delivery status of messages | `view_delivery.ts`; `/follow-ups` | deliveries | R | SIM | `listDeliveries`, `svc/delivery/status.ts` |
| Calendar subscription / booking link | `pnpm calendar:link` | tokens | R (show) | SIM | `showCalendarLink`; create/revoke **computer only** |
| Login for the record pages | `pnpm admin:set-login` | login store | A | **Computer only** (invariant 12, only Bobby) | `src/http/admin/login_store.ts` |
| Phone pairing | `pnpm phone:pair|devices|unpair` (contract; not yet in package.json) | device tokens | A | **Computer only** (invariant 12) | not built |
| Data retention / erase | `pnpm retention:purge` | all | A | SIM. **Computer only** (destructive, retention role) | `svc/retention*.ts` |
| Model spend caps and alerts | `svc/spend_caps.ts`, `spend_cap_alerts.ts` | spend | R | SIM | gap in all UIs |
| Readiness / preflight | `pnpm preflight`; `/readyz` | env, db | R | SIM | `src/cli/preflight*.ts`, `svc/preflight/`, `checkDatabase` |
| Computer-control rules (what it may do on the computer) | `/desk`; `src/domain/computer_use/{policy,mac_policy,act_judge}.ts`; `pnpm mac:build` | desk state | R+A | SIM; Mac driver never run live. **Build: computer only** | `ComputerDesk.view()`, `.kill()` |

## 10. Computer only (setup, dangerous, or secret-bearing)

| Command | Why computer only |
|---|---|
| `pnpm admin:set-login`, `pnpm phone:pair` | credentials: only Bobby (invariant 12) |
| `pnpm db:setup`, `db:migrate`, `db:grant-runtime`, `seed`, `retention:purge`, `contact:delete` | database owner role, destructive |
| `pnpm carrier`, `deliver`, `clock`, `brain`, `phone` (test phone), `site`, `admin`, `owner:server`, `testdrive`, `ui:preview` | start processes; carrier accounts, numbers, public address are Bobby's |
| `pnpm policy:activate` (file + `--by`) | money authority; file based |
| `pnpm eval:live`, `eval:callers`, `voice:loop`, `sim`, `sim:all`, `spool:replay`, `preflight`, `mac:build`, `check`, `ci:local`, `secrets`, `test:pg` | developer and verification |
| Real calls, real messages, deploy, DNS, paid accounts | invariant 8 |

---

## Counts (feature rows) per tab

Today 12, Inbox 9, Approve 9, Ask 8, Jobs 10, Money 9, Stock 11, Automations 31 table rows + 11 feature rows (30 functions + extra), Settings 12, Computer-only 6 groups.

## Gap list: Gandalf features with no route in `docs/mobile/api-contract.md` v1

Contract has only: pair, me, today, inbox (list+thread), approvals (list+answer), ask (post, get, stop), jobs (list+get, read only), money (read only), stock (list only), automations (list + switch), events, stop-everything. Missing:

1. Calls: call list/detail/transcript, urgent acknowledge, contacts list/detail, leads, appointments (list, book, move, cancel, no-show), tasks (list, create, complete), unanswered questions, owner alerts list/ack.
2. Inbox writes: reply/draft a message, edit/release/drop an outgoing message (only `approve/decline` exist), outbox/delivery status list.
3. Approvals: no payload-edit (`message/change`), no campaign approve/cancel distinct semantics, no computer-use approve/deny per request id (only a global kill), no offer-send approve.
4. Ask: no answer-a-question route (`ask_owner`), no voice (`/api/hear`, `/api/speak`), no conversation list, no task-approve inside Ask.
5. Jobs: create job, events, next-phase date, complete/cancel; estimates (list, detail, draft, revise, step, send); change orders (all); job photos (list, upload, describe, remove); suppliers and purchase requests and deliveries; leads/estimate booking links.
6. Money: invoice detail/draft/issue/void/dispute, record/reverse payment, invoice reminders, price book (list, search, edit, import), resale sales and returns.
7. Stock: item detail, intake from photo, confirm/adopt/change, listings, buyer inquiries and agreements, holds/requests approve/reject/release, buying leads and limits, purchase, sale, return, desk summary, products/offers.
8. Automations: simulate/try a function, run now, per-function settings and templates, campaigns, offer policies, consent and opt-outs, complaints, negotiation policy show/off, sequence history.
9. Settings: business facts and fact proposals confirm/drop, onboarding Q&A, carrier/delivery state, calendar link show, readiness/clock heartbeat, spend caps, practice calls.
10. Server not built: `pnpm phone:api|pair|devices|unpair` do not exist in package.json; no `mobile/` tree; `GET /today` and `/inbox` need new read services (a unified "needs you" and a per-contact thread join across calls, outbox and inbound messages that no single existing function provides).

Not gaps (computer only by design): login/pairing creation, migrations, carrier accounts and keys, retention purge, contact erase, negotiation activation by file, business-file write, Mac driver build.
