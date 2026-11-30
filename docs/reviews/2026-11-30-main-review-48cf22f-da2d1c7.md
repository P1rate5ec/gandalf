# gandalf: review gating fast-forward of main (4d0e7a0 -> da2d1c7), 2026-11-30

Reviewer: independent, read-only, refs only (git show/log/diff/grep). Nothing checked out, run or edited.
Read first: CLAUDE.md invariants 1-13, knowledge/decisions.md D-112 to D-130, the CTO night review
(stages/07_review/output/2026-11-29-cto-night-review.md, through 48cf22f) and the F-04 security review
(2026-11-29-w1-f04-security-review.md, frozen at 6c03fc9, plus its fix round).

## Counts

| Severity | Count |
|---|---|
| blocker | 0 |
| major | 0 |
| minor | 2 |
| nit | 2 |

## Scope facts (checked)

- `4d0e7a0` is an ancestor of `da2d1c7`: a true fast-forward, 76 commits.
- **Excluded lanes stay out.** No commit unique to `lane/d10-a`, `lane/w1-f01`, `lane/w1-f01b`, `lane/w1-f01c` is in
  4d0e7a0..da2d1c7 (each one's merge-base with da2d1c7 is 4d0e7a0). `lane/rd2` shares only commits upstream of it
  (it branches from 18a5067); none of its own commits are in range. No F-01/D10 file (call_note, safety redactor,
  migration 0019) changes in range.
- `k1/kernel` has moved to 7cf5953 since 5772ce4, docs only (18 commits, no file outside docs/ or knowledge/).
- **No migrations, no package.json, no config/business, no src/tools, src/receptionist, src/http/phone or
  src/domain/call_note change** in the whole range. Non-doc changes: src/http/admin, src/services/{office,follow_ups,
  delivery,owner/outbound_approval}, src/cli/{message_port,ui_preview*,admin_server}, tests, and ci.yml (30 -> 90 min).
- Merges 18a5067, 5772ce4, da2d1c7, f6b6048: `git show --cc` shows no hand-resolved hunks in src/tests/.github.
  The K1-FIX port of the ui_preview_rows.ts hunk (7dd1861) and its F-04 original (6c03fc9) are identical and
  merged cleanly; the file at da2d1c7 has it once.
- Test discipline: every non-merge commit is either tests-only (red first) or src-only; none changes code and its
  test together. Edits to existing tests (admin_auth, admin_design, office/resale/owner_day/photos, ci_workflow,
  ci_local) only add OWN_ORIGIN headers, *add* refusal cases (no Origin, `null`, foreign, wrong port,
  `sec-fetch-site: none`), or follow the documented referrer-policy and 90-minute changes. Nothing weakened.
- Secrets: added lines carry no key-, token- or DSN-shaped strings (only test fixtures such as
  `http://127.0.0.1:4301@evil`). gitleaks reported clean by the team.
- Defaults: nothing in range turns a sender, switch or campaign on. The new approvals page states the sending state
  next to each Approve; the preview CLI seeds a `simulated: true` row in its in-memory snapshot only.

## 48cf22f..da2d1c7 (new since the night review)

- **K1-FIX a947dcf / ef90a5d / 7dd1861: sound.** 7dd1861 computes seed days with `localDate(…, zone)` / `dateKey`
  in the business zone, falling back to UTC, and fails loudly on an impossible day. a947dcf pins `previewNow()` to
  noon in ui_preview.test.ts and adds ui_preview_days.test.ts, which seeds at 23:30, 00:30 and 12:00 business time
  through an injected ManualClock and checks that the instants really are those wall-clock times. That is coverage
  moved to a test of its own, not removed. ef90a5d swaps the 15 ms sleeps for the server's own `request` and
  `close` events. The 400, 503 and 429 assertions and the 40-iteration count are unchanged. A missed event hangs
  the test until it times out and fails; it cannot pass vacuously.
- **F04-C6 a61d10f / 06be0f8: sound.** The variable is renamed `words` -> `reason` (no behaviour change). On the
  contact link, the "No name" placeholder is no longer wrapped in `said()`; it is still escaped through `html`.
- **F-04 overall (re-read at da2d1c7)**, agreeing with both earlier reviews:
  - Origin check (own_origin.ts, app.ts onRequest): one global hook. It runs after the login check and before any
    body is parsed. An Origin that is missing, `null`, repeated, not bare, or not http(s) is refused. If
    Sec-Fetch-Site is sent, it must be `same-origin`. Every per-route `sameOriginWrite` removed is covered by the
    hook. The referrer-policy change to `same-origin` is needed, because `no-referrer` makes browsers send
    `Origin: null` on same-origin form POSTs.
  - Message answers (outbound_approval.ts `act`): the document and the message row are both locked `FOR UPDATE`.
    The content hash and the shown document (kind, id, version, updated_at ms) are compared inside the transaction.
    `/approvals` forms must carry both (zod `strictObject`). Change refuses a message that carries a document. It
    normalises line ends, limits the text to 1-4000 characters, rejects control characters, and refuses any text
    in which `redactCardNumbers` finds a card (invariant 6). The audit row records lengths, never words. The new
    body changes `contentHash`, so the old forms die.
  - Follow-ups (waiting.ts): Approve needs recomputed hash == form hash == stored hash and not past `latest_at`.
    The engine compares again at send.
  - Campaigns (campaign_shown.ts, owner_campaigns.ts): the hash covers the run, its trigger, its announcement
    subject (an announcement has no other text column), each template's id, version, body and status, the stored
    count, and every member. The comparison happens inside moveRun's `FOR UPDATE` transaction. `run-cancel` on
    /follow-ups is limited to approved runs (A-1 fixed); `run-approve`, `send-approve` and `send-decline` are gone
    from /follow-ups, and no view still posts to them.
  - Output: every new view goes through `html` and none uses `raw()`. `from` is an enum, so there is no open
    redirect. The 200-row limits are named and the page says "there may be more".

## Findings

### m-1 (minor) /approvals shows full addresses, a card-shaped caller ID included, on list views
- Commits: 9e6433f / 43b56be / 2af90d7 (F-04). Where: `src/http/admin/view_approvals.ts:126`, `:145`, `:185`
  (cards: `["To", said(item.to)]`) and `:331-337` ("Lately answered" table: `said(row.to)` from
  `src/services/office/lately.ts:55,88`).
- On main, the follow-up console masks every address (`src/services/follow_ups/console.ts:33-42`: "addresses are
  masked"). The F-04 design asks for the *full* address on a card a yes covers (spec 2026-11-25 owner-workplace
  line 97), which is reasonable. The history table of answered messages has no such need, yet it is unmasked too.
  Nothing on the page applies the D-116 rule ("a number not shown (it may be a card number)").
- Scenario: a caller whose caller ID is card-shaped and passes Luhn (the night review's M-1 example
  `+4111111111111111`) gets a missed-call text-back queued. /approvals then prints the 16 digits in full, both on
  the card and, after the answer, in "Lately answered". This is local and behind Bobby's login, and it is not a
  model or transcript path, so invariant 6 in its literal wording holds. It is still a card number shown in full on
  a list page, the same leak shape that keeps F-01 out of main.
- Fix: mask `to` in "Lately answered", as console.ts does. On cards, keep the full address except when the D-116
  card-shaped check matches, then say "a number not shown (it may be a card number)" and withhold Approve. Write a
  failing test first with `+4111111111111111` as the address. Not a merge blocker: carrier and sending are off.

### m-2 (minor, existing on main, not introduced here) the owner agent's campaign and drop tools bypass F-04's hash binding
- Where: `src/tools/owner/follow_up_tools.ts:417` (`start_campaign` -> `approveCampaignRun(ctx.deps, { run_id })`
  with no `content_sha256`), `:430` (`cancel_campaign`), `:237` (`drop_message` -> `declineSend` with no shown
  hash). src/tools is unchanged in this range.
- Scenario: the assistant asks "start <trigger> to N people". Before Bobby's yes, a template body is edited (a new
  version) while the audience count stays the same. The tool checks only `trigger_id` and `audience_count`, so the
  yes approves words Bobby was never shown. /approvals would refuse the same yes ("The campaign has changed").
  `release_message` (`:210-224`) already binds hash and words. The campaign tools do not.
- Fix (its own unit, after the freeze allows campaign work): carry `content_sha256` from `campaignSha` into the
  `start_campaign` and `cancel_campaign` args and summary, and the shown hash into `drop_message`. Until then,
  list it as a named FL limit.

### n-1 (nit) a red `wip:` commit enters main's history
- 2af90d7 "wip: w1-f04 paused … unfinished, not reviewed, tests not all green" (19 src files). After the
  fast-forward, `git bisect` on main can land on a red tree. Nothing to change now: history cannot be rewritten
  after the push. Mark it skip in any bisect notes.

### n-2 (nit) the throwaway server's address is written down again
- `docs/sessions/2026-11-25-lane-w1-f04.md:7` and `:114` (from b406381 / 90ed4ee) name the loopback server and
  port, against D-114 ("the address is never written down"). Main already holds the same address in three
  w1-f02 / ui02 files, so this is the night review's n-1 again: loopback, throwaway, no credential. Take it out
  in a later docs commit; not worth a rewrite.

## Not checked

`pnpm check`, `pnpm test:pg` and the race test were not run by me; I relied on the team's run on da2d1c7. No real
browser walk of the Origin check under `referrer-policy: same-origin`. Not proven: whether every edit to an invoice
or purchase request bumps `updated_at` while a message carries it. Only the version-0 kinds depend on it; I found
no edit path that skips it, but did not read every office service.

## Verdict

**Yes with conditions.** Fast-forwarding main to da2d1c7 is safe on the code. There are no blockers or majors.
The excluded F-01, D10 and RD-2 work is absent. There are no migrations, nothing is turned on by default, and no
test was weakened. Conditions, all process:
(1) Bobby's word in the session (CLAUDE.md invariant 8, "Resume") and the CTO's `APPROVED da2d1c7` per D-112,
with the secret scan right before the push.
(2) Push exactly da2d1c7, not the current tip of k1/kernel or main-next (k1/kernel has since gained docs-only
commits).
(3) Record m-1 and m-2 as units or FL limits before any carrier number takes texts.
