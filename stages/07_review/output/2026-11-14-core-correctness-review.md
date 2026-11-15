# Core correctness review: domain, database, services, adapters, CLIs

Date: 2026-11-14. Reviewer: an opus agent that wrote none of the code, at `35252fc`. Ten probes
written in the reviewer's own clone; each reproduces its defect. No network call was made (the
model probe replaces `fetch` with an in-process stub).

## Findings

| Id | Severity | Finding |
|---|---|---|
| CORE-1 | Critical | Both model adapters send `temperature`; the provider's current API is documented to refuse it. Every real call would fail. |
| CORE-9 | High | The PostgreSQL pool has no `error` listener and no timeouts: an idle-connection error crashes the process; a hung database blocks a turn without limit. |
| CORE-3 | Medium | Money columns are 32-bit; the offer tool accepts 12 dollar digits. A $25,000,000 offer throws and nothing is recorded. |
| CORE-5 | Medium | Configured fees carry no currency and are added to a product in any currency. |
| CORE-6 | Medium | Lead qualification looks at the current submission only, not the stored lead. |
| CORE-2 | Medium | The adapter never reads `stop_reason`: a refusal or a length cut is treated as a normal finish. |
| CORE-7 | Low | `advanceLead` walks several transitions and writes the last status directly, skipping the qualification check. |
| CORE-8 | Low | The double-booking exclusion constraint ignores `buffer_minutes` under concurrency. |
| CORE-4 | Low | An offer above list price is accepted at the offered price. |
| CORE-10 | Low | The configuration accepts `tax.mode: added` with no rate and a fee whose `applies_to` is any string; every quote then returns `pricing_misconfigured`. |
| CORE-11 | Low | `hours.weekly` is validated and never read. |

### CORE-1 (Critical): sampling parameters the API refuses
- Where: `src/adapters/llm/anthropic.ts:105-107` (0.3, set in `src/receptionist/dialogue_loop.ts:18`);
  `src/adapters/reply_judge/anthropic.ts:145` (0).
- Observed by probe: body keys `max_tokens,messages,model,stream,system,temperature`; the installed
  SDK 1.8.0 sends `anthropic-version: 2026-10-21` (`node_modules/@anthropic-ai/sdk/client.js:979`).
- The SDK's `MessageCreateParamsBase` has no `temperature`, `top_p` or `top_k`. The code compiles
  only because the field is added through a conditional spread that TypeScript does not check.
- API behaviour is from documentation only (not observed; no network call): those parameters
  return HTTP 400 under that API version.
- The gate locks the defect in: `tests/contract/llm/anthropic_contract.test.ts:44,304` asserts the
  field is sent.
- Fix direction: send no sampling parameter from either adapter; type the body as the SDK's own
  params type with no spread; the contract test asserts the field is absent.

### CORE-9 (High): the pool can take the process down
- Where: `src/db/client.ts:44`.
- Probe: 0 `error` listeners; `pool.emit("error", …)` throws.
- Fix direction: a pool error handler that logs and marks the database unhealthy; connection, idle
  and statement timeouts; a test that an idle-client error leaves the process running.

### CORE-3 (Medium): 32-bit money columns
- A `$25,000,000` offer throws `value "2500000000" is out of range for type integer`; no
  negotiation event, owner task or audit row is written. The same holds for `quantity` columns.
- Fix direction: 64-bit cents columns, or one shared money limit enforced at the tool boundary
  with a typed refusal.

### CORE-5 (Medium): fees without a currency
- Where: `src/config/business.ts:149-158`. A USD item plus a fee meant as CAD 2500 is quoted as a
  12500 USD total. Nothing refuses mixed currencies.
- Fix direction: an explicit currency on each fee; refuse a mismatch.

### CORE-6 (Medium): qualification from the current submission only
- Where: `src/services/intake.ts:89-93`. Location first and timing second leaves the lead `new`
  and tells the model location is still missing.
- Fix direction: compute what is missing from the merged lead row.

### CORE-2 (Medium): `stop_reason` ignored
- Where: `src/adapters/llm/anthropic.ts:166-178`. A `refusal` or `max_tokens` stop arrives as a
  normal `done`, so a half sentence already streamed is spoken; a length cut after complete tool
  JSON would still run the tool.
- Fix direction: carry `stop_reason` in `done` or throw a typed error; run nothing unless the stop
  is `end_turn` or `tool_use`.

### Low
- CORE-7: `src/services/intake.ts:283-356`. Allow single edges only, or add an explicit edge. A
  refused lead transition during a booking is also dropped by the `book_appointment` commit.
- CORE-8: migration 0001's exclusion constraint. Add the buffered range, or reject back-to-back
  windows when a buffer is set. Concurrency was reasoned, not run (PGlite has one connection).
- CORE-4: `src/domain/pricing/evaluate_offer.ts:206-218`. Cap acceptance at list price, or escalate.
- CORE-10: an enum for `applies_to`; require a rate when tax is added.
- CORE-11: derive the hours answer from configuration, or drop the section.

## The nine areas

1. Money: arithmetic is BigInt with a safe-integer check; rounding is consistent (discount and
   deposit round up, tax rounds half up on subtotal plus fees); negatives refused; unknown tax
   leaves the total null. Negotiation is off unless a policy is active, approved, parses, matches
   its version and passes the catalog check on every evaluation; a partial unique index allows one
   active policy; a currency mismatch between product and policy escalates. No second place decides
   a price. Design note: concessions stack on top of `max_discount_bps`, so the only true cap on
   total discount is `escalation.discount_bps_above`.
2. Time: sound. Model-supplied times must be ISO with an offset; the spring-forward gap is
   skipped and fall-back takes the earlier offset; ranges are half-open; the horizon is counted in
   local days.
3. Booking: the overlap guarantee is in the database; a 23P01 inside the savepoint becomes
   `slot_taken`; reschedule cancels and inserts in one locked transaction; slots are re-checked at
   execute and at commit.
4. Business facts: configuration objects are strict; unknown survives end to end.
5. Database: migration ordering and transactions checked; the off-mode check refuses a schema
   behind the code (columns and enum labels, not constraints). Notes: migration 0002 adds a
   NOT NULL column with no default (would fail on a database that already had pending actions;
   nothing is deployed); `src/services/negotiation.ts:224-231` counts prior offers outside the
   transaction. Not done: a column-by-column comparison of the schema with the snapshots.
6. Services: contact identity rules hold (a caller-ID number is never replaced by a stated one;
   unverified details never overwrite verified ones; a duplicate raises a task instead of merging;
   no country is guessed). Retention and spend caps were read lightly.
7. Adapters: timeout and abort mapping is right; SDK retries are 0 and the dialogue loop owns the
   one retry; malformed tool JSON and a missing `message_stop` become `invalid_response`.
8. CLIs: sound as far as checked. Every command migrates unless `DATABASE_MIGRATE=off`, so any CLI
   pointed at `DATABASE_URL` attempts DDL. `retention_purge`, `db_grant_runtime` and the simulator
   were not checked in depth.
9. Error handling: sound in scope apart from CORE-2 and CORE-9.

## Language-model adapter fact sheet

- SDK `^1.8.0`, 1.8.0 installed, header `anthropic-version: 2026-10-21`.
- Main adapter body: `model`, `max_tokens` (400), `system` (one cached text block), `messages`,
  `tools` (the last carries `cache_control`), `temperature` (0.3), `stream: true`; request options
  `signal` and `timeout` (`LLM_TIMEOUT_MS`, default 8000); `maxRetries` 0.
- Reply judge body: `model`, `max_tokens: 5`, `temperature: 0`, `system`, `messages`; not streamed.
- No model id is hard-coded in `src/`. `LLM_MODEL` is required when the provider is `anthropic`;
  the judge uses `REPLY_JUDGE_MODEL` and falls back to `LLM_MODEL`.
- Not sent: `thinking`, `output_config`, `tool_choice`, `stop_sequences`.
