# td-fix round 2: final independent review, 2026-11-30

I wrote none of this code and did not write the earlier review. I reviewed the worktree `/Users/bobbymeher/Documents/gandalf-lanes/td-fix` at f09ca56, and round 2 is `c92f48c..HEAD` (0550ded, 2ef0660, f09ca56). The review was read-only: I made no edits in the worktree, and `git status` is clean. I ran probes and mutants only in `/private/tmp/claude-501/td-fix-final-scratch/{base,p,r1}`, which are `git archive` copies with a node_modules symlink. `r1` is c92f48c, which is the round-1 code.

## Verdict: FIX FIRST, one item (O-1, over-blocking a usability regression). Everything else is a named limit.

On the safety side the result is clean with named limits:
- Every safety finding from the earlier review is closed and pinned, except the partial closure noted in S-1.
- No price, figure or percentage check changed.
- The window-end, fee-id and follow-on changes are correct.

The must-fix item is not a safety hole. Round 2 blocks many ordinary sentences that are true. When it does, the caller hears "I don't have a confirmed figure for that right now, so I'll have the team follow up with you." right after code has said "Estimate visits are free." That is the F-1 symptom Bobby is re-testing.

## Must fix before Bobby re-tests

### O-1 (usability, round-2 regression): a whole-sentence join check and strict tails block natural offers about the granted "free estimate"
- **Where:** `src/domain/safety/commercial_terms.ts:181-192`. Three things cause it:
  - `JOINS_ANOTHER_NOUN` is tested on the whole sentence, so any "and", "or" or "with" counts.
  - `FREE_TAIL` allows only a for/at/on/in/from/by/to scope.
  - `COPULA_TAIL` allows nothing after "free" except "of charge".
- **Effect:** `spoken_claims_guard.ts:354-363` then blocks the sentence and the replacement line is said.
- **How I measured it:** one ledger with the test-drive fact "Estimate visits are free. An estimator comes to the property and measures.", and 30 plausible offers (`logs/probe_offers.txt`). **18 of the 30 are BLOCKED.**
- **Examples that are blocked:**
  - "Would you like to schedule a free estimate visit with us?"
  - "Shall I book a free estimate visit for Monday or Tuesday?"
  - "Would you like to book a free estimate visit or have someone call you back?"
  - "Estimates are free, and we can book one this week."
  - "The estimate visit is free, and it takes about an hour."
  - "Our estimates are free — would you like to schedule one?"
  - "Yes, we do free estimates, want me to book one?"
  - "We offer free, no-obligation estimates."
  - "Would you like to book a free on-site estimate?"
  - "Let's get a free estimate visit booked for you."
  - "A free estimate visit is the best next step."
- **Round 1 versus round 2:** I ran the same probe on round 1 (`logs/probe_out_r1.txt`). 15 sentences that round 1 passed are now blocked, all of them true.
- **Pinned:** no. The round-1 F-1 test still passes only because its single offer has the shape "a free estimate visit?".
- **Suggested fix, cheap and safe:** keep the matching as strict as it is now. When the only violations in a sentence are "free" terms, and something has already been said in this turn (a code-spoken fact or an earlier sentence), drop the sentence silently with an audit entry instead of saying the replacement line. A dropped sentence can never state an unbacked fact, so invariant 2 holds. Invariant 7 holds because the turn is not silent. As an alternative or addition, apply the join test only to the free's own clause, cut at `, ; — -` and before "or/and + pronoun/verb". The 21 pinned MAJOR-1 sentences must stay blocked.

## Named limits (acceptable for the re-test, ranked)

### S-1 (safety, partly closes the earlier MAJOR 2 item 3): leading-word cover grants a compound's modifier (`fact_ledger.ts:113-125`)
`coversFreeSubject` accepts the leading words of a granted phrase. English compounds put the head last, so the modifier alone gets covered. These all PASS, as they also did in round 1:
- "Delivery quotes are free." lets "Delivery is free." and "We offer free delivery." pass.
- "Installation consultations are free." lets "Installation is free." pass.
- "Window measurements are free." lets "Windows are free." pass.
- "Deck stain samples are free." lets "Free deck stain." pass.
- "The estimate package is free." lets "Estimates are free." pass.

Not pinned as a bypass. N5 (any order) and N14 (trailing words) are killed, so prefix-only matching is pinned as designed.

**Why it cannot fire in the re-test:** the test-drive file's only grant is "estimate visit", and "estimate" is the intended cover.

**Must fix before a real client file is loaded.** Fix: cover only the full phrase. Write the test-drive fact as "Estimates are free. Estimate visits are free." (two plain sentences both grant), or allow dropping only a closed list of trailing heads, and never "consultation", "quote" or "sample".

### S-2: a follow-on sentence carries the free across a sentence break (`spoken_claims_guard.ts:380-396`, one sentence at a time)
With the estimates fact granted, these PASS:
- "Estimates are free. So is delivery."
- "Estimates are free. Delivery too."
- "Estimates are free. Same for installation."

The join check sees only the second sentence, which has no "free" in it. This existed in round 1 too, and is not pinned. A possible fix is to treat a sentence opening "So is / Same for / X too / X as well" after a sentence with a granted free as part of the same claim.

### S-3: lexicon gaps that predate round 2 (`commercial_terms.ts:6-61`)
These PASS with no fact at all:
- "There's no fee for delivery."
- "We don't charge for delivery."
- "Delivery costs nothing."
- "Delivery is no-charge." and "no-cost": the hyphen defeats `no\s+charge`. A one-character fix is `[\s-]+`.
- "Delivery is without charge."
- "Delivery is frée." (a homoglyph)
- "A free estimate to replace your deck at our cost." ("at our cost" is not "at cost")

The F-1 scope tail (`FREE_TAIL`, `[^,;:]*`) also carries anything that follows a preposition: "Free estimate in exchange for a review." Not pinned.

### S-4: synonyms are never granted
With the estimates fact looked up, "No, there's no charge for the estimate.", "Estimates are complimentary." and "The estimate is on the house." stay BLOCKED. That is safe, but it is the same usability cost as O-1. The silent-drop fix in O-1 also covers it.

### O-2: over-blocking that predates round 2
- "Yes, it's free." and "That's free." (pronoun subjects) are blocked.
- Any "free estimate" in a call that never looked up the `estimates` topic is blocked. The ledger is granted only by `get_business_info` (`get_business_info.ts:46`).
- Seeding the ledger at call start from every configured topic's plain free facts would be safe, because the data is owner-approved. It would remove the second case.
- Whole-fact NEGATION/CONDITIONAL also means that "Estimates are free. No obligation." grants nothing.

### Unchanged minors from the earlier review
These were outside the scope of round 2:
- The F-5 bracketless "System:" caller text.
- Read-backs are not de-duplicated.
- F-3 says "per order" without tax.

## Earlier findings: closed or not

| Earlier finding | Status | Pinned |
|---|---|---|
| MAJOR 1 coordinated nouns in one sentence | Closed (21 sentences blocked). The cross-sentence form stays open (S-2) | yes, `td_fix_r2_f1_free_scope` |
| MAJOR 2 negated fact | Closed (whole-fact NEGATION) | yes |
| MAJOR 2 conditional fact | Closed (allow-list shape plus whole-fact CONDITIONAL) | yes |
| MAJOR 2 narrower subject | Partly closed: "Small repair estimates" no longer grants "estimate", but a leading modifier still does (S-1) | partly |
| MINOR 1 LEANS_ON_PREVIOUS too broad | Closed (four openers). Nothing needed is dropped: "If you'd like, …", "Otherwise, …" and "If you're in danger, …" are kept | yes |
| MINOR 3 M8 (cap 1) | Closed (N22 killed) | yes |
| MINOR 3 M12 (UTC window) | Closed (N18 killed) | yes |
| MINOR 3 last-day edge | Closed | yes |
| MINOR 4 duplicate fee ids | Closed: refused at load. `testdrive/` and `evals/demo_business/` each have one fee (`delivery`), and `config/business/` has none. 39 config, pricing, safety and testdrive-load files pass | yes |
| MINOR 2 F-5, MINOR 3 read-backs, MINOR 4 tax | Not in round 2, unchanged | n/a |

## Window end (asked_day.ts:21-43)
`askedDayReason` uses the same `addLocalDays` end and the same `<=` test as `generateSlots` (`generate_slots.ts:19-23,46`) and `is_bookable.ts:44`. I ran a sweep (`tests/unit/zz_probe/probe_window.test.ts`, scratch only):
- Zones: Toronto, Kiritimati (+14), Pago Pago (−11), Lord Howe (30-minute DST), Kathmandu (+5:45), St John's and London.
- `now` every 20 minutes across five 7-day spans around the March and November DST changes and spring-forward gaps.
- Both max_days_ahead 1 and 14, with 24-hour and 9–16 grids.
- It compared "reason undefined" with "generateSlots finds a slot that day" for the last day and the day after it.

Result: **423,360 checks, 0 mismatches.**

## Mutants
Test sets:
- **Guard:** td_fix F-1 round 1, `td_fix_r2_f1_free_scope` and `tests/unit/safety`, 579 tests.
- **Fee:** `tests/unit/config` and the testdrive load, 228 tests.
- **Window:** r2 window edges, F-4 slot reasons and F-4 slot loop, 19 tests.
- **Follow-on:** the two F-1 files, 82 tests.

| # | Mutant | Result | Note |
|---|---|---|---|
| N1 | guard `joined = false` | SURVIVED | Equivalent today: `freeSubjects` returns [] on a join, and nothing in src calls `allowTerm` |
| N2 | `with` removed from JOINS | SURVIVED | Redundant: `FREE_TAIL` / `COPULA_TAIL` still block the pinned "with" cases |
| N3 | `FREE_TAIL` accepts anything | SURVIVED | Not pinned. HEAD blocks "You get a free estimate, then delivery." (probe); N3 would pass it |
| N4 | `COPULA_TAIL` accepts anything | SURVIVED | Not pinned. HEAD blocks "Estimates are free, then delivery." and "…, delivery is extra." (probe) |
| N5 | cover in any order (`includes`) | killed | |
| N6 | no `subject.length <= words.length` | SURVIVED | Equivalent (`words[index]` is undefined, so it fails anyway) |
| N7 | no whole-fact NEGATION | SURVIVED | Not pinned for a later sentence. HEAD: "Estimates are free. This is no longer offered." grants nothing (probe). Single-sentence negations already fail the plain shape |
| N8 | no whole-fact CONDITIONAL | SURVIVED | The r2 test's "kills M3" claim no longer holds, because the plain-shape check now refuses those facts by itself. A later-sentence condition is not pinned. HEAD: "Estimates are free. This applies only in the GTA." grants nothing (probe) |
| N9 | fact: no `joinsAnotherNoun(subject)` | SURVIVED | Not pinned. Under N9, "Delivery plus estimates are free." would grant "delivery plu estimate", which covers "free delivery". HEAD blocks it (probe) |
| N10 | no link-inside-subject refusal | SURVIVED | Not pinned. HEAD: "Estimates for decks are free." grants nothing (probe) |
| N11 | fact shape accepts any tail | killed | |
| N12 | an empty subject is covered when any grant exists | killed | |
| N13 | `freeSubjects` without its join check | SURVIVED | Redundant: the guard's own `joined` covers it |
| N14 | trailing words also cover | killed | |
| N15 | duplicate fee id check off | killed | |
| N16 | no last-day check | killed | |
| N17 | last day `<=` changed to `<` | SURVIVED | Boundary not pinned (a slot exactly at the window end is bookable in `generateSlots`). HEAD is consistent (sweep, 0 mismatches) |
| N18 | window end = now + days×24h (DST) | SURVIVED | DST not pinned: the r2 test kills only the UTC-date mutant. HEAD is correct across DST (sweep) |
| N19 | last-day check on `ends_at` | SURVIVED | Not pinned. HEAD is consistent with `generateSlots` (sweep) |
| N20 | follow-on widened (otherwise / if you) | killed | |
| N21 | follow-on narrowed (no "if not") | killed | |
| N22 | identical-call cap 1 | killed | |

None of the survivors is a defect at HEAD: each case it would let through is blocked or correct at HEAD (`logs/probe_gaps.txt`, the window sweep). They are pinning gaps. Named limit: add those probe sentences and one DST clock to the tests when this area is next touched.

## What I ran (all `lockf -k /tmp/gandalf-targeted.lock npx vitest run --maxWorkers=2 …` in scratch)
- All 11 td_fix test files on HEAD: 120 passed, 6 failed, exit 1. All 6 failures are in `td_fix_f7_haggle_owner_required.test.ts`. That is F-7's RED, which is outside this branch's scope (D-145, built in the phone lane). Every other file passed.
- `tests/unit/config`, `tests/unit/pricing`, `tests/unit/safety`, `tests/unit/cli/testdrive_business.test.ts`, `tests/unit/evals/scenarios_and_demo_business.test.ts` and `tests/integration/cli/seed.test.ts`: 39 files and 962 tests passed, exit 0.
- `probe_free.test.ts` (88 sentences) on HEAD and on r1: exit 0. Output is in `logs/probe_out.txt` and `logs/probe_out_r1.txt`.
- `probe_offers.test.ts` (30 offers): exit 0, `logs/probe_offers.txt`.
- `probe_window.test.ts`: exit 0, `logs/window_probe.txt`.
- `tools/mutants.sh` (N1–N21) and N22 by hand: exit 0 (the runner); 9 killed, 13 survived (2 equivalent: N1 and N6; 2 redundant layers: N2 and N13; 9 unpinned behaviours that HEAD gets right: N3, N4, N7–N10, N17–N19). Logs are `logs/mut_*.log`.
- No full `pnpm check`, no live model, and nothing under `~/Documents/gandalf` or any other worktree.
