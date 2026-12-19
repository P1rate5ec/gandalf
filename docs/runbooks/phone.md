# Runbook: the phone API and pairing the Gandalf phone app

The phone app talks to one server on the owner's computer: `pnpm phone:api`
(`src/cli/phone_api_server.ts`, contract `docs/mobile/api-contract.md`). It is the owner's world
only (invariant 1): it has its own port, its own database connection and the owner's assistant,
and nothing of the public receptionist. Everything it can do is **simulation only** today: no real
message, call or payment goes out from it (`docs/limitations.md`, section "2026-12-12: the phone API").

Every step below is Bobby's. No agent runs `pnpm phone:pair`, presses "Pair a phone" on a running
instance, or reads a pairing code or a device token (invariant 12).

## 1. Start it

```sh
OWNER_DATABASE_URL=postgres://<owner role>@127.0.0.1:5432/<database> pnpm phone:api
```

| Setting | Default | What it does |
|---|---|---|
| `PHONE_API_HOST` | `127.0.0.1` | Where it listens. Leave it unless you mean to: `0.0.0.0` opens it to every network the computer is on. |
| `PHONE_API_PORT` | `4340` | Its port. |
| `PHONE_API_ALLOWED_HOSTS` | none | Comma-separated names the phone may use for this computer, such as `<computer>.<tailnet>.ts.net`. The loopback names (`localhost`, `127.0.0.1`, `::1`) and a named `PHONE_API_HOST` are always allowed; any other name gets `421 wrong_host` (FL-161). Required when `PHONE_API_HOST` is `0.0.0.0`. |
| `LOG_LEVEL` | `info` | One JSON line per refused-as-too-many request (`warn`) and per failed request (`error`), each with its request id; never a token, body or query. |
| `OWNER_DATABASE_URL` | none (required) | As for `pnpm owner:server`. |
| `OWNER_BUSINESS_CONFIG`, `SITE_LINK_SECRET`, `RESALE_DIR`, `OWNER_AGENT_*`, `ANTHROPIC_API_KEY` | as `pnpm owner:server` | The assistant behind Ask. Without a model key Ask answers "the assistant is off"; everything else works. |

It refuses to start with `NODE_ENV=production`, and the database must already be migrated
(`pnpm db:migrate`, migration 0019 adds the paired phones). At start it compares the migrations the
code ships with the ones the database has had, and refuses with the missing names (re-review R5).
It stops cleanly on Ctrl-C or SIGTERM: requests in flight finish (at most 15 s), then the assistant
and the database close; a second Ctrl-C stops at once. Each phone may send 120 requests at once and 4
a second after that; past that it gets `429` with `Retry-After` (FL-162). For production use, see
`docs/runbooks/phone_production.md`.

In the test drive (`pnpm testdrive`) it starts by itself on `127.0.0.1:4340` over the fictional
business, and the test drive prints the pairing command to run.

## 2. Pair a phone

**From your assistant page (the usual way, D-175).** On the assistant page that `pnpm owner:server`
(or the test drive) opens signed in, press **Pair a phone**. It shows a QR code, the 8-character code and
the address, all for the phone API at `PHONE_API_PUBLIC_URL` (the test drive sets it to its own phone
API, `PHONE_API_HOST` included). Scan the QR in the app's Pair screen, or type the address in full
(`http://<address>:4340/m/v1`) and the code. Same rules as below: once, 10 minutes, five wrong tries lock.
The button is behind the page's own token and same-origin check, and the owner server listens on
127.0.0.1 only, so only Bobby at this computer can make a code.

**From a terminal:**

```sh
OWNER_DATABASE_URL=... pnpm phone:pair --url <base url>
```

- It prints a QR code and an 8-character code (`ABCD-EFGH`). Open the Gandalf app, choose Pair, and
  scan the QR (or type the address and the code).
- The code works **once**, for **10 minutes**. **Five wrong codes** lock every open code: run
  `pnpm phone:pair` again for a new one.
- The phone gets its own device token, kept in the phone's Keychain / Keystore. The computer keeps
  only the token's SHA-256, so no one can read it back from the database.
- The code is kept only as an HMAC under the pairing key, `var/phone_pairing.key` (or the file named by
  `PHONE_PAIRING_KEY_FILE`). The first `pnpm phone:pair` makes it (mode 0600, its folder 0700);
  `pnpm phone:api` reads it when a phone pairs. Never copy, commit or share it. If it is ever readable by
  others, `pnpm phone:pair` refuses until `chmod 600` is run on it. Deleting it only stops codes not yet
  used; phones already paired keep working. A running `pnpm phone:api` notices a key file that was
  replaced, removed or made readable by others at the next pairing, before it compares the code, so
  no restart is needed (FL-168, closed by re-review R1). The key is written whole and then linked into
  place, so no one ever reads half a key (R6).
- The public and office database roles cannot read the phone tables at all: re-run
  `pnpm db:grant-runtime` for both roles after this change (docs/database_roles.md, statement 9).
- `--url` is the address the phone will use, ending in `/m/v1`. It must be `https://`, or `http://` to
  exactly `localhost` or an IPv4 address in `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`
  or `100.64.0.0/10` (Tailscale). A name such as `10.example.com` needs `https://`. Without
  `--url` it is `http://127.0.0.1:4340/m/v1` (a simulator on this computer).

Which address to give:

| Where the phone is | `--url` |
|---|---|
| A simulator or emulator on this computer | default (iOS simulator); Android emulator: `http://10.0.2.2:4340/m/v1` (start with `PHONE_API_HOST=127.0.0.1`) |
| On the same Wi-Fi, for a test | `http://<computer's LAN address>:4340/m/v1`, with `PHONE_API_HOST=<that address>` |
| Anywhere (recommended) | `https://<computer>.<tailnet>.ts.net/m/v1` through Tailscale, section 3 |

## 3. Reach the computer away from home: Tailscale

Tailscale makes a private network of your own devices; nothing is opened to the internet.

1. Install Tailscale on the computer and on the phone, and sign in to the same account on both
   (an account is Bobby's to create: invariant 8).
2. Keep the phone API on `127.0.0.1` (the default) and let Tailscale carry it, with HTTPS:

   ```sh
   tailscale serve --bg --https=443 http://127.0.0.1:4340
   ```

   This serves `https://<computer>.<tailnet>.ts.net/` to your tailnet only (not `tailscale funnel`,
   which would open it to the internet: do not use funnel for this). Start `pnpm phone:api` with
   `PHONE_API_ALLOWED_HOSTS=<computer>.<tailnet>.ts.net` so the Host check accepts that name.
3. Pair with that address: `pnpm phone:pair --url https://<computer>.<tailnet>.ts.net/m/v1`.
4. Check from the phone's browser: `https://<computer>.<tailnet>.ts.net/m/v1/healthz` shows
   `{"ok":true,"version":1}`. Every other address needs the app's token.

To stop sharing: `tailscale serve --https=443 off` (or `tailscale serve reset`).

## 4. See and unpair phones

```sh
pnpm phone:devices          # id, name, when paired, last seen, active or unpaired
pnpm phone:unpair <id>      # that phone's token stops working at once
```

Unpair a phone that is lost, sold or replaced. The app then shows the pairing screen. The app's own
"Unpair this phone" revokes its token on the computer too (`POST /unpair`). Pair again with
`pnpm phone:pair`.

## 5. What the phone cannot do

Pairing, unpairing, carrier accounts and numbers, the business file, the price book import, the
negotiation policy, deleting a contact, and the computer-control setup stay on the computer
(`docs/mobile/feature-inventory.md`, section 10). Every act that moves money or sends to a customer
asks the phone's Face ID first, and the computer acts only if what the phone showed is still what is
on record.

## 5a. Push alerts and voice (off until you turn them on)

Both are off by default (D-158). The accounts and keys are yours to make; the steps are in
`mobile/README.md` ("Turning on real push", "Turning on voice"). On the computer, start the phone API
with, for example:

    PHONE_PUSH=expo EXPO_ACCESS_TOKEN=<your token> PHONE_VOICE=voicebox VOICEBOX_PORT=4399 pnpm phone:api

Its first line says `push alerts on|off, voice off|voicebox|elevenlabs`. A wrong setting stops it with
the setting's name (never its value). Run `pnpm db:migrate` first (migration 0024), then re-run
`pnpm db:grant-runtime` for both roles so the new push tables are closed to them.

## 5b. Setup: website import and practice calls (D-164)

More > Setup shows what is left to do. **Import from website** is off until you start the phone API
(or `pnpm admin`) with `ONBOARD_WEBSITE=on`; it then reads a few pages of the owner's own public site
(https only, public addresses only, robots.txt kept) and lists each fact with its page and words. Each
Accept writes that exact value into the file `OWNER_BUSINESS_CONFIG` names (the desktop page uses
`ADMIN_BUSINESS_CONFIG`); if that is the client's own `config/business/business.yaml`, Accept is refused
and only `pnpm onboard --website <address> --client-file` writes it. `ONBOARD_MODEL_READ=on` (also needs
the owner's model) lets a model point at words too; off by default. **Practice call** needs nothing
turned on: it is a scripted simulation on this computer. Run `pnpm db:migrate` first (migration 0025).
The receptionist uses accepted facts after its next restart; a practice call hears them at once.

## 6. If something is wrong

| Sign | Cause and fix |
|---|---|
| The app shows the pairing screen | The token was unpaired, or this is another database. Pair again. |
| `pair_refused` | Wrong, used, expired or locked code. Run `pnpm phone:pair` again. |
| Ask says the assistant is off | No model key in the phone API's shell. |
| `phone API: OWNER_DATABASE_URL is missing` | Set it, as for `pnpm owner:server`. |
| `schema is behind` | Run `pnpm db:migrate` (as the owner role). |
| `the database has not had every migration (missing: ...)` | Run `pnpm db:migrate` (as the owner role), then start again. |
| `wrong_host` (421) | The phone used a name not in `PHONE_API_ALLOWED_HOSTS`. Add the name `pnpm phone:pair --url` used, restart `pnpm phone:api`. |
| `rate_limited` (429) | Too many requests at once; the app waits and tries again. Many in a row from a paired phone means something on it is looping: look at the log lines `phone_api_rate_limited`. |
| Settings: "no Expo project yet" | `eas init` has not been run for the app build (mobile/README.md, push step 1). |
| Settings: "isn't sending alerts yet" | The phone API runs without `PHONE_PUSH=expo`. |
| Settings: "alert address stopped working" | Apple or Google dropped the token (app deleted, restored phone). Turn alerts off and on. |
| Test alert `push_failed` | The push service refused: check the access token and the APNs or FCM key in `eas credentials`. |
| Hold-to-talk says voice is off | `PHONE_VOICE` is not set for the phone API. |
| Android: "could not hear that recording" | `PHONE_VOICE=voicebox` reads WAV only; use ElevenLabs for Android, or an iPhone. |
| Import from website: "not set up on your computer" | Start the phone API with `ONBOARD_WEBSITE=on`. |
| Accept says the client's own file | `OWNER_BUSINESS_CONFIG` is unset or names `config/business/business.yaml`. Name a working copy, or run `pnpm onboard --website <address> --client-file` yourself. |
