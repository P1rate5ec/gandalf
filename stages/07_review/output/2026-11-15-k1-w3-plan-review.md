# K1 wave 3 plan (draft): independent plan review

Dated 2026-11-15. Reviewer: an opus agent that wrote none of the plan. Reviewed:
`docs/superpowers/plans/2026-11-15-k1-w3-policy.md` as first written (about 850 lines), against
the index's "Wave 3, policy" paragraph, K-01, K-08 and K-12 of the kernel design, the invariants,
D-014 to D-045, the automation plan and the code at `cd00519`. Read-only: no test or gate was
run. The reviewer could not write files; the coordinator filed this from what it returned.

## Verdict: READY AS A DRAFT, with corrections

The scope table matched the index paragraph clause by clause, and of 70 anchors opened one was
off by one line and none pointed at a missing file. Three High findings had to be fixed before any
test author starts. The plan author applied every correction the same day (one round); the
coordinator spot-checked the result (header, the automation-functions section, the held task, the
questions table, the forbidden files) and did not send it back for a second review, because the
plan stays a DRAFT that must be re-anchored and reviewed again after the four absent branches are
merged, and nothing in it may start before wave 2 closes (D-045).

## Findings and what was done

| id | sev | finding | outcome |
|---|---|---|---|
| H1 | High | Task 2 could not finish green: narrowing `self_service_changes` changes cancel and reschedule at once, but their tests were rewritten only in task 3 | the setting moved into task 3a |
| H2 | High | The inventory search missed snake_case verified marks, so about 15 scenarios that turn red in task 5 were in no rewrite list | search widened; 17 `$not_null` and 6 `$null` scenarios listed with dispositions |
| H3 | High | The default for Q-W3-14 kept writing `leads.is_verified = true` from a public call, shown to the owner as a "verified" badge: a durable mark from a public path, which K-08 forbids | **held for Bobby** as task 4b; working assumption until he rules: a public call never sets it true |
| M1 | Medium | More tests missing from the rewrite lists (tasks 4, 5, 6) | added |
| M2 | Medium | The draft owner task carried no confirmed contact details of the call | body carries the call's confirmed name, phone and email; proof added |
| M3 | Medium | No proof that the stored, replayed tool result is the reduced one, or for a task id from another call | both added |
| M4 | Medium | Tier-1 holds unbounded per call | one hold request per product per call; a numeric limit is left to Bobby (Q-W3-16) |
| M5 | Medium | "Coerced and audited" proven only in the simulator | a shared start-up function with its own test |
| M6 | Medium | The collision table was wrong or incomplete | corrected; "what can start now" is: nothing |
| M7 | Medium | Tasks 5 and 3 too big for one review round | split into 5a, 5b, 5c and 3a, 3b (the author put the tools before the registry, with the reason in the plan) |
| M8 | Medium | Migration 0006: an audit-derived design with no migration exists; the rollback was read, not run; the PostgreSQL proof showed nothing PGlite cannot | coordinator's ruling: keep the column (a permission check reads a column, not audit rows), FOR BOBBY TO CHECK; the rollback is run in a pgtest; the plan says what that proof adds and what it does not |
| M9 | Medium | Removing the number move makes every later call from such a line create a new contact and a duplicate task | pinned by a second-call test; the cost is a question for Bobby (Q-W3-17) |
| L1 | Low | Deleting the reschedule and cancel services would re-scope automation functions 14 and 2 | services kept, unreachable from public tools, with a no-import proof |
| L2 to L9 | Low | Double rewrites, an unstated reading of K-01, D-039 not superseded on paper, a leftover `console.log`, "I've saved your details" spoken when nothing was stored, an unrecorded retention side effect, a spoken name containing "book", wrong counts | all applied |
| I1 | Info | A fixed list of claimed conditions already exists in part (`negotiation.ts`) | noted; two unowned design items assigned to tasks 7 and 8 by the coordinator, FOR BOBBY TO CHECK |
| I2 | Info | A spoofer who says "use my caller ID" makes the victim's number the confirmed one; inside the design's accepted risk | none |

## Checked and found sound

- Coverage: every clause of the index paragraph has a task, a failing proof and a pass command.
- No step lets model output commit without a read-back and the caller's agreement; no owner
  import from public code; no money outside `src/domain/pricing/`; no step edits the guard files
  or `tests/unit/safety/`.
- Tier-3 fixed line: no disclosure (same line whether or not a record exists); floods bounded by
  the per-call dedupe and the daily call caps.
- Automation functions: the section matches the automation plan line by line. Function 17: types
  in wave 3, live in K2. Functions 19 and 10 (screen): built. No other of the 30 is assigned to
  wave 3; none dropped or merged.
- Risk classes correct under D-032 and D-045.

## Questions only Bobby or the client can answer (class c)

Q-W3-1 the appointment types (none configured until the client says); Q-W3-14 the `is_verified`
badge (HELD); Q-W3-16 a per-call hold limit as a number; Q-W3-17 the cost of never moving a
number; Q-W3-19 an `act` booking under a spoofed caller ID adds an appointment, where the design's
accepted risk names only a request.

## Not checked

The four absent branches; whether the generated migration SQL equals the plan's statements; the
retention window of stored proposals; whether the harness can swap configuration between a
proposal and its commit; whether the RED commits break type-checking. After the correction round:
the corrected plan was not reviewed again by an independent reader.
