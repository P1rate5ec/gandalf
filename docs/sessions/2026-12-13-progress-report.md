# Progress report, 2026-12-12 to 2026-12-13 (phone app and Myco parity)

Everything below is **implemented and tested in simulation only** (invariant 9). Nothing has run on a real
phone, against Google, Intuit, Expo or Apple, with a real model, or on a deployed server. Nothing real was sent.

## Done (merged to `main`)

- **PR #1** (merged `a467514`): the Gandalf owner app for iPhone and Android (`mobile/`, Expo SDK 58; Today,
  Inbox, Approve, Ask, More with calls, contacts, leads, visits, tasks, alerts, jobs, estimates, invoices, money,
  stock and camera intake, automations, settings); the owner-world phone API (`pnpm phone:api`, contract
  `docs/mobile/api-contract.md`) with QR pairing that only Bobby runs (`pnpm phone:pair`); computer-side polish;
  the rename from Nick AI OS to Gandalf (D-151). Two independent reviews, all findings fixed. Repo made public by
  Bobby after a full-history secret scan found no real secret.
- **PR #2** (merged `1a6f773`): writing style learned from approved drafts (D-155), plain-language routines
  (D-156), Gmail / Google Calendar / QuickBooks connections (D-157), push alerts and hold-to-talk (D-158),
  production readiness (D-159), review fixes (D-161 to D-163). Three independent reviews; final verdict merge.
- CI on both: gate (`pnpm check`, `pnpm sim:all`), real PostgreSQL, mobile (tsc, jest, expo config), audit,
  gitleaks full history: all green at merge.

## In progress (pushed as branches, not merged, not reviewed)

Round 2, one branch each, based on `df07954f`. At the checkpoint each passed typecheck, lint, its own new root
tests, mobile tsc + jest, and a gitleaks scan of its commits:

| Branch | What | Checkpoint |
|---|---|---|
| `claude/onboard-r2` | Set up from your website (SSRF-safe reader, per-fact accept), setup checklist, practice call from the phone (D-164) | 162 root tests, 309 mobile |
| `claude/livecalls-r2` | Watch a live call and take over, missed-call text-back by approval, reply by text (D-165) | 96 root, 316 mobile; no session log yet |
| `claude/quotes-r2` | Estimates on the phone, templates, "draft it for me" from the price book, customer accept link (D-166) | 67 root, 316 mobile; least finished |
| `claude/reviews-r2` | Google review replies by approval, Reports, weekly brief (D-167) | 104 root, 316 mobile; no session log yet |
| `claude/field-r2` | Offline cache and safe-action queue with idempotency keys, voice job notes, connection fixes V-1 to V-3 (D-168) | 77 root, 318 mobile |

Not yet done for round 2: the full gate on each lane, combining the five (migrations 0025 to 0029 and shared
files will conflict like round 1), an independent review, CI, merge.

## Blocked on Bobby

- Accounts for real use: Apple Developer, Google Play, Expo (push and store builds); a Google Cloud OAuth client
  and an Intuit app (connections); Tailscale (reaching the computer away from home). Steps: `mobile/README.md`,
  `docs/runbooks/phone.md`, `docs/runbooks/phone_production.md`, `docs/runbooks/connections.md`.
- On each real database after these merges: `pnpm db:migrate`, then `pnpm db:grant-runtime` for the public and
  office roles (FL-220, FL-230).
- Replace the placeholder app identifiers (`app.gandalf.owner`) before the first store build.
- Decide whether BR-9 and BC-9 may skip when run as root (they fail only in root containers; CI passes).

## First step tomorrow

Finish `claude/quotes-r2` (the least complete lane), then run each lane's full gate, combine the five round 2
branches into one integration branch off `main`, and send it to an independent reviewer.
