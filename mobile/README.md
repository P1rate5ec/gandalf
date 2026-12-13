# Gandalf owner app (iPhone and Android)

The owner's remote control for the Gandalf computer: see what needs you, read every conversation,
approve or decline what Gandalf wants to do, and ask it questions. Built with Expo (SDK 58,
React Native, TypeScript, expo-router). It talks to the computer only through the phone API,
[the contract](../docs/mobile/api-contract.md): v1 as the computer built it, plus every v2 route.

Status (2026-12-13, app 1.1.0): **built and tested in simulation only** (Jest, and Expo web against
the mock computer). It has not been run on a real phone, against a real computer, or with real data.
The mock mirrors the computer's code as read, not a live run against it.

What is in the app:

- **Today**: everything that needs you in one list (alerts first, then approvals, what the
  assistant asks, unanswered caller questions, callbacks and tasks), the brief, today's visits,
  and tiles for calls, leads and money.
- **Inbox**: conversations, with Calls, Contacts and Leads one tap away. A conversation shows the
  drafts waiting for you, with Edit, Drop and Send.
- **Approve**: each approval with the exact words it will send.
- **Ask**: ask the computer; questions the assistant is waiting on are answered here.
- **More**, grouped: People (calls, contacts, leads), Work (jobs, visits, tasks, unanswered
  questions, alerts), Money (money, estimates, invoices), Stock (stock, add by photo, buyer
  requests), Gandalf (automations with Try it and Run now, settings).

## Layout

```
mobile/
  src/app/          routes (expo-router): (tabs)/ Today, Inbox, Approve, Ask, More; thread/, jobs/,
                    money, stock/, calls/, contacts/, estimates/, invoices/, leads, appointments,
                    tasks, unanswered, alerts, automations, settings, pair
  src/screens/parts/ compose sheet, invoice/estimate lines, photo picker
  src/screens/      the screens the routes show
  src/api/          types.ts (contract shapes), client.ts (typed client), pairing.ts (QR), mock.ts
  src/lib/          format.ts (money, times, labels), approve.ts (hash rule), refusals.ts (plain words),
                    guard.tsx (confirm, then Face ID, then act), photo.ts (resize), biometric.ts,
                    links.ts, moreMenu.ts
  src/session/      pairing storage (secure store), session, live events poll
  src/ui/           theme (light/dark) and shared components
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
   `gandalf-pair:v1?url=<percent-encoded base url ending in /m/v1>&code=<code>`. The app accepts
   `http://` only for the computer itself or a private network (including Tailscale's 100.*);
   anything else must be `https://`.
2. In the app: **Scan the code**, or **Type it in** (the computer's address, such as its
   Tailscale `*.ts.net` name, and the code).
3. The phone receives a device token and keeps it only in the Keychain / Keystore
   (`expo-secure-store`, this-device-only). It is never logged or stored anywhere else.
4. To disconnect: Settings > Unpair this phone forgets the token on the phone. There is no
   unpair route on the phone API, so the phone cannot revoke itself: on the computer,
   `pnpm phone:unpair <id>` revokes it. A revoked phone gets 401 and returns to pairing.

The phone must be able to reach the computer: same network, or Tailscale on both.

## Checks

```sh
npm run typecheck   # tsc --noEmit
npm test            # jest-expo + @testing-library/react-native
npm run check       # both
```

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
- **The phone approves only what it showed.** The app hashes the payload it displays (UTF-8,
  SHA-256) and sends that hash only when it equals the computer's `payload_sha256`. If they
  differ, the app does not send anything and says to answer on the computer. For message,
  follow-up and campaign approvals the computer hashes the shown text, so they match. For
  `assistant` approvals the computer hashes the raw text but shows a cleaned copy, so a text with
  invisible characters or a card number cannot be approved from the phone (a computer-side fix is
  pending). Face ID / fingerprint / passcode is asked first when `needs_face_id` is true. No
  biometrics set up means no approval from the phone.
- Refusals are shown in plain words: `changed` ("It changed since you looked…"), `not_found` (gone), `already_answered`, `unavailable` (the computer can't do that right
  now) and `holds_card` (it contains a card number, so it must be handled on the computer). The
  list refreshes after each.
- Money acts (record a payment, issue or send an estimate or invoice, approve a buyer request,
  close an urgent task) show what will happen, then ask Face ID, then send the version, total or
  number the screen showed, so the computer answers `changed` if it moved meanwhile. Amounts are
  typed as text and turned into minor units without floating point.
- Photos (stock intake, item photos) come from the camera or the library, are resized to at most
  2048 px on the longest edge and re-encoded as JPEG (which drops the location and other EXIF
  data; not yet checked on a device), and anything still over 8 MB is refused before sending.
- Card-shaped numbers are hidden on screen (a second guard; the computer redacts first).

## TestFlight and Play internal testing (later, not done)

No Expo, Apple or Google account has been created and no build has been run. When Bobby decides
to ship test builds, the steps would be:

1. Accounts (Bobby's): an Expo account, an Apple Developer Program membership, a Google Play
   Console account. Pick the final bundle id (now `app.gandalf.owner` in `app.json`). The template
   icons are already replaced by Gandalf's own (see `scripts/icons.mjs`); check them on a device.
2. `npx eas-cli@latest login`, then `npx eas-cli@latest build:configure` to create `eas.json`
   with `development`, `preview` and `production` profiles.
3. iOS: `npx eas-cli@latest build --platform ios --profile production`, then
   `npx eas-cli@latest submit --platform ios` uploads to App Store Connect; add testers in
   TestFlight.
4. Android: `npx eas-cli@latest build --platform android --profile production` (an `.aab`), then
   `npx eas-cli@latest submit --platform android --track internal` for internal testing.
5. Later JavaScript-only fixes can go out with `eas update` without a store review.

Each of these steps spends money or publishes something and needs Bobby's word first.
