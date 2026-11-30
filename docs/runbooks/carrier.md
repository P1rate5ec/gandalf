# The phone line and real messages

**Status: never run against a real phone company or email provider.** Everything here is built
and tested against stand-ins on this machine (`docs/sessions/2026-11-24-lane-carrier.md`). Every
account, number, address and switch below is the owner's to create and to set, and each needs
Bobby's word in the session first (`CLAUDE.md`, invariant 8). With none of it set, nothing is
answered and nothing is sent.

Settings are environment variables; this page names them and never a value. Secrets:
`TWILIO_AUTH_TOKEN`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `BRAIN_API_TOKEN`.

## A. The first real call

1. **Have the brain working first** (`docs/runbooks/staging_call.md`, `production.md`): a real
   model, the business facts, a Postgres database in `DATABASE_URL`. Run `pnpm db:migrate` as the
   owner role (it adds the migrations up to 0017; the carrier's own is 0014), then give the runtime role its grants again
   (`docs/database_roles.md`).
2. **Create a Twilio account** and set a spending limit and alerts in it. Copy its account id and
   auth token into `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`. Check in the account whether
   ConversationRelay has to be switched on or its terms accepted.
3. **Buy a new number** there; never the client's own (A-05). It is `TWILIO_PHONE_NUMBER`, in the
   `+1...` form.
4. **Make a public https address** that forwards to this machine's port 4340 (`CARRIER_HOST`,
   `CARRIER_PORT`), WebSocket upgrades included, path and query unchanged. It is
   `CARRIER_PUBLIC_URL`: `https://` and the host name, nothing after it. Expose no other port: the
   brain and the admin page stay on loopback.
5. **Set** `CARRIER_VOICE=on`. Optional: `CARRIER_TRANSFER_NUMBER` (the one number a call may be
   transferred to; it must equal `handoff.transfer_target_e164`), `CARRIER_VOICEMAIL=on` (the
   consent wording for recordings must be decided first, Q-18 to Q-20), `CARRIER_FALLBACK_MESSAGE`,
   `CARRIER_LANGUAGE`, `CARRIER_TTS_PROVIDER`, `CARRIER_TTS_VOICE`, `CARRIER_MAX_CALLS`,
   `CARRIER_BRAIN_URL` (only if the brain is elsewhere), `CARRIER_SPOOL_DIR`.
6. **Check:** `pnpm preflight --for live`. The line `env.carrier` must be `pass`.
7. **Start** `pnpm brain`, then `pnpm carrier`.
8. **Point the number at it** in Twilio's console, all POST:
   - a call comes in: `CARRIER_PUBLIC_URL` + `/twilio/voice`;
   - call status changes: `CARRIER_PUBLIC_URL` + `/twilio/status`;
   - if the first fails: a fixed message of your own hosted at Twilio, so that a caller hears
     something when this machine is off.
9. **Call it from your own phone.** Listen for the greeting and the disclosure, interrupt it once,
   ask for something, hang up. Then look at the call on the admin page.
10. **If it does not answer,** look at the carrier's log: `request_refused` is a signature, account
    or number that does not match (usually `CARRIER_PUBLIC_URL`); `upgrade_refused` is the same on
    the WebSocket. That the WebSocket is signed over the `wss://` address is the one part of the
    format taken from a third party's account and not from the vendor's pages: the first call
    decides it.
11. **To stop:** stop `pnpm carrier`, or set `CARRIER_VOICE=off` and start it again.

Whoever the brain could not take is in `CARRIER_SPOOL_DIR` (default `var/spool-carrier`):
`pnpm spool:replay --dir var/spool-carrier` turns each into a call and a callback task. A
voicemail's audio stays at the phone company; what is kept here is its id and length.

## B. The first real message, to your own phone only

1. Section A, steps 1 to 4 (`CARRIER_PUBLIC_URL` is where what became of a message is reported; the
   carrier server must be running for that). Check in the account whether your country wants the
   number registered before it may send texts.
2. In the admin page: set quiet hours; make yourself a contact with your own number and record your
   own consent to texts.
3. **Set** `DELIVERY_SINCE` to the present moment (for example `2026-11-25T09:00:00-05:00`): nothing
   made before it is ever sent. Set `DELIVERY_ALLOW_LIST` to your own number and nothing else. Set
   `DELIVERY_OUTBOUND_MESSAGES=on`.
4. Draft a message to yourself (the owner agent's draft, or ask for a confirmation on a call).
   `pnpm deliver --waiting` shows it; `pnpm deliver --approve <id> --by <your name>` is your yes to
   exactly those words (with separate database roles, run this one as the office role:
   `docs/database_roles.md`).
5. `pnpm preflight` (`env.delivery` must be `pass`, limited to a list), then
   `pnpm deliver --dry-run`. It must say `would send` once. Each `would hold` says why.
6. `pnpm deliver`. Once. Then `pnpm deliver --list`: `sent`, and `delivered` when the phone has it.
7. Only after that: `pnpm deliver --loop`, the other switches, and a longer list, one at a time.

## C. The other switches

| What | Settings |
|---|---|
| Texts in (kept, STOP obeyed, the receptionist asked) | `CARRIER_TEXTS`; point the number's "a message comes in" at `/twilio/sms`; `DATABASE_URL` |
| The receptionist's replies to texts | `CARRIER_TEXT_REPLIES`, `CARRIER_TEXT_REPLIES_DAILY_CAP`, `CARRIER_TEXT_REPLIES_DAILY_CAP_PER_RECIPIENT`, `DELIVERY_SINCE`, `DELIVERY_ALLOW_LIST` |
| WhatsApp, in and out | `TWILIO_WHATSAPP_NUMBER` |
| Follow-ups the engine made | `DELIVERY_FOLLOW_UPS` |
| Emergency alerts to the owner | `DELIVERY_OWNER_ALERTS`, `OWNER_ALERT_TO`, `OWNER_ALERT_CHANNEL`, `OWNER_ALERT_SECOND_TO`, `OWNER_ALERT_CHASE_MINUTES`, `OWNER_ALERT_MAX_CHASES`; both numbers on `DELIVERY_ALLOW_LIST`; `pnpm deliver --loop` running; `pnpm alerts --ack` stops it |
| A text to you after each call | `DELIVERY_CALL_NOTES`, `OWNER_ALERT_TO`; that number on `DELIVERY_ALLOW_LIST`; `pnpm deliver --loop` running. One text message (never WhatsApp) a minute or more after a phone call ends, to that number only: the call's note, as on its page. At most 50 in any 24 hours, then one line, "More calls came in. Open the app." It holds a name and a number: they stay on your phone and with the phone company after a person is erased here (Q-64). Not for website forms, chats, texts, the test phone or a simulated call. Needs migration 0019 |
| Email | `RESEND_API_KEY`, `RESEND_FROM` (a domain verified with the provider), `RESEND_WEBHOOK_SECRET` for reports at `/email/status` |
| Limits | `DELIVERY_MAX_AGE_HOURS`, `DELIVERY_DAILY_CAP`, `DELIVERY_DAILY_CAP_PER_RECIPIENT` |
| Everyone, not a list | `DELIVERY_ALLOW_LIST=everyone`, the one word |

## D. When something is `unknown`

The provider was asked and no clear answer came. It may have been sent and is never sent again. A
status report settles it by itself; otherwise look in the provider's own log and call the person.
Nothing in this system resends it, and the database refuses to.
