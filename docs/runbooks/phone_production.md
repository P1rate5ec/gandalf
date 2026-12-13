# Runbook: the phone and the computer in production

From nothing to the Gandalf app on Bobby's phone talking to his computer over Tailscale, and how to
keep it safe: backups, a new token for a phone, a lost phone. The everyday reference (settings,
pairing details, error table) is `docs/runbooks/phone.md`; this one is the order of work.

**Every step is Bobby's.** Accounts (Tailscale, Apple Developer, Google Play, Expo), store uploads,
pairing codes, device tokens and database passwords are his to create and type (invariants 8 and 12).
No agent runs these steps against a running instance.

**What is proven, and where (invariant 9).** The server side is tested in simulation
(`pnpm vitest run tests/integration/phone_api tests/unit/phone_api`) and was run once against a
throwaway local PostgreSQL 16 (Host check, rate limit, request ids, migration gate, SIGTERM;
`docs/sessions/2026-12-13-prodready.md`). The app is tested in Jest and on Expo web with a mock
computer. **Not yet observed:** a store build, a real phone pairing, Tailscale serve in front of the
API, a backup restored. Each of those is a first-time step below, with what to check.

## 0. What you need

| Thing | Who | Note |
|---|---|---|
| The computer (macOS or Linux), always on, with this repository | Bobby | Node 26, pnpm; PostgreSQL 16 or 17 |
| A Tailscale account, Tailscale on the computer and the phone | Bobby | Free tier is enough; same account on both |
| An Expo account and EAS CLI (`npm i -g eas-cli`) | Bobby | Only to build the app; not needed to run it |
| Apple Developer Program (iPhone) and/or a Google Play developer account (Android) | Bobby | Paid accounts: his decision (invariant 8) |

## 1. The computer: database and phone API

1. Database: as `docs/runbooks/production.md` and `docs/database_roles.md`. Then, as the owner role:

   ```sh
   DATABASE_URL="$OWNER_DATABASE_URL" pnpm db:migrate
   pnpm db:grant-runtime      # for both runtime roles; the phone tables stay unreadable to them
   ```

2. Try the phone API by hand first:

   ```sh
   OWNER_DATABASE_URL=... PHONE_API_ALLOWED_HOSTS=<computer>.<tailnet>.ts.net pnpm phone:api
   ```

   It listens on `127.0.0.1:4340` only. Check: `curl -s http://127.0.0.1:4340/m/v1/healthz` gives
   `{"ok":true,...}` and a `x-request-id` header (`curl -si`). If it prints "the database has not had
   every migration", run step 1 again.

3. Keep it running. On macOS, a LaunchAgent; on Linux, a systemd user service. Either way:
   - the working folder is the repository (the pairing key lives in its `var/`);
   - the environment comes from a file only Bobby can read (`chmod 600`), never from the unit file
     itself, never committed;
   - stop is SIGTERM (both send it): requests in flight finish, at most 15 s;
   - restart on failure, with a few seconds' wait.

   A systemd example (Linux), `~/.config/systemd/user/gandalf-phone-api.service`:

   ```ini
   [Unit]
   Description=Gandalf phone API
   After=network-online.target

   [Service]
   WorkingDirectory=%h/gandalf
   EnvironmentFile=%h/.config/gandalf/phone_api.env
   ExecStart=/usr/bin/env pnpm phone:api
   Restart=on-failure
   RestartSec=5
   KillSignal=SIGTERM
   TimeoutStopSec=20

   [Install]
   WantedBy=default.target
   ```

   `phone_api.env` holds `OWNER_DATABASE_URL`, `PHONE_API_ALLOWED_HOSTS` and, if the assistant should
   answer Ask, the model key. Bobby writes it. Then `systemctl --user enable --now gandalf-phone-api`.
   On macOS the same keys go in a LaunchAgent plist (`KeepAlive`, `WorkingDirectory`,
   `EnvironmentVariables` in a plist only he can read).

4. Logs are one JSON line each, on standard output: `phone_api_rate_limited` (warn) and
   `phone_api_request_failed` (error), each with `request_id`, the route's pattern and the method. No
   token, body, query or error message is ever logged. To find a failure the phone reported, match the
   time; the answer's `X-Request-Id` is the same id.

## 2. Tailscale: the only way in from outside

1. Install Tailscale on the computer and sign in. In the admin console, name the machine (the name is
   in its address: `<computer>.<tailnet>.ts.net`) and turn on HTTPS certificates (MagicDNS + HTTPS).
2. Serve the API over HTTPS to the tailnet only:

   ```sh
   tailscale serve --bg --https=443 http://127.0.0.1:4340
   ```

   Never `tailscale funnel` (that opens it to the internet). Never `PHONE_API_HOST=0.0.0.0` for this.
3. Check from another device on the tailnet: `https://<computer>.<tailnet>.ts.net/m/v1/healthz`.
   - `{"ok":true,...}`: good.
   - `wrong_host`: `PHONE_API_ALLOWED_HOSTS` does not hold the name; fix it and restart.
   - Whether Tailscale serve passes the original Host or its own `127.0.0.1:4340` has not been observed
     here; both are allowed by the setting above.
4. Optional: a Tailscale ACL so only Bobby's phone may reach the computer's port 443.

## 3. Build the app

The app's store identity is in `mobile/app.json` and `mobile/app.config.ts`; the build profiles are in
`mobile/eas.json`. Before the **first** store build:

1. **Choose the identifiers.** `app.gandalf.owner` is a placeholder. Change `ios.bundleIdentifier` and
   `android.package` in `mobile/app.json` to a reverse domain Bobby controls (for example
   `com.<company>.gandalf`). They cannot be changed after the app is published under them. Development
   and preview builds add `.dev` and `.preview`, so all three can sit on one phone.
2. **Version and build numbers.** `version` in `app.json` is what people see. `BUILD` in
   `mobile/app.config.ts` holds the iOS build number and the Android version code: raise both by one
   for every upload (the stores refuse a number they have seen).
3. **Check the config offline:** `cd mobile && npm ci --ignore-scripts && npm run check`
   (typecheck, tests, and `config:check`, which prints the identifiers and numbers of each variant).
4. **Build** (Bobby, signed in to his Expo account; EAS may ask to create signing credentials, which
   he does himself):

   ```sh
   cd mobile
   eas build --profile preview --platform ios       # or android: an installable test build
   eas build --profile production --platform all    # store builds
   ```

   `eas.json` has no account, team or key in it; `eas build` asks. `eas submit` uploads to the stores
   when he decides to.
5. **Transport in release builds.** Use the `https://...ts.net` address. A release Android build
   refuses plain `http://` by default, and iOS limits it; plain http to a LAN address is for
   development builds and simulators only.
6. What the store build asks for: the camera (pairing QR, stock photos), Face ID or fingerprint
   (before approving), and vibration (haptics). Microphone, storage, media and overlay permissions are
   blocked (`BLOCKED_ANDROID_PERMISSIONS`). Android backups of the app are off: a restored phone pairs
   again. Apple's export-compliance question (encryption) is answered in App Store Connect by Bobby;
   the app uses only the system's HTTPS and hashing.

## 4. Pair the phone

```sh
pnpm phone:pair --url https://<computer>.<tailnet>.ts.net/m/v1
```

Scan the QR with the app within 10 minutes. Check `pnpm phone:devices` shows the phone, and the app's
Today screen loads. The first pairing makes the pairing key `var/phone_pairing.key` (0600).

## 5. Backups

| What | Back up? | Why |
|---|---|---|
| The database | **Yes**, daily, as the owner role | It holds everything, including each paired phone's token digest (not the token). `pg_dump --format=custom --no-owner --file=gandalf-$(date -u +%F).dump "$OWNER_DATABASE_URL"`. Keep copies off the computer, encrypted (the dump holds customer data). |
| `var/phone_pairing.key` | Not needed | It only checks pairing codes that are open (10 minutes). Paired phones do not use it. Losing it costs nothing: the next `pnpm phone:pair` makes a new one. If it is backed up anyway, treat the copy as a secret (0600, encrypted). |
| `var/job_photos`, `RESALE_DIR` | Yes, with the dump | Photos are files, not rows. |
| The phone | Nothing to back up | The token is in the phone's Keychain/Keystore, which no backup carries; Android app backups are off. A new or restored phone pairs again. |

**Restore** onto an empty database (`pg_restore --no-owner --dbname=...`), then `pnpm db:migrate` and
`pnpm db:grant-runtime`, then start `pnpm phone:api`: its start gate refuses if a migration is missing.
Paired phones keep working after a restore of the same database (their digests come back with it); a
phone paired after the dump was taken must pair again. **Test a restore on a throwaway server before
trusting the dumps**: not yet done for this setup.

## 6. A new token for a phone (rotation)

There is no in-place rotation; a phone gets a new token by pairing again, and the old one ends.

1. `pnpm phone:devices` to find the phone's id.
2. In the app: Settings, "Unpair this phone" (its token stops at once), or on the computer
   `pnpm phone:unpair <id>`.
3. `pnpm phone:pair --url https://...` and scan again. Check `pnpm phone:devices`: the old entry is
   `unpaired`, the new one `active`.

Rotate after the phone was out of Bobby's hands, after a repair, or once a year. To rotate the pairing
key itself: move `var/phone_pairing.key` away and run `pnpm phone:pair`; the running server follows the
new file at the next pairing (no restart).

## 7. A lost or stolen phone

Do these in order, as soon as possible:

1. **On the computer:** `pnpm phone:devices`, then `pnpm phone:unpair <id>` for that phone. Its token
   stops on the next request. If the computer is not at hand, step 2 cuts the phone off the network.
2. **Tailscale admin console:** remove the phone from the tailnet (or expire its key). It can then not
   reach the computer at all.
3. **Apple Find My / Google Find My Device:** lock or erase the phone.
4. **Look at what happened:** `last seen` in `pnpm phone:devices` says when it last called. On the
   computer's record pages, look at approvals and sends since the phone went missing (audit events with
   `via: owner_phone`). A phone that was locked could not approve (Face ID first), but an unlocked phone
   with the app open could (FL-159).
5. Pair the replacement phone (section 4).

## 8. Updating

1. `git pull` (Bobby), `pnpm install --frozen-lockfile`.
2. Stop the service (SIGTERM; requests finish), `pnpm db:migrate` as the owner role,
   `pnpm db:grant-runtime` if the change notes say so, start the service.
3. If `pnpm phone:api` refuses with "the database has not had every migration", step 2's migrate was
   skipped or failed.
4. App updates are new store builds (section 3, numbers raised). An older app keeps working: the
   computer keeps every older field.

## 9. Limits to know

- Rate limits live in one process's memory; a restart refills them (FL-162 note).
- The phone cannot be told apart from another holder of its token; Face ID is the app's own check
  (FL-159).
- On a real phone the platform follows a redirect before the app sees it; the app then refuses the
  answer, but whether the token went along is up to the platform (FL-169).
- `docs/limitations.md` FL-210 to FL-219 lists what this setup has not yet observed.
