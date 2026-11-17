# Security review: the outage path rebuilt (lane D, task 13c with F1; commits `f60202d` tests, `6f02b37` code, on `rebuild/callpath`)

Date: 2026-11-16. Reviewer: an independent agent (opus) that wrote neither the tests nor the code,
working in its own copy with the embedded database and the local PostgreSQL 17 cluster; filed by
the coordinator.

## Verdict, round 1: NOT APPROVED

Most of D-024 now holds, on real PostgreSQL as well as in the embedded database, and the four
gaps of the 2026-11-14 review are mostly closed. Five probes still lose or expose a caller's
words. `git diff f60202d 6f02b37 -- tests` is empty; no test-only branch and no value taken from
a fixture was found.

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| OR-1 | High | After the fallback's bounded close, card digits are kept as the callback phone. The fallback reaches its turn limit on the answer that holds 12 card digits, saves or spools them as the phone; the caller then says the last group, the card is recognised, and the number is withdrawn in memory only. With the database up the phone stays in `contacts`; in spool mode the first attempt keeps the digits in the spool file after the first replay, and with no name taken the second replay saves them | Fix. A withdrawal removes a phone this call already saved; a withdrawn number reaches no store from any attempt; the first replay leaves no line holding the withdrawn digits |
| OR-2 | High | The model's read-back of half a split card is kept: both caller turns are redacted, the assistant line with 8 card digits is not, in `call_turns` or in the spool record, with the database up and across the outage boundary (`split_card_capture.ts:17` returns early in normal mode) | Fix. When a card is found across turns, the assistant lines since the earlier caller turn are masked in every mode and every store, and in the model's history |
| OR-3 | High | An urgent record is stranded for good after a rewrite that crashed between its rename and its tail copy, when the lock cannot be proven dead (a pid now used by a live process, which is always so for a command that runs as pid 1 in a container; another host name; a garbage lock). Every later run skips compaction, the held file is never folded back, and replay never reads it | Fix. Replay reads, read-only, the whole lines held past a held file's offset; the command says why it skipped (holder's host, pid, the lock's age); the runbook explains held files and clearing a stale lock |
| OR-4 | High (whole system) | A failed spool write at the end of a call loses the whole call through HTTP: three tries in about a quarter of a second, a warning, then the session is deleted and late input gets 404. Session-level guarantees hold; the HTTP layer undoes them | Task 15 (EC-8), whose proofs are being written now, with this ruling added: the capture outlives `end()` until a write lands (kept in memory and retried on a schedule by the injected clock, bounded), the failure is logged at error level, and a call whose capture could not be written is never forgotten silently |
| OR-5 | Medium | Replaying a later attempt undoes an erasure: only a missing call row stops a merge, but erasure blanks the turns and keeps the row, so the erased transcript comes back, and `contact:delete` then refuses with "already deleted" | Fix. A merge into an erased or expired call adds no words; the record is marked applied; the erasure guidance stays correct |
| OR-6 | Medium (by reading) | A holder on the same host name but in another pid namespace reads as dead and its live lock is broken | Fix in the safe direction: the lock records a pid-namespace identity where the system provides one; a holder is "provably dead" only when host and namespace both match and the process is gone; anything else is never broken. OR-3's fix makes the extra skips harmless |
| OR-7 | Low | Once the comparison budget is spent, a redacted copy is appended next to the unredacted stored row, silently | Fix: no silent fallback. The stored row is masked by the cheap rule when the budget is spent, and a countable event is logged |
| OR-8 | Low | An identical turn in a resumed session ("yes" to a second question) is folded into the earlier one, so position carries less than it did | Registered in `docs/limitations.md` (consistent with the ruling that a turn is identified by role and text) |
| OR-9 | Low | Operator guidance: an unreadable sidecar blocks every replay with no runbook; corrupt lines are kept for good and make every run exit 1; runbook section 7 item 6 is untrue; the limitations rows still say "open" | Documents pass after the fix round: the runbook and `docs/limitations.md` |
| OR-10 | Info | Two replays sharing one adapter instance could mark content that was never applied (not reachable: each command run has its own adapter); the digest differs between `.000Z` and `Z`; a 100 MB line costs about 1.8 GB; a spool file over about 512 MB cannot be read; 50,000 turns take 55 s; up to five callback tasks per call (bounded) | Registered; the size limits get a row in the runbook |

Mutation survivors (real test gaps): the fold of leftovers switched off; `covers` always true;
the withdrawal keeping the phone; a merge without the simulated-versus-real refusal. Each gets a
test in round 2.

## Earlier findings

R13C-1 (a lock broken by age) closed, residue OR-6. R13C-2 (old format by position) closed,
residue OR-8. R13C-3 (a card split three ways) open as the registered residue O-1, exactly as
pinned. R13C-4 (a failed write at the end) closed in the session, open through HTTP (OR-4).
R13C-5, R13C-6, R13C-7 closed. R13B-1, 2, 3, 6, 7, 8 closed (five concurrent replays on real
PostgreSQL gave one import per record, each turn once, one urgent task, one callback task).
R13B-4 open for the model's read-back (OR-2). R13B-5 open for the bounded close (OR-1). R13B-9
closed in the session, open through HTTP (OR-4). F1 closed (the mutation back to matching on
kind alone is caught).

## Verified and found sound

The 53 frozen tests and 47 PostgreSQL proofs pass. A replay killed mid-transaction rolled back
and the waiting replay imported the record once. The content digest is canonical for key order.
Six variants of a card split at the outage boundary are redacted in every store. Hostile input (a
BOM, a 100 MB line, 200,000-deep nesting, `__proto__`, CRLF, NUL bytes, invalid UTF-8, 100,000
garbage lines): replay finishes, continues past each bad line, and its reasons hold only field
paths. Two processes appending large records at once did not interleave. A provably dead lock on
the same host is broken and its held tail recovered. Simulated and real are refused in both
directions.

## Not provable on one machine

Separate pid namespaces and container host names; file systems without hard links or atomic
rename, network file systems, power loss (no fsync of the directory after a rename); whether a
real model echoes card digits; interleaving of very large appends on Linux.

## The implementer's listed weaknesses, rated by the reviewer

Fix: a reused pid keeping a dead lock "alive" and a held tail invisible until the next rewrite
(OR-3); a shared host name across pid namespaces (OR-6); exact-only `covers` (OR-1); the
comparison budget (OR-7). Accept and register: hard links required (with a start-up check); a
near-duplicate turn when a spoken report's database write fails; mid-call spool write failures
logged and not thrown; a digit word next to a mark masked. Sound: `allow_simulated_row` removed.
