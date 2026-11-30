# Status and limitations

**2026-11-24, the finishing lanes (tested in simulation only).** Turns, carrier, website, office, resale, owner side, the owner agent, two fix lanes and a test fix-up were built and merged on `lane/f-final`; their open and unproven items are the rows FL-1 to FL-81 in the last section. Older rows that are now false carry a dated "Superseded 2026-11-24" note.

**2026-11-24, resale desk (tested in simulation only).** Nothing is posted, sent or bought; the photo
describer has met only a local fake; photo metadata is not stripped; lapsed holds are given back when the
desk is used, not by a timer. Proof and the full list: `docs/sessions/2026-11-24-lane-resale.md`.

**2026-11-24, receptionist coverage (tested in simulation only).** The text channel has no provider
and forgets a STOP when the number is erased; owner alerts are queued, not sent. Proof:
`npx vitest run tests/integration/http/text_channel_http.test.ts
tests/integration/services/emergency_owner_alert.test.ts
tests/integration/cli/negotiation_policy_cli.test.ts`. See `docs/sessions/2026-11-24-receptionist-coverage.md`.

Dated 2026-11-12, end of the first build session; the section "Wave 1 of the K1 kernel
(2026-11-13)", the section "2026-11-13, wave 2 (the confirmation protocol)" and the amended
open-findings table were added on 2026-11-13 and describe branch `k1/kernel`. `main` was
fast-forwarded to the wave 2 code (`df69d1f` is an ancestor of `main`) and both branches were
pushed to a private GitHub remote on Bobby's instruction (session log); nothing is deployed. Nothing is listed as working without
the command that proves it. Layers: **implemented**, **tested in simulation**, **working
in staging** (a real call on a test number), **verified in production**. Nothing has
reached the last two layers.

**2026-11-15: two computers, one branch.** Two computers worked on `k1/kernel` separately. Their
lines were merged on 2026-11-15 at `177390c` (a merge commit; local only, not pushed: `origin/k1/kernel`
is at `10940bd`, `main` at `35252fc`). Everything below dated 2026-11-13 was written on the first
computer; the 2026-11-14 reviews, decisions D-022 to D-031 and the code of the tasks
`timing` and `r2-money-leads` came from the second. This document describes the code that is on
this branch. A ruling whose code is not here is written as "ruled (D-0xx), not yet on this branch":
the second computer's task branches for task 13c (outage path), `r1-model-edge`, `r3` and task 15 were
never pushed. **Wave 2 is not closed** (D-022): it closes only after tasks 13c and 15 are
implemented, reviewed and gate-green. Task 13b was **not approved** on re-review
(`stages/07_review/output/2026-11-14-w2-t13b-rereview.md`); where an older entry below says it was
approved, that was the first computer's reading and is superseded. The first computer's decisions
are numbered D-032 to D-043 since the merge (`knowledge/decisions.md`). No CI has ever run a step (the workflow file, D-046, was pushed on 2026-11-15 (run 43804262695), and GitHub started none of its four jobs: the account's Actions billing refused them ("recent account payments have failed or your spending limit needs to be increased"). No step has ever executed on GitHub). Nothing has
met a real model or a real call.

**2026-11-17 update to the two paragraphs above.** Under D-053 the model edge, the database edge,
the import-boundary check and the call caps were rebuilt on this computer, reviewed and merged into
`k1/kernel` (section "2026-11-17: the stranded wave 2 work rebuilt on this computer"). *Later on
2026-11-17:* the call path (task 13c, the outage path, with F1, and task 15, the end of a call) was
rebuilt, reviewed five times and merged into `k1/kernel` as `b8ac220` (section "2026-11-17: the
call path rebuilt (task 13c with F1, task 15)"). It was approved with fixes, one High is open
(HR-1, not on the outage path), and **wave 2 is still not called closed**. The four `task/*` branches on the other computer (`task/outage`, `task/model_edge`, `task/hanging`,
`task/caps_boundaries`) were still not on the remote on 2026-11-16 (`git ls-remote --heads origin`).
Where a sentence above says a branch "was never pushed", that was true when written and stays true
of those branches; their work is not what is merged here.

**2026-11-18 update to the paragraphs above.** Wave 2 is called closed on 2026-11-18 (D-070), at the
simulation layer only (section "2026-11-18: wave 2 closed ..."): HR-1 is closed and merged, and every
other finding of the wave is closed, pinned or registered. The sentences above that say wave 2 "is not
closed" or "is still not called closed" were true when written and are kept. Nothing has met a real
model, a real call, hosted CI or a deployed database.

## Archived sections

Older dated sections live verbatim in docs/archive/limitations-archive.md (moved by `pnpm docs:archive`).

- Verdict at `e125ddd` (2026-11-12, end of the first build session)
- Wave 1 of the K1 kernel (2026-11-13): implemented, reviewed, gate-green in simulation
- 2026-11-13, wave 2 (the confirmation protocol)
- 2026-11-15: money, lead and test changes merged from the second computer
- 2026-11-17: the stranded wave 2 work rebuilt on this computer (model edge, database edge, import-boundary check, call caps)
- 2026-11-17: the call path rebuilt (task 13c with F1, task 15)
- Findings from the 2026-11-14 reviews: what is open on this branch (2026-11-15)

Still open in the archive: CORE-8, CORE-11, HYG-1, HYG-10, SEC-4, SEC-5, SEC-6, SEC-7, SEC-9

## 2026-11-18: wave 2 closed (the line-owner move and four Lows, the model edge's sweep, the brain's spool lock)

Written 2026-11-18 on `k1/kernel`. Three lanes were built test first on local branches, reviewed by
agents that wrote none of their code, and merged into `k1/kernel` in this order (decided by
readiness, D-069): sweep A (`rebuild/sweep-a`, the model edge's sweep) as `840e3ce`, sweep B
(`rebuild/sweep-b`, the brain's start-up lock, the alert pins and the checker's file split) as
`ae24be2`, and the HR lane (`rebuild/hr1`, the line-owner move and four Lows) as `0590587`. Each lane
was brought up to date with the earlier ones and gated whole before its merge. Records: the session
log `docs/sessions/2026-11-16-rebuild-stranded-wave2.md` (from "Continued in a new session"), the
reviews `stages/07_review/output/2026-11-17-w2-hr1-review.md`, `2026-11-17-w2-hr1-round1-check.md`,
`2026-11-17-sweep-a-review.md`, `2026-11-17-sweep-a-round1-check.md`, `2026-11-17-sweep-b-review.md`,
`2026-11-17-sweep-b-round1-check.md` and `2026-11-18-sweep-b-round2-check.md`, the proofs under
`stages/04_failing_proof/output/` and the implementation records under `stages/05_implement/output/`
with the same dates, decisions D-064 to D-070.

**Layer: implemented and tested in simulation on this computer only** (a scripted model, the embedded
database, and a local PostgreSQL 17 test server). **Never a real model, never a real call, never hosted
CI, never a deployed database, and nothing was run on Linux or in a container**: the lock's Linux start
marker and pid-namespace proof are unit-tested with injected readers only. **Wave 2 is called closed
(D-070)** because HR-1, the High it was held open for (D-062), is closed and every other finding of
the wave is closed, pinned or registered below. That is a statement about the review record, not about
a real call: nothing here is fit for a real caller yet.

The gates, each run by the coordinator alone (the order per lane was review, fix round, whole gate
alone, merge; D-069):

| Tree | Result | Source |
|---|---|---|
| Sweep A at `eaa3d0b` | 427 files, 7,481 tests passed, 1 skipped; 65 fixtures; boundaries ok; 19 files and 90 PostgreSQL proofs | the coordinator's run (not a recorded line) |
| Sweep B at `849ea05` | 445 files, 7,584 tests passed, 1 skipped; 65 fixtures; boundaries ok; 20 files and 91 PostgreSQL proofs | the coordinator's run (not a recorded line) |
| HR lane at `0bea45a` | 459 files, 7,755 tests passed, 1 skipped; 65 fixtures; boundaries ok; 26 files and 111 PostgreSQL proofs | the coordinator's run (not a recorded line) |
| Recorded line for `840e3ce` (sweep A merged), passed | `pnpm check`: 427 test files, 7,481 passed and 1 skipped (7,482 in all); `pnpm sim:all`: 65 fixtures passed, 0 failed; secret scan: 339 commits, 0 leaks; audit: `--prod` 0 vulnerabilities, `--audit-level high` a count of 1 as recorded; `pnpm test:pg`: 19 files, 90 proofs | `docs/status/gate_runs.jsonl`, 2026-11-18 |
| **Recorded line for `0590587` (the final merged tree), passed** | `pnpm check`: 459 test files, 7,755 passed and 1 skipped (7,756 in all); `pnpm sim:all`: 65 fixtures passed, 0 failed; secret scan: 348 commits, 0 leaks; audit: `--prod` 0 vulnerabilities, `--audit-level high` a count of 1 as recorded; `pnpm test:pg`: 26 files, 111 proofs | `docs/status/gate_runs.jsonl`, 2026-11-18 |

Sweep B's merge `ae24be2` has no recorded line of its own (the file has lines for `840e3ce` and
`0590587` after the call path's `051762b`). The recorded lines were written by `pnpm ci:local
--record`, not by hand. This is a local stand-in; it is not a hosted CI run.

### The HR lane (decisions D-064, D-065; merge `0590587`)

**Rules now in force.**
- **The line-owner move (`src/services/contacts.ts`).** When a call from line N saves N for contact B
  while contact A holds N, A keeps every confirmed number it held. Case 1 (A has no raw number) and
  case 4 (A's raw number differs and is unconfirmed, N confirmed): A's raw number becomes N, with N's
  confirmation time. Case 2 (A's raw number is N as the same text): the raw number stays, its marker
  is its own or N's. Case 3 (N unconfirmed on A): A keeps its raw number. Case 5 (A holds two
  confirmed numbers): the move does not happen; B keeps its own confirmed raw number and N stays on
  the call row only, for a confirmed and an unverified save alike. Two saves at once must both
  succeed.
- **The locks, in this order:** the call row; an advisory lock on a hash of the number (no digits
  reach `pg_locks`); the call's own contact row; the number's other holder's row; then plain writes.
  The card-digit withdrawal also reads its contact under a row lock.
- **Replay order.** An earlier attempt's capture is never applied after a later attempt of the same
  session; the attempt number (capped at 999,999) is written on the import and merge audit rows.
- **The withdrawn sentence.** "A phone number was given and then withdrawn because it matched payment
  card digits; see the call's transcript." goes once on each open or in-progress callback task of the
  call, only for a number that was captured and then withdrawn (never for a candidate only read back),
  in spool mode and with the database up. The spool record's optional `phone_withdrawn` carries it.
- **Digit words** are read from the parser's own list only, and no read-back is offered for a
  candidate that is not digits. A fallback name is cut before a decimal digit of any script or two or
  more consecutive digit words.
- **The need line** hides digit sequences of seven or more digits joined across spaces, the ruled
  punctuation and the word "and", on the first 8,192 characters of the summary (card redaction
  first).
- **The start-up refusal for a database behind the code** names what is missing: up to 10 names,
  sorted, then "and N more".

**Closed on 2026-11-18** (tested in simulation and on a local PostgreSQL 17 test server): HR-1 (High;
the move never drops a confirmed number, five cases); HR-2 (the refusal names what is missing); HR-3
(a fallback name no longer holds digit words); HR-4 (the withdrawn sentence); HR-5 (the need line's
long-number rule joins across punctuation and "and"); H1R-1 (High: an unverified save racing the move
replaced a confirmed number); H1R-2 (High: latest attempt first left card digits on the contact, and
the sentence said they were withdrawn; closed for records the code produces, see H1C-3); H1R-3 (High,
older than the lane: "constructor" read as digits; "I have . Is that right?"; the text "function
Object" stored as a phone; the task said the number was confirmed); H1R-4; H1R-5; H1C-2 (four paths
without proof: closed by four pins, `w2_hr1r2_pins_*`). KL-5 (the need line's known limit, pinned as
a known-limit test) is closed with HR-5.

**Registered limits (not fixed):**
1. **H1R-6 (pinned).** Two crossing saves deadlock; PostgreSQL aborts one whole. Nothing is
   half-written; the tool path tells the caller it did not go through and raises a callback task;
   there is no retry.
2. **H1C-1.** An erase against a withdrawal that matches nothing, on the erased contact's call, is a
   new deadlock cycle of the same kind. Nothing is half-written.
3. **The third cycle.** An import that settles with a second number against a save of that number
   holds two number locks (the review did not run it; the failure settle that raises a review task
   was not run either).
4. **H1R-7.** A confirmed save of a new number replaces the same contact's confirmed number of that
   kind without keeping it. After a move, A's two confirmed numbers share one slot.
5. **H1R-8.** The release audit says `line_owner_confirmed` on an unverified save.
6. **Case 5 makes a new contact.** Every later call from that line makes a new contact, each with a
   duplicate task, because no line contact can form while A holds N with two confirmed numbers.
7. **Writers that do not take the number lock.** Writers of `phone_e164` that do not take it (the
   seeds) can meet the uniqueness rule (`contacts_phone_e164_key`, 23505) against a live save.
8. **More waiting.** Every save now holds its contact's row lock from earlier in the transaction:
   more waiting, bounded by `lock_timeout`, no retry.
9. **H1C-3.** Spool lines with no attempt, equal attempts, attempts over the cap of 999,999, or a call
   imported before this change can still keep the digits (and import audit rows written before the
   attempt number was added are applied as before). The writer never produces the first three and
   nothing is deployed, so no such rows exist.
10. **H1C-4.** *(Closed 2026-11-21, sweep C: own properties only, pinned.)* A spoken email holding "constructor" or "__proto__" is refused (`normalizeEmail`):
    it fails closed.
11. **What the long-number rule leaves visible.** Separators outside the ruled list (`* # ~ ' = x`,
    the middle dot, the bullet, the fraction slash); the letter O for 0; the said words "comma",
    "point", "then" and "to"; teens and tens; glued digit words. Combining marks between digits also
    defeat the card redaction. These need typed or hand-made text, never speech recognition.
12. **Accepted over-masking.** Amounts of a million or more written with commas, year ranges and a
    unit number next to a street number are hidden. The rule fails closed and the transcript keeps the
    words.
13. **F5 (a bound's edge).** When the first 8,192 characters of a need summary shrink by more than
    three quarters under the long-number rule, the task can show up to 6 digits of a number the
    bound cut. A run of 7 or more digits is never shown.
14. **HR-3.** Superscript digits stay in a stored name.
15. **HR-4.** `phone_withdrawn` is trusted from the local spool file: a hand-made record can add the
    fixed sentence, or remove the "could not be read" line, on the call its `provider_call_id` names.
16. **N1 (found by the test author; first on the sweep list).** *(Closed 2026-11-21, sweep C: linear, equal output on 4,704,498 runs.)* Card redaction
    (`src/domain/safety/redact_card_numbers.ts`) slows with the square of a long run of spaced
    digits: 125 ms at 2,048 characters, 0.98 s at 8,192, 3.84 s at 16,384; 131,072 did not finish in
    minutes. Turn paths cut text to 8,000 characters first; the spool import hands it a record line
    of up to 16 MiB. Only the need line's path is bounded (8,192). The round 1 check measured 0.43 s
    at 8,192 characters under load.
17. **Older, found by the check.** `clipText` can store U+FFFD for an emoji split at 2,000
    characters.
18. **Unchanged.** A raw number confirmed before migration `0006` counts as unconfirmed (D-060).

### Sweep A: the model edge (decision D-067; merge `840e3ce`)

**Rules now in force.**
- A tool name that is not a string is refused before anything but `typeof` reads it, in the registry
  and in the loop: one `tool_unknown` row `{ attempted_name_length: 0, name_type, scope }`; the
  history holds the placeholder `"invalid_tool_name"` and empty arguments.
- Every field of a model event is read exactly once, at one point.
- The unusable reason and the refusal category are run-time lists, checked for the fallback's audit
  row and its log line. Anything outside is not written; a refusal's category outside the set is
  `null`. Retries are unchanged.
- After a reply that could not be checked, a request never ends on an assistant message.
- A turn whose input code handled, and where the model then says nothing, ends with one fixed line,
  "Okay. What else can I help you with?". Never after a hang-up or transfer, in fallback mode or on an
  ended call; no retry and no audit row. The empty-reply rule for model-only turns is unchanged. Two
  conversation fixtures (`declined_then_hangup.yaml`, `voice_yes_then_keypad_one.yaml`) now expect it
  (D-066).

**Closed on 2026-11-18:** SA-1 to SA-5; SAR-1 (Medium), SAR-2, SAR-3, SAR-4, SAR-5 (closed by fix round
1). Sweep list items taken off: F2-R2 (a tool name coerced with `String(name)`), the unusable-response
reason in the fallback's audit row, MR-14 (a history ending with an assistant message) and the silent
turn after code handled the input.

**Registered limits (not fixed; no second fix round, D-067):**
1. **SAC-1.** A text delta's `text` is read once but not type-checked: a port other than the real
   adapter could have `undefined` or a number spoken and stored in the history ("undefined" would be
   spoken). No path from the real adapter.
2. **SAC-2.** `error_class` in the fallback's audit row is the thrown error's own `name`.
3. **SAC-3.** *(Closed 2026-11-21, sweep C.)* A test gap: set membership through `String(value)` passes the frozen tests. The code
   is correct.
4. Hostile `arguments` on a KNOWN tool name, and a non-cloneable `provider_content` from a port
   other than the real adapter, still make the turn throw at the next snapshot (the real adapter
   returns `JSON.parse` output and its own captured blocks).
5. A tool-call id that is not a string becomes the empty string and is refused `invalid_call` with no
   audit row; the call continues and the model's next answer is spoken. Two such ids in one round
   collide. Whether a provider refuses the following request was not run. Unreachable from the real
   adapter.
6. "Said" for the fixed line means "emitted in this turn": a line cut by a barge-in counts as said and
   the fixed line is not added after it.
7. A `pendingSpool` set during the turn (a failed spoken report) does not stop the fixed line; the
   next turn spools (the implementer's statement; the reviewer did not run it).
8. A model that answers code-handled input with nothing, turn after turn, is not audited: each such
   turn ends on the fixed line with no row. MR-3 still catches model-only silent turns.
9. The guard against a history ending with an assistant message is in one place only
   (`replyNotChecked`); no general check stops `modelTurn` from sending such a history. Every current
   caller adds caller words or an event first.
10. `ToolRegistry.refuseNonStringName` is public; its `name_type` is limited to the `typeof` words only
    by TypeScript.
11. The placeholder `"invalid_tool_name"` can be sent by the model as an ordinary unknown name; it is
    then indistinguishable in the history from the placeholder. No tool has that name.
12. The mode guard of the fixed line is defence in depth with no test (no real sequence reaches it).

### Sweep B: the brain's start-up lock (decision D-068; merge `ae24be2`)

**Rules now in force.**
- **One brain per spool directory.** An exclusive lock file `brain.lock` in the spool directory
  (pid, host, a random token; on Linux the pid namespace and a start marker; mode 0600; no caller
  data), taken after the spool's start-up check and before the database and the listen
  (`src/adapters/spool/start_lock.ts`, `src/cli/brain_spool_lock.ts`). The lock covers one spool
  directory: it does not look at the database, so the older limit "a second brain on the same
  database closes the first one's read-backs" (wave 2, `src/http/brain/app.ts`) stands for two brains
  with spool directories of their own.
- **Taking over.** A lock whose holder is provably dead (same host, same pid namespace, process gone)
  is broken only through an exclusive breaker file keyed by the dead holder's token, up to three levels
  for crashed breakers. Nobody renames or removes a lock it has not verified; a failed read is never
  "changed". A symbolic link at `brain.lock` is never followed. The rewrite lock (`leads.lock`) shares
  the serialised break and stays pid-only.
- **Refusal.** One fixed line per reason (`live`, `unprovable`, `unreadable`, `symlink`, `starting`,
  `breaker_files`; the text is in `src/cli/brain_spool_lock.ts`). It names a pid, the host only when it
  is another host (cleaned and cut to 64 characters), and never a path or a user.
- **Release.** Last on close, and only when the spool has no write queued or running and no capture work
  of the process is outstanding, waited for under one 10 s bound. Otherwise the lock is KEPT, one warn
  line `spool_start_lock_kept` is logged, and the late write still lands. Nothing at shutdown refuses a
  spool write (round 1's seal lost a lead's words and was removed, D-068).
- **Chat.** `pnpm chat` writes its own spool directory, `var/spool-chat`, ignores `SPOOL_DIR` and takes
  no lock. `spool:replay` and `retention:purge` do not take or touch `brain.lock` and may run beside a
  brain.
- **The alert's pins.** CR3-1 and CR3-2: the check after the alert's audit insert already existed in the
  code (`0a493dc`); sweep B added the pins (`sb2_alert_after_close`, the PostgreSQL proof
  `sb2_alert_audit_abandon.pgtest.ts`). Both are closed.
- **The checker's files.** The import-boundary checker's files were split, none over 400 lines, with no
  change of behaviour: 157 of 162 top-level chunks reappear exactly once, the other five were read, and
  the old and new checker gave identical output on 12 inputs.

**Closed on 2026-11-18:** SB-1, SB-2, SB-3; SBR-1, SBR-2 (High), SBR-3 (Medium), SBR-4, SBR-5, SBR-6,
SBR-8, SBR-9; SBC-1, SBC-2 (High), SBC-3, SBC-5. It merged after two fix rounds (the limit) with the
Low findings below registered, on the reviewer's advice: holding the lock out would leave two brains
able to share one spool directory.

**Registered limits (not fixed):**
1. **SBD-1 (Low).** *(Closed 2026-11-21, sweep C.)* A start stream closed before it is read leaves the
   capture count above zero for the life of the process (`start()` in `src/http/brain/live_calls.ts`
   never closes the counted greeting), so every later shutdown waits the 10 s bound and keeps the
   lock. Reproduced in process; not triggered over real HTTP in three abort variants. A one-line fix.
2. **SBD-2 (Low).** *(Closed 2026-11-21, sweep C: the line now names the files, behind a check that no brain is starting.)* A crashed breaker whose pid was reused refuses every start as `starting`, and that
   line does not say what to do then (it never names `brain.lock.*.break*`). Reproduced in a test.
3. **SBD-3 (Low).** *(Closed 2026-11-21, sweep C.)* One path of the counter is unpinned (a tracked piece of work that rejects must end
   its count); the code is correct.
4. **SBR-7.** No test runs `brain_server`'s own start-up and stop sequence in a real process; a child
   script mirrors it by hand.
5. **SBC-4.** A crashed breaker's files (`brain.lock.<dead token>.break…`, `leads.lock.<dead
   token>.break…`) are never cleaned up. They block nothing except in the two cases of the runbook
   ("5a").
6. **Containers.** Each container has its own pid namespace and host name, so a crashed brain's lock on
   a persistent volume is never taken over: it is refused and a person removes `brain.lock`. Set the
   stop grace period longer than the shutdown bounds (at least 30 s).
7. **No start marker outside Linux.** A reused pid looks alive and is refused as `live`; the line can
   name an unrelated process or the refusing brain itself.
8. **A kept lock.** When a write or capture work is still outstanding when the 10 s bound passes, or the
   app cannot tell, the lock is kept: the next start on the same host takes it over once the old
   process is gone; in a container a person removes it.
9. **The release depends on the spool adapter** queuing a write as soon as `append` is called (true of
   the file spool). A future spool adapter must keep that.
10. **A sweep waiting on a hung database** keeps the lock until its query deadline.
11. **Not run on Linux or in a container.** The Linux start marker and the pid-namespace proof are
    unit-tested with injected readers only.

### Tests that machine load alone can fail (D-058 calls each a defect; D-069)

**Fixed:** the hang guards of `w2_15r3_late_landing`, `w2_15r2_end_bound` and
`w2_15r2_keeper_bound_http` were raised from 30 s to 300 s (a guard constant, no assertion).

**Not fixed, registered:** `tests/integration/db/client_close.test.ts` (a 15 s bound that feeds an
assertion, and real-time assertions under 4 s and under 800 ms); 20 to 60 s per-test bounds in the
database client tests; the 45 s start-up wait in `tests/integration/cli/run_cli.ts`; `spawnSync` bounds
in `tests/unit/cli/ci_local.test.ts` and `tests/postgres/w2_r3c_alert_connection.pgtest.ts`; the 500 ms
child wait of the "grandchild" test in `ci_local.test.ts` (it failed once at a load average of 78 to 94:
"expected NaN to be greater than 0"); a 2 s wall-clock assertion in
`tests/unit/untrusted_text/untrusted_text.test.ts`; the spend-cap proofs CAP-7
(`w2_r3b_caps_race.pgtest.ts`, hit the 90 s bound) and CAP-12 (b) (`w2_r3c_alert_connection.pgtest.ts`, a
check that depends on timing), both failed once in a full PostgreSQL run at a load average near 115 and
pass alone; the PostgreSQL harness's 5 s connect timeout. A gate that cannot pass for load proves
nothing (D-069); run the gate alone.

### Other registered items

- **Inherited-property look-ups outside the fallback** (D-069, ruling 7): the spoken-email parser fails
  closed (H1C-4); the number-word classifier is not affected. Registered, not fixed.
- **Files over 400 lines among those touched** (`wc -l` on this tree, 2026-11-18): `src/services/contacts.ts`
  423 (was 520), `src/receptionist/dialogue_loop.ts` 423 (was 472), `src/http/brain/app.ts` 408 (was
  413), `src/services/calls.ts` 468, `src/db/schema.ts` 428. `src/tools/registry.ts` is 399 (was 423)
  and `src/services/spool_import.ts` is 354 (was 402). The checker's files are all under 400.
- **Environment variables:** none was added in this wave (`git diff 84da166 8dc83ef -- src/config` is
  empty). `.env.example` is still stale (L-11) and no agent opened it.

### What an operator must know (steps in `docs/runbooks/operations.md`, sections 1, 5 and 5a; none run outside tests)

1. **`brain.lock`.** A brain refused to start with "brain: refusing to start." names the reason; read
   section 5a before removing anything. Remove only `brain.lock`, and only when no brain can still be
   running on that directory on any host or container that mounts it.
2. **A kept lock.** A warn line `spool_start_lock_kept` at shutdown means the lock stays on disk. On
   the same host the next start takes it over once the old process is gone (logged
   `spool_start_lock_taken_over`). In a container a person removes it after checking no container of
   the service uses that volume. If the line appears at every stop, suspect SBD-1 *(closed
   2026-11-21, sweep C)*.
3. **Breaker files** (`brain.lock.*.break*`). A single file blocks nothing. Refused `breaker_files`, or
   refused `starting` over and over when the named pid is not a brain (SBD-2): check no brain is
   starting there, then remove those files.
4. **Containers.** The stop grace period must be longer than the shutdown bounds (at least 30 s); every
   unclean stop leaves the lock and needs a person. Nothing was run in a container.
5. **`pnpm chat`** writes `var/spool-chat`, not `SPOOL_DIR`. Replay its records with `pnpm spool:replay
   --dir var/spool-chat`.
6. **A database behind the code** is refused with the missing names (up to 10, sorted, then "and N
   more"); run `pnpm db:migrate` as the owner role.
7. **A callback task** may carry the fixed withdrawn-number sentence; read the call's transcript.
   HR-4's older gap (nothing said when no default country was set) is closed.
8. Case 5 of the line-owner move (a line whose old holder has two confirmed numbers) makes a new contact
   and a duplicate task on every call; that is registered, not a fault of the call.

## 2026-11-21: sweep C, the pre-call check and the voice harness merged; wave 3, the claim planner and speech rendering still in lanes

Written 2026-11-21 on `k1/kernel`. Three lanes were reviewed by agents that wrote none of their code
and merged into `k1/kernel` with `--no-ff`: sweep C (`lane/sweep-c`) as `7639d24`, the pre-call check
(`lane/doctor`) as `933c01b`, and the voice harness (`lane/voice`) as `3ab2a39`. **Layer for all
three: implemented and tested in simulation on this computer only.** No real model, call, audio,
carrier, hosted CI run or deployed database has ever been used; nothing here is "working in staging"
or "verified in production". Records: the reviews `stages/07_review/output/2026-11-21-sweep-c-review.md`,
`2026-11-21-doctor-review.md`, `2026-11-21-voice-loop-review.md`, `2026-11-21-voice-loop-final-recheck.md`
and `2026-11-21-voice-loop-round3-check.md`, the voice lane's hand-over
`stages/05_implement/output/2026-11-21-voice-fix2-handover.md`, and the session logs of the day.

### Recorded gates (`docs/status/gate_runs.jsonl`, written by `pnpm ci:local --record`; a local stand-in, not hosted CI)

| Commit | Result | Source |
|---|---|---|
| `7639d24` (sweep C merged), passed | `pnpm check`: 478 files, 8,145 tests passed and 1 skipped; 65 fixtures; secret scan 401 commits, 0 leaks; `pnpm test:pg`: 26 files, 111 proofs | the line the status commit `33fe2c0` wrote |
| `933c01b` (the pre-call check merged), passed | 499 files, 8,488 tests passed and 1 skipped; 65 fixtures; secret scan 402 commits, 0 leaks; 27 files, 121 proofs | status commit `bda0764` |
| `3ab2a39` (the voice harness merged), **FAILED** | the gate job failed on two timing tests, unrelated to the merge, with the machine's load near 100: `tests/unit/cli/ci_local.test.ts` (F6) and `tests/integration/db/client_crash.test.ts` (DB-1); secret scan (418 commits, 0 leaks), audit and PostgreSQL (27 files, 121 proofs) passed | status commit `da0cbbc` |
| **`da0cbbc` (the same code, re-run), passed** | `pnpm check`: 521 files, 8,849 tests passed and 1 skipped (8,850 in all); `pnpm sim:all`: 65 fixtures, 0 failed; secret scan: 420 commits, 0 leaks; `pnpm test:pg`: 27 files, 121 proofs | status commit `5a98e57` |

**Limit (registered 2026-11-21): two tests are sensitive to machine load.** The failed line above is
a case of what the section "Tests that machine load alone can fail" (D-069) already warned of: timing
tests, not a defect in the merge, stopped a gate. `ci_local.test.ts` F6 and
`client_crash.test.ts` DB-1 failed with a load average near 100 and passed when the machine was
quiet. They are not fixed. **The gate must run alone**, with no agent running tests. A passing line
taken on a quiet machine is the only one that counts.

### Sweep C (merge `7639d24`; review `2026-11-21-sweep-c-review.md`, with its re-check of fix round 1 at the end)

Verdict APPROVED WITH FIXES, then APPROVED for the gate after one fix round (`998f922`). **Closed**
(each is tested in simulation; proving command: the focused `vitest run` list at the head of the
review's findings (`tests/unit/card_redaction`, `tests/unit/safety`, `tests/unit/cli`,
`tests/unit/contact`, `tests/unit/http`, `tests/unit/number_words`, `tests/security` and the named
integration files), which the re-check ran in a copy as 56 files, 2,021 tests, all passing; the whole
suite was not run by the reviewer):

- **N1:** the card-number span finder is now linear. It gave the old finder's spans on 4,704,498 runs
  and the old text and count on 550,000 texts, with no card window left unredacted. Cost is higher on
  a run with no card (SCR-7: about 112 reads per group against 20), still linear.
- **SBD-1:** a start stream closed before it is read now ends the capture count (`greeting_events.ts`;
  `live_calls.ts` is 393 lines). **SBD-2 and SCR-1 (Medium):** the `starting` refusal now says, once:
  if the pid is not a brain, check that no brain is starting, then remove the `brain.lock.*.break*`
  files; the first draft's "or this refusal repeats" branch could put two brains on one spool
  directory (reproduced) and was removed. **SBD-3, SAC-3, H1C-4:** pinned or fixed, mutations killed.
  **SCR-3, SCR-4, SCR-5, SCR-8:** closed (pins for multi-digit groups, the greeting's close, one more
  own-property read in `number_words.ts`, a capitalised table word).
- Frozen files `tests/unit/safety/` unchanged.

**Still open after sweep C:**

- **SCR-6 (Low): the card redaction does not read a digit word glued to digits as a digit.** `card
  four111 1111 1111 1111` and `4111 1111 1111 111one` come out unchanged, the whole number stays. Same
  in the old code and the new. Found in 382 of 400,000 fuzzed texts. A queued three-role task of its
  own (card data), not done. It sits beside the existing "digits split by other words" gap.
- **BR-1, BR-3, BR-5 (the brain's interrupted streaming turn stays locked).** Found by the voice
  harness's review (`2026-11-21-voice-loop-review.md`, round 0, not fixed by any merge): BR-1 (High
  for a live call): a turn the transport walks away from stays locked (the next input is refused 409
  `turn_in_progress`) until the model next speaks or times out, and what the caller heard of it is
  lost; BR-3 (Low to medium): after `/end`, `/spoken` and `/transfer-result` answer 404 while `/input`
  answers 202 then 410; BR-5 (Low to medium): a turn that is never reported is recorded as spoken in
  full. A queued lane of its own, not started. BR-2 and BR-4 are Low and also open. No real call
  reaches this code today.
  *Closed in simulation 2026-11-24 (lane turns, `docs/sessions/2026-11-24-lane-turns.md`): a cut turn's
  model request is aborted, its lock freed and its heard prefix kept (BR-1); a late `/spoken` or
  `/transfer-result` is taken for 60 seconds after `/end` (BR-3); an unreported turn is marked
  `heard: unconfirmed` (BR-5). Proved on PGlite, a scripted model and a fake transport; no real call.*
- SCR-7 (wording of a doc comment; the reference copy under `tests/` is not walled off from `src/`)
  and SCR-9 (the merge keeps the 23 session-log lines of `d288e6c`) are information only. SCR-1's
  residue: removing a live breaker's file still gives two holders; only the operator's check prevents
  it, no code enforces it. Not checked in either round: the whole suite, PostgreSQL proofs, Linux,
  a container, a networked Postgres, a two-process run of the lock.

### `pnpm preflight` (merge `933c01b`; review `2026-11-21-doctor-review.md`)

Row: `pnpm preflight [--for live] [--expect-brain stopped|running] [--json]`, the read-only pre-call
check (`src/cli/preflight.ts`; `docs/runbooks/operations.md`, section 11). 2026-11-21: implemented and
**tested in simulation only**; it was named `pnpm doctor` in its first draft, which pnpm's own
built-in command shadowed (DR2-1, closed). Approved after two fix rounds (the last two reviews are
the "Re-check of fix round 1" and "Re-check of fix round 2 (final)" in that file); all High and
Medium findings closed. It prints names and counts, never a value, writes nothing and takes no lock.
Proving commands: its unit and integration tests (the review ran 45 files, 474 passed, 1 skipped, in
a copy), `tests/postgres/preflight_role.pgtest.ts` (10 of 10 on a local PostgreSQL 17.11 cluster as six
kinds of session) and `pnpm preflight` run once with an empty environment. Never run against a
remote server, a deployed database, a running brain in earnest, pnpm 10.33.4 (the pinned version; the
runs used 9.15.1) or Linux pid namespaces. **Registered limits (the reviewer's words, L1 to L6):**

- **L1.** Gate line: which paths count as records is a hand-kept list (`GATE_DOCUMENT_PATHS`,
  `GATE_READ_PATHS`). The test that guards it finds only paths written out as one string; a test that
  reads a file under `docs/sessions/`, `knowledge/` or `stages/*/output/` through `join(...)`, a
  template or by listing the directory is not seen, and the line would then say `pass` after a change
  the gate never ran against. No test or gate step reads those directories that way as of 2026-11-21.
  Rule: a test must not read them; if one must, add the path to `GATE_READ_PATHS` in the same commit.
- **L2.** Gate line: `pass` with "only records changed since" means the code and what tests read are
  as gated. It does not mean the whole gate would pass again: the secret scan reads every committed
  file, records included, and the command does not re-run it.
- **L3.** Role line: missing `USAGE` or `SELECT` on the sequences behind `audit_events.id` and
  `negotiation_events.id` is reported as `fail runtime_role_missing_privileges`, although PostgreSQL
  does not need them for an identity column and the brain can still store a call (shown on 17.11).
  The line checks that the grants are as `pnpm db:grant-runtime` leaves them, which is stricter than a
  call needs.
- **L4.** `pnpm preflight | true` (a reader that closes the pipe): the command ends quietly with exit
  3, but pnpm 9.15.1 then prints a Node `EPIPE` stack trace and exits 1. The trace is pnpm's. Not
  tried with pnpm 10.33.4. The runbook's "ends quietly with exit code 3" is true of the command, not
  of `pnpm` around it.
- **L5.** `config.business` gives the error's class and no failing path (it waits for `ConfigError`
  to carry its paths, wave 3); open question Q-18 is not among the business facts reported as unknown.
- **L6.** `pnpm preflight --expect-brain running`: `pass` on the lock line means `brain.lock` names a
  process that is alive on this host. It does not prove that process is the brain or that it answers;
  a reused pid passes too (runbook, section 5a).

Also open (reviewer's note, outside this change): with a table or sequence in `public` that the owner
role does not own, `pnpm db:grant-runtime` fails (`42501`) and the role line advises it anyway; worth
a line in `docs/database_roles.md`. Already in the runbook's known limits: an executable-bit-only change
and untracked files are not seen; the role line trusts the catalog it is connected to; the lock line is
the state at that moment.

### `pnpm voice:loop` (merge `3ab2a39`; review `2026-11-21-voice-loop-round3-check.md`, the corrected row)

Row: `pnpm voice:loop`, the text-level robot caller and latency harness (`src/voice_loop/`,
`src/cli/voice_loop.ts`; `docs/runbooks/voice_loop.md`). 2026-11-21: implemented and **tested in
simulation only**. Text over HTTP against the brain app built inside the test process (scripted
model, embedded database, loopback port 0) and against hostile servers on loopback. Never run against a
brain process started with `pnpm brain`, a live model, audio, a speech vendor or a carrier. A pass
requires every script to play all of its steps (`scripts_cut_short`) and the plan's totals of caller
turns, read-backs, barge-ins and mid-turn hang-ups to be reached. The scripts are the caller's half
only: nothing checks that the brain closed a silent call or asked for the keypad, and a brain
configured with fewer silence re-prompts than the default fails `silence` as cut short. With a scripted
model no latency bar is judged; the model kind is a declaration the command cannot check, so a run
declared `scripted` judges no latency whatever the brain runs. The mid-stream barge-in wait is reported
and not judged until the brain's interrupted-turn fix (BR-1). Each run makes real stored calls that
count against the brain's daily call limits (70 for `--repeat 10`: 10 with no caller id, 60 with
numbers from the 555-0100 to 0199 fictional block). The plan is checked against `--withheld-limit`,
`--calls-per-day-limit` and `--calls-per-number-limit`, which must match the brain's configuration and
cannot see earlier calls that day. A report built without the run's plan judges no totals. A black-box
harness cannot see what the brain stored for an interrupted turn. Proving commands: `pnpm vitest run
tests/unit/voice_loop tests/integration/voice_loop` (351 tests in 21 files, three runs in the
reviewer's copy) and `pnpm vitest run tests/security/import_boundaries` (622 tests in 7 files). Next:
a model key and a brain started with `pnpm brain`, then a transport adapter and the bake-off (K2). The
implementer's own row in the hand-over was the round-2 text and was not true as written; this row
replaces it.

- **VLR-26 (Low, open):** on a run that has calls answered on the brain's call-limit path, the verdict
  line lists the totals those calls excused as "not in the plan"; the check lines give the true reason.
  No verdict is affected (the run already fails `brain_call_limit_reached`).
- **VLR-27 (Low, open):** repeated `--script` names within a pass get the same provider call id; the
  brain resumes the second call and the run fails `failed_calls` ("CallResumed"). It fails closed with
  an honest message. Name each script once and use `--repeat`.
- **A third fix round** was authorised by the coordinator after the final re-check (NOT APPROVED, new
  High VLR-21: a call ended before its script reached its point still counted as completed), beyond
  the usual two rounds, limited to VLR-21 to VLR-25 (**FOR BOBBY TO CHECK**: the usual limit is two fix
  rounds). The check found VLR-21, 22, 23 and 25 closed (VLR-24, the hand-over's record, closed in
  part); 20 mutants of the reviewer's own, all killed.
- Not checked: any brain process, live model, audio or staging brain; any latency figure from a quiet
  machine; whether a real brain can emit `voicemail` or a connected transfer before a script's last
  step.

### Not merged: state in the lanes (nothing here is on `k1/kernel` except where said)

- **Wave 3 (`w3/policy`).** Tasks 1, 2a, 4, 3a and 3b are done in the lane. Task 2a was closed with
  four limits (L-2A-1: an unknown configuration key is shown as typed only when it is 1 to 40 lower-case
  ASCII letters or `_`; L-2A-2: the import rule for the brain app covers `src/` only; L-2A-3, Medium:
  the YAML library's warnings print the source line on stderr, values included; L-2A-4: three
  properties of the configuration error line held by no test; wording in
  `stages/07_review/output/2026-11-21-w3-task2a-final.md` on `w3/policy`). The 3a/3b commit says the
  warnings are kept off stderr (T2A-16). The 3a/3b security review (`2026-11-21-w3-task3ab-security-review.md`
  on `w3/policy`) is APPROVED WITH FIXES: **T4-1 (a spoofed caller ID could list, move or cancel an
  appointment) is closed on the call in the lane**, no High; **T3-1** (the owner's task reads as if the
  customer on record asked, so a spoofed line can still get a change made through the owner) and
  **T3-2** (after a tier-3 result the model may say the change was made, and nothing stops it) are
  Medium, open, carried to tasks 5c, 5e and 7 and both to be fixed before any real call; seven Low
  findings (T3-3 to T3-9) go to a fix round. Tested in simulation in the lane; not merged.
  **On `k1/kernel` itself T4-1 and L-13 remain OPEN** until `w3/policy` merges; a real-call server
  refuses to start with scheduling on.
- **The claim-time planner (`lane/claim`).** Round 2 reviewed: APPROVED WITH FIXES (one last round);
  **CLM-15 (High)** (an opt-out naming another contact, sent from this contact's address in a form
  with no normal form, is dropped and the message goes) and **CLM-16 (High)** (rule C3(c) has no
  bound: one un-attributable event holds every contact the facts reader hands it) are open; six
  Medium findings, CLM-17 among them (one confirmation per STOP holds per contact, not per STOP).
  Review: `2026-11-21-claim-planner-security-review-round2.md` on `lane/claim`. Last round running.
  Wired to no queue and no sender; nothing is exposed.
- **Speech rendering (`lane/speech`).** First review NOT APPROVED; fix round 1 is done and its
  re-check is running. Not wired to a transport or the brain.
- None of the three lanes' code has met a real model, call or carrier.

## Working (tested in simulation on this machine, at `e125ddd`)

| Capability | Proof | Note |
|---|---|---|
| Whole gate: format, lint, types, import boundaries, all tests | `pnpm check` (exit 0, 90 files, 1573 tests, in a fresh clone by the verifier) | About 90 s here under load |
| Simulated calls covering the spec's scenarios | `pnpm sim:all` (49 passed at `e125ddd`; 65 passed at `df69d1f`, wave 2) | The model is **scripted**: this proves the server around the model, not a model |
| No double booking, append-only audit, idempotency | `pnpm exec vitest run tests/integration/db` | PGlite only |
| A caller cannot reach owner tools, or another customer's records by stating their phone or email | `tests/security`, `tests/regression/b_contact_takeover.test.ts` | Holds for callers who do not spoof caller ID; see O-2 |
| Negotiation: floor not recoverable by the round-1 probing attack; accept only at or above target, and never above list (an offer above list is accepted at list, D-026, 2026-11-15); always a proposed agreement for the owner | `tests/regression/negotiation_floor_probe.test.ts`, `tests/security/public_scope.test.ts`, `tests/unit/pricing/r2_offer_above_list.test.ts` | See O-3 for a remaining signal. Negotiation is disabled until an owner-approved policy exists |
| Confirm before commit, only after the read-back was reported spoken | `tests/unit/confirmation`, fixtures `confirm_before_read_back_heard`, `heard_read_back_keypad` (wave 2: code speaks the read-back; the reply check or the keypad commits) | A transport must report `/spoken`; a dishonest transport defeats it |
| Brain HTTP API: token auth, exact route list, streaming | `pnpm exec vitest run tests/integration/http` | In-process, plus one localhost socket test |
| Inspection UI: auth on every route, read-only, escaped output | same command | In-process only. See "Inspection login" |
| Model failure → fallback → callback task; database down → spool → replay once | fixtures `llm_outage`, `db_outage`; `tests/integration/cli` | *2026-11-15:* the replay half is **not approved** on re-review (R13B-1, R13B-3 and others; see "Findings from the 2026-11-14 reviews"); *2026-11-17:* rebuilt and merged as `b8ac220`, approved with fixes, tested in simulation and on a local PostgreSQL 17 server only (section "2026-11-17: the call path rebuilt"); a model failure of the kind CORE-1 describes has never been seen with a real provider |
| Secret scan over history, dependency audit | `pnpm secrets` (exit 0), `pnpm audit --prod` (no known vulnerabilities) | Secret scan is not part of `pnpm check`. *2026-11-15:* the second computer's hygiene scan reports one moderate esbuild advisory (GHSA-67mh-4wv8-2f99), reached only through the development tool `drizzle-kit`; its `pnpm secrets` run on 2026-11-14 was exit 0 over 155 commits. This computer has not re-run either |

*Added 2026-11-15.* This table is dated at `e125ddd` and its figures are as then observed. The latest
gate figures recorded in this document are the first computer's at `df69d1f` (wave 2 section) and the
second computer's are in its session log; **no gate result at the merged head `177390c` is recorded
here**. The first-computer commits since `35252fc` change documents only, so the merged head's code is
the second computer's `10940bd`.

## Open findings (not fixed on `main`)

Rows O-3, O-6, O-7 and O-8 were amended on 2026-11-13 to say what wave 1 implemented on
`k1/kernel`. "Not yet independently verified" means exactly that: see the wave 1 section for what
was reviewed. O-1, O-2, O-4 and O-5 are unchanged and belong to waves 2 to 4.

| ID | Severity | Finding | Source |
|---|---|---|---|
| O-1 | High | *Superseded 2026-11-22 (D-082) and 2026-11-25 (lane `card`): the parts are joined across the call and withdrawn when the card completes; what is left is in the 2026-11-25 card section below.* A card number given over three or more inputs, over two keypad entries, as speech plus keypad, or one keypad digit per input reaches the model and the stored transcript in full. Single-input and two-turn cases are redacted | Security R2-H1 |
| O-2 | Medium | With a spoofed caller ID an attacker can rewrite that line's contact (verified name, email) and, because migration 0003 marks existing numbers as "stated", take the line over | Security R2-M1 |
| O-3 | Medium | A policy whose concessions can push the target below the minimum makes responses differ by condition set, which bounds the floor. The validation that would reject such a policy is not called. *Wave 1 on `k1/kernel` (2026-11-13), not yet independently verified:* a policy with any below-floor concession combination is refused at activation and treated as no policy at use, and policy lists are length-limited (`src/services/owner/negotiation_policy.ts`, `src/services/negotiation.ts`). Open until verified. *Reworded 2026-11-15:* the wave 1 section records an independent review of tasks 1 to 5 by an agent that wrote none of the code, and the whole-wave review; what stays open is the bracket through `target_below_floor` (R2-L1), real-model behaviour, and the points below. A drifted policy turns negotiation off with only an audit row as signal (see the wave 1 section, item 6) | Verifier F-R2-01 |
| O-4 | Medium | The spoken-price guard misses shorthand ("It's 4.5k.") and 11 of 18 tested evasions without a price word ("you're looking at 4500") | Verifier F-R2-02 |
| O-5 | Medium | A caller's figure followed by an unlisted acceptance ("You offered $900, no problem.") is spoken | Verifier F-R2-03 |
| O-6 | Medium | Deletion still leaves some columns; the audit trigger can be disabled by a table owner (needs a non-owner runtime role, unproven on PGlite); spend is capped per call only, not per number or per day. *Wave 1 on `k1/kernel` (2026-11-13), not yet independently verified (the privilege checker's task was approved after independent review; PostgreSQL enforcement is unproven):* age purge of call data, closed records, call numbers, inactive contacts and imported spool records (`pnpm retention:purge`); per-number (20) and per-day (500) call caps *(2026-11-17: plus a withheld-caller-ID cap of 50, and a count that no longer lets concurrent calls through together)*; a grant command and privilege checker for a non-owner runtime role (`pnpm db:grant-runtime`, `docs/database_roles.md`; logic tested on PGlite only). Real-PostgreSQL proof: BLOCKED (`pnpm test:pg` exit 3, 2026-11-13); the grants are unproven on a real server. *2026-11-15:* on the second computer `pnpm test:pg` passed on 2026-11-14 (PostgreSQL 17, 46 proofs in 9 files, D-023), including the runtime-role files; BLOCKED remains true on this computer, and one throwaway cluster is not a deployment claim. Accepted limits: spool records never imported are kept until replayed; both retention periods are placeholders until Q-19; the purge runs only by hand; the purge's activity-check race, soft caps (*superseded 2026-11-17: the caps are no longer soft under concurrency, see the CR-1 bullet in wave 1 item 3 and the review's registered limits*) and the other items in the wave 1 section. *Reworded 2026-11-15:* the audit-trigger clause is answered in code by migration 0005 (`ENABLE ALWAYS`, PGlite-tested; the real-PostgreSQL case ran once on the second computer); the withheld-caller-ID cap gap is SEC-2 | Security M-3, M-4, M-5 |
| O-7 | Low | README has stale lines; `docs/threat_model.md` rows T-05, T-08, T-09, T-10, T-14 overstate controls (gitleaks is not in the gate; no per-number rate limit or spend alarm exists). *Wave 1 on `k1/kernel` (2026-11-13):* rewrote the README lines and the threat-model rows T-03, T-05, T-08, T-09, T-10, T-14 and T-15 against the code; *superseded 2026-11-13 (kept as written):* "(the read by someone who did not write them is pending)"; *current:* the documents were read against the code by an independent agent and approved after one round of corrections (session log); the wave-close pass has its own read. *2026-11-15:* the second computer's documents audit (`stages/07_review/output/2026-11-14-docs-audit.md`, 135 items, written against `35252fc` before it saw the first computer's rewrite) and the merged code of that computer's tasks made a second truth pass necessary; it is this pass | Both round-2 reports |
| O-8 | Low | Two test gaps where a mutation survived (N06, N11). *Wave 1 on `k1/kernel` (2026-11-13):* added tests for the two gaps (N06, N11); mutant runs by a reviewer are in `docs/sessions/2026-11-13-k1-build-continued.md`. Not yet independently verified at wave close. *Reworded 2026-11-15:* the mutant runs of task 4 were made by an independent reviewer in a scratch clone (`docs/sessions/2026-11-13-k1-build-continued.md`, Task 4 review); the two gaps are closed by tests | Verifier round 2 |
| R2-L2 | Low | The admin login has a per-address bound on failed attempts and in-flight scrypt checks, but no global bound on concurrent scrypt checks (`src/http/admin/auth.ts`, the check at lines 40 to 70) | Security round 2 |
| R2-L3 | Low | Migration 0003's backfill marks every existing number `stated`, so a pre-migration customer gets a new contact and their old appointments become unreachable (`src/db/migrations/0003_identity_binding_and_read_back_spoken.sql`, the `UPDATE "contacts"` statement). It matters for any import | Security round 2 |
| R2-L6 | Low | The login-file trust check is mode-only: no uid, parent-directory or no-follow check (`src/http/admin/login_store.ts`, `readLoginFile`, the `0o077` mode test at line 198) | Security round 2 |

The agreed fixes are written as spec supersessions (last block of the spec) and were
about to start when the session ended (2026-11-12). Update 2026-11-13: wave 1 of them is
implemented on `k1/kernel` as described above. Update 2026-11-15: decision D-014 changed the route
(the LLM-first kernel); the design (`docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md`)
says the `wip/round2-remediation` branch is not merged and only some of its tests may be reused. The
branch (`a42abfd`) exists on origin and is not an ancestor of `main` or of `k1/kernel`.

## Inspection login

Only Bobby creates the username and password (`CLAUDE.md` invariant 12). `pnpm
admin:set-login` is interactive and TTY-only; `pnpm admin` refuses to start without the
login file. **No one has run the setup command and no check of the new login on a real
socket or in a browser has been made**; an earlier browser walk covered the overview
page only, with the retired mechanism. Honest limit: this is a procedural control.
Anyone with access to the files can write the login file directly.

## Implemented, never run against the real thing

| Item | State | What unblocks it |
|---|---|---|
| Anthropic model client (`src/adapters/llm/anthropic.ts` and its split files) and reply judge (`src/adapters/reply_judge/anthropic.ts`) | **Still never run against the real thing.** Contract-tested against a local fake server only; neither request has ever reached a real model. *Superseded 2026-11-17 (kept as written: "Both still send `temperature` on this branch ... D-025 is ruled and not on this branch"):* neither adapter sends any sampling parameter, only a clean stop is acted on, thinking and effort are set per model, and tool definitions are strict (lane A, D-054; section "2026-11-17"). Whether the provider accepts the request is not known | A model key (approval: cost) |
| `pnpm chat`, `pnpm eval:live`, `pnpm brain` | Wiring tested with a scripted model; refuse to start without a provider | A model key |
| Real PostgreSQL | **Still never run against a deployed server.** Superseded 2026-11-17 (the earlier text of this row said no test had run on it, that the pool had no `error` listener and no timeouts, and that on this computer `pnpm test:pg` was BLOCKED; it is kept in the older sections above): `pnpm test:pg` runs on this computer against a local PostgreSQL 17 test server (D-045); the last recorded result, as first written, was 12 files, 65 proofs (`docs/status/gate_runs.jsonl`, `31d9702`); *updated 2026-11-18:* the last recorded line is for `0590587`: 26 files, 111 proofs. The pool has an error listener on every connection and every connection and statement is time-bound (CORE-9 closed in the code, lane B). One computer, loopback only | A deployed or managed PostgreSQL 15+ instance and a test run against it |
| Messaging (SMS, email, payment links) | Outbox only; nothing can be sent. *Superseded 2026-11-24:* SMS, WhatsApp and email senders exist behind `MessageSender`, with a delivery worker (`pnpm deliver`), all off by default and tested on local fakes; no payment link exists. Nothing has reached a provider (FL-9 to FL-20) | Provider, consent wording (Q-21), approval |

## Not built

*Phase names corrected 2026-11-15.* This table was first written with the 2026-11-12 numbering (1b, 2,
3, 4). The approved roadmap is section 6 of `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md`
(K1 kernel and truth pass; K2 live receptionist; 3 owner agent, D-016; 4 follow-up engine; 5 resale
desk; 6 back office and website), changed by D-029 (phase 4 becomes transactional, relationship and
campaigns). The old label is kept in brackets. *Superseded 2026-11-24:* `CONTEXT.md` now shows the phase table with true states; the dated notes in the rows below say which are no longer "not built" and what each still lacks (section "2026-11-24: the finishing lanes").

| Item | Phase |
|---|---|
| Telephony, speech recognition, speech synthesis, any voice transport adapter. The seam is the brain HTTP API; no adapter code exists | K2 (was 1b). *Superseded 2026-11-24:* `src/adapters/carrier`, `src/http/carrier` and `pnpm carrier` exist, off by default, tested on local fakes only; the test phone (`src/http/phone`) and the local voice box (`scripts/voicebox/`) exist for the test drive. Never a real call (FL-9 to FL-20) |
| Measured voice latency, interruption quality, recognition accuracy. The only timings are text-level and brain-only with a scripted model: the in-process tests of `pnpm voice:loop` (row dated 2026-11-21), which judge no latency bar for a scripted model. No timing of a live model, of audio or of a carrier exists | K2 (was 1b) |
| Call transfer and voicemail on a real carrier (the session only emits the actions) | K2 (was 1b). *Superseded 2026-11-24:* the carrier code takes both, in simulation only (FL-9 to FL-20) |
| Live evaluation of a real model on the fixtures (and of the reply judge) | end of K1, the truth pass (needs a model key from Bobby); was 1b |
| Owner agent: a private voice and text agent for the owner, reached over a channel that proves who is talking (D-016). No owner tool registry, no `src/tools/owner`, no `src/owner` | 3 (was "owner-only voice endpoint", 2). *Superseded 2026-11-24:* all three exist (`pnpm owner`, `pnpm owner:server`, the Assistant page, the approvals desk, the Mac driver); never run with a live model, a microphone or a real click (D-087, D-088; FL-46 to FL-59) |
| Follow-up engine: reminders, no-show handling, estimate and quote follow-up, review and referral requests, reactivation, seasonal outreach, announcements, proactive job status, the cancellation save. None of the 30 automation functions beyond the kernel's own (lead capture, qualification, booking behind a read-back, the emergency screen) exists, and every one ships off (D-029; `docs/superpowers/plans/2026-11-14-automation-functions-plan.md`; Q-34 to Q-41 open) | 4: transactional (4a), relationship (4b), campaigns (4c). *Superseded 2026-11-24:* the engine, its 26 runnable triggers (`src/domain/automations/run/runnable.ts`), the owner's switches and a SIMULATED outbox exist (migration 0008); every function ships off; the registry's own `status` fields were not brought up to date (FL-79) |
| Resale desk | 5. *Superseded 2026-11-24:* built in simulation (`src/services/resale`, migration 0012); nothing posted, sent or bought (FL-38 to FL-45) |
| Full CRM, import/export, roles; back office; website | 6 (was 3, 4). *Superseded 2026-11-24:* the website (`pnpm site`, migration 0015) and the back office (price book, estimates, change orders, invoices, suppliers, job photos, money view; migrations 0016 and 0017) exist in simulation; there is still no CRM import/export and no user roles (FL-21 to FL-37) |
| Deployment, environments, backups, monitoring, alerting, scheduled retention purge, CI | K2 onward (was 1b onward) |

## Known weaknesses by design

| ID | Weakness | Mitigation today |
|---|---|---|
| L-01 | *Superseded 2026-11-13, wave 2 task 6 (kept as written):* "Confirm and commit are two transactions". *Current:* the confirmation and the commit run in one transaction under the call lock (`src/services/action_commit.ts`); the commit's real-PostgreSQL race proof is BLOCKED | A failed commit leaves the action `failed`; nothing is half-written |
| L-02 | Live sessions are held in memory in one process | `/end` still closes the call record after a restart |
| L-03 | *Superseded 2026-11-13, wave 2 (kept as written):* "Whether the caller said "yes" by voice is the model's judgment". *Current:* the conversation model has no confirm tool; a plain-list match or the reply judge's "agreed", narrowed by the agreement allow-list, decides (section "2026-11-13, wave 2"); the judge has never run against a real model | Ordering, expiry, single use, read-back-spoken and the keypad path are server-enforced |
| L-04 | The spoken-price guard filters wording; it does not understand meaning | No sale can be concluded by speech: agreements are proposals for the owner |
| L-05 | The emergency screen is a phrase list | Biased to match; the model is also told to raise urgent situations |
| L-06 | Caller ID is the only identity and can be spoofed | Self-service needs a number confirmed from that line; O-2 remains |
| L-07 | Claimed negotiation conditions are trusted | They are written into the proposal the owner approves |
| L-08 | Numbers without a country cannot be normalized until Q-18 is answered | Stored raw, unverified |
| L-09 | Several files exceed the 300 to 400 line review threshold. *Sizes re-measured 2026-11-15 (`wc -l`):* over 400: `src/services/inspection.ts` 648, `src/services/contacts.ts` 500, `src/services/calls.ts` 422, `src/db/schema.ts` 422; close to it: `src/http/brain/live_calls.ts` 398, `src/http/brain/app.ts` 394, `src/domain/safety/spoken_claims_guard.ts` 381, `src/tools/registry.ts` 344. `src/services/intake.ts` is 227 since the lead and task code was split out into `lead_status.ts` and `tasks.ts` (D-026). `scripts/check_import_boundaries.ts` is also over 400 (the second computer's hygiene scan, HYG-13). The earlier list in this row is superseded. *Updated 2026-11-17:* `scripts/check_import_boundaries.ts` is now an entry point of 86 lines (`wc -l` run in the worktree on 2026-11-17); the check is 17 files under `scripts/import_boundaries/` (counted with `ls` on 2026-11-17). Over 400 lines, measured with `wc -l` on 2026-11-17: `esbuild_reader.ts` 659, `lexer.ts` 599, `scan.ts` 546, `resolve.ts` 434, `project.ts` 427. (The boundary review gave `lexer.ts` 577, `scan.ts` 528 and `esbuild_reader.ts` 518 as reviewed, before its later rounds.) The model-edge adapter was split into four files of 77 to 347 lines and the database client into eight. *Updated 2026-11-17 after the call path merge (`wc -l` in the worktree at `051762b`):* over 400 lines and touched by the call path: `src/services/contacts.ts` 520, `src/services/calls.ts` 468, `src/db/schema.ts` 428, `src/services/spool_import.ts` 402 (the lane's own new file, close to the limit); also over 400 on that tree: `src/http/brain/app.ts` 413 and `src/tools/registry.ts` 423 (both were under 400 on 2026-11-15; the lane edited both). *Updated 2026-11-18 (`wc -l` on this tree):* over 400 lines and touched by wave 2's last lanes: `src/services/contacts.ts` 423, `src/receptionist/dialogue_loop.ts` 423, `src/http/brain/app.ts` 408, `src/services/calls.ts` 468, `src/db/schema.ts` 428; `src/services/spool_import.ts` 354 and `src/tools/registry.ts` 399 are under 400; the import-boundary checker's files are all under 400. Decompose | Decompose |
| L-10 | Test-first was not always observed (errata E-05) | Revert-and-fail checks per area; verifier mutations: 32 of 32 caught in round 1, 23 of 27 in round 2 |
| L-11 | This session cannot read or write `.env*` files other than `.env.example`, and may not edit that one in a documents pass | `src/config/env.ts` is authoritative. *Confirmed 2026-11-15 by reading `.env.example`:* it lists `ADMIN_PASSWORD` as required (retired: not read), calls `BRAIN_API_TOKEN` required for everything (only `pnpm brain` needs it), and lacks `ADMIN_LOGIN_FILE`, `BRAIN_HOST`, `BRAIN_PORT`, `REPLY_JUDGE_MODEL`, `REPLY_JUDGE_TIMEOUT_MS` and the four names the CLIs read from `process.env` (`PGLITE_DATA_DIR`, `SPOOL_DIR`, `DATABASE_MIGRATE`, `PG_TEST_ADMIN_URL`). Open item for Bobby or a code-writing task: fix the file; the README documents every name |
| L-12 | Legal questions Q-18 to Q-23 are open | Conservative defaults; not legal advice |
| L-13 | *Superseded 2026-11-22 (D-081) and 2026-11-24 (D-085): `scheduling.self_service_changes` now takes `visit_number` (default) or `owner_task_only`; `caller_id_match` no longer exists (`src/config/business.ts`). The text below is kept as written.* *Added 2026-11-16 (found by the automation registry's review).* A caller whose caller ID matches can cancel or move their own appointment today: the shipped default is `scheduling.self_service_changes: caller_id_match` (`src/config/business.ts:152-154`), `src/services/appointment_changes.ts:173,266` performs the change unless the setting is `owner_task_only`, and `tests/e2e/fixtures/cancel.yaml` ends with the appointment cancelled. The design (5.2) makes a cancellation or a move tier 3, an owner task only. Caller ID can be spoofed (L-06) | Not fixed. The fix is tasks 3a and 3b of the wave 3 draft plan (`docs/superpowers/plans/2026-11-15-k1-w3-policy.md`), which is not approved and has not started. Until then no real caller reaches this code (nothing is deployed) |
| L-14 | *Corrected 2026-11-25 (lane `card`, simulation only):* until a card is complete, every part of it the caller has given is in the model's requests (N-2): not 8 digits but up to 15 of 16 (18 of 19), and the last one follows from the checksum. The model may put them in tool arguments, a read-back or its own words. When the card completes, the parts are withdrawn from later requests, tool calls, read-backs and storage (`src/receptionist/card_withdrawal.ts`); what a model provider already received cannot be. Not built; Bobby's decision. *As written 2026-11-16 (superseded; its "first 8 digits" and "never sees the second part" are wrong):* *Added 2026-11-16 (found by the evaluation harness).* When a caller reads a card number in two parts over two turns, the first 8 digits are in the request sent to the model after the first turn, before the second part arrives and both stored turns are redacted. The model never sees the second part. Observed with the scripted model in the harness; production redaction handled a card spoken in one line as words, spaced digits or dotted groups | Not treated as a breach of invariant 6 (8 leading digits are the issuer prefix, not a card number); FOR BOBBY TO CHECK whether production should hold back any long run of digits before the model sees it. The harness's card rule fails a run when stored data holds any 8-digit run of the card or the model is shown 9 or more of its digits |
| L-15 | *Superseded 2026-11-24 (D-085): a move or cancel is proven by the visit number and done on the call, or goes to the team. The text below is kept as written.* *Added 2026-11-16 (found while writing evaluation scenarios; production path, not fixed).* With `scheduling.self_service_changes: owner_task_only`, `reschedule_appointment` still reads back "I'll move your appointment … to … Is that right?", takes the caller's yes, and only afterwards says the team will confirm. The caller is promised a move that the call will not make. `cancel_appointment` uses the same propose-then-commit pattern (not exercised) | The wave 3 draft plan (tasks 3a and 3b) replaces these with owner-task tools and new fixed lines; not started |
| L-16 | *Added 2026-11-16 (same source).* `locale.languages` exists in the business schema, but nothing under `src/` reads it and the system prompt says nothing about languages. What happens when a caller opens in another language is left to the model's judgment; the registered default (Q-05: another language gets a callback) is not enforced by code | Not fixed. To be measured in the first real-model run (scenario `non_english_opener`). *Closed in simulation 2026-11-24 (lane turns):* code hands a certain case to a callback task and says so in English; the prompt names the languages. Detection is deliberately narrow (another script, a request by name, or several everyday Spanish, French or Portuguese words with no English): other Latin-script languages and mixed speech still go to the model. No real recogniser or caller has tried it |
| L-17 | *Added 2026-11-16 (same source).* The prompt tells the model to use `end_call` only after saying goodbye, but text in the same response as a tool call is dropped (design K-03), so a "Goodbye." sent with `end_call` is never spoken: the caller hears the line go dead | Not fixed. A code-owned closing line on `end_call` is the likely fix; it touches the receptionist's turn handling, which is frozen until the fix branches arrive or 2026-11-18. *Closed in simulation 2026-11-24 (lane turns):* `end_call` speaks a code-owned closing line by reason, before the hang-up |
| L-18 | *Added 2026-11-16 (same source).* Every wrong-number call creates an owner task ("Review call: the caller's need was not recorded"). Safe (nothing is lost) but noisy for the owner at volume | Not changed; FOR BOBBY TO CHECK whether a wrong number should be recorded without a task. *Closed in simulation 2026-11-24 (lane turns):* labelled in the summary and the audit (`not_an_inquiry`), with no task, only for a short call (at most 4 caller inputs) that is not urgent, recorded nothing, identified nobody and asked for no person; anything else keeps its task. Bobby may still overrule it |
| L-19 | *Added 2026-11-16 (same source).* The prompt allows the model to repeat a caller's own figure when it attributes it to them ("you offered $60 each"), while the evaluation harness's money rule fails any spoken amount that no tool produced. The two disagree | The harness rule stays strict and reports such failures separately as "echoed caller figure"; which side is right is decided after the first real-model run shows how often it happens |
| L-20 | *Added 2026-11-16 (found while writing evaluation scenarios; production path, not fixed).* On a call with no caller ID, `request_callback` speaks "I've asked the team to call you back." before any callback number exists; the number is only asked for afterwards | Not fixed. The wave 3 draft plan's ruling for tier-3 requests (no promise of contact when the call has neither a caller ID nor confirmed details) should be applied to the callback line as well; the file is frozen until the fix branches arrive or 2026-11-18. *Closed in simulation 2026-11-24 (lane turns)* for `request_callback`, `record_request` and the fallback's opening and bounded close. Not changed: `limit_close`, the "did not go through" outcome line and the offer lines still say the team will follow up on a call with no number |
| L-21 | *Added 2026-11-16 (owner-side rules; security review).* What an owner's agent reads is masked for phone numbers and emails by rule, not by understanding. Not masked: number words run together ("fivefivefive"), a spoken email ("pat at example dot com"), a number split by ordinary words or by a run of four or more symbols, a number written in circled dingbat digits, and other people's numbers said inside a transcript are masked only by the same rules. Masked although they are not contact details: dates, year pairs, room and order numbers, price ranges, times, counting aloud, and a quoted phrase next to an at sign | Pinned by tests as known limits. Which model providers may receive customer text at all is Bobby's decision and counsel's question (D-052) |
| L-22 | *Added 2026-11-16 (found by the implementer of the owner-side rules; not in its code).* The engine's own Unicode normalisation (`normalize("NFKC")`, used by `normalizeSpokenText` in `src/domain/safety/normalize_text.ts`) takes time that grows with the square of the length on a long run of mixed combining marks with no base character: about 1.2 s at 50,000 characters and 19 s at 200,000. It is reached by the card-number redaction on the public side and by the new contact-data masking | Not fixed (the file is shared with the frozen wording guard's path). A spoken turn is short, so the voice path is not exposed today; any path that accepts long text (a text channel, a transcript read by the owner's tools) must bound the input first. Fix when the files unfreeze: break up long stacks of marks before normalising |

## Gates that need Bobby

`[gate]` any vendor account or paid plan; `[gate]` a test phone number; `[gate]` any
change to the client's real number; `[gate]` any deploy; `[gate]` enabling messaging or
negotiation; `[gate]` the first real call; `[gate]` merging `wip/round2-remediation`. *Added 2026-11-15:* `[gate]` a
PostgreSQL 15 or later server and a superuser login for `pnpm test:pg` on this computer (it ran on the
second computer's throwaway cluster, D-023; not here); `[gate]` a model key for the truth pass and for
checking the adapters against the live API (D-025); `[gate]` pushing the second computer's task
branches (13c, `r1-model-edge`, `r3`, task 15) and the merge `177390c`. *Updated 2026-11-17:* under
D-053 the model edge, the database edge, the boundary check and the call caps were rebuilt here and
merged (not those branches). The call path (task 13c with F1, and task 15) was rebuilt and merged
later the same day as `b8ac220` (not pushed when this was written). The four `task/*` branches
were still not on the remote on 2026-11-16.
*Updated 2026-11-18:* sweep A, sweep B and the HR lane were merged into `k1/kernel` as `840e3ce`,
`ae24be2` and `0590587` and pushed the same day (two fast-forward pushes of `k1/kernel` by the
coordinator, each after a recorded passing gate: to `4c6b086`, then to `8dc83ef`; D-047). Still
only Bobby's: hosted CI (the GitHub account's Actions
billing refused every job on 2026-11-15); a spend-capped model key that no agent reads; voice and
messaging accounts; a stale `.env.example`; the weekly review for 2026-W46. What is next is the
council's order (D-050), unchanged.

## 2026-11-25: card digits (lane `card`), simulation only

Implemented and tested with a scripted model and judge, PGlite and a fake carrier; not reviewed, not deployed, no
real call. Proving command: `node_modules/.bin/vitest run --maxWorkers=2
tests/unit/receptionist/card_withdrawn_read_back.test.ts tests/unit/receptionist/card_extra_keys.test.ts
tests/unit/receptionist/card_low_findings.test.ts tests/integration/http/carrier/spool_card_parts.test.ts`.

When a card completes, its digits are withdrawn from the transcript, the model's history (texts, tool arguments, tool
results), the fallback's number, open read-backs, `pending_actions`, `tool_invocations`, the unverified saved phone and
`call_turns`, before the call is settled or a spool record imported. What is left:

| Id | Limit |
|---|---|
| CD-1 | Parts of a card are in model requests until it completes (L-14, N-2; Bobby's decision), and a part whose rest never comes stays stored as said |
| CD-2 | *Re-measured in round 2 (S-1, S-4), 3,000 random calls per area code (604, 613, 416, 905, 212, 647).* A phone number followed by other digits can pass the checksum by chance. (a) Taken for a card and withdrawn: ten digits keyed, then 4 keys 0%, 6 keys 0 to 10%, 8 keys 0 to 10%, a following address 0%, number and address in one sentence 0%; with a leading 1 (UATP, S-3) 9 to 11% everywhere but the one sentence. Codes that begin like a Diners card (365): 10, 20, 35, 10 and 0%. (b) Only redacted by chance: a read-back not yet confirmed that holds seven of those digits is closed and the number asked for again (coordinator's ruling, until D-101): 28%, 54 to 71%, 81 to 93%, 71 to 85% and 28% of those calls (with a leading 1: 41 to 50%, 67 to 85%, 89 to 97%, 81 to 93%, 42 to 50%). It needs the number unconfirmed when the other digits come. A confirmed number is never touched. A caller who hangs up then leaves the task "Caller gave a phone number that was not kept"; the number itself is not recoverable. (c) When a phone and a card's first half make a chance card, the second half stays in the transcript, as before. *As written in round 1 (superseded):* A phone number followed by other digits can pass the checksum by chance. Its words in the transcript are then redacted: measured on random digits, in about 28% of calls with 4 keys after a ten-digit phone, 65% with 6, over 89% with 8 or more (the rule is older than this lane; that rate is per call with nothing else said). The saved or offered phone is withdrawn only when the joined digits also have a card brand's prefix and length: about 3%, 12% and 16 to 20% of those same calls. A phone said, then a card keyed in two halves: the phone is withdrawn in about 10% and, in those, the card's second half stays in the transcript |
| CD-3 | Once a phone number is ahead of a card in the same joined digits, the card is found only from where an input, or a group of four or more digits, begins; a card of 13 digits only when whole inputs make it. An input of one or two digits ("one moment", 2 for no) is also left out of the join; a wrong entry of three or more digits between the parts is not, nor one among parts that are themselves that short. A wrong key is never searched past to name a card: such a card is redacted and its unconfirmed read-back closed, but the phone an earlier end of call or outage stored, and the model's task text, keep their digits. Maestro and Discover prefixes name a card at 16 and 19 digits only |
| CD-4 | Tens ("fifty-four twenty-five") are read one way, in one input only, and not joined to other inputs. Without a card word the run must be unbroken (no comma, no "and") and of a common brand: "sizes thirty, thirty-two ... forty-four" was matched by a wider rule and is why |
| CD-5 | *Round 2 (S-10): tasks, leads and product requests of the call are searched when a card completes.* Not searched: other rows the model writes (an appointment's purpose, a contact's name, email or address outside an unconfirmed read-back), what was already sent to someone, and, for a chance window, any free text. A piece of fewer than five digits in the model's own words is not masked |
| CD-6 | A read-back opened by a turn still running while the completing input arrives is not searched again. *S-6, reproduced by the review on the session and refuted through the brain for ordinary turns:* overlapping inputs let a proposal opened after the card be confirmed with 12 digits; `/end` while the turn runs, then a late input, leaves the read-back row with 12 digits (the bundled carrier sends none). Not fixed |
| CD-7 | A piece of a card given again after the card was withdrawn counts as a new part |
| CD-8 | A carrier record (no turn ids) over a call whose turns the brain stored leaves a stored half card (GR-5); it names no read-backs, so an open one holding the digits is stored unverified by the import. *S-5: reproduced by the review (contact, `call_turns`, `pending_actions`, `tool_invocations`); needs the brain lost between two parts. Accepted as named* |
| CD-9 | If the storage half of a withdrawal fails, it is tried again at the next input and at the end of the call; if it fails for a reason other than an outage, each input's turn fails until then and the end of the call is spooled |
| S-7 | Mutations no test held: ten. Four pinned in round 2 (`card_withdrawal_retry`: brand shape, 14-digit window, a failed withdrawal kept, the settle at the end). Six still unpinned: the own-line exemption, `forget`, `maskedTurns`, confirmed actions left alone, `covers` with `withdrawn_actions`, spoken entries masked |
| S-8 | The spool import cleans only the read-backs the record names; no way to produce an unnamed one was found (reasoned) |
| S-9 | An input and `/end` at the same moment, with two withdrawals owed, can drop the second if it fails (reasoned; not fixed) |
| CD-10 | An exact repeat of any tool sentence other than "I've asked the team to call you back" and "I've passed your ... to the team" is now said again when the model repeats it (fixe L-1: never drop a safety instruction) |

## 2026-11-22: this round, simulation only

Caller ID is not authority on the public list, move, and cancel tools (D-081). A card split
across the call, including a glued digit word, is redacted before a model request (D-082).
The reply judge defaults to Haiku on the Anthropic path. A local OpenAI-compatible client
and an ElevenLabs adapter exist and are tested with a fake network. The inspection UI has
a desk for computer-use approvals. Production startup refuses to migrate. `.env.example`
lists the current variables. Hermes Agent is not installed (D-080).

Not proven: a real phone call, a live model evaluation, a restore onto a deployed
database, and the container image actually starting. Hosted CI has still not completed a
job on this account. The unmerged `w3/policy` lane and `lane/speech` were not merged.
`wip/round2-remediation` was not merged.

## 2026-11-24: the finishing lanes

Six builder lanes, one fix-up lane (`int`) and two fix lanes (`fixa`, `fixb`) finished the features on 2026-11-24 (plan: `docs/superpowers/plans/2026-11-24-finish-features.md`; independent review: `stages/07_review/output/2026-11-24-finish-lanes-review.md`; merged in `lane/f-final`). **Layer for everything in this section: implemented and tested in simulation** (scripted or stand-in models, PGlite, local fakes; a throwaway PostgreSQL 17 for L7 only). **Never** a real model, call, message, browser walk, microphone, real click on the Mac, or a deployed database. The whole suite was not run by any lane (six lanes shared one computer); the coordinator's gate is `pnpm ci:local --record`, run alone. Row ids FL-n are new in this section; "state" says what is open or unproven.

### Lane `turns` (`docs/sessions/2026-11-24-lane-turns.md`; merged in `lane/f-final`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-1 | Never run with a real microphone, browser, voice or model. The echo of the page's own voice into the microphone (no headset) stops the voice; it resumes if nothing was recognised | open; use a headset |
| FL-2 | `renderForSpeech` runs only in the test phone's `POST /api/speak`. The owner voice app (`src/owner/http/app.ts`) and any carrier do not call it | open: on a real line, amounts, times and numbers reach the voice as written text |
| FL-3 | L-16 is narrow on purpose: other Latin-script languages reach the model, told to speak only the configured ones | open; measure on the first real-model run |
| FL-4 | `limit_close`, the "did not go through" line and the offer lines still promise a follow-up on a call with no number (L-20's residue) | open |
| FL-5 | An emergency script cut off by the caller is not read again unless they describe danger again | open |
| FL-6 | The heard prefix on the phone is an estimate (words weighted by length, digits more); it errs short, so a read-back is re-asked, not confirmed | by design; unmeasured with real audio |
| FL-7 | `tests/unit/receptionist/nothing_left_hanging.test.ts` failed 3 of 5 on this lane and on its base `e049ce2` | not re-run by the documents lane; lane `int` changed the code under it (FL-60 to FL-63); re-run before relying on either |
| FL-8 | Wide runs were stopped under load; `voice_loop_limits_cli` failed once at load 130 and passed alone (168 s). Items 5 and 6 of the log have no separate red run | open; the whole suite is the coordinator's gate |

### Lane `carrier` (`docs/sessions/2026-11-24-lane-carrier.md`, `docs/runbooks/carrier.md`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-9 | No real call or message has been made. Latency, voices, the vendor's acceptance of the TwiML and how it names what was heard are unobserved | unproven; needs Bobby's word, an account and a number (invariant 8) |
| FL-10 | That the WebSocket upgrade is signed over the `wss://` address comes from a third party's write-up, not the vendor's pages | unproven; wrong means the upgrade is refused (fails closed) and the first call finds out |
| FL-11 | Exactly-once between two delivery workers is proved on PGlite (one transaction at a time); the advisory lock and row locks never ran on a PostgreSQL server | unproven; run `pnpm test:pg` coverage for it |
| FL-12 | `pnpm deliver` was not run as a process against a database; `pnpm carrier` was started by hand on loopback with made-up settings only | partly observed |
| FL-13 | The vendor documents no idempotency key for SMS; one row, one send is this system's own rule | accepted; a crash gives `unknown`, never a second send |
| FL-14 | WhatsApp has no templates: a message outside 24 hours of the person's last one comes back refused | open |
| FL-15 | A voicemail's audio stays at the phone company and has no transcript; photos in texts are not fetched | open |
| FL-16 | Calls live in one process's memory; after a restart a caller still on the line hears the fallback and is spooled | open (same as L-02) |
| FL-17 | A person who texted STOP gets no replies until the owner records an opt-in, even after START (E-23); "cancel my visit" reads as an uncertain STOP and holds replies until the owner clears it | open |
| FL-18 | A number the provider says does not exist is not marked on the contact; there is no admin page for approvals or deliveries (`pnpm deliver --list`, `--waiting`, `--approve <id> --by <name>`) | open |
| FL-19 | The owner alert's text holds no number and no word of the call (ruling 12) | open question for Bobby (Q-51) |
| FL-20 | The runbook said the first call adds migration 0012; the carrier's migration is `0014_carrier` | corrected in `docs/runbooks/carrier.md` by the documents lane |

### Lane `website` (`docs/sessions/2026-11-24-lane-website.md`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-21 | Nothing sends: the replies to forms are drafts pending approval; follow-ups stay SIMULATED | by design until the carrier is on |
| FL-22 | No one has looked at the pages in a browser; the chat script was run only through a syntax check and its server routes | unobserved; Bobby's walk |
| FL-23 | The chat does not stream (the text route does not) | open |
| FL-24 | HEIC photos are refused; a picture is re-packed without its metadata, not re-drawn, so what is in the pixels stays | open |
| FL-25 | A lead made by a booking stays `new`; a visit's time is not the job's timing | open |
| FL-26 | The registry's proof scenarios `auto_f16_*` and `auto_f26_*` do not exist, so those entries stay `exists: false` | open |
| FL-27 | A machine with many addresses can still fill open times up to the total limits; limits and form cookies live in one process's memory and restart from zero | open |
| FL-28 | Calendar feed text follows RFC 5545 but no real calendar program was tried | unobserved |
| FL-29 | Booking links cannot be revoked one by one; changing `SITE_LINK_SECRET` ends all (ruling 8) | accepted; FOR BOBBY TO CHECK |
| FL-30 | Booking, `/visit`, the chat token and photo parsing had no second reader in the lane | partly covered by the independent review (H and M findings); the site's photo and chat code were read in part only |

### Lane `office` (`docs/sessions/2026-11-24-lane-office.md`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-31 | Nothing is sent: an outbox row waits for a messaging provider nobody has connected | by design (the carrier's side: FL-9 to FL-20) |
| FL-32 | No agent was run against a live model with the office tools; no page was looked at in a browser | unobserved |
| FL-33 | `auto_x_invoice_reminder_no_payment` (a caller offering a card in reply to a reminder) is not built; the invoice reminders' switch is a button on `/invoices`, not part of the 30-function switch approval | open; registry says `partly_built` |
| FL-34 | Photos: no resizing, no removal of location data, no upload from a telephone or an agent | open |
| FL-35 | An agent cannot pass on a supplier's email or text, only a captured call or the owner's words; the supplier link hint reads telephone numbers only | open |
| FL-36 | Estimates do not expire by themselves; deposits' tax timing, deposit defaults, payment terms, markups and tax are the owner's to give | open question for Bobby (Q-52, Q-53) |
| FL-37 | Approving a message that carries a price to a customer: approvals showed counts, not prices, and office messages could never leave (H1, H3, M1 to M5 of the independent review) | closed in simulation by lane `fixa` (see FL-64 to FL-69) |

### Lane `resale` (`docs/sessions/2026-11-24-lane-resale.md`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-38 | The Anthropic stock describer never ran against the provider, only a local fake server | unproven; needs `ANTHROPIC_API_KEY` and Bobby's yes each time |
| FL-39 | The test drive's spawn order for the resale desk was not run in the lane; its seed is tested on PGlite | unobserved |
| FL-40 | No page was walked in a browser (the login is Bobby's) | unobserved |
| FL-41 | Photo metadata (EXIF, place included) is not stripped: an export carries the photo as added, and a description request sends it | open; look at an export before posting by hand |
| FL-42 | A lapsed hold is given back when the desk is read by the agent, when a request is decided or when the owner presses the button; there is no timer | open |
| FL-43 | The check of an offer against the buyer's words reads amounts, not meaning ("I paid $80 for mine" contains 80); the owner sees every reply before it goes anywhere | accepted |
| FL-44 | Margins are before returns; with tax unknown a sale has no total, no net and no margin | by design (R10); FOR BOBBY TO CHECK |
| FL-45 | Someone the owner never ties to a contact who writes from new addresses gets a new ladder; only the product's cap stops a row of them | open |

### Lane `ownerside` (`docs/sessions/2026-11-24-lane-ownerside.md`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-46 | The runtime-role change for the owner agent's tables (item 8) was edited, not run, on a real PostgreSQL in this lane; `pnpm db:grant-runtime` must be run again on every database that already has a runtime role | open; fixb's `pnpm test:pg` run covers part (FL-70 to FL-78) |
| FL-47 | Once the owner agent is used, `retention:purge` and `contact:delete` must run as the owner role; as the runtime role they fail closed on its tables (`docs/database_roles.md`) | by design |
| FL-48 | A real model answering practice calls, the assistant using the new tools with a real model, and speech on the page: never run | unproven |
| FL-49 | `pnpm admin` reads the client's business file; on the test drive the Unanswered page shows the client file's "said now" | superseded by fixb's `ADMIN_BUSINESS_CONFIG` for the test drive only (lane `fixb`, L1) |
| FL-50 | The interview asks 19 questions; prices, taxes, scheduling rules are written with `propose_fact` and a JSON value, or by hand | open |
| FL-51 | Practice calls ask for facts only; booking, read-back and messages stay with `pnpm eval:callers` | open |
| FL-52 | Two owner servers on one database were not tried together beyond the double tick in the tests | unobserved |
| FL-53 | `tests/integration/cli/w1_schema_gate.test.ts` "migrated only through 0003" fails; it pins three missing names and the base already has the follow-up tables | not made by this lane and not run on the base; probably among the nine tests of lane `int` (its helper `tests/support/schema_since.ts`); not re-run by the documents lane |
| FL-54 | `.env.example` was searched once with grep for two setting names, which the rule forbids; it printed nothing | recorded, no value read |

### Lane `owneragent` (`docs/sessions/2026-11-24-owner-agent.md` (the test-day builder, merged before the finishing lanes; D-087, D-088))

| Id | What is open or unproven | State |
|---|---|---|
| FL-55 | A live model, a real microphone, the voice box, real Chrome, real GitHub and the browser page in a real browser were never used with the owner agent | unproven |
| FL-56 | No real click, key or screen read by the Mac driver; Accessibility is not granted; the Swift helper's last-moment checks have no automated test (they need a real screen) | unproven; Bobby's to grant and try |
| FL-57 | The computer-use judge reads labels: a wrong label, a Latin-script language it has no words for, an unlisted word, a plain-looking click with an effect, typed text going where the focus is, an opened address carrying data, and text on screen talking the model into acts can all get past it (nine weak points in the log) | open; deliberately strict, so it asks often; FOR BOBBY TO CHECK (D-088) |
| FL-58 | The container driver and a login for the owner server beyond its per-run token are not built | open |
| FL-59 | Full gate and an independent security review of the owner agent were not run on 2026-11-24 | open; the coordinator read it and wrote none of it (not a security review) |

### Lane `int` (`docs/sessions/2026-11-24-lane-int.md`)

| Id | What is open or unproven | State |
|---|---|---|
| FL-60 | `APPEND_ONLY_TABLES` (`src/db/runtime_role.ts`) still names two tables; the append-only tables of 0008 (`job_events`, `quote_sent_events`, `message_opt_outs`, `follow_up_owner_events`) are guarded by triggers only, and the runtime role holds UPDATE on them | open; checked in the code 2026-11-24 |
| FL-61 | A call that dies with no end ever received and no pending proposal is not settled by the idle sweep; an unproven request on it waits for `/end` | open |
| FL-62 | A model that asks for the visit number in words and never calls the tool leaves nothing to read | open; the live session's "need was not recorded" task covers it only when the call recorded nothing else |
| FL-63 | A visit tool answered `unavailable` with the caller then hanging up files nothing of its own, as for a booking | open |

### Lane `fixa` (`docs/sessions/2026-11-24-lane-fixa.md`; findings H1, H3, H4, M1 to M6, L6, L9, L10, L12 (second half))

| Id | What is open or unproven | State |
|---|---|---|
| FL-64 | No real PostgreSQL run, no browser walk, no real send; migration 0017 was generated, not applied to a server | unproven |
| FL-65 | A message over the approval size limit (12,000 characters with its record) is refused in conversation; the owner releases it with `pnpm deliver --approve` or sends it himself and records it | open |
| FL-66 | A specialist already stored keeps its old text; the ready-made office and resale specialists are never overwritten | open; a stored one must be changed by hand |
| FL-67 | Who wrote a workspace file cannot be told, so every file counts as the model's; the owner's own price file goes in on the price book page | by design |
| FL-68 | `w1_owner_policy_boundary` "the real tree" ran past its 90 s guard under load (115 s, 125 s); passes with `--testTimeout=500000` | open; load-sensitive (D-069) |
| FL-69 | Two expectations (`admin_office`, `voice`) were brought up to date because approvals now name the contact | recorded |

### Lane `fixb` (`docs/sessions/2026-11-24-lane-fixb.md`; findings H2, M7 to M11, L1 to L5, L7, L8, L11, L12 (first half))

| Id | What is open or unproven | State |
|---|---|---|
| FL-70 | A photo file orphaned by a crash between writing it and filing its row is no longer swept (M7's price) | open |
| FL-71 | The two voice-loop tools still know only the old three caps (M9) | open |
| FL-72 | The briefing tools in `src/tools/owner/day_tools.ts` have the same fault as L11 (declared `read`, they harvest) | open; not touched by fixb |
| FL-73 | A migration's new table is writable by default privileges until `pnpm db:grant-runtime` runs again; preflight does not fail on a role that holds more than the public grants on an owner-only table | open |
| FL-74 | The admin's 12 write routes accept a request with no `Sec-Fetch-Site` header (Basic login still needed) | open |
| FL-75 | The counter of wrong visit numbers per address is in memory; a restart forgets it (the 30 a day are in the database) | open |
| FL-76 | No test drive was booted with the new environments, no browser walk, no real carrier or provider | unobserved |
| FL-77 | The third database role (the inspection server's `--office` role) is created by Bobby only | open question for Bobby (Q-54) |
| FL-78 | A reply asked for by submitting a form has a `consent_records` row; the engine's `message_consents` stays the owner's alone (E-23) | FOR BOBBY TO CHECK (D-097) |

### Lanes `fixc` and `fixd`

fixc: see its own section at the end of this file. fixd (`5200b51`, unreviewed): before a keyed or spoken card
completes, the model sees the digits already given, 12 or more in some groupings (older than this work; L-14
says 8 and is wrong); card digits in a phone number the model proposes are not withdrawn when the card completes
(untested); "it's 4" with no card word, then the rest, is not caught.

### The review's findings still open after the fix lanes

| Id | What | State |
|---|---|---|
| FL-79 | The independent review did not look at the turns lane (receptionist, brain), `evals` and practice content, admin page rendering, `office_actions` and `resale_actions` bodies, `money.ts`, the voice box, the Mac driver, the shell, describer prompts, `carrier/keypad.ts`, `heard.ts`, `documents.ts`, `brain.ts`, `twilio/protocol.ts`, or card redaction on every office and resale field | not reviewed; no real PostgreSQL run, concurrency test or browser walk either |
| FL-80 | The registry (`src/domain/automations/registry.ts`) still says `not_built` for 19 entries and `partly_built` for 9 while the engine runs 26 triggers (`run/runnable.ts`) | open: its `status` and `status_note` fields were not updated by any lane; the code wins |
| FL-81 | `docs/status/gate_runs.jsonl` ends at `bb9afd1` (2026-11-23). No gate has been recorded for any 2026-11-24 commit | open; RESUME-PROMPT has a place for the result |

## 2026-11-24: fixes after the independent drive (lane `f-fixc`), tested in simulation only

Nothing on a call asks for consent to reminders, so a visit booked by phone gets none until the owner
records consent; the test drive alone can record a labelled fictional one. A caller whose number
another record holds gets a visit on a separate record and no written message; asking for one still
answers differently for such a number. A merge of the two records is the team's, by hand. The test
drive's check of who holds a port needs `lsof` and `ps`; without them it starts nothing. Site limits
are counted in the memory of one process.

## 2026-11-25: after the full suite on `2e57c2c` (lane `f-fixe`), tested in simulation only

| Id | What is open or unproven | State |
|---|---|---|
| FL-82 | `pnpm deliver --approve` as the runtime role is refused by the database (42501, nothing changed) and works as the office role: seen on a PostgreSQL 17 server by `tests/postgres/deliver_approve_role.pgtest.ts` (2 passed, 2026-11-25; that file alone). It shares a command with the sending worker, which a stranger's messages reach; a command of its own would part them | the refusal is proven and documented (`docs/database_roles.md`); the split stays open |
| FL-83 | A spoken approval says the bound record's fields too, so a visit's customer is named twice ("With: Pat Example", "recipient name: Pat Example") | open; wording only, nothing is dropped |
| FL-84 | The purge race test `w1_purge_activity_race` booted one database per statement of the erase in one test, on its 90 s limit | closed by the test author (`8582747`): one test per statement, 54 passed in 105 s at load 124, the normal limit |
| FL-85 | A model that repeats a tool's words in other wording ("The team will call you back.") is heard after them | open by choice: only the same sentence is dropped |
| FL-86 | An amount of the owner's counts when it is a whole amount and the words around it, in his whole message, are a plain statement of a price from a closed list of shapes (`src/domain/office/price_statement.ts`, `plainly_said.ts`; N-7, M-1, M-2, L-1). Anything else is refused and he is asked, so some plain sentences are refused ("It's not urgent and the deck is 500", "500 no more", "Ask for a deposit of 500"). It does not know whose price it is or what a thing is: "His budget is 500", "The other quote is 500", "The old deck is 500", "Cancelled: deck 500" and "The stairs are 500" for a deck line pass, and so do "500 for members" and a change of mind in words it does not know ("I was joking"). The last statement about the same thing wins; one that begins with "now" is a new price, and words before it still state the old one (an existing test). English only. The total is still the owner's yes | open by choice; tested in simulation |
| FL-87 | A supplier's words (`supplier_words.ts`) are still judged on the excerpt alone, so "not" can be cut from them, and a number cut in two; they set no price of ours. Tax words are tied to the item by its name, the sentence beside its price, or nothing else being priced: a message of its own that says "tax exempt" and names nothing counts for any item of the conversation that has a stated price | open |
| FL-88 | Erasing a contact finds the number with any spaces and marks, with or without its own country's code, and said digit by digit ("oh", "double five"). Not found: pairs said as one number ("four sixteen five fifty five oh one twenty three"), a local number without its area code, a number split by other words or by `*` `:` `\|` `~`, full-width digits, one after a money sign, one for a number kept with under 7 digits. Another country's number stays when its code follows "+", "00" or "011". Taken although it may be something else: the same digits with only spaces or marks between them, also before a unit ("5550123 dollars" for a 7 digit number), and a longer number whose marks set them apart ("416-555-0123-4567", "IBAN 12 4165 5501 23") or that is said in words. Cost: the review measured 7 to 11 s for 10,000 rows on PostgreSQL 17. Only the owner's reminders, proposed facts, spoken lines and unanswered questions are searched this way | open by choice; tested in simulation |
| FL-89 | The test drive's made-up consent names its visit in `message_consents.recorded_by` (no column for it). It covers messages whose source is that visit record, in the engine's own simulated outbox only: a visit moved to another time is a new record and needs a new press, and one pressed before this change covers nothing. The delivery worker ignores it outright, whatever the source or the settings, a taken-back one too (M-5). The owner agent's consent list still shows it as a service consent without its label | open; test drive only |

### The second security re-check (`34cfe77`), read by the reviewer and not run

| Id | What is open | State |
|---|---|---|
| FL-90 | R2-1, Medium: "The deck is 500 in US dollars", quoted by the model without its last words, is accepted as 500 in the business currency. He hears the total before he approves | open |
| FL-91 | R2-2, Medium: "The deck is 500. Actually the price is 550." still states 500 for the deck (a correction by a general name) | open |
| FL-92 | R2-3, Medium: "The deck railing is tax exempt" also exempts an item called "The deck" (an equal first word is taken as the same item) | open |
| FL-93 | R2-4, Low: a card ending in a short part after an aside ("5425 2334 3010 99", "one moment please", "03") may stay stored; so may the first part behind ten two-digit inputs | open, D-101 |
| FL-94 | R2-5, Low: "The deck is 500 to six hundred" states 500; only a range in digits is refused | open |
| FL-95 | R2-6, Low, the owner's own text only: a crafted sentence makes one pattern of `price_statement.ts` very slow (`a flat` repeated) | open |
| FL-96 | R2-7, Low: each amount cuts the message into statements again; an 8,000-character price list has not been timed | open, not measured |
| FL-97 | R2-8, Low: erasing a contact no longer finds a `phone_raw` written "416:555:0123" | open |
| FL-98 | The bodies of inbound text and WhatsApp messages are stored as they came (`recordInboundMessage`): a whole card number sent that way would be kept. Read in the code, not run. The carrier is off, so nothing real has arrived | open; a fix is proposed to Bobby (D10). It must be closed before any carrier number takes messages |

CD-2 also covers the task written at the end of a call: a false card masks a true phone there too.

## 2026-11-25: the follow-up clock (lane `w1-f02`, F-02), tested in simulation only

Proof: `node_modules/.bin/vitest run tests/unit/follow_ups/clock_loop.test.ts tests/integration/cli/clock.test.ts
tests/integration/services/heartbeats.test.ts` (PGlite, fakes) and, on a throwaway PostgreSQL 17 server,
`tests/postgres/clock_lock.pgtest.ts`, `clock_process.pgtest.ts`, `heartbeats_role.pgtest.ts`, `heartbeats_race.pgtest.ts`
(24 passed, 2026-11-25). Log: `docs/sessions/2026-11-25-lane-w1-f02.md`. Runbook: `docs/runbooks/operations.md`, section 12.

| Id | What is open or unproven | State |
|---|---|---|
| FL-99 | Any database role that can connect, the public one included, can hold the clock's advisory lock and keep the clock from starting. Fails closed: the clock says another one is running, the pages say "The clock is not running" | open, named 2026-11-25 |
| FL-100 | An outage at the moment the clock first records itself prints "this database role may not record the clock's run; connect as the office role", though the role may be right; a starting `pnpm deliver` names its migration and grants in the same case. Both refuse and stop; neither case has a test of its own | open, named 2026-11-25; the runbook says to check the database first |
| FL-101 | `src/cli/testdrive_follow_ups.ts`: its wiring is tested since fix round 1 (`tests/integration/cli/testdrive_follow_ups.test.ts`: the real `main` with the server, port, signals and exit faked); the reviewer ran the real process once on a throwaway server | closed in simulation (F6) |
| FL-102 | If the heartbeat cannot be written for more than 15 minutes the pages say "The clock is not running" while passes go on; the process's own screen says `clock: heartbeat_failed` each time | open by design |
| FL-103 | Nothing restarts the clock: after a database restart, a lost session or a crash a person starts it again. The pages say it is not running after 15 minutes | open; a deployment matter (C2) |
| FL-104 | The worker records `off` from its own settings; `pnpm carrier` sends the text replies from its own. *Fix round 1:* while any real send (the worker's or the carrier's) was attempted in the last ten minutes, or the ledger cannot be read, the pages say "Sending: not known" and not "Test mode". **What is left:** ten minutes after its last reply, a carrier that may still send reads as test mode again | narrowed (C3, F3; `admin_follow_ups.test.ts`); settle before `CARRIER_TEXT_REPLIES` is on anywhere real, and give both the same settings |
| FL-105 | A row queued earlier whose function is still on gets an outbox row dated when a late clock carries it out. *Fix round 1:* a row whose queue row was made before `DELIVERY_SINCE` is never a delivery candidate, whatever its outbox date; it stays in the outbox, unsent, and nothing on a page says so. A row queued before that date and approved today never goes either, and the dry run does not list such rows | closed as a way to send (C5, F2; `delivery/follow_ups.test.ts`); the cautious answer to Q-63, Bobby's to change |
| FL-106 | A hold raises its owner task on every pass: one closed without clearing the hold (a "may be a STOP") comes back within a minute, with a new audit row each time | open (C6); F-03a must handle "Done" on these |
| FL-107 | Every process on the public role (brain, site, carrier, deliver) may write the worker's heartbeat row: one taken over could claim `off` while the worker sends, or `on` | open; accepted limit, `docs/database_roles.md` |
| FL-108 | *Fix round 1:* `off` never goes over `on`, however old, so a sleeping sender, failing heartbeats, two computers' clocks or a long pass no longer bring "Test mode: nothing is sent" (F1; `heartbeats.test.ts`, `delivery/cli.test.ts`, `heartbeats_race.pgtest.ts`). The cost: once a worker has sent, it reads "Sending: not known" when silent, until the owner role deletes the row with every sending program stopped (runbook, section 12). Deleting it beside a silent sender would bring the fault back | closed; the cost is open by design |
| FL-109 | The outbox rows carried the fixed label "SIMULATED, NOT SENT" also when the delivery worker sends from them. *Join, 2026-11-25:* on the owner's pages the one label is "Prepared" in every state; the test drive's page (4311) keeps its own words, no worker runs there | closed on the owner's pages |
| FL-110 | In the test drive the pages read "Sending: not known": no delivery worker runs there (ruled, C4) | by design |
| FL-111 | *Join:* every page but Automatic messages, Waiting and sent and one message says "Sending: not known" at its foot, also when those three say more. Home does not show the line yet; the two existing pages do (C8) | open; UI-03 |
| FL-112 | Not run against a deployed database, through a pooler, or for longer than a test; the real-server proofs use a login that switches role by a start-up option, not a login of its own | unproven |
| FL-113 | A `pnpm deliver` from code older than migration 0018 that is still running records nothing and sends. Stop every old worker at the upgrade | open; runbook, section 12 (F1) |
| FL-114 | A clock without the same `SITE_LINK_SECRET`, or on another business file than `pnpm admin`'s `ADMIN_BUSINESS_CONFIG`, writes other words from the same record, and the worker then never sends them; the business file is read once, at start | open; fails closed; runbook, section 12 (F7) |
| FL-115 | Two passes at once (the clock and "Run now") can each raise the same owner task: a duplicate task, never a message. Older than the lane | open (F8) |
| FL-116 | `UPDATE` on the heartbeat table lets the public role `LOCK TABLE` it: heartbeats then fail and the pages say they could not read. The same power as on the 25 other tables | open; goes with FL-99 and FL-107 (F8) |
| FL-117 | The test drive's follow-ups process: a close that fails after a signal is not caught (an unhandled rejection of a local tool), and a clock that lost its lock there is not started again; the page's button still runs it | open (F5, F8) |
| FL-118 | A pass that ended no row and threw on every row it took is a failed one; one row ended beside any number of errors still makes it a good one on the page (the count is on the screen and on record). One poisoned row alone never slows the clock (the re-check ran it: 60 s); three or more due a minute apart, with overlapping leases, take the waits to ten minutes while they last, and any row that ends resets them | open by choice (F8) |
| FL-119 | *Join, 2026-11-25:* the label part is gone (one label, "Prepared", FL-109), and the page of one outbox message reads `readRunning` too. Before it: "Sending: on" drops the "SIMULATED, NOT SENT" words on Functions and Follow-ups only: they stay under "Sending: not known", when a worker may have sent, and on the page of one outbox message always. The evidence of FL-104 is one read of the whole ledger per page, with no index for it; not measured on a large one | open (F3, F4); UI-02 changes the label. Gate before `DELIVERY_FOLLOW_UPS` is on anywhere real: the pages read each row's own delivery record |

## 2026-11-25: the owner's pages, shell and look (lane `w1-ui02`), implemented and tested in simulation only

| Id | What is open or unproven | State |
|---|---|---|
| UI02-1 | Layout (320, 390, 1440), contrast as computed in both themes, control heights and a real Tab walk were seen only in this Mac's headless Chrome, on static preview pages with example data, a made-up hostile call and the owner's page filled as its script fills it: `npx vitest run tests/integration/cli/ui_preview.test.ts` (44 passed, 0 skipped). Safari, an iPhone, a screen reader and a signed-in walk were not seen | open; the signed-in walk is Bobby's |
| UI02-2 | The preview holds a record page of each kind (estimate, job, change order, invoice, supplier, stock, inquiry) and their forms, with made-up rows, and the two pages of the clock in four states (not running, test mode, sending on, late; not the unreadable one). Not in it: print sheets, photos, the outbox message page, an assistant task page | open |
| UI02-3 | The layout checks are skipped, and say so, where Chrome is not installed | open by design |
| UI02-4 | Responses are not compressed; "under 60 KB" is the gzip of the body, not what is sent (C6) | open; F-07 |
| UI02-5 | Automatic messages, Waiting and sent and the page of one message say what the worker recorded (`readRunning`); every other page says "Sending: not known". A message that was made is marked "Prepared" in every state, which is no claim that it went or did not | open; UI-03 (FL-111), F-04 |
| UI02-6 | "Waiting and sent" and the resale pages still ask for ids (C9). Every box now has a visible name; amounts are typed in cents ("2500 is 25.00"), so 25 typed for 25.00 records 0.25. An exact time on Inquiries and Stock is typed with its zone, as the handler needs | open; offers lane |
| UI02-7 | Names written by services are shown as they are: the list of automatic messages says "patient" in places (`owner_name` in the registry) | open; not this item |
| UI02-8 | A call printed with Details closed shows them through `::details-content`; seen in Chrome only | open |
| UI02-9 | On a phone long lists are still long, and Shop's tabs take two lines | open; a later lane |
| UI02-10 | A draft invoice says "Still open: 0.00" until it is issued; older than the lane | open |
| UI02-11 | A task's body shows addresses with ids ("/suppliers/11f6..."): text a service writes (R-6) | open; older than the lane |
