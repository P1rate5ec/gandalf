# m-2 round 3 verification (fresh independent verifier, 2026-11-30)

Worktree `~/Documents/gandalf-lanes/m2`, branch `lane/m2-hash`, tip `045141f8` (REDs 77f4033a, fix 21b903cf, docs 045141f8).
Review only: no edits, no commits in the worktree (`git status` clean, tip unchanged after the run). Probes and mutants ran only
in `/private/tmp/claude-501/m2r3v-scratch` (archive of HEAD), `.../m2r3v-scratch/mp` (second HEAD copy for probe-level mutants)
and `.../m2r3v-scratch/r2` (archive of round-2 tip `8b6aeb96`, for comparison).

## Verdict: fix first

F-1 is closed: no card straddling a kept hash survives on any of the four paths in 82 fresh probes (round 2 leaked on 59 of them).
But the fix breaks the case m-2 exists for (V-1 below): when a server hash's own leading or trailing digit run is itself a
Luhn card (an exempt hash), the fix glues card marks onto the hash, including the hash value `renderResult` hands the model,
and the hash is lost from storage on the first save. About 1 hash in 2,350 (85 of 200,000 real SHA-256 values; 9.4% of
exempt hashes). It fails closed (no card leaks), but item 1's "no over-redaction, hash byte-identical for bind" does not hold.
The fail-closed fallback is also weaker than round 2 in two narrow ways (V-2, V-3), and its main mutant survives the suite (M6).

## Findings

### V-1 (HIGH for function, fail-closed; new in 21b903cf): an exempt hash whose edge digit run is a card gets marks glued on
- Where: `scrubBetween` (`sha256_fields.ts`). `head`/`tail` are the hash's whole edge digit run. When that run alone is a 13-19
  digit Luhn number, `scrubText(head + piece + tail)` always differs from `head + alone + tail` and starts (ends) with a card mark,
  so `middle` keeps that mark even for an empty piece. The second pass adds another.
- Inputs (real SHA-256 values, seeds in `probes/find.ts`):
  - `HTC = df7af78df7ed419194987bf63b1e2a55d78f243a78fa630ec437773715900622` (trailing run `437773715900622`, 15 digits, Luhn).
  - `HLC = 69578498364564bc0ff747993a421e7f473431f8ce91578d385c39382c78c41c` (leading run 14 digits, Luhn).
- Results:
  - `renderResult({status:"ok", data:{content_sha256: HTC}})` gives
    `{"status":"ok","data":{"content_sha256":"df7a…0622[card number removed][card number removed]"}}`. `scrubResult` alters it too.
    The model is handed a value that is not 64 hex characters; copied back it fails `SHA256_ARG`. Round 2 returned it unchanged.
  - For HLC the marks come before the hash: `"[card number removed][card number removed]6957…c41c"`.
  - `scrubKeeping(HTC alone, {HTC})`, `"approve HTC now"`, `JSON.stringify({content_sha256: HTC})`, and `"ok: HTC."`: all altered on
    `scrubKeeping`, `scrubStored` and `renderResult` data.
  - Resume: `scrubStored([tool: renderResult(HTC), assistant: "approve HTC"])`. Then `confirmedSha256In` of the stored messages no
    longer has HTC (the head-line value is now `HTC[mark]…`), so it is false after save 1 and after save 2. The stored assistant text becomes
    `approve df7a…630ec[card number removed]`, so the hash is destroyed in storage. For HLC it is the same. Round 2: true and true.
- Rate: 200,000 hashes `sha256("rate-i")`. Of these, 902 are exempt (the scrub alters them) and 85 are corrupted standalone by
  `scrubResult`.
- Why the tests missed it: the round-3 hashes have 4-8 digit edges, and the round-1/2 exempt fixtures have no card at the edge.
- Fix direction: redact only card spans that intersect the piece. Use `cardSpansIn(head + piece + tail)` and drop spans that lie
  wholly inside `head` or `tail`; or compare `whole` with `scrubText(head) + alone + scrubText(tail)`. Then pin it with HTC and
  HLC on all four paths plus the resume round trip.

### V-2 (LOW; regression from round 2, equal to plain `scrubText`): the fail-closed fallback is not closed
- `if (piece === undefined) return scrubText(plain)` scrubs the whole string. That re-joins the hash's edge digits with what
  follows, so a card round 2 caught is shown.
- Input: `ref ${HT1}⁴¹¹¹ 1111 1111 1111 ok`, where `HT1 = cf197c81…cb3a9` ends in `9`.
  - Every path outputs `…cb3a94111 1111 1111 1111 ok`.
  - Round 2 gave `…cb3a9[card number removed] ok`.
  - Circled digits `④①①①` behave the same way.
- Cause: NFKC folds the superscript into the edge group, so `middle` starts with a digit and the hex-edge guard returns
  undefined. Plain `scrubText` misses it too, because windows start on group boundaries.
- Fix direction: on undefined, scrub that piece alone and let the second pass decide. Probe-mutant M8 does this, and all 82
  probes and the secret cases come out clean.

### V-3 (LOW; regression from round 2): secret shapes written flush after a digit-ending kept hash are no longer removed
- Inputs, with `HT` ending `…85772`:
  - `${HT}sk-abcdefghijklmnopqrstuvwxyz0123`
  - `${HT}postgres://user:hunter2hunter2@db.example/x`
  - `${HT}_API_KEY=abcdefghijklmnop`
- What happens:
  - Round 3 passes all three unchanged. Round 2 gave `[secret removed]`.
  - `whole` is scrubbed with the edge digits attached, so `\b` no longer matches. Either `middle` is taken from that un-redacted
    `whole` (the `sk-` case), or the `API_KEY` case reaches the fallback (V-2).
  - Plain `scrubText` behaves the same, so this is not new against the no-hash baseline.
- The V-1 fix (use `whole` only for card spans and keep `alone` otherwise) also fixes this.

### V-4 (LOW, pre-existing since m-2 round 1, not F-1): a security code across a kept hash survives
- Input: `card 4111 1111 1111 1111 ${HN} cvv 123`, where `HN` has letter edges.
  - Every keeping path gives `… [card number removed] HN cvv 123`.
  - `scrubText` gives `cvv [security code removed]`.
- Cause: the CVV rule fires only when a card is in the same piece. Round 2 behaves the same. Name it or fix it (for example,
  when any piece of a string had a card, redact labelled codes in all its pieces).

### Notes (no action)
- Controls next to a digit-ending hash change only when the hash's edge digits plus the control form a Luhn window. Plain
  `scrubText` would redact these too and lose the hash, but round 2 did not. Over 124,882 digit-ending hashes:
  - `H 2026-11-30` changed in 2.3%.
  - `H 555-123-4567` changed in 4.5%.
  In each case the hash stays byte-identical and the control is replaced by a mark.
- Card fully inside text between two hashes: only the card is redacted, and both hashes stay whole.
- Card split across two hashes (`HT2 4111 11 HL2`): the middle digits are redacted (`HT2[mark]HL2`).
- Two hashes written flush: they are not kept (not whole). Hash in a URL path: redacted. Hash in a URL query or a JSON string:
  `&n=` and `","n":"` are not a gap the redactor joins across, so the card is not readable. My oracle flagged these 8 rows only
  because it strips every non-digit, and the baseline flags them the same way.
- Probe hashes from the round-3 tests and probe1 stay byte-identical in `data` on every path, except V-1's.

## Fail-closed branch (check 2)
- It is reachable. Probes:
  - V-2 (superscript or circled digits after a digit-ending hash).
  - V-3 (`H_API_KEY=…`).
  - A labelled security code before head digits (`H123 cvv …` plus a card), which turns `whole` into `[security code removed]…`.
- It never fired on the 30+ normal controls: prose, JSON, URLs, phones, dates, invoices and money. When it fires, it drops only
  the kept-hash exemption in that one string (a non-exempt hash still comes through unchanged), not the whole result. But it
  is less strict than round 2 (V-2), and no test pins it (M6).

## Mutants (on the new edge logic, `sha256_fields.ts`)
Suite: the 9 m-2 files (`m2_round3`, `d137_registry_scrub`, `hash_helper_edge{,2}`, `hash_scrub_{exempt,resume}`,
`follow_up_hash{,_round1,_round1_edge}`). Baseline: 9 files, 748 passed, 3 todo, exit 0.
"Probes" counts flagged leaks in my probe1 (82 cases × 4 paths) plus probe2.

| Id | Mutation | Suite | Probes | Reading |
|---|---|---|---|---|
| M1 | `head` always `""` | killed (8 failed, exit 1) | 124 leaks | pinned |
| M2 | `tail` always `""` | killed (8 failed, exit 1) | 116 leaks | pinned |
| M3 | head side accepts any start (no `undefined`) | survives (748 pass, exit 0) | same as HEAD | equivalent for cards: what replaces the head is a secret or code mark, and the hash stays whole |
| M4 | tail side accepts any end | survives (exit 0) | same as HEAD | equivalent, as M3 |
| M5 | hex-edge guards removed | survives (exit 0) | same as HEAD | equivalent only because of the second pass (the hash is no longer whole, so it gets the same fallback); M5+M7 together would not be |
| M6 | fallback returns `plain` **unscrubbed** | **survives (exit 0)** | V-2 input then shows the raw `⁴¹¹¹ 1111 1111 1111` card; secrets unredacted | **not pinned**: no test reaches the fail-closed branch |
| M7 | one `scrubAround` pass, not two | survives (exit 0) | same as HEAD | redundant on every input I found; it carries M5 |
| M8 (probe only, candidate fix) | on `undefined`, scrub that piece alone and continue | not run | 0 card leaks; V-2 and the `API_KEY` case are redacted | suggested fallback |

The scratch file was restored after each mutant and checked with `cmp` against the worktree.

## FL-200..FL-204 against the review (check 4)
- FL-200 = F-3 (U+2800, Mc such as U+0903, tatweel U+0640; the console drops U+2800). Accurate, and the path exists
  (`src/cli/owner_console_render.ts`, `BLANK_DRAWING`). One wording nit is copied from the review: it calls that file
  "receptionist-side code", but it is the owner console.
- FL-201 = F-3 (773 unfolded `\p{No}`, with the same ranges and fix). Accurate.
- FL-202 = F-3 (computer tool `CARD_DIGITS`, `browser_tools.ts:20`, `_ · :` pass). Accurate; the line is verified.
- FL-203 = F-4 (ZWJ emoji, VS16, RLM/LRM; display only). Accurate.
- FL-204 = F-5 (campaign spoken yes ABA, `spoken_records.ts` ~280-300; the in-tx hash compare holds). Accurate.
- The round-3 proof line says 270 passed. The count is right (2 + 24 + 3 + 1 + 240). But "the hash stays whole" is not true
  for V-1 hashes (the bytes stay, the value gets marks glued on), and "an edge it cannot place keeps no hash, fail closed"
  overstates it (V-2).

## What I ran (exits)
- `git archive` HEAD and 8b6aeb96 into the scratch dirs, with the node_modules symlink: exit 0.
- `npx tsx probes/find.ts`: finds 11 real SHA-256 values with chosen edges. Exit 0.
- `npx tsx probes/probe1.ts` (82 cases × 4 paths plus 5 resume round trips):
  - HEAD: exit 0, 30 rows flagged (8 oracle false positives, 4 = V-2, 18 = V-1).
  - r2: exit 0, 236 flagged (F-1 leaks everywhere).
- `npx tsx probes/probe2.ts` (secrets, CVV, fallback): exit 0 on HEAD and on r2.
- `N=200000 npx tsx probes/rate.ts`: exit 0 (V-1 rate, control rates). On r2 with N=20000: 0 date hits and 0 phone hits.
- `tools/run.sh baseline` = `lockf -k /tmp/gandalf-targeted.lock npx vitest run --maxWorkers=2 <9 files>`: exit 0.
- `tools/mutant.sh` M1-M7 (same command per mutant): see the table. `tools/pmut.sh` M1-M8 (probe level): exit 0 each.
- Logs: `/private/tmp/claude-501/m2r3v-scratch/tools/*.log` and `p-*.out`.
