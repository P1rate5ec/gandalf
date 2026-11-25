# Lane carrier (2026-11-24): a real phone line and real messages, off by default

Branch `lane/f-carrier`. Builder: Opus. Plan: `docs/superpowers/plans/2026-11-24-finish-features.md`.

## Log

- Start: read the plan, ADR 0001, the Twilio facts in `docs/research/2026-11-12-managed-platforms.md`, the brain's
  HTTP seam, the voice-loop client, the outbox, the follow-up queue and the owner alerts. Vendor wire facts not in
  research were read on the vendor's public documentation pages (cited in the code); no vendor API was called.
- 20:15 The carrier server's calls, relay session, text intake, brain client and settings: `node_modules/.bin/vitest run tests/integration/http/carrier tests/unit/http/carrier --maxWorkers=1` 114 passed (a fake carrier that signs and opens real sockets; one test goes through the real brain app).
- 20:22 Senders (SMS, WhatsApp, email) and the email provider's signed events, on local fakes: `node_modules/.bin/vitest run tests/unit/adapters/messaging --maxWorkers=1`.
- 20:50 The delivery worker, its ledger (migration 0012), owner alerts' chase, text replies, status reports, approvals, retention, `pnpm deliver`, `pnpm carrier`: `node_modules/.bin/vitest run tests/integration/delivery tests/unit/domain/delivery --maxWorkers=1`. Preflight lines: `tests/unit/services/preflight/checks_carrier.test.ts`.

## What works, in simulation only (stand-ins on this machine), with its proving command

Every command is `node_modules/.bin/vitest run <files> --maxWorkers=1`. Nothing here was run against a phone
company, an email provider, a public address or a real Postgres server.

| What | Files |
|---|---|
| Request signatures (the vendor's published vector), the socket's upgrade signature, TwiML with escaping, the relay's messages | `tests/unit/adapters/carrier` |
| WebSocket server side: masking, fragments, ping, close, limits, handshake | `tests/unit/http/carrier` |
| A call from the first ring to the last callback: relay, barge-in and what was heard, keypad, silence, hang-up, transfer taken up or not, fallback, voicemail id, spool; refusals of replays, second sockets, wrong or missing signatures, oversized frames; once through the real brain app | `tests/integration/http/carrier` |
| Texts and WhatsApp in: kept first, once per id, STOP by the existing code, answered in order; replies | `tests/integration/http/carrier/texts.test.ts`, `tests/integration/delivery/replies.test.ts`, `cli.test.ts` |
| SMS, WhatsApp and email senders; errors by kind; keys; the email provider's signed events (published vector) | `tests/unit/adapters/messaging` |
| Delivery: every gate at the moment of sending, two passes at once, crash to `unknown`, retries, caps, dry run, status reports, approvals, alerts chased, erasure and age | `tests/integration/delivery`, `tests/unit/domain/delivery`, `tests/integration/db/retention_coverage.test.ts` |
| Settings by name, preflight lines | `tests/unit/config/carrier_env.test.ts`, `tests/unit/services/preflight/checks_carrier.test.ts`, `tests/integration/cli/preflight.test.ts` |

## What does not

- No real call or message has been made. Latency, voices, the vendor's acceptance of the TwiML and how it names what
  was heard are unobserved.
- That the WebSocket upgrade is signed over the `wss://` address comes from a third party's write-up, not the vendor's
  pages. If it is wrong the upgrade is refused (fail closed) and the first call finds out.
- Exactly-once between two workers is proved on PGlite, which runs one transaction at a time; the advisory lock and
  row locks were not run on a Postgres server.
- The two commands were started as processes by hand on loopback with made-up settings: defaults refuse by name (exit
  1); with voice on, `/healthz` answers, an unsigned request is 403, SIGTERM ends with 0. `pnpm deliver` was not run
  against a database as a process; its parts are tested.
- The vendor documents no idempotency key for SMS: one row, one send is this system's own rule.
- WhatsApp: no templates, so nothing outside 24 hours of the person's last message arrives; it comes back refused.
- A voicemail's audio stays at the phone company; no transcript. Photos in texts are not fetched.
- Calls are in this process's memory: after a restart, a caller still on the line hears the fallback and is spooled.
- A person who texted STOP gets no replies until the owner records an opt-in, even after START (E-23: an inbound
  path writes only the STOP). "Cancel my visit" reads as an uncertain STOP and holds replies until the owner clears it.
- A number the provider says does not exist is not marked on the contact.
- No admin page for approvals or deliveries: `pnpm deliver --waiting`, `--approve`, `--list`.

## Settings, by name (all off or empty by default; `.env.example` was not opened)

`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` (secret), `TWILIO_PHONE_NUMBER`, `TWILIO_WHATSAPP_NUMBER`,
`CARRIER_PUBLIC_URL`, `CARRIER_HOST`, `CARRIER_PORT`, `CARRIER_BRAIN_URL`, `CARRIER_VOICE`, `CARRIER_TEXTS`,
`CARRIER_TEXT_REPLIES`, `CARRIER_TEXT_REPLIES_DAILY_CAP`, `CARRIER_TEXT_REPLIES_DAILY_CAP_PER_RECIPIENT`,
`CARRIER_TRANSFER_NUMBER`, `CARRIER_VOICEMAIL`, `CARRIER_FALLBACK_MESSAGE`, `CARRIER_SPOOL_DIR`, `CARRIER_LANGUAGE`,
`CARRIER_TTS_PROVIDER`, `CARRIER_TTS_VOICE`, `CARRIER_MAX_CALLS`, `RESEND_API_KEY` (secret), `RESEND_FROM`,
`RESEND_WEBHOOK_SECRET` (secret), `DELIVERY_OUTBOUND_MESSAGES`, `DELIVERY_FOLLOW_UPS`, `DELIVERY_OWNER_ALERTS`,
`DELIVERY_ALLOW_LIST`, `DELIVERY_SINCE`, `DELIVERY_MAX_AGE_HOURS`, `DELIVERY_DAILY_CAP`,
`DELIVERY_DAILY_CAP_PER_RECIPIENT`, `OWNER_ALERT_TO`, `OWNER_ALERT_CHANNEL`, `OWNER_ALERT_SECOND_TO`,
`OWNER_ALERT_CHASE_MINUTES`, `OWNER_ALERT_MAX_CHASES`. Used, not new: `BRAIN_API_TOKEN`, `BRAIN_PORT`, `DATABASE_URL`,
`SPOOL_DIR`, `LOG_LEVEL`.

## Rulings

1. A signature proves the sender, not that a request is new: the call's own state and a one-time ticket refuse
   replays and a second socket.
2. What was heard: less when in doubt. A reply answered faster than any voice could have said it is reported unheard,
   so a read-back cannot be confirmed by it.
3. Only a caller's interruption stops words from going out; a turn's stream is always read to its end.
4. A transfer goes only to `CARRIER_TRANSFER_NUMBER`, whatever the brain asks. What the request's hand-off data says
   decides nothing.
5. The brain down: the fixed message and the carrier's own spool. Voicemail needs its own switch.
6. The carrier's port has the engine's `MessageSender` shape, wider (`DeliverySender`: WhatsApp, `unknown`): the
   engine's claim vocabulary is pinned to the narrow one by a test and is untouched.
7. A message goes only after a row for it is committed as `sending`; no clear answer is `unknown`; a database trigger
   refuses to send a settled row again.
8. Holds (switch, list, hours, caps, consent, uncertain STOP) write nothing and are judged again; a refusal for good
   writes a `blocked` row.
9. Queued messages need the owner's approval of exactly those words (`outbound_approvals`); status `approved` set by
   hand is not one.
10. A follow-up is judged again by its engine at delivery and goes only in the same words to the same address.
    `owner_alert` and STOP-confirmation rows are not sent by that path (the alert path and the conversation do).
11. Unset quiet hours hold customers' messages. Emergency alerts pass quiet hours and caps, never the switch or list.
12. The alert's text holds no number and no word of the call. **For the owner:** he may prefer the caller's number in it.
13. A reply to a text needs no consent beyond the text and no quiet hours, has its own caps, and is never tried again.
14. Made-up (seeded) and simulated calls and contacts are never sent to.
15. `pnpm deliver` and the carrier's database need `DATABASE_URL`: the embedded database belongs to the brain.
16. Off is `pass` in preflight, with a code that says off; `--for live` does not require the phone line.
17. Erasing a contact now also cancels an approved message (before, only a waiting one existed).

## Last runs

- 22:00 All touched carrier, delivery, config, boundary, retention and migration tests in one run (34 files, load average
  about 130): 650 passed, 1 failed, a test that waited a fixed time (the oversized frame). It and its like now wait for
  the thing itself; `voice.test.ts` and `alerts.test.ts` then 42 passed. Preflight files: 245 passed.
- Nine mutations by hand: seven killed at once, two survived. Each survivor got a test that was then seen to fail under
  its mutation: an acknowledgement between listing and sending; a call that ended before its socket came. A second socket
  has two guards (the phase and the spent ticket): either alone refuses it, with neither its test fails. An earlier
  version of this line called that survivor "by design"; it had not been checked and was only half true.
- The 34 files were not run again in one go after the timing fixes; the two changed files were.
- `tsc --noEmit`, `biome check .` and `pnpm -s boundaries` clean at each commit of this log's last two.
