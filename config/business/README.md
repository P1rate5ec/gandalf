# Business configuration

`business.yaml` is the only place business facts enter the receptionist. It ships
empty on purpose: every fact is **unknown** until the owner approves it, and the
receptionist says someone will follow up rather than guess. Validation lives in
`src/config/business.ts`; unknown keys, bad times, negative cents and bad
timezones are rejected with the offending path.

Fill in a section only with an answer the client has given, and record who
approved it. Question IDs are in `docs/decisions/open_questions.md`.

| Section | What it controls | Question IDs |
|---|---|---|
| `business` (`name`, `spoken_name`) | Name said in the greeting | Q-01 |
| `locale` (`default_country`, `timezone`, `currency`, `languages`) | Phone number parsing, time zone for speaking times, money currency, languages | Q-04, Q-05, Q-18 |
| `disclosure` | AI disclosure wording and version, recording on/off and notice text | Q-18, Q-19, Q-20 |
| `topics` (`services`, `service_area`, `hours`, `emergency_policy`, `estimate_process`, `payment_methods`, `delivery`, `returns`, `warranty`, ...) | Approved free-form answers, each `{answer, approved_by?, approved_on?}`. A missing topic is unknown | Q-02, Q-03, Q-04, Q-06, Q-07, Q-09, Q-11, Q-17, Q-23 |
| `hours` (`weekly`, `closed_dates`) | Structured business hours. With `locale.timezone`, code computes open, closed or unknown for every call: closed means no transfer (except a call marked urgent) and a visit, callback or message instead; unknown hours are said to be unknown | Q-04 |
| `scheduling` | Self-service booking: `enabled`, `resource_id`, `weekly` windows, `slot_minutes`, `buffer_minutes`, `min_lead_minutes`, `max_days_ahead`, `closed_dates`, `self_service_changes`, `types`. `types` is optional: any of `estimate_visit`, `owner_call`, `pickup_slot`, `delivery_slot`, each `{minutes, mode}` with `minutes` 1 to 1440 and `mode` `act` (the receptionist books it after the read-back) or `draft` (it asks the team for the chosen time and books nothing). Every type shares the one calendar and the `weekly` windows; a window shorter than a type is not used for it. With no types, one plain appointment of `slot_minutes` is booked, as before. When `enabled: true`, `locale.timezone` and at least one `weekly` window are required | Q-04, Q-07, Q-08, Q-15 |
| `handoff` (`transfer_target_e164`, `voicemail_enabled`) | Who takes transferred calls | Q-12 |
| `emergency` (`script_text`, `notify_task`) | Spoken emergency script (conservative default) and the urgent task | Q-06 |
| `pricing` (`tax.mode`, `tax.rate_bps`, `fees`, `quote_confirmation_line`) | Tax treatment and named fees, in integer minor units. Each fee is `{id, label, amount_cents, applies_to, currency}`: `amount_cents` is a whole number from 0 to 2147483647 (the money limit), `applies_to` is `order` or `unit`, `currency` is an ISO 4217 code and is required. Every fee must be in `locale.currency` when that is set, otherwise in the first fee's currency; a fee in another currency than the product is never added to a quote. `tax.mode: added` requires `tax.rate_bps` (0 to 10000). Each of those is refused when the file loads, naming the path (D-026, 2026-11-14); `quote_confirmation_line` (default "Prices are confirmed in writing.", 1 to 200 characters) is spoken by code after every quote | Q-09, Q-11, Q-17 |
| `limits` | Engineering defaults, no client question: `max_call_minutes` 15, `max_turns` 80, `silence_reprompts` 2, `low_confidence_threshold` 0.6, `pending_action_ttl_seconds` 180, `max_model_calls_per_call` 120, `max_tool_calls_per_call` 200, `max_calls_per_number_per_day` 20 (calls from one stored caller number in the 24 hours before a call), `max_calls_per_day` 500 (calls from all numbers in the same window; simulated calls, marked `is_simulated`, are not counted). A call over either daily cap gets code-spoken lines and no model. Added in wave 2: `unclear_replies_before_keypad` 2 (unclear replies to one read-back before the caller is asked to use the keypad; the judge's "unclear" and the allow-list's hedged replies both count) and `unheard_prompts_before_close` 2 (code prompts for one pending read-back, in a row, that the transport never reported heard; at this many the read-back is closed and settled as at a call end, and the call carries on) | none (engineering defaults) |
| `voice` (`acknowledgements`, `acknowledgement_delay_ms`) | Short approved lines code says while a tool's answer is being prepared ("One moment."): at most 8, words only, at most one a turn and never the same one twice in a row; none by default. The delay is the silence before one is said, 0 to 5000 ms, default 0 (at once) | none (wording the owner approves) |
| `retention` (`transcript_days`, `audio_days`, `record_days`) | `transcript_days` (default 90): transcript turns and call data (summaries, tool invocations, pending actions) are blanked for calls that started this long ago, and imported outage-spool records are removed when their `recorded_at` is this old; spool records never imported are kept. `record_days` (default 730): leads, tasks and product requests age from their last update, messages from creation, appointments from their end time, and a call's number from the call's start; a closed record older than this is blanked unless it belongs to a kept contact. A contact with no call from their number, appointment or record change within this period, and no open work at all (any open work keeps a contact, however old), is erased. Open work, and every row of a kept contact, are kept. `audio_days` (default 30): validated but read by no code today (audio recording is off). Both `transcript_days` and `record_days` are **placeholders until Q-19 is answered**. They take effect only when someone runs `pnpm retention:purge`; nothing runs it automatically | Q-19, Q-23 |
| `website` (`address`, `tagline`, `services`, `areas`, `contact`, `booking_link_days`, `calendar_details`) | The public website (`pnpm site`). `address` is the site's https origin: without it no message carries a booking link. `services` are `{name, summary?}`; `areas` are place names; `contact` is the public `phone_e164`, `email` and `address` (never the transfer number). `booking_link_days` (default 7) is how long a booking link in a message works. `calendar_details` is `first_name_and_area` (default) or `full`: what the owner's calendar feed says about a visit. Anything left out is not shown | Q-01 to Q-05, Q-40 |
| `messaging` (`enabled`) | Confirmation texts or emails; stays off until a provider and consent wording are approved | Q-21, Q-22 |

Notes:

- Times are 24-hour `HH:MM`; `day` is 0 (Sunday) to 6 (Saturday); dates are `YYYY-MM-DD`.
- Money is integer minor units (`amount_cents`), never above 2147483647; a fee names its own `currency`
  (and must match `locale.currency` when that is set).
- Product prices and stock live in the database catalog, not here (Q-10).
- Questions Q-13 to Q-16 (carrier, number porting, calendar, accounts) are not
  configuration; they are operational decisions for Bobby and the client.
