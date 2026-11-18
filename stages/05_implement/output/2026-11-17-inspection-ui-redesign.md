# Implementation record: the inspection UI redesign (`rebuild/ui`, uncommitted in the worktree)

Date: 2026-11-17. Written by the implementer (opus). These are the implementer's claims, not a
verdict; the review is separate. Nothing was viewed in a browser by the implementer (no browser,
no server, by the brief): every visual statement below is about markup and CSS, and every width is
an estimate.

## Scope

A redesign of the read-only inspection UI after the Trent console's look, then refinement round 1
from the coordinator's look at the preview pages. Same GET routes, same data, same masking, same
headers and CSP, same auth, login store, hook and error handling. No JavaScript, font, image,
`url()` or external request: one inline stylesheet and inline `<svg>` only.

## Files

`src/http/admin/` (inspection UI):
- `styles/` (new; replaces the deleted `styles.ts`): `tokens.ts` (palette, layers, spacing, radii), `contrast.ts` (WCAG maths and the declared text and rim pairs), `base.ts`, `shell.ts`, `components.ts`, `data.ts` (tables, column types, phone cards, feeds, facts), `pages.ts`, `motion.ts`, `print.ts`, `index.ts` (joins the layers into `STYLESHEET`).
- `tone.ts` (new): status value to tone (mint, copper, danger, neutral).
- `icons.ts` (new): inline SVG paths, always `aria-hidden` and `focusable="false"`.
- `components.ts` (new): pills, typed-column `table()` with explicit roles and labelled cells, `stack()` two-line cells, empty states, page head, stat tiles, notes.
- `layout.ts`: the shell (rail, glass topbar, stage, footer).
- `views.ts`, `view_lists.ts` (new), `view_call.ts`, `view_contacts.ts`: the pages.
- `pages.ts` (new): the render functions the routes and the preview share.
- `app.ts`: imports moved to `pages.ts`. The hook, headers, error and not-found handling are unchanged.

Outside `src/http/admin` (each one needed):
- `src/db/template.ts`: `openSnapshotDatabase()` and a shared migrated-template cache. The preview's data step must hand a database to its render step, and `src/cli` may not import PGlite (package allow list).
- `src/cli/ui_preview_settings.ts`, `ui_preview_copy.ts`, `ui_preview_data.ts`, `ui_preview.ts` (new): `pnpm ui:preview`. It runs as two processes because a cli file that imports the simulator is a public root and may not reach `src/http/admin` (the public-no-admin rule).
- `package.json`: the `ui:preview` script.
- `README.md`: a commands row and one paragraph.

New tests:
- `tests/integration/http/page_checks.ts` (helpers, including a small CSS rule parser)
- `admin_design.test.ts`
- `admin_hostile.test.ts`
- `admin_tables.test.ts` (round 1)
- `tests/unit/http/admin_tone.test.ts`
- `admin_contrast.test.ts`
- `admin_motion.test.ts` (round 1)
- `tests/integration/cli/ui_preview.test.ts`

## Tone table (`tone.ts`; anything unlisted is neutral)

| Tone | Values |
|---|---|
| Mint: the system acted, complete, verified | `done`, `won`, `completed`, `approved`, `fulfilled`, `sent`, `confirmed`, `accept`, `counter`, `ok`, `given`, `disclosed`, `granted`, `transferred`, `verified` |
| Copper: a person's decision or follow-up is waiting | `open`, `in_progress`, `new`, `contacted`, `qualified`, `estimate_scheduled`, `quoted`, `booked`, `no_show`, `pending_owner_approval`, `pending_approval`, `proposed`, `escalate`, `limit_reached` |
| Danger: urgent or failed only | `failed`, `error`, `provider_failure`, `internal_failure`, `urgent` (the test pins this set exactly) |

## Contrast (WCAG 2.x, composited over the page; text minimum 4.5, rims and large numerals 3)

| Pair | Ratio |
|---|---|
| bone on obsidian | 16.78 |
| bone on glass | 13.57 |
| bone-2 on glass | 12.15 |
| body on glass | 9.79 |
| body on obsidian | 12.10 |
| mist on glass | 6.23 |
| mist on obsidian | 7.70 |
| mist on steel | 6.65 |
| mist on rail | 7.65 |
| mist on sticky header | 7.44 |
| bone on steel | 14.49 |
| bone on mint bubble | 12.43 |
| mint on mint bubble | 9.60 |
| mint pill | 9.47 |
| copper pill | 6.61 |
| danger pill | 5.35 |
| bone-2 on copper note | 11.38 |
| obsidian on bone button | 16.78 |
| mist on metric chip, assistant bubble (round 1) | 5.40 |
| mist on metric chip, caller bubble (round 1) | 6.29 |
| mist on phone card (round 1) | 6.23 |
| focus ring on obsidian | 12.96 |
| focus ring on glass | 10.48 |
| nav rim | 12.87 |
| copper stat rim | 7.56 |
| stat numerals | 14.53 |

Haze (#4A4A57) is used only on decorative, `aria-hidden` marks. Round 1 moved no token.

## Refinement round 1

1. **Tables.**
   - Every column has a type: time, id, contact, status, label, name, text, wide, num, flags or code.
   - Tokens hug their content and never wrap: `td.when`, `td.num`, `td.mono`, `td.copy`, `td.status` and `.pill` are all `nowrap`.
   - Free text sits in a `.cell-text` box with a minimum and a maximum in `ch` per type. Cells use `overflow-wrap: break-word` (no `anywhere` on any `td` rule), so an ordinary word never breaks and only a single word longer than its box does. The hostile test stays green.
   - Wide tables now use two-line cells, and every header label and every value stays:
     - Leads: from 10 columns to 6.
     - Tasks: from 7 to 5, with title then body.
     - Contacts: phone and email merged.
     - Appointments: starts and ends merged; contact and resource merged.
     - Offers: status and kind merged; quantity and price merged.
   - Merged headers read on two lines, like their cells.
2. **Phone width (760px and below).**
   - Each row is a glass card, and each value has a small uppercase mono label from `content: attr(data-label)`.
   - Status pills sit at the top right.
   - The header row is hidden visually only (`clip-path`), and nothing scrolls inside a list.
   - Roles are written out (`table`, `rowgroup`, `row`, `columnheader`, `cell`).
   - The read-only pill stays at every width; the topbar wraps instead.
3. **Motion.**
   - The rail, topbar and footer never animate.
   - Only main content enters: 280 ms per item, stagger 0 to 140 ms, rise 8px, blur 4px, all done within 420 ms.
   - No resting `opacity: 0`: the feed-row rim now scales instead.
   - The one loop left is the breathing brand dot. It is ambient, not an entry.
4. **Transcript.** The words come first. Confidence and metrics sit beneath as `<li class="kv">key value</li>` chips with the same values. System and tool rows stay slim.
5. **Overview.** The tile now reads "turns" with the sub-label "across recent calls" (same number).
6. **HUD.**
   - Hairline corner ticks sit on the stat tiles (`.stat`), the call-facts card and the identity card (`.hud`). They are mint, but on copper and danger tiles they take the tile's own tone.
   - One 280 ms light sweep runs along the page-head rule on entry. Its band rests past the end of the rule, not at `opacity: 0`.
   - No new colour; a test checks every colour literal against the palette.
7. **Widths.** These are estimates only: no browser was available. The model is in `scratchpad/ui-impl/widths.py`: auto-layout minimum widths from glyph averages.

   | Width | Scroll region | Result for list tables |
   |---|---|---|
   | 1440 | 1102px | Every list fits; the widest is Leads at about 868px. |
   | 1280 | 942px | Every list fits; Leads at about 868px is the closest. |
   | 1024 | 700px | Leads (about 868px), Contacts (763px), Product requests (778px) and Negotiation events (720px) still scroll. Calls, tasks, products and appointments fit. |

   The coordinator should measure `scrollWidth` against `clientWidth` in the browser.

## Conflicts with existing tests (listed, not edited)

- `tests/integration/http/admin_contacts.test.ts` pins `<td class="mono copy">${id}</td>` on /contacts. So that one cell carries no `role="cell"` and no `data-label`; its phone-card label comes from CSS. Every other cell has both.
- `admin_views.test.ts` pins `total_ms 120` and `confidence 0.91` as literal text. So each metric chip holds "key value" as one string: the key and the value cannot be styled apart.
- My own earlier `ui_preview.test.ts` refused any `.listen(`. It now allows the one PGlite LISTEN/NOTIFY pass-through in `src/db/pglite_handle.ts`, which is SQL inside the process, not a socket. My own `admin_design.test.ts` was updated for the round 1 wrap rule.

## What the CSP or the data made impossible

- No film grain, because the CSP blocks `data:` URIs.
- No web fonts: system stacks only.
- No copy-to-clipboard button (that needs JavaScript); ids are `user-select: all`.
- Simulator timestamps are identical within a call (ManualClock), so timeline times match and durations read "0 s".

## Candid weaknesses

- The column sizing is tuned by estimate, not by eye.
- Two-line cells show "-" twice when both values are missing.
- The 1024 width still scrolls on four tables.
- The contacts id cell is the only cell without a role.
- The tick and sweep effects are very quiet; they may read as nothing at all.

## Data the pages would use

- Pending actions per call.
- Real per-turn timestamps.
- A lead's source call on the leads list.
- A configured business timezone.

## Commands (worktree; exit codes)

- `pnpm lint`: 0.
- `pnpm typecheck`: 0.
- `pnpm boundaries`: 0 (ok).
- `pnpm exec vitest run tests/integration/http tests/unit/http tests/integration/cli tests/security`: 0. Test files 75 of 75 passed; tests 1227 of 1227 passed.
- `pnpm ui:preview`: 0, 23 pages.
- `pnpm check` (biome, tsc, import boundaries, the full vitest run): 0. Test files 424 of 424 passed; tests 7392 passed and 1 skipped; 1785 s.

An earlier run of the same suite, under heavy machine load, failed `w2_15r2_keeper_bound_http` EC-10b and EC-10c on 30 s timeouts. They passed in the run above. The test is unrelated to this work and load-sensitive.

## Preview files (`var/ui_preview/`)

- index.html, calls.html, contacts.html, leads.html, appointments.html, tasks.html, products.html, offers.html, not-found.html
- call-1 to call-8 (.html)
- contact-1 to contact-6 (.html)

That is 23 pages, all regenerated after round 1.

## Fix round 1 (after the independent review of `7fac5b5`: approved with fixes)

Tests were written first and seen failing (8 failing, plus one file that could not load because `classes.ts` did not exist yet). The UR-5 page test passed from the start: it is the guard that kills mutation M20.

- **UR-1 print.**
  - One blanket rule in `@media print` sets every element's and pseudo-element's text to `#111111 !important`.
  - Muted text prints in `#444444`: `.cell-sub`, `.th-sub`, `.kv`, `.eyebrow`, `.h1-meta`, `caption .count`, `.hint`, `.stat small`, `.tl-meta` and the footer.
  - Pills, panels, `.hud`, tiles, phone cards and avatars print on white with an outline.
  - Print pairs were added to `contrast.ts`: text 18.88, muted 9.74, header on `#F0F0F0` 16.57, pill 18.88.
  - Test: `tests/unit/http/admin_print.test.ts` (5 tests). It reads the print sheet itself: the blanket rule exists, every named colour reaches 4.5:1 on white, and pills and panels print untinted.
- **UR-2 output folder.**
  - A folder that exists, is not empty and has no `.ui-preview` marker is refused. A symbolic link as the folder, or inside it, is refused.
  - With the marker, only the files the marker lists are removed. Pages are created with `wx` (never through an existing file).
  - Default path only: a folder that holds nothing but the preview's own page names (from runs before the marker existed) counts as the preview's own. That is how the existing `var/ui_preview/` was taken over.
  - Tests: 4 in `ui_preview.test.ts` (foreign folder untouched, own folder refreshed with other files kept, symbolic links, the legacy default rule).
- **UR-3 provenance.**
  - The data step writes `PREVIEW_PROVENANCE` into a table of its own in the snapshot database (`ui_preview_provenance`, via `setProvenance` in `src/db/template.ts`). It is the only writer.
  - The render step refuses a snapshot without that marker, with one line, before it touches the output folder. The "seeded or simulated" line is printed only after the marker was verified.
  - The snapshot and pages are 0600; the folders are 0700 (a caller-named existing snapshot folder is left as it is).
  - The README says this guards against a mistake, not against someone with access to the files.
  - Tests: unmarked snapshot refused; modes.
- **UR-4.** Metric values are shown exactly as stored (`String(value)`). The README notes the underscore-to-space display change. Test: a stored `166.48123` renders as `total_ms 166.48123`.
- **UR-5.** A page test in `admin_tables.test.ts` checks that every status pill's tone class equals `toneOf(value)` on the list pages, a call page and a contact page, and pins `open` (copper) and `urgent` (danger) on /tasks.
- **UR-6.** `src/http/admin/classes.ts` maps turn role, turn kind and actor type through constant tables, with the defaults `turn-other`, `kind-other` and `tl-other`. Test: `tests/unit/http/admin_markup.test.ts`, with the mappings, odd values (`__proto__`, quotes) and a source scan that allows no record field inside a class attribute.
- **UR-7.** A file that is not a snapshot gives one line, `ui:preview: refused: the --snapshot file is not a preview snapshot`, and exit 1, with no stack and no path. Test in `ui_preview.test.ts`.
- **UR-8.** The one `admin_contacts.test.ts` assertion is relaxed as ruled, and its title is marked "(markup relaxed 2026-11-17)". The contact-id cell now has `role="cell"` and `data-label` like every other. The pinned-cell code path and its CSS label are removed.
- **UR-9.**
  - Removed the exports nothing imports, from the files this work added: `PillTone`, `ColKind`, `Cell`, `StatTone`, `CALLS_PAGE_SIZE`, `CALL_COLUMNS`, `Rgba`, `luminance`, `SURFACES`, `PRINT`, `ContrastPair`, `FONT_SANS`, `FONT_MONO`, `EASE`, `rewriteLinks`, `writePreviewPages`, `PreviewContext`, `CopyReport`, `PreviewDataContext` and `SnapshotDatabaseHandle`.
  - Untouched files (`auth.ts`, `login_store.ts`, `format.ts`, `html.ts`, `app.ts`, the older `template.ts` exports) were left alone.
  - CSS comments are stripped when `STYLESHEET` is built; a test checks for none.
- **UR-10.** No change.
- **Polish (a).** A two-line cell whose two values are both missing shows one muted dash. Unit test.
- **Polish (b).** The README's Inspection UI paragraph is rewritten: the design in plain sentences, `pnpm ui:preview`, what it does not show (the real server behind its login, Bobby's walk), the layer observed and the mistake-not-attacker note.

Commands (worktree; exit codes):
- `pnpm lint`: 0.
- `pnpm typecheck`: 0.
- `pnpm boundaries`: 0 (ok).
- `pnpm ui:preview` into the default folder: 0, 23 pages plus `.ui-preview`; folder 0700, files 0600.
- The test set named by the coordinator (`tests/integration/http/admin_*.test.ts tests/unit/http tests/integration/cli/ui_preview.test.ts tests/integration/cli/admin_*.test.ts tests/security`): exit 1 on the first run.
  - Under a machine load average of about 100 to 117, five files hit hook or test timeouts and nothing else failed. The timeouts were in `ui_preview`, `admin_design`, `admin_views`, `import_boundaries_d030` BC-4 RB-11, and `unknown_tool_name_never_stored` F2 R1. One file reported 74,941,695 ms of wall time: the run spanned the night.
  - Totals: 29 of 34 files passed; 976 tests passed, 2 failed, 54 skipped.
  - Rerun of those five files alone: exit 0. The four non-preview files: 252 of 252 tests. `ui_preview.test.ts`: 18 of 18.
  - Every other file in the set passed on the first run.
- `pnpm check` was not run (coordinator's instruction).

## Fix round 2 (2026-11-18, the last round)

Tests were written first and seen failing: the 15 `metricValue` cases (the function did not exist), the re-ruled metric page test, UR2-3 and UR2-1. UR2-2 passed against the existing code. A manual mutation run then showed it kills the removal of the marker-name check: with that check replaced by a no-op, UR2-2 fails; the file was restored from a copy and `cmp` confirmed it identical.

- **UR2-1 (all-or-nothing refresh).** `prepareOutDir(outDir, names)` now gets every name the run will write, and runs every check before it deletes anything. A name that exists but is not in the marker list, a marker naming a file the preview never writes, a non-file under a listed name, or any symbolic link refuses with one line. Test: a person's file under a page name the marker does not list; exit 1, one line, and the folder's SHA-256 (names, kinds, contents) is identical before and after.
- **UR2-2.** Test: a marker listing `keep.txt` and `../x` is refused through the full command, and through `prepareOutDir` with each name alone. The folder hash and the file outside the folder are unchanged.
- **UR2-3.** The legacy rule for the default folder is gone. A folder with files and no marker is refused everywhere. Test: own page names with no marker are refused and left byte-identical; a source check confirms no legacy path remains. The README never described the rule, so it needed no change for this.
- **UR-4 (re-ruled).** `metricValue` (exported from `view_call.ts`):
  - A whole number is shown as stored.
  - Any other finite number is rounded to two decimals with trailing zeros trimmed (`166.48123` to `166.48`, `0.30000000000000004` to `0.3`, `5e-7` to `0`, and `-0` shown as `0`).
  - A non-finite value, or one at or above 1e15 in size, uses `String(value)`.
  - Strings and nested values stay skipped. Each chip is still one escaped "key value" string. The pinned `total_ms 120` still holds.
  - The README has one sentence saying the display is rounded and the stored values are unchanged.
  - Tests: `tests/unit/http/admin_metrics.test.ts` (15 cases) and a page test with 7 stored values plus a string and a nested value.

Commands (worktree; exit codes):
- `pnpm lint`: 0.
- `pnpm typecheck`: 0.
- `pnpm boundaries`: 0 (ok).
- `pnpm exec vitest run --maxWorkers=3 tests/integration/http/admin_ tests/unit/http/admin_ tests/integration/cli/ui_preview`: 0. Test files 14 of 14 passed; tests 239 of 239 passed.
- `pnpm ui:preview` into the default folder, which already carried the marker: 0, 23 pages. Folder 0700; pages, marker and snapshot 0600.
- `pnpm check` was not run (coordinator's instruction).
