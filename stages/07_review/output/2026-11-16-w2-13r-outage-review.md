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

## Security re-review of round 2 and of the end of a call (commits `6c023cb`, `d03d8bf`): NOT APPROVED on one finding

The reviewer's own words: not approved because of ER-2, rated High only because any reproducible
loss of a caller's words is at least High here; with ER-2 and ER-3 fixed it would be approved
with fixes. The end of a call (task 15) has no High finding: on real PostgreSQL no proposal was
left pending for good and nothing committed after the end (150 races of `propose` against the
end; 120 races of a confirmation against the end; the start-up pass, the idle sweep and the end
together 60 times, exactly one task and one expiry each time), and nothing was spoken after
`/end` by any route probed. `git diff 7c814b5 6c023cb -- tests` is empty; no production branch
exists only for a test; the test edits are genuinely superseded by D-024 and D-027.

Round 1 findings: OR-1, OR-2, OR-3, OR-5 (words and details), OR-6 (by reading), OR-7 CLOSED;
OR-4 closed within its ruling with residuals ER-1, ER-5, ER-6; OR-8 and OR-10 registered; OR-9
(documents) still to do at the merge. The four surviving mutations are now caught.

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| ER-2 | High by rule | Once the comparison budget is spent, every unmatched stored row of that role has every run of four or more digits masked ("my number is 416 555 0101", "1234 Maple Street", "2500 dollars", "1998" all become "[card number removed]"), and the removed runs are passed to the phone withdrawal, which deletes an unverified-looking raw phone even when it was confirmed. Reached with 102 stored caller rows and a second session's record of 200 redacted turns | Fix by outcome: after the budget is spent, ordinary numbers in other rows are intact; a confirmed number or a caller ID is never withdrawn; a number is withdrawn only when its digits were proven part of a card; the half card is still redacted (OR-7 stays closed). Suggested design, the implementer's to choose: match candidates by a skeleton of the text with digit runs and redaction marks replaced by one token, so the exact check runs only on turns that can match and the budget is not reached in practice |
| ER-1 | Medium | `/end` and the keeper of ended calls wait without limit on spool input and output: an append that never settles leaves `end()` unresolved, blocks every other call's capture retry, the pass that closes orphaned actions, and shutdown | Fix: every append and retry is bounded (by an injected timer, so tests need no real time); a stuck entry blocks no other entry and not the orphan pass; shutdown is bounded |
| ER-3 | Medium | A contact erased on request still gets an open "follow up with the caller" task: erasure blanks pending-action payloads but leaves them `proposed`, and replay, the start-up pass and the idle sweep then close them with a task | Fix: erasure closes the call's proposed actions; no task is ever raised on an erased call |
| ER-4 | Low | The "did not run ..." task fires for tools that need no follow-up (`end_call`, a read-only lookup) | Fix: only tools that write count |
| ER-5 | Low | Under a flood (more than 500 calls ended inside one minute) late input is refused inside the grace period and a capture is given up with no last try | Fix the last try; the capacity itself is registered (far beyond this business's call volume) |
| ER-6 | Low | A capture is retried only through the spool: with the database back after a minute and the spool still down, it is abandoned at 30 minutes with nothing stored | Fix: each retry tries the database first when it is back |
| ER-7 | Low | No "ended" check before a confirmation commit: a "yes" whose lock wins can commit after `/end` arrived (the stored record stays consistent either way) | Fix as D-027 reads: nothing is executed after the end; the agreed action becomes unfinished business with its owner task |
| ER-8 | Info | A later spool attempt supersedes an earlier one without comparing content (a hand-made attempt 2 with no turns removed attempt 1's turns); reachable only by tampering or a counter bug | Fix as hardening: a later attempt supersedes an earlier one only if it holds the earlier's turns, allowing for redaction |
| ER-9 | Info | A held file whose offset lies inside a line is reported as a corrupt line on every replay while it stays | Registered, with the runbook step for held files |

Also registered: two machines with one host name sharing a spool directory over a network file
system both report the root pid namespace, so a live lock could be broken across machines (a
boot identity would separate them; not provable on one machine). The spool directory must be on
a local disk: runbook.

Test gaps to close (surviving mutations): the guards that keep a caller-ID or confirmed phone
from being withdrawn; the "did not run" task in spool mode; the keeper dropping a capture before
an idle entry; grace clean-up; the end's second settle pass (needs a race on real PostgreSQL);
the two "ended" checks in the dialogue loop, each of which covers for the other.

The implementer's weaknesses, rated: a held file keeping withdrawn digits until a fold: accept
and register with a runbook step; an erased call still ended by replay: fine, the task is ER-3;
a late input failing with a non-outage error answering 500: accept and register (add the call id
to the log line); a capture given up at capacity with no last try: fix (ER-5); the review task
retired only at the end of the call: accept and register.

Round 3 (three roles): the two test authors pin the table above, the implementer follows, and
the reviewer checks ER-2 and ER-3 and whatever the round changed. The lane is first brought up to
date with the kernel branch (two files conflict and are resolved by an agent that writes no
other code).

## Final scoped security check of round 3 (commit `7848081`, on the kernel branch with every other lane merged): NOT APPROVED on one new finding

ER-1 to ER-8 are CLOSED (ER-9 registered): `end()` resolves after one bound with an append that
never settles, and nothing else is blocked; with the budget spent the phone number and the
address in other rows are intact; an erased call gets no task; the last try before a capture is
given up runs; a capture is stored through the database when it is back first; on real PostgreSQL
300 races of a confirmation against the end gave no commit after the check saw the end and
nothing pending; an emptier later attempt no longer supersedes an earlier one. The merge of the
two lanes is correct by reading, and a capped call with both stores down, its alert in flight,
ended, took late input and closed within the alert's bound. `git diff f44b924 7848081 -- tests`
is empty.

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| FR-1 | High | On a call that resumes in a second session, replay matches the second session's turns against the first session's stored rows by "one is a redaction of the other". A stored "it's 416 555 0101" was rewritten to "it's [card number removed]" and the phone withdrawn because the second session spooled a turn of the same shape; and a real phone turn of the second session was dropped against an already redacted row of the first, with the number just captured withdrawn | See "Ruling: turns carry their stored identity" below |
| FR-2 | Medium | Rows with the same skeleton can be used to spend the comparison budget on purpose and leave a half card unredacted (needs FR-1's cross-session matching) | Closed by the same ruling: no budget is left to spend |
| FR-3 | Medium | A confirmed raw number is withdrawn if a later unverified save names the phone again (the check looks only at the latest save); happens on a resumed call | Fix: a number that was ever confirmed for that contact is never withdrawn |
| FR-4 | Low | An attempt whose assistant turn a spoken report shortened no longer supersedes the earlier attempt, so the full, never-spoken assistant text is stored as an extra row | Registered |
| FR-5 | Low | A redaction pair gets different skeletons when a digit word touches a non-ASCII letter; `111one` is not redacted at all (older than this round) | The skeleton goes away with the ruling; the redaction gap is registered with O-1 |

Test gaps (surviving mutations, the code is correct): the 10 s ceiling; the guard on an append
that lands after its bound; a card spoken in digit words across a replay; the superseding rule's
cap and exact match; the blanked read-back check for an erased call; the order "database before
spool" in the keeper; the keeper skipping an entry whose try is still running.

The implementer's weaknesses, rated by the reviewer, all "register": a confirmed number is never
withdrawn (reachable only by reading 12 card digits when asked for a phone number and confirming
the read-back; digits already recognised as a card are never offered for confirmation); one hung
write blocks every call's spool writes (nothing hangs; the operator sees a warning and an error
per call; a crash during the hang loses captures held in memory); late input on an erased live
call still appends turns in database mode; bounded work is not cancelled; the keeper is briefly
over capacity.

### Ruling: turns carry their stored identity (coordinator, 2026-11-17)

This is the fourth review of the outage path, and three of the four found a defect in the same
place: replay inferring from text alone which stored row a spooled turn corresponds to (by
position in the first attempt on the other computer; by "one is a redaction of the other" with a
budget, then with a cheap rule, then with a skeleton here). The inference is the defect. It is
removed:

1. A turn that the session knows is stored (it wrote the row before the outage, or loaded it
   when the call resumed) carries that row's identity in the session and in the spool record.
2. At replay a turn with an identity is applied to exactly that row and no other: if the record's
   text is a card redaction of the stored text, that row is rewritten; otherwise it is left. Its
   masked digits are the only digits that may withdraw a number, and only an unconfirmed one.
3. A turn with no identity is new to the database: it is stored unless an identical turn (same
   role, same text) of the same call is already there, exactly as today's first pass.
4. Nothing else is matched. The redaction-pair pass over other rows, the comparison budget, the
   cheap rule and the skeleton all go. A record in an older format has no identities and gets
   rule 3 only (no deployment has ever written one).
5. What this cannot do, registered: a card split between two sessions of one call when the second
   session started with the database down cannot be recognised, because neither session ever
   holds both halves (the same family as the three-way split O-1).

Consequences for frozen proofs, to be made by their author: OP-17 and OP-20 are built on hand-made
records without identities and on the budget; they are rewritten for the identity rule (the
budget cases disappear; the outcomes stay: ordinary numbers intact, a confirmed number never
withdrawn, the half card redacted when the session knew the row). FR-1's two reproductions and
FR-3 become proofs. Round 4 follows, then a last check limited to FR-1 to FR-3 and the rule above.

### The ruling sharpened by the test author's findings (coordinator, 2026-11-17)

Writing the round 4 proofs, the test author found two things. First, no session loads stored
turns when a call resumes, so the ruling's "or loaded it when the call resumed" never happens and
a card split between two sessions is a known limit whether or not the database was up. Second,
"an identity only for turns the session knows are stored" leaves two gaps in which the session
never learns the row: a replay run in the middle of a call (attempt 1 imported before attempt 2
redacts), and a turn whose commit succeeded while its reply was lost.

Ruling: every turn gets its id when the session creates it, from the id port; the live write uses
that id as the row's id; the spool record carries it for every turn. At replay an id that is a
row of this call is that row (rewritten only if the record's text is a card redaction of the
stored text; never duplicated); an id not in the database is inserted with that id; an id that
belongs to another call or is malformed is not trusted and the turn is treated as having none. A
turn with no id (an older format) is stored unless an identical turn of the call exists. Both
gaps close, and for new-format records two identical turns ("yes" twice) are no longer folded
into one.
