# Gandalf owner app (iPhone and Android)

The owner's remote control for the Gandalf computer: see what needs you, read every conversation,
approve or decline what Gandalf wants to do, and ask it questions. Built with Expo (SDK 58,
React Native, TypeScript, expo-router). It talks to the computer only through the phone API,
[the contract](../docs/mobile/api-contract.md): v1 as the computer built it, plus every v2 route.

Status (2026-12-13, app 1.2.0): **built and tested in simulation only** (Jest, and Expo web against
the mock computer). It has not been run on a real phone, against a real computer, or with real data.
The mock mirrors the computer's code and contract as read, not a live run against it. 1.2.0 follows
the computer's 2026-12-13 fixes (contract "v1 as built" 17-19 and the v2 updates) and the review's
app findings (m2, m5, n4, n5); some of the computer's changes it expects (`/me` sending, stop
counts, `refused`, `POST /unpair`, a 60-character phone name) were being built at the same time, so
the app reads them defensively.

What is in the app:

- **Today**: everything that needs you in one list, from one call to `/today` (alerts first, then
  approvals folded into one card, what the assistant asks, callbacks and tasks, unanswered caller
  questions, overdue invoices), the brief, today's visits, and tiles for calls, leads, approvals,
  unpaid invoices, alerts not seen and unanswered questions.
- **Inbox**: conversations, with Calls, Contacts and Leads one tap away. A conversation shows the
  drafts waiting for you, with Edit, Drop and Send.
- **Approve**: each approval with the exact words it will send.
- **Ask**: ask the computer; questions the assistant is waiting on are answered here.
- **More**, grouped: People (calls, contacts, leads), Work (jobs with photos and Add a photo,
  visits, tasks), Money (money, estimates, invoices), Stock (stock, add by photo, buyer requests:
  waiting, and approved holds you can let go), Gandalf (unanswered questions, alerts, automations
  with Try it and Run now, settings). A place shows only when the computer's `/healthz` lists its
  contract version in `versions`.

## Layout

```
mobile/
  src/app/          routes (expo-router): (tabs)/ Today, Inbox, Approve, Ask, More; thread/, jobs/,
                    money, stock/, calls/, contacts/, estimates/, invoices/, leads, appointments,
                    tasks, unanswered, alerts, automations, settings, pair
  src/screens/parts/ compose sheet, invoice/estimate lines, photo picker
  src/screens/      the screens the routes show
  src/api/          types.ts (contract shapes), client.ts (typed client), address.ts (where the
                    token may go), pairing.ts (QR), mock.ts and mockPhotos.ts (drawn practice photos)
  src/lib/          format.ts (money, times, labels), approve.ts (hash rule), refusals.ts (plain words),
                    guard.tsx (confirm, then Face ID, then act), photo.ts (resize), photoCache.ts
                    (photos in memory only), base64.ts, biometric.ts, links.ts, moreMenu.ts
  src/session/      pairing storage (secure store), session, live events poll
  src/ui/           theme (light/dark), shared components, AuthPhoto (a photo fetched with the token)
  src/__tests__/    Jest tests
  scripts/screenshots.mjs   Playwright screenshots of every screen in mock mode
  scripts/icons.mjs         draws the icon as SVG and renders the PNGs in assets/
```

Adding a place: add its shapes to `src/api/types.ts`, a method to `GandalfApi` + `GandalfClient` +
`MockGandalf` (mirroring the computer's answers, refusals included), a screen in `src/screens/`, a
route file in `src/app/` (and a `Stack.Screen` in `src/app/_layout.tsx`), and an entry in
`src/lib/moreMenu.ts`.

## Run it

Needs Node (26 is what this was built with) and npm.

```sh
cd mobile
npm ci
npm run start:mock      # practice data, no computer needed
npm start               # real mode: pairs with a computer
```

Scan the QR code Expo prints with **Expo Go** on the phone (same Wi-Fi as this machine, or
`npx expo start --tunnel`). Expo Go includes every native module this app uses (camera, secure
store, local authentication, haptics, crypto), so no custom build is needed to try it. One
limit: Expo Go on iPhone cannot use Face ID for a third-party app, so it falls back to the
passcode; a real build (below) asks for Face ID.

### Mock mode

`EXPO_PUBLIC_GANDALF_MOCK=1` (what `npm run start:mock` sets) swaps the real client for
`src/api/mock.ts`: a pretend computer with a fictional renovation business, simulation on, and
nothing stored. Everything works (approve, ask, switches); state resets when the app reloads.
Unpairing in mock mode shows the pairing screen; any address and any 8-character code connects
back to the practice computer.

Web preview: `npm run web:mock`. The web preview has no secure storage, camera scanning or Face
ID; in mock mode a practice confirm sheet stands in for Face ID, and outside mock mode approvals
that need it are refused.

**The web preview works only in mock mode.** The computer refuses any request that carries an
`Origin` or `Sec-Fetch-Site` header (403 `refused`), and every browser sends them. The phone app's
native `fetch` sends neither, so this guard does not affect the app on a phone.

### Pairing to a computer

1. On the computer, Bobby runs `pnpm phone:pair`. It shows a QR code and an 8-character code that
   work once, for 10 minutes. (Only Bobby creates credentials; nobody else runs this for him.)
   The code uses `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (no I, O, 0 or 1) and is printed as
   `XXXX-XXXX`; the app takes it with or without the dash, in any case. The QR holds
   `gandalf-pair:v1?url=<percent-encoded base url ending in /m/v1>&code=<code>`. The address rule
   (`src/api/address.ts`, the same as the computer's): plain `http://` only to exactly `localhost`
   or an IPv4 address in 127/8, 10/8, 172.16/12, 192.168/16 or Tailscale's 100.64/10; every other
   address must be `https://`. An address holding a user name or password, a query or a fragment is
   refused. A typed address without a scheme gets `https://`.
2. In the app: **Scan the code**, or **Type it in** (the computer's address, such as its
   Tailscale `*.ts.net` name, and the code).
3. The phone receives a device token and keeps it only in the Keychain / Keystore
   (`expo-secure-store`, this-device-only). It is never logged, put in a URL, or stored anywhere
   else. The name for the phone is at most 60 characters (the computer keeps no more).
4. To disconnect: Settings > Unpair this phone first asks the computer to revoke this phone's
   token (`POST /unpair`), then forgets it on the phone whatever the answer. If the computer
   couldn't be told (offline, or an older computer without the route), the pairing screen says so:
   then run `pnpm phone:devices` and `pnpm phone:unpair <id>` on the computer.
5. A revoked phone gets `401 {"error":"unpaired"}` and returns to pairing. Only that answer drops
   the pairing: a 401 without that body (a proxy, say) is shown as an ordinary error.
6. Every request is sent with `redirect: "error"`, and an answer that was redirected anyway is
   refused, so the token never follows a redirect. (Whether React Native's networking honours the
   option is not yet checked on a device; the redirected-answer check is the second guard.)

The phone must be able to reach the computer: same network, or Tailscale on both.

## Checks

```sh
npm run typecheck   # tsc --noEmit
npm test            # jest-expo + @testing-library/react-native
npm run config:check  # expo config --type public, offline, for each build variant (CI runs it)
npm run check       # all three
```

Production config (D-159): `app.json` is the shared base; `app.config.ts` adds the build numbers
(`BUILD`), the variant from `APP_VARIANT` (`development` and `preview` get `.dev` / `.preview`
identifiers and names), `android.allowBackup: false` and the blocked Android permissions. `eas.json` has
the three profiles and no account details. `npm audit` is kept at zero by two `overrides` in
`package.json` (glob, minimatch; FL-217). A screen that throws shows `src/ui/Recovery.tsx`.
`src/__tests__/a11y.test.tsx` walks every screen for roles, names, labels and font scaling, and checks
the palettes' contrast.

Screenshots (needs Playwright and Chromium on the machine; iPhone 15 viewport at 2x, light and
dark). Where Playwright is installed outside this folder, point `NODE_PATH` at it:

```sh
EXPO_OFFLINE=1 EXPO_PUBLIC_GANDALF_MOCK=1 npx expo export --platform web --output-dir /tmp/gweb
NODE_PATH=/opt/node-tools/node_modules node scripts/screenshots.mjs /tmp/gweb ./screenshots
```

Icon and splash: `NODE_PATH=/opt/node-tools/node_modules node scripts/icons.mjs` draws the mark
(a paper wizard's hat with an amber band and sparks on pine green, original artwork) as SVG in
`assets/src/gandalf-mark.svg` and renders `icon.png` (1024, opaque), the Android adaptive
foreground, background and monochrome layers, `splash-icon.png` and `favicon.png` with Chromium.
ImageMagick `convert` removes the alpha channel from the iOS icon.

The repository's root gate (`pnpm check`) does not include `mobile/`.

## Rules the app keeps

- Money arrives as integer minor units with a currency; the app only formats it.
- Times arrive in UTC; the app shows them in the business's timezone from `/me`.
- Nothing marked `simulated` is ever shown as "Sent"; a banner says "Simulation: nothing real is
  sent" on every screen while the computer is in simulation.
- Approval ids are `kind:uuid` (`message:…`, `follow_up:…`, `campaign:…`, `assistant:…`) and are
  passed back as given.
- **The phone approves only what it showed.** The computer's `payload_sha256` is the SHA-256 of
  exactly the UTF-8 bytes of `payload` as returned (every kind, since 2026-12-13), and the app
  displays exactly `payload`. The app hashes what it displays and sends that hash back as
  `shown_sha256` only when it equals `payload_sha256`; otherwise it sends nothing and says to
  answer on the computer. Words holding a card number can't be approved from the phone (the
  Approve button is disabled and the computer refuses with `holds_card`); Decline works. Face ID /
  fingerprint / passcode is asked first when `needs_face_id` is true. No biometrics set up means no
  approval from the phone.
- Refusals are shown in plain words: `changed` ("It changed since you looked…"), `not_found`
  (gone), `already_answered`, `unavailable` (the computer can't do that right now), `refused`
  (the computer would not do it), `holds_card`, `not_a_photo`, `unsupported_currency`. The list
  refreshes after each.
- Money acts (record a payment, issue or send an estimate or invoice, approve a buyer request or
  let a hold go, close an urgent task) show what will happen, then ask Face ID, then send the
  version, total, number or facts the screen showed, so the computer answers `changed` if it moved
  meanwhile. Closing any task sends the `updated_at` it showed; `409 changed` is said plainly and
  the list reloads. Amounts are typed as text and turned into minor units without floating point.
- Money is formatted with each currency's own minor digits from Intl (CAD 2, JPY 0, KWD 3), never
  by dividing by 100. The office keeps hundredths, so a payment in a currency without them is sent
  to the computer (`422 unsupported_currency`).
- Photos (stock intake, item photos, job photos with a stage and a caption) come from the camera
  or the library, are resized to at most 2048 px on the longest edge and re-encoded as JPEG (not
  yet checked on a device), and anything still over 8 MB is refused before sending; the computer
  strips metadata again before keeping them. Photos from the computer are fetched by the client
  with the bearer header and shown as `data:` URIs (only JPEG, PNG or WebP bytes), kept in memory
  only and cleared on unpair; the token is never put in an image URL.
- `/me.simulation`: anything but `false` is treated as simulation; when the computer says
  sending is `not_known`, Settings says so.
- Stop everything says "N stopped, M will stop shortly" from the computer's counts.
- Events: the first poll has no `after` (the computer answers the newest id); each later poll
  sends the `last_id` it was given, even when that id went down (a replaced database).
- Card-shaped numbers are hidden on screen (a second guard; the computer redacts first).

## TestFlight and Play internal testing (later, not done)

No Expo, Apple or Google account has been created and no build has been run. When Bobby decides
to ship test builds, the steps would be:

1. Accounts (Bobby's): an Expo account, an Apple Developer Program membership, a Google Play
   Console account. Pick the final bundle id (now `app.gandalf.owner` in `app.json`). The template
   icons are already replaced by Gandalf's own (see `scripts/icons.mjs`); check them on a device.
2. `npx eas-cli@latest login`. `eas.json` already has the `development`, `preview` and
   `production` profiles (D-159); `eas build` asks for the project and credentials. The whole order
   of work is `docs/runbooks/phone_production.md`.
3. iOS: `npx eas-cli@latest build --platform ios --profile production`, then
   `npx eas-cli@latest submit --platform ios` uploads to App Store Connect; add testers in
   TestFlight.
4. Android: `npx eas-cli@latest build --platform android --profile production` (an `.aab`), then
   `npx eas-cli@latest submit --platform android --track internal` for internal testing.
5. Later JavaScript-only fixes can go out with `eas update` without a store review.

Each of these steps spends money or publishes something and needs Bobby's word first.
