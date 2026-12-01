# REG-C1: automation registry audit, lane/w1-int2 at 3e356de (2026-11-29)

Auditor: coder-gandalf (Claude Opus), read only. `git status` in int2 clean before and after.

## 0. Headline

- **The registry has 22 entries marked `not_built`, not 19.** Count from `AUTOMATION_FUNCTIONS` at 3e356de:
  `{"not_built":22,"partly_built":8}`; the extra item `invoice_reminders` is `partly_built`. All 22 are covered below.
- **Every one of the 22 has a candidate builder and passing simulation tests today.** `src/domain/automations/run/runnable.ts`
  lists all their triggers in `RUNNABLE_TRIGGERS` ("a candidate builder exists in src/services/follow_ups/"). The registry text
  ("Nothing built; it waits for the job record ...") predates the follow-up engine (K2 / phase 4) and the job record (migration 0008).
- By the schema's own words (`schema.ts`: "built: the function's logic exists in code and a simulation proves it"):
  **20 would be `built`** (2, 3, 4, 5, 7, 8, 9, 11, 12, 13, 15, 18, 20, 22, 23, 24, 25, 27, 28, 29) and **2 would be
  `partly_built`** (1, 26: a truly unanswered call never reaches the system).
- **Blocker for any `built`:** registry.test.ts "calls nothing built that still has a missing database field". Every outbound entry
  inherits three `missing` db needs from `OUTBOUND_BASE` in `src/domain/automations/needs.ts` (`outbound_messages.automation_build`,
  `.provider_message_id`, `.delivered_at`). The engine records all three elsewhere (section 1). So the next card must first re-point
  `OUTBOUND_BASE` (a change in `needs.ts`, not only `registry.ts`), or no entry can become `built`.
- Also stale: **6 entries already `partly_built` or the extra item** (10, 14, 16, 17, 21, `invoice_reminders`): notes, `code`
  or `needs` no longer match (section 4).

Evidence run here (read only, no file written):
- `npx vitest run tests/unit/automations/registry.test.ts`: 1 file, 48 passed.
- `npx vitest run tests/integration/follow_ups/functions_30.test.ts tests/integration/follow_ups/visits.test.ts
  tests/integration/follow_ups/quotes.test.ts tests/integration/follow_ups/relationship.test.ts
  tests/integration/follow_ups/campaigns.test.ts tests/integration/follow_ups/resale_reviews.test.ts
  tests/integration/follow_ups/booking_links.test.ts tests/unit/automations/engine/all_30.test.ts
  tests/unit/automations/run/run_domain.test.ts`: 9 files, 116 passed, 0 failed.
- `functions_30.test.ts` "each of the 30 functions, seeded, at a fixed clock" > "function %i": each outbound function, alone in its
  seeded world (`playScenario`), makes exactly one SIMULATED outbox row with its own trigger id. That is the simulation the schema asks
  for. The registry's `proofs` (e2e fixtures `tests/e2e/fixtures/auto_*.yaml`) do not exist for any entry (`exists: false`, correctly);
  they stay as they are.

## 1. Shared needs: what the engine uses instead (applies to every outbound entry)

| Need today (`needs.ts`) | State today | Present now as | Proposed change |
|---|---|---|---|
| outbound message, which function sent it: `outbound_messages.automation_build` | missing db | `follow_up_queue.function_number` and `follow_up_queue.switch_key` (also `follow_up_outbox.trigger_id`) | `inDb("follow-up queue", "which function sent it", "follow_up_queue.function_number")` |
| provider message id: `outbound_messages.provider_message_id` | missing db | `carrier_deliveries.provider_message_id` (migration 0016) | `inDb("delivery", "provider message id", "carrier_deliveries.provider_message_id")` |
| delivery receipt or bounce: `outbound_messages.delivered_at` | missing db | `carrier_deliveries.state` (check constraint: sending, retry, sent, delivered, undelivered, failed, unknown, blocked); simulated: `follow_up_outbox.delivered_at`; owner-recorded bounce: `follow_up_owner_events.kind` 'invalid_number_or_bounce' | `inDb("delivery", "delivery receipt or bounce", "carrier_deliveries.state")` |
| `outbound_messages.idempotency_key`, `.status` | exists | the engine's own: `follow_up_queue.idempotency_key`, `follow_up_queue.state` | optional: re-point to `follow_up_queue.*` (today's are true but name the drafts table, not the engine's) |
| the function's switch: `switchNeed(key)` = missing config `automations.fNN_*.enabled` | missing config | db table `follow_up_switches` (`switch_key`, `enabled`) | `inDb("owner setting", "this function's switch", "follow_up_switches.enabled")`; keep the key in the note. Not a blocker (source config, not db) |

Owner settings the engine reads live in db `follow_up_settings` (one row per key; schema `SETTING_SCHEMAS` in
`src/domain/automations/run/settings.ts`). The registry's config "missing" needs map onto them as `inDb(..., "follow_up_settings.key",
"<key>")`. `follow_up_settings.key` has no enum labels, so a `value` passes the test.

## 2. The 22 `not_built` entries

Shared engine code for all of them (candidates for `code`): `src/services/follow_ups/run.ts`, `src/services/follow_ups/assemble.ts`,
`src/domain/automations/run/runnable.ts`, `src/domain/automations/engine/` (directory). Each row adds its own builder.

| # | Name | Builder and other code | Passing tests (besides functions_30 "function N" and all_30.test.ts) | Status by the schema, why | Needs now present | Needs still missing |
|---|---|---|---|---|---|---|
| 1 | Missed call text-back | `src/services/follow_ups/builders_calls.ts` (trigger `missed_call`, on `calls.end_reason` 'caller_hangup' with no outcome) | visits.test.ts "1 and 26: missed call" (4 tests) | **partly_built**: a call that hangs up on the receptionist is texted; a call nobody answered never reaches the system | the three shared db needs (section 1); switch | `calls.end_reason` 'not_answered' (labels today: caller_hangup, assistant_hangup, transferred, voicemail, limit_reached, provider_failure, internal_failure). Keep missing |
| 26 | Missed call text-back with booking link | as 1, plus the `booking_link` setting; code already lists `builders_calls.ts`, `routes_booking.ts`, `booking_links.ts` | visits.test.ts "26's booking link is in the text ..."; booking_links.test.ts "26: the site's own link ...", "26: no site: the owner's own setting; neither: nothing goes" | **partly_built**: as 1 (it shares 1's trigger) | `scheduling.appointment_types` is now config `scheduling.types` (`inConfig(..., "scheduling.types")`); `follow_up_settings.key` 'booking_link'; shared db needs | as 1: `calls.end_reason` 'not_answered' (via its shared trigger; its own needs list does not name it today) |
| 2 | Appointment reminder + no-show rebook | `builders_visits.ts` (`reminder_before_visit`, `no_show_rebook`); `owner_jobs.ts` `markNoShow` (admin action "no-show", `follow_up_actions.ts:191`) | visits.test.ts "2 and 13: reminders" (2 reminds once per offset ...; a visit cancelled, moved or begun ...), "24 (and 2): no-show rebooking" | **built** | `reminders.offsets` = `follow_up_settings.key` 'reminder_offsets_minutes'; the no-show mark (owner action); shared db needs | none of db |
| 13 | Class booking reminders | `builders_visits.ts` (`reminder_other_appointment_types`) | visits.test.ts "13 reminds of the other kinds of visit ...", "13 reads the kind the booking wrote in front of the purpose, for a configured kind only", "13 says nothing for a kind with no offset set" | **built**. Caveat for the lead: an appointment's type is read from the front of `appointments.purpose` (no type column) | `scheduling.appointment_types` = config `scheduling.types`; `reminders.offsets` = 'reminder_offsets_minutes'; shared db needs | none of db |
| 24 | No-show follow-up and rebooking | `builders_visits.ts` (`no_show_rebook`), `owner_jobs.ts` `markNoShow` | visits.test.ts "one message after the wait, for 2 and 24 together", "not once they have booked again or called", "a visit that has not come yet cannot be marked a no-show" | **built** | event "owner tool mark_no_show (phase 3)" = `markNoShow` + admin "no-show"; 'no_show_wait_minutes'; shared db needs | none |
| 22 | Rebooking reminder (4-6 weeks after last visit) | `builders_jobs.ts` (`check_in_after_completion`, `warranty_check`, `second_phase_mentioned`, `yearly_maintenance`); `owner_jobs.ts` `markJobComplete`, `setNextPhaseDate` | relationship.test.ts "22: check-in, warranty, second phase, maintenance" (3 tests) | **built** | `services`, `services_maintenance` = 'services' (with warranty_days, warranty_notice_days, maintenance_days), 'check_in_days'; `jobs.next_phase_follow_up_at`; shared db needs | none |
| 4 | New patient lead follow-up | `builders_visits.ts` (`new_lead_not_reached`), `sequence_tasks.ts` (the owner task after) | visits.test.ts "4: a new lead not reached" (2 tests) | **built** | `lead_follow_up.max_sends` = 'lead_follow_up_max_sends' (also 'lead_wait_minutes', 'lead_second_wait_minutes'); shared db needs | none |
| 8 | Estimate follow-up at day 2, 5, 10 | `builders_quotes.ts` (`estimate_day_2_5_10`), `sequence_tasks.ts`; `owner_jobs.ts` `recordEstimateSent` (writes `follow_up_owner_events`) | quotes.test.ts "8 sends on each day mark and then tells the owner ...", "8 stops at a reply ...", "8: a lead nobody recorded an estimate for is never followed up" | **built** | event "record_quote_sent (phase 3)" = `recordEstimateSent`; 'estimate_days' (default 2, 5, 10); shared db needs | none |
| 27 | Quote follow-up sequence | `builders_quotes.ts` (`product_quote_day_2_5_10`), `owner_jobs.ts` `recordProductQuoteSent` | quotes.test.ts "27 does the same for a product quote ..."; resale_reviews.test.ts "27 stops for a quote whose sale was recorded" | **built** | 'product_quote_days'; shared db needs | none |
| 12 | Free trial to paid member follow-up | `builders_quotes.ts` (`hold_not_gone_ahead`, `hold_about_to_lapse`); `owner_jobs.ts` `setHoldEnd` (table `product_holds.expires_at`); code already lists `request_product_hold.ts` | quotes.test.ts "12: holds" > "a hold with no end is asked about once after the wait; one with an end before it lapses" | **built**. The status note "a hold has no end date" is now false | `product_holds.expires_at`; 'hold_wait_minutes', 'hold_notice_minutes'; shared db needs | none |
| 3 | Post-visit review request | `builders_reviews.ts` (`review_after_completion`), job complete via `owner_jobs.ts` `markJobComplete` | runner.test.ts (the runner on 3's review request); resale_reviews.test.ts "one review request per sale to a known buyer ..." | **built** (shared trigger with 9, 20, 28) | `reviews.link` = 'review_link' (+ 'review_wait_minutes'); the job record (`JOB_RECORD`, already exists); shared db needs | none |
| 9 | Google review automation | as 3 | as 3 | **built** (same trigger; the link is any https address the owner sets, not Google-specific) | as 3 | none |
| 20 | Post-case review request | as 3 | as 3 | **built** | as 3 | none |
| 28 | Job completion review request | as 3 | as 3; all_30.test.ts "stops on an open complaint exactly the triggers the registry says stop on it" | **built** | as 3; `complaints.status` already exists | none |
| 15 | Referral request automation | `builders_offers.ts` (`referral_after_job`, offer policy 'referral_reward'), `owner_offers.ts` | relationship.test.ts "15: a referral request, from an approved policy, approved one by one" (4 tests) | **built** | `offer_policies` (kind, version, status, amount_minor, currency); shared db needs | none |
| 5 | Reactivation (6+ months) | `audiences.ts` and `builders.ts` (`past_customer_inactive`), `builders_campaigns.ts`, `owner_campaigns.ts` (run prepared and approved) | campaigns.test.ts "5: past customers gone quiet" | **built** | 'reactivation_days' (default 183); `campaign_runs`, `campaign_run_members`; marketing consent already `exists`; shared db needs | none |
| 11 | Inactive member re-engagement (30, 60, 90) | as 5 (`cold_lead_30_60_90`, `lapsed_buyer`) | campaigns.test.ts "11: cold leads and lapsed buyers" (2 tests) | **built** | 'cold_lead_days' (default 30, 60, 90), 'lapsed_buyer_days'; shared db needs | none |
| 7 | Seasonal reactivation | as 5 (`pre_season`) | campaigns.test.ts "7 and 29: before a season" | **built** | `services`, `campaigns.seasons` = 'services', 'seasons' (send_month, send_day); shared db needs | none |
| 29 | Pre-season outreach | as 7 | as 7 ("once for 7 and 29 together") | **built** | as 7 | none |
| 25 | New service announcement | as 5 (`announcement_run`); `owner_campaigns.ts` `addAnnouncement`, `prepareCampaignRun`; approval on `/approvals` (F-04) | campaigns.test.ts "25: an announcement" (3 tests); campaign_shown.test.ts | **built** | `campaign_runs` (and the announcement table); shared db needs | none |
| 23 | Birthday and loyalty offers | `audiences.ts`/`builders.ts` (`job_anniversary`), `builders_offers.ts` (`repeat_customer_offer`, policy 'repeat_customer') | campaigns.test.ts "23: the job's anniversary"; relationship.test.ts "23: the repeat-customer offer" (2 tests) | **built** | 'repeat_customer_min_jobs', 'repeat_offer_window_days'; `offer_policies`; shared db needs | none |
| 18 | Case status update automation | `builders_calls.ts` (`job_event_sendable`); `owner_jobs.ts` `addJobEvent` (table `job_events`) | quotes.test.ts "18: job updates" ("one message per event of a kind the owner allows ...", "a closed job takes no event") | **built** | `job_updates.sendable_kinds` = 'sendable_job_events' (arrival, milestone, delay); `job_events.kind`; shared db needs | none |

Proposed `code` per entry (paths verified to exist at 3e356de; all under `src/services/follow_ups/` unless said):
- 1: `builders_calls.ts` (keep the two messaging adapter paths only if the lead wants them; they are not the function's logic).
- 26: as listed today (already includes `builders_calls.ts`).
- 2: `builders_visits.ts`, `owner_jobs.ts`. 13: `builders_visits.ts`. 24: `builders_visits.ts`, `owner_jobs.ts`. 4: `builders_visits.ts`, `sequence_tasks.ts`.
- 22: `builders_jobs.ts`, `owner_jobs.ts`.
- 8: `builders_quotes.ts`, `sequence_tasks.ts`, `owner_jobs.ts`. 27: `builders_quotes.ts`, `sequence_tasks.ts`, `owner_jobs.ts`.
- 12: `builders_quotes.ts`, `owner_jobs.ts`, plus the existing `src/tools/public/request_product_hold.ts`.
- 3, 9, 20, 28: `builders_reviews.ts`, `owner_jobs.ts`.
- 15: `builders_offers.ts`, `owner_offers.ts`. 23: `audiences.ts`, `builders.ts`, `builders_offers.ts`, `owner_offers.ts`, `owner_campaigns.ts`.
- 5, 11, 7, 29, 25: `audiences.ts`, `builders.ts`, `builders_campaigns.ts`, `owner_campaigns.ts`.
- 18: `builders_calls.ts`, `owner_jobs.ts`.
- Optionally on each: `run.ts`, `src/domain/automations/run/runnable.ts`.

Proposed `status_note` wording rule (claim the layer): "Built and tested in simulation only (PGlite, fakes): <what>. Nothing is sent;
no real carrier, receipt or reply."

## 3. Entries that should stay as they are

- 6, 30 (`partly_built`): no voice transport; `calls.forward_reason` still missing; their triggers are inbound (`NOT_RUNNABLE`). No change found.
- 19 (`partly_built`): `leads.customer_type`, `leads.job_size` still missing (and pinned by a test). No change found.

## 4. Entries already `partly_built` (and the extra item) whose code or notes no longer match

| Entry | What no longer matches | Proposed |
|---|---|---|
| 10 Emergency routing | Note says "The owner alert, its retries and escalation do not exist". They exist: trigger `owner_alert` (first in `RUNNABLE_TRIGGERS`), builder in `builders_calls.ts`, delivery in `src/services/delivery/source_alert.ts`; tests quotes.test.ts "10: the owner's emergency alert" (3 tests: at once and repeated until acknowledged; three at most; none with no number set). Missing config `handoff.owner_alert_e164` is now db `follow_up_settings.key` 'owner_alert_addresses' (+ 'owner_alert_interval_minutes'); the worker also reads `OWNER_ALERT_TO` | add `src/services/follow_ups/builders_calls.ts`, `src/services/delivery/source_alert.ts` to `code`; re-point the need; rewrite the note. Status: stay `partly_built` (transfer target and a real line still absent) unless the lead rules the screen and alert together are the function |
| 14 Cancellation save | The follow-up half exists: the owner task in `sequence_tasks.ts` (setting 'cancellation_task_wait_minutes'), test visits.test.ts "14: the follow-up half of a cancellation" > "one owner task for a visit cancelled, not moved and not rebooked; off with its switch". `handoff.owner_alert_e164` as for 10. Also: `runnable.ts` `NOT_RUNNABLE.cancel_request_on_call` names `follow_up_tasks.ts`, which does not exist (the task is in `sequence_tasks.ts`; a source comment, not the registry) | add `src/services/follow_ups/sequence_tasks.ts` to `code`; re-point the alert need; note the stale file name in `runnable.ts` for a later source card. `tasks.change_reason` still missing |
| 16 Instant first reply | Trigger `first_reply_written` is runnable (builder in `builders_calls.ts`); tests quotes.test.ts "16: the first written reply" (2 tests), booking_links.test.ts "16: the first written reply may carry it too". `first_reply.window_minutes` is now 'first_reply_window_minutes'. Inbound texts exist (`inbound_messages`, carrier), so "no text or email channel exists" is out of date for text | add `builders_calls.ts` to `code`; re-point the window need and the shared needs; rewrite the note. `chat_sessions.started_at` still missing; stay `partly_built` |
| 17 Consultation booking | `scheduling.appointment_types` now exists as config `scheduling.types` (appointment types with mode draft or act; read by `src/tools/public/appointment_type.ts`, `src/http/site/facts.ts`) | re-point to `inConfig(..., "scheduling.types")`; add `src/tools/public/appointment_type.ts` to `code`; note "appointment types are K1 wave 3" is out of date |
| 21 After-hours booking | as 17 ("appointment types with draft or act (Q-26)" = `scheduling.types[type].mode`) | as 17 |
| invoice_reminders (extra) | the three shared db needs and the switch, as section 1. Code and note still match | re-point only (follows from `OUTBOUND_BASE`) |

## 5. What the next card would change (summary)

1. `src/domain/automations/needs.ts`: `OUTBOUND_BASE`'s three missing db needs to the engine's columns (section 1); `switchNeed` to
   `follow_up_switches.enabled` (optional). This alone changes every outbound entry and the extra item.
2. `src/domain/automations/registry.ts`: for 2, 3, 4, 5, 7, 8, 9, 11, 12, 13, 15, 18, 20, 22, 23, 24, 25, 27, 28, 29 status `built`,
   `code` as section 2, config needs re-pointed to `follow_up_settings` keys or `scheduling.types`, events to the owner actions,
   `status_note` rewritten. For 1 and 26 status `partly_built` with `code`. For 10, 14, 16, 17, 21 the section 4 corrections.
3. Test-first: registry.test.ts would need new pins (for example, that each `built` entry's trigger is in `RUNNABLE_TRIGGERS` and that
   functions_30 covers it). That is qa's, not mine.

Unsure, for the lead to rule:
- 13 reads the appointment type from the front of `appointments.purpose`; strict reading could keep it `partly_built`.
- 1 and 26: whether a caller who hangs up on the receptionist is "a missed call" for the owner; I kept them `partly_built`.
- 10: `built` or `partly_built` (see section 4).
- "built" here means built and tested in simulation; no entry has a real-carrier proof, and the registry's e2e fixtures are absent for all.
