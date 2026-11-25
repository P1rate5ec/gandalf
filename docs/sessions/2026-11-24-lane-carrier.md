# Lane carrier (2026-11-24): a real phone line and real messages, off by default

Branch `lane/f-carrier`. Builder: Opus. Plan: `docs/superpowers/plans/2026-11-24-finish-features.md`.

## Log

- Start: read the plan, ADR 0001, the Twilio facts in `docs/research/2026-11-12-managed-platforms.md`, the brain's
  HTTP seam, the voice-loop client, the outbox, the follow-up queue and the owner alerts. Vendor wire facts not in
  research were read on the vendor's public documentation pages (cited in the code); no vendor API was called.
- 20:15 The carrier server's calls, relay session, text intake, brain client and settings: `node_modules/.bin/vitest run tests/integration/http/carrier tests/unit/http/carrier --maxWorkers=1` 114 passed (a fake carrier that signs and opens real sockets; one test goes through the real brain app).
- 20:22 Senders (SMS, WhatsApp, email) and the email provider's signed events, on local fakes: `node_modules/.bin/vitest run tests/unit/adapters/messaging --maxWorkers=1`.
- 20:50 The delivery worker, its ledger (migration 0012), owner alerts' chase, text replies, status reports, approvals, retention, `pnpm deliver`, `pnpm carrier`: `node_modules/.bin/vitest run tests/integration/delivery tests/unit/domain/delivery --maxWorkers=1`. Preflight lines: `tests/unit/services/preflight/checks_carrier.test.ts`.
