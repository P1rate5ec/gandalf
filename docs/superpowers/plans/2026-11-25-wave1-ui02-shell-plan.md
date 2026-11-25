# UI-02 Shell and Look Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the owner's record pages six places, one light-and-dark look, plain words and a phone bottom bar, with no script and no change to any service, write or schema.

**Architecture:** `src/domain/design/` (pure, no imports outside `src/domain`) holds the copied token values, the contrast arithmetic, the shared base style sheet and the word list. The record pages (`src/http/admin`) and the owner page (`src/owner/http/page.ts`) each build their own sheet from it; neither imports the other. One table, `src/http/admin/places.ts`, drives the rail, the bottom bar, the sub-tabs, `/more` and `/settings`. Addresses do not move.

**Tech Stack:** TypeScript on Node 26, Fastify, our own `html` template, Vitest, Biome, pnpm. No new package.

**Spec:** `docs/superpowers/specs/2026-11-25-wave1-owner-workplace-design.md` (sections 1 to 4, UI-02 row of section 10, section 11), approved as D-103. Background: `docs/research/2026-11-25-ui01-astryx-trial.md`, `docs/research/2026-11-25-our-inventory.md`, `docs/research/2026-11-25-astryx-and-ui-patterns.md`.

**Starts only after** the recorded gate on the merged tree passes (D1). Own worktree and lane. Read from `e2c77a0`; re-locate line numbers before use.

## Global Constraints

- No script on any record page. `SECURITY_HEADERS` in `src/http/admin/app.ts` stays byte-identical (`default-src 'none'`), as do `PHOTO_PAGE_CSP`, the stock item page's policy and `HEADERS` in `src/owner/http/app.ts`.
- No new package. No file under `src/services`, `src/db`, `src/config`, `src/tools` or `scripts/import_boundaries` changes. No new POST route (the count stays 12).
- `src/http/admin` imports only services, domain, config, adapter ports and itself; `src/owner/http` does not import `src/http/admin`, nor the other way round. `pnpm boundaries` passes unchanged.
- Places: Home, Inbox, Schedule, Jobs, Money, Shop; then Assistant and Settings. Phone (under 768 px): fixed bottom bar Home, Inbox, Assistant, Jobs, More.
- System fonts; 14 px desk, 16 px touch; 4 px steps; radii 4, 8, 12; 36 px controls, 44 px on touch; borders before shadows; motion 125 ms, off when asked. One filled button per group. States always colour plus a word.
- Contrast 4.5:1 in both themes; keyboard for everything; visible focus; no sideways scroll at 320; a page under 60 KB compressed. Every list page at most two taps from Home; a record three.
- Nothing is stated that is not on record. No invented fact, example or figure.
- Every dynamic value still goes through `html`; a `class` attribute never interpolates a record's field (`tests/unit/http/admin_markup.test.ts`).
- A file approaching 400 lines is split by responsibility (rulebook). TDD: each test is seen to fail first, and the red line goes in the session log. Commit by explicit path; messages end `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No push.
- While the machine is loaded, run only the files named in a step; the whole suite is the coordinator's gate.

## Review Focus

1. **Time zone unset:** every time on every page says "time zone not set" beside it, and no page falls back silently. (Task 4)
2. **A very long unbroken name, number or hostile text at 320 px** (the call page holds the caller's words): it wraps inside its card and nothing scrolls sideways. (Task 7)
3. **An old bookmark** (`/leads`, `/calls?before=...`, `/contacts/<id>`, `/estimates/new`): answers at the same address with 200, not a redirect and not 404. (Task 3)
4. **A browser without `light-dark()`** (Safari before 17.5): the light page, readable, not unstyled text on black. (Task 1)
5. **The bottom bar over the last control on a phone:** the last link or button can be scrolled and tabbed clear of it. (Task 7)

## Contradictions found

Recommended rulings; the tasks follow them. None widens the item.

| # | Design says | Code or other text says | Ruling |
|---|---|---|---|
| C1 | Home has an Approvals sub-tab | `/approvals` is F-04, which comes after | The tab is added by F-04. A tab that leads to a 404 is worse |
| C2 | "Sending: not known" while the worker's state is unrecorded | No record exists before F-02; layout says "nothing here is sent", `OFFICE_NOTE` "Nothing is sent", `/functions` and `/follow-ups` "nothing can leave" | The shell footer says "Sending: not known" on every page until F-02; those page-wide claims go |
| C3 | (same) | Outbox rows carry `SIMULATED_LABEL` "SIMULATED, NOT SENT"; `src/services/delivery/source_follow_up.ts` can deliver such a row when the worker is on | Keep the label on rows in UI-02 (it is a safety label pinned by tests); for Bobby or the coordinator: F-04 or F-02 must show the real delivery state |
| C4 | Values from the neutral theme; radii 4, 8, 12; system fonts; 125 ms | Neutral: radii 6, 10, 12, font Figtree, fast 125 ms. Core: 4, 8, 12, system fonts, 175 ms | Colours and 125 ms from neutral; radii, fonts, sizes, spacing from core |
| C5 | Contrast 4.5:1 | Neutral status text (`--color-text-success` and others) falls to 4.06 on the hovered page background and 3.95 on the grey fill | Status text only on card or surface; on pills use `--color-on-*-muted` over `--color-*-muted` |
| C6 | A page under 60 KB compressed | `src/http/admin` compresses nothing | Measure gzip of the body; add no compression (loopback). F-07 decides |
| C7 | Transcript "words only" | A turn can be "interrupted" or "not confirmed heard" | Keep those two as words ("cut off", "may not have been heard"): dropping them overstates what the caller heard |
| C8 | Every "time zone not set" beside the time | `admin_tables` pins `td.when` no-wrap | No-break spaces inside the instant, one ordinary space before "(time zone not set)", so only the notice wraps |
| C9 | No engineer's words outside Details | `/follow-ups` has over a dozen forms where the owner types ids and codes, plus a settings table | They move into a Details block on that page, unchanged. Replacing them is not UI-02 |
| C10 | Plan's acceptance: "all 39 preview pages in two taps" | Design: list pages two, records three. The preview has 24 list pages (26 after this item) plus one per call and contact | The design governs |
| C11 | Table gives Home only Tasks, Approvals, Unanswered; Settings lists two pages under "Automatic messages" | Each address needs its own tab to be marked current | Home and Settings list themselves first; `/functions` is "Automatic messages", `/follow-ups` is "Waiting and sent" |
| C12 | Section 10: UI-02 is builder plus reviewer. The paragraph under it: failing tests by one agent, a different implementer | | The table governs here (no authority, money or personal data change): the builder writes the tests first and records the red |
| C13 | The heat map and count tiles go in UI-02; Home is UI-03 | `getOverview` computes both | UI-02 stops showing them and leaves the service; UI-03 removes the query |
| C14 | "Inspection" removed | `Basic realm="inspection"` (pinned by `admin_auth`) and CLI texts | Kept: the realm is part of sign-in, and the CLI is not a page |
| C15 | Every page in the look | Print documents (`printPage`) are customer paper outside the shell | Kept as they are, white |

---

### Task 1: Tokens and contrast

**Files:** Create `src/domain/design/tokens.ts`, `src/domain/design/contrast.ts`, `tests/unit/design/tokens.test.ts`, `tests/unit/design/contrast.test.ts`. Delete `src/http/admin/styles/contrast.ts` and `tests/unit/http/admin_contrast.test.ts` in Task 2 (not here, so this task compiles alone).

**Interfaces — Produces:**
```ts
export type Theme = "light" | "dark";
export type ColorToken = `--color-${string}`; // narrowed by the builder to the union of the 31 names in the table below
export const COLOR_TOKENS: Readonly<Record<ColorToken, readonly [light: string, dark: string]>>;
export const FIXED_TOKENS: Readonly<Record<string, string>>;
export function colorOf(token: ColorToken, theme: Theme): string;
export function tokensCss(): string;
// contrast.ts: parseColour (now also #rrggbbaa), over, contrastRatio as today, and
export interface ContrastPair { readonly name: string; readonly fg: ColorToken; readonly bg: readonly ColorToken[]; readonly min: 4.5 | 3 }
export const CONTRAST_PAIRS: readonly ContrastPair[]; // bg: layers, last one opaque
export const PRINT_PAIRS: readonly { readonly name: string; readonly fg: string; readonly bg: string }[];
export function pairRatio(pair: ContrastPair, theme: Theme): number;
```

Source: Astryx 0.7.18, commit `4b3cf13712669ee7962713ee224db76015922de8`. Colours are in `packages/themes/neutral/src/neutralTheme.ts` with stops resolved through `packages/themes/neutral/src/neutralPaletteRefs.generated.ts`:

| Token | Light | Dark | Token | Light | Dark |
|---|---|---|---|---|---|
| `--color-background-body` | `#f1f1f1` | `#1b1b1b` | `--color-text-info` | `#0067ce` | `#a1caff` |
| `--color-background-surface` | `#ffffff` | `#262626` | `--color-text-success` | `#2f7d33` | `#90ca90` |
| `--color-background-card` | `#ffffff` | `#1b1b1b` | `--color-text-warning` | `#836700` | `#eec448` |
| `--color-background-gray` | `#e2e2e2` | `#303030` | `--color-text-error` | `#c0262c` | `#ffaea7` |
| `--color-accent` | `#1b1b1b` | `#f1f1f1` | `--color-info-muted` | `#b9d7ff` | `#88bcff3D` |
| `--color-on-accent` | `#ffffff` | `#111111` | `--color-success-muted` | `#bce0bb` | `#90ca903D` |
| `--color-accent-muted` | `#d4d4d4` | `#474747` | `--color-warning-muted` | `#fae19e` | `#e2b6233D` |
| `--color-overlay-hover` | `#0000000D` | `#ffffff0D` | `--color-error-muted` | `#ffc4be` | `#ff98903D` |
| `--color-overlay-pressed` | `#0000001A` | `#ffffff1A` | `--color-on-info-muted` | `#003978` | `#a1caff` |
| `--color-text-primary` | `#000000` | `#ffffff` | `--color-on-success-muted` | `#00490b` | `#90ca90` |
| `--color-text-secondary` | `#474747` | `#9e9e9e` | `--color-on-warning-muted` | `#4b3900` | `#eec448` |
| `--color-text-disabled` | `#919191` | `#525252` | `--color-on-error-muted` | `#76000c` | `#ffaea7` |
| `--color-text-accent` | `#1b1b1b` | `#f1f1f1` | `--color-error` | `#c9303a` | `#ff705d` |
| `--color-text-gray` | `#1b1b1b` | `#d4d4d4` | `--color-on-error` | `#ffffff` | `#111111` |
| `--color-icon-secondary` | `#6a6a6a` | `#9e9e9e` | `--color-border-emphasized` | `#d4d4d4` | `#525252` |
| `--color-border` | `#00000014` | `#ffffff1A` | | | |

`--duration-fast: 125ms` is the same file's `motion: {fast: 125, ...}`. The rest is `packages/core/src/theme/tokens.stylex.ts`: `--spacing-1` to `-6` = `0.25rem`, `0.5rem`, `0.75rem`, `1rem`, `1.25rem`, `1.5rem`; `--spacing-8: 2rem`, `--spacing-10: 2.5rem`, `--spacing-11: 2.75rem`, `--spacing-12: 3rem`; `--size-element-lg: 36px`; `--border-width: 1px`; `--radius-inner: 4px`, `--radius-element: 8px`, `--radius-container: 12px`, `--radius-full: 9999px`; `--focus-outline-width: 2px`, `--focus-outline-offset: 3px`; `--font-family-body: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`; `--font-family-code: "SF Mono", Monaco, Consolas, monospace`; `--font-size-sm: 0.75rem`, `-base: 0.875rem`, `-lg: 1.0625rem`, `-xl: 1.25rem`, `-2xl: 1.5rem`; `--font-weight-normal: 400`, `-medium: 500`, `-semibold: 600`, `-bold: 700`; `--text-body-leading: 1.4286`, `--text-heading-1-leading: 1.3333`, `--text-heading-2-leading: 1.4`; `--ease-standard: cubic-bezier(0.24, 1, 0.4, 1)`.

Touch sizes are computed, not copied, from neutral's touch rule (base 16, ratio 1.1736): sm `0.875rem`, base `1rem`, lg `1.1875rem`, xl `1.375rem`, 2xl `1.625rem`. No shadow token is taken. Ours: `--control-border: var(--color-icon-secondary)` (`--color-border-emphasized` is 1.5:1, too faint for a field's edge).

The header comment of `tokens.ts` names the two files, the commit, what is computed, and then holds this text word for word (wrap it, change nothing):

```text
MIT License

Copyright (c) 2026 Meta Platforms, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

- [ ] **Step 1: Write the failing tests**

```ts
// tokens.test.ts
test("the values are the ones read from Astryx", () => {
	expect(Object.keys(COLOR_TOKENS)).toHaveLength(31);
	expect(COLOR_TOKENS["--color-background-surface"]).toEqual(["#ffffff", "#262626"]);
	expect(COLOR_TOKENS["--color-text-secondary"]).toEqual(["#474747", "#9e9e9e"]);
	expect(COLOR_TOKENS["--color-on-error-muted"]).toEqual(["#76000c", "#ffaea7"]);
	expect(FIXED_TOKENS).toMatchObject({ "--radius-inner": "4px", "--radius-element": "8px", "--radius-container": "12px", "--size-element-lg": "36px", "--duration-fast": "125ms" });
});
test("light and dark follow the device; without light-dark() the light page stands (Review Focus 4)", () => {
	const css = tokensCss();
	const [plain, upgraded] = css.split("@supports (color: light-dark(#000, #fff))");
	expect(plain).toContain("color-scheme: light;");
	expect(plain).toContain("--color-text-primary: #000000;");
	expect(plain).not.toContain("light-dark(");
	expect(upgraded).toContain("color-scheme: light dark;");
	expect(upgraded).toContain("--color-text-primary: light-dark(#000000, #ffffff);");
});
test("the source file carries the licence notice", () => {
	// the test joins the comment lines with one space before it looks
	const source = readFileSync("src/domain/design/tokens.ts", "utf8").replace(/\s*\n\s*\*\s*/g, " ");
	for (const line of ["Copyright (c) 2026 Meta Platforms, Inc.", "Permission is hereby granted, free of charge", "The above copyright notice and this permission notice shall be included", 'THE SOFTWARE IS PROVIDED "AS IS"', "packages/core/src/theme/tokens.stylex.ts", "packages/themes/neutral/src/neutralTheme.ts", "4b3cf13712669ee7962713ee224db76015922de8"])
		expect(source).toContain(line);
});
// contrast.test.ts: the arithmetic tests of admin_contrast.test.ts move here unchanged, plus
test("eight-digit hex is translucent", () => {
	expect(parseColour("#0000000D").a).toBeCloseTo(0.051, 3);
});
test.each(CONTRAST_PAIRS.flatMap((p) => (["light", "dark"] as const).map((t) => [`${p.name}, ${t}`, p, t] as const)))("%s", (_n, pair, theme) => {
	expect(pairRatio(pair, theme)).toBeGreaterThanOrEqual(pair.min);
});
test("text needs 4.5, the focus ring and a field's edge 3, disabled text is never a pair", () => {
	for (const p of CONTRAST_PAIRS) {
		expect(p.min === 3).toBe(/focus|edge/.test(p.name));
		expect(p.fg).not.toBe("--color-text-disabled");
	}
});
```

- [ ] **Step 2:** `npx vitest run tests/unit/design` → FAIL, module not found.
- [ ] **Step 3: Implement.** Pairs: primary and secondary text on body, surface, card and each under hover; `text-gray` on `background-gray`; the four `text-*` on card and surface; the four `on-*-muted` on their fills over body, surface and card; `on-accent` on `accent`; `on-error` on `error`; focus ring (`accent`) on body, surface, card; field edge (`icon-secondary`) on surface and card. `PRINT_PAIRS` keeps the four print pairs of today's file (`#111111`, `#444444` on `#FFFFFF` and `#F0F0F0`).
- [ ] **Step 4:** same command → PASS. `pnpm typecheck && pnpm boundaries` → exit 0.
- [ ] **Step 5:** `git add src/domain/design/tokens.ts src/domain/design/contrast.ts tests/unit/design/tokens.test.ts tests/unit/design/contrast.test.ts`; commit `feat: design tokens copied from Astryx, with contrast in both themes`.

### Task 2: The shared sheet and the record pages' sheet

**Files:** Create `src/domain/design/base.ts` (reset, type, links, focus, buttons, fields, cards, pills, touch sizes, reduced motion). Rewrite `src/http/admin/styles/*.ts`, where `base.ts` keeps only what the owner page does not share (delete `tokens.ts`, `contrast.ts`). Modify `src/http/admin/components.ts` and every `view_*.ts` that calls `pagehead` or `stat`. Delete `tests/unit/http/admin_contrast.test.ts`. Update `tests/unit/http/admin_print.test.ts`, `admin_motion.test.ts`, `tests/integration/http/admin_design.test.ts`, `admin_tables.test.ts`.

**Interfaces — Consumes:** Task 1. **Produces:**
```ts
export const BASE_CSS: string;                         // domain/design/base.ts; comment-free use by both sheets
export function pagehead(o: { title: SafeHtml | string; tags?: SafeHtml; lede?: SafeHtml | string }): SafeHtml; // no eyebrow
// removed from components.ts: stat, StatTone. Tone names stay ("mint" is success, "copper" warning, "danger" error).
```
Class names that tests and later items rely on stay: `panel`, `empty`, `pill pill-*`, `scroll`, `table-panel`, `c-*`, `cell-*`, `turn*`, `feed*`, `facts`, `btn`, `btn-ghost`, `note`, `skip`, `desk-card`, `desk-actions`. New: `btn-primary`.

- [ ] **Step 1: Write the failing tests** (in the files named)

```ts
// admin_tables.test.ts, replacing "no new colour" and "corner ticks"
test("every colour comes from a token: no literal outside the token block and the print sheet", () => {
	const rules = cssRules(STYLESHEET).filter((r) => r.at !== "@media print" && r.selector !== ":root");
	for (const r of rules) expect(r.body, r.selector).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i);
});
test("what was removed is gone", () => {
	for (const gone of ["hud", "--tick", "heat", "eyebrow", "brand-mark", "radial-gradient", "backdrop-filter", "box-shadow: 0 0 12px", ".stat"])
		expect(STYLESHEET, gone).not.toContain(gone);
	expect(STYLESHEET).not.toMatch(/letter-spacing:\s*0\.(0[4-9]|[1-9])/);
	expect(STYLESHEET).not.toContain("text-transform: uppercase");
});
// admin_motion.test.ts, whole file replaced
test("nothing animates on entry; a transition takes 125 ms and stops when asked", () => {
	for (const r of cssRules(STYLESHEET).filter((r) => !(r.at ?? "").includes("prefers-reduced-motion"))) {
		expect(r.body, r.selector).not.toMatch(/animation(-name)?:\s*(?!none)/);
		const t = /transition:\s*([^;]+)/.exec(r.body)?.[1];
		if (t !== undefined && t !== "none !important") expect(t).toContain("var(--duration-fast)");
	}
	const reduced = STYLESHEET.slice(STYLESHEET.indexOf("@media (prefers-reduced-motion: reduce)"));
	expect(reduced).toContain("transition-duration: 0.001ms !important");
});
// admin_design.test.ts, required rules
for (const needle of ["color-scheme: light dark", ":focus-visible", "outline: var(--focus-outline-width) solid var(--color-accent)", "@media (prefers-reduced-motion: reduce)", "@media print", "@media (pointer: coarse), (width < 768px)", "min-height: var(--spacing-11)", "overflow-wrap: anywhere", "unicode-bidi: isolate"]) expect(css, needle).toContain(needle);
test("the timestamps fault: a time in a facts card may wrap and its label may shrink", () => {
	const rules = cssRules(STYLESHEET);
	const when = rules.filter((r) => selectorsOf(r).some((s) => /dd\.when$/.test(s))).map((r) => r.body).join(";");
	expect(when).not.toMatch(/white-space:\s*nowrap/);
	const grid = rules.find((r) => r.at === null && selectorsOf(r).includes("dl.facts"))?.body ?? "";
	expect(grid).toMatch(/grid-template-columns:\s*minmax\(0, [\d.]+rem\) minmax\(0, 1fr\)/);
});
```

- [ ] **Step 2:** `npx vitest run tests/unit/http/admin_print.test.ts tests/unit/http/admin_motion.test.ts tests/unit/http/admin_markup.test.ts tests/integration/http/admin_design.test.ts tests/integration/http/admin_tables.test.ts` → the new tests FAIL.
- [ ] **Step 3: Implement.** One breakpoint, written `@media (width < 768px)` (Chromium rounds `max-width: 767.99px` up). Body 14 px, 16 px with fields at 16 px under the touch rule; buttons, `.btn`, fields, `summary`, tabs and places 36 px high, 44 px under it. A plain `button` or `.btn-ghost` is outlined; only `.btn-primary` is filled; `.btn` alone is outlined too. The overrun's cause: `td.when, dd.when { white-space: nowrap }` beside a `max-content` label column in a 280 to 340 px card. Also `dl.facts > div { display: contents }` (money and totals wrap their pairs in `div`). The resale desk's tiles (`view_resale.ts:32-44`) become `<dl class="facts">` with the same labels and numbers. Pill text uses the `on-*-muted` tokens (C5). Comments stay stripped from the shipped sheet.
- [ ] **Step 4:** same command → PASS, plus `npx vitest run tests/unit/design tests/unit/http tests/integration/http/admin_resale.test.ts tests/integration/http/admin_office.test.ts` → PASS.
- [ ] **Step 5:** commit the named files: `feat: record pages on the new tokens; timestamps no longer overrun`.

### Task 3: Places, rail, bottom bar, tabs, `/more`, `/settings`

**Files:** Create `src/http/admin/places.ts`, `src/http/admin/view_more.ts`, `tests/unit/http/admin_places.test.ts`. Modify `src/http/admin/layout.ts`, `styles/shell.ts`, `app.ts` (two GET routes), `pages.ts`, every caller that passes `writes: true` (the option goes), `view_call.ts` (`messagePage`: "Back to Home"), `src/cli/ui_preview.ts` (`LIST_FILES`, `OWN_FILE` gain `more` and `settings`, pages rendered). Update `tests/integration/http/support.ts` (`listRoutes`), `page_checks.ts`, `admin_design.test.ts`, `admin_contacts.test.ts`, `admin_follow_ups.test.ts`, `admin_tables.test.ts`, `tests/integration/cli/ui_preview.test.ts`.

**Interfaces — Produces:**
```ts
export interface Tab { readonly href: string; readonly label: string; readonly about: string }
export interface Place { readonly id: "home" | "inbox" | "schedule" | "jobs" | "money" | "shop" | "assistant" | "settings"; readonly href: string; readonly label: string; readonly icon: IconName; readonly tabs: readonly Tab[] }
export const PLACES: readonly Place[];
export const BAR: readonly Place["id"][];              // ["home", "inbox", "assistant", "jobs"]; More is added by the layout
export function placeOf(active: string): Place | undefined; // by tab href
export function page(o: { title: string; active: string; fmt: Formatter; body: SafeHtml; detail?: boolean }): SafeHtml;
export function morePage(fmt: Formatter): SafeHtml;
export function settingsPage(fmt: Formatter): SafeHtml;
export const renderMore: (ctx: PageContext) => SafeHtml;  // pages.ts; also renderSettings
```

Where each address goes. **No address moves; each keeps its handler.**

| Place (href) | Tabs: label → existing address |
|---|---|
| Home `/` | Home `/`, Tasks `/tasks`, Unanswered questions `/unanswered` (F-04 adds Approvals `/approvals`) |
| Inbox `/calls` | Calls `/calls`, Contacts `/contacts`, Inquiries `/resale/inquiries` |
| Schedule `/appointments` | Appointments `/appointments` (one tab: no strip) |
| Jobs `/jobs` | Leads `/leads`, Estimates `/estimates`, Jobs `/jobs`, Suppliers `/suppliers` |
| Money `/money` | Money `/money`, Invoices `/invoices`, Sales `/resale/sales` |
| Shop `/resale` | Resale desk `/resale`, Stock `/resale/stock`, Buying `/resale/buying`, Products `/products`, Offers `/offers` |
| Assistant `/assistant` | Activity `/assistant`, Computer `/desk` |
| Settings `/settings` (new) | Settings `/settings`, Automatic messages `/functions`, Waiting and sent `/follow-ups`, Price book `/price-book` |

Not in any list and reached from their parent as today: `/calls/:id`, `/contacts/:id`, `/estimates/new|:id|:id/revise|:id/print`, `/jobs/:id` and its `change-order`, `invoice`, `photos`, `/change-orders/:id(/print)`, `/invoices/new|:id|:id/print`, `/suppliers/new|:id|:id/request|:id/words`, `/price-book/import`, `/resale/stock/:id`, `/resale/inquiries/:id`, `/follow-ups/outbox/:id`, the picture addresses, `/assistant/open`, `/healthz`, `/readyz`.

Markup decisions: skip link; `<header class="topbar">` (product name "Nick AI OS", on a record page a link back to its list); `<nav class="rail" aria-label="Places">` (desk, all eight); `<nav class="tabs" aria-label="In <place>">` when a place has two or more tabs; `<main id="main">`; `<footer>` with the time-zone line and "Sending: not known"; `<nav class="bar" aria-label="Places">` last (phone only, `position: fixed`, `padding-bottom: env(safe-area-inset-bottom)`; `main` and `scroll-padding-bottom` leave room for it). Exactly one link carries `aria-current="page"` on a list page: the tab, or the rail link when there is no strip, or More in the bar on `/more`. Place links otherwise carry `aria-current="true"` for the active place; More carries it when the place is not in the bar. A record page marks `"true"` only. Tabs wrap; they never scroll. No `<button>` or `<form>` in the shell (`admin_owner_day` forbids them on `/assistant`).

- [ ] **Step 1: Write the failing tests**

```ts
// admin_places.test.ts
test("six places, then Assistant and Settings; the bar is four of them", () => {
	expect(PLACES.map((p) => p.label)).toEqual(["Home", "Inbox", "Schedule", "Jobs", "Money", "Shop", "Assistant", "Settings"]);
	expect(BAR).toEqual(["home", "inbox", "assistant", "jobs"]);
});
test("every old list address has exactly one tab", () => {
	const old = ["/", "/calls", "/contacts", "/leads", "/appointments", "/tasks", "/products", "/offers", "/desk", "/functions", "/follow-ups", "/resale", "/resale/stock", "/resale/inquiries", "/resale/buying", "/resale/sales", "/assistant", "/unanswered", "/money", "/estimates", "/jobs", "/invoices", "/suppliers", "/price-book"];
	expect(PLACES.flatMap((p) => p.tabs.map((t) => t.href)).sort()).toEqual([...old, "/settings"].sort());
});
// admin_design.test.ts (LIST_PAGES gains "/more", "/settings"; currentPageLinks(url) toEqual [url] stays)
test("old addresses answer where they were (Review Focus 3)", async () => {
	for (const url of [...LIST_PAGES, ...OFFICE_FORM_PAGES.map((p) => p.path), "/calls?before=2030-01-07T00:00:00.000Z", `/calls/${rich.callId}`, `/contacts/${rich.contactId}`]) {
		const res = await get(rich.app, url);
		expect(res.statusCode, url).toBe(200);
		expect(res.headers.location, url).toBeUndefined();
	}
});
test("a record page marks its place and no page; an unknown address marks nothing", async () => {
	const call = (await get(rich.app, `/calls/${rich.callId}`)).body;
	expect(currentPageLinks(call)).toEqual([]);
	expect(call).toMatch(/<nav class="rail"[\s\S]*<a href="\/calls"[^>]*aria-current="true"/);
	expect((await get(rich.app, "/nope")).body).not.toMatch(/aria-current=/);
});
test("More and Settings are plain lists of links", async () => {
	const more = (await get(rich.app, "/more")).body;
	for (const p of PLACES) for (const t of p.tabs) expect(more).toContain(`<a href="${t.href}"`);
	expect(more).not.toMatch(/<form|<button|<input/);
	const settings = (await get(rich.app, "/settings")).body;
	for (const href of ["/functions", "/follow-ups", "/price-book"]) expect(settings).toContain(`<a href="${href}"`);
});
test("the shell claims nothing about sending", async () => {
	const body = (await get(rich.app, "/calls")).body;
	expect(body).toContain("Sending: not known");
	for (const gone of ["read-only", "owner actions", "nothing here writes", "Inspection"]) expect(body, gone).not.toContain(gone);
});
```
In `admin_contacts.test.ts` "nav has a Contacts link" reads `/calls` instead of `/`; in `admin_follow_ups.test.ts` line 78 becomes `not.toContain("read-only")`; `admin_auth.test.ts`'s POST count stays 12.

- [ ] **Step 2:** `npx vitest run tests/unit/http/admin_places.test.ts tests/integration/http/admin_design.test.ts` → FAIL.
- [ ] **Step 3: Implement** the interfaces above. `structureProblems` gains: every `<nav>` has an `aria-label`; no `tabindex` above 0. `/more` shows each place as an `<h2>` with its tabs and their one-line `about`.
- [ ] **Step 4:** `npx vitest run tests/unit/http tests/integration/http/admin_design.test.ts tests/integration/http/admin_contacts.test.ts tests/integration/http/admin_follow_ups.test.ts tests/integration/http/admin_auth.test.ts tests/integration/http/admin_owner_day.test.ts tests/integration/http/admin_hostile.test.ts tests/integration/http/admin_tables.test.ts tests/integration/cli/ui_preview.test.ts` → PASS; `pnpm typecheck` → 0.
- [ ] **Step 5:** commit: `feat: six places, bottom bar, tabs, More and Settings`.

### Task 4: Words, times and the pages' own text

**Files:** Create `src/domain/design/owner_words.ts`, `tests/unit/design/owner_words.test.ts`, `src/http/admin/view_follow_ups_details.ts` (the typed forms and settings move there: `view_follow_ups.ts` is 430 lines, over the size rule), `tests/integration/cli/preview_checks.ts` (called from `ui_preview.test.ts`, so no second preview is built). Modify `components.ts`, `format.ts`, `layout.ts`, `views.ts` and the view files in the table. Update `admin_views.test.ts`, `admin_contacts.test.ts`, `admin_tables.test.ts`, `admin_follow_ups.test.ts`, `admin_markup.test.ts` (nothing new in class attributes), `ui_preview.test.ts`.

**Interfaces — Produces:**
```ts
export const OWNER_WORDS: Readonly<Record<string, string>>;
export function ownerWords(stored: string): string;          // own-property lookup, else "_" becomes a space
export interface BannedWord { readonly word: string; readonly pattern: RegExp }
export const BANNED_WORDS: readonly BannedWord[];
export const words = ownerWords;                             // components.ts; statusPill keeps toneOf(stored)
export function said(stored: string | null): SafeHtml;       // components.ts: <span class="said">…</span>, or "-"
export function details(summary: string, content: SafeHtml): SafeHtml; // <details class="more"><summary>…
export function definePreviewChecks(read: (file: string) => string, files: () => readonly string[]): void; // preview_checks.ts
// format.ts: Formatter is unchanged; time() appends " (time zone not set)" when none is configured
```

Word map (stored → shown): `caller_hangup` "caller hung up"; `assistant_hangup` "receptionist ended the call"; `limit_reached` "reached the call limit"; `provider_failure` "a phone or voice service failed"; `internal_failure` "our system failed"; `pending_owner_approval`, `pending_approval`, `awaiting_release` "waiting for your yes"; `estimate_scheduled` "estimate visit booked"; `no_show` "missed visit"; `review_unverified` "check details"; `message_approval` "message to approve"; `offer_review` "offer to look at"; `superseded` "replaced"; `escalate` "passed to you"; `accept` "offer accepted"; `counter` "counter-offer"; `reject` "turned down"; `disabled` "negotiation off"; `not_applicable` "does not apply"; `not_asked` "not asked"; `dtmf` "keys pressed"; `seeded` "example data"; `interrupted` "cut off"; `estimate_day_2_5_10` "estimate follow-up, days 2, 5 and 10"; `product_quote_day_2_5_10` "quote follow-up, days 2, 5 and 10"; `cold_lead_30_60_90` "quiet lead, days 30, 60 and 90". The builder may add entries, never a status that changes meaning. A queued follow-up and an outbox row are "waiting to go".

Banned outside Details, case-insensitive whole words: turn and turns (not before "on" or "off"), tool call, tool invocation, invocation, outbox, inspection, read-only, dry run, engine, queue, queued, trigger, triggers, payload, SHA-256, tier, allow-listed, kill switch, session, sessions, provider, audit, token, tokens, policy version, negotiation event, pnpm, UTC, copper, mint, undefined, null; and any `snake_case` word in text content. **Scope:** visible text plus `aria-label` and `placeholder` (the last two are not checked for snake_case: some fields still need a typed code, C9). **Exempt:** `<details class="more">` and `.said`. `said` wraps only stored free text (a person's or a record's own words: task title and body, lead details, job, location, timing and budget, notes, purposes, message bodies, transcript, requests and answers, captions); page copy may never use it, and the reviewer checks that.

| File | Change |
|---|---|
| `views.ts` | Title "Home". Heat map and tiles go. Open work is a list, each line `<li><a href="/tasks">label</a> <b>n</b></li>`, then Urgent calls, Recent calls. The "Turns" column and feed count go |
| `view_contacts.ts` | Lede: "Newest first. Numbers and emails are masked here; open a contact for the full record." The id column stays (forms on Waiting and sent ask for it) |
| `view_lists.ts` | Leads lede "Work people asked for, newest first."; the time-zone note uses the shared words; "Policy" and "Negotiation events" tables go under Details; "Policy version" is "Rules version" |
| `view_assistant.ts` | "Tasks, steps and what waits for an answer ..." keeps its link; Turns and Tokens, Runs and History go under Details |
| `view_desk.ts` | Title "Computer"; "Live sessions" → "In use now", "tier 2 and above" and "short-lived, allow-listed" go, "Kill switch" → "Stop all computer control"; sentence: "Computer control is stopped. Nothing can run." |
| `view_functions.ts` | Title "Automatic messages"; note: "Each message is off until you turn it on."; "Last decision" stays; "outbox row" → "message"; "shared trigger sent under n" → "sent together with number n" |
| `view_follow_ups.ts` | Title "Waiting and sent"; Dry run → "What would go out now"; Outbox → "Messages made"; Queue → "Waiting to go"; Trigger → "Why"; "Run the engine now (simulated)" → "Check now what is due"; the page-wide claim goes (C2); every `typed(...)` form and the settings table move into one `details("Details: record by hand", ...)` (C9) |
| `view_office_common.ts` | `OFFICE_NOTE`: "A document you send waits for your yes first. No money moves here."; `RELEASE_NOTE` keeps its words |
| `view_resale.ts` | "sends them to the model provider" → "sends them to an outside service"; "(resale.aged_days)" goes |
| `view_money.ts`, `layout.ts` footer | "Time zone not set" wording; footer "Times are in America/Toronto." or "Time zone not set: times are in UTC." (the one allowed UTC is shown only when unset, and the preview sets a zone) |

- [ ] **Step 1: Write the failing tests**

```ts
// owner_words.test.ts
test("a known word is the owner's, an unknown one only loses its underscores", () => {
	expect(ownerWords("provider_failure")).toBe("a phone or voice service failed");
	expect(ownerWords("job_site_note")).toBe("job site note");
	expect(ownerWords("constructor")).toBe("constructor");
});
test("no shown word is itself banned", () => {
	for (const shown of Object.values(OWNER_WORDS)) for (const b of BANNED_WORDS) expect(b.pattern.test(shown), `${shown}: ${b.word}`).toBe(false);
});
test("turn off is fine, turns is not", () => {
	const turn = BANNED_WORDS.find((b) => b.word === "turn");
	expect(turn?.pattern.test("Turn reminders off")).toBe(false);
	expect(turn?.pattern.test("12 turns")).toBe(true);
});
// preview_checks.ts, inside definePreviewChecks
test("no internal word is shown outside Details, on any preview page", () => {
	const hits: string[] = [];
	for (const file of files()) for (const text of visibleText(read(file))) for (const b of BANNED_WORDS) if (b.pattern.test(text)) hits.push(`${file}: ${b.word}: ${text.slice(0, 60)}`);
	expect(hits).toEqual([]);
});
test("the check can fail: a page with the word is caught, the same word in Details is not", () => {
	const banned = (body: string) => visibleText(body).some((t) => BANNED_WORDS.some((b) => b.pattern.test(t)));
	expect(banned("<main><p>3 turns</p></main>")).toBe(true);
	expect(banned('<main><details class="more"><p>3 turns</p></details></main>')).toBe(false);
});
test("at most one filled button in a form, a card, a cell or a message", () => {
	for (const file of files()) for (const group of read(file).match(/<form[\s\S]*?<\/form>|<li class="desk-card[\s\S]*?<\/li>|<td[\s\S]*?<\/td>|<p class="message-actions[\s\S]*?<\/p>/g) ?? [])
		expect((group.match(/btn-primary/g) ?? []).length, file).toBeLessThanOrEqual(1);
});
// admin_views.test.ts, "unconfigured timezone" (Review Focus 1): for /appointments, /calls, /tasks, / and the call page
const times = body.match(/\d{4}-\d{2}-\d{2}[\s ]\d{2}:\d{2}[\s ]UTC/g) ?? [];
expect(times.length).toBeGreaterThan(0);
expect(body.match(/UTC \(time zone not set\)/g) ?? []).toHaveLength(times.length);
```
Patterns carry no `g` flag (a stateful `test` would skip pages). `visibleText` is in `preview_checks.ts`: it drops `style`, `details.more` and `.said` elements, then returns text nodes, `aria-label` and `placeholder` values. The configured case keeps `2030-01-08 10:00 EST` matched with either kind of space. "overview counts" becomes `expect(body).toMatch(/urgent<\/a> <b>1<\/b>/)`; "seeded" becomes "example data"; the `toneOf` check in `admin_tables` accepts a label whose stored forms (`OWNER_WORDS` reversed, plus the label with underscores) include one of that tone.

- [ ] **Step 2:** `npx vitest run tests/unit/design/owner_words.test.ts tests/integration/cli/ui_preview.test.ts` → FAIL with a list of hits (keep it in the log).
- [ ] **Step 3: Implement** the table. If a hit comes from text a service wrote, wrap it with `said` (services do not change here) and list it in the session log.
- [ ] **Step 4:** those files plus `tests/integration/http/admin_*.test.ts tests/regression/b_http_held_out.test.ts` → PASS.
- [ ] **Step 5:** commit: `feat: the owner's words, times in the business zone`.

### Task 5: The call page

**Files:** Create `src/http/admin/view_call_note.ts`, `src/http/admin/view_call_details.ts`. Modify `src/http/admin/view_call.ts`, `styles/pages.ts`, `tests/integration/http/page_checks.ts` (`ALLOWED_TAGS` gains `details`, `summary`, if Task 4 has not). Update `admin_views.test.ts`, `admin_tables.test.ts`, `admin_contacts.test.ts` (call detail), `tests/unit/http/admin_metrics.test.ts` (import path only).

**Interfaces — Produces:**
```ts
export function callNote(view: CallView, fmt: Formatter): SafeHtml;    // view_call_note.ts; F-01 replaces this body, nothing else
export function callDetails(view: CallView, fmt: Formatter): SafeHtml; // view_call_details.ts
export function metricValue(value: number): string;                    // moved, unchanged
export function callPage(view: CallView, fmt: Formatter, photos?: readonly LeadPhoto[]): SafeHtml; // signature unchanged
```
Order on the page: `id="note"`, `id="who"`, `id="transcript"`, photos when any, then one `details("Details", ...)`.

- **Note, until F-01:** exactly "There is no note for this call yet. The words are below." For a call with no end: "This call has not ended." `calls.summary` is not used (it is counts written by `src/receptionist/finalize.ts:67`); it moves into Details. Tags for urgent, example data and simulated stay in the page head.
- **Who:** "On file as" the linked contact's name with a link, "name not on file" when it is empty, "nobody linked" when there is none; "Called from" the number in full or "unknown", with "The number the call came from. It does not prove who called."; "When" start time. Nothing is called confirmed (F-01 works that out from the call's own records).
- **Transcript:** only turns with `kind === "speech"` and role caller or assistant, labelled "Caller" and "Receptionist", words in `.said`, with "cut off" and "may not have been heard" where recorded (C7). None: "No words on record."
- **Details:** direction, to, provider, ended, length, end reason, disclosure, consent, stored summary, contact id; every recorded row in order with its chips; "Steps" (tool invocations); consent records; "Record of changes" (audit events).

- [ ] **Step 1: Write the failing tests**

```ts
test("the note's place first, then who, then the words, then Details", async () => {
	const body = (await get(`/calls/${fx.callId}`)).body;
	const at = ['id="note"', 'id="who"', 'id="transcript"', '<details class="more"'].map((s) => body.indexOf(s));
	expect(at.every((n) => n > 0)).toBe(true);
	expect([...at].sort((a, b) => a - b)).toEqual(at);
	expect(body.match(/<details class="more"/g)).toHaveLength(1);
});
test("until F-01 the note says there is none, and nothing is called confirmed", async () => {
	const body = (await get(`/calls/${fx.callId}`)).body;
	expect(body).toMatch(/There is no note for this call yet\. The words are below\.|This call has not ended\./);
	const head = body.slice(body.indexOf('id="note"'), body.indexOf('id="transcript"'));
	expect(head).not.toMatch(/confirmed|verified|booked|Left no request/i);
	expect(head).toContain("It does not prove who called.");
	expect(head).toContain("+15550100123");
});
test("the transcript is words; timings, steps and the record are in Details", async () => {
	const body = (await get(`/calls/${fx.callId}`)).body;
	const cut = body.indexOf('<details class="more"');
	for (const inner of ["confidence 0.91", "total_ms 120", "search_products", "call_started", "disclosed", "v1"]) {
		expect(body.slice(0, cut), inner).not.toContain(inner);
		expect(body.slice(cut), inner).toContain(inner);
	}
	const words = body.slice(body.indexOf('id="transcript"'), cut);
	expect(words.indexOf("Hello")).toBeLessThan(words.indexOf("How can I help?"));
	expect(words).toContain("cut off");
});
```

- [ ] **Step 2:** `npx vitest run tests/integration/http/admin_views.test.ts -t "note"` → FAIL.
- [ ] **Step 3: Implement.** Remove `strip` and `facts` from `view_call.ts` (their values live in Details).
- [ ] **Step 4:** `npx vitest run tests/integration/http/admin_views.test.ts tests/integration/http/admin_tables.test.ts tests/integration/http/admin_contacts.test.ts tests/integration/http/admin_photos.test.ts tests/integration/http/admin_hostile.test.ts tests/unit/http/admin_metrics.test.ts tests/unit/http/admin_markup.test.ts tests/integration/cli/ui_preview.test.ts` → PASS.
- [ ] **Step 5:** commit: `feat: call page in the owner's order, the note's place kept`.

### Task 6: The owner page takes the look

**Files:** Modify `src/owner/http/page.ts`. Create `tests/unit/owner_agent/owner_page_look.test.ts`. `page_script.ts` and `src/owner/http/app.ts` do not change.

**Interfaces:** `ownerPage(): string` and `OWNER_CSS: string` keep their names. Consumes `tokensCss()`, `BASE_CSS`.

- [ ] **Step 1: Write the failing tests**

```ts
test("the owner page's sheet is the shared one, on tokens only, and the page is light and dark", () => {
	expect(OWNER_CSS).toContain("--color-text-primary: light-dark(#000000, #ffffff);");
	for (const r of cssRules(OWNER_CSS).filter((r) => r.selector !== ":root")) expect(r.body, r.selector).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
	expect(OWNER_CSS).not.toMatch(/radial-gradient|url\(|@import|\/\*/);
	expect(ownerPage()).toContain('<meta name="color-scheme" content="light dark">');
	expect(ownerPage()).not.toMatch(/<style|\sstyle=/);
});
test("every id the script uses is still on the page", () => {
	const ids = new Set([...OWNER_JS.matchAll(/\$\("([a-z]+)"\)/g)].map((m) => m[1]));
	expect(ids.size).toBeGreaterThan(10);
	for (const id of ids) expect(ownerPage(), id).toContain(`id="${id}"`);
});
test("the two owner surfaces do not import each other", () => {
	expect(readFileSync("src/owner/http/page.ts", "utf8")).not.toContain("http/admin");
});
```

- [ ] **Step 2:** `npx vitest run tests/unit/owner_agent/owner_page_look.test.ts` → FAIL.
- [ ] **Step 3: Implement.** STOP stays the largest control, outlined in `--color-text-error`; Approve stays the plain filled button and Refuse quiet; states still show their word; sizes 44 px under the touch rule. The body has no wording change (UI-06 rebuilds this page).
- [ ] **Step 4:** plus `npx vitest run tests/unit/owner_agent/page_script.test.ts tests/integration/owner/owner_server.test.ts` → PASS; `pnpm boundaries` → 0.
- [ ] **Step 5:** commit: `feat: the owner page on the shared tokens`.

### Task 7: The bars, proven; records

**Files:** Extend `tests/integration/cli/preview_checks.ts`. Create `tests/support/headless_chrome.ts`, `tests/integration/cli/preview_layout_checks.ts`. Modify `tests/integration/cli/ui_preview.test.ts` (calls both). Modify `docs/limitations.md`, `README.md` (only its `ui:preview` row if wrong), the session log.

**Interfaces — Produces:**
```ts
export interface Chrome { send(method: string, params?: Record<string, unknown>): Promise<unknown>; evaluate<T>(expression: string): Promise<T>; close(): Promise<void> }
export function openHeadlessChrome(): Promise<Chrome>;      // --headless=new, throw-away profile, scrubbed env, as launchChrome; file: pages only
export function defineLayoutChecks(dir: () => string): void; // describe.skipIf(!chromeIsInstalled())
```
`launchChrome` is not reused: it opens a visible window. `chromeIsInstalled` is imported from `src/adapters/computer/chrome_driver.ts`. One browser for the whole file; the test's time limit is 180 s.

| Bar | Proven by | Runs where |
|---|---|---|
| Contrast, declared pairs, both themes | `tests/unit/design/contrast.test.ts` | always |
| Contrast, every visible text as computed, both themes | layout checks | where Chrome is installed (this Mac); CI skips and says so |
| Keyboard | `preview_checks`: only native controls, no `tabindex` above 0, no `outline: none` without `:focus-visible`; layout checks: real Tab presses | both |
| 320 px, touch sizes, overrun | layout checks | Chrome |
| 60 KB | `preview_checks` | always |
| Two taps, three for a record | `preview_checks` | always |
| Words | Task 4 | always |

- [ ] **Step 1: Write the failing tests**

```ts
// preview_checks.ts
test("a page is under 60 KB compressed", () => {
	for (const file of files()) expect(gzipSync(read(file)).length, file).toBeLessThanOrEqual(60 * 1024);
});
test.each([["phone", /<nav class="rail"[\s\S]*?<\/nav>/], ["desk", /<nav class="bar"[\s\S]*?<\/nav>/]])("%s: every list two taps from Home, every record three", (_n, hidden) => {
	const depth = tapsFrom("index.html", (file) => read(file).replace(hidden, ""));
	for (const file of files().filter((f) => f !== "not-found.html")) expect(depth.get(file) ?? 99, file).toBeLessThanOrEqual(/^(call|contact)-\d+\.html$/.test(file) ? 3 : 2);
});
test("nothing takes the keyboard out of order", () => {
	for (const file of files()) {
		expect(read(file), file).not.toMatch(/tabindex="[1-9]|accesskey|\son[a-z]+=/);
		expect(read(file), file).toMatch(/<body>\s*<a href="#main" class="skip">/);
	}
});
// preview_layout_checks.ts: each preview page, every <details> opened; plus ownerPage() with OWNER_CSS inlined and its
// script removed; plus a call page rendered by callPage() whose name, number and words hold a 600-letter word and U+202E
test("no sideways scroll at 320, 390, 1440 and nothing pokes out (Review Focus 2)", async () => {
	for (const width of [320, 390, 1440]) for (const page of pages) {
		await show(page, width, "light");
		expect(await chrome.evaluate<number>("document.documentElement.scrollWidth"), `${page} ${width}`).toBeLessThanOrEqual(width);
		expect(await chrome.evaluate<string[]>(POKING_OUT), `${page} ${width}`).toEqual([]);
	}
});
test("a value in a facts card never overruns it (the timestamps fault)", async () => {
	for (const width of [320, 390, 1440]) for (const page of pages) {
		await show(page, width, "light");
		expect(await chrome.evaluate<string[]>("[...document.querySelectorAll('dl.facts dd')].filter((d) => d.scrollWidth > d.clientWidth + 1).map((d) => d.textContent.slice(0, 40))"), page).toEqual([]);
	}
});
test("text is 4.5:1 as computed, light and dark", async () => {
	for (const theme of ["light", "dark"] as const) for (const page of pages) {
		await show(page, 1440, theme);
		expect(await chrome.evaluate<string[]>(LOW_CONTRAST), `${page} ${theme}`).toEqual([]);
	}
});
test("controls are 44 px at 390 and 36 px at 1440", async () => {
	for (const [width, min] of [[390, 44], [1440, 36]] as const) for (const page of pages) {
		await show(page, width, "light");
		expect(await chrome.evaluate<string[]>(`${SHORT_CONTROLS}(${min})`), `${page} ${width}`).toEqual([]);
	}
});
test("Tab reaches every control, the focus shows, and the bar hides none (Review Focus 5)", async () => {
	for (const page of ["index.html", "call-1.html", "follow-ups.html", "more.html"]) {
		await show(page, 390, "light");
		const walked = await tabThrough(chrome); // [{ outline: number, hiddenByBar: boolean, label: string }]
		expect(walked[0]?.label).toBe("Skip to content");
		expect(walked.length).toBe(await chrome.evaluate<number>(FOCUSABLE_COUNT));
		expect(walked.filter((w) => w.outline < 2 || w.hiddenByBar)).toEqual([]);
	}
});
```
`tapsFrom(file, html)` walks `href`s breadth first and returns a `Map` of file to taps; `tabThrough(chrome)` presses Tab until focus returns to the start. `POKING_OUT`: labels of visible elements in `main` whose right edge passes the window by more than 1 px and that have no `.scroll` ancestor. `LOW_CONTRAST`: elements with their own text, not disabled, colour over the composite of their ancestors' backgrounds. `SHORT_CONTROLS`: `.rail a, .bar a, .tabs a, button, .btn, summary, input:not([type=hidden]), select, textarea`, visible ones. Both themes by `Emulation.setEmulatedMedia` (`prefers-color-scheme`), widths by `Emulation.setDeviceMetricsOverride`, keys by `Input.dispatchKeyEvent`.

- [ ] **Step 2:** `npx vitest run tests/integration/cli/ui_preview.test.ts` → the new tests FAIL at first (write them before the fixes they call for; keep the output).
- [ ] **Step 3: Fix what they find**, in the sheets only.
- [ ] **Step 4:** same command → PASS with **0 skipped on this Mac** (write the count in the log). `pnpm typecheck && pnpm lint && pnpm boundaries` → 0.
- [ ] **Step 5: Screenshots for the reviewer.** With `UI_SHOTS=var/ui_shots` set, `show` also writes one PNG per page for 390 and 1440 in light and dark (`Page.captureScreenshot`). `var/` is git-ignored; no test writes there without the variable. The reviewer reads them: hierarchy, one filled button, words beside colours, nothing cut.
- [ ] **Step 6: Record.** In `docs/limitations.md`, a dated row: implemented and tested in simulation; layout, contrast-as-computed and keyboard observed only in this Mac's Chrome against static preview pages; Safari, iPhone, screen readers and a signed-in walk not observed (Bobby's); layout checks skipped where Chrome is missing; responses not compressed (C6); `SIMULATED_LABEL` question (C3). Update the session log.
- [ ] **Step 7:** commit: `test: the page bars proven; docs: what was and was not observed`.

---

## Existing tests that assert the old shell

| File | Verdict |
|---|---|
| `tests/unit/http/admin_contrast.test.ts` | **Deleted**; arithmetic moves to `tests/unit/design/contrast.test.ts`, pairs replaced (Task 2) |
| `tests/unit/http/admin_print.test.ts` | **Updated**: import paths, `PRINT_PAIRS`, `.panel` in place of `.hud` |
| `tests/unit/http/admin_motion.test.ts` | **Updated**: old entry motion replaced by the 125 ms rule |
| `tests/unit/http/admin_metrics.test.ts` | **Updated**: import path only |
| `tests/unit/http/admin_markup.test.ts`, `admin_tone.test.ts`, `admin_login_store.test.ts` | **Kept** |
| `tests/unit/owner_agent/page_script.test.ts` | **Kept** (proves the owner page's ids and script) |
| `tests/integration/http/admin_design.test.ts` | **Updated**: pages, current-page marks, required rules. Header block kept byte for byte |
| `tests/integration/http/admin_tables.test.ts` | **Updated**: palette and layer import, 760 px query, read-only pill, overview turns, corner ticks, metrics place, pill words. Table roles and labels kept |
| `tests/integration/http/admin_views.test.ts` | **Updated**: overview counts, "seeded", time zone wording, call detail order. Escaping, masking, paging, health kept |
| `tests/integration/http/admin_contacts.test.ts` | **Updated**: "nav has a Contacts link", "seeded", "Contact id" cell kept |
| `tests/integration/http/admin_follow_ups.test.ts` | **Updated**: line 78 only ("read-only"); its other assertions stand ("outbox row" stays absent) |
| `tests/integration/http/admin_hostile.test.ts` | **Kept**; `page_checks.ts` allows `details` and `summary` |
| `tests/integration/http/admin_owner_day.test.ts`, `admin_auth.test.ts`, `admin_office.test.ts`, `admin_resale.test.ts`, `admin_photos.test.ts`, `admin_job_photos.test.ts` | **Kept** (routes, writes, words they pin stand; `listRoutes` in `support.ts` gains `/more` and `/settings`) |
| `tests/integration/http/page_checks.ts`, `support.ts` | **Updated** as stated |
| `tests/integration/cli/ui_preview.test.ts` | **Updated**: new files in the lists, calls the two check modules; folder-safety tests kept |
| `tests/integration/cli/admin_set_login.test.ts`, `admin_server_login.test.ts`; `tests/regression/b_http_held_out.test.ts`; `tests/integration/owner/owner_server.test.ts`, `day.test.ts`; `tests/security/import_boundaries*.test.ts` | **Kept** |

A kept test that goes red means the page broke a rule, not that the test is old: stop and ask.

## Not in this item

Home's actions (UI-03), approvals (F-04), the note's text (F-01), the clock's status and "Test mode" (F-02), form tokens (FL-74), edits (F-03), the public site, a React Assistant (UI-06), compression and phone reach (F-07).

## Self-review (done)

- **Spec coverage:** section 4 places, routes, rail, bar, More, Settings, sub-tabs (Task 3); look and tokens (1, 2, 6); removed items (2, 4); words, banned-word test, time zone (4); call page order (5); bars and timestamps fault (1, 2, 7). Sections 1 to 3: no script, no package, two worlds, sending wording (Global Constraints, 3, 4). Section 10: reviewer with screenshots (7). Section 11's free choices are left open except where a later item needs the name.
- **Types:** `ColorToken`, `PLACES`, `words`, `said`, `details`, `callNote`, `definePreviewChecks`, `defineLayoutChecks` are each defined once and used by those names.
- **Order:** 1 → 2 → 3 → 4 → 5; 6 needs 1 and 2; 7 last. One lane, one builder, one reviewer.

## Coordinator's rulings (2026-11-25; these govern)

- C3: on the inspection pages `SIMULATED_LABEL` no longer says "NOT SENT", since a worker that is on can send such a row. It reads "In the
  outbox", beside the page's sending line. The phone test page and the test drive keep "SIMULATED, NOT SENT": their outbox has no worker.
- C12: one builder (opus, failing test first) and one independent reviewer who reads the screenshots. No separate test author: this lane writes
  no record and changes no authority.
- All other recommended rulings stand.
