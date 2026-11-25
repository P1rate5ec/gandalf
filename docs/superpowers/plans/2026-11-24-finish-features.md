# Finish the features (2026-11-24, evening): six lanes

Bobby: "get all the features working, lets finish this project today, then we can do real testing".
Standing ruling of the same day: working features first; hardening after. The hard gates stay (below).
Base: `67166de` plus this file. Coordinator: integrates, renumbers migrations, runs the gates.

## Rules for every lane

- Read `CLAUDE.md`, `docs/council/2026-11-24-speedrun/README.md` and the files your lane touches. Follow the code's
  own style: services take `deps`, zod schemas, `Result`, typed tools, ids/clock ports, tests in `tests/`.
- A test that fails first for every behaviour; then the code. Run ONLY the test files you touch or may break
  (`node_modules/.bin/vitest run <files> --maxWorkers=1`), plus `tsc --noEmit`, `biome check .` and `pnpm -s boundaries`
  before each commit. Never the whole suite: six lanes share this computer.
- Work only in your own worktree and branch. Commit there, small and often, explicit paths, message ending with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push, merge, rebase, switch branch or touch another tree.
- Schema: put new tables in a new `src/db/schema_<lane>.ts`; generate with `pnpm db:generate` only. Put custom SQL
  (checks, triggers, revokes) in a marked block at the end of the generated file: the coordinator regenerates on merge.
  Classify every new personal-data column in the retention coverage, and make erasing a contact reach it.
- New folders under `src/`, or new packages, must be added to the import-boundary layout/package tables with a test.
  Prefer no new package; never install a vendor SDK (use `fetch`/`node:crypto`, or a library already present).
- No claim beyond the layer observed. Nothing invented: a fact not configured is unknown.
- Hard gates: no real network call to any vendor, no account, no key, no `.env*` file opened or written, no login created,
  no real message or call, no deploy. Anything that sends is OFF unless its own setting is on and is tested on a local fake.
  Public code never imports owner code. Money is integer minor units through `src/domain/pricing`. Secrets come only
  from the environment, by name. Card numbers never reach a model or a stored row. Secret-looking test strings are built at run time.
- Do not stop other processes; scratch work in a `mktemp -d` of your own; databases in tests are PGlite.
- Finish with: `docs/sessions/2026-11-24-lane-<name>.md` (what works with its proving command, what does not, every setting
  by name, every ruling you made), committed. Your last message: branch head, what works, what does not, one screen.

## Lanes

| Lane | Branch, worktree | Delivers |
|---|---|---|
| `turns` | `lane/f-turns`, `var/wt/f-turns` | The call itself: BR-1, BR-3, BR-5, L-16, L-17, L-18, L-20 closed; a spoken acknowledgement while a tool runs; money, times, dates and numbers rendered as speech for the voice (text record unchanged); a backchannel ("mm-hm") never voids or confirms a read-back; `expect` hint on `turn_end` and the test phone's use of it |
| `carrier` | `lane/f-carrier`, `var/wt/f-carrier` | A real phone line and real messages, off by default: Twilio ConversationRelay transport to the brain's HTTP API, signature checks, keypad, barge-in, transfer, voicemail fallback; inbound SMS and WhatsApp to the text channel; SMS, WhatsApp and email senders behind `MessageSender`; the delivery worker over the outbox, the follow-up queue and the owner alerts with an allow-list of recipients, caps, quiet hours, retries without double sends |
| `website` | `lane/f-website`, `var/wt/f-website` | The online presence: a public site rendered from business configuration, estimate form, web chat over the text channel, booking page (functions 16 and 26), calendar feed (ICS, secret link) |
| `office` | `lane/f-office`, `var/wt/f-office` | Back office: price book, estimate drafts, change orders, deposits and invoice records with reminders (existing follow-up engine), supplier desk (purchase requests, deliveries, price changes), job photo log, money view; inspection pages; owner tools |
| `resale` | `lane/f-resale`, `var/wt/f-resale` | Resale desk: stock intake from photos, listing drafts, buyer conversations in writing judged by the pricing policy, buying side with owner-approved limits, sale and pickup records; inspection pages; owner tools |
| `ownerside` | `lane/f-ownerside`, `var/wt/f-ownerside` | The owner's day: onboarding interview into unconfirmed proposals the owner confirms, harvest of unanswered questions, practice calls with a one-page result, morning briefing and evening debrief, per-call summary; owner tools for follow-up switches, jobs, templates, campaigns, negotiation policy, announcements; the assistant in the inspection UI |
