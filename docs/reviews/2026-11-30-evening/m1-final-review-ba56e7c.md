# m-1 final security review, lane/m1-approvals at ba56e7c

Reviewer: fresh and independent. I wrote none of this code and did not do the 27e0e0b review. Scope: round 4, `git diff 27e0e0b..ba56e7c` (REDs e75138d and ba56e7c; fixes 340f904, ce6b144, 6c7a4f0, 2c12335, 07c1901), plus a skim of rounds 0 to 3 (`1374d8d..27e0e0b`) for anything round 4 reopened.
The worktree was not touched: `git status` is clean and HEAD is ba56e7c. All probes and mutants ran in `/private/tmp/claude-501/m1-final-scratch` (a `git archive` of HEAD with node_modules symlinked). After the mutants, `diff -rq` of the scratch src against the worktree src showed no difference.

## Verdict: CLEAN (no blocker, no major). Two minors and one doc inaccuracy remain.

Every finding from the 27e0e0b review is closed, and each fix is pinned by a test that a mutant proves (8 of 8 killed). The new `keptFromBox` checks hold. Its last check ("what the page shows after the save is what was written") guarantees that any accepted save leaves the hidden digits masked, which keeps Approve closed. A fuzz of 31,590 edits found no counter-example. The one gap I found is narrow: a card split between a campaign's announcement subject and its template words. The worker still stops that send.

## Findings

### MINOR A: a card split between a campaign's announcement subject and its template words gets a yes, and the made message shows it whole on /follow-ups/outbox/:id
- Where: `src/services/follow_ups/campaign_shown.ts:208-210` (`campaignHoldsCard` checks each text alone with `holdsCardNumber(null, words)`; it never checks the template with `{{announcement}}` filled in). The page masks the subject and the template words separately (`campaign_shown.ts:165-171`).
- Input: the approved `announcement_run` template is `{{business_name}}: ref 4111 1111. {{announcement}}. Reply STOP to opt out.` and the announcement subject is `1111 1111`.
- Observed (probe `tests/integration/office/zz_probe.test.ts`, through the real page):
  - /approvals shows `4111 1111` and `1111 1111` in two facts and offers Approve.
  - POST campaign/approve returns 303 and the run is approved.
  - After `w.run()`, the outbox body is `Example Build Co: ref 4111 1111. 1111 1111. Reply STOP to opt out.`
  - `/follow-ups/outbox/<id>` shows that body in full. This is main's page, which renders with `said()` and does no masking.
  - `mayHoldCard` on that body is true, so the worker's re-check blocks the send. Nothing goes out.
- Same ruling (a) class as the name/words split that round 2 closed. Unlikely in practice, because both texts are owner-authored.
- Pinned: no.
- Fix: in `campaignHoldsCard`, also check each template with its `{{announcement}}` (and `{{business_name}}`) filled in, or check `splitCardAcross` between template and subject.

### MINOR B: FL-183's new sentence "the save is refused when a mark is moved" is not always true
- Where: `src/domain/delivery/card_address.ts:140-155`. `markPlaces` compares only the digit and `[\s.,/-]` run touching each mark. When the leftover digits are joined to the card by a separator word, nothing touches the mark, so moving it is accepted.
- Input: stored `Pay 4111 1111 1111 1111 and 12 thanks`. The box shows `Pay [card number removed] and 12 thanks`. The owner submits `Pay and 12 thanks [card number removed]`.
- Result: kept as `Pay and 12 thanks 4111 1111 1111 1111`. The card stays masked and `holdsCardNumber` is true, so there is no invariant 6 leak and Approve stays closed. But a mark can move stored digits, against the meaning of invariant 7, and the FL text overstates what is refused. The variant `Hello [mark]. Pay then 12 thanks` is accepted the same way.
- Pinned: no. Reword FL-183, or also refuse when a mark's position among the words changes.

### MINOR C (note, outside m-1's code): a long contact name is quadratic in main's `splitCardAcross`
- Where: `src/domain/safety/redact_card_numbers.ts:281-284`. The tail slice is joined once for each `from`.
- Measured: a name of 5,000 one-digit groups (10 KB) takes 168 ms in `cardlessPair`. It is called on every card render. This is main's code, so the item belongs with RD-2.

### Out of m-1's scope (D-137 / FL-181, not regressions)
- U+034F and the other separators D-137 lists still hide a card from main's redactor, the masks and the worker. Round 4 adds no new path for them:
  - A U+034F the owner inserts next to a mark is refused (`markPlaces` mismatch).
  - Any save where the redactor no longer masks the hidden digits is refused by the final check.
- `/follow-ups` (main) still shows customer names of jobs, leads, visits and complaints, plus outbox bodies, unmasked. m-1 removed the waiting bodies from that page.

## Previous findings (review 27e0e0b)
| # | State | Evidence |
|---|---|---|
| 1 Edit next to a mark unmasks and approves | Closed | `markPlaces` plus the final check (`card_address.ts:180-190`). 40 next-to-mark cases, the worker cases and the ba56e7c probe are pinned. My fuzz found 0 leaks in 7,263 accepted saves. |
| 2 Campaign cards unmasked, with Approve | Closed | Subject, bodies and names are masked (`campaign_shown.ts:165-174`). `can_approve` is set in `approvals.ts:108-129`. Mutants M4 and M8 were killed. Residual gap: Minor A. |
| 3 Lately answered shows the follow-up name | Closed | `view_approvals.ts:389-390`. `latelyAnswered` has one consumer (`pages_approvals.ts`), and Lately is the only table on /approvals. Mutant M5 was killed. |
| 4 Moved or partly removed marks | Closed for code, with the nuance in Minor B | The count check plus `markPlaces`. Mutant M3 was killed. |
| 5 Follow-up approve skips words when the message cannot be rebuilt | Closed | Falls back to the approved template, and refuses when there is none (`owner_offers.ts:155-161`). Mutant M7 was killed. Facts filled into the template are not checked on this path; the worker still checks them. |
| 6 Worker skips the supplier name | Closed | `card_check.ts:33-36,45-57` matches `nameOf`. Mutant M6 was killed. |
| 7 Stale round-3 proof line | Closed | It now cites 27e0e0b, and 340f904, 6c7a4f0 and 2c12335 for round 4. |

## The 50 KB claim
`runFrom` is anchored at the start and nothing follows the loop, so it never backtracks across loop iterations; one call is linear. Measured: 100 KB of `"1 "`, `", "`, `"1,"`, spaces then a digit, and `"-1-"` each take 2 ms or less. `keptFromBox` on a stored body of 25, 50 and 100 KB takes 134, 272 and 532 ms, which is linear; the cost is the redactor. The submitted text is capped at 4,000 characters before `keptFromBox` runs (`usable`). The claim holds.

## Mutants (13 m-1 files, baseline 330 passed)
| Id | Mutation | Result |
|---|---|---|
| M1 | `markPlaces` comparison disabled (`card_address.ts:182`) | killed, 18 failed |
| M2 | final "shows as written" check is always true (`:188`) | killed, 7 failed |
| M3 | `runFrom` separators narrowed to `\s` (`:141`) | killed, 1 failed |
| M4 | campaign `can_approve: true` (`approvals.ts:129`) | killed, 2 failed |
| M5 | Lately mask removed (`view_approvals.ts:390`) | killed, 1 failed |
| M6 | worker never reads the supplier (`card_check.ts:35`) | killed, 1 failed |
| M7 | follow-up fallback returns false (`owner_offers.ts:160`) | killed, 1 failed |
| M8 | campaign first names unmasked (`campaign_shown.ts:173`) | killed, 1 failed |

## What I ran (all in the scratch copy)
| Command | Exit |
|---|---|
| `lockf -k /tmp/gandalf-targeted.lock npx vitest run --maxWorkers=2` on the 13 m-1 files (m1_round4, m1_round4b, m1_round2_edge, m1_round2_rulings, m1_round2, m1_round1_edge, card_address_approve, card_address_leaks, card_words_name_leaks, http/m1_round2_change_words, admin_approvals_address, admin_approvals_address_gaps, unit/http/admin_said) | 0, 330 passed |
| `tests/unit/zz/probe_kept.test.ts`: fuzz of `keptFromBox` over 8 stored shapes (card plus expiry, slash expiry, two phones, phones plus card, two cards, digit words, a card split with the name, a literal mark) and 28 inserts (digits, separators, digit and separator words, ZWSP, U+034F, Arabic-Indic and full-width digits, thin space, NBSP, U+206A), each with 0 to 2 deletions; plus 50 KB timing | 0 (31,590 tried, 7,263 accepted, 0 bad) |
| `tests/unit/zz/probe_time.test.ts`: scaling at 25, 50 and 100 KB | 0 (linear) |
| `tests/unit/zz/probe_move.test.ts`: moved mark past a separator word | 0 (Minor B shown) |
| `tests/integration/office/zz_probe.test.ts`: split between subject and template, through the page, then approve, run, and the outbox detail page | 0 (Minor A shown) |
| `python3 -I mutate.py M1..M8`: each mutant applied, the 13 files run, the source restored | 1 for each mutant (all killed); `diff -rq` scratch src against the worktree src showed no difference |
