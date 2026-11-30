# gandalf: independent review of tonight's commits (2026-11-29, since 18:45)

Reviewer: read-only, refs only (git show/log/diff). No checkout, no tests run, nothing edited in the repo.
Read first: CLAUDE.md invariants, knowledge/decisions.md D-108 to D-114 (k1/kernel), the three fresh-Opus reviews
(d10-a, w1-f04, w1-f01) and their rulings, so known findings are marked as known rather than re-reported as new.

Commits in scope (code or tests): k1/kernel c0e3acf, 7ae68ca, 2d2f80b; lane/w1-f04 4f35d2a, 6c03fc9, 4cb2a21, 0d8d5b9,
8de5aba, 238b982; lane/w1-f01 73b6874, 870e6f9, 93db763, 7735929; lane/d10-a a2568d8, 74d7374, 39adbad, 1f2ab78 and
**bcebd2a (wip, committed 21:34, after the scope listing was taken)**; lane/w1-reg d6eb468; merges 7d61b88, bbe86ca,
3e356de, 4e957b3, f6b6048. Docs-only: 265abe8, 920bca6, 160885f, 06b0583, 3b07fb1, 70cbeeb, 620f048, a196071, 89beb89,
716aae8, 1cd5bba, 69ac64b, 6d846c1, ab0fd10, 101924b, 7522181, 95da63f, 60d251b.

Merge commits: `git show --cc` shows no hand-resolved hunks in src/ or tests/ for 7d61b88, bbe86ca, 3e356de. They merged cleanly.

## Counts

| Severity | Count |
|---|---|
| blocker | 1 (known, still open) |
| major | 1 (new) |
| minor | 4 (new) |
| nit | 2 |

---

## Blocker

### B-1. d10-a: after phone words, a card whose first ten digits look like a phone is kept (review D-1, still open)
- Branch / commits: lane/d10-a, introduced 39adbad; the fix is only in **bcebd2a (`wip:`, not reviewed)**.
- Where: 39adbad `src/domain/safety/complete_phone.ts` `splitAtPhone` / `completePhoneGroups`, used by
  `redact_card_numbers.ts` `runsOf` and `splitCardAcross`, and by `card_stream.ts` `runsOf`.
- Checked in the code: at 39adbad the run is cut right after a 3-3-4 / 10-digit NANP shape. So for
  `my number is 424 242 4242 424242` neither half is 13+ digits and nothing is redacted. The inbound-text screen
  (`inbound_messages.ts`) and the model guard both use this redactor. This is the reviewer's D-1, and I agree with it.
- State at tip: bcebd2a rewrites it (`phoneAt`, `phoneWindowAllowed`). In 6d846c1 the implementer reports one leak
  that is still open: `["my number is 424 242 4242", "42424299"]` is redacted on main and kept on the lane (the live
  trail). Nobody has re-reviewed it, the sweep is incomplete (3 of 35 batches not run, 2 failing), and `pnpm check` has not run.
- Fix: finish fix round 1. Get a ruling on the open cross-turn gap: either a red test plus a rule change, or a named
  limit that Bobby accepts. Then a fresh review. Do not merge before that.

## Major

### M-1. lane/w1-int2 holds F-01 with nine known card leaks to the owner's phone, yet is marked "ready to push"
- Branch / commits: lane/w1-int2 (merges bbe86ca and 3e356de bring F-01 up to 93db763). lane/w1-reg and lane/w1-f03a
  are built on the same F-01 code. The red tests are 7735929 (lane/w1-f01 only). The ruling is 69ac64b: "if any test
  still fails after round 2, park the lane and leave F-01 out of `main`". The status claim is 60d251b
  `docs/sessions/RESUME-PROMPT.md`: "lane/w1-int2 ... ready to push, not pushed".
- Checked against int2's code, two of the nine paths:
  - `src/domain/call_note/details.ts:28,103`: the caller ID (`from_e164`) is shown whenever it matches
    `^\+[1-9]\d{6,14}$`. There is no `mayBeCard` check. `note.ts:104` ("They called from ...") and `note.ts:191`
    ("Missed call from ...") are `both(...)` lines, so they also go into the text. A caller ID of `+378282246310005`
    (an Amex test number, 15 digits) reaches the owner's SMS.
  - `details.ts:61`: `if (row.phone === call.from_e164) return false;` exempts a saved number that equals the caller ID
    from every card check. So a 16-digit `+4111111111111111` given as both is texted as "Call back +4111111111111111".
- What makes it less urgent: the call-note text switch is off by default and the carrier is off. Nothing real is sent today.
- Failure scenario: int2 is pushed or merged to main on the strength of RESUME-PROMPT. F-01 lands with invariant-6
  leaks that the coordinator said must keep it out of main.
- Fix: do not send `ready-to-push` for int2. Either land F-01 fix round 2 (reviewed, all 9 tests in
  call_note_edge.test.ts green) and re-merge, or rebuild int2 from k1/kernel + F-04 only. Correct RESUME-PROMPT and
  the progress report.

## Minor

### m-1. The reminder note's "500 ms" cap is per statement, not per note
- Branch / commit: lane/w1-f01 870e6f9 (also in int2). `src/services/delivery/source_alert.ts:97,180,191`.
- Checked: `SET LOCAL statement_timeout = 500` limits each statement. `noteOf` then runs the provider read plus
  `readNoteRecords` (about 10 SELECTs, `call_note_records.ts`), each allowed 500 ms. That is about 5.5 s in the worst
  case, all inside the emergency's transaction and under `LEDGER_LOCK`. The S-2 ruling says "an emergency is never held
  more than about 0.5 s by its note", and the code comment claims the same. Another worker's emergency `begin` (1 s
  lock_timeout) can still fail with 55P03.
- Fix: enforce a deadline. Measure elapsed time and set `statement_timeout` to what is left before each read (refuse
  when none is left), or fold the reads into one statement. Add a pgtest with several slow reads.
  Otherwise, change the ruling and the comment to "about N x 0.5 s".

### m-2. d10-a wip: a window that holds the phone is kept unless it is "card-shaped"
- Branch / commit: lane/d10-a bcebd2a. `src/domain/safety/complete_phone.ts:113-121` (`phoneWindowAllowed` uses
  `isCardShaped`). The test that pins it is 1f2ab78 `inbound_card_screen.test.ts`, "a ZIP whose joined digits pass Luhn
  but have no card's shape, is stored as it came".
- Checked: main redacts any Luhn-valid 13 to 19 digit window. The lane now keeps such a window when it starts at a phone
  and the brand table does not list it. This breaks the stated contract in `card_brands.ts:3-7` ("never to decide that
  digits are kept: any Luhn-valid run is still redacted"). The table allows 6-prefix (Maestro/UnionPay/Discover) only
  at lengths 16 and 19. So a 17 or 18-digit 62/6x card said after "call me at 6xx ..." would be kept, though main
  redacts it. Rare, but it narrows invariant 6 below main, and the ruling's wording ("that main would redact
  (card-shaped, Luhn)") is ambiguous on exactly this point.
- Fix: get an explicit ruling. Either Luhn-only for windows that hold the whole phone (the same as main), or keep the
  shape rule and update the `card_brands.ts` header and limitations.md with a named limit. Widen the 6-prefix lengths
  to 16 to 19 if the shape rule stays.

### m-3. d10-a: inbound texts are screened one message at a time, and no limit records this
- Branch / commits: lane/d10-a 39adbad / bcebd2a. `src/services/follow_ups/inbound_messages.ts:138` (bcebd2a);
  `redact_card_numbers.ts:208-230`: a security code is redacted only when a card is in the same text.
- Failure scenario: a customer texts `4242 4242` and then `4242 4242`, or sends the card and then `cvv 123` /
  `exp 12/27` in a second text. Each body is stored as it came and shown to the owner. FL-98's closing text has not been
  written yet. The lane's tests cover only one-message cards.
- Fix: before any carrier number takes texts, either screen each new body together with the previous one from the same
  address within a short window (`splitCardAcross`, rewriting both rows in one transaction), or record this as a named
  FL limit when FL-98 is closed.

### m-4. d10-a: existing pins were moved off the phone-words path
- Branch / commit: lane/d10-a a2568d8. `tests/unit/receptionist/card_short_answers.test.ts` (two tests) and
  `tests/unit/receptionist/number_not_kept.test.ts` (`withdrawn()` and the outage test). `GIVEN`
  (`my number is <phone>`) became `BARE` (the phone alone).
- The test author made these edits in a test commit, apart from the code, for a deliberate rule change. That is not
  test gaming. But now nothing pins "phone said with phone words, then keyed digits that complete a card window" on these
  withdrawal and short-answer paths, which is exactly the D-1 shape. After the D-1 ruling (a window from the phone's
  first digit is redacted as on main), the `GIVEN` versions should pass again.
- Fix: keep the `BARE` cases and add the `GIVEN` cases back as extra parameters, expecting main's behaviour.

## Nits

- n-1. k1/kernel 265abe8 `knowledge/decisions.md` (D-108) and 920bca6 `docs/sessions/2026-11-29-orch-auto.md` write down
  the throwaway server's address (its interface and port; removed from this copy and from those files on 2026-11-29). D-108 and D-114 say the address "is never written down".
  No credential appears, the server is local and throwaway, and k1/kernel is already on origin. Stop doing it from now
  on. History cannot be fixed without a rewrite, and a rewrite is not worth it.
- n-2. lane/d10-a: the stored inbound body is always the NFKC-normalised text (`redactCardNumbers` returns normalised
  text even when it redacts nothing), so the owner sees, for example, full-width characters made ASCII. This is
  harmless and consistent ("what is stored is what was checked"), but say so in the FL-98 closing text.

---

## Branch by branch

- **k1/kernel**: clean. The CI limit change (D-110) came test first (c0e3acf red, then 2d2f80b). 7ae68ca re-anchors the
  mutation cases. `mutate()` throws "mutation not applied" when an anchor is missing, and that message does not match
  the expected refusal regex, so those cases cannot pass vacuously. ci.yml has only one 30 to 90 change (gate). Docs:
  n-1 only. **Merge-safe** (already on origin).
- **lane/w1-f04**: tonight's code is clean.
  - The A-1 fix (238b982) is correct. `approved_only` is checked after the `FOR UPDATE` read. Only
    `/follow-ups/run-cancel` passes it. `/approvals` `campaign/cancel` still needs the content hash.
  - 0d8d5b9: `withdrawalOf`'s key check can't be fooled. `idempotency_key` is NOT NULL, and the
    `office:estimate:<uuid>:v` prefix cannot match another estimate. The audience count comes from distinct members
    and matches the "people" label.
  - The A-3 guard test can fail (an empty slice fails `toContain`). 4f35d2a only fixes how the test world is closed.
  - `maxParamLength: 512` checked.
  - The Origin check (d705697, older, merged tonight), read: Origin must equal Host. A missing, `null` or repeated
    Origin is refused. Sec-Fetch-Site, when present, must be `same-origin`. Under DNS rebinding Origin and Host would
    match, but the browser does not send cached Basic credentials to the rebinding origin, so this is not exploitable.
    It is checked once in `onRequest` before the body is parsed.
  - The replay/race proof `approvals_race.pgtest.ts` was reported run by the orchestrator (166 passed). I did not run it.
  - **Merge-safe on its own** (after its docs commit ab0fd10).
- **lane/w1-f01**: **not merge-safe**. Fix round 2 is not built and 7735929 is red (M-1). There is also m-1.
  - The rest of tonight's code is sound. `phoneOfPayload` prefers `phone_raw`, so S-1 is fixed for the tool's real
    shape. Both `noteText` callers use `text_lines`, so D-113 holds. The `/\broof\b/` test change is legitimate:
    "not proof of who called" contains "roof", and `\b` still catches every listed input, `Roof​ repair` included.
  - Migration 0019: only F-01 adds a migration; int2, reg and f03a carry the same file, so there is one migration lane.
    It is two constraint changes, applied inside drizzle's migration transaction. `ADD CONSTRAINT ... CHECK` (not
    `NOT VALID`) takes an ACCESS EXCLUSIVE lock and scans `carrier_deliveries` briefly. That is acceptable for this table.
    There is no backfill. There is no down migration. Reversal is: drop `carrier_deliveries_call_note_check`, re-add the
    source check without `'call_note'`, and only after deleting any `call_note` rows.
- **lane/d10-a**: **not merge-safe** (B-1; m-2, m-3, m-4, n-2). Sound by reading:
  - The recorded classification only ever adds a hold (`inboundReading`).
  - The screen runs on the whole body before it is cut.
  - The audit row holds channel and classification only.
  - No new log line holds the body.
- **lane/w1-int2**: **not merge-safe** (M-1; it also carries m-1). The integration merges are clean.
- **lane/w1-reg**: tests only, red (d6eb468). The edited assertion in `registry.test.ts` follows the audit and has no
  security effect. Not ready (red), and it sits on int2's F-01 code.
- **lane/w1-f03a**: docs only tonight. Not applicable. Its base carries F-01.

## Not checked

- I did not run any suite, `tests/postgres` or `pnpm check`.
- bcebd2a was read only in complete_phone.ts, redact_card_numbers.ts and inbound_messages.ts. Its `card_stream.ts`
  rewrite (157 lines) was not reviewed in depth.
- The owner voice tools (`src/tools/owner/follow_up_tools.ts`) approve and cancel campaign runs without a content hash.
  That code predates tonight and has its own owner confirmation, so I left it out of scope.
