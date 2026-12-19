# 2026-12-19 lane delsafety: outbound sending hardened

Agent sessions (Claude Fable 5.2, then Claude Opus 5.5 resuming) on branch `lane/delsafety`; local commits
only, nothing pushed, nothing sent. Ranges: FL-360 to FL-369, D-179 to D-180, no migration.

Goal: (1) FL-339, a last card check in the delivery worker; (2) FL-340, a safe change-words path for a
waiting message that may hold a card number; (3) a written-draft check (other links, other phone numbers,
asks for payment, card details, gift cards, transfers); (4) a "sending stalled" notice in the owner's Today.

## Built

- First session (commit a1a06fa): `src/domain/delivery/card_check.ts` (last look, FL-339),
  `src/domain/delivery/draft_check.ts` and `src/services/delivery/draft_rules.ts` (D-179), config
  `messaging.business_numbers_e164`, `allowed_link_domains`, `stalled_after_minutes`; the worker blocks and
  tells the owner (`ledger.ts`); automatic follow-ups that are flagged do not go (`source_follow_up.ts`).
- Resumed session:
  - `src/services/owner/outbound_approval.ts`: waiting messages carry `flags`; a yes must name the findings
    it was shown (`flags_seen`); new words refused for an address or name that may hold a card; new words
    screened beside the name; card words never teach the style.
  - Desk: `src/http/admin/view_approvals.ts` (findings shown beside Approve; "Write new words" and an
    empty box for card words), `src/http/admin/approval_actions.ts` (`flags_seen` required on a yes).
  - Phone: `src/owner/phone_api/approvals.ts` (`can_change_words`, `checks`, findings in the payload),
    `routes_v2.ts` (`409 holds_card` on change), `routes_v1.ts` (`/today` `sending_stalled`).
  - Owner tool `outgoing_release` reads out the findings and binds them; `pnpm deliver --waiting` prints
    them and `--approve` refuses a flagged message with the reasons.
  - `src/services/delivery/stalled.ts` and the briefing (`src/services/owner_day/briefing.ts`), which
    `src/owner/day.ts` speaks.
  - `draft_check.ts`: "wire the deposit" caught; the invoice's own card warning read past.

## Proof (each file alone, PGlite)

- `npx vitest run tests/integration/http/admin_approvals_mend.test.ts` 6 passed
- `npx vitest run tests/integration/phone_api/approvals_mend.test.ts` 4 passed
- `npx vitest run tests/integration/delivery/stalled.test.ts` 2 passed
- `npx vitest run tests/unit/delivery/draft_check.test.ts` 39 passed
- `npx vitest run tests/integration/delivery/last_check.test.ts` passed (with the six-file run below)
- Related, re-run: `tests/integration/http/admin_approvals.test.ts`, `admin_approvals_cards.test.ts`,
  `tests/integration/office/release.test.ts`, `approvals.test.ts`, `tests/integration/owner/outbound_binding.test.ts`,
  `day.test.ts`, `approval_records.test.ts`, `business_tools.test.ts`, `tests/integration/delivery/cli.test.ts`,
  `cli_cards.test.ts`, `tests/integration/phone_api/v1.test.ts`, `v2.test.ts`, `style.test.ts`,
  `approvals_cards.test.ts`, `tests/integration/reports/weekly_brief.test.ts`,
  `tests/integration/recurring/routines.test.ts`: all passed.
- `pnpm typecheck` clean, `pnpm boundaries` ok, `npx biome check` on changed files clean.
- Tests changed on purpose: `admin_approvals_cards.test.ts` (words and split cases now offer new words,
  FL-340), `admin_approvals.test.ts` (the Approve form has `flags_seen`), `phone_api/v1.test.ts` (two
  additive fields).

## Left

FL-360 to FL-364 in `docs/limitations.md` (2026-12-19 section); FL-341 unchanged.

## Incident

`git stash` is shared by every worktree of the repository: a stash here and one in lane chathold crossed
(each popped the other's). Both were restored the same minute (chathold had already put its own back);
nothing was lost. Lanes should not use `git stash`.
