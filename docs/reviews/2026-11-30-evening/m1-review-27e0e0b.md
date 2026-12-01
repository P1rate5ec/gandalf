# m-1 security review, lane/m1-approvals at 27e0e0b

Reviewer: independent (wrote none of this code). Scope: `git diff 1374d8d..27e0e0b` (merge-base with origin/k1/kernel = 1374d8d), rounds 0 to 3.
Worktree untouched (git status clean, HEAD 27e0e0b). All probes and mutations ran in a scratch copy, `/private/tmp/claude-501/m1scratch` (git archive of HEAD, node_modules symlinked).

## Verdict: FIX FIRST

The approve services, the worker's re-check, sendReply and the owner-agent records hold, and the tests exercise the real paths (mutations killed). But three things on the page show card digits in full, and one of them also lets a masked card be approved and sent. Two of these are part of what m-1 was asked to fix: mask the page, and mask "Lately answered".

## Findings (ranked)

### MAJOR 1: an edit next to a mark in the change-words box shows the hidden card in full, opens Approve, and the approve goes through
- Where: `src/domain/delivery/card_address.ts:140-155` (`keptFromBox` puts the stored digits back without checking that they stay masked) and `src/services/owner/outbound_approval.ts:296-305` (after `keptFromBox` only the length is checked, nothing confirms the reconstruction).
- Input: the stored words are `Pay 4111 1111 1111 1111, 12 28 thanks` (FL-183's card followed by more digits in its run). The box shows `Pay [card number removed], 12 28 thanks`. The owner submits `Pay [card number removed]0, 12 28 thanks`.
- What I saw (POST /approvals/message/change through the real app): 303. The stored body is now `Pay 4111 1111 1111 11110, 12 28 thanks`. The redactor no longer finds a Luhn window, so /approvals prints `4111 1111 1111 11110` in full and offers Approve. `approveOutboundMessage` then returns ok and the status is `approved`. The worker's `withoutCard` uses the same `holdsCardNumber`, so it would send it too (reasoned; same function, same input).
- How often: of 20 one-digit edits (a digit just before or just after the mark), 13 unmask the card. FL-183's line "cannot be approved until the owner takes the mark out" is false.
- Pinned by a test: no. No test touches `marks_moved` or edits next to a mark.
- Suggested fix: after `keptFromBox`, refuse (`marks_moved`) unless `cardlessPair(name, kept).words` equals the submitted text, so the page after saving shows exactly what was submitted. Or refuse a digit or digit word next to a mark.

### MAJOR 2: campaign cards on /approvals show the subject, the template words and the first names unmasked, with Approve
- Where: `src/http/admin/view_approvals.ts:223-248` (`said(item.subject)`, `said(one.body)`, `said(name)`, `yes: true`). `src/services/follow_ups/campaign_shown.ts:153-168` passes them through raw.
- Input: a contact named `Ada 4111 1111 1111 1111` in the audience, and an announcement subject `cedar 4111 1111 1111 1111`. What I saw: the page text reads `About cedar 4111 1111 1111 1111 ... To 1 person: Ada 4111 1111 1111 1111`, and the forms are `campaign/approve` and `campaign/cancel`. The service does refuse the approve for a card in the subject or a template (`owner_campaigns.ts:200`), but the page shows the digits and offers a button that is then refused.
- Pinned by a test: no. `m1_round2_rulings` "(a) a campaign whose wording holds a card number" checks the service only.

### MAJOR 3: "Lately answered" shows a follow-up's person name in full
- Where: `src/services/office/lately.ts:105` (`to: row.name`, not masked), rendered at `view_approvals.ts:389`.
- Input: an invoice reminder for a contact named `Ada 4111 1111 1111 1111`, declined on the page (a no is always possible). The table then shows `Invoice due  Ada 4111 1111 1111 1111  No  Declined`.
- This is the history-table leak the CTO review asked m-1 to close. Message rows are masked; follow-up rows are not.
- Pinned by a test: no.

### MINOR 4: FL-183's "moving or taking out only some marks is refused" is partly unbacked
- `keptFromBox` only compares counts (`card_address.ts:149`), so a mark moved elsewhere in the words is accepted and the digits are placed at its new spot.
- Mutant: `return undefined` changed to `return submitted` at `card_address.ts:150` passes all 241 targeted tests. The partial-removal refusal has no test.

### MINOR 5: the follow-up approve check does not look at the words when the message cannot be rebuilt
- `owner_offers.ts:146-154`: when `rebuild` returns undefined, `words = null` and only the name is checked.
- The page path cannot reach this (`approveShownFollowUp` refuses when `shown_sha256` is null). `release_message` through `approveSend` can. The worker's re-check of the real body still stops the send.

### MINOR 6: the worker's re-check does not look at a supplier's name
- `card_check.ts:23-29` reads only `contacts.fullName`. The approve path (`outbound_approval.ts` `nameOf`) also reads `suppliers.name`, so a supplier message is re-checked without its name.

### MINOR 7: the FL round-3 proof line is out of date
- `docs/limitations.md` (round 3) cites `uncommitted at 37ea396`. `card_check.ts`, the replies change and the office_records masking came later, in 27e0e0b.

## What holds
- Every approve path re-checks in the service, fail closed: page/API (`approval_actions.ts` to the port), `deliver --approve`, owner tools `outgoing_release` / `release_message` / `start_campaign`, the follow-up `answer()`, campaign `moveRun`, and `enqueueDraft`, which skips card addresses for campaign drafts.
- The worker and `sendReply` set `wanted: {block: "card_number"}`. A throw inside `withoutCard` rolls back `begin`, so nothing is sent.
- `judge` reads `wanted` before the opt-out exemption, so FL-184 is true as written.
- The D-116 address check works on message and follow-up cards, on the change page and in the owner records. office_records / approval_facts mask every text that is not an id or a hash.

## What I ran (all in the scratch copy)
| Command | Exit |
|---|---|
| probe unit test of `keptFromBox` with edits next to a mark (`tests/unit/zz/probe.test.ts`) | 0 (behaviour logged) |
| `npx vitest run tests/integration/office/zz_review.test.ts` (P1 to P3 above, through the real app and services) | 0 (3 probes, leaks logged) |
| baseline: 10 m-1 files (m1_round2_rulings, m1_round2_edge, m1_round1_edge, card_address_approve, card_words_name_leaks, card_address_leaks, m1_round2, m1_round2_change_words, admin_approvals_address, admin_approvals_address_gaps) | 0, 241 passed |
| M1: remove the `holdsCardNumber` throw in `approveOutboundMessage` | 1, 8 failed (killed) |
| M2: `withoutCard` never blocks | 1, 8 failed (killed) |
| M3: `sendReply` without `withoutCard` | 1, 1 failed (killed) |
| M4: `keptFromBox` keeps submitted words instead of refusing moved marks | 0, 241 passed (**survived**) |
| M5: the follow-up `holdsCard` always false | 1, 4 failed (killed) |
| M6: never put stored digits back behind a mark | 1, 1 failed (killed) |

Each mutant was restored; `diff -rq` of the scratch src against the worktree src showed no difference afterwards.
