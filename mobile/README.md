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

What is in the app (look and navigation since 2026-12-14, D-170, [design](../docs/mobile/design.md)):

- **Home** (the app opens here): the conversation with Gandalf. A calm greeting; the brief as
  Gandalf's first message; what waits for your OK as compact cards (open one to see every word, then
  Approve with Face ID or Decline); what needs you as cards with one action each; the assistant's
  questions with an answer box; suggestion chips (Check my day, What needs me, Reply to new leads,
  Chase invoices, More); the composer pill (+ for a stock photo, a job photo or a job note; hold the
  mic to talk; the send arrow while typing; Stop while Gandalf works). Gandalf's steps show as
  status lines that fold into the answer. Holding the mic opens a full-screen listening state.
- **The side drawer** (menu button on Home, or swipe from the left edge): New chat, this session's
  chats, then Today, Inbox, Approvals (with a count), Jobs, Money, Stock, Routines, Connections,
  Settings, and every other place in `src/lib/moreMenu.ts`. It replaced the five-tab bar.
- **Today**: everything that needs you in one list, from one call to `/today` (alerts first, then
  approvals folded into one card, what the assistant asks, callbacks and tasks, unanswered caller
  questions, overdue invoices), the brief, today's visits, and tiles for calls, leads, approvals,
  unpaid invoices, alerts not seen and unanswered questions.
- **Inbox**: conversations, with Calls, Contacts and Leads one tap away. A conversation shows the
  drafts waiting for you, with Edit, Drop and Send.
- **Approve**: each approval with the exact words it will send.
- **Ask** (`/ask`): the same conversation as its own page, opened by an alert's "Your answer is
  ready" or Today's mic.
- **More** (`/more`; every place is also in the drawer), grouped: People (calls, contacts, leads),
  Work (jobs with photos and Add a photo,
  visits, tasks), Money (money, estimates, invoices), Stock (stock, add by photo, buyer requests:
  waiting, and approved holds you can let go), Gandalf (unanswered questions, alerts, automations
  with Try it and Run now, settings). A place shows only when the computer's `/healthz` lists its
  contract version in `versions`.
- **Alerts and voice** (lane pushvoice, D-158): Settings > Alerts on this phone turns push alerts on
  (the computer pushes "2 things need you", never a name or an amount; urgent calls are
  time-sensitive; a tap opens the right screen). Hold the mic on Home, Ask or Today to talk: the words come
  back into the box to check or change, and nothing is sent until you press Send. Nothing is ever
  approved by voice. Both stay off until Bobby does the steps in "Turning on real push" and "Turning on
  voice" below; until then the app says so plainly.

## Layout

```
mobile/
  src/app/          routes (expo-router): index (Home), today, inbox, approve, ask, more; thread/, jobs/,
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
  src/ui/           theme (dark first, light follows the phone), shared components, Drawer (side
                    drawer), AuthPhoto (a photo fetched with the token)
  src/__tests__/    Jest tests
  scripts/screenshots.mjs   Playwright screenshots of every screen in mock mode
  scripts/icons.mjs         draws the icon as SVG and renders the PNGs in assets/
```

Adding a place: add its shapes to `src/api/types.ts`, a method to `GandalfApi` + `GandalfClient` +
`MockGandalf` (mirroring the computer's answers, refusals included), a screen in `src/screens/`, a
route file in `src/app/` (and a `Stack.Screen` in `src/app/_layout.tsx`), and an entry in
`src/lib/moreMenu.ts` (the drawer and More list it from there by themselves).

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

## Turning on real push (Bobby's steps; nothing here has been done)

The app and the computer are built for push (contract section "pushvoice"), but a real alert needs
accounts only Bobby can make. No account, key or token was created for him. Each step below creates an
account, spends money or sends something off the computer, so each needs his word first.

1. **Expo account and project.** Make an Expo account, then in `mobile/` run
   `npx eas-cli@latest login` and `npx eas-cli@latest init`. That writes the project id into the app
   config (`extra.eas.projectId`); without it the phone says "This build of the app has no Expo project
   yet" and asks for no token.
2. **iPhone: Apple Developer Program** (99 USD a year). With the membership, the first
   `npx eas-cli@latest build --platform ios` (or `npx eas-cli@latest credentials`) offers to make the
   **APNs key** and upload it to Expo; say yes, or make a key under Certificates, Identifiers & Profiles
   > Keys with "Apple Push Notifications service" and upload it with `eas credentials`. The app asks
   for the **Time Sensitive Notifications** capability (`ios.entitlements` in `app.json`); EAS Build
   turns it on for the bundle id `app.gandalf.owner`. Push does not work in Expo Go or the iOS
   simulator: install a development or TestFlight build.
3. **Android: Firebase.** Make a Firebase project, add an Android app with the package
   `app.gandalf.owner`, download `google-services.json` into `mobile/` and set
   `"android": { "googleServicesFile": "./google-services.json" }` in `app.json` (keep the file out of
   git if he prefers). In the Firebase console make an **FCM V1 service account key** and upload it with
   `npx eas-cli@latest credentials` (Android > Push Notifications). Expo Go on Android cannot receive
   push since SDK 53: use a development build.
4. **Expo access token** (recommended). On expo.dev, turn on **enhanced push security** for the
   project and make an access token for it. Put it only in the computer's environment, never in git:
   `EXPO_ACCESS_TOKEN=...`.
5. **Turn sending on, on the computer.** Start `pnpm phone:api` with `PHONE_PUSH=expo` (and the token
   above). `PHONE_PUSH_EVERY_MS` (default 20000) is how often it looks for something new. The phone's
   Settings then shows "Send a test alert"; press it to check the whole path.

What is pushed: an emergency call (an owner alert, time-sensitive, high priority, the `urgent` Android
channel), something waiting for his OK, a question from the assistant, a reminder or brief, and the
answer to something he asked from the phone. Each is announced once per phone, several new things go
as one ("3 things need you"), at most one ordinary alert every 2 minutes and 12 an hour per phone
(urgent ones every 15 seconds, 30 an hour). Receipts are read about 15 minutes later; a phone Apple or
Google calls unregistered is dropped until it turns alerts on again. Unpairing a phone drops its token.

## Turning on voice (Bobby's step)

Hold-to-talk records on the phone and the computer hears it. Pick one, in the computer's environment
for `pnpm phone:api`:

- `PHONE_VOICE=voicebox` with `VOICEBOX_PORT`: the voice box on the computer (`scripts/voicebox/`),
  nothing leaves the machine. It reads WAV only, so it hears an iPhone (which records WAV) but refuses
  an Android phone's M4A recordings with a plain message.
- `PHONE_VOICE=elevenlabs` with `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID`: ElevenLabs hears both
  kinds and reads answers aloud. The owner's recordings and the answers' words go to ElevenLabs, so it
  needs his say-so and a key he makes on elevenlabs.io.

The microphone runs only while the button is held (60 seconds at most), with the iPhone permission
text "Gandalf uses the microphone only while you hold the mic button...". Settings > Voice > Read
answers aloud reads the answer to something asked by voice. Spoken approvals are not possible from
the phone: approvals stay a tap and Face ID.
