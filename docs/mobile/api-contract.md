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
  token (32 random bytes, base64url). The server stores only its SHA-256. `pnpm phone:devices` lists
  paired phones; `pnpm phone:unpair <id>` revokes one.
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
| `GET /healthz` | | `{ "ok": true, "version": 1 }` |
| `POST /pair` | `{ "code": string, "device_name": string }` | `{ "device_id": string, "token": string }` |
| `GET /me` | | `Me` |
| `GET /today` | | `Today` |
| `GET /inbox` | | `{ "threads": ThreadSummary[] }` |
| `GET /inbox/:contact_id` | | `Thread` |
| `GET /approvals` | | `{ "approvals": Approval[] }` |
| `POST /approvals/:id` | `{ "answer": "approve" \| "decline", "shown_sha256": string }` | `{ "outcome": "approved" \| "declined" \| "changed" \| "expired" }` |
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
| `POST /stop-everything` | | `{ "stopped": true }` — ends computer control and running tasks |

## Shapes (TypeScript notation)

```ts
type Money = { minor: number; currency: string };
type Me = {
  device_id: string; device_name: string;
  business: { name: string | null; timezone: string; phone: string | null };
  simulation: boolean;            // true while nothing real can be sent
  drivers: { name: string; state: "on" | "simulated" | "off" }[];
};
type NeedsYou = {
  id: string;
  kind: "approval" | "question" | "callback" | "lead" | "estimate" | "invoice" | "task";
  title: string; detail: string; at: string;
  link: { tab: "approve" | "inbox" | "jobs" | "money" | "ask"; id?: string };
};
type Today = {
  greeting: string;               // e.g. "Good morning" in the business's zone
  brief: string;                  // the daily briefing, plain words, made by code
  needs_you: NeedsYou[];
  appointments: { id: string; contact: string; what: string; starts_at: string; address: string | null }[];
  counts: { calls_today: number; new_leads: number; approvals: number; unpaid_invoices: number };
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
