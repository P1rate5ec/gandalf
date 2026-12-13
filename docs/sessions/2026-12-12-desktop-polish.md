# Session 2026-12-12: the computer side, polished (branch `wt/desktop`)

Bobby's word for this lane (relayed by the coordinator of `2026-12-12-phone-app.md`): "make sure the
computer app/system is also perfected". Worked only in the worktree of `wt/desktop`, in a cloud
container (4 CPUs shared with two other lanes), beside the phone-app lanes: no file of theirs touched,
no migration added. Nothing pushed or merged. No login was created or used (invariant 12): the admin
pages were walked through `pnpm ui:preview`, the site through `pnpm site` on a scratch PGlite with the
repository's own business file, the owner's Assistant page as its static markup and stylesheet (it was
not started: `pnpm owner:server` needs a token, which is a credential).

Every claim below is **implemented and tested in simulation** (PGlite, fakes, a throwaway local
PostgreSQL 16). Nothing was sent, called or deployed; no signed-in browser walk was made.

## The gate, before and after (Node 26.15, vitest `--maxWorkers=2`)

| When | Command | Result | Exit |
|---|---|---|---|
| Before (`c8fecb4`) | `biome check .` | 1815 files, no problems | 0 |
| Before | `tsc --noEmit` | no errors | 0 |
| Before | `tsx scripts/check_import_boundaries.ts` | "import boundaries: ok" | 0 |
| Before | `vitest run` | 741 files: 738 passed, 2 failed, 1 skipped; tests 13324 passed, 2 failed, 24 skipped (13350); 2254 s | 1 |
| After (`10f733e`) | the same four steps in sequence (`pnpm check`'s steps, `--maxWorkers=2`) | biome 1819 files clean; tsc clean; boundaries ok; vitest 743 files: 740 passed, 2 failed, 1 skipped; tests 13330 passed, 2 failed, 24 skipped (13356); 1885 s | 1 |
| After | `pnpm test:pg` against a throwaway PostgreSQL 16 (loopback, trust, deleted after; D-108) | 33 files, 165 passed, 1 skipped | 0 |

**The two failures are the container, not the code.** Both are permission tests
(`tests/security/import_boundaries_fix1.test.ts` "BR-9 a folder that can be read but not searched" and
`tests/security/import_boundaries_rules.test.ts` "BC-9 uninspectable"): they make a folder mode 0444 and
expect the checker to find it unsearchable, but this container runs as root, which can search any
folder. Run as an ordinary user (`su claude`, `vitest run <both files> --configLoader runner`) both
files pass: 165 passed, exit 0. Not changed: the repository's own precedent is `test.skipIf(isRoot)`
(`tests/integration/cli/preflight_spool.test.ts`), and skipping or loosening a test was out of bounds
here. On Bobby's Mac (not root) they are expected to pass, as they did before.

## What was walked

- `pnpm ui:preview`: 68 pages, each at 1440x900 and 390x844 (Playwright, Chromium). No page scrolls
  sideways at 390; no link of any page points at a page that does not exist.
- `pnpm site` on its own port: home, book, contact, estimate, privacy, visit, a missing page; no
  sideways scroll at 390; the only console error is the 404 page's own status.
- The owner's Assistant page (locked state), at both widths.

## What was fixed (commits on `wt/desktop`)

| Commit | Fix |
|---|---|
| `9e8bfb6` | New estimate and New invoice asked the owner to type a contact id, a lead id, a product request id and a job id (UUIDs). They now choose the customer, the lead, the product request and the job from lists by name (deleted contacts are not offered; "None" is the default for the optional ones). A contact page has "New estimate" and "New invoice", which open the form with that customer chosen (`?contact=`, used only when it is one of the customers offered). The leads list links each person to their contact page. A lead's call link read `Call` in code type; it reads "Open the call". The lines box shows two example lines. The forms post the same ids as before, so the services' checks are unchanged. Test: `tests/integration/http/admin_doc_choices.test.ts` (3). |
| `cbb9521` | Automatic messages showed the plan's names, which came from a clinic, gym and law-office list ("New patient lead follow-up", "Inactive member re-engagement", "Class booking reminders", "Client intake qualification"). The page now shows 13 of them in a contractor's words (`src/domain/automations/shown_names.ts`); the registry keeps the plan's names, which its test pins, and the plan's number stays beside each. Test: `tests/unit/automations/shown_names.test.ts` (3). |
| `ca3993b` | The site's booking page said "Ask for: visit" (or "Book: visit"). It says "Ask for a visit" / "Book a visit"; a named kind is its own heading ("Delivery slot"). Assertions added to `tests/integration/http/site/booking.test.ts`. |
| `9135adb` | The Assistant page's Conversation and Steps boxes were blank before anything happened; they say "Nothing said yet." and "No steps yet." (stylesheet only, no script change). |
| `10f733e` | A contact's page opened with its UUID as the first fact; the id moves to the end (still copyable, still named "Contact id"). |

Before/after screenshots (deviceScaleFactor 2): `/mnt/project-files/gandalf-desktop/screenshots/`
(`new-estimate-*`, `automatic-messages-*`, `contact-*`).

## Tried and taken back

- Phone numbers as `tel:` links on the contact and call pages (the wave 1 design asks for "Call back"
  as a `tel:` link). `tests/integration/http/admin_design.test.ts` refuses any link that is not
  internal (`page_checks.ts:116-119`), a deliberate guard; widening it is a ruling for the UI-03 lane,
  not a polish change, so the links were removed again.

## What remains (seen on the walk, not fixed here)

- Money is typed in cents on the shop pages ("in cents: 2500 is 25.00": stock, buying, offers, sales,
  inquiries). Changing what "2500" means touches money input (invariant 4) and wants the three-role loop.
- Other id boxes remain: "Contact id (optional)" on inquiries, "Lead id" on buying, "Sale id" and
  "Request id" on sales and stock. The same choose-by-name pattern (`doc_choices.ts`) fits them.
- Times typed with their zone ("2026-11-24T10:00-05:00") on hold and sale forms.
- The lines format of estimates and invoices ("CODE | quantity | markup percent") is still typed text.
- The contacts list keeps its "Contact id" column (pinned by `admin_tables.test.ts` UR-8 and
  `admin_contacts.test.ts`); it can go once nothing asks the owner to copy an id.
- Appointments show the calendar's internal name ("demo-estimator") in code type.
- Home is still the counts page; UI-03 ("Needs you" with actions) is its own lane in the plan.
- The Assistant page's step lines show internal run and tool names; the design puts them under Details.
- Raw E.164 numbers ("+14165550101") on contact and call pages.

## Notes

- To stop the site server it started, this lane ran `pkill -f src/cli/site_server.ts`, a pattern that
  would also have matched a site server of another lane on this machine; none was seen running after.
- The 2 root-only failures will recur in any root container run of `pnpm check`.
