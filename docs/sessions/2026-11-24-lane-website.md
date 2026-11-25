# 2026-11-24: lane `website`

Branch `lane/f-website`, worktree `var/wt/f-website`, base `e049ce2`. One writer (Opus 5.5). Single pass, no loop.
Plan: `docs/superpowers/plans/2026-11-24-finish-features.md`. This log is written during the session.

## Started

- Read the plan, `CLAUDE.md`, the test phone, the inspection UI, the text channel, intake, booking, requests, visit
  numbers, the follow-up engine, retention, the import boundaries and the registry rows 1, 16, 17 and 26.
- Order: boundaries, configuration and pages; estimate form and photos; web chat; booking; calendar feed.

## What works (tested in simulation; nothing is deployed, sent or public)

Proving command, all of it on PGlite with local fakes:

    node_modules/.bin/vitest run tests/integration/http/site tests/integration/services/website \
      tests/integration/follow_ups/booking_links.test.ts tests/integration/http/admin_photos.test.ts \
      tests/unit/site tests/unit/website tests/unit/calendar tests/unit/images tests/unit/photo_store \
      tests/unit/config/website_config.test.ts tests/unit/cli/testdrive_plan.test.ts \
      tests/security/site_boundaries.test.ts --maxWorkers=1

| Part | Commit | What it does |
|---|---|---|
| Pages | `02a8134` | Home, services, area and hours, products, contact, privacy, from the configuration and the catalogue only; strict CSP, no external asset, light and dark, contrast tested. |
| Estimate form | `a415a83` | Files a lead through the receptionist's lead service, a draft reply in the outbox, up to 5 cleaned photos behind the inspection login; erasing and purging reach the photos. |
| Chat | `c87fc9f` | `/chat` and a floating panel over the brain's text route; own token that opens web chat only; read-back agreed only with the reply the page showed. |
| Booking | `fed20bc` | `/book`, `/b/<token>`, `/visit`: real openings, written read-back, explicit yes, visit number, move and cancel with the call's limits, request where the rules offer no times. Follow-ups 1/26 and 16 supply `{{booking_link}}`. |
| Calendar | `885bf5e` | `/calendar/<token>.ics` and `pnpm calendar:link create, revoke, show`. |

The command itself was started once on a throwaway PGlite folder with the real (empty) business configuration: every
page answered, `/chat` and an unknown feed were 404, a bad booking link 410, and it stopped cleanly.

Last wide run (86 files around the lane, load average about 125): 2180 passed, 2 failed, both timing checks of
`tests/unit/cli/ci_local.test.ts`, which this lane does not touch; run alone afterwards that file passed (116). `tsc`,
`biome check .` and `pnpm -s boundaries` were clean. The whole suite was not run (lane rule).

## What does not

- **Nothing sends.** The written replies are drafts pending approval; follow-ups stay SIMULATED.
- **Not started as part of `pnpm testdrive` here**: that needs the shared ports, PostgreSQL and the owner's model key.
  Its plan (ports, tokens, what each process is given) is tested; the pages were not looked at in a browser by anyone,
  and the chat script was run only through a syntax check and its server routes.
- The chat does not stream: the text route does not.
- HEIC photos are refused (no way to clean them without a package). A picture is re-packed without its metadata, not
  re-drawn, so what is in the pixels stays.
- A lead made by a booking stays `new`: the lead machine asks for a timing, and a visit's time is not the job's.
- The registry's proof scenarios `auto_f16_*`, `auto_f26_*` still do not exist, so they stay `exists: false`; function
  16's and 26's `status` stay as they were, with new notes.
- A machine with many addresses can still fill open times, up to the total limits. Booking asks for no deposit and
  checks no phone or email.
- Limits and form cookies live in one process's memory: a restart starts the counts over and asks open forms again.
- Rendering by real calendar programs was not tried; the text follows RFC 5545 (escaping, 75-octet folding, UTC).

## Settings, by name

- `config/business/business.yaml`, `website`: `address`, `tagline`, `services`, `areas`, `contact.phone_e164`,
  `contact.email`, `contact.address`, `booking_link_days` (7), `calendar_details` (`first_name_and_area` or `full`).
  Already there and read by the site: `business.*`, `topics`, `hours`, `scheduling.*` (with `self_service_changes`),
  `disclosure.ai_disclosure_text`, `emergency.script_text`, `retention.*`.
- Environment: `SITE_PORT` (4330), `SITE_BEHIND_PROXY` (off), `PHOTO_DIR` (`var/photos`), `BRAIN_SITE_TOKEN` (16 or more
  characters; unset: no chat), `SITE_LINK_SECRET` (32 or more; unset: no booking links), `TESTDRIVE`. The brain needs
  the same `BRAIN_SITE_TOKEN`; the follow-ups and the inspection UI need the same `SITE_LINK_SECRET`. `pnpm testdrive`
  makes both per run. Follow-up setting `booking_link` is used only where the site makes no link.
- Commands: `pnpm site`, `pnpm calendar:link create | revoke | show` (in the test drive: with `TESTDRIVE=1` and the test
  drive's `DATABASE_URL`).

## Rulings made in this lane

1. One web form is one ended `calls` row (`web_form`, `web_booking`, `web_visit`), no caller ID, not simulated, not
   counted against the call caps. It is idempotent by a hash of the visitor's cookie and the form's id.
2. The reply to a form is a draft in `outbound_messages`, not a follow-up-engine message: the engine needs a consent
   record and only the owner writes one (E-23). `web_inquiries` therefore holds no address.
3. What a visitor states never selects another contact: a web form makes its own contact, and a match is a "possible
   duplicate" task. A booking's details are saved as confirmed, because they were read back and agreed to; that is
   "read back", not proof of holding the number or mailbox, as on a call.
4. Bad photos are dropped and said so; the lead is kept. Photos are served only behind the inspection login, with a
   sandbox CSP. Files are removed by `contact:delete --confirm` and `retention:purge --confirm`.
5. The site has its own copy of the html escaping (public code may not import the inspection UI). It never shows the
   transfer number, stock, or a price that is not in the catalogue.
6. A chat visitor counts as a withheld caller in the call caps. The browser never gets the conversation or call id.
7. A confirm carries a keyed word over exactly the values shown to that visitor; other values, or another visitor's
   word, only show the read-back again. Every step of `/visit` proves the number again, and a wrong one at any step
   counts against the address, on top of three per visitor and thirty a day.
8. A booking link is a keyed hash over the record's id and an end time: nothing is stored, and it cannot be revoked one
   by one (changing `SITE_LINK_SECRET` ends all). It opens the booking page and shows no name; booking through it only
   notes which record it came from. Links are not limited per address: 128 bits cannot be guessed, and a limit could
   shut out good links. The site's link wins over the `booking_link` setting.
9. One calendar link is live at a time; making one ends the last. Only a hash is stored. The purpose is never in the
   default feed (it is the caller's own words), and the visit number never in any feed. Erased people lose their name.
10. A form that describes a danger raises the urgent task; when the booking itself is refused nothing is stored, so
    the page shows the emergency words with the form.
11. A slot that the visitor chose is checked when it is read back and again under the calendar lock when confirmed.

## For the coordinator

- Migration `0012_website.sql` was generated here (no custom SQL): other lanes have a 0012 too, regenerate on merge.
- Shared files touched: `src/config/{business,env}.ts`, `src/services/{deps,spend_caps,retention_*}.ts`,
  `src/services/follow_ups/builders_calls.ts`, `src/domain/automations/{registry.ts,run/templates.ts}`,
  `src/http/{admin,brain}`, `src/cli/{testdrive,admin_server,testdrive_follow_ups,testdrive_business,contact_delete,
  retention_purge}.ts`, `scripts/import_boundaries`, `package.json` (`site`, `calendar:link`).
- `knowledge/decisions.md` and `docs/limitations.md` were left alone: six lanes would number against each other.
- Honest note: in item 1 the page code came shortly before its tests, and the services of items 4 and 5 were written
  before their tests ran; items 2 and 3 were mixed. The tests found that the privacy page
  spoke of chats with no chat and that a linked page lacked its noindex; reading found that the limit at `/visit` could
  be stepped round (its test was written with the fix).
- Not reviewed by anyone else yet: the booking, `/visit`, chat token and photo parsing need a second reader.
