# UI-01: Astryx trial on the Assistant page (2026-11-25)

Throwaway trial under D-100 (D3), in the session scratchpad `ui01/`. Mock Assistant, made-up data,
served on 127.0.0.1 with the exact content rules of `src/owner/http/app.ts:53`. Not independently checked.

## Verdict

**Hybrid survives: pass, on three conditions.** Use Astryx's chat parts only, not its page shell. Two
small style sheets of ours replace two style blocks Astryx injects. Exact versions pinned, every
transitive one included.

| # | Measure | Result |
|---|---|---|
| 1 | Today's owner content rules | Full page: **one violation**, page still works. With two linked style sheets: **zero, rules unchanged** |
| 2 | Script <= 250 KB, styles <= 60 KB compressed | Styles **pass**. Script: full Astryx shell **fails** gzip (285.5), passes brotli (237.8). Chat parts with our own nav **pass** (223.7 / 187.3) |
| 3 | Safari 17 and 26 | 26: **pass** in the desktop engine. 17: **expected to fail at 17.0 to 17.4**, usable from 17.5; not run. Phones: not run |
| 4 | No-script server render | **Yes** for tables, text, badges, cards, inputs, submit buttons. **No** for menu drawer, menus, sorting |
| 5 | Packages | 14 installed: 12 runtime (11 in the browser file), 2 build only |
| 6 | Accessibility basics | **Pass with fixes**: touch targets and the waiting state. axe was not run |
| 7 | Server-truth STOP and approval | **Pass**; one trap |

## 1. Content rules

Headless Chrome 158; the first load of each variant repeated in the Mac's WebKit (Safari 26.4), same result.

- `/` (nothing done): `style-src-elem | inline | app.js`, one violation. It is ChatLayout's scroll rule
  (`scrollAnchoring.stylex.js`), a `<style>` added at run time.
- Adding one `tooltip` to a Button: a second, `Layer/layerSlideRules.js`.
- No script, image, font or connection violations; no `eval`.

**Smallest change that works: none to the rules.** Astryx looks for an existing element before adding
its own. Two links satisfy it:
`<link rel="stylesheet" id="astryx-layer-slide-rules" href="/slide.css">` and
`<link rel="stylesheet" data-astryx-scroll-anchoring="rule" href="/anchoring.css">`. Result: violations
`[]` through drawer, approval, STOP and composer, and with the tooltip. It relies on undocumented
behaviour, so UI-06 needs a test that fails on any violation after an upgrade.

If that breaks: two `sha256-` hashes in `style-src`. `style-src-attr 'unsafe-inline'` does not fix this;
it is needed only for server-rendered markup and would let injected markup restyle or cover the Yes button.

Correction to the earlier research: only the record pages allow inline styles (`src/http/admin/app.ts:53`),
not the owner page.

## 2. Size (KB, one minified file)

| Build | Raw | Gzip | Brotli |
|---|---|---|---|
| Full mock (AppShell, SideNav, TopNav, chat, theme) | 882.5 | **285.5** | 237.8 |
| Same, tree-shaking off | 1662.6 | 483.3 | 391.7 |
| **Chat parts, our own nav (`slim`)** | 691.8 | **223.7** | **187.3** |
| React and react-dom alone | 216.7 | 67.2 | 57.9 |
| Styles, all four files, minified | 323.9 | **49.4** | **40.1** |

Headroom is 26 KB gzip; voice code may break the bar. Dropping Astryx's composer and
layout gives 180.8.
No compression code was found in `src/owner/http`, so F-07 must add it before these figures apply.
`slim` was loaded only (zero violations, two screenshots); the interaction tests ran on the full build.

## 3. Safari

Output contains 145 `light-dark()` uses plus 123 in the theme (Safari 17.5), `@scope` in the theme
(17.4), popover (17.0), `@starting-style` (17.5) and `anchor()` (26).
Those versions are general compatibility knowledge. So Astryx's "Safari 17" means **17.5 in practice**. On 17.5 to 25 only tooltips and menus may sit
wrongly; our page needs none.

WebKit 26.4, offscreen at 1440 light and 390 dark: rendered, bottom bar, approval, composer and colours in
place, no sideways scroll. Not an iPhone: no keyboard, safe area or touch. No simulator here. A phone
needs a reachable address (D6), so no static bundle was made.

## 4. No-script table

12 KB of markup, 0 scripts. With scripting off: styled in light and dark, `th scope=col`, links, forms. A
native POST arrived under `form-action 'self'` (record pages allow it; the owner page does not).

- Ten inline `style` attributes. Owner rules block
  them: the table shows, money loses right alignment. **Record pages' rules already allow them.**
- Not working: AppShell's phone menu. At 390 there is no navigation and no menu button.
  Sorting needs script. Badges truncated at 390.

## 5. Supply chain

| Package | Published | Install script |
|---|---|---|
| @astryxdesign/core, theme-neutral 0.7.17 | 2026-11-20 | core: **yes** (prints an `init` nudge) |
| react, react-dom 19.3.1 | 2026-10-14 | no |
| @stylexjs/stylex 0.19.2 | 2026-11-12 | no |
| lucide-react 1.80.0 (ISC) | **2026-11-25 06:12 UTC** | no |
| intl-messageformat 11.2.15 (BSD-3), icu-messageformat-parser 3.5.18 | 2026-09-12 | no |
| fast-memoize 3.1.7, icu-skeleton-parser 2.1.11 | 2026-07-11 | no |
| scheduler 0.28.0; styleq 0.2.1 | 2026-09-09; 2025-02-10 | no |
| esbuild, @esbuild/darwin-arm64 0.28.2 (build only) | 2026-08-08 | esbuild: **yes** |

MIT unless marked. Scripts disabled; neither ran, and esbuild used its prebuilt package. Lockfile v3, sha256
`f8dd11b8...b2a`, integrity hash on all 14. 113 MB on disk. `npm audit` not run.

**Seen live:** pinning our six packages still pulled an hours-old lucide-react, through the theme's caret range. Use a lockfile plus a minimum release age. Our own theme would drop it.

## 6. Accessibility (own checks, not axe)

Full build. Good: no unnamed controls, duplicate ids or broken ARIA references; polite log region; skip link;
sensible tab order, 2 px focus rings; drawer closes on Escape and returns focus; 16 px composer on touch;
no sideways scroll at 320. Lowest text contrast 7.82 light, 5.98 dark (STOP).

To fix: at 390, menu and send buttons 32 px, step rows 24 px against our 44 (Yes, No and STOP were set to
44 by us). `ChatToolCalls` has only pending, running, complete and error: pending and running show the
**same spinner** and the status word is visually hidden, so "waiting for you", "failed" and "stopped" need
our own visible words. Step names use a code font. Step
keyboard toggles were read from code, not pressed.

## 7. Server truth

Server delayed 1.5 s. At 0.5 s after Yes: still waiting, "Sending your answer..."; "approved" only after
the reply. Two clicks sent one POST with the shown hash. On a 500: still
waiting, with "Nothing changed". After STOP: "Running now" at 0.5 s, "Stopped. The server confirmed it."
after. The used parts take state from props; avoid `clickAction` and `changeAction`.

**Trap:** the composer empties on Enter, before the server answers; on a 500 the words were lost. Our
handler must put them back. STOP must be our own button: the composer's replaces Send.

## What it means

- **Hybrid holds.** The plan's "use real parts on every page" trigger is half met: static parts render
  without script under record-page rules. I would not switch: the shell fails on a phone without script,
  and 24 test files would depend on a Beta. Copy its values in UI-02.
- **Assistant (UI-06), adopt:** ChatLayout, ChatMessageList, ChatMessage, ChatMessageBubble,
  ChatToolCalls (stable keys), ChatComposer, Button, Card, Text, the built theme, system fonts. **Ours:**
  shell, bottom bar, approval card, STOP, status words, 44 px sizes.
- **Guards:** size test, zero-violation browser test, lockfile, release age.

## Unverified

iPhone, Safari 17.x, Firefox, the on-screen keyboard, axe, screen readers, voice and streaming load,
advisories, and whether an upgrade keeps the two hooks in measure 1.
