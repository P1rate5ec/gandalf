# UI research part D: Astryx and competitor interface patterns (2026-11-25)

Scope: facts only, no final recommendation. Astryx facts come from the shallow clone (read only, nothing installed or run), so anything that needs a build (CSS file sizes, bundle size) is marked "not determinable". Competitor facts come from public pages and search summaries; where a search gave only marketing or review snippets, that is said.

Astryx repo root used below: `astryx_src/repo` (paths are relative to it).

---

## Part 1. Astryx

### 1.1 Packages, versions, licence, maturity

- Licence: MIT (`LICENSE`; every package.json says MIT). Copyright headers are Meta Platforms.
- README says "Currently in Beta", React 19+, StyleX. Grew inside Meta over eight years; claims 150+ components and 13,000+ internal apps (a claim, not checked).
- Versions in the clone: `@astryxdesign/core`, `cli`, `build`, `richtext`, `theme-neutral` 0.7.18 (changelog top entry is 0.7.17). Charts 0.1.9, lab 0.1.9, vega 0.1.3, native 0.1.0. Last commit in the clone: 2026-11-24. So it is pre-1.0 and moving daily.
- Published to npm: core, cli, build, seven themes (neutral, butter, chocolate, matcha, stone, gothic, y2k). `lab` (experimental) is not published. `charts` and `vega` are npm only under the `@canary` tag, no stable release (README, "Packages").
- Release rhythm and churn: the changelog shows broad visual changes in a point release (line heights moved in many parts, chat radius default changed, themes "keep the old look" by adding tokens). Expect upgrades to change pixels. `astryx upgrade --apply` runs codemods.
- Browser floor (`packages/cli/assets/docs/browser-support.doc.mjs`): Tier 1 Chrome/Edge 125+, Safari 26+, Firefox 147+; Tier 2 Chrome 114+, Safari 17+, Firefox 125+ (no anchor positioning, so menus and tooltips may sit wrongly); older is best effort and `light-dark()` colours fail. It relies on the Popover API, CSS anchor positioning and `light-dark()`.

### 1.2 Components, grouped by use (directories in `packages/core/src`)

About 125 component folders in core (the "150+" counts sub-parts).
- Layout and structure: AppShell, Layout (header/content/footer/panels), Stack, VStack, HStack, Grid, Center, Section, Card, ClickableCard, SelectableCard, Divider, Resizable, ScrollableArea, OverflowList, AspectRatio, SnapPaging, Collapsible.
- Navigation: TopNav, SideNav, NavMenu, NavItem, MobileNav (drawer), Breadcrumbs, TabList, Pagination, Stepper, Outline, TreeList, MoreMenu, Link/LinkProvider.
- Data display: Table (plugins: row status, infinite scroll, etc.), List, MetadataList, Badge, Token, StatusDot, Indicator, Avatar, AvatarGroup, Timestamp, Timer, Thumbnail, Skeleton, Spinner, ProgressBar, EmptyState, Banner, Toast, Calendar, Carousel, Lightbox, Citation, Markdown, Code, CodeBlock, Blockquote, Heading, Text, Kbd.
- Forms: Field, FieldStatus, FormLayout, TextInput, TextArea, NumberInput, DateInput, DateRangeInput, DateTimeInput, TimeInput, Selector, MultiSelector, ComplexSelector, Typeahead, Tokenizer, CheckboxInput, CheckboxList, RadioList, Switch, Slider, SegmentedControl, ToggleButton, FileInput, InputGroup, PowerSearch (structured filter bar).
- Actions and overlays: Button, ButtonGroup, IconButton, Toolbar, DropdownMenu, ContextMenu, Dialog, AlertDialog, Drawer, BottomSheet, Popover, HoverCard, Tooltip, InfoTip, CommandPalette.
- Chat / AI (in core): Chat family: ChatLayout, ChatMessageList, ChatMessage, ChatMessageBubble, ChatMessageMetadata, ChatSystemMessage, ChatToolCalls (status, tool name, target, diff stats, duration, collapsible group, result detail), ChatComposer (tokens, paste-as-token, dictation, drawer), ChatSendButton, `useChatStreamScroll`, `useChatNewMessages`, `useChatKeyboard`. A Reorderable/drag helper set (`reorderable`, `gestures`, `dragToSnapPoints`).
- Separate packages: richtext (editor), charts (canary), vega, native (0.1.0, React Native).

### 1.3 Page templates and patterns

CLI templates under `packages/cli/assets/templates/pages/` (about 60): dashboard (plus alert-rail, cohort-funnel, comparison, composition, progress, scorecard), table, table-page, table-filter, table-grouped, table-tree, table-collapsible, table-comparison, table-inbox (two-pane list plus reading pane with draggable divider), detail-page, work-item-detail (title with status selector, description, subtasks, attachments, comment and activity feed, property rail), incident-console (dense severity-coded row queue with resizable inspector that becomes a bottom sheet on a phone), kanban-board (drag between lanes = status change), messaging-shell, ai-chat, ai-chat-landing, form-wizard (inline, vertical, dialog), form-two-column, settings (dialog, sidebar), login variants, checkout-wizard, product-detail, shell-nav / shell-side-nav / shell-top-nav, file-explorer, editor, ide, canvas-editor. Plus `blocks/components/` examples per component (AppShell variants, AlertDialog delete confirmation and async action).
Templates are content-only and compose `Layout`; you wrap them in AppShell yourself. Page docs per template carry a description, keywords and guidance.

### 1.4 Tokens (core defaults from `packages/core/src/theme/tokens.stylex.ts`; neutral theme from `packages/themes/neutral/src/neutralTheme.ts`)

- Colour model: every colour is a CSS `light-dark(light, dark)` pair; semantic roles, not raw palette. Roles: background (body, surface, card, popover, muted, inverted), text (primary, secondary, disabled, accent), icon, border (default, emphasized), overlay (scrim, hover, pressed), accent plus accent-muted, status (info, success, warning, error each with `-muted` and `on-` content roles; status text/icon/border), ten hue families (red, orange, yellow, green, teal, cyan, blue, purple, pink, gray) each with background/border/icon/text.
- Neutral theme values (light / dark): body `#f1f1f1` / `#1b1b1b`; surface `#ffffff` / `#262626`; card and popover `#ffffff` / `#1b1b1b`; text primary `#000000` / `#ffffff`; secondary `#474747` / `#9e9e9e`; accent (the "brand" is near-black or near-white) `#1b1b1b` / `#f1f1f1`; accent-muted `#d4d4d4` / `#474747`; border = black at 8% (`14` hex alpha) / white at 10%; emphasized border `#d4d4d4` / `#525252`; status fills info `#0074e2`/`#6d9cfe`, success `#198100`/`#64af4c`, warning `#ffce2f`, error `#c9303a`/`#ff705d`. Neutral ramp: 0 `#000000`, 5 `#111111`, 10 `#1b1b1b`, 15 `#262626`, 20 `#303030`, 30 `#474747`, 50 `#777777`, 70 `#ababab`, 85 `#d4d4d4`, 95 `#f1f1f1`, 100 `#ffffff`.
- Type: font Figtree (self-hosted woff2, 8 files, 88 KB: latin and latin-ext at 400/500/600/700) with system fallbacks; code `ui-monospace`. Scale: base 14px, ratio 1.2: 3xs 7, 2xs 8, xs 10, sm 12, base 14, lg 17, xl 20, 2xl 24, 3xl 29, 4xl 35, 5xl 42. Roles: heading 1-6 (24/20/17/14/12/10px, semibold; neutral makes h3 and h4 bold), body 14/20, large 17/24, label 14 medium, supporting 12/20, code 14, display 1-3 (42/35/29). On touch plus narrow screens the base rises to 16px (neutral adaptation rule) so body text never drops below 16px on phones (guards iOS zoom).
- Spacing: 4px base: 0, 2, 4, 6, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48px (`--spacing-0` to `-12`). Control heights 28/32/36px. Border 1px. Focus ring 2px solid accent with 3px offset.
- Radius: none 0, inner 4, element 8, container 12, page 28, chat (= container by default), full. Neutral sets 6 / 10 / 12 / 28 / chat 28.
- Elevation: three outer shadows low, med, high (two-layer, e.g. high = `0 2px 2px` plus `0 8px 24px`, alpha 0.1 light, 0.2 to 0.3 dark), plus inset ring shadows for hover, selected, success, warning, error (state rings are explicitly not elevation: `docs/design/elevation-hierarchy.md` DR4).
- Motion: durations fast/medium/slow each with min/max (core 175/410/975 ms; neutral 125/300/700 ms, ratio 0.75), easing `cubic-bezier(0.24, 1, 0.4, 1)` for standard/entrance/move and `cubic-bezier(0.3, 0, 0.6, 0.6)` for exit; reduced-motion handled by a per-theme mark (`docs/design/reduced-motion.md`, `motion.md`).
- How themes work: a theme is `defineTheme({typography, motion, radius, tokens, components, syntax, adaptations, palette})`. It compiles to a CSS file in `@layer astryx-theme`; `reset.css` is `@layer reset`, `astryx.css` is `@layer astryx-base`. Components expose "theming targets" (named parts like `button`, `banner-title`) a theme can restyle with state keys. `defineTheme({palette})` can generate a whole palette from a few seeds (HCT/OKLCH recipe `astryx-oklch-v1`). Seven shipped themes.

### 1.5 Light and dark

Native. Every colour token is a `light-dark()` pair; `<Theme>` writes theme name and explicit light/dark mode to `<html>` (`data-astryx-theme`); a nested Theme can set its own mode. Browsers below the tier-2 floor lose `light-dark()`.

### 1.6 Accessibility approach

- axe audits in CI (`pr-a11y` job, Chromium and WebKit specs named `*.a11y.chromium.spec.ts`; `CONTRIBUTING.md` around line 388); a lint rejects hand-wired `aria-live` regions in favour of a shared announcer.
- Documented requirements: status never by colour alone (system-states DR2), disabled means no response, focus ring spec, 4.5:1 contrast checks as unit tests (`contrast.test.ts`, badge and segmented-control contrast scripts), RTL audit, reduced motion, pinch-zoom specs on MobileNav, input font floor test (16px on touch), WCAG AA on dispatch-style status colours (theme docs). Keyboard handling is built per component (e.g. `useChatKeyboard`, command palette). No claim of a full WCAG certification found.

### 1.7 Responsive and mobile

AppShell has a mobile mode (`useAppShellMobile`, `AppShellMobileContext`): top bar with a menu button, SideNav becomes a MobileNav drawer, safe-area handling. BottomSheet, Swipe, SnapPaging, Drawer exist. Components adapt to coarse pointers (bigger type, smaller alert dialog width, 44px-class targets per control-rhythm doc). Templates declare phone behaviour (incident-console inspector becomes a bottom sheet; table-inbox rows stack when the table narrows, not the window, i.e. container-based). Docs state "Reflow preserves grouping" (spatial-hierarchy DR5).

### 1.8 Charts

Not stable. `@astryxdesign/charts` 0.1.9 (Chart, axis, grid, legend, tooltip, marks; WebGL path) and `vega` wrapper are npm `@canary` only. Dashboard templates exist but charts are not a settled part of core.

### 1.9 CSS delivery, CSP, SSR, size

- Delivery: you import pre-built CSS (`reset.css`, `astryx.css`, theme `theme.css`, `fonts.css`) and use the components; no build plugin needed. Authored in StyleX, compiled ahead of time to atomic classes (`xds-*` style names; override with `className`). A Tailwind bridge file maps tokens to utilities.
- File sizes: no `dist/` in the clone, so the compiled `astryx.css` size is **not determinable** here. Only source facts: the neutral font files are 88 KB. (Measure by installing in a throwaway directory later; repo has `size:pages` and a size-boundary test.)
- Without React: the CSS is class-based on React-rendered markup; the class names are hashed/atomic and the markup structure comes from components, so there is no documented way to use `astryx.css` with hand-written HTML. Tokens, however, are plain CSS custom properties and `theme.css` can be used alone. This is an inference from the architecture, not a documented guarantee.
- Fonts: shipped locally (`fonts.css` has `@font-face` for the theme's own woff2 files, "the page requests nothing outside your app"). A CDN recipe exists that loads Google Fonts and esm.sh; it is optional and not needed for a bundled app.
- CSP: no nonce handling found for the compiled-CSS path. `Theme` injects `<style>` elements into `document.head` at runtime for a theme that was not built ahead of time (`Theme.tsx` `writeThemeStyles`); a theme built with `astryx theme build` (the `@astryxdesign/theme-neutral/built` import) avoids that. About 228 `style={...}` usages in components set inline style attributes (dynamic sizes and positions), which a CSP must allow with `style-src-attr 'unsafe-inline'` (or the whole `style-src 'unsafe-inline'` we already have). Positioning uses the Popover API. I found no `eval`, `new Function` or remote asset requirement for the bundled path. The `adoptedStyleSheets` use noted in Theme.tsx comments is permitted under `style-src 'self'`. Conclusion: with built theme CSS served from our own origin, the strict part of our policy (`script-src 'self'`) is achievable; `style-src` would still need inline-style-attribute allowance unless a spike proves otherwise. Needs a spike to confirm.
- SSR: yes in principle. `serverSafeComponents.test.ts` enforces which components render on the server (no `'use client'` needed for Badge-style parts); Theme/Link/Layer and anything with hooks are client components; a `useSpeechRecognition.ssr` test exists; Next.js is the documented primary path. Anchor positioning and Popover are client-side behaviours. Hydration needs the same React 19 on both sides.
- Bundle size (JS): not determinable here (no build). Tree-shaking by per-component entry points (`@astryxdesign/core/Button`) is the design; a size boundary test exists.

### 1.10 CLI and agent tooling

`@astryxdesign/cli` (requires Node 22.13+): `init` (writes an Astryx guide into `AGENTS.md`/`CLAUDE.md`), `component <Name>` (props, variants, examples), `component --list`, `template --list|<name>|--skeleton|--cdn`, `build "<what you are building>"` (suggests template, blocks, components), `doctor --built .` (checks setup and code), `docs` (principles, tokens, theming, styling), `theme build`, `swizzle <Component>` (eject source), `upgrade --apply` (codemods), `discover`, `gap-report`, a theme editor, an `ai-chat` template. CLI output is designed to be short for agents (`docs/contributing/cli-conventions.md`). Note: the repo's own `AGENTS.md` and `.claude` are content for Astryx contributors; we did not follow them.

### 1.11 Conventions worth adopting (with sources)

- Space precedes containment; gaps grow with grouping level (`docs/design/spatial-hierarchy.md` DR1-DR3). Reflow preserves grouping (DR5).
- Emphasis is scarce: one clear primary action per local group; hover is optional feedback; touch and keyboard paths keep the primary (`docs/design/color-emphasis.md` DR3, DR6, DR7).
- Status meaning survives colour: pair colour with icon or text; persistent in-flow messages are more prominent than transient; busy states cause no layout shift; feedback stays attached under reflow (`docs/design/system-states.md` DR2, DR3, DR5, DR6).
- Disabled means no response; persistent selection wins over hover (`docs/design/user-states.md` DR2, DR3).
- Depth stays quiet; one edge language (border or shadow) leads; state rings are not elevation (`docs/design/elevation-hierarchy.md` DR2-DR4).
- Mixed controls align to one height rhythm; size and density tuned together; visual size differs from target size (`docs/design/control-rhythm.md`).
- Typography: a role scale (heading, body, label, supporting, code) with leading snapped to a 4px grid; 16px floor on touch (`docs/design/typography-hierarchy.md`, `mobile-typography.md`; `uikitTypography.ts`).
- Agent state language is an open question (`docs/design/agentic-states.md` is a seed draft, "authority: draft": reuse existing state language, do not expose hidden reasoning). Chat tool-call guidance: always show a target, a duration, and a status; group multiple calls; inline result detail (`ChatToolCalls.doc.mjs`).
- Content: ASD-STE100 simplified technical English for all comments and docs (`AGENTS.md`, source comments rule). Component docs follow Do/Don't guidance lists and anatomy tables (every `*.doc.mjs`).

---

## Part 2. Fit: three routes

Our current size (counted from the repo):
- `src/http/admin`: about 9,470 lines in ~60 files including 9 style files (about 1,650 lines of CSS in template strings); ~28 GET routes and 21 POST/action routes; page functions in `pages.ts`, `pages_office.ts`, `pages_resale.ts` (about 29 render entry points, roughly 40 distinct pages including details). 8 nav groups, 31 nav items.
- `src/http/site` plus `src/http/phone`: about 4,500 lines (public site with chat, booking, estimate form, visit; phone harness and due page). Owner assistant page: `src/owner/http/{page,page_script,app}.ts`, about 670 lines with its own CSS and a streaming script (`fetch("/api/events")` reader).
- Tests tied to HTML: 37 test files import from `http/admin`, `http/site` or `http/phone`; 24 of those touch admin. Admin tests total about 3,590 lines (`tests/integration/http/admin_*.test.ts`, `tests/unit/http/admin_*.test.ts`, including markup, contrast, motion, print, tone, hostile-input, tables, design). Site tests under `tests/integration/http/site/`, phone under `tests/integration/http/phone/`.
- CSPs today: admin `default-src 'none'; style-src 'self' 'unsafe-inline'` (no script at all); site, phone and owner `script-src 'self'; style-src 'self'; connect-src 'self'`. `styles/index.ts` states "no font file, no image, no url(), no @import".
- No JS framework, no bundler; `tsx` runs TypeScript directly; Node >=26; Fastify 5; biome plus tsc plus vitest in `pnpm check`.

### Route (a): adopt Astryx for real with a React app

Variant a1, Vite SPA served by Fastify over a JSON API. Variant a2, React server rendering plus hydration.
- Files that change: all admin `view_*.ts` (about 25 files), `pages*.ts`, `layout.ts`, `components.ts`, all `styles/*` replaced; new `web/` workspace (React, Vite, Astryx, StyleX peer, router, data layer), a JSON API for each page (the routes currently return HTML; their query functions in `src/services` can be reused). Public site and phone could stay or move. Build step, lockfile growth (React 19, StyleX, Astryx, Vite, router, test libraries) and a bundle pipeline are new; today there is none.
- Size: rewrite of about 9,500 admin lines into components and API handlers; plus rewrite of the roughly 3,600 test lines that pin HTML into API tests and component tests (new test stack: jsdom or Playwright). Large.
- CSP: admin must gain `script-src 'self'` (today none) and probably `style-src-attr 'unsafe-inline'`; fonts served locally (`font-src 'self'`); `connect-src 'self'`. Still no remote origins. A2 additionally needs either inline hydration data (needs nonce or hash) or a JSON endpoint.
- Security surface: today the admin UI runs no JavaScript, which is a large property (escape bugs cannot execute script because the CSP blocks it). a1 adds a script-executing surface and an npm supply chain (hundreds of transitive packages) under a Beta library. Auth moves from cookie plus server-rendered forms to API plus CSRF handling per endpoint (the current `form-action 'self'` and `action()` wrappers would be re-done). `src/http/admin` must not import owner tools, and the JSON API would sit in the same boundary check.
- Invariants at risk (from `CLAUDE.md`): 1 (two worlds: the SPA would be one bundle; the owner area and public site must remain separate bundles, origins and credentials; tests in `tests/security` pin import boundaries); 3 (typed tool, read-back, later confirmation: client-side optimistic UI must not present an uncommitted detail as committed); 6 (card data and secrets must not enter client state or logs); 2 (facts from data: client code must not hard-code business facts); 8 (nothing leaves without Bobby: new npm dependencies and any CDN use are outbound; 12: login creation stays out of agent hands, so signed-in browser walks stay Bobby's, as today); 9 (claim only the layer observed: a SPA adds a "works in a browser" layer that today's HTML tests do not prove, so browser tests are needed).
- Beta risk: highest. Version 0.7.x, large visual changes between patch/minor versions, charts canary only, browser floor modern only (Safari 26+ for full fidelity). Pin exact versions; budget for upgrades.
- Interactions it makes possible: live updates (SSE or websocket into state), command palette (`CommandPalette` exists), optimistic actions, streaming agent chat (`Chat*` components, `useChatStreamScroll`), drag-and-drop schedule board (`kanban-board` template; no ready calendar-resource scheduler in the list, only `Calendar` date picking, so a dispatch grid is custom), two-pane inbox with draggable divider, offline (possible via service worker, but not built into Astryx; real work).
- Cost estimate: weeks of work, not days, and a permanent build toolchain.

### Route (b): keep server-rendered HTML, adopt Astryx tokens, layout, anatomy and conventions in our own CSS

- Files that change: `src/http/admin/styles/*` (tokens, base, components, shell, pages, data, motion, contrast, print), `layout.ts`, `components.ts`, `icons.ts`, small edits in view files for new class names; site and phone `styles.ts`; owner `OWNER_CSS`. No new dependencies; `tsx` and Fastify untouched.
- Size: moderate: about 1,650 lines of CSS plus the HTML helpers; most `view_*` files unchanged. Tests that pin class names or markup (`admin_markup`, `admin_design`, `admin_tables`, contrast, motion, print) need updating where tokens or classes change; `admin_contrast.test.ts` already computes text-pair contrast from `PALETTE` and would extend to a light theme.
- Adoptable: the semantic role names (surface, body, card, text-primary/secondary/disabled, border/emphasized, status plus muted plus on- pairs), the spacing 4px scale, radius steps (4/8/12/28), three elevations, motion durations and one easing, the type role scale (14px base, 1.2 ratio, 16px touch floor), focus ring spec, `light-dark()` for a light theme, and the design records listed in 1.11. Layout anatomy from templates (table page, detail page with property rail, two-pane inbox, incident console) can be reproduced in plain HTML and CSS Grid. Component anatomy (Badge, Banner, EmptyState, MetadataList, Stepper) can be copied as markup patterns, not source (MIT permits copying with the notice; swizzle ejects React source we would not use).
- CSP: unchanged. Fonts: a local woff2 would need `font-src 'self'` and a font route (the doc currently forbids files; Figtree is OFL, 88 KB; alternatively keep system fonts).
- Security surface: unchanged: still no script in admin. Invariants: none newly at risk; 1, 6, 8 unchanged.
- Beta risk: near zero (we copy values and ideas, no runtime coupling); our own upgrade path is stable.
- Interactions possible: only what HTML and small `script-src 'self'` files allow. For admin that needs a policy change to add any script. Without script: no live updates (meta refresh or reload), no command palette, no drag and drop, no streaming chat in admin (the owner page already streams via its own script, so pattern exists), no offline. CSS-only gains: `:has()` filters, `<details>` disclosure, anchor-positioned popovers via the HTML Popover API (no JS), view transitions, container queries for table reflow, dark and light via `light-dark()`.

### Route (c): hybrid, React for the owner app, server HTML for public site

- Files that change: owner Assistant area (`src/owner/http/*`, about 670 lines, plus admin's owner-facing pages `view_assistant`, `view_follow_ups`, `view_unanswered`, `routes_owner_day`) become a small React app with Astryx (Chat components, approvals, command palette); public site (`src/http/site`, `src/http/phone`) stays server HTML and adopts route (b) tokens so the two look related. A shared token file bridges both.
- Size: medium: one bundle, one or a few screens (assistant: talk, waiting approvals, conversation, steps; follow-up approvals), about 700 to 1,500 lines of React plus API reuse (`/api/events` stream and token routes already exist); tests: owner page and script tests; the 3,600 lines of admin tests mostly unaffected if admin stays HTML.
- CSP: owner app already has `script-src 'self'; connect-src 'self'; media-src blob:`, so a built bundle served from self needs no change except `style-src-attr` or inline styles for Astryx dynamic styles and `font-src 'self'` for local fonts. Public site CSP unchanged.
- Security surface: the script-executing surface is on the owner endpoint, which already runs script; the npm supply chain is confined to that bundle (build separately; no runtime install). Token handling (the page "holds no data until the token is given") must be preserved in React state, not storage.
- Invariants at risk: 1 is helped if the owner bundle is physically separate and the import-boundary check forbids `src/receptionist` and `src/tools/public` from touching it; 3 (approvals: a React approvals queue must send the server-verified identifier and a hash such as the existing `payload_sha256`, not trust client state; optimistic UI must wait for server confirmation on anything consequential); 8 (voice yes and "one spoken yes" rules remain server-side).
- Beta risk: confined to the owner app, which is internal, so a breakage is contained; pin exact versions.
- Interactions possible: everything in (a) where it matters most: streaming agent chat with tool-call rows, approvals with live updates, command palette, keyboard shortcuts, optimistic UI for non-consequential actions, a drag-and-drop schedule if one is built. Offline only with extra work. Admin tables stay server-rendered.

Facts to carry into a decision (not a recommendation): (1) admin is script-free today and that is a deliberate security property; (2) the owner page already uses script and streaming; (3) Astryx has the only first-class agent chat family of the options but at version 0.7.18; (4) no dispatch/resource scheduler component exists in Astryx; (5) compiled CSS size and exact CSP behaviour need a spike in a throwaway directory.

---

## Part 3. Competitor UI patterns

Source limits: web search summaries, vendor help pages and review sites; I could not view screenshots, so layout claims are from text. "Reported" means a review or help text said it.

### 3.1 By product

- **Jobber** (service business app). Home: a business dashboard of the day's work and recommended next steps. Navigation: Home, Schedule, Clients, Requests, Quotes, Jobs, Invoices (menu items; list from the App Store text). Job flows from request to quote to scheduled visit to invoice, with notes, photos, forms, checklists in the field. Calendar with drag and drop, map view, route optimisation. Client Hub: clients request work, approve quotes, pay, see scheduled jobs. Praised: easy interface (G2 theme: user-friendly 61 reviewers, easy scheduling 72), drag-and-drop calendar. Complaints: month view harder to read after an update, estimate and job appointments mix confusingly, no crew colours, too many taps to schedule a visit on an existing job from the app, limited customisation and reporting. Sources: https://apps.apple.com/gb/app/jobber/id1014146758 ; https://www.capterra.com/p/127994/Jobber/reviews/ ; https://g2.com/products/jobber/reviews
- **Housecall Pro** (AI Team: CSR AI, Analyst AI, Coach AI, Marketing AI, Help AI). CSR AI answers calls, texts and chats, books jobs; call logs sit in Inbox under CSR AI; text conversations appear in Job Inbox beside normal threads; a CSR AI dashboard in Inbox shows impact; the owner sets voice, tone, scripts and pronunciation and can press a "Test CSR AI" button. Mobile dashboard: one-tap time clock, assigned jobs, open invoices, items needing attention. Praised: clean scheduling and dispatch, technician mobile app. Complaints: invoicing cumbersome, no offline in the app (one reviewer), cost, uneven support. Sources: https://help.housecallpro.com/en/articles/9740104-csr-ai-overview ; https://help.housecallpro.com/en/articles/9311875-ai-team-overview ; https://connecteam.com/reviews/housecall-pro/ ; https://www.capterra.com/p/140363/Housecall-Pro/
- **ServiceTitan** (enterprise). Dispatch board: grid of technicians by time, or map; click a job opens a Job Details flyout; drag and drop to assign; hover tooltip on a technician shows memo, zip and skills; status bubbles (Dispatched, Working, Completed) recoloured to WCAG AA; a "Classic Dispatch Board" is kept beside the new one with Day/Week toggle and dispatcher preferences (hide on-hold, colour). Complaints: UI changes without notice and relearning, steep learning curve, board not showing short helper bookings. Lesson: a redesign of a core workflow needed a classic fallback. Sources: https://help.servicetitan.com/release-hub/docs/improve-dispatcher-efficiency-with-dispatch-board-experience-enhancements ; https://www.capterra.com/p/150053/ServiceTitan/reviews/?page=9
- **JobTread** (construction). Estimate builder with cost catalog and templates, proposals shared with one click with client activity tracking, e-signature, estimate converts to a job, client portal showing estimate, contracts, photos and schedule. Rated 4.9 on Capterra (141 reviews, per search). I found no independent review text on the approval flow. Sources: https://www.jobtread.com/estimating ; https://www.jobtread.com/blog/how-to-share-high-dollar-estimates-with-confidence ; https://www.capterra.com/p/218503/JobTread/
- **Podium** (unified inbox with an AI Employee). One inbox for texts, calls, chats and notes in a single conversation history per customer. Source: https://www.podium.com/product/ai-assistant/ , https://podium.com/product/inbox
- **Avoca** (AI call dashboard). Channels, Calls: metric cards, a Call Flow diagram, a Recent Calls table (date, caller, number, length, outcome such as booked, transferred, not booked), column show/hide and reorder, filters grouped (call basics, outcomes, service and CRM), search by name, phone or call id, and click on a part of the flow to filter the table. Call detail: Summary, Recording, Transcript on the right; call information and call history on the left; internal notes; override of AI classifications shown with an "Override" badge and a revert to "Auto (AI)". Source: https://help.avoca.ai/calls/review-calls
- **Linear** (design reference). Redesign aimed to reduce visual noise, raise density with careful alignment, simplify the inbox (organised by notification type, faces emphasised), and generate themes from three variables (base, accent, contrast) in LCH instead of 98 variables; Inter Display for headings. Source: https://linear.app/now/how-we-redesigned-the-linear-ui
- **Stripe Dashboard**. Home: business overview analytics plus notifications (unresolved disputes, verification); sidebar of balances, transactions, customers, products; global search; "Shortcuts" for pinned and recent pages; Workbench developer panel opened with the tilde key, with an API activity overview. Stripe Apps patterns: full-page apps with tabs, list-to-detail. Sources: https://docs.stripe.com/dashboard/basics ; https://docs.stripe.com/workbench/overview ; https://docs.stripe.com/stripe-apps/patterns . (No official Stripe command palette found.)
- **Shopify admin and Sidekick**. Design principles stated: focus (see what matters sooner) and directness (act on the object); search, notifications and store picker moved into the side navigation. Sidekick: floating chat for short tasks, expands to a side panel for longer work; "Pulse" cards on Home with suggested actions that open a conversation and build a to-do list; changes need merchant approval before applying. Complaints (developers): the persistent Sidekick bar adds a second chat box under an app's own chat and takes space. Sources: https://www.shopify.com/blog/admin-new-look ; https://help.shopify.com/en/manual/ai-powered-tools/sidekick/pulse ; https://community.shopify.dev/t/persistent-sidekick-input-creates-confusion-for-ai-apps/37909
- **Agent apps and approval queues (practitioner guidance, not standards)**. Approval queues organised around decisions not logs; filters by risk, agent, target, age; clear states so nothing is approved twice or assumed run; defined expiry behaviour (fail closed); gate by risk tier to avoid approval fatigue; progressive disclosure from glanceable summary to reasoning to raw data; do not show secrets or full records in the approval view; audit events carry agent, reviewer and policy version ids. Sources: https://www.gravitee.io/corpus/gen-1980/human-computer-interaction/human-in-the-loop-approval-interfaces-for-ai-agent-actions.html ; https://developers.cloudflare.com/agents/concepts/agentic-patterns/human-in-the-loop/index.md

### 3.2 What they share

- A home that answers "what needs me now" (recommended actions, items needing attention, unresolved disputes) and not a data dump.
- Left rail navigation grouped by workflow objects (clients, jobs, quotes, invoices); global search; recents or pins.
- One continuous object lifecycle (request, quote, job, invoice) reachable from the object itself.
- List with filters and column control, row opens a flyout or detail with the AI summary, recording and transcript side by side; human override of AI labels with a visible badge.
- Schedule as a time grid by person plus a map, drag to assign, status colours.
- Client-facing portal for quote approval, payment, scheduling.
- AI shown as a team of named roles in the same inbox as people, with impact metrics and a test button.
- Mobile: a task-first technician app (clock in, today's jobs, open invoices); dispatch stays on desktop.

### 3.3 Praised and complained about

Praised: ease of learning, clean scheduling and dispatch, drag-and-drop, one inbox, a technician mobile app, WCAG-checked status colours. Complained about: relearning after unannounced redesigns (ServiceTitan, Jobber calendar), confusing mixed appointment types, thin reporting and customisation, invoicing clunk, no offline, too many taps for common actions, cost, and persistent assistant bars that steal space.

### 3.4 What our current UI lacks (candid, from reading our code)

1. No script in admin at all (CSP `default-src 'none'`): no live refresh, no search-as-you-type, no keyboard command palette, no inline expand, no drag and drop. Every change needs a reload.
2. No search or filtering in lists. Form inputs exist only for actions (grep found `<input` and `<select` only in follow-up, unanswered, resale, functions and photo views). No column control, no saved views, no date range filter (Avoca, Jobber, Stripe all have them).
3. No home that says what needs the owner now. The overview is tiles of counts; approvals, unanswered calls and follow-ups live on three separate pages under "Owner" and "Follow-ups". No global to-do or inbox.
4. No unified conversation view. Calls, texts and site chat are separate pages; no per-customer thread with the AI transcript, summary, outcome and override (Podium, Avoca, Housecall Pro all have this).
5. No schedule board or calendar. Appointments are a table. No technician grid, map, or drag to reassign.
6. Job and estimate detail: tables only; no stage tracker from request to estimate to job to invoice, no property rail, no activity feed on the object, no client-facing proposal page with approval and signature view (JobTread, Jobber).
7. Approvals: present as a table ("Waiting for an answer") without risk tier, expiry state, diff of what will change, or approve/reject controls on the same row (answers are given on a separate owner page). No filter by risk or age.
8. Agent activity: tasks, runs and history are three tables; no timeline with tool call rows, target, duration and status as in Astryx `ChatToolCalls`, and no live view.
9. Mobile: the layout stacks to cards at phone width (good) but navigation is the full rail of 31 items; no bottom bar, no drawer pattern, no "today" screen for someone on a phone, no offline.
10. Dark only, no light theme, no density or colour preference, no per-role views. System fonts only.
11. Two near-duplicate token systems (admin `PALETTE`, owner `OWNER_CSS`, site and phone each their own), so the owner page and admin look related but share no code.
12. No global state language for agent states (running, waiting, blocked, done), which Astryx also leaves undefined.
13. Strengths to keep for balance: strict CSP, escaped templates, tested contrast, print styles, aria-current on nav, skip link, no horizontal scroll at phone width, read-back-before-commit invariants.
