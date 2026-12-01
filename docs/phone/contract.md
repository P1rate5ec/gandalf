# The owner phone contract (`owner:phone`)

Plan: `docs/superpowers/plans/2026-11-30-owner-phone-app.md`, Task 3. Decisions D-139 to D-143.
Pinned by `tests/contract/phone_contract.test.ts` (the route table below is parsed by that test: a
route added to the code and not here, or here and not in the code, fails it).

The server is `src/owner/phone/app.ts` (`buildPhoneApp(deps, { host })`), run by
`pnpm owner:phone` (`src/cli/owner_phone_server.ts`). It is owner world only (invariant 1).

## Routes

All bodies are JSON unless noted. "Bearer" means `Authorization: Bearer <device secret>`.

| Method | Path | Auth | Body / answer |
|---|---|---|---|
| POST | `/phone/pair` | code in body | `{code, device_name, key_id, pub}` -> `{device_id, secret, name, key_id}` (D-149: the stored key fingerprint, shown on the phone to compare with the Mac) |
| POST | `/phone/key` | Bearer | `{key_id, pub}` -> `{ok}`; 409 if a different key is registered |
| POST | `/phone/hear` | Bearer | `audio/wav` (16 kHz mono), at most `MAX_WAV` bytes -> `{turn_id, text}` |
| POST | `/phone/say` | Bearer | `{text}`, 1 to 2000 characters -> `{turn_id}` |
| GET | `/phone/events` | Bearer | SSE: `status`, `reply`, `approval`, `file`, `stopped`, `resumed` |
| GET | `/phone/speech/:turn_id` | Bearer | `audio/wav`; 404 after 10 minutes |
| GET | `/phone/files/:id` | Bearer | the file; only ids sent on this device's stream |
| POST | `/phone/approvals/:id` | Bearer | `{decision: "approve" or "decline", key_id?, signature?}` |
| POST | `/phone/stop` | Bearer | `{}` -> `{stopped: true}` |
| POST | `/phone/resume` | Bearer | `{key_id, signature}` over the resume request |
| GET | `/healthz` | none | `{status: "ok"}` |

No other route exists. In particular there is no card route (invariant 6) and no LiveKit token route.

## Auth rules (checked in this order, on every request)

1. `Host` must equal the configured host (`OWNER_PHONE_HOST`) exactly, or the answer is 421
   `wrong_host`. The process binds `127.0.0.1` by default; the phone reaches it through
   `tailscale serve`.
2. `/healthz` needs nothing more. `/phone/pair` needs the one-time pairing code in its body
   (Task 4: 128-bit, 600 s, single use, stored only as SHA-256).
3. Every other route needs `Authorization: Bearer <device secret>`. The secret is compared as
   SHA-256, in constant time, against the one active device (Task 4 `deviceBySecret`). No header,
   another secret, or the secret of a removed device: 401 `unauthorized`.
4. Only failures are counted. A request with the right Bearer is let in on every route, before
   and after any failures, and is never counted (behind `tailscale serve` every request comes
   from `127.0.0.1`, so others' failures must not keep the paired phone, or its Stop, out).
   After five failed authentications in one minute from one address, every later failure from
   that address in that minute (a wrong or missing Bearer, or a pairing request) is 429
   `rate_limited` instead of 401. A right Bearer does not reset the count. Another address is
   not affected.

## Events (`GET /phone/events`)

Server-sent events, one JSON object per `data:` line, named by `event:`:

| Event | Data |
|---|---|
| `status` | `{turn_id, state, label?}`; `state` is one of `heard`, `thinking`, `working`, `didnt_catch`, `idle` |
| `reply` | `{turn_id, text}` |
| `approval` | `{request, what_runs}` (ruling R7): `request` is a string, the exact `canonicalJson` of `{v, approval_id, payload_sha256, summary, tier, nonce, expires_at, device_id}` that the phone signs; `what_runs` is plain text, the action's name, a newline and its exact payload (invisible characters written as `\u{...}`), outside the signed text and bound to it by `payload_sha256` |
| `file` | `{id, name}` |
| `stopped` | `{}` |
| `resumed` | `{}` |

A turn is `say` or `hear`, then `status` `thinking`, then `reply`; `GET /phone/speech/:turn_id`
gives the reply as a WAV. `status` `working` marks progress of the turn's task; `didnt_catch` a WAV
in which nothing was heard; `idle` a turn whose task was refused. An `approval` event goes out for an
open approval of tier 0 to 2 requested while the stream is open (tier 3 is the Mac's). A phone removed
at the Mac stops hearing its stream within five seconds.

## Signed approvals (tier 2)

The phone signs the UTF-8 bytes of the event's `request` string followed by `"\napprove"`, verbatim
(it parses `request` only to show it), with its Secure Enclave
P-256 key (ECDSA over SHA-256, DER, base64 on the wire). `key_id` is the hex of the first 8 bytes of
SHA-256 of the 65-byte X9.63 public key. The server builds `request` from the stored approval row,
never from what the phone sends (no request text is ever read back), and judges expiry by its own
clock. A decline needs no signature.
Fixed vector: `tests/fixtures/phone/approval_vector.json` (its `signed_text` is a `request` string plus
`"\napprove"`). Example event for that vector: `{"request": <signed_text without "\napprove">,
"what_runs": "payment_record\n{\"amount_minor\":125000,...}"}`.

## Error codes

Every error body is `{code}`.

| Status | Code | When |
|---|---|---|
| 400 | `bad_request` | a body that does not match its schema |
| 400 | `bad_audio` | a WAV that is not whole (header and data length disagree, or not RIFF/WAVE) |
| 401 | `unauthorized` | no, wrong or removed device secret |
| 404 | `not_found` | an unknown route, turn, file or approval |
| 409 | `key_conflict` | `/phone/key` with a different key than the registered one |
| 409 | pairing refusals | `bad_code`, `expired`, `used`, `already_paired`, `bad_key` |
| 409 | decision refusals | `bad_signature`, `already_decided`, `expired`, `needs_phone`, `at_the_mac`, `no_device`, `tampered`, `run_not_live`, `not_permitted` |
| 409 | turn refusals | `/phone/say` or `/phone/hear` when the assistant refuses the task (`off`, ...) |
| 413 | `too_large` | a body over its limit |
| 415 | `bad_request` | `/phone/hear` without `audio/wav`, or any body of a type the server does not read |
| 421 | `wrong_host` | `Host` is not the configured host |
| 429 | `rate_limited` | the sixth failed authentication in a minute from one address |
| 429 | `too_many_streams` | a fifth open `GET /phone/events` |
| 501 | `not_built` | `/phone/resume` until plan Task 10 |
| 502 | `voice_failed` | speech to text or text to speech failed |
| 503 | `no_voice` | no voice adapter is configured |
| 503 | `pairing_off`, `approvals_off` | the process was built without pairing or approvals (tests only) |
