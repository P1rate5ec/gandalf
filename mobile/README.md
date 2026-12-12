# Gandalf owner app (iPhone and Android)

The owner's remote control for the Gandalf computer: see what needs you, read every conversation,
approve or decline what Gandalf wants to do, and ask it questions. Built with Expo (SDK 58,
React Native, TypeScript, expo-router). It talks to the computer only through the phone API,
[contract v1](../docs/mobile/api-contract.md).

Status (2026-12-12): **built and tested in simulation only** (Jest, and Expo web against the mock
computer). It has not been run on a real phone, against a real computer, or with real data. The
computer side (`pnpm phone:api`, `phone:pair`) is being built separately.

## Layout

```
mobile/
  src/app/          routes (expo-router): (tabs)/ Today, Inbox, Approve, Ask, More; thread/, jobs/,
                    money, stock, automations, settings, pair
  src/screens/      the screens the routes show
  src/api/          types.ts (contract shapes), client.ts (typed client), pairing.ts (QR), mock.ts
  src/lib/          format.ts (money, times, labels), approve.ts, biometric.ts, links.ts, moreMenu.ts
  src/session/      pairing storage (secure store), session, live events poll
  src/ui/           theme (light/dark) and shared components
  src/__tests__/    Jest tests
  scripts/screenshots.mjs   Playwright screenshots of every screen in mock mode
```

Adding a contract v2 place (calls, contacts, leads, tasks, estimate/invoice actions, stock intake
by camera): add its shapes to `src/api/types.ts`, a method to `GandalfApi` + `GandalfClient` +
`MockGandalf`, a screen in `src/screens/`, a route file in `src/app/`, and an entry in
`src/lib/moreMenu.ts` with `needs: 2`.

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

### Pairing to a computer

1. On the computer, Bobby runs `pnpm phone:pair`. It shows a QR code and an 8-character code that
   work once, for 10 minutes. (Only Bobby creates credentials; nobody else runs this for him.)
2. In the app: **Scan the code**, or **Type it in** (the computer's address, such as its
   Tailscale `*.ts.net` name, and the code).
3. The phone receives a device token and keeps it only in the Keychain / Keystore
   (`expo-secure-store`, this-device-only). It is never logged or stored anywhere else.
4. To disconnect: Settings > Unpair this phone (forgets it on the phone) and, on the computer,
   `pnpm phone:unpair <id>` (revokes it). A revoked phone gets 401 and returns to pairing.

The phone must be able to reach the computer: same network, or Tailscale on both.

## Checks

```sh
npm run typecheck   # tsc --noEmit
npm test            # jest-expo + @testing-library/react-native
```

Screenshots (needs Playwright and Chromium on the machine):

```sh
EXPO_PUBLIC_GANDALF_MOCK=1 npx expo export --platform web --output-dir /tmp/gweb
node scripts/screenshots.mjs /tmp/gweb ./screenshots
```

The repository's root gate (`pnpm check`) does not include `mobile/`.

## Rules the app keeps

- Money arrives as integer minor units with a currency; the app only formats it.
- Times arrive in UTC; the app shows them in the business's timezone from `/me`.
- Nothing marked `simulated` is ever shown as "Sent"; a banner says "Simulation: nothing real is
  sent" on every screen while the computer is in simulation.
- Approvals show the exact payload; the app sends the SHA-256 of the bytes it showed, and asks for
  Face ID / fingerprint / passcode first when `needs_face_id` is true. No biometrics set up means
  no approval from the phone.
- Card-shaped numbers are hidden on screen (a second guard; the computer redacts first).

## TestFlight and Play internal testing (later, not done)

No Expo, Apple or Google account has been created and no build has been run. When Bobby decides
to ship test builds, the steps would be:

1. Accounts (Bobby's): an Expo account, an Apple Developer Program membership, a Google Play
   Console account. Pick the final bundle id (now `app.gandalf.owner` in `app.json`) and replace
   the template icons in `assets/`.
2. `npx eas-cli@latest login`, then `npx eas-cli@latest build:configure` to create `eas.json`
   with `development`, `preview` and `production` profiles.
3. iOS: `npx eas-cli@latest build --platform ios --profile production`, then
   `npx eas-cli@latest submit --platform ios` uploads to App Store Connect; add testers in
   TestFlight.
4. Android: `npx eas-cli@latest build --platform android --profile production` (an `.aab`), then
   `npx eas-cli@latest submit --platform android --track internal` for internal testing.
5. Later JavaScript-only fixes can go out with `eas update` without a store review.

Each of these steps spends money or publishes something and needs Bobby's word first.
