# Review: palette + motion (D-171) and perf (D-172), `git diff 7268a0aa..HEAD -- mobile/`

Reviewer: independent (wrote none of this code). Fast-track, blockers only. Tree: /home/claude/wt/round2 at 8045deec (not modified).

Commands run (Node 26):
- `npx tsc --noEmit` in mobile/: exit 0
- `npx jest` in mobile/: 26 suites, 437 tests passed, exit 0

## Blockers

None found.

What was checked:
- **Structural sharing (`src/lib/share.ts`).** Items matched by id but with changed fields come back as new objects, because the deep compare returns `next` when any leaf differs. A reorder makes `same` false (the item is compared with `prev[i]`), so the list itself is new. Deleted items and length changes make `same` false. A key added or removed in an object is caught by the key-count and `hasOwnProperty` checks. Every `setData` updater in `src/screens` is immutable (no in-place mutation that a memoised row could hide). The mock deep-clones its answers (`structuredCloneSafe`), and the real client parses fresh JSON. Approval payload changes produce a new `a`, so the bytes shown and the bytes hashed by `decide` stay the same object.
- **Live tick.** Before this change, only `useResource` read `tick` from `useLive`. Nothing anywhere in the tree read `latest`. `useResource` now subscribes through `useOnLiveTick`, which uses a ref to the latest callback and subscribes again if the provider's beat changes. `approvalsCount` is still React state in `LiveCtx`, so the Drawer badge still updates. The `refreshApprovals` callers (Thread, Estimate, Contact, Invoice, Reviews, ApprovalCard decider) are unchanged.
- **Animations.**
  - `useReduceMotion` defaults to `true` while the setting is unknown, so `Appear` starts at opacity 1. When the setting resolves to false after mount, the effect animates from 1 to 1, so nothing flashes or sticks.
  - On unmount, `a.stop()` runs. With Reduce Motion on, opacity is set to 1 and y to 0.
  - The Drawer scrim and panel are interpolated from `x`. Reduce Motion sets the value directly.
  - `VoiceState` now resets the scale to 1 when still.
- **Approve.** The new `haptic("tap")` in `src/screens/parts/ApprovalCard.tsx:75` is a light impact on press, the same as other taps. The success or warning haptic still fires only after `decide()` returns a server outcome (line 181), and `decide` still runs Face ID and the digest of the shown payload. `CompactApproval` still shows Approve only after the full body is open.
- **Accessibility.** `PressableScale` spreads `...rest` onto the animated Pressable, so these props all pass through: `accessibilityRole`, `accessibilityLabel`, `accessibilityState`, `disabled`, `hitSlop` and `testID`. Every converted Pressable checked keeps its role and label: IconButton, Back, Button, Row, Chips (radio + selected), Drawer items, NeedCard, ResultLine, FoldedSteps, chips and the Stop button. `NeedRow` on Today keeps its role and label. The Drawer scrim keeps its role and label inside the new `Animated.View`.

## Deferred

1. `src/ui/Drawer.tsx:84-86`: the close callback now runs `setShown(false)` only when `finished` is true. Today nothing else stops `x`, so this is safe: an open during the close restarts the spring and keeps `shown` true, as intended. But if anything later calls `x.stopAnimation()` without reopening, the transparent Modal would stay mounted at opacity 0 and swallow every touch. Consider `if (finished || !visibleRef.current) setShown(false)`, or a test for that case.
2. `src/ui/Drawer.tsx:89-90`: `panelX` and `scrimOpacity` are new interpolation nodes on every render (for example, an `approvalsCount` change during the open spring). It works, but `useMemo` on `[x, panelWidth]` is cleaner for the native driver.
3. `src/screens/parts/ApprovalCard.tsx:75`: the press haptic on Approve is neutral, but it fires before Face ID. If the design intent is "no feedback that could read as done until the outcome", drop it or use `select`. Not a security issue, because the outcome haptic is still gated.
4. `src/lib/share.ts:16`: `idOf` falls back to `contact_id` and turns ids into strings, so `1` and `"1"`, or an `id` and a `contact_id` with the same value in one array, would be matched to each other. The deep compare still makes the result correct; only the reuse is lost. Cosmetic.
5. `src/screens/parts/HomeParts.tsx` (ChatMessage in `Appear`): reopening a saved chat animates every message in at once. Cosmetic.

## Verdict

**Approve (no blockers).** Typecheck and the 437 tests pass. Structural sharing, the tick subscription, badges, Reduce Motion, the Approve and Face ID path, and pressable accessibility all hold. The deferred items are hardening and polish.
