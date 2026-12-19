# Phone API contract, version 1 (2026-12-12)

The contract between the Gandalf phone app (`mobile/`) and the computer it pairs with. The server
side lives on the **owner world only** (invariant 1): the public receptionist, `src/receptionist/`
and `src/tools/public/` never import it. Both sides follow this file; a change here is a change to
both.

## Transport and identity

- Base URL: `https://<computer>/m/v1` in real use (Tailscale `ts.net` name or the LAN address the
  owner chose). In the test drive and tests: `http://127.0.0.1:<port>/m/v1`.
- The phone API is served by its own listener (`pnpm phone:api`, its own port, `PHONE_API_HOST` default
  `127.0.0.1`). It never listens on `0.0.0.0` unless the owner sets `PHONE_API_HOST` himself.
- **Pairing** (invariant 12, only Bobby creates credentials): Bobby runs `pnpm phone:pair` on the
  computer. It prints a QR code and a 8-character code, valid 10 minutes, single use. The QR encodes
  `gandalf-pair:v1?url=<base url>&code=<code>`. The phone posts the code once and receives a device
  token (32 random bytes, base64url). The server stores only its SHA-256, and the code only as
  HMAC-SHA256 under a key that only the owner's processes hold (since 2026-12-13, see 20). `pnpm phone:devices` lists
  paired phones; `pnpm phone:unpair <id>` revokes one, and the phone can revoke its own (`POST /unpair`).
- Every route except `POST /pair` and `GET /healthz` needs `Authorization: Bearer <device token>`.
  Missing or unknown token: `401 {"error":"unpaired"}`. The app then shows the pairing screen.
- All times are ISO 8601 UTC strings (invariant 11). The server also returns `business.timezone`
  in `/me` so the app formats times in the business's zone.
- All money is `{ "minor": <integer>, "currency": "CAD" }` (invariant 4). The app never computes
  prices; it only formats them.
- Errors: `{ "error": "<code>", "message": "<plain words for the owner>" }` with a 4xx/5xx status.
- Unknown business facts come back as `null`; the app shows "Not set yet".

## Routes

| Method and path | Body | Answer |
|---|---|---|
| `GET /healthz` | | `{ "ok": true, "version": 2, "versions": [1, 2] }` (highest served, and all served; see v1 as built 18); `503 { "ok": false, ... }` while not ready (22) |
| `POST /pair` | `{ "code": string, "device_name": string }` (name 1 to 60 characters) | `{ "device_id": string, "token": string }` |
| `POST /unpair` | | `{ "unpaired": true }`: this phone's own token stops working (since 2026-12-13) |
| `GET /me` | | `Me` |
| `GET /today` | | `Today` |
| `GET /inbox` | | `{ "threads": ThreadSummary[] }` |
| `GET /inbox/:contact_id` | | `Thread` |
| `GET /approvals` | | `{ "approvals": Approval[] }` |
| `POST /approvals/:id` | `{ "answer": "approve" \| "decline", "shown_sha256": string }` | `{ "outcome": "approved" \| "declined" \| "changed" \| "expired" \| "refused" }` (`refused` since 2026-12-13, see 24) |
| `POST /ask` | `{ "text": string, "conversation_id"?: string }` | `{ "task_id": string, "conversation_id": string }` |
| `GET /ask/:task_id` | | `AskTask` |
| `POST /ask/:task_id/stop` | | `{ "stopped": boolean }` |
| `GET /jobs` | | `{ "jobs": JobSummary[] }` |
| `GET /jobs/:id` | | `Job` |
| `GET /money` | | `Money` |
| `GET /stock` | | `{ "items": StockItem[] }` |
| `GET /automations` | | `{ "automations": Automation[] }` |
| `POST /automations/:number/switch` | `{ "on": boolean }` | `Automation` |
| `GET /events?after=<id>` | | `{ "events": Event[], "last_id": number }` (polled every 5 s while open) |
| `POST /stop-everything` | | `{ "stopped": true, "stopped_here": number, "pending_elsewhere": number }` — ends computer control and running tasks (counts since 2026-12-13, see 23) |

## Shapes (TypeScript notation)

```ts
type Money = { minor: number; currency: string };
type Me = {
  device_id: string; device_name: string;
  business: { name: string | null; timezone: string; phone: string | null };
  simulation: boolean;            // true unless sending is positively known to be on (21)
  sending: "on" | "off" | "not_known";  // since 2026-12-13 (21)
  drivers: { name: string; state: "on" | "simulated" | "off" }[];
};
type NeedsYou = {
  id: string;
  kind: "approval" | "question" | "callback" | "lead" | "estimate" | "invoice" | "task"
      | "alert" | "unanswered";                                  // the last two since 2026-12-13
  title: string; detail: string; at: string;
  link: { tab: "approve" | "inbox" | "jobs" | "money" | "ask"
             | "tasks" | "alerts" | "unanswered";                // the last three since 2026-12-13
          id?: string };
};
type Today = {
  greeting: string;               // e.g. "Good morning" in the business's zone
  brief: string;                  // the daily briefing, plain words, made by code
  needs_you: NeedsYou[];
  appointments: { id: string; contact: string; what: string; starts_at: string; address: string | null }[];
  counts: { calls_today: number; new_leads: number; approvals: number; unpaid_invoices: number;
            alerts: number; unanswered: number };                // the last two since 2026-12-13
};
type ThreadSummary = {
  contact_id: string; name: string | null; phone: string | null;
  last_channel: "call" | "sms" | "whatsapp" | "email" | "web_chat";
  last_text: string; last_at: string; unread: boolean; needs_reply: boolean;
};
type ThreadItem = {
  id: string; channel: ThreadSummary["last_channel"];
  direction: "in" | "out" | "note"; text: string; at: string;
  state?: "draft" | "awaiting_approval" | "sent" | "simulated" | "failed";
};
type Thread = { contact: { id: string; name: string | null; phone: string | null; email: string | null; address: string | null };
                items: ThreadItem[]; open_jobs: JobSummary[] };
type Approval = {
  id: string; kind: string; title: string; summary: string;
  payload: string;                // the exact bytes that will be acted on, never cut
  payload_sha256: string; expires_at: string;
  money?: Money; needs_face_id: boolean;  // true when money moves or something is deleted or sent to a customer
};
type AskTask = {
  task_id: string; conversation_id: string;
  state: "running" | "waiting_approval" | "waiting_owner" | "done" | "failed" | "stopped";
  reply: string | null; steps: { kind: string; text: string; at: string }[];
};
type JobSummary = { id: string; title: string; contact: string | null; stage: string; next_date: string | null; value: Money | null };
type Job = JobSummary & { address: string | null; notes: string[];
  estimates: { id: string; number: string; total: Money; state: string }[];
  invoices: { id: string; number: string; total: Money; balance: Money; state: string; due_at: string | null }[];
  photos: { id: string; caption: string | null; at: string }[] };
type Money = { owed_to_you: Money; overdue: Money; paid_this_month: Money;
  invoices: { id: string; number: string; contact: string | null; balance: Money; due_at: string | null; overdue: boolean }[] };
type StockItem = { id: string; title: string; state: string; asking: Money | null; offers: number };
type Automation = { number: number; name: string; plain: string; group: string; on: boolean; runnable: boolean; last_run_at: string | null };
type Event = { id: number; kind: string; speak: string; link?: NeedsYou["link"] };
```

(`Money` is used both as the amount shape and, in `GET /money`, as the screen's shape; in code
name the latter `MoneyView`.)

## Rules both sides keep

- The app never shows a "sent" state for anything the server marks `simulated`.
- Approve with `needs_face_id: true` requires a device biometric check on the phone before the
  POST; the server still decides by `shown_sha256` (the bytes the owner saw).
- The app keeps the device token in the platform's secure storage (Keychain / Keystore), never in
  plain storage, logs or crash reports.
- Card numbers never cross this API (invariant 6): the server applies the existing card redaction
  before any text leaves.

## v1 as built (2026-12-12, `src/owner/phone_api/`)

Served by `pnpm phone:api` (`src/cli/phone_api_server.ts`), default `127.0.0.1:4340`. Pairing by
`pnpm phone:pair` / `phone:devices` / `phone:unpair <id>` (`src/cli/phone_devices.ts`, migration 0019).
Where the built server differs from the table above, or says more than it, it is listed here; the
mobile app follows this list.

1. `Approval.id` is `<kind>:<uuid>` and `Approval.kind` is one of `assistant` (the owner agent's
   proposals), `message` (an outgoing message, with the document it carries), `follow_up` (an
   automatic message), `campaign` (a prepared campaign run). Buyer requests are answered in v2
   (`/stock/requests`); proposed business facts stay on the computer (the business file is written there).
2. `Approval.expires_at` is `string | null`: an outgoing message waits until answered.
3. `Approval.needs_face_id` is `true` for every kind (each sends to a customer, or is an act of the
   assistant's that needed the owner's yes).
4. `GET /approvals` adds `unreadable: string[]` when a source could not be read (never shown as empty).
5. `POST /approvals/:id` refusals: `404 not_found`, `409 already_answered`, `409 holds_card` (the words
   hold a card number; answer it on the computer), `503 unavailable`. `changed` and `expired` are
   `200 { outcome }` as in the table. A `changed` answer did nothing.
6. `POST /ask` answers `503 assistant_off` when no model is configured on the computer, and
   `conversation_id` may be `null` only if the task vanished at once. Steps are the last 100.
7. `GET /events` without `after` returns `{ "events": [], "last_id": <now> }`: start polling from there.
   Since 2026-12-13: `after=0` returns only the recent window, the events whose ids are among the last
   50 (oldest first, `last_id` the newest), never the whole backlog. `after=<id>` returns at most 100
   events after it, oldest first; `last_id` is the last one returned (poll again from it), or `<id>`
   when there are none. An `after` past the newest id (the computer's database was replaced) returns
   `{ "events": [], "last_id": <newest> }`: continue from there.
8. `MoneyView` amounts are `Money | null`: `null` when a sum is not known (a row the office cannot
   total) or no currency is configured. The screen shows "Not known".
9. `ThreadSummary.unread` equals `needs_reply` (the last word is the customer's); no read marks are kept.
   Channels produced today: `call`, `sms`, `email` (`whatsapp` and `web_chat` are not yet in a thread).
10. `ThreadItem.state`: `awaiting_approval` (waits for a yes), `sent` only when a delivery record shows
    the provider took it (`sent` or `delivered`), `failed` (provider refused, or dropped), and
    `simulated` for everything else that went out, including a message the program marked sent with no
    real delivery record. The app must never show `simulated` as sent.
11. `NeedsYou.kind` produced today: `approval`, `question`, `callback` (callback and urgent tasks), `task`,
    `invoice` (overdue). `lead` and `estimate` are reserved.
12. `Job.notes` are the job's events as `"<kind> <ISO time>"` (job events hold no free text by design).
    `Job.title` is the accepted estimate's title, else the service, else "Job". `next_date` is the
    sooner of the next booked visit of the job's contact and the next-phase date.
13. `Me.business.phone` is always `null` (the business file has no number yet).
14. `POST /pair` errors: `400 bad_request`, `403 pair_refused` (wrong, used, expired or locked: the
    phone is told the same of each). Five wrong codes lock every open code; Bobby runs `pnpm phone:pair` again.
    Since 2026-12-13 a `device_name` that is empty, blank or longer than 60 characters (after control
    characters are removed and spaces trimmed) is `400 bad_request` and is **not** counted as a wrong code;
    the app limits the field to 60 characters.
15. A request carrying `Origin`, or `Sec-Fetch-Site` other than `none`, is refused `403 refused`: the API
    is for the native app only. Every answer is `cache-control: no-store`.
16. `Automation.name` comes from the plan's construction wording (not the registry's stale
    `owner_name`), `plain` from `BUILDS`, `group` is the build id, `runnable` means it can be tried.
17. **The hash rule** (2026-12-13, every kind): `payload_sha256` is the SHA-256 (lowercase hex) of
    exactly the UTF-8 bytes of `payload` as returned. The phone may check it with its own hash and
    sends it back unchanged as `shown_sha256`. For `assistant` approvals `payload` is the surface's
    words with invisible characters spelled out (`\u{200b}`), a skill's files after a blank line, and
    card numbers removed; the server checks the phone's hash against those bytes as they are now and
    only then decides the approval by its own stored hash. A hash of anything else is `changed`. A
    `holds_card` refusal still comes after a matching hash (approve on the computer); decline works.
    An approval no longer in the open list is never approved from the phone (`404 not_found` or
    `changed`).
18. `GET /healthz` (2026-12-13) answers `version`: the highest version served (now `2`), and
    `versions`: every version served on the same base (`[1, 2]`). An app checks that the version it
    needs is in `versions`; before this date the server said `1` while serving v2.
19. `/today` `needs_you` (2026-12-13): every item's `link` carries an `id`. In order: approvals
    (`approve`, the approval id), unacknowledged owner alerts (kind `alert`, tab `alerts`, the alert
    id; `id` is `alert:<uuid>`), the assistant's questions (`ask`, the question id), open tasks (kind
    `callback` for callback and urgent tasks, else `task`; tab `tasks`, the task id; before this date
    they linked to `inbox` with no id), callers' unanswered questions (kind `unanswered`, tab
    `unanswered`, the question id; `detail` is the label and how often it was asked), overdue invoices
    (`money`, the invoice id). At most 100. `counts.alerts` is the unacknowledged alerts,
    `counts.unanswered` the open unanswered questions. Old tab values stay; an app that does not know
    a tab falls back to Today.
20. **Pairing transport and storage** (2026-12-13, review M1 and m1). `pnpm phone:pair` prints an address
    only when it is `https`, or plain `http` to exactly `localhost` or an IPv4 literal in 127.0.0.0/8,
    10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 or 100.64.0.0/10 (Tailscale). A host name that only starts like
    one (`10.evil.example`) needs https. No user name or password (even an empty `@`), query or fragment. The app
    should apply the same rule to a scanned or typed address. The code is stored as HMAC-SHA256 under the
    owner's pairing key (`PHONE_PAIRING_KEY_FILE`, default `var/phone_pairing.key`, made 0600 on the first
    `pnpm phone:pair`); `pnpm phone:api` reads it when a phone pairs, and refuses pairing (`403 pair_refused`,
    not counted) while there is none. The runtime and office database roles can no longer read the phone tables.
21. `Me.sending` (2026-12-13, review m3): `on` only when the delivery worker recorded `on` within its warning
    window; `off` when it said off; `not_known` when it never ran, went silent, or cannot be read. `simulation`
    is `sending !== "on"`. The app shows "Simulation: nothing real was sent" while `simulation` is true, and for
    `not_known` may say "Sending: not known".
22. `GET /healthz` (2026-12-13, review n2) answers `503 { "ok": false, "version", "versions" }` when the computer
    cannot read its database; the app shows the computer as unreachable for now and keeps the pairing.
23. `POST /stop-everything` (2026-12-13, review m4) answers `{ "stopped": true, "stopped_here": n,
    "pending_elsewhere": m }`. `stopped_here`: live tasks run by the phone API's own runner, stopped now (its
    computer control ended at once). `pending_elsewhere`: live tasks held by another process (`pnpm
    owner:server`), asked to stop; they stop at that runner's next heartbeat (FL-160). `stopped` stays for apps
    from before this date and is always `true`. The app says "Stopped" when `pending_elsewhere` is 0, else
    "Stopped here; <m> more stopping on the computer".
24. `POST /approvals/:id` outcome `refused` (2026-12-13, review m7): the computer refused for a reason other
    than the words changing (an approval whose record fails its integrity check, an act not permitted from
    here, an automatic message with no shown words on record, or any code the phone API does not know).
    Nothing was done; the app says "The computer refused this; answer it on the computer" and refreshes the
    list. `changed` is now only a hash, version or content mismatch.
25. `POST /unpair` (2026-12-13, review n4): revokes the calling phone's own token (audited as
    `phone_unpaired` with `via: owner_phone`); every later request with it is `401 unpaired`. The app calls
    it from "Unpair this phone", then forgets the token whatever the answer.
26. Tasks typed on the phone (`POST /ask`) are recorded with source `owner_phone` (migration 0020), no longer
    `assistant_page` (review m6).

## v2 (2026-12-12)

Same base, token, error shape, time and money rules as v1. Every route below is built and tested in
simulation (`tests/integration/phone_api/v2.test.ts`). **Face ID** marks a route the app must guard with
the device's biometric check before it sends (money moves, a document or message goes to a customer,
or an urgent task is closed). The server still decides only by what the phone saw (the "seen" fields):
if the record says something else by now it answers `409 changed` and does nothing.

### Calls

| Method and path | Body | Answer |
|---|---|---|
| `GET /calls?before=<ISO>` | | `{ "calls": CallSummary[], "next_before": string \| null }` (50 per page, newest first) |
| `GET /calls/:id` | | `Call` |

```ts
type CallSummary = { id: string; started_at: string; ended_at: string | null; direction: "in" | "out";
  from: string | null; contact_id: string | null; contact: string | null; urgent: boolean;
  simulated: boolean; end_reason: string | null };
type Call = CallSummary & {
  note: { left: string | null;     // what the call left behind (leads, tasks, visits), code's words
          summary: string | null;  // the stored summary, card numbers removed
          ended: boolean };
  turns: { role: "caller" | "assistant"; text: string; at: string }[];  // spoken words only, redacted
};
```

### Contacts, leads, visits, tasks, questions, alerts

| Method and path | Body | Answer |
|---|---|---|
| `GET /contacts?q=<text>` | | `{ "contacts": { id, name, phone, email, created_at }[] }` (search: name, number, email) |
| `GET /contacts/:id` | | `Contact` |
| `POST /contacts/:id` | `{ "name"?: string, "notes"?: string }` (at least one) | `Contact`; `422 bad_words` (control characters, too long, a card number) |
| `GET /leads` | | `{ "leads": { id, created_at, kind, status, contact, job_type, where, when, budget, details, verified, call_id, source, source_words }[] }` (`source` and `source_words` since lane leadintake, below; leads of calls screened as spam are left out) |
| `GET /appointments` | | `{ "appointments": { id, starts_at, ends_at, status, what, contact }[] }` (upcoming soonest first, then past) |
| `GET /tasks` | | `{ "tasks": { id, kind, status, priority, title, body, created_at, updated_at, call_id }[] }` (open first) |
| `POST /tasks/:id/close` (Face ID when `kind` is `urgent`) | `{ "seen": { "updated_at": ISO } }` (required since 2026-12-13: the task's `updated_at` as shown) | `{ "closed": true }`; `400 bad_request` (no `seen`), `409 changed` (the task changed since it was shown; nothing done), `409 not_open` |
| `GET /unanswered` | | `{ "questions": { id, kind, label, count, first_at, last_at, example_call_id }[] }` |
| `GET /alerts` | | `{ "alerts": { id, kind, status, call_id, task_id, at, acknowledged_at }[] }` |
| `POST /alerts/:id/ack` | | `{ "acknowledged": true, "first": boolean }` |

```ts
type Contact = { id: string; name: string | null; phone: string | null; email: string | null;
  address: string | null; notes: string | null; jobs: JobSummary[];
  calls: { id: string; started_at: string; urgent: boolean }[] };
```

Editing a name clears its "verified" mark: it is the owner's word, not the caller's read-back.

### Messages the owner writes

| Method and path | Body | Answer |
|---|---|---|
| `POST /inbox/:contact_id/draft` | `{ "channel": "sms" \| "email", "body": string }` | `{ "approval_id": "message:<id>", "state": "awaiting_approval" }`; `422 no_address`, `422 bad_words` |
| `POST /messages/:id/change` | `{ "shown_sha256": string, "body": string }` | `{ "outcome": "changed_words", "approval_id": string }` or `{ "outcome": "changed" }` (what was shown is gone); `409 has_document`, `422 bad_words` |

Release and drop are `POST /approvals/message:<id>` with `approve` or `decline` (Face ID). `shown_sha256`
for a change is the `payload_sha256` of that message in `GET /approvals`; after a change, read the list
again (the words, and so the hash, are new).

### Office: estimates and invoices

| Method and path | Body | Answer |
|---|---|---|
| `GET /estimates` | | `{ "estimates": { id, number, version, state, title, contact, job_id, total: Money, valid_until, sent_at }[] }` |
| `GET /estimates/:id` | | `Estimate` |
| `POST /estimates/:id/send` (Face ID) | `{ "channel": "sms" \| "email" \| "paper" \| "in_person", "by_owner"?: boolean, "version": number, "total_minor": number, "number": number }` | `{ estimate_id, message_id, quote_event_id }`; by sms or email it waits in `/approvals` |
| `POST /estimates/:id/step` (Face ID) | `{ "to": "approved" \| "accepted" \| "declined" \| "expired", "version", "total_minor", "number" }` | `{ estimate_id, state }` |
| `GET /invoices` | | `{ "invoices": { id, number, state, kind, title, contact, job_id, total, balance, due_at, overdue, disputed }[] }` |
| `GET /invoices/:id` | | `Invoice` |
| `POST /invoices/:id/issue` (Face ID) | `{ "due_on": "YYYY-MM-DD", "channel", "by_owner"?: boolean, "total_minor", "number" }` | the office's answer (`invoice_id`, `message_id`, ...) |
| `POST /invoices/:id/payment` (Face ID) | `{ "amount": Money, "method": "cash" \| "cheque" \| "e_transfer" \| "bank_transfer" \| "other", "received_on": "YYYY-MM-DD", "total_minor", "number" }` | `{ payment_id, state, due_minor, due: Money }` |
| `POST /invoices/:id/void` (Face ID) | `{ "total_minor", "number" }` | `{ invoice_id }` |
| `POST /invoices/:id/dispute` | `{ "disputed": boolean }` | `{ invoice_id }` |

```ts
type Line = { description: string; unit: string; quantity: string; unit_price: Money; amount: Money };
type Estimate = { id: string; number: number; version: number; state: string; title: string;
  notes: string | null; contact_id: string; contact: string | null; job_id: string | null;
  subtotal: Money; tax_status: "unknown" | "included" | "added"; tax: Money | null; total: Money;
  valid_until: string | null; lines: Line[] };
type Invoice = { id: string; number: number; state: string; kind: string; title: string;
  contact_id: string; contact: string | null; job_id: string | null; subtotal: Money;
  tax_status: string; tax: Money | null; credited: Money; total: Money; paid: Money; balance: Money;
  due_at: string | null; issued_at: string | null; overdue: boolean; disputed: boolean; lines: Line[];
  payments: { id: string; amount: Money; method: string; received_at: string; reversed: boolean; reverses_id: string | null }[] };
```

Refusals: `404 not_found`, `409 changed` (version, number or total not those shown), `409
invalid_transition` / `not_allowed` (with the office's plain sentence), `422 invalid_input`. A payment's
amount is integer minor units in the invoice's currency; a card is never a method.

**Minor units** (2026-12-13). Every `Money.minor` is in the currency's own minor unit (ISO 4217 as the
platform's currency data has it: CAD and USD 2 decimals, JPY 0, KWD 3), never a float; the app formats
with the currency's own digits (`Intl.NumberFormat(..., { style: "currency", currency })`), never by
dividing by 100. Words the server writes (an approval's `payload`, for example `total CAD 12.34`) use
the same digits (`src/domain/pricing/currency_units.ts`). The office ledger keeps hundredths, so a
payment in a currency whose minor unit is not a hundredth is refused `422 unsupported_currency` (record
it on the computer); it is never rescaled.

### Stock desk

| Method and path | Body | Answer |
|---|---|---|
| `GET /stock/:id` | | `StockDetail` |
| `POST /stock/intake` | `multipart/form-data`: `photo` (one JPEG, PNG or WebP, at most 8 MB), `words` (what it is) | `{ item_id, photo_id, state: "proposed", note }` |
| `POST /stock/:id/photos` | `multipart/form-data`: `photo` | `{ item_id, photo_id }` |
| `GET /stock/:id/photos/:photo_id` | | the photo's bytes (`image/jpeg`, `image/png` or `image/webp`), metadata removed; `404 not_found` (not this item's, or removed), `422 not_a_photo` |
| `GET /stock/requests?status=<status>` | | `{ "requests": { id, status, product, quantity, kind, unit_price: Money \| null, hold_ends: string \| null, at, needs_face_id: true }[] }` (oldest first, at most 200) |
| `POST /stock/requests/:id` (Face ID) | `{ "answer": "approve" \| "decline", "hold_until"?: ISO, "seen": { "quantity", "unit_price_minor", "currency" } }` | `{ outcome: "approved" \| "declined", held }` |
| `POST /stock/requests/:id/cancel` (Face ID) | `{ "seen": {...} }` | `{ outcome: "cancelled", released }` |

```ts
type StockDetail = { id: string; title: string; state: string; category: string | null;
  condition: string | null; measurements: string | null; location: string | null;
  owner_words: string | null; quantity: { on_hand: number; held: number; sold: number; returned: number };
  asking: Money | null; unit_cost: Money | null; confirmed_at: string | null;
  photos: { id: string; media_type: string; at: string }[]; movements: { kind: string; at: string }[] };
```

`status` (2026-12-13) is one of `pending_owner_approval` (the default when absent: what waits for a
yes, as before), `approved` (holds, which `POST /stock/requests/:id/cancel` lets go), `rejected`,
`cancelled`, `fulfilled`, or `open` (waiting and approved) or `all`; anything else is `400
bad_request`. Each request carries its `status`, and `hold_ends` (when an approved hold ends, else
`null`). A cancel sends `seen` from the same row.

Intake makes a proposal only; it reaches the catalogue when the owner confirms its facts (on the
computer today). An approval needs `hold_until` in the future.

**Photos** (2026-12-13). A photo the phone sends (intake, `POST /stock/:id/photos`, `POST
/jobs/:id/photos`) is cleaned before it is kept: only the parts that hold the picture
(`src/domain/images`), so EXIF (place, time, camera), XMP, comments, thumbnails and colour profiles are
dropped; bytes that cannot be read through as a JPEG, PNG or WebP are refused `422 not_a_photo`. A
photo's bytes are served the same way, cleaned again on the way out (photos kept from the computer's
inbox folder or page before this date may hold metadata on disk; none of it is served). Byte routes
need the token like every route, answer `cache-control: no-store`, `content-disposition: inline`.
The app fetches them with the bearer header (an image component given the URL alone gets `401`).

### Job photos

| Method and path | Body | Answer |
|---|---|---|
| `POST /jobs/:id/photos` | `multipart/form-data`: `photo` (one JPEG, PNG or WebP, at most 8 MB), optional `stage` (`before`, `during`, `after`, `issue`, `delivery`; default `during`), optional `caption` (at most 300 characters) | `{ job_id, photo_id }`; `404 not_found`, `422 invalid_input` (stage or caption), `422 not_a_photo`, `422 bad_words`, `503 photos_off` |
| `GET /jobs/:id/photos/:photo_id` | | the photo's bytes, cleaned, as above; `404 not_found` (not this job's, or removed) |

`GET /jobs/:id` lists the job's photos (`photos: { id, caption, at }[]`).

### The assistant's questions

| Method and path | Body | Answer |
|---|---|---|
| `GET /ask/questions` | | `{ "questions": { id, from, question }[] }` (what the assistant asks the owner; `from` is the agent's title) |
| `POST /ask/questions/:id` | `{ "answer": string }` | `{ "answered": true }`; `404 not_found`, `409 <code>` (no longer waiting), `422 bad_words` (a card number) |

An answer is recorded as given `owner_phone`. `NeedsYou` items of kind `question` link here.

### Automations

| Method and path | Body | Answer |
|---|---|---|
| `POST /automations/:number/try` | | `{ simulated, awaiting_approval, owner_tasks, note }`; `409 refused` (for example its switch is off) |
| `POST /automations/run` | | `{ simulated, awaiting_approval, skipped, failed, note }` |

Both go into the SIMULATED outbox only; `simulated` counts messages written there, never sent.

### Not in v2 (still computer only, or later)

Appointment book/move/cancel, job create/complete, change orders, job photo describe and remove, suppliers and
purchase requests, price book, listings, buying leads and limits, sales and returns, campaigns and offer
policies, consent and complaints, the owner page's voice desk (`/api/hear`, `/api/speak`, which can decide approvals by voice; the phone has its own hold-to-talk without that, see pushvoice), business facts. All of these remain reachable through Ask (the assistant's tools, each
gated act still asking for the owner's yes) and on the computer.

## prodready (2026-12-13, D-159)

Additions to every route of v1 and v2. No route, request or answer shape changes; an older app keeps
working, and shows the two new refusals by their `message`.

1. **Host check (FL-161).** The server answers only when the `Host` header names one of its allowed
   names: `localhost`, `127.0.0.1`, `::1`, a named `PHONE_API_HOST`, and each name in
   `PHONE_API_ALLOWED_HOSTS` (case ignored, port ignored). Otherwise, on every route including
   `/healthz` and `/pair`, before the token is read: `421 {"error":"wrong_host","message":...}`.
2. **Rate limits (FL-162),** token buckets in the server's memory (a restart refills them):
   - each paired phone, every signed-in route: 120 at once, 4 a second after;
   - `POST /pair`: each code about to be compared, by caller address: 10 at once, 1 every 6 s (a body
     with a bad name is `400` and costs nothing; the five-wrong-codes lockout still applies);
   - a missing or wrong token, by caller address: 30 at once, 1 every 2 s. The lookup runs first, so a
     paired phone behind the same address (Tailscale serve) is never slowed by it.
   Past a bucket: `429 {"error":"rate_limited","message":...}` with `Retry-After: <seconds>` (at least 1).
3. **Request id.** Every answer carries `X-Request-Id` (a UUID the server makes; one the phone sends is
   ignored). The server's log lines for a refusal-as-too-many and for a failed request carry the same id.
4. **The app** refuses an answer whose final address (`Response.url`, when the platform reports it) is
   not on the paired base's origin (re-review R2), shows `rate_limited` and `wrong_host` in plain words,
   and says a change that got no answer in time may have been done (`no_answer`, never "nothing was
   sent").
## style (2026-12-13, lane style, D-155)

The owner's writing style: drafts Gandalf writes to customers can sound like him. Same base, token, error
shape and rules as v1 and v2; served by the same `pnpm phone:api` (`src/owner/phone_api/routes_style.ts`).
Built and tested in simulation (`tests/integration/phone_api/style.test.ts`). `/healthz` versions are
unchanged (`[1, 2]`): a computer from before this section answers these routes `404 not_found`, and the app
shows that as an error with a retry.

The style is **off** until the owner turns it on. While off, nothing is learned from his messages and no
draft is changed. It is learned only from: a message of his own (`owner_draft`: written on the phone, on the
computer's pages or by his assistant at his asking) that he approved as written (weight 1); his change to any
waiting message's words (weight 3, the strongest sign: the common words he took out and put in are counted);
and a message he pastes (weight 2). Nothing is learned from fewer than three. No message is kept: customer
names, numbers, addresses, emails, links and card numbers are taken out first, and only greeting and sign-off
shapes, counts, and phrases of common words (a fixed vocabulary) are stored. Business facts and prices never
come from a style.

```ts
type StyleParts = {
  greeting: string | null;      // "Hi {name}," ({name}: the customer's first name); null: none
  sign_off: string | null;      // "Thanks," ; null: none
  formality: "casual" | "neutral" | "formal";
  length: "short" | "medium" | "long";
  emoji: "never" | "sometimes" | "often";
  phrases: string[];            // at most 12 when set, 8 when learned
  avoid: string[];              // words he never uses; at most 20
};
type StyleView = {
  enabled: boolean; ready: boolean;                     // ready: three or more messages
  evidence: { approved: number; edited: number; samples: number };
  learned: Partial<StyleParts>;                         // a part is missing while there is not enough
  overrides: Partial<StyleParts>;                       // what he set; it wins over learned
  effective: StyleParts;                                // what is used
  updated_at: string | null;
};
type StyleChange = { code: "greeting" | "sign_off" | "contractions" | "full_forms"; words: string };
## connections (2026-12-13, D-157)

Same base, token, error shape, time and money rules as v1. Built and tested in simulation only
(`tests/integration/phone_api/connections.test.ts`, fakes for Google and Intuit). Gmail, Google
Calendar and QuickBooks Online. **Connecting is never done from the phone**: the owner runs
`pnpm connect <name>` on the computer and signs in in his own browser; the phone only shows that
command. No token, client id, secret or scope grant crosses this API. Everything starts off. A server
older than this section answers `404` for these routes; the app then hides More > Connections' data
and shows its error view.

`name` is `gmail`, `calendar` or `quickbooks`; anything else is `404 not_found`.

```ts
type ConnectionState = "not_connected" | "off" | "on" | "needs_reconnect";
type ConnectionUse = { key: string; title: string; plain: string; on: boolean; granted: boolean };
type Connection = {
  name: "gmail" | "calendar" | "quickbooks"; title: string; about: string;
  state: ConnectionState;
  account: string | null;          // the Gmail address, the primary calendar's name, or the QuickBooks company
  uses: ConnectionUse[];           // granted: the sign-in allowed it; only a granted use can be on
  scopes: string[];                // what the provider granted, for display only
  settings: { gmail_label: string | null; calendars: number; write_calendar: string | null;
              environment: "sandbox" | "production" | null };
                                   // gmail_label: the name of the one label read; null = none chosen,
                                   // so nothing is read (2026-12-13, D-161: never the whole inbox by
                                   // default; a label named "Gandalf" is used when there is one)
  connected_at: string | null; last_sync_at: string | null;
  last_sync: "never" | "ok" | "failed"; last_sync_note: string | null;
  connect_command: string;         // e.g. "pnpm connect gmail"; shown, never run by the phone
  waiting: number;                 // drafts of this connection waiting in Approve
};
```

| Method and path | Body | Answer |
|---|---|---|
| `GET /style` | | `StyleView` |
| `POST /style` | `{ "overrides": Partial<StyleParts> }` (all at once; a part left out is learned) | `StyleView`; `422 bad_style` (a number, link, address, card, stray brace, or unknown key) |
| `POST /style/switch` | `{ "on": boolean }` | `StyleView` |
| `POST /style/reset` | `{ "confirm": true }` | `StyleView` (learned and set both forgotten; on or off stays) |
| `POST /style/samples` | `{ "text": string }` (1 to 2000) | `StyleView`; `422 bad_words` (a card number) |
| `POST /style/preview` | `{ "text": string, "channel"?: "sms" \| "email" }` | `{ enabled, before, after, changes: StyleChange[], avoided: string[] }`; changes nothing, works while off |
| `POST /style/messages/:id` (Face ID not needed: nothing is sent) | `{ "shown_sha256": string }` | `{ "outcome": "restyled", "approval_id", "changes" }`, `{ "outcome": "unchanged" }` or `{ "outcome": "changed" }`; `409 style_off`, `409 has_document`, `404 not_found` |
| `POST /style/templates` | `{ "trigger_id": string, "channel": "sms" \| "email" }` | `{ template_id, version, body, changes, state: "draft" }` or `{ "outcome": "unchanged" }`; `409 style_off`, `404 not_found` |

Rules:

1. **Approval is unchanged.** A styled message is a draft like any other: it waits in `/approvals` with its
   exact words, and `payload_sha256` is of those words. `POST /style/messages/:id` is the owner's own change of
   a waiting message's words (as `POST /messages/:id/change`, by the hash shown): after it, the old hash is
   worth nothing and the app reads `/approvals` again. A restyle is not learned from (the words are the
   style's, not his).
2. What code adds: a greeting at the start, a sign-off at the end (before "Reply STOP to opt out."), and short
   forms made (`casual`) or spelled out (`formal`). Nothing is taken away; a result whose digits, placeholders
   or STOP wording differ from the original is not used. A `short` writer's text stays within one 160-character
   text: the sign-off, then the greeting, are left off first. Words he avoids are listed in `avoided`, never
   changed by code.
3. `POST /inbox/:contact_id/draft` takes `"style"?: boolean` and answers `body` (the words that wait) and
   `styled` (whether the style changed them). With the style on and `style` not `false`, his style is put on
   the words he typed.
4. `POST /style/templates` makes a **draft** version of a follow-up's wording (from the approved one, else
   the starter wording) with his style on it. It is used only after he approves it on the computer's
   follow-up pages, as every wording is.
5. Messages the computer's office writes (estimates, invoices, change orders, supplier requests) and his
   assistant's drafts take the style on the computer's side when it is on; the public receptionist's messages
   never do (restyle them with `POST /style/messages/:id`).
## recurring (2026-12-13, lane recurring, D-156)

Routines: "Say it once. It's done every week." Served on the same base as v2 (`/healthz` still answers
`versions: [1, 2]`); a computer from before this section answers `404 not_found` on every route below, and the
app says so. Code: `src/owner/phone_api/routes_recurring.ts`.

| Method and path | Body | Answer |
|---|---|---|
| `GET /routines` | | `{ "routines": Routine[] }`, active ones by next run, then paused ones (deleted ones never) |
| `POST /routines/propose` | `{ "words": string }` (1 to 600) | `{ "proposal": Proposal }`; `422 not_understood` with `reason` and `message` (one plain question to show the owner); `503 timezone_unknown` |
| `POST /routines` | `{ "schedule": Schedule, "instruction": string, "read_back_sha256": hex64 }`, exactly as proposed | `201 { "routine": Routine }`; `409 changed` (not the read-back shown, or the business zone changed), `409 too_many` (50), `422 not_understood`, `503 timezone_unknown` |
| `GET /routines/:id` | | `{ "routine": Routine, "runs": Run[] }` (newest first, at most 30) |
| `POST /routines/:id/pause` | | `{ "routine": Routine }`; `409 already` |
| `POST /routines/:id/resume` | | `{ "routine": Routine }` (the next run is the next one from now; what passed while paused does not run); `409 already` |
| `POST /routines/:id/run` | | `202 { "run": Run, "note": string }`; `409 running` (a run of it waits or runs) |
| `POST /routines/:id/delete` | | `{ "deleted": true }`; a run that had not started is cancelled |

Every `:id` route answers `404 not_found` for an id that is not a routine's.

```ts
type Schedule =
  | { kind: "daily"; time: "HH:MM" }
  | { kind: "weekly"; days: number[]; time: "HH:MM" }            // 0 Sunday .. 6 Saturday, sorted, once each
  | { kind: "monthly_day"; day: number; time: "HH:MM" }          // 1 .. 28
  | { kind: "monthly_last_day"; time: "HH:MM" }
  | { kind: "monthly_weekday"; nth: "first" | "second" | "third" | "fourth" | "last"; weekday: number; time: "HH:MM" };
// time is the business's wall clock in `timezone`; every instant below is ISO 8601 UTC.
type Proposal = { schedule: Schedule; timezone: string; instruction: string; read_back: string;
  question: string /* read_back + " Save?" */; read_back_sha256: string; first_run_at: string };
type Routine = { id: string; read_back: string; instruction: string; schedule: Schedule; timezone: string;
  state: "active" | "paused"; next_run_at: string | null; last_run_at: string | null;
  created_via: "owner_phone" | "assistant" | "inspection_ui"; created_at: string; last_run: Run | null;
  attention: null | "clock_not_running" | "assistant_not_running"; attention_words: string | null };
type Run = { id: string; trigger: "schedule" | "run_now";
  state: "due" | "running" | "waiting_approval" | "done" | "failed" | "stopped" | "cancelled";
  due_at: string; missed: number /* scheduled runs folded into this one */; result: string | null;
  created_at: string; started_at: string | null; finished_at: string | null };
## pushvoice (2026-12-13, lane pushvoice, D-158)

Push alerts ("it texts you first") and hold-to-talk. Server: `src/owner/phone_api/routes_pushvoice.ts`,
`src/owner/push/`, `src/services/owner/phone_push.ts`, `src/adapters/push/`, migration 0024. App:
`mobile/src/lib/push.ts`, `mobile/src/lib/voice.ts`, `mobile/src/screens/parts/HoldToTalk.tsx`,
`mobile/src/screens/parts/AlertsAndVoice.tsx`. `/healthz` versions are unchanged: an older computer
answers these routes `404 not_found`, which the app shows as "can't tell right now".

### Push

| Method and path | Body | Answer |
|---|---|---|
| `GET /push` | | `PushStatus` |
| `POST /push/token` | `{ "token": string, "platform": "ios" \| "android", "urgent_only"?: boolean }` | `PushStatus`; `400 bad_request` (not an Expo push token `ExponentPushToken[...]` or `ExpoPushToken[...]`) |
| `POST /push/settings` | `{ "urgent_only": boolean }` | `PushStatus`; `409 not_registered` |
| `POST /push/off` | | `PushStatus` (`registered: false`, `dropped: "turned_off"`) |
| `POST /push/test` | | `{ "sent": true }`; `503 push_off` (the computer does not send), `409 not_registered`, `429 too_soon` (one a minute), `502 push_failed` |

```ts
type PushStatus = {
  sending: "on" | "off";        // "on" only when pnpm phone:api runs with PHONE_PUSH=expo
  registered: boolean;          // this phone has a live token
  urgent_only: boolean;
  platform: "ios" | "android" | null;
  dropped: "device_not_registered" | "unpaired" | "turned_off" | null;
};
```

Rules:

- The phone never parses a schedule. It sends the owner's sentence, shows `question` in a confirm sheet, and on
  "Save" sends back `schedule`, `instruction` and `read_back_sha256` unchanged. The computer writes the read-back
  again from them and refuses (`409 changed`) unless it hashes to what was shown.
- What is understood: every day; weekdays; weekends; chosen days of the week; the 1st to the 28th of every month;
  the last day of every month; the first to fourth or last given weekday of every month. A bare hour from 7 to 11 is
  the morning and 12 is noon (shown in the read-back for the owner to confirm); 1 to 6 without AM or PM, midnight,
  "every other week", one-time words ("tomorrow"), two times, or a day of the month after the 28th are asked about.
- A run is carried out by the owner's assistant on the computer as a normal task: anything that would message a
  customer or move money waits in Approve (state `waiting_approval`); nothing is sent by a routine itself.
- `missed > 0`: the computer was off at those times; the routine ran once on wake, not once for each.
- `attention_words` is a plain sentence for the owner when a routine is not moving (the clock or the assistant
  is not running on the computer).
| `GET /connections` | | `{ connections: Connection[], how_to_connect: string, can_reach_providers: boolean }` (`can_reach_providers` is false when this computer's phone server has no vault; read and disconnect then answer 503) |
| `GET /connections/quickbooks/invoices` | | `{ invoices: { id, number: string \| null, customer: string \| null, balance: Money, total: Money, due_on: string \| null, overdue: boolean }[], as_of: string \| null }` (empty unless the QuickBooks "read invoices" use is on; not added to Money's totals) |
| `POST /connections/:name/switch` | `{ "on": boolean }` | `Connection`; `409 not_connected`, `409 needs_reconnect` (switching on), `409 no_uses` (switching on with every use off) |
| `POST /connections/:name/uses` | `{ "uses": string[] }` (the keys to leave on) | `Connection`; `422 unknown_use`, `422 not_granted` (the sign-in did not allow it: connect again on the computer), `409 not_connected`. An empty list switches the connection off. Turning a use off deletes what it read (busy times, invoices) and withdraws its waiting drafts |
| `POST /connections/:name/sync` | | `{ outcome: "ok" \| "failed" \| "skipped", note: string, connection: Connection }`; `503 connections_off`. Off is `skipped`, nothing read |
| `POST /connections/:name/disconnect` | | `{ disconnected: true, revoked: "revoked" \| "shared_grant_kept" \| "already_gone" \| "failed" \| "no_grant" \| "not_set_up", note }`; `409 not_connected`, `503 connections_off`. The stored sign-in is deleted either way; when the provider could not be told, `note` says where to remove the access by hand. `shared_grant_kept` (2026-12-13, D-161): Gmail or Calendar while the other is still connected; Google's revocation would end both, so Google is not told and `note` says so. **Face ID** |

### Approvals of kind `connection`

Drafts a connection makes join `GET /approvals` with `kind: "connection"` and id `connection:<uuid>`,
answered by `POST /approvals/:id` with the shown digest as for every kind:

| Draft | Title | `needs_face_id` | What approve does |
|---|---|---|---|
| A reply to a Gmail inquiry | "Put this reply in your Gmail drafts?" | true | Creates a Gmail **draft** in the same thread. Nothing is sent; the owner sends it from Gmail |
| An overdue QuickBooks invoice reminder | "Put this reminder in your Gmail drafts?" | true | Creates a Gmail draft to the invoice's customer (needs Gmail "Draft replies" on); carries `money` (the balance) |
| A booked visit | "Add this visit to your calendar?" | false | Adds the event to the chosen calendar, only if the appointment is still booked at the same times |

The payload's first line says where it goes and that it is not sent. Approval is decided by the exact
shown bytes (`409 changed` otherwise), and only while the connection and its use are on (answered with outcome
`refused` otherwise, nothing done). A draft stays open 14 days.
1. The phone asks the system for notification permission and sends its token only after the owner
   turns alerts on in Settings. One token per paired phone; a new one replaces the old; the same token
   held by an older pairing of the phone moves to the new one. Unpairing (either way) drops it.
2. Things already open when a phone turns alerts on are marked as told (the app shows them); only what
   comes after is pushed. Each thing is pushed once per phone.
3. What is pushed: an unacknowledged owner alert (urgent), an approval waiting, a question from the
   assistant, a reminder, a brief or debrief, the answer to a task asked from the phone. Urgent-only
   phones get only the first.
4. The words are fixed and hold no customer data, no money and no text the model or a caller wrote:
   title `Gandalf` or `Gandalf: urgent`; body one of "An urgent call needs you.", "Something is waiting
   for your OK.", "Gandalf has a question for you.", "You have a reminder.", "Your answer is ready.",
   "Your brief is ready.", "N things need you.", "Urgent: N things need you.", or the test's "Test from
   Gandalf. Alerts reach this phone." The badge is the number of open things.
5. The notification's `data` is `{ "v": 1, "urgent": boolean, "link"?: Link }` with the `Link` shape of
   `/today` plus the tab `answer` (`id`: the task; the app opens Ask with that answer). No link (several
   things): Today. The app follows only known tabs and ids of `[A-Za-z0-9:_-]{1,80}`.
6. Urgent: iOS `interruptionLevel: "time-sensitive"`, priority high, Android channel `urgent`, kept 6
   hours. Others: `active`, default priority, channel `default`, kept 24 hours, collapsed under one id.
7. Limits per phone: an ordinary push at most every 2 minutes and 12 an hour (several new things go as
   one); an urgent one at most every 15 seconds and 30 an hour. Held things go with the next push.
8. Receipts are read 15 minutes after sending; `DeviceNotRegistered` (ticket or receipt) drops the
   token, unless the phone registered a newer one since. A failed request backs off from 30 s to 10
   minutes and marks nothing as told.

### Voice

| Method and path | Body | Answer |
|---|---|---|
| `GET /voice` | | `{ hear: boolean, speak: boolean, max_seconds: 60, max_bytes: 2500000, formats: ["audio/wav", "audio/mp4"] }` |
| `POST /voice/hear` | `multipart/form-data`: one file field `audio` and nothing else: a WAV (linear PCM; an iPhone) or an M4A (AAC; Android), at most 2.5 MB and 60 seconds | `{ "text": string, "seconds": number }` (`text` may be `""`: nothing heard); `400 bad_request`, `413 too_big`, `415 not_audio`, `422 too_long`, `422 too_short`, `422 not_heard`, `429 busy` (one at a time, 20 in ten minutes), `502 voice_failed`, `503 voice_off` |
| `GET /voice/reply/:task_id` | | the finished answer spoken (`audio/mpeg` or `audio/wav`), at most 1500 characters cut at a sentence; `404 not_found`, `409 not_ready`, `429 busy` (30 in ten minutes), `502 voice_failed`, `503 voice_off` |

Rules:

1. The length is read from the file (the WAV data chunk, the MPEG-4 movie header), never taken from
   the phone; a file whose length cannot be read is refused.
2. Hearing does nothing with the words. The phone puts them in the Ask box for the owner to check or
   change, and they are sent only by his `POST /ask`. Nothing heard here answers an approval or a
   question: spoken approvals are not possible from the phone (approvals stay a tap and Face ID). Words
   that sound like a yes are shown with a note that saying it approves nothing.
3. A card number heard is removed from the words before they leave the computer.
4. The phone fetches a spoken answer with the bearer header (expo-audio `headers`), never with the
   token in the address. It is read only for a request made by voice, when the owner turned "Read
   answers aloud" on.
5. `PHONE_VOICE=voicebox` reads WAV only: an Android recording gets `422 not_heard`.

## onboard (2026-12-13, lane onboard, D-164)

"Paste your website, live in minutes" and "test call from the app", without breaking invariant 2: the
receptionist says only what is in the business file, and a fact gets there only by the owner's Accept of its
exact value. Server: `src/owner/phone_api/routes_onboard.ts`, `src/services/onboarding/`,
`src/adapters/website/`, `src/domain/onboarding/{site_address,robots,html,hours_text,extract,setup}.ts`,
migration 0025. App: `mobile/src/screens/{SetupScreen,ImportWebsiteScreen,PracticeCallScreen}.tsx`,
`mobile/src/api/onboard.ts`. Built and tested in simulation (`tests/integration/phone_api/onboard.test.ts`;
the website is a table, nothing is fetched in tests). `/healthz` versions are unchanged (`[1, 2]`): an older
computer answers these routes `404 not_found`, shown as an error with a retry.

| Method and path | Body | Answer |
|---|---|---|
| `GET /onboard/setup` | | `SetupView` |
| `GET /onboard/import` | | `ImportView` with `on` (the newest reading and its facts; `import: null` before any) |
| `POST /onboard/import` | `{ "address": string }` (3 to 300 characters) | `ImportView` with `skipped`; `422` with a plain `message` and `error` one of `bad_address`, `blocked_address`, `dns_failed`, `robots_refused`, `robots_unreachable`, `nothing_read`, `file_unreadable`; `503 import_off` (reading websites is off on the computer: `ONBOARD_WEBSITE=on` turns it on); `409 busy`. Up to a minute: the app waits 75 s |
| `POST /onboard/facts/:id/accept` | `{ "path": string, "value_json": string }` exactly as shown | `{ fact: WebsiteFact, note: string }` (`note`: the receptionist uses it after its next restart); `409 changed` (not the bytes shown), `409 not_open`, `404 not_found`, `409 client_file` (the computer names the client's own file, which only `pnpm onboard --client-file` writes), `422 invalid` (the whole business file would not load with it), `409 busy`, `409 missing` |
| `POST /onboard/facts/:id/reject` | | `{ fact: WebsiteFact }`; `409 not_open`, `404 not_found` |
| `GET /onboard/practice` | | `{ on: boolean, questions: { name, question }[], note: string }` |
| `POST /onboard/practice` | `{ "name": string }` (a name from the list) | `PracticeCall`; `404 not_found`, `503 practice_off`, `409 busy`, `502 practice_failed`. Several seconds: the app waits 150 s |

```ts
type SetupStep = {
  key: "business" | "hours" | "service_area" | "phone_line" | "connections" | "pairing" | "alerts";
  title: string;
  state: "done" | "todo" | "unknown";   // "unknown": the source could not be read; never shown as done
  detail: string;                        // plain words
  optional: boolean;                     // connections only; complete ignores it
  action: "import" | "practice" | "connections" | "pairing" | "alerts" | "none";
};
type SetupView = { steps: SetupStep[]; done: number; total: number; complete: boolean };
type WebsiteFact = {
  proposal_id: string; path: string; title: string;
  value_json: string;        // canonical JSON: what Accept writes, byte for byte
  shown: string;             // the value in plain words
  now: string;               // what the business file says now; "Not known"
  quote: string;             // the words on the page (or in its structured data) it was read from
  source_url: string;        // the page
  state: "proposed" | "confirmed" | "declined" | "superseded";
  created_at: string;
};
type WebsiteImport = {
  import_id: string; address: string; state: "done" | "failed";
  outcome: string | null; failure_words: string | null;
  pages: { url: string; result: string }[];   // result: read, read_start_only, robots_refused, or a fetch refusal
  facts: number; used_model: boolean; finished_at: string | null;
};
type ImportView = {
  import: WebsiteImport | null; facts: WebsiteFact[];
  on?: boolean;                                                   // GET
  skipped?: { path: string; why: "already_in_file" | "waiting_on_you" | "not_valid" | "not_storable" }[]; // POST
};
type PracticeCall = {
  practice: true; name: string; question: string;
  lines: { who: "caller" | "receptionist"; text: string }[];   // in order; the app shows them one by one
  wrong: number; note: string;                                  // note: "Practice only: ... Nothing reached a phone line or a customer ..."
};
## livecalls (2026-12-13, lane livecalls, D-165)

The live call feed and the owner's word into a call or chat, missed-call text-back, and a reply by text from a
thread. Served on the same base as v2 (`/healthz` still answers `versions: [1, 2]`); a computer from before this
section answers `404 not_found` on every route below, and the app says so. Code:
`src/owner/phone_api/routes_livecalls.ts` (the feed is `src/services/office/live_feed.ts`, text-back
`src/services/owner/text_back.ts`).

The owner's word never reaches a call directly. Each act is a row in `live_call_requests`; the receptionist reads
it at the call's next turn (a voice call: when the caller next stops talking, or after the silence prompt; a web
chat: at the visitor's next message, or the chat page's poll every 5 seconds), checks a line again with its own
spoken-claims guard, and records the outcome. So every act answers `state: "waiting"`, and the call's view says
later whether it was `said`, `refused` (with `reason`) or `not_reached` (the call ended first). Nothing here is
a real call or text while the computer is in simulation.

| Method and path | Body | Answer |
|---|---|---|
| `GET /live` | | `{ "calls": LiveCall[] }`: calls and chats in progress, newest first (a call with no new turn for 15 minutes, or older than 2 hours, is not listed) |
| `GET /live/:id?after=<seq>` | | `LiveCallView` with only the turns after `after` (default 0); `400 bad_request`, `404 not_found` |
| `POST /live/:id/callback` | | `{ "request_id", "task_id", "state": "waiting" }`: a callback task "You said you'd call them back now", and the receptionist tells them someone will call shortly, says goodbye and ends the call; `409 not_live`, `409 no_number`, `409 already_asked` |
| `POST /live/:id/say` | `{ "text": string }` | `{ "request_id", "state": "waiting" }`; `400 bad_request`; `422 bad_words` with `reason` (`empty`, `too_long` (over 300), `bad_characters`, `holds_card`, `unconfirmed_figure`); `409 not_live` |
| `POST /live/:id/take-over` | | web chat only: the receptionist says someone from the team has joined and stops answering; the owner's lines (`/say`) go to the chat; `409 not_chat`, `409 already_asked`, `409 not_live` |
| `POST /live/:id/hand-back` | | web chat only: the receptionist answers again; `409 not_held`, `409 not_chat`, `409 not_live` |
| `GET /text-back` | | `TextBack` |
| `POST /text-back` | `{ "on"?: boolean, "sending"?: "owner_approves_each" \| "automatic" }` (at least one) | `TextBack`; `400 bad_request` |
| `POST /text-back/words` | `{ "body": string }` (1 to 1000) | `TextBack` (saving is the owner's approval of these words); `422 bad_words` with `problems` and `message` (must name `{{business_name}}` and `STOP`, no card number); `409 not_saved` |
| `POST /inbox/:contact_id/reply` | `{ "body": string }` (1 to 1000) | `{ "approval_id": "message:<id>", "state": "awaiting_approval", "body", "in_reply_to" }`: a text draft to the contact's number in reply to their last text, waiting in Approve like any message; `404 not_found`, `409 nothing_to_reply_to` (they never texted), `409 opted_out` (they replied STOP), `422 no_address`, `422 bad_words`, `503 opt_out_unknown` (nothing drafted) |

Every refusal carries `error` and a plain `message` to show as it is.

```ts
type LiveCall = { id: string; channel: "call" | "web_chat" | "sms"; started_at: string; last_at: string;
  from: string | null; contact_id: string | null; contact: string | null; urgent: boolean; simulated: boolean;
  intent: string /* one line read by code from what the call stored: never a model's guess */;
  taken_over: boolean /* the receptionist has put the owner in this web chat */ };
type LiveCallView = LiveCall & { live: boolean; ended_at: string | null; intent_lines: string[];
  turns: { seq: number; role: "caller" | "assistant"; text: string; at: string }[]; // card numbers masked
  last_seq: number /* poll again with ?after=last_seq */;
  requests: { id: string; kind: "say" | "wrap_up" | "take_over" | "hand_back"; text: string | null; at: string;
    state: "waiting" | "said" | "refused" | "not_reached"; reason: string | null; reason_words: string | null }[];
  can: { callback: boolean; say: boolean; take_over: boolean; hand_back: boolean } };
type TextBack = { on: boolean; sending: "owner_approves_each" | "automatic";
  words: { body: string; version: number } | null; starter: string /* suggested words, never sent unsaved */;
  wait_minutes: number | null; quiet_hours: { start: "HH:MM"; end: "HH:MM" } | null;
  waiting: number /* text-backs waiting for the owner's yes */; blockers: { code: string; words: string }[] };
```

Rules:

- The paths an import may propose: `business.name`, `locale.default_country`, `website.contact.phone_e164`,
  `website.contact.email`, `website.contact.address`, `hours.weekly`, and `topics.` `hours`, `services`,
  `service_area`, `emergency_policy`, `estimate_process`, `payment_methods`, `delivery`, `returns`,
  `warranty`. Never the transfer number, prices, limits or retention. A topic's value is
  `{ answer, approved_by: "owner, from the website", approved_on }`.
- What the pages do not state plainly is not proposed: it stays unknown. Hours that could be read two ways
  ("9-5" with no am or pm, "by appointment", "24 hours", a day named but not read) are not proposed.
- Reading: https on port 443 only, a public name (no IP literal, no local names), robots.txt first (a missing
  file allows; one that cannot be reached allows nothing), same site only (`www.` aside), at most 8 pages,
  1 MiB a page, 4 MiB and 60 s in all, 10 s and 3 redirects a page, no compressed answers. Every hop's name is
  resolved once; every address it gives must be public or nothing is read; the connection goes to exactly that
  address (DNS rebinding cannot swap it). The User-Agent names `GandalfSetup`.
- A model reads nothing unless `ONBOARD_MODEL_READ=on` on the computer; then it may only point at words on a
  page. A pointer is kept only when the words are on that page and the fixed rules read a value from them.
- An import never replaces a fact the owner is answering elsewhere (an open proposal from `pnpm onboard`, the
  assistant or the unanswered page); a newer import's fact replaces the older import's open fact at the same path.
- A practice call is a scripted simulation in a child process with no database and no secrets, reading the
  business file as it is on disk now (so a fact just accepted is heard at once); no real model, no carrier.
- The phone polls: `GET /live` every few seconds while that screen is open, `GET /live/:id?after=` every 2
  seconds while a live call is open, and stops when `live` is false. There is no server push for a live call.
- The phone asks Face ID before the owner's first act into a call (the computer does not enforce it).
- A line is text only, at most 300 characters, and never a price or figure the call has not confirmed: send
  that in a quote. The computer checks it, and the receptionist checks it again before saying it.
- Text-back is off until the owner turns it on, and each text waits for his yes unless `sending` is
  `automatic`. Either way the follow-up engine keeps quiet hours, STOP and consent, sends at most one text per
  missed call, never for an urgent call, and does not text a caller who spoke and left a lead or callback. A text is `sent` only when the carrier says so.
## quotes (2026-12-13, lane quotes, D-166)

The estimate builder, templates, draft-for-me and the customers' answers on the estimate link. Every
total comes from the computer's pricing (`src/domain/pricing/`); the phone adds nothing up. Money is
`{ minor, currency }`; a markup is basis points (`1250` is 12.5 percent).

A `BuilderLine` is `{ item_code: string | null, description, quantity, unit, unit_price_minor: number |
null, markup_bps: 0..100000, tax_class: "standard" | "exempt" }`. A price book line names its code and
sends `unit_price_minor: null` (its price is the price book's; a price sent with a code is refused). An
own line (`item_code: null`) needs a description and a price. A `DraftLine` is a `BuilderLine` plus
`book_price: Money | null`, `status: "priced" | "needs_price"` and `note: string | null`.

| Method and path | Body | Answer |
|---|---|---|
| `GET /quotes/price-book?q=` | | `{ currency, items: [{ code, description, unit, price: Money, tax_class }] }` (active items; never the cost) |
| `GET /quotes/subjects/:contact_id` | | `{ leads: [{ id, job_type, status }], jobs: [{ id, lead_id, job_type, status }] }` (open leads, jobs not cancelled); `404 not_found` |
| `POST /quotes/price` | `{ lines: BuilderLine[1..60] }` | `{ lines: [{ description, unit, quantity, unit_price, markup_bps, amount }], subtotal, tax_status, tax, total }`; `400 bad_request`, `404 not_found` (a code not in the price book), `422 invalid_input` (a line that needs a price, a markup past `pricing.max_markup_percent`, a bad quantity) |
| `POST /quotes` | `{ contact_id, lead_id?, job_id?, product_request_id?, title, notes?, terms?, valid_until?: "YYYY-MM-DD" \| "", lines }` (one subject at most) | `{ estimate_id, number, version: 1, total, tax_status }` (a draft); the refusals of `/quotes/price`, and `404`/`409` for a subject that is not the contact's |
| `POST /quotes/:id/revise` | `{ version, title, notes?, terms?, valid_until?, lines, reopen?: boolean }` | as `POST /quotes`, the new version; `409 changed` when `version` is not the newest. `reopen` makes a new draft version of an approved or sent estimate; terms left out are kept |
| `GET /quotes/:id/edit` | | `{ estimate_id, number, version, state, contact_id, currency, title, notes, terms, valid_until, lines: DraftLine[] }` (price book lines at today's price) |
| `GET /quotes/:id/preview` | | the customer's view: `{ business, number, version, title, notes, terms, lines: [{ description, unit, quantity, unit_price: Money \| null, amount }], subtotal, tax_status, tax, total, valid_until, version_hash, link: string \| null, link_state: "links_off" \| "ready" \| "not_sent" }`. A marked-up line has `unit_price: null` |
| `GET /quotes/templates` | | `{ templates: [{ id, name, title, lines: number, updated_at }] }` |
| `POST /quotes/templates` | `{ estimate_id, name: 1..80 }` | `{ template_id }`; `409 not_allowed` (the name is taken, case ignored) |
| `GET /quotes/templates/:id` | | `{ id, name, title, terms, lines: DraftLine[] }` |
| `POST /quotes/templates/:id/archive` | | `{ template_id }` |
| `POST /quotes/draft` | `{ words: 3..2000 }` | `{ title, lines: DraftLine[], questions: string[], source, note }`; `400 bad_request`, `409 no_price_book`, `422 bad_words`, `502`/`504 draft_failed`, `503 drafter_off` |
| `GET /quotes/answers?unseen=1` or `?estimate_id=` | | `{ answers: [{ id, estimate_id, estimate_number, estimate_title, version, kind: "accepted" \| "question", signer_name, question, answered_at, outcome: "applied" \| "stale" \| "question" \| null, detail, seen }] }` |
| `POST /quotes/answers/seen` | `{ ids: uuid[1..100] }` | `{ seen: number }` |

Rules:

1. Nothing is saved by `/quotes/price`, `/quotes/draft` or a template read. Sending stays
   `POST /estimates/:id/send` (approval, Face ID, Approve for text and email).
2. Draft-for-me sends the model only the price book's codes, descriptions and units and the owner's
   words (card numbers removed): never a price, a cost or a customer. A proposed code that is in the
   price book becomes a priced line at the price book's price with no markup; anything else comes back
   `needs_price` with no price. A proposal is never saved until the owner creates the estimate.
   `OWNER_ESTIMATE_DRAFTER=anthropic` with `ANTHROPIC_API_KEY` turns it on; off by default.
3. The estimate link: once an estimate is sent, its message carries
   `<website.address>/e/<token>`. The token names one version of one estimate and an end time
   (`website.estimate_link_days`, default 30, and never past the estimate's last day), signed with
   `SITE_LINK_SECRET`. The customer types their name and ticks that they agree, or asks a question.
   The record keeps the name, the time, a keyed hash of the address and the SHA-256 of the exact
   version shown. A changed, expired, closed or altered link is refused.
4. The site writes the answer only. The computer applies it the next time the owner's lists or the
   estimate are read (`GET /estimates`, `GET /estimates/:id`, `GET /quotes/answers`, the admin pages):
   `applied` when the version is still the newest, still sent and in date, with the same hash;
   otherwise `stale` with the reason. The lead is not marked won by this (that step is the owner's).
5. `GET /estimates/:id` gains `terms: string | null`. Push links gain the tab `quotes`
   (`id`: the estimate) for a new answer; body "A customer answered an estimate."
6. D5: a typed name, a tick and the recorded time are enough for now. Ask counsel before the first real
   customer accepts this way.
## reviews (2026-12-13, lane reviews, D-167)

Same base, token, error shape, time and money rules as v1 (money is `Money`, integer minor units with
a currency; times are UTC ISO strings; the business zone only decides where a week or month begins).
Built and tested in simulation only (`tests/integration/phone_api/reviews.test.ts`, a fake Google
Business Profile). A server older than this section answers `404` for these routes; the app then shows
its error view on Reviews and Reports.

**Google reviews** are a fourth connection, `google_business` ("Google reviews"), in `GET /connections`
with uses `read_reviews` and `reply_reviews` (both need Google's one scope `business.manage`).
`Connection.settings` gains `business: string | null` (the business whose reviews are read; set by
`pnpm connect locations`). Connecting is done on the computer (`pnpm connect google_business`), never
from the phone, and it starts off. **Gandalf never replies by itself**: every reply waits in
`/approvals` as kind `review` (id `review:<uuid>`, `needs_face_id: true`, `payload` = exactly the words
that are posted), and a yes posts only while `reply_reviews` is on.

```ts
type ReviewWaiting = {
  approval_id: string;            // "review:<uuid>": answer it with POST /approvals/:id
  payload: string; payload_sha256: string;   // identical to the /approvals entry
  written_by: "code" | "owner"; styled: boolean;   // styled: his writing style changed code's words
  expires_at: string;
};
type Review = {
  id: string; reviewer: string | null; rating: 1 | 2 | 3 | 4 | 5 | null; comment: string | null;
  written_at: string;
  reply: { comment: string; at: string | null; state: "PENDING" | "APPROVED" | "REJECTED" | null } | null;
  needs_you: boolean;             // 1 or 2 stars, not yet seen and not answered: also pushed
  waiting: ReviewWaiting | null;
};
type ReviewsView = {
  connection: { state: ConnectionState; reading: boolean; can_reply: boolean;
                business: string | null; connect_command: string };
  summary: { total: number; average_tenths: number | null;   // 43 = 4.3 stars
             low_waiting: number; replies_waiting: number; unanswered: number; last_read_at: string | null };
  reviews: Review[];              // newest first, at most 100
  can_reach_providers: boolean;
};
type ReportRow = {
  key: string;                    // the period's first local day, YYYY-MM-DD
  label: string;                  // "Week of Mon 7 Jan", "January 2030"
  starts_at: string; ends_at: string; partial: boolean;   // partial: the current one, counted to now
  calls: { answered: number; missed: number; simulated: number };
  leads: { total: number; phone: number; website: number; email: number; other: number;
           sources?: { source: string; count: number }[];   // lane leadintake, below
           estimate_sent: number; became_job: number;
           to_estimate_pct: number | null; to_job_pct: number | null };
  estimates: { sent: number; accepted: number };
  money: { invoiced: Money[]; paid: Money[] };   // one per currency; empty when none
  response: { median_minutes: number | null; answered: number; waiting: number; words: string | null };
};
type Report = { period: "week" | "month"; timezone: string; rows: ReportRow[];   // oldest first
                overdue: { count: number; sums: Money[] }; as_of: string };
type WeeklyBrief = { enabled: boolean; weekday: 0 | 1 | 2 | 3 | 4 | 5 | 6;   // 0 is Sunday
                     at: string;   // "HH:MM", business time
                     timezone: string; when_words: string; next_at: string | null; last_sent_at: string | null };
```

| Method and path | Body | Answer |
|---|---|---|
| `GET /reviews` | | `ReviewsView` |
| `POST /reviews/:id/seen` | `{}` | `{ seen: true, already: boolean }`; `404 not_found` |
| `POST /reviews/:id/write` | `{}` | `{ review: Review }` with code's reply waiting; `409 already_waiting`, `404 not_found` |
| `POST /reviews/:id/reply` | `{ "text": string, "replacing": { "approval_id", "shown_sha256" } \| null }` | `{ review: Review }` with the owner's words waiting (the old reply is withdrawn); `409 changed` (the reply shown is not the one waiting), `422 bad_reply` (empty, over 4096 bytes, a card number, control characters) |
| `GET /reports?period=week\|month&count=1..26` | | `Report` (8 weeks or 6 months by default); `400 bad_request`, `409 bad_timezone` |
| `GET /reports/weekly-brief` | | `{ settings: WeeklyBrief, preview: string \| null }` (the words it would send now) |
| `POST /reports/weekly-brief` | `{ "enabled": boolean, "weekday": 0..6, "at": "HH:MM" }` | `{ settings: WeeklyBrief }`; `422 bad_day \| bad_time \| bad_timezone` |

Rules:

1. A reply is answered only through `POST /approvals/:id` with the digest of the words shown; the phone asks
   for Face ID first. `approved` means Google took it; Google moderates replies, so `reply.state` is
   `PENDING` until Google says otherwise. `refused` with Google reviews off or "Post replies" off.
2. Changing the words makes a new reply with a new `approval_id` and hash; the old one can no longer be
   approved. Code writes one reply per review by itself (in his style when on); `write` asks for another.
3. A low rating (1 or 2 stars) with no reply is `needs_you` until `seen` or a reply is posted; it is pushed
   once as "A low Google review needs you." (link tab `reviews`, id the review's id).
4. Report figures are counted on the computer by SQL, never by a model. Demo (seeded) records are left out.
   `calls` are inbound phone calls (a website form is not a call); `answered` is ended by either side,
   transferred or at the length limit, `missed` is voicemail or a failure; a call under way is in neither.
   `response` is minutes from a lead that did not come by phone to the first message sent to that person
   (the median; `waiting` have none yet). `overdue` is as of now.
5. The weekly brief is off until set. It is sent once at the chosen business day and time as a `briefing`
   event (so it shows in the app's events and is pushed as "Your brief is ready." when push is on), with
   last week's figures and counts of what waits; no names, no customer's words. Weeks missed while the
   computer was off send one brief, not one each.

## field (2026-12-13, lane field, D-168; written at integration 2026-12-14)

The owner's job notes, and a replay key on the safe actions the phone may queue while the computer
can't be reached. Server: `src/owner/phone_api/routes_field.ts`, `src/services/owner/job_notes.ts`,
`src/services/owner/phone_idempotency.ts`; migration 0029 (`owner_job_notes`,
`owner_agent_phone_idempotency`). Phone: `mobile/src/api/field.ts`, `mobile/src/offline/`.

```ts
type JobNote = { id: string; job_id: string; text: string; source: "typed" | "voice"; at: string };
type JobNoteAdded = { note_id: string; job_id: string; at: string };   // ids and the time, never the words
```

| Method and path | Body | Answer |
|---|---|---|
| `GET /jobs/:id/notes` | | `{ notes: JobNote[] }` (newest first, at most 200) |
| `POST /jobs/:id/notes` | `{ "text": string, "source"?: "typed" \| "voice" }` (`typed` by default) | `201 JobNoteAdded`; `400 bad_request`, `404 not_found` (no such job), `422 bad_words` (a card number, a control character, or not 1 to 2000 characters after trimming) |

The header `Idempotency-Key: <16 to 64 of A-Z a-z 0-9 - _>` is accepted on these six safe actions only:
`POST /jobs/:id/notes`, `POST /jobs/:id/photos`, `POST /tasks/:id/close`, `POST /stock/intake`,
`POST /inbox/:contact_id/draft` (the draft still waits in Approve) and `POST /alerts/:id/ack`.
Since 2026-12-19 also the four of section "jobsched" below (a checklist line added, a tick, clock in,
clock out).

Rules:

1. The first request with a key claims it for this phone. A 2xx answer is kept for seven days and given
   back to a later request with the same key, route, parameters and body, with the header
   `idempotent-replay: true`; nothing is done again. A multipart body is compared without its random
   boundary.
2. An error answer is not kept. The key is freed only when nothing was written: a 4xx frees it, except from `POST /stock/intake` after its item was written; a 5xx keeps it claimed (a retry gets `in_progress`, then `unsure`, never a second run), except the job photo's `503 photos_off`, which is refused before any write and frees it (FL-332).
3. The same key with anything else different: `422 key_reused`. While the first request is still running:
   `409 in_progress` with `retry-after: 5`. A claim whose request never finished (the computer stopped in
   the middle, over two minutes ago): `409 unsure`, and the action is not done again; the owner looks.
4. A key on any other route: `400 not_replayable` ("Do it while connected"). Money, approvals and
   anything behind Face ID are never queued. A malformed key: `400 bad_request`.
5. The kept answer leaves out word fields (`body`, `text`, `caption`, `words`, `owner_words`), so the
   replay record holds ids and fixed words only; a replayed answer is the first one without them.
6. A voice note is heard by `POST /voice/hear` first and sent here only after the owner read and
   confirmed the words (`source: "voice"`). Notes are never shown to a customer and are erased with the
   job's contact.
7. On the phone: the read cache keeps the last answers for Today, Inbox and threads, Jobs and each job
   with its notes, Contacts, Tasks and Alerts (and photos already seen), sealed with AES-256-GCM under a
   key in the Keychain / Keystore, shown only while the computer can't be reached, always with "Offline,
   last updated ...", and cleared on unpair. The queue sends in order and stops at the first refusal for
   the owner to retry or remove it.
8. Connections (final check V-3): `POST /connections/:name/disconnect` answers `409 busy` with
   `retry-after: 60` when another program holds the sign-in's lock past the wait; nothing was revoked,
   removed or recorded. A Google connect now holds the Google-wide lock while it saves (V-2).

## chats (2026-12-19, lane phoneroutes, D-177)

The phone's past chats with the assistant, so that the drawer's Recent list survives closing the app
(FL-301) and a chat can be read again when it is opened (FL-302). Read only, behind the paired phone's
token like every route but `/healthz` and `/pair`. Server: `src/owner/phone_api/routes_ask.ts`,
`src/services/owner/agent_conversations.ts`; no migration (a chat is the tasks that share a
`conversation_id`). Phone: `mobile/src/api/chats.ts`, `mobile/src/session/ChatContext.tsx`.

```ts
type AskConversation = {
  id: string;            // the conversation_id to send with POST /ask to go on in this chat
  title: string;         // the first question as one line, at most 80 characters, card numbers removed
  last_at: string;       // the newest turn's end, or its start while it runs (ISO 8601 UTC, milliseconds)
  turns: number;
  state: AskTask["state"]; // the newest turn's
};
type AskTurn = {
  task_id: string; text: string; asked_at: string;
  state: AskTask["state"]; reply: string | null; finished_at: string | null;
};
```

| Method and path | Query | Answer |
|---|---|---|
| `GET /ask/conversations` | `limit` (1 to 50, 20 by default), `before` (the last answer's `next_before`) | `{ "conversations": AskConversation[], "next_before": string \| null }`, newest activity first; `400 bad_request` (a limit out of range, a marker not made by this route, any other query) |
| `GET /ask/conversations/:id` | | `{ "conversation_id": string, "turns": AskTurn[], "more": boolean }`, oldest turn first; `404 not_found` |

Rules:

1. Only chats in which the phone asked something (`POST /ask`, source `owner_phone`) are listed or
   opened. A chat typed on the computer's page or terminal, a spoken one, a routine's run and a standing
   task are not the phone's chats: they are not listed, and their id answers `404` (FL-350). Every phone
   paired to this computer sees the same chats (one owner).
2. `next_before` is `<last_at>_<id>` of the page's last chat, or `null` when there is no older chat. It
   is a marker, not a snapshot: a chat that gets a new turn between two pages moves to the front and may
   be seen on both, never skipped. Chats with the same `last_at` are ordered by id.
3. `GET /ask/conversations/:id` answers the newest 100 turns; `more: true` says older ones were left
   out. A turn carries no steps: `GET /ask/:task_id` has them for one turn. `state` is the same six
   words as `AskTask.state` (anything else the computer has reads `failed`); `reply` is the stored
   answer, or `null` (the phone has fixed words for a turn that stopped, failed or waits for an OK).
4. Every text leaves with card numbers removed, as everywhere in this API.
5. On the phone: the drawer asks for the list each time it opens and shows it merged with the chats of
   this app session (those keep their words in memory). When the computer can't be reached, or is
   older than this route (`404`), the session's chats are listed alone, as before. Opening a chat reads
   it again; if its last turn is `running`, `waiting_owner` or `waiting_approval` the phone polls
   `GET /ask/:task_id` again, so the answer appears in that chat. If the read fails, what the phone
   remembers of the chat stays on screen. Nothing of a chat is written to the phone's storage.

Job note from Home (D-178, FL-307): no new route. Home's "Job note" is a composer with a job picker
(`GET /jobs`) that sends `POST /jobs/:id/notes` with an `Idempotency-Key` (section "field"), the same
queued action as the note box on the job's screen; the assistant is not involved.
## delsafety (2026-12-19, lane delsafety, D-179, D-180)

Additive only; no route is new and no existing field changes meaning. An older app keeps working.

1. `GET /approvals`, kind `message`, two new fields:
   - `can_change_words: boolean`: new words may be written with `POST /messages/:id/change`. It is `true`
     also for a message whose words alone may hold a card number (FL-340): such a message is shown with
     the card replaced by the mark, a yes answers `409 holds_card`, and new words (checked again; a card
     number in them, or one finished with the person's name, is `422 bad_words`) make it approvable. It is
     `false` when the message carries a document, or its address or the person's name may hold a card
     number (only Decline then).
   - `checks: string[]`: what the written-draft check (D-179) found in the words, in the program's words
     (a link to another site, a phone number that is not the business's or this person's, card details,
     gift cards, a wire or money transfer, a payment asked for with no document). The same lines are in
     `payload` under "Look before you approve:", so `payload_sha256` covers them and a yes by that hash is
     a yes that was shown them. Empty: nothing was found.
2. `POST /messages/:id/change` may answer `409 holds_card` ("its address or the person's name may hold
   a card number"): new words cannot mend it; decline it.
3. `GET /today` has `sending_stalled: { count: number, oldest_minutes: number } | null`: messages the owner
   approved that have not gone out after `messaging.stalled_after_minutes` (config/business, default 30).
   A count and the oldest one's age only; never a name, an address or words. The `brief` says it too.
## payments (2026-12-19, lane payments, D-181, D-182)

Online payment of an invoice by link. The computer asks the business's payment provider for a hosted
checkout page for what is still owed (decided in `src/domain/pricing/`, integer minor units with the
currency); the message carrying its address waits in Approve like every other message. The customer
types the card on the provider's page only: no card number, expiry or code ever reaches the computer
or the phone. Off unless Bobby sets `PAYMENTS_PROVIDER` and its key (`docs/runbooks/payments.md`).

`PayLink` is `{ state, available: boolean, amount: Money | null, created_at, expires_at, settled_at:
string | null, seen: boolean }`. `state` is `"none"` (no link, or it was replaced or its message
dropped), `"waiting"` (its message is in Approve), `"approved"` (approved, not delivered yet),
`"sent"`, `"expired"` (lapsed unpaid), `"paid_online"` (paid on the page and recorded on the invoice
as a payment of method `card_online`) or `"paid_unapplied"` (paid on the page and NOT recorded: the
amount or currency differed, or the invoice was paid another way or voided; the owner checks it at the
provider). `available` is true when a provider is set up. `seen` is false while a payment that came in
on it has not been looked at.

| Method and path | Body | Answer |
|---|---|---|
| `GET /invoices/:id` | | gains `pay_link: PayLink` (absent on a computer from before 2026-12-19). Provider events are applied before it is read |
| `POST /invoices/:id/pay-link` | `{ number, total_minor, balance_minor, channel: "sms" \| "email" }` (what the phone saw) | `{ invoice_id, link_id, message_id, amount: Money, expires_at }`; `400 bad_request`; `409 changed` (number, total or balance differ now); `409 invalid_transition` (not issued, or nothing owed); `409 not_allowed` (disputed, currency not kept in hundredths); `409 payments_off` (no provider); `422 invalid_input` (no number or email for the customer); `502 provider_failed` (the provider made no page; nothing is kept) |
| `POST /invoices/:id/pay-link/seen` | `{}` | `{ seen: number }` |

Rules:

1. `needs_face_id`: sending a pay link is an act on what a customer owes; the phone asks Face ID first.
2. One open link per invoice: a new one replaces the old (its unsent message is withdrawn and its
   page closed). Recording a payment by hand, or voiding the invoice, closes the open link too.
3. A page lives 23 hours (the provider's limit is 24). The message says until when.
4. `GET /today` gains a `needs_you` card of kind `invoice` per unseen online payment ("Invoice N was
   paid online", or "An online payment for invoice N needs you"), linked to `money` with the invoice id.
5. Push gains the kind `payment`, body "A payment came in online." (no amount, name or number), link
   tab `money` with the invoice id.
## settler (2026-12-19, lane settler, D-183, D-184)

Same base, token, error shape, time and money rules as v1. An unpaired phone gets `401` on each.

1. Estimate answers are settled by the computer by itself (FL-272): the owner server's day tick and the
   phone API's 60-second tick, so an answer is applied within about a minute while either runs. Reading
   (`GET /estimates`, `GET /estimates/:id`, `GET /quotes/answers`) still settles first, as before. The
   push "A customer answered an estimate." (tab `quotes`) is raised once per answer.
2. `GET /estimates/:id` gains `suggestion: { kind: "mark_lead_won", lead_id, title: "Mark lead won",
   detail } | null`: set while the estimate is accepted and its lead is neither won nor lost; null
   otherwise. Older computers leave it out (read it as null). Nothing is done for the owner.

| Route | Body | Answer |
|---|---|---|
| `POST /estimates/:id/lead-won` | none | `{ lead_id, status: "won" }`; already won answers the same and changes nothing; `409 not_allowed` when the estimate is not accepted, has no lead or the lead was lost; `404 not_found` |
| `GET /usage` | | `Usage` below; `409 bad_timezone` or `409 bad_limits` (fail closed) |

`Usage`: `{ month: { key: "YYYY-MM", starts_at, ends_at }, timezone, calls: { handled, simulated,
web_chats }, messages_sent, model: { assistant: { turns, input_tokens, output_tokens },
receptionist_tokens: null, spend: null }, caps: [{ key, label, used, limit, pct, warn }], warn_at_pct:
80, warning: string | null, as_of }`.

- The month is the calendar month in the business zone (as `/reports`). `calls.handled` counts inbound
  phone calls started this month, not simulated (said apart in `simulated`), not seeded; website forms
  are not calls, website chats are `web_chats`. `messages_sent` counts outbound messages with status
  `sent` by the time sent. `model.assistant` sums the owner assistant's tasks begun this month.
- `receptionist_tokens` and `spend` are always `null` for now: the call path does not record tokens and
  no model price is configured (FL-381). The phone says "Not measured yet", never zero.
- `caps` are the configured call caps (`limits.max_calls_per_day`, `max_calls_per_number_per_day`
  (the busiest number), `max_withheld_calls_per_day`, `max_web_chats_per_day`) over the same rolling 24
  hours and rows the caps count. `warn` is true at or over 80% of the limit; `warning` names every
  flagged cap, fullest first. Today shows `warning` at the top and opens More > Usage.
## jobsched (2026-12-19, lane jobsched, D-185, D-186)

A job's checklist and the time worked on it. The owner's own records, never shown to a customer and
never read by the receptionist. Server: `src/owner/phone_api/routes_jobsched.ts`,
`src/services/office/job_checklists.ts`, `src/services/office/job_time.ts`, `src/domain/jobs/work.ts`;
migration 0032 (`owner_job_checklist_items`, `owner_job_checklist_templates`, `owner_job_time_entries`;
the public role holds no grant on them). Phone: `mobile/src/api/jobsched.ts`,
`mobile/src/screens/parts/JobWork.tsx`. Office: the job page's "Checklist" and "Time on this job"
blocks and `/time-entries/:id`.

```ts
type ChecklistItem = { id: string; label: string; done: boolean; done_at: string | null; position: number };
type JobChecklist = { job_id: string; job_type: string | null; template: { lines: number } | null; items: ChecklistItem[] };
type TimeEntry = { id: string; started_at: string; ended_at: string | null; seconds: number | null; edited: boolean };
type JobTime = {
  job_id: string; worker: "owner"; now: string;
  running: { entry_id: string; started_at: string } | null;
  running_elsewhere: { job_id: string } | null;   // one clock at a time
  total_seconds: number;                            // closed entries only; the running one counts once it ends
  entries: TimeEntry[];                             // newest first, at most 200
};
```

| Method and path | Body | Answer |
|---|---|---|
| `GET /jobs/:id/checklist` | | `JobChecklist` (lines in the owner's order); `404 not_found` |
| `POST /jobs/:id/checklist` | `{ "label": string }` | `201 { item_id, job_id, at }`; `400 bad_request`, `404 not_found`, `422 refused` (empty, over 200 characters, a control character or a card number; or the job already has 100 lines) |
| `POST /jobs/:id/checklist/:item_id/tick` | `{ "done": boolean, "at"?: ISO UTC }` (`at`: when it was ticked; at most two minutes ahead) | `{ item_id, job_id, done, done_at }`; `404 not_found`, `422 refused` |
| `POST /jobs/:id/checklist/order` | `{ "item_ids": string[] }` (every line in view, each once) | `{ job_id, count }`; `409 conflict` (the list changed since it was shown; nothing moved) |
| `POST /jobs/:id/checklist/:item_id/remove` | | `{ item_id, job_id, removed: true }` (kept out of view, not deleted); `404 not_found` |
| `POST /jobs/:id/checklist/template/save` | | `{ job_type, lines }`: the lines in view become the saved list of the job's type (`service_id`); `422 refused` (the job has no type) |
| `POST /jobs/:id/checklist/template/apply` | | `{ job_id, added }`: adds the saved lines the job lacks, after its own; `404 not_found` (nothing saved for the type), `422 refused` |
| `GET /jobs/:id/time` | | `JobTime`; `404 not_found` |
| `POST /jobs/:id/time/clock-in` | `{}` or `{ "at": ISO UTC }` (at most two minutes ahead, seven days back) | `201 { entry_id, job_id, started_at }`; `409 conflict` (a clock already runs, here or on another job), `422 refused` |
| `POST /jobs/:id/time/clock-out` | `{}` or `{ "at": ISO UTC }` (not before the start) | `{ entry_id, job_id, started_at, ended_at, seconds }`; `409 conflict` (no clock runs on this job), `422 refused` |
| `POST /jobs/:id/time/:entry_id/edit` | `{ "started_at": ISO UTC, "ended_at": ISO UTC \| null }` (null only while its clock runs) | `TimeEntry` with `edited: true`; `404 not_found`, `422 refused` |
| `POST /jobs/:id/time/:entry_id/remove` | | `{ entry_id, job_id, removed: true }` (out of the total, not deleted); `404 not_found` |

Rules:

1. Every time on the wire is UTC; the phone and the office show and take wall times in the business's
   zone (`/me` `business.timezone`; UTC when none is set).
2. The answer to a change holds ids, counts and times only, never a line's words, so a replay record
   holds no words.
3. `Idempotency-Key` is accepted on the line added, the tick, clock in and clock out (section "field").
   The phone always sends `at` with a tick, a clock in and a clock out, so a request sent live and the same
   request sent again from the queue are the same bytes. Reorder, remove, templates and corrections are
   never queued (`400 not_replayable` with a key): the phone offers them only while connected.
4. Every change is one row of the audit trail; a correction of time keeps the times before and after.
5. Only the owner is clocked: there is no crew or staff record (FL-392), and no `worker` field is taken.
6. The phone keeps the last checklist and time of a job in its read cache (sealed, as section "field").

## leadintake (2026-12-19, lane leadintake, D-187, D-188)

Additive: older phones ignore the new fields; the phone treats each as optional.

| Method and path | Body | Answer |
|---|---|---|
| `GET /leads` | | each lead adds `source: LeadSource \| null` (null: not recorded) and `source_words: string` (fixed words, "Unknown" when null). Leads of calls screened as spam are left out; nothing is deleted |
| `GET /calls` | | each `CallSummary` adds `spam: SpamReason \| null` (always null on an urgent call) |
| `GET /calls/:id` | | `Call` adds `spam: CallSpam \| null` |
| `POST /calls/:id/block` | none | `{ blocked: true, first: boolean, spam: CallSpam }`: the number this call came from is blocked; its later calls are screened as spam when they end, and this call too when it has ended. `404 not_found`, `422 no_number` (withheld), `409 urgent_call` (an urgent call's number is never blocked from it). A second block answers `first: false` |
| `POST /calls/:id/unblock` | none | `{ blocked: false, first: boolean, spam: CallSpam }`: the block is lifted (kept with `unblocked_at`); calls that were spam only because of it are listed again. `404`, `422 no_number` |
| `POST /calls/:id/not-spam` | none | `{ cleared: true, first: boolean, spam: CallSpam }`: the owner says this screened call is not spam; a block on its number stays. `404 not_found` |
| `GET /reports?period=week\|month` | | each `ReportRow.leads` adds `sources`: leads from lead-notification emails by marketplace or website form, only those above 0. Leads of spam calls are not counted |

```ts
type LeadSource = "phone" | "website" | "email" | "website_form"
  | "homestars" | "angi" | "yelp" | "thumbtack" | "houzz" | "google_lsa";
type SpamReason = "blocked_number" | "repeat_caller" | "spam_phrase";
type CallSpam = {
  reason: SpamReason | null;   // null: not spam (always on an urgent call)
  words: string | null;        // code's words, e.g. "Spam: a number you blocked."
  blocked: boolean;            // the number this call came from is blocked now
  can_block: boolean;          // false on an urgent call or one with no number
};
```

An emergency always wins: a call that was urgent, heard the emergency script, or whose caller said
anything the emergency lexicon matches is never screened, a blocked number included. Screening never hangs
up on anybody: the call is answered as any other and only left out of the owner's lists afterwards.
