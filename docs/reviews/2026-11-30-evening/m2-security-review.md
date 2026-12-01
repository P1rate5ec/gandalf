# m-2 security review (fresh Opus reviewer, 2026-11-30)

Worktree `~/Documents/gandalf-lanes/m2`, branch `lane/m2-hash`, tip `8b6aeb96`. I reviewed only and made no edits in the worktree.
Scope: m-2's own commits (3e915fe3 .. 0b0669d5 rounds 1-2, e462d1ff, 2fc54a9d, 7f1efbd8, 0d741710, 18790c85, 6448a5c3, 8b6aeb96) and the merges 28bb4873 and 3f4454a6.
I ran probes and mutants only in `/private/tmp/claude-501/m2-scratch` (an archive of HEAD) and `/private/tmp/claude-501/m2-scratch2`.

## Verdict: clean with named limits

The hash binding holds and fails closed. D-137's normaliser covers every invisible class I could build, including all 72 Nd blocks, and none of them leaks.
None of the findings below is a blocker for this merge. F-1 is a new fail-open that m-2 introduced, narrow in practice. It should be pinned and fixed, or named, before main.

## Findings (ranked)

### F-1 (MEDIUM-LOW, new in m-2, not pinned): a card that straddles a kept server hash survives
- Where: `src/services/owner/sha256_fields.ts:165-179` (`scrubAround`). Each piece is scrubbed without the hash's edge digits, so a card whose first or last digits are the hash's own leading or trailing digits is never checked as a whole.
- Input: H = 60 hex characters ending in `4111` (about 15% of hashes end in four or more digits), and the text `see ${H} 1111 1111 1111 ok`.
  - `scrubText` alone gives `...[card number removed] ok`.
  - `scrubKeeping(text, {H})`, `scrubStored` and `renderResult` (with `data.content_sha256 = H` and the text fenced as outside text) all give `...e4111 1111 1111 1111 ok`. The model reads the card, and it is stored.
  - The mirror case also leaks: `pay 4111 1111 1111 ${H2}` where H2 starts with `1111`.
- Reach: someone must know H and write text right next to it. That means the model (assistant text or step args), or outside text in the same result or conversation as a server hash. Customers never see payload or content hashes, so in practice it is the model. The code comment ("nothing comes out next to anything it was not next to when it was scrubbed") does not hold.
- Fix: when a piece touches a kept hash, run the card check over the piece joined with the hash's adjacent digit run, and scrub the piece when a window crosses the boundary. The guard test `hash_helper_edge.test.ts:208` uses a hash with no edge digits, so it does not pin this.

### F-2 (test gap, mutant survives): the Default_Ignorable clause is load-bearing but not pinned
- Where: `src/domain/safety/digit_normal_form.ts:57`. Without `\p{Default_Ignorable_Code_Point}`, 3,738 unassigned default-ignorables (U+2065, U+FFF0-FFF8, U+E0080-E00FF, U+E01F0-E0FFF) are not removed. The redactor does not treat them as a gap, but the fence's `REMOVED` (untrusted_text.ts:46) drops them afterwards, so a split card is joined after the scrub.
- Mutant M4 removes the clause: 8 files, 478 passed. Add U+2065 and U+FFF0 to d137's SEPARATORS.

### F-3 (named limits, pre-existing, invariant 6): forms the redactor never counts
- Visible separators, on every registry path (scrubText, scrub, scrubKeeping, renderResult): `_ : | * + ~ ' ( ) "`, U+00B7, U+2027, U+30FB, U+3001, U+066B, U+0F0B, U+2E31. These are already named in FL-181 and in limitations item 11.
- Not named anywhere:
  - U+2800 Braille pattern blank, which draws as a space. `owner_console_render.ts:75` drops it after the cleaner, so a card can be joined on the console. That is receptionist-side code, outside m-2.
  - Spacing marks (Mc, for example U+0903) and the tatweel U+0640 (Lm).
- 773 `\p{No}` characters with no digit under NFKC are not folded: ❶-❾ U+2776-277E, ⓵-⓽ U+24F5-24FD, ⓫-⓿ U+24EB-24FF and others. A model reads `❹❶❶❶…` as a card. The ask (FL-198 or FL-199): name all of these, or fold `\p{No}` digit look-alikes by their numeric value.
- Computer tool: `browser_tools.ts:20` `CARD_DIGITS` counts only ASCII digits split by `\s` or `-`. `4111_1111_1111_1111`, `4111·1111…` and `4111:1111…` pass both the scrub and the refusal, so they can be typed into a web page. Same root as FL-181; worth naming on this path.

### F-4 (LOW, cosmetic, FL-199 adjacent)
- The normal form also breaks ZWJ emoji (`👨‍👩‍👧` becomes `👨👩👧`), drops VS16, and drops RLM and LRM in Hebrew and Arabic text. Display only.

### F-5 (LOW, not new): the campaign yes is said from the wording as it stands, not checked against the stated hash
- Where: `spoken_records.ts:280-300`. An edit and revert (ABA) between the look and the yes runs content that was not spoken. It needs two template edits inside the window, and the hash compare in the transaction still holds, so this is noted only.

## Hash binding (checked, holds)
- start_campaign, cancel_campaign and drop_message take `SHA256_ARG`.
  - `moveRun` (owner_campaigns.ts) compares `content_sha256` with `campaignSha(tx)` after `SELECT … FOR UPDATE`.
  - `declineShownFollowUp` compares outside the lock and again under the row lock (`stillShown`, owner_offers.ts).
  - Every assistant call site passes the hash. Page paths: `/approvals` passes it; the follow-up page cancel is `approved_only`.
- Exempt hashes (ones the scrub would alter) are confirmed against `sha256.server` at bind and at execute (registry.ts:259-290). A hook error gives `internal` and a mismatch gives `changed`. The value stays scrubbed in the payload and summary until it is confirmed.
- Other attacks I tried:
  - A model-supplied unconfirmed hash: non-exempt is refused by the service; exempt is refused by `#confirm`.
  - Uppercase hex, or a 65th hex character: not kept and scrubbed.
  - A hash of another row: the campaign hash includes run.id.
  - Replay: `claimApproved` is single use and bound to payload_text.
  - Resume: `scrubStored` keeps only hashes from code-written tool heads.
  - Pruned answers: the `pruned` head keeps the given hashes, and no tool emits that status.
- Kept-hash scope: hashes are taken from SHA256_RESULT_KEYS anywhere in a result's `data`. `fact_tools.ts:96` (`facts: now.raw`) and `office_tools.ts:135` (`...checked.value` after `sha256`) could in theory put file-sourced values under those keys. Both are owner files, and I found no outside writer.
- Over-scrub (all fine):
  - A 64-hex hash, an invoice number, `+1 (555) 123-4567`, ISO dates, amounts and UUIDs pass unchanged.
  - Two phones joined by "and" are masked, per D-135 (accepted).
  - Devanagari loses its vowel signs (FL-199).
- Timing:
  - 200k U+1D7FF digits: 232 ms.
  - 200k `4 ` pairs: 137 ms.
  - 20k kept hashes: 62 ms.
  - Lone surrogates are removed (`ok`), not refused.

## Merge check
`git diff d6f22746 HEAD` on owner_offers.ts, campaign_shown.ts and owner_campaigns.ts shows only m-2's additions:
- `stillShown` under the row lock;
- `campaignWording`;
- `started_too`.

m-1's checks are all present:
- `mayBeCardAddress`;
- `holdsCard` with its approved-template fallback;
- `campaignHoldsCard` after the hash compare;
- `withoutCardNumbers` on the page.

Both merges are clean.

## Mutants (8 m-2 files: d137, hash_helper_edge{,2}, hash_scrub_{exempt,resume}, follow_up_hash{,_round1,_round1_edge})
| Id | Mutation | Result | Reading |
|---|---|---|---|
| M1 | normaliser: drop `\p{Mn}` | killed (24 failed) | pinned |
| M2 | normaliser: drop the Nd fold | survives (478 pass) | equivalent on the registry path: the redactor's NFKC plus its Nd fold catch every Nd digit, and the computer tool's `refuse` gets already-scrubbed args |
| M3 | normaliser: keep Cc and Cf at U+0020 and above | killed (228 failed) | pinned |
| M4 | normaliser: drop `\p{Default_Ignorable_Code_Point}` | **survives** | **F-2**: 3,738 unassigned DI code points (U+2065, U+FFF0-FFF8, ...) are then joined by the fence after the scrub; not pinned |
| M5 | `unconfirmedSha256` accepts anything | killed (12 failed) | pinned |
| M6 | `moveRun` skips the content_sha256 compare | killed (8 failed) | pinned |
| M7 | (first try: transform error, invalid) | n/a | rerun as M7b |
| M7b | `answer` skips the in-lock `stillShown` | killed (2 failed) | pinned |
| M8 | `scrubKeeping` runs one pass, not two | survives | the implementer reported it; no input I found tells the passes apart (equivalent) |
| M9 | `digitNormalText` fails open on `ok: false` | survives | equivalent for strings: `normalize` does not throw on lone surrogates, so the branch is unreachable; the fail-closed path is untested |
| M10 | computer tool counts raw text, not `typed.text` | survives (689 pass, with computer_grant and spoken_tools) | equivalent: prepare scrubs, which normalises, before `refuse` |
| M11 | `declineShownFollowUp` skips the outside-lock compare | survives | the in-lock re-check covers it (redundant by design) |
| M12 | M11 + M7b together (no drop binding at all) | killed (6 failed) | pinned |

## What I ran (all exits recorded)
- Baseline, in scratch, the same 8 files under `lockf -k /tmp/gandalf-targeted.lock npx vitest run --maxWorkers=2`: 8 files, 478 passed, 3 todo, exit 0.
- `npx tsx probe_a.ts`: 53 separators, each between every digit and between groups, plus 18 digit scripts, superscripts, circled, keycap, words and mixed scripts, through scrubText, scrub, scrubKeeping and renderResult. Exit 0.
- `npx tsx probe_b.ts`: the whole code-point table.
  - 72 Nd runs, all multiples of 10.
  - The fold matches NFKC in 0 mismatches.
  - 0 kept characters whose NFKC the fence would remove, so the fixed point holds.
  - 773 unfolded No characters.
  - Timings as above. Exit 0.
- `npx tsx probe_c.ts` and `probe_d.ts`: computer tool refusal, the straddle (F-1), over-scrub, and object keys (FL-199 confirmed: keys are kept). Exit 0.
- `node m4.mjs`: the DI-only set (3,738). Exit 0.
- Mutants: the same 8 files per mutant; M10 also ran `tests/integration/owner/computer_grant.test.ts` and `tests/unit/owner_agent/spoken_tools.test.ts`. Exits are in the table: exit 1 means killed, exit 0 means it survived. The scratch copy was restored after each one (verified by diff).
- The mutant runner script: `/private/tmp/claude-501/m2-scratch-tools/mutant.sh`, with logs alongside it.
