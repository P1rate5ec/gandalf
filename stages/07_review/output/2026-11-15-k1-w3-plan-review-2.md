# K1 wave 3 draft plan: second independent review

Dated 2026-11-15. Reviewer: an opus agent that wrote none of the plan and did not make the first
review. Reviewed: `docs/superpowers/plans/2026-11-15-k1-w3-policy.md` as corrected after the first
review (`2026-11-15-k1-w3-plan-review.md`), 1,064 lines, at `fb56bf1` on `k1/kernel`. The reviewer
was read-only and could not write files; the coordinator filed this report from what it returned.

**What kind of evidence this is.** Every claim that a test turns red or stays green was traced
from the code, not observed: no gate, scenario or database proof was run. The four unmerged task
branches were absent, so anchors they will move could not be checked against their final place.

## Verdict

**READY AS A DRAFT WITH CORRECTIONS.** One High (N1), one Medium (N2), and one finding of the
first review only partly fixed (H3). Everything else is Low or Info. The plan stays a draft: not
approved by Bobby, and nothing in it may start before wave 2 closes.

## The first review's findings, checked again

| id | fixed | evidence (plan lines at review time) |
|---|---|---|
| H1 | yes | 255, 309-312, 346, 364. Task 3a turns red only `booking.test.ts` and `business.test.ts:38`, both in its lists |
| H2 | yes | 653-664. A snake_case search of the fixtures gives 17 files with `$not_null` and 6 with `$null`, all listed |
| H3 | **partly** | Held correctly (481-503, Q-W3-14). But line 487 states as a working assumption that a public call never sets `leads.is_verified` true, while 501-503 admit the code still does for a lead linked to a caller-ID-matched contact that carries marks (`refreshCallLinks`, `intake.ts:214-226`, called at `contacts.ts:380`). The stated assumption is not what gets built. Also see N1 |
| M1 | yes | 475-477, 676-687; all 69 hits of the fifth search are named |
| M2 | yes | 767-771, 780 |
| M3 | yes | 399, 401 |
| M4 | yes | 706-710, Q-W3-16 |
| M5 | yes | 257-261, 272-275, 293-294; the `pnpm chat` start path is not covered (N9) |
| M6 | yes | 921-961 |
| M7 | yes | 202-207, 304-409, 507-687; the split introduced N2 and N3 |
| M8 | yes | 189-194, 546-573, Q-W3-13 |
| M9 | yes | 624, Q-W3-17 |
| L1 to L9 | yes | L2 as scoped (some files are still rewritten by more than one task, which is inherent); L9's counts re-run: 20, 14, 25, 42 and 69 |
| I1 | yes | 58, 832, Q-W3-11; see N8 |
| I2 | none needed | |

About 60 line anchors were checked; all point at what the plan says apart from those below.

**The 30 automation functions.** Checked line by line against
`docs/superpowers/plans/2026-11-14-automation-functions-plan.md`: the order-of-work table gives K1
functions 19, 17 and 10; the plan's section quotes the rows correctly; nothing is dropped or
merged.

## New findings, with the coordinator's rulings

| id | sev | finding | ruling |
|---|---|---|---|
| N1 | High | Task 5c cannot finish green without the held task 4b. Rule 1 of 5c stops every public write of a mark; `refreshCallLinks` then recomputes `leads.is_verified` as false for a new contact; `tests/e2e/fixtures/happy_construction_lead.yaml:70` and `tests/integration/services/contacts_intake.test.ts:328-343` turn red, and the plan gave them to 4b | Both move into 5c's rewrite list ("a new contact's lead is not verified", forced by rule 1, which is K-08 itself). 4b is restated as only what is left for Bobby: a lead linked to a caller-ID-matched contact that already carries marks, and the badge |
| H3 | (carried) | The working assumption at line 487 does not match what is built | The text says what is built: after wave 3 a caller presenting a known number still gets a lead shown as verified. It is the open part of Q-W3-14, tied to Q-W3-19, and task 9 records it in `docs/limitations.md` as a known gap |
| N2 | Medium | Tier-3 calls with the old arguments are green after 3a and red after 3b, and 3b names none of them (`public_scope.test.ts:318-332` and `267-309`, `other_customers_appointment.yaml:40-51`, `stated_phone_of_another_customer.yaml:48-49`, `identity_and_arguments.test.ts:111-118`) | Added to 3b's rewrite list with the malformed-argument outcome; 3a says which assertions change again in 3b |
| N3 | Low | 3b's anchors in `tests/integration/tools/registry.test.ts` miss a second `COMMITTABLE_TIERS` assertion (:178) and two tier-3 rows of the shape table (192-201) | Ranges named |
| N4 | Low | The tier-3 fixed lines promise contact even when the call has no caller ID and no details confirmed on the call | In that one case the line promises nothing and asks for a number to call back on; the owner task is still created. Coordinator's ruling, FOR BOBBY TO CHECK |
| N5 | Low | Task 5a's move list is incomplete (helpers `findOtherByEmail`, `providedFields`, `findByPhone`; types `WriteOptions`, `PhonePlan`, `DuplicateMatch`), so "textually identical" cannot hold and a two-way import would appear | Helpers listed with which move and which gain `export`; one import direction; the diff check allows import lines and `export` keywords |
| N6 | Low | Three anchors the branches will plainly move carry no re-anchor mark in their task (5a files, 5b rollback step 3, task 4 step 1) | Marked |
| N7 | Low | The rollback order is unstated: 5c reads the new column, so reverting 5b alone after 5c breaks the build | "Revert 5c before 5b" stated. The migration is additive; contact rows are blanked, never deleted, so the new foreign key cannot block a purge; nothing else in the plan is irreversible |
| N8 | Low | S16: the "shown to the owner as unverified" half of design 5.5 is already known to be missing (`docs/limitations.md` L-07; `negotiation.ts:280`) | Not built in wave 3; recorded now as a known gap in task 9 and among the items for Bobby |
| N9 | Low | The coercion audit misses the `pnpm chat` start path (`src/cli/chat.ts:285`) | Chat uses the same start-up function, unless the code shows that is not cheap; then the gap is recorded |
| N10 | Low | With scheduling on and no appointment types configured, slots are offered that cannot be booked | `find_appointment_slots` is unavailable when no types exist (fail closed) |
| N11 | Low | Bookkeeping: Q-W3-11's class is none of (a)/(b)/(c); line 39 disagrees with the classes of Q-W3-2, 3 and 4 | Corrected |
| N12 | Info | The stricter-of-two booking decision sits in the tool, while the design (line 363) puts the tier and setting check in the registry and nowhere else | The registry-side function takes the proposed mode and returns the result |
| N13 | Info | Q-W3-4 (no preferred new time recorded) adds to the owner's workload; Q-W3-6 has no effect while negotiation is off | Q-W3-4 marked FOR BOBBY TO CHECK; Q-W3-6 flagged for the K2 negotiation decision |
| N14 | Low | Test cases deleted from security and personal-data tests get no review of their reasons | Every three-role reviewer step checks that each deleted case is justified by a named supersession |

## The reviewer's answers to the set questions

- **Can each task finish green in the order given?** Traced against `registry.ts:41-44` and
  `102-121`: yes for 3a then 3b, apart from N2 and N3. No owner-scope tools exist, so the
  reduction touches only the three public tier-3 tools.
- **Fixtures the plan would break without naming them:** none found, searching camelCase,
  snake_case, quoted tool names and outcome codes. The one unassigned break was
  `happy_construction_lead.yaml:70` (N1).
- **Does anything depend on the held task 4b?** Task 5c did (N1). Nothing else.
- **Risk groups:** tasks 2, 3a, 3b, 4, 5a, 5b, 5c, 6, 7 and 8 all use three roles; 4b will when
  it starts. N14 is the only process gap.
- **Migration 0006:** additive; rollback run on PostgreSQL 17 in a database proof; order added (N7).
- **Invariants:** no task breaks one. No task edits `spoken_claims_guard.ts`, `price_context.ts`
  or `tests/unit/safety/`. The tier-1 hold has no read-back, which the design's tier table
  allows; the plan exempts invariant 3 until wave 6.
- **Questions only Bobby or the client can answer:** Q-W3-1, 14, 16, 17 and 19 are the right set
  (16 could be the coordinator's); see N13 for two that lean towards him.

## Not checked

- Any gate, scenario or database proof (all red and green claims are traced).
- The four unmerged branches.
- Whether the harness can swap configuration between a proposal and its commit (task 7).
- Drizzle's applied-migrations key column; whether the generated SQL equals the plan's two
  statements; whether the rollback test's "0005 schema matches" can be checked.
- Whether the RED commits pass type-checking; whether the merged import-boundary check accepts
  the new service files.
- Whether the four "dollars" negotiation fixtures stay green (inferred that they do).
- Whether the new spoken lines interact with the spoken-claims guard.
- How the inspection view shows `purpose` (S15).

## The correction round, verified by the same reviewer

The author applied N1 to N14 and H3 in one round (the plan grew to about 1,179 lines). The
reviewer then checked the plan as it stood, against the code at `3efd65b`, again read-only and
without running a gate.

**Verdict after the round: READY AS A DRAFT.** N1 to N14 and H3 are each closed; no High or Medium
is left.

- N1: task 5c can finish green without task 4b. Of the six `is_verified` / `isVerified` hits in
  `tests/`, the two that would turn red are now in 5c's list; the other four are a title and
  three assertions that are already `false`.
- N2: 3b's rewrite list and outcomes are right.
- New design the round introduced, each checked for a boundary or ordering defect and found
  sound: the `tier3Line` helper (tools may import services; no cycle; no owner code), the
  three-module split of `contacts.ts` (no two-way import; today's boundary check accepts it), the
  shared `prepareServices`, `find_appointment_slots` unavailable with no types (every affected
  file is in task 7's list), and `appointmentBookingMode` taking the proposed mode.
- Two anchor disputes: the reviewer was right about `registry.test.ts` (the coordinator checked
  the file: 178, 171-179, 192-201, 181-212); the author was right about `providedFields`
  (`contacts.ts:404` and `:461`).

Three new Low findings, with the coordinator's rulings:

| id | finding | ruling |
|---|---|---|
| NN1 | A fixture's task count was ambiguous, and the shared fallback task's body is overwritten on each update, so the owner would see only the last tool asked for | The owner must not lose a request: the fallback task's title carries the tool name, so each tool asked for on a call gets its own task; exact counts stated per fixture |
| NN2 | `tests/integration/tools/public_tools.test.ts:292-309` could turn red in 3b without being listed | The `{}` rewrite in 3a is mandatory for that file, and 3b names it |
| NN3 | The known-gap statement (H3) rested on behaviour the plan did not pin, and its trigger was stated too widely: the call must save details; presenting the number alone links nothing | Trigger text corrected; 5c gains one case that pins the gap as it is, labelled as a known gap that Q-W3-14 will settle |

The author applied these in a last small round, which was not reviewed again.

## After this review

The plan stays a draft. It must be re-anchored and reviewed again after the four task branches
are merged, whatever this review says.
