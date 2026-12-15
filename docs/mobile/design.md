# Gandalf owner app: design system and navigation (D-170; palette and motion D-171)

Status (2026-12-14): implemented and tested in simulation (Jest, and the Expo web preview against the
mock computer, screenshotted with Playwright). Not yet seen on a real iPhone: haptics, the edge swipe,
the drawer animation, Face ID in the stream and the voice level indicator are untested on a device
(FL-300 to FL-309).

Palette and motion (D-171, 2026-12-14): implemented and tested in simulation (Jest, and the Expo web
preview screenshotted with Playwright in both schemes). The springs, the haptics and Reduce Motion are
not yet seen on a real phone (FL-320).

The look follows patterns Bobby pointed to in two apps he likes (a chat-first assistant app and an
operations assistant app). Only patterns are borrowed: no names, logos, artwork, icons or trademark
colours. Bobby asked (2026-12-14) for "black and white or beige pastel/ white ... beautiful and perky":
dark is monochrome, light is warm beige and white with soft pastels, and the old amber accent is gone.
Gandalf keeps its own sparkle mark.

## Principles

1. **Open on the conversation.** The first screen is a near-empty canvas with a greeting, "How can I
   help you today?", and one composer at the bottom. Everything else is one swipe or one tap away.
2. **Calm by default.** Few borders, few filled blocks, one quiet accent. Surfaces are a step lighter
   than the canvas instead of outlined. Text carries the hierarchy.
3. **What needs the owner comes to him, in the stream.** The brief is Gandalf's first message; what
   waits for an OK and what needs him follow as compact cards with one action each.
4. **Nothing goes out without his OK.** Approvals in the stream start compact; Approve and Decline
   appear only after he opens the card and every word that will go out is on screen. The digest sent
   is of exactly those bytes, and Face ID is asked when the computer says so (as on Approvals).
5. **Show the work, then fold it away.** While Gandalf works, each step is a status line with
   bobbing dots on the newest. When the answer arrives the steps fold into one "N steps" line above it.
6. **Perky, never busy.** Things answer the finger: a press sinks a little and springs back, a new
   message springs up into place, Gandalf's thinking shows as three bobbing dots. Nothing loops but the
   dots; nothing moves at all with Reduce Motion.

## Colour

Dark first: the dark palette is used unless the phone says light (`paletteFor` in
`mobile/src/ui/theme.ts`). Dark is black and white with greys; light is a warm cream canvas with white
cards and soft pastels. Every colour on screen comes from the palette: a test fails on a hex or `rgb(`
anywhere in `mobile/src` outside `theme.ts` (`palette.test.tsx`).

| Role | Dark | Light | Use |
|---|---|---|---|
| `bg` canvas | `#000000` | `#F6F0E6` cream | screen background |
| `card` surface | `#121212` | `#FFFFFF` | grouped rows, cards, sheets, composer |
| `cardAlt` surface 2 | `#1E1E1E` | `#EFE7DA` sand | pressed rows, fields, secondary buttons, code blocks |
| `border` / `separator` | `#2C2C2C` / `#222222` | `#E0D5C3` / `#EAE1D2` | hairlines |
| `text` / `muted` | `#F5F5F5` / `#A3A3A3` | `#1C1917` / `#665D54` | body and secondary text |
| `primary` / `onPrimary` | `#F5F5F5` / `#000000` | `#1C1917` / `#FFFFFF` | primary actions: ink, inverted |
| `accent` / `onAccent` | `#F5F5F5` / `#000000` | `#F6CBA8` peach / `#3B2416` | badges, the voice orb |
| `accentSoft` / `accentInk` | `#262626` / `#FFFFFF` | `#FBE8D9` / `#8A4524` clay | Face ID pills, the accent as text or icon |
| `danger` / `dangerSoft` | `#F2A8A8` / `#2A1717` | `#A63A3A` / `#F9E0DE` blush | urgent, late, errors, Stop everything |
| `good` / `goodSoft` | `#A9D8B8` / `#14231A` | `#2E6A44` / `#E0EEDF` sage | paid, done, switches on |
| `sim` / `onSim` | `#161616` / `#BDBDBD` | `#ECE3D5` / `#4A4239` | the quiet simulation pill |
| `chart` | `#D6D6D6` | `#6F8F79` sage | bars in Reports (3:1 or better on the card) |
| `thumb` | `#FFFFFF` | `#FFFFFF` | switch thumbs (`webThumb(t)` for the web preview) |

Rules: in dark, everything but meaning is a grey; `danger` and `good` keep a soft, desaturated tint so
"urgent" and "done" still read at a glance (with words beside them, never colour alone). In light, the
accent is a soft peach used for what needs the owner, sage means good, blush means urgent. The accent is
never a large fill except the voice orb; primary buttons are ink; success buttons are soft (`goodSoft`
with `good` text); switches turn `good` when on. Every text pair used is checked at WCAG AA 4.5:1 or
better in `mobile/src/__tests__/a11y.test.tsx`, and graphics (chart bars, the switch track) at 3:1 in
`palette.test.tsx`, both palettes. The app icon and splash art are unchanged (FL-321).

## Type, spacing, shape

- Type scale (`type` in theme.ts), all following the phone's text size: display 34/41 bold (Home
  greeting), hero 30/36 bold (screen titles), title 22/28 semibold, heading 17/23 semibold, body
  17/25, small 15/20, tiny 13/17 semibold (labels, uppercase with 0.3 to 0.6 letter spacing).
- Spacing on an 8-point grid with 4 and 12 as half steps: 4, 8, 12, 16, 24, 32, 48.
- Radii: 12 (fields, code blocks), 18 (cards, grouped lists), 26 (sheets, composer), pill (buttons,
  chips, badges).
- Tap targets 44 pt at least, 52 pt for main buttons (gloves, one hand).
- Haptics (`mobile/src/lib/haptics.ts`): a light tap on send and on the mic starting; a selection tick on
  Approve (before Face ID; D-173, so nothing feels "done" before the computer answers), on suggestion chips, choice chips, drawer items and opening the drawer;
  success or warning after an approval or a finished answer. Never on the web preview; never able to
  throw into a screen.

## Motion (D-171, `mobile/src/ui/motion.tsx`)

- Only `transform` and `opacity` are animated, always with the native driver on a phone (the web
  preview has none and runs them in JavaScript), so frames stay on the UI thread at 60/120 fps. No
  animation library: React Native's `Animated`.
- `PressableScale`: every button, icon button, row, chip, needs-you card, result line and drawer item
  sinks to 0.96 (0.98 for full-width rows, 0.9 for round icon buttons) on touch and springs back with a
  little bounce on release. The pressed colour change stays, so presses still read with Reduce Motion.
- `Appear`: chat messages, the brief and the running steps fade in and spring up 12 pt on mount.
- `TypingDots`: three dots bob in turn beside the step Gandalf is on ("Thinking…" before the first).
- The drawer opens with a soft spring (clamped so the edge never shows a gap) and closes with a quick
  ease; the scrim fades with the panel's position.
- The voice orb pulses or follows the microphone level, as before.
- Reduce Motion (`useReduceMotion`): asked at app start (`app/_layout.tsx`) and followed when it
  changes. While the phone has not answered, and whenever it is on, nothing moves: no scale, entrances
  render in place, the dots stand still, the drawer appears without sliding, the orb stays still.

## Components

- `ScreenHeader`: safe area, the simulation pill, then a back button (a round surface chip) and a large
  title with an optional subtitle. Every place but Home has Back.
- `SimulationBanner`: a slim pill, centred, quiet colours, one line: "Simulation: nothing real is sent".
- `Card`: a surface, no border. `RowCard` + `Row`: grouped rows with hairline separators, a small
  neutral icon tile, title, detail and a chevron.
- `Button`: pill shaped; kinds primary (ink), secondary (surface 2), good (soft green), danger, ghost.
- `IconButton`: round, always with a spoken name (menu, new chat, Stop everything, +).
- `Sheet` / `ConfirmSheet`: bottom sheets on a dimmed canvas.

## Navigation

- **Home (`/`)** is the conversation. Top bar: menu (opens the drawer), New chat, Stop everything
  (asks first). A left-edge swipe also opens the drawer.
- **Side drawer** (`mobile/src/ui/Drawer.tsx`, data in `mobile/src/lib/drawerMenu.ts`): New chat, this
  session's chats ("Recent"), then Today, Inbox, Approvals with a count, then Jobs, Money, Stock,
  Routines, Connections, Settings, then every other place in `moreMenu.ts` in its groups. A place added
  to `MORE_GROUPS` appears by itself; nothing is listed twice; places the computer's contract version
  does not serve are left out.
- Every place opens as a page on top of Home with Back. Links from the computer and tapped alerts keep
  their addresses: `/approve`, `/inbox`, `/thread/<id>`, `/jobs/<id>`, `/invoices/<id>`, `/tasks`,
  `/alerts`, `/unanswered`, `/ask?task=<id>` (the conversation as its own page with the answer), and
  anything unknown opens Home. A test resolves every drawer place and every link to a route file and
  checks each route but pairing is behind the pairing guard.
- "Recent" chats live in memory only, for the app session (there is no route that lists past
  conversations and this lane adds none; FL-301).

## Home, top to bottom

1. Greeting (from `/today`) and "How can I help you today?". With nothing else to show, they sit
   centred on an empty canvas.
2. The brief as Gandalf's first message ("Your brief").
3. "Waiting for your OK": up to two approvals, compact (kind, Face ID pill, title, amount, the first
   three lines of the words, "Review and answer"). Opened: every word, then Decline and Approve, as on
   Approvals. More than two: "N more waiting · Open Approvals".
4. "Needs you": up to four cards (alerts, callbacks, tasks, leads, estimates, invoices, unanswered
   caller questions), each with one action. Then "N more, and today's visits · Open Today".
   Approvals and the assistant's own questions are not repeated here (they have their own cards).
5. The assistant's questions, with an answer box.
6. The chat: the owner's words in a soft bubble on the right; Gandalf's on the canvas, with the folded
   steps above.
7. Above the composer, until the first question of a chat: chips Check my day, What needs me, Reply to
   new leads, Chase invoices, More. Each sends fixed words (`CHIPS` in `HomeScreen.tsx`); the drafts
   they lead to still wait for the owner's OK.
8. The composer pill: + (photo for stock, job photo, job note), the field, and one round button on the
   right: the mic when empty (hold to talk), the send arrow while there is text, Stop while Gandalf
   works.

## Voice

Holding the mic covers Home with a calm full-screen state: a large accent orb (white in dark, peach
in light) that grows with the
microphone level when the recorder meters (`isMeteringEnabled`, mapped -60 dB..0 dB to 0..1), a slow
pulse when it does not, nothing moving with Reduce Motion; "Listening… Ns of 60"; and a big Stop that
ends the recording and brings the words back to the box (useful with VoiceOver, where holding is
hard). Nothing is sent until the owner presses Send, and nothing is approved by voice.
