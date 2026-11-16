# Plan errata (append-only)

Errata override the plan text they name.

## 2026-11-12

- E-01: `engines.node` raised from 24 to 26 before any code was written, to use the
  built-in `Temporal` API for timezone math (verified `typeof Temporal === "object"` on
  Node 26.13.0).
- E-02: Biome 2.6 formats Markdown and JSON by default; the linter is restricted to
  `src/`, `tests/`, `scripts/` and root `*.ts` so docs and `package.json` keep their
  own formatting.
- E-03: public tool `get_my_appointments` added (returns only id, time and purpose of
  upcoming appointments tied to the caller's own number); reschedule and cancel need it to
  choose among several appointments. Spec R-08 and R-16 are unchanged.
- E-04: `evaluate_offer` takes the offered price as a decimal string or number in major
  units and converts it to cents by string parsing, so the model never does cent
  arithmetic.
- E-05: T-07, T-08 and T-12 agents reported that they did not observe a RED run before
  implementing (only T-09 did). Their tests exist and pass; the independent verifier
  (T-19) is asked to mutate behaviour to confirm those tests can fail.
- E-06: fixture author (not an implementer of the code under test) parked four failing
  fixtures. Two are defects (negotiation required-terms sentence blocked by our own guard
  because `evaluate_offer` did not expose deposit amounts to the ledger; caller-stated
  amounts could be ratified as prices). Two are gaps. All four are fixed in a repair task
  with the parked fixtures as the failing proof; spec supersessions recorded first.
- E-07: full suite takes about 127 s on this machine under load average 15+ because every
  test file and fixture boots and migrates its own in-process Postgres. A template
  database is added to cut repeated migrations.
- E-08: independent verification returned FAIL (18 of 22 requirements PASS; 21 of 71
  held-out checks FAIL across 9 findings; 32 of 32 mutations caught) and the security
  review found 1 Critical, 3 High, 5 Medium. Remediation runs as two deep-tier tasks on
  disjoint files with the reviewers' held-out tests and proofs of concept as the failing
  proof; spec supersessions recorded first. Re-verification follows.

## 2026-11-15 (recorded after the fact; departures from the K1 plans on 2026-11-13 and 2026-11-14)

These were found in the session logs and are written down here so the plans and the record agree.
Each overrides the plan text it names. Source: `docs/sessions/2026-11-13-k1-build-continued.md`
unless another is named.

- E-09: tasks added to the K1 plans while they ran: 3b and 3c (wave 1; D-019), 8 (the wave 1
  close, D-021) and 13b (wave 2; D-022). Task 3b's brief was written by the coordinator and is
  not in the plan.
- E-10: Task 4 plan defect. The plan says every model-supplied fragment in a read-back passes the
  frozen spoken-claims guard or is refused; that guard treats any bare three-digit number as money,
  so "500 Main Street" would be refused. Ruled instead: fragments are checked against an empty fact
  ledger, and in the fragment check only (not in the frozen guard) a `money` hit that is nothing but
  digits does not block. FOR BOBBY TO CHECK; it is a coordinator decision (log, Task 4, lines
  372-388).
- E-11: the Task 7 writer found six places where the plan's wording did not match the code and
  wrote what the code does (log, Task 7 entry).
- E-12: the plan's file counts for wave 2 were stale; the Task 1 inventory restates them (log,
  Wave 2 Task 1 entry).
- E-13: Task 5 probes the server through the existing database adapter, not its own driver client,
  because the import-boundary rule bans the driver under `src/cli`; the boundary outranks the
  brief's detail (log, Task 5 entry).
- E-14: wave 2 tasks run strictly one after another, not in parallel, because a red test commit
  leaves the tree red until its implementation (log, Wave 2 entries).
