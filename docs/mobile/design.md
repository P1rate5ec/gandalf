# Gandalf owner app: design system and navigation (D-170)

Status (2026-12-14): implemented and tested in simulation (Jest, and the Expo web preview against the
mock computer, screenshotted with Playwright). Not yet seen on a real iPhone: haptics, the edge swipe,
the drawer animation, Face ID in the stream and the voice level indicator are untested on a device
(FL-300 to FL-309).

The look follows patterns Bobby pointed to in two apps he likes (a chat-first assistant app and an
operations assistant app). Only patterns are borrowed: no names, logos, artwork, icons or trademark
colours. Gandalf keeps its own lantern-amber accent and its own sparkle mark.

## Principles

1. **Open on the conversation.** The first screen is a near-empty canvas with a greeting, "How can I
   help you today?", and one composer at the bottom. Everything else is one swipe or one tap away.
2. **Calm by default.** Few borders, few filled blocks, one accent. Surfaces are a step lighter than
   the canvas instead of outlined. Text carries the hierarchy.
3. **What needs the owner comes to him, in the stream.** The brief is Gandalf's first message; what
   waits for an OK and what needs him follow as compact cards with one action each.
4. **Nothing goes out without his OK.** Approvals in the stream start compact; Approve and Decline
   appear only after he opens the card and every word that will go out is on screen. The digest sent
   is of exactly those bytes, and Face ID is asked when the computer says so (as on Approvals).
5. **Show the work, then fold it away.** While Gandalf works, each step is a status line with a
   spinner on the newest. When the answer arrives the steps fold into one "N steps" line above it.

## Colour

Dark first: the dark palette is used unless the phone says light (`paletteFor` in
`mobile/src/ui/theme.ts`). The light palette is kept and follows the phone's setting.

| Role | Dark | Light | Use |
|---|---|---|---|
| `bg` canvas | `#0B0B0C` | `#F6F6F7` | screen background |
| `card` surface | `#17171A` | `#FFFFFF` | grouped rows, cards, sheets, composer |
| `cardAlt` surface 2 | `#222226` | `#EEEEF1` | pressed rows, fields, secondary buttons, code blocks |
| `separator` | `#26262B` | `#E5E5EA` | hairlines between rows |
| `text` / `muted` | `#F4F4F5` / `#A3A3AB` | `#111113` / `#5D5D66` | body and secondary text |
| `primary` / `onPrimary` | `#F4F4F5` / `#0B0B0C` | `#111113` / `#FFFFFF` | primary actions: neutral ink, inverted |
| `accent` (the one accent) | `#F2B544` | `#F2B544` | badges, the voice orb, Face ID pills |
| `accentInk` | `#F2B544` | `#835300` | the accent as text or an icon |
| `danger`, `good` | `#FF8A80`, `#7DD99B` | `#B3261E`, `#1F7A3F` | meaning only (urgent, late, paid, on) |
| `sim` / `onSim` | `#1C1C20` / `#C9C9D0` | `#ECECEF` / `#3F3F46` | the quiet simulation pill |

Rules: the accent is never a large fill except the voice orb; primary buttons are neutral ink; success
buttons are soft (`goodSoft` with `good` text); switches turn `good` when on. Every text pair used is
checked at WCAG AA 4.5:1 or better in `mobile/src/__tests__/a11y.test.tsx` (both palettes).

## Type, spacing, shape

- Type scale (`type` in theme.ts), all following the phone's text size: display 34/41 bold (Home
  greeting), hero 30/36 bold (screen titles), title 22/28 semibold, heading 17/23 semibold, body
  17/25, small 15/20, tiny 13/17 semibold (labels, uppercase with 0.3 to 0.6 letter spacing).
- Spacing on an 8-point grid with 4 and 12 as half steps: 4, 8, 12, 16, 24, 32, 48.
- Radii: 12 (fields, code blocks), 18 (cards, grouped lists), 26 (sheets, composer), pill (buttons,
  chips, badges).
- Tap targets 44 pt at least, 52 pt for main buttons (gloves, one hand).
- Haptics (`mobile/src/lib/haptics.ts`): a light tap on send and on the mic starting; a selection tick
  on chips, drawer items and opening the drawer; success or warning after an approval or a finished
  answer. Never on the web preview; never able to throw into a screen.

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

Holding the mic covers Home with a calm full-screen state: a large amber orb that grows with the
microphone level when the recorder meters (`isMeteringEnabled`, mapped -60 dB..0 dB to 0..1), a slow
pulse when it does not, nothing moving with Reduce Motion; "Listening… Ns of 60"; and a big Stop that
ends the recording and brings the words back to the box (useful with VoiceOver, where holding is
hard). Nothing is sent until the owner presses Send, and nothing is approved by voice.
