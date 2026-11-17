# Review: the inspection UI redesigned (commit `7fac5b5` on `rebuild/ui`)

Date: 2026-11-17. Reviewer: an independent agent (opus) that wrote none of the code, working in
its own copy (no login created or typed, no server started, no browser); filed by the
coordinator. The coordinator's own look at the rendered pages is in
`docs/sessions/2026-11-17-inspection-ui-redesign.md`.

## Verdict, round 0: APPROVED WITH FIXES

Caller-controlled data has no way to execute, to break out of its element or attribute, to be
shown unmasked where it was masked before, or to make the page reach another host. Nothing is
High or Medium.

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| UR-1 | Low (printing) | The print reset does not reach spans that set their own colour: merged two-line cells print near-invisible (1.18:1 to 2.56:1 on white). Computed from the stylesheet, not seen on paper | Fix; add the print pairs to the contrast test |
| UR-2 | Low (preview) | `pnpm ui:preview --out <dir>` replaces files with its own names in any folder it is given (an existing `index.html` was replaced in the probe) | Fix: refuse a non-empty folder without the preview's own marker; refuse symlinks |
| UR-3 | Low (personal data to disk) | `--snapshot` accepts any embedded-database tarball, so a tarball of a real local database would be rendered to world-readable files with no login while the terminal says "seeded or simulated". The preview reads no environment variable and cannot reach PostgreSQL | Fix: a provenance marker written by the data step and required by the render step; files 0600, folder 0700; the line printed only after the marker is verified. This guards against a mistake, not against someone with file access |
| UR-4 | Low | Transcript metric values were rounded to two places (before: shown as stored); enum labels read with spaces instead of underscores | Fix the rounding (exact values again); the spaces are accepted as a display change |
| UR-5 | Low (test gap) | A pill whose tone came from the raw status instead of the tone table survives every test | Fix: a page-level test |
| UR-6 | Info | Three class names are built from database values (role, kind, actor type); all three are database enums today | Fix anyway: constant tables with a neutral default |
| UR-7 | Info | A file that is not a snapshot exits 1 with a stack trace and absolute paths | Fix: one line |
| UR-8 | Info | One contact-id cell has no explicit role or label because an older test pinned its exact markup | The older assertion is relaxed by ruling (same class and content, attributes allowed) |
| UR-9 | Info | Exports nothing imports; 35 CSS comments shipped in every page | Tidy |
| UR-10 | Info, for Bobby | Tone choices: a tool status `refused` and a consent `declined` are neutral; a negotiation `counter` is mint | No change; recorded for Bobby |

## Verified and found sound

Routes: GET only, the same paths; 7 methods on 13 paths without credentials all answer 401 with
an empty body and every security header; ten failures then the right password give 429. The
files `auth.ts`, `login_store.ts`, `html.ts`, `format.ts` and the server command are unchanged;
`app.ts` only moved its page glue to `pages.ts`; a route registered before the hook still
answered 401. The Content-Security-Policy is byte-identical. Across hostile, benign and preview
pages: exactly one `<style>`, no script, no `url(`, no import, no font face, no external or
absolute link, no `style=` or `title=` attribute; icons draw only `rect`, `path` and `circle`.
Escaping: hostile and benign databases render to the same set of tags and attribute names on
all twelve pages (quotes, backticks, `</style>`, `</svg>`, comment ends, control and
right-to-left characters, a 10,000-character word); every `raw(` call takes constants only
(the icons, two `aria-current` strings, the stylesheet). Masking on the lists is unchanged.
Every field shown before is still shown. The preview renders through the same functions as the
routes, opens no socket, never reaches the login store or the servers in its import closure,
names files by index. `src/db/template.ts` behaves as before for its existing callers.
Accessibility structure: one `<h1>` per page, landmarks, `aria-current`, explicit table roles,
focus styles, reduced motion and print blocks; screen contrast recomputed for 14 text styles,
lowest 5.38:1. No file over 400 lines. 22 mutations: 19 killed, 2 equivalent, 1 real gap (UR-5).

## Not provable without Bobby's signed-in walk

Real rendering and font fallback in his browser; what a screen reader announces at phone width;
what printing looks like; whether the running server behind its real login serves these same
bytes; how the lockout feels in a browser.

Found outside this change: rows with equal `created_at` have no fixed order in the existing
service code (the reviewer's probe saw two tasks swap places).
