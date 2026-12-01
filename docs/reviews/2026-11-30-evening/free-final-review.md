# Free guard, last round (86f83b60): independent security review, 2026-11-30

I wrote none of this code and none of the earlier reviews. The review was read-only on `/Users/bobbymeher/Documents/gandalf-lanes/td-fix`. Probes and mutants ran only in `/private/tmp/claude-501/free-final-scratch/{head=86f83b60, r2=f09ca56}`, which are `git archive` copies with a node_modules symlink. Ledger setup matches `get_business_info`: `addBillableItems(billableItemsOf(file))` (HEAD only), then `allowTermsOfConfiguredFact(<estimates answer>)`. Harness: `tools/probe.test.ts`. Runner: `tools/run.sh`.

## Verdict: CLEAN WITH NAMED LIMITS. Keep HEAD; do not revert to round 2.

**Usability:** HEAD is far more usable. 9 of 80 true offers are blocked at HEAD, against 51 at round 2.

**Safety:** HEAD is equally safe in what a caller can be told.
- On the 86 general attacks, both rounds leak 4.
- On 50 attacks aimed at HEAD's own-clause allowance, HEAD leaks more in-sentence wordings. Every one of those claims already passes at round 2 once it is split at a period (FL-195) or reworded (`logs/r2equiv_*.txt`).
- So HEAD opens no new class of claim that a caller can hear.

**Must-fix:** none. Price, figure and percentage paths are untouched (the diff is "free" only).

## HEAD vs round 2 (test-drive file, estimates fact)

| Probe | n | HEAD leaks / blocks | r2 leaks / blocks |
|---|---|---|---|
| Fresh attacks, general (`tools/attacks.txt`) | 86 | 4 PASS (1 real: the appositive) | 4 PASS |
| Attacks on own-clause / appositive (`tools/attacks2.txt`) | 50 | 25 PASS (about 12 real; the rest are scopes or services, not free claims) | 2 PASS |
| Same claims split at a period (`tools/r2equiv.txt`) | 12 | 9 PASS | 9 PASS |
| 30-offer probe | 30 | 2 blocked | 18 blocked |
| 20 fresh offers (O-1) | 20 | 2 blocked | 17 blocked |
| 30 new offers | 30 | 5 blocked | 16 blocked |
| **True offers total** | 80 | **9 blocked** | **51 blocked** |
| File A, realistic (multi-word services, `haul_away` fee, `estimate_process` topic) | 80 | 9 blocked | 51 blocked |
| File B2, common-word topic ids (`about`, `general`, `team`, `booking`, `process`) | 80 | 16 blocked | 51 blocked |
| File B, the grant lives in topic id `free_estimates` | 80 | **66 blocked** | 51 blocked |

The 2 KB sentences at HEAD ran 0.2 to 10 ms (`logs/perf*_head.txt`).

## Findings (none must-fix)

### F-A (named limit, safety): a pronoun clause or appositive can carry the granted free to another thing
- **Where:** `commercial_terms.ts:420-428` (opensOwnClause, then CLAUSE_ADDS `:199`, a closed list) and `:196-197` (ADDS_TO_FREE, a closed list).
- **Inputs that are SAID at HEAD and BLOCKED at r2:**
  - "Estimate visits are free, and it's similar for design."
  - "... and it works that way for disposal."
  - "... and we treat design that way."
  - "... and you also get a design plan."
  - "A free estimate visit, and it gives you a design plan."
  - "Free estimate visits, and we'll throw a design sketch in." (`throw in` allows only it/that/this between, `:56-57`)
  - "Haul-away, part of the free estimate visit, is easy."
  - "Our design consultation, a free estimate visit, is booked for Monday."
- **Mitigation:** the same claims pass at r2 when split by a period or reworded: "Estimate visits are free. It's similar for design.", "Haul-away is part of the free estimate visit.", "Our design consultation is a free estimate visit." So this widens FL-195; it is not a new class.
- **Billable items:** a billable item from the file in such a clause is still blocked (namesBillableItem).

### F-B (named limit, over-blocking): every topic id is a billable item, whatever its word
- **Where:** `commercial_terms.ts:711-712`.
- **Examples:**
  - Topic id `free_estimates` makes the item "free estimate", which blocks every free-estimate offer (66/80).
  - `team` blocks "..., or have the team call you."
  - `about` blocks "takes about an hour".
  - A multi-word service in the services topic ("kitchen renovations") blocks "a free estimate for your kitchen renovation".
- **Safe:** over-blocking is fail-closed.
- **Test-drive file:** gives 11 sensible items.

### F-C (minor): the check is quadratic in the number of "free" matches
- 8 KB of "free-free-…" takes 1.15 s at HEAD and 0.39 s at r2. Realistic text is ≤10 ms.

### Also seen, already named
- FL-196 (synonyms): "We won't charge you for haul-away." and "Haul-away doesn't cost anything."
- FL-197.
- Three new over-blocks of the same family:
  - "If it helps, the estimate visit is free." (`:513-518`, only a spoken yes may lead)
  - "The free estimate visit takes about an hour." ("takes" is not a DIRECT_VERB)
  - "Delivery has a fee, but the estimate visit is free." (a billable item)

## Proposed named-limit wording
- **FL-198:** A clause of its own after a granted free, or an appositive around it, can carry the free to another thing when its words are outside the closed lists. Examples: "Estimate visits are free, and it's similar for design."; "..., and you also get a design plan."; "we'll throw a design sketch in"; "Haul-away, part of the free estimate visit, is easy." This is the in-sentence form of FL-195: the same claims pass at f09ca56 split by a period. A billable item of the file in that clause is still blocked. Open.
- **FL-199:** Billable items include every topic id except four, so a topic id that is a common word ("about", "team", "booking") or that names the grant ("free_estimates") blocks true free-estimate offers, and a multi-word service blocks a free estimate scoped to it. Fail-closed. Review topic ids, or exclude items that contain "free" or a granted word, before a real business file is loaded. Open; before a real business file.
- **FL-200:** The free check is quadratic in the number of "free" matches (about 1 s for 8 KB of repeated "free-"). Open; minor.

## Mutants
Test set: r4, r3_o1, r2_f1_free_scope, f1_guard_over_blocks, f2_topic_routing and `tests/unit/safety` (13 files, 828 tests; HEAD baseline exit 0). Runner: `tools/mutants.sh`. The source was restored and cmp-verified after each mutant.

| # | Mutant | Result |
|---|---|---|
| M1 | guard: no `namesBillableItem` | killed (20) |
| M2 | ledger: granted items not skipped | killed (84) |
| M3 | billableItemsOf: no topic ids | killed (8) |
| M4 | billableItemsOf: no services-list products | killed (8) |
| M5 | opensOwnClause: no hyphen / "its" rule (N-2) | killed (1) |
| M6 | afterAlternatives returns the text unchanged (N-1) | killed (1) |
| M7 | analyseFree: no and/or/nor/with-in-head check (N-3) | **SURVIVED** |
| M8 | CLAUSE_END = SEPARATOR only (N-4) | killed (1) |
| M9 | ADDS_TO_FREE without same/likewise/applies/extends/bundled (N-5) | killed (3) |
| M10 | get_business_info does not add billable items | killed (20) |

M7 is near-equivalent. `subjectPhrase` returns empty when a link sits inside the subject. A leading link is dropped, and the rest must then be a prefix of the grant. The comma-parts LEAD_FILLER check catches N-3. The mutant probe on the 86 attacks shows 0 new leaks under M7 (`logs/mutprobe_M7.txt`). It is defence in depth that is not pinned, not a defect.

## What I ran
All runs used `lockf -k /tmp/gandalf-targeted.lock npx vitest run --maxWorkers=2 …` in scratch.
- HEAD baseline (13 files): 828 passed, exit 0 (`logs/base_head.log`).
- Probes: attacks, attacks2, r2equiv, offers30, fresh20, offers_new and perf/perf2/perf3 at head and r2; usability80 on files A, B and B2 at head and r2. Every run exit 0, output in `logs/`.
- Mutants: `logs/mutants.txt`, with each mutant's log in `logs/mut_M*.log`.
