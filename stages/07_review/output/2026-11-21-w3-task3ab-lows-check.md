# Wave 3 tasks 3a and 3b: check of the Low-findings fix round (T3-3 to T3-9, O27, O38)

Date: 2026-11-21. Role: verifier. I wrote none of the code or tests under check.
Under check: `13fc66d` on `w3/policy`, lane `var/wt/w3`. Its parent `e9fe722` holds the review.

**Stopped early.** The owner asked for a safe pause partway through the mutation step (item 7).
This report gives the evidence gathered up to that point. The mutation step is incomplete, so the
verdict is **INCOMPLETE** (see the last section).

## How I worked (layer: tested in simulation, in a copy; PostgreSQL on the local test server)

- Probes ran in a real copy of HEAD (`git archive`):
  `.../scratchpad/lows.m69C`, with `node_modules` symlinked from the lane.
- A second clean copy was used for the suites: `.../scratchpad/lows2.9ayF`.
- `...` is `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386`.
- The lane was not changed: `git status` is empty and HEAD is still `13fc66d`. No `.env*` file was
  opened.
- **Rule breach, disclosed.** While stopping I ran one `pkill -0 -f "lows.m69C"`. Signal 0 only
  checks whether a process exists and changes nothing. Even so, it addresses processes by
  pattern, which the rules forbid. No other process was signalled. Background runs were stopped
  only through their task ids.
- The stopped mutation run had left one mutant (V12) in the copy's `src/config/business.ts`. I
  restored the file from a fresh `git archive`. Now `diff -rq` of `src` and `scripts` against HEAD
  is clean.

Probe files (all in `lows.m69C`):

| File | What it covers |
|---|---|
| `tests/probe_lows/p1_registry.test.ts` | registry faults F1 to F6 |
| `tests/probe_lows/p2_call.test.ts` | whole calls C1 to C7 and R1 to R5 |
| `tests/probe_lows/p3_yaml.test.ts` | 14 hostile files, each through the real loader under `runCli` in a child process |
| `tests/probe_lows/yaml_all.ts` | every YAML file in the repository |
| `tests/probe_lows/p4_kept.test.ts` | import forms against the boundary rule |
| `tests/postgres/probe_lows.pgtest.ts` | the PostgreSQL probes |

Observations are in `.../scratchpad/p1.out`, `p2.out`, `p2b.out`, `p3.out`, `p4.out` and `pg.out`.
The mutation runner is `.../scratchpad/lows_scripts/mut.py`, its mutants are in `mutants.json`,
and its output is in `.../scratchpad/mut.out`.

| Check (item 8) | Result |
|---|---|
| Every `w3_*` test file (31, not counting the `.pgtest` files) plus `import_boundaries_rules`, in the copy | 32 files, 442 passed |
| `tests/integration/tools`, `tests/integration/services`, `tests/e2e` (clean copy 2) | 116 files, 1,398 passed |
| `pnpm lint` / `pnpm typecheck` (copy 2) | exit 0 / exit 0 |
| `pnpm -s boundaries` (lane, read-only) | `import boundaries: ok` |
| `tests/security` (lane, read-only) | 20 files, 871 passed |
| My PostgreSQL probe | 4 of 4 passed |

## Per finding

### T3-3: CLOSED as the review scoped it (the reduction); the commit message overclaims

The reduction never throws now. Evidence from P1 and P2:

- **Every task insert fails (F1, C1).**
  - The caller hears `not_completed`.
  - The invocation is stored as `error/internal` with that line.
  - The audit holds `tool_failed`, then `tier3_task_failed {tool_name, error_class, follow_up_written:false}`, then `tool_executed`.
  - No sentinel reaches any row.
  - A replay with the same id returns the stored failure. It still does once the trigger is dropped. It is never `duplicate_in_progress`.
- **Only the callback insert works.** The H1 task "A request did not go through on the call" backs the line (the round's own test, re-run).
- **Only the change-notice insert fails (F2), or only the `appointment_change_requested` audit fails (F2b).**
  - The caller hears SL-2: "...passed your request to the team".
  - This is backed by the registry's `follow_up` fallback task "A caller request the team must handle: cancel_appointment".
  - So SL-2 can be heard with no change-notice task, but never with no task at all.
  - I take that as by design: K-01's fallback is an owner task. It is noted for Bobby below.
- **The `tier3_task_failed` audit fails too (F3d).** The failure is still closed and nothing throws. There is then no `tier3_task_failed` row at all.
- **The tool resolves each of the following (F5):**
  - `null`, `undefined`, `7`, `"ok"`;
  - `[]`, an array carrying `data`;
  - a rejected `Error`, a rejected string;
  - a Proxy whose every trap throws;
  - a `speak` object with a `toString`;
  - a thenable.

  Each one gives the owner-task outcome with the fallback task, a completed invocation, an
  identical replay and no sentinel.
- **A getter on `data` that throws.** The result is `not_completed` plus the H1 callback task.
- **A getter on `speak` that throws.** The fallback task is already written, then `not_completed` and the H1 task follow. That leaves two tasks, and a "didn't go through" line for a request that does have a task. Information only.

**What a replay answers after the fault is gone:** the stored failure, with no retry (F1). The
traces left behind:

- the H1 callback task, when it could be written, naming the tool;
- the `tier3_task_failed` and `tool_failed` rows;
- the invocation row with its arguments;
- the transcript.

When the H1 task exists, that is enough: the owner reads the transcript. When it does not, see N1.

A **new** tool-call id after the fault does run again (F1 "fresh"). It writes the change notice,
but it speaks the variant "I've passed that to the team **as well**". The cause is that
`countCompletedInvocations` counts the failed invocation. See N4.

**Not closed, outside the reduction (the commit message says "never leaves an invocation in
flight"):** see N2.

- When `completeInvocation` itself fails (F4, C4), the residue is:
  - the change-notice task, written and open;
  - `task_created` and `appointment_change_requested`;
  - the invocation row at `status: error`, `result: {status: "in_progress"}`;
  - no `tool_executed`.
- `execute` throws `DrizzleQueryError`. Through a whole call: `session threw: DrizzleQueryError (P0001)`, and the caller hears nothing after the greeting.
- A replay answers `duplicate_in_progress` for good, also after the fault is gone. A fresh id works.
- When the `tool_failed` audit insert fails (F3, F3b, C5), the result is the same: it throws, the row is stuck, the session throws, and there is no task and no spool.
- When only `tool_executed` fails (F3c), the invocation is completed and the replay is correct, but the session throws.

### The promise "Someone from the team will follow up": FOR BOBBY TO CHECK

These are the cases where the line is spoken and no task exists afterwards, each proved by a
whole call (P2):

| Case | What exists at the end | What catches it |
|---|---|---|
| C1: every `tasks` insert fails for the rest of the call, caller said 3 or more words | no task | the spool: finalize fails on the review task, reason `finalize_failed`, 5 turns |
| C2: the fault is gone by the end, no other record on the call | the review task "Review call: the caller's need was not recorded" | that task |
| **C6: `tasks` refused for the whole call, every caller turn under 3 words** ("Cancel appointment.") | **no task** | **no spool** |
| **C7: as C6, but the fault lasts only for the tool's turn** | **no task** | **no spool** |
| **C3: the fault lasts only for the tool's turn, and the call already has another record** (a `request_callback` task) | only the unrelated "Callback requested" task | nothing for this request |

In C6, C7 and C3, the only traces are the `tier3_task_failed` audit row and the transcript.

The two lines for Bobby:

> The line "Someone from the team will follow up" is spoken even when no follow-up task could be
> written. If every caller turn was under three words, or the call already had any other task,
> lead or appointment, nothing else picks the request up: no task and no spool, only an audit row
> and the transcript.

### T3-4: CLOSED for `one_proposal_per_turn`. The other refusals are unchanged, and none leaves the request with nothing

| Refusal | Task? | Evidence |
|---|---|---|
| `one_proposal_per_turn` | yes: the fallback task, fixed body, nothing spoken | R1, and the round's e2e test |
| `proposal_not_open` | cannot arise for tier 3 (the reduced result is never `needs_confirmation`) | code reading |
| tool-call limit | no task for the dropped call; `closeForLimit` writes "Callback: call closed (limit reached)" | R3 |
| spool mode | no task; in spool mode the model is not called and the spool holds the turns | R4 |
| an unknown look-alike name (`"cancel_appointment "`, `Cancel_Appointment`, `cancelAppointment`) | no task (`tool_unknown`); the end-of-call review task appears only when the call has no other record | R2, R5 |
| `invalid_call`, `tool_call_id_reused` | unchanged: no task (the ids come from the provider) | code reading |

**Flooding.**

- R1: 50 refused `cancel_appointment` calls in one call gave 1 fallback task, 1 `task_created` and 50 `tool_call_refused` rows.
- R2: 50 refused calls mixed across the three tools and two junk names gave 3 fallback tasks.
- So refused calls cannot flood tasks. The bound is one open task per tier-3 tool name per call, renewed only if the owner closes it during the call.

A refused request that the model makes again after the read-back leaves two tasks (the fallback
and the change notice). Information only.

### T3-5: PARTLY closed

What holds:

- An urgent or callback task of the call is refused, and so is a closed change notice (the round's tests, re-run).
- Another call's task is refused (the existing O07 pin).
- Mutant V07 (the open-status filter removed) is killed.

What does not: the kind list accepts `follow_up`. In F6, a tier-3 tool that returned **another
writer's** open `follow_up` task of the call ("Some other follow up") had it kept, and no request
task was written. Real writers of `follow_up` on a call include:

- `ended_turn.ts` ("The call ended while the assistant was answering...");
- `settle_details`.

Mutant **V06** (`follow_up` removed from `TIER3_TASK_KINDS`) **survived** all 34 files. The
registry's own fallback has a fixed title, so `open_kind_and_title` finds the same row anyway. The
entry is therefore redundant, and it is the only thing that opens F6. See N3.

### T3-6: CLOSED

- After `done` or `cancelled`, a repeat opens a new task. `in_progress` is updated, not duplicated (the round's tests, re-run).
- Mutant V08 (the status filter removed from the open match) is killed.
- **Two concurrent requests of one call** (my PostgreSQL probe P3, read committed, both held on the call row and then released):
  - both succeed, with one task;
  - after the task is closed, two concurrent repeats give exactly one new open task.
  - `lockCall` (`for no key update`) is the first statement of `upsertTaskForCall`'s transaction, so it covers this path.
- Other writers are unchanged: the only change is `match !== "kind"` inside the `match !== "none"` block, so it affects only the two title modes. The kept services' upserts are byte-identical (see T3-9).
- **The same probe under a `repeatable read` default:** two open duplicate tasks, and after closing, two more. This is the T3-7 class on every `upsertTaskForCall`, and it predates the round. See N5.

### T3-7: CLOSED

- My PostgreSQL probe P1 used a `serializable` database default, confirmed by `show`. Two racing starts gave `[1, 0]` and one row.
- P2: inside a transaction, `auditConfigCoercions` and a direct `inReadCommittedTransaction` both reject with `ServiceError` "an isolation level can only be set on a new transaction". Nothing is written, and the next start outside writes its row.
- Callers: `auditNotes`, which is reached only by `auditConfigCoercions`. Its callers are:
  - `prepareServices` (`input.db: Database`, the commands' start);
  - `simulator/runner.ts` (`handle.db`).

  Both pass a pool or database, never a transaction, so the refusal cannot happen at start. If it
  ever did, the start fails closed.
- The round's own `w3_t3_coercion_isolation.pgtest.ts` was run by the coordinator (4 of 4). Mutants V17 and V18 (the refusal and the isolation option) were **not reached** before the pause.

### T3-8: CLOSED

- **Every YAML file in the repository (122)** passes the new reader's rules (`parseDocument` with `stringKeys`, errors plus warnings), and each gives JSON identical to the old `parse`. That covers:
  - `config/business`;
  - `evals` (scenarios, demo business, calibration, rubric, prices, allow list);
  - `references`;
  - `tests/e2e/fixtures`;
  - the held-out fixtures;
  - the workflow and lock files.
- `config/business/business.yaml` and `evals/demo_business/business.yaml` load through `loadBusinessConfig`. The 52 fixture `setup.business` blocks all pass `parseBusinessConfig`.
- **The side effect of `stringKeys`.** `~: 1` and `null: 2` now give the keys `"~"` and `"null"`. Before, both became `""`, and the second silently overwrote the first. `0x10` and `1e3` keep their text (before: `"16"` and `"1000"`). No shipped file changes. A bare `~` key in a business file is refused by the schema as `(key)`, with no file text.
- **Fourteen hostile files, each in a real child process under `runCli`:**
  - an unresolved tag;
  - an unknown directive;
  - a collection key;
  - an unknown sentinel key;
  - an alias bomb;
  - an undefined alias;
  - a duplicate key;
  - a tab indent;
  - `!!binary`;
  - several documents;
  - a merge key;
  - a 1 MB tagged value;
  - `%YAML 1.1`;
  - a `~` key.

  Every one exits 1, stdout is empty, stderr is exactly one line, and no sentinel appears. The
  line is either the "not valid YAML (line N)" form or the existing "Correct these settings in it:
  <paths>" form.
- **The edited `w3_yaml_warning.test.ts`.** Its sentinel, empty-stdout and no-"warning" checks are kept. Only the expected one-line form changed, because those files now stop at the parse step. That is a fair consequence, not a weaker test.

### T3-9: CLOSED

- **Bodies.** `diff` of the old `appointment_changes.ts` lines 109 to 351 against the new `appointment_changes_kept.ts` lines 28 to 270 is empty (exit 0). Seven declarations moved byte for byte: the five named in the review plus `changeNotice`, `audit`, `NOT_YOURS` and `ChangeError`. Only the imports and the header comment differ.
- **Import forms (P4: 4 public roots × 14 forms, plus 5 more).** Each of these is refused with `public-no-kept-change-services`:
  - static, side-effect, `import type`, inline `type`, namespace;
  - `export *`, `export {}`;
  - dynamic `import()` with a literal or a template;
  - a path that walks around (`services/../tools/../services/./`);
  - a `.ts` extension, a case variant;
  - `import.meta.resolve`;
  - a `cli` file that imports a public root;
  - a package.json `imports` alias `#kept`;
  - a symlink alias;
  - a self-package export;
  - a four-step chain through the registry, a re-export and a namespace import (reported once, at the edge).

  A computed dynamic import is refused by `non-literal-load` instead.
- **The three edited tests are fair.** `booking.test.ts` changes only the import path. `w3_tier3_owner_task.test.ts` reads the kept file for the two exports. The rules fixture adds the new rule's violation and near-miss.

### O27: CLOSED

`w3_t3_coercion_call_row.test.ts` pins that a coercion row with a call id is ignored. It passes in
the copy. I did not re-run the mutant itself.

### O38: CLOSED

`w3_t3_task_of_call.test.ts` "O38: only data.task_id is read" passes in the copy. I did not re-run
the mutant itself.

## New

### N1 (Low; invariant 7; for Bobby) "Someone from the team will follow up" with nothing behind it

**Reproduction.** In C6 and C7 (`p2_call.test.ts`), a trigger makes `tasks` inserts raise, and the
caller says only "Cancel appointment." and then "Thanks."

- The caller hears `not_completed`.
- At the end there is no task and no spool.
- `finalize` writes its review task only when `substantiveSpeech` holds (3 or more words in a turn) and the call has no lead, appointment or task.
- C3 shows the second gap: any earlier task on the call also suppresses the review task.

**Fix.** In `finalizeWithDatabase`, write the review task whenever the call holds a
`tier3_task_failed` row with `follow_up_written: false`, whatever `substantiveSpeech` and the
other records say. A failure of that write already spools the call. Alternatively, in
`failedOwnerTask`, set a flag on the session that does the same.

**Frozen test.** C7 as a whole call: after the line, a task or a spool record exists. Carried by
**task 9**. Task 7 could carry it instead, since it touches the spoken lines.

### N2 (Low; the same class as the review's T3-3 note, but the round's claim is broader) An invocation is still left in flight

**Reproduction (F3b, F4, C4, C5).**

- The `tool_failed` audit insert fails, or `completeInvocation` fails.
- `execute` throws, and the row stays `{status: "in_progress"}`.
- A replay answers `duplicate_in_progress` for good.
- Through a whole call the session throws, the caller hears nothing more, and there is no spool in the simulator. I did not observe what the telephony side does then.

**Fix.** In `registry.execute`, wrap everything after `claimInvocation` in a `try`. On any throw,
do a best-effort `completeInvocation(deps, claim.id, {status: "error", result: {status: "error",
code: "internal"}}).catch(() => {})`, then rethrow. Also give the `tool_failed` `#audit` a
`.catch`. Pins: F3b and F4 as "a replay after the fault is not `duplicate_in_progress`".
Carried by **task 9**.

### N3 (Low; defence in depth; the rest of T3-5) Another writer's `follow_up` task is accepted

**Reproduction.** F6 (`p1_registry.test.ts`).

**Fix.** Remove `follow_up` from `TIER3_TASK_KINDS`. V06 shows nothing depends on it. If it stays,
also require `title === tier3FallbackTaskTitle(tool_name)` for that kind.

**Pin.** F6: another writer's open `follow_up` id is not kept. Carried by **task 7** or **task 9**.

### N4 (Low; wording; FOR BOBBY with D-075) After a failure, a retry says "as well"

**Reproduction.** F1 "fresh": "didn't go through", then on a new id "I've passed that to the team
as well."

**Fix.** Count, for the variant, only the completed invocations whose stored `code` is
`owner_task`. Carried by **task 7**.

### N5 (Information; pre-existing) Under a `repeatable read` default, every `upsertTaskForCall` can duplicate

**Reproduction.** P3 under repeatable read: two open change notices.

**Fix.** Check `default_transaction_isolation = 'read committed'` in `checkRuntimeRole`, as the
review's T3-7 alternative suggests, and record it in `docs/database_roles.md`. Carried by
**task 9**.

## Mutations (item 7): 11 of 18 run before the pause

Note on attribution: the runner used `--bail 1` while a second suite was running, so the "first
failing file" it printed is unreliable. The killed or survived result comes from the exit code.
The only exception is a killing failure that was really a timeout under load, which is possible
for V01 to V03. Those three should be re-run without bail on `w3_t3_reduction_failure.test.ts`
alone.

| Id | Mutation | Result |
|---|---|---|
| V01 | the reduction rethrows | killed |
| V02 | the failure speaks SL-2 as `ok` | killed |
| V03 | no H1 callback write | killed |
| V04 | the error message copied into `tier3_task_failed` | killed (`w3_t3_reduction_failure`) |
| V05 | no non-object check in the registry | killed (`w3_t3_reduction_failure`) |
| V06 | `follow_up` removed from `TIER3_TASK_KINDS` | **survived** (N3) |
| V07 | `isTaskOfCall` with no status filter | killed (`w3_t3_task_of_call`) |
| V08 | the open match with no status filter | killed (`w3_t3_closed_task_repeat`) |
| V09 | a refused call writes its task in spool mode too | **survived** |
| V10 | a refused call of any tier gets the fallback task | killed (`w3_t3_tier3_failures_call`) |
| V11 | a refused call writes no task | killed (`w3_t3_tier3_failures_call`) |
| V12 to V18 | see below | **not run** (paused) |

What V12 to V18 cover:

- V12: YAML warnings ignored;
- V13: no `stringKeys`;
- V14: the kept rule only for direct public imports;
- V15: the H1 callback with `match: "none"`;
- V16: the fallback with `match: "none"`;
- V17: no refusal inside a transaction;
- V18: no isolation option (PostgreSQL only).

**Survivors, as pins:**

- **V06:** F6.
- **V09:** a whole call where the database is down and the model's tier-3 call is refused writes nothing to the database. Low value: in spool mode the model is not called (R4), and the write would fail anyway.

## Verdict: INCOMPLETE

The evidence so far shows that T3-3 (as scoped), T3-4, T3-6, T3-7, T3-8, T3-9, O27 and O38 are
closed, and T3-5 is partly closed. Nothing new is above Low. If the remaining items confirm this,
I would expect **APPROVED: the lane may go on to task 5a**, with N1 to N5 carried as above. N1 is
for Bobby.

## What remains to check

1. **Mutants V12 to V18.** Use `mutants.json` in `.../scratchpad/lows_scripts/`. Run them one at a time without `--bail`, against the narrow file each targets:
   - V12 and V13: `tests/integration/cli/w3_t3_yaml_refused.test.ts` and `w3_yaml_warning.test.ts`;
   - V14: `tests/security/w3_t3_kept_change_services.test.ts` and `import_boundaries_rules.test.ts`;
   - V15 and V16: `tests/integration/tools/w3_t3_reduction_failure.test.ts` and `w3_t3_closed_task_repeat.test.ts` (expected to survive; check the flood bound);
   - V17: no normal-config test is expected to kill it, so check it with `PG_TEST_ADMIN_URL=... pnpm exec vitest run --config vitest.pg.config.ts tests/postgres/probe_lows.pgtest.ts` (test P2);
   - V18: `tests/postgres/w3_t3_coercion_isolation.pgtest.ts`.

   Run them in a fresh copy (`git archive`), not in `lows.m69C` while anything else runs there.
2. **Re-run V01 to V03 without bail** on `tests/integration/tools/w3_t3_reduction_failure.test.ts` alone, to attribute the kills.
3. **The telephony side after a session throws (N2).** Does the transport still call the session's end, so that finalize or the spool runs? This is outside this repository. It is a question for task 9 or Bobby.
4. **Mutants for O27 and O38**, if wanted: re-express them and run against the two pin files.
