# Owner app: rendering performance (D-172)

Status (2026-12-14): implemented and measured in simulation only: Jest render counts with React's
`<Profiler>`, and frame times on the Expo web export in desktop Chromium with the CPU slowed 4x. Neither
is a phone. The web numbers are a proxy for device frame rate, not a device measurement (FL-325); nothing
here has run on an iPhone or an Android phone, and 120 Hz (ProMotion) was not measurable (FL-326).

Bobby asked for "high fps refresh and smooth scrolling". The work was measure first, fix list rendering,
data hooks and memoisation, then measure again. No dependency was added (FlashList was not needed; see
"Not done").

## What was slow

1. **Every poll tick rendered every mounted screen and every row in view.** `LiveProvider` put `tick` in
   its context value, so a new event rendered every `useLive()` reader (the drawer too) before anything
   was fetched; then `useResource` stored the new answer as a new object even when it was the same, so
   every row rendered again. Rows were not memoised and `renderItem` was an inline function.
2. **Today rendered all its "needs you" rows at once**, a `ScrollView` over the whole list, on opening and
   on every refetch: 655 text renders for a list of 200.
3. **Typing on Home rendered the whole conversation for every letter** (90 text renders a keystroke with
   a 60-message chat), because the stream lived in the same component as the composer's text. Typing a
   reply in a person's conversation (Thread) did the same: 128 text renders a letter for 60 messages.
4. **Flicking a long list could not keep up**: with React Native's defaults (21 screens of rows kept, 10
   rows a batch), each batch cost 150 to 370 ms under the 4x slowdown.

## What changed

- `mobile/src/lib/share.ts` `shareEqual`: an answer read again keeps the objects of everything that did
  not change (rows matched by `id` or `contact_id`, so a new row at the top does not shift the others).
  An unchanged answer is the old value, so React skips the update.
- `mobile/src/hooks/useResource.ts`: uses `shareEqual`; its returned object and `refresh` / `reload` /
  `setData` keep their identity; it hears the poll through `useOnLiveTick` without rendering.
- `mobile/src/session/LiveContext.tsx`: the tick and the latest event are a subscription (`useLiveTick`,
  `useOnLiveTick`), not part of the context value. `useLive()` now gives `approvalsCount` and
  `refreshApprovals` only, so the drawer renders again only when the count changes.
- Inbox, Jobs, Contacts, Calls: `React.memo` rows with stable callbacks, module-level `keyExtractor`,
  `renderItem` through `useCallback`, `LIST_TUNING` (`mobile/src/ui/listPerf.ts`: 12 rows first, batches of
  6 every 40 ms, a window of 7 screens, `removeClippedSubviews` on Android only). Calls no longer builds a
  new array on each render. Contacts keeps taps while the keyboard is up.
- Today: a `FlatList` of memoised need rows, with the ask bar and brief as the header and the visits and
  counts as a memoised footer. It looks the same (screenshots compared before and after).
- Thread: each message is a memoised `ThreadBubble` with stable callbacks.
- Home: the stream's pieces in `HomeParts.tsx` are memoised, Home passes stable callbacks, the needs list
  is memoised on the brief data, and approvals in the stream are a memoised `StreamApproval`.
- `getItemLayout` is not used: no list has fixed-height rows (titles and details wrap to two lines and
  rows grow with the phone's text size).
- Practice data: `mobile/src/api/mockBulk.ts` adds N fictional rows to the long lists when a test or the
  web preview asks (`globalThis.__gandalfMockRows`); with no number nothing changes. Mock mode only.

## Render counts (Jest, `src/__tests__/render_budget.test.tsx`)

200 extra rows on each list, a 60-message chat on Home. "Txt" counts renders of the shared text
component, "Row" of the shared list row; in Jest a list draws its first rows only (no layout), so the
list numbers are per screenful. "ms" is the Profiler's `actualDuration` sum (noisy; for scale only).

| Screen | Event | Before: Txt / Row / ms | After: Txt / Row / ms |
|---|---|---|---|
| Inbox | poll tick, nothing new | 43 / 0 / 23 | 0 / 0 / 0 |
| Inbox | one row changed | 86 / 0 / 22 | 7 / 0 / 5 |
| Jobs | poll tick, nothing new | 0 / 10 / 9 | 0 / 0 / 0 |
| Jobs | one row changed | 0 / 10 / 10 | 0 / 1 / 5 |
| Contacts | poll tick, nothing new | 0 / 10 / 5 | 0 / 0 / 0 |
| Contacts | one row changed | 0 / 10 / 4 | 0 / 1 / 4 |
| Contacts | typing 5 letters | 0 / 50 / 21 | 0 / 0 / 12 |
| Calls | poll tick, nothing new | 0 / 20 / 17 | 0 / 0 / 0 |
| Calls | one row changed | 0 / 20 / 15 | 0 / 1 / 3 |
| Today | opening | 655 / 0 / 134 | 64 / 0 / 24 |
| Today | poll tick, nothing new | 655 / 0 / 77 | 0 / 0 / 0 |
| Today | one row changed | 655 / 0 / 73 | 3 / 0 / 8 |
| Home | poll tick, nothing new | 270 / 0 / 38 | 0 / 0 / 0 |
| Home | pull to refresh | 270 / 0 / 40 | 0 / 0 / 8 |
| Home | typing 10 letters | 900 / 0 / 77 | 0 / 0 / 24 |
| Thread (60 messages) | typing 8 letters | 1,024 / 32 / 244 | 0 / 32 / 37 |

The Thread "before" was measured with the new data hooks already in place (only `ThreadScreen.tsx`
reverted); the 32 rows are the contact card and open jobs above the conversation, which are cheap.

Raw numbers: `docs/mobile/perf-data/2026-12-14-before_counts.json` and `-after_counts.json`. The "before"
column was measured with the same harness on the code before the fix (the fix stashed).

The same test is the guard: a poll that finds nothing new renders no row and no text; one changed row
renders that row only; typing renders neither contact rows, chat bubbles nor a thread's messages. It
fails on the old code (7 of 7 list and Home cases; the Thread case was added with its fix and fails on the
old `ThreadScreen.tsx`).

## Frame times (web export, 4x CPU slowdown, `mobile/scripts/scroll-perf.mjs`)

300 extra rows per list. Each run scrolls the list down 40 px a frame for 5 s (a brisk flick, about
2,400 px a second); three runs per screen, medians shown. Headless Chromium draws at 60 Hz, so 16.7 ms is
the floor. "Frames" is how many frames were drawn in the 5 s (300 is every one); "reached" is how far the
list got.

| Screen | Before: p50 / p95 / max ms, over 16.7 ms, frames, reached | After |
|---|---|---|
| Inbox | 16.7 / 250 / 267, 21.7 %, 96, 3,840 px | 16.7 / 16.8 / 33, 0.3 %, 300, 12,000 px |
| Jobs | 16.7 / 233 / 283, 19.8 %, 96, 3,840 px | 16.7 / 16.7 / 33, 0.3 %, 300, 12,000 px |
| Contacts | 16.7 / 67 / 100, 19.1 %, 204, 8,160 px | 16.7 / 16.7 / 16.8, 0 %, 301, 12,040 px |
| Calls | 16.7 / 217 / 367, 19.6 %, 98, 3,920 px | 16.7 / 16.8 / 16.8, 0 %, 301, 12,040 px |
| Today | 16.7 / 16.7 / 16.8, 0 %, 301, 12,040 px | 16.7 / 16.8 / 33, 0.3 %, 300, 12,000 px |
| Home, typing (6-question chat) | 16.7 / 16.7 / 16.8, 0 % | 16.7 / 16.7 / 16.8, 0 % |

Today scrolled smoothly before because every row was already drawn; its cost was opening and every
refetch (the render counts above). Home on the web had only six questions in its chat (each takes the
practice computer several seconds), so typing there did not show the difference the Jest counts show.

Raw numbers: `docs/mobile/perf-data/2026-12-14-before_scroll.json` and `-after_scroll.json`.

## How to measure again

```sh
cd mobile
npx jest src/__tests__/render_budget.test.tsx            # the guard; PERF_OUT=/tmp/counts.json writes the numbers
EXPO_OFFLINE=1 EXPO_PUBLIC_GANDALF_MOCK=1 npx expo export --platform web --output-dir /tmp/gweb
NODE_PATH=/opt/node-tools/node_modules node scripts/scroll-perf.mjs /tmp/gweb /tmp/scroll.json 300 3
```

The scroll script is not in CI (it needs a build and Chromium); never install browsers for it.

## Not done

- **FlashList** was not added: after these changes the web proxy shows no dropped frames at 300 rows, so
  the gain could not be measured here. If a real phone still drops frames on lists of thousands of rows,
  measure there first, then consider it (FL-327).
- **Device profiling** (Hermes sampling profiler, React Native's perf monitor, Android GPU rendering
  bars, Xcode Instruments) needs a phone (FL-325, FL-326).
- Some screens still draw a `ScrollView` over every item: a person's conversation (Thread), Money's
  unpaid invoices, Approve, Reviews and Routines, and Home's chat below the brief. Their lists are short
  today and a poll that finds nothing new no longer renders them; a very long conversation or hundreds of
  unpaid invoices would still draw every item on opening and on a real change (FL-328). Converting them
  touches the layout the redesign lane owns, so it was left for a pass with a phone in hand.
