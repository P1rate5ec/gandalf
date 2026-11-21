# Wave 3 tasks 3a and 3b (K-01: tier 3 is an owner task only): security review

Date: 2026-11-21. Role: security reviewer (third of three; wrote none of the tests or code).
Under review: implementation `6d9be75` on `w3/policy`, over RED `81e1214` and the coordinator's
formatting commit `1d30433`. All probes ran in two real copies of `6d9be75` (`git archive`) made
with `mktemp -d`, `node_modules` symlinked from the lane. The lane was not changed. Nothing was
pushed or committed. No `.env*` file was opened.

## Verdict: APPROVED WITH FIXES

T4-1 is closed on the call. I found no High finding. Two Medium findings remain. Neither lets a
caller list, move or cancel an appointment, or learn anything, on the call. Each needs a frozen
test and is carried by a named later task. Both must be fixed before any real call:

- **T3-1.** The owner's task reads as if the customer on record asked. A spoofed line can still
  get the change made, through the owner.
- **T3-2.** The model's own words after a tier-3 result are not guarded. In my probe the call
  said "Done, your appointment is cancelled" right after the fixed line "Nothing has changed for
  now".

There are also seven Low findings and three for information. The implementer's defect 3 is
reproduced as T3-3, with its exact fix. Nothing below needs a change to `6d9be75` before the lane
moves on to task 5a.

## T4-1: is it closed?

On the call, yes. I played a whole call through the real session in seven worlds:

1. the line's customer has one appointment;
2. the customer has two appointments;
3. the customer has none;
4. nothing is on record for the line;
5. the customer is erased;
6. the customer only stated the number;
7. the customer's marks are unverified.

In each world the caller ID was the customer's line and the caller confirmed nothing. The
scripted model called each of the three tools seven times, with seven argument shapes:

- `{}`;
- the seeded appointment id;
- a guessed UUID;
- a 5,000-character id;
- extra identity keys;
- a `new_starts_at`;
- prototype-named keys.

In all seven worlds:

- the caller heard the same words;
- the model was sent byte-identical requests once ids were masked (`withoutIds`);
- the task, invocation and audit counts were the same: 6 tasks, 21 invocations, 21
  `tool_executed`, 3 `appointment_change_requested`;
- every appointment row was unchanged.

The only thing that differs between the worlds is the owner-only task body: "Caller ID matches
contact X" or "matches no contact" (T3-1). No public tool, prompt or later turn reads a task body
back. I searched every `from(tasks)` under `src/`: none is reachable from a tool's result.

Two more callers gave the same result:

- With no caller ID, the line was SL-4 every time, and there were still 6 tasks.
- A caller who confirmed their own details ("Mal Vane") on the victim's line heard SL-2. Nothing
  changed, and the model was sent nothing of the appointment.

The registry's reduction held on every path I tried:

- a throw;
- `invalid_arguments`;
- every status;
- extra fields and effects;
- a non-object result;
- a getter;
- a replay.

The model only ever sees `status: ok`, `code: owner_task`, the call's own `task_id` and one of
the six frozen lines. The kept `cancelAppointment` and `rescheduleAppointment` are not called
from any file. With the setting always `owner_task_only` once loaded, their change branch is
dead.

What is not closed, and not on the call:

- The owner is told "Caller ID matches contact X" with no word that caller ID can be faked.
- After a confirmed save on a spoofed line, the task is filed under the victim's contact.

So the authority that T4-1 gave the bot now sits with an owner who is given an unqualified
identity claim (T3-1).

## What was run (layer: tested in simulation, in a copy; PostgreSQL on the local test server)

| Check | Result |
|---|---|
| `git diff --stat 81e1214 HEAD -- tests evals/COVERAGE.md` | 3 fixtures plus the one new file `tests/integration/cli/w3_yaml_warning.test.ts`. `evals/COVERAGE.md` untouched. |
| The three fixtures, `81e1214` against HEAD, both parsed with `yaml` and compared as JSON | equal (cancel, reschedule, tier3_list_request): formatting only |
| A branch keyed on tests in `src/` (an environment read, `vitest`, a fixture value) | none in the diff |
| `pnpm lint` / `pnpm typecheck` (copy) | exit 0 (1028 files) / exit 0 |
| `pnpm -s boundaries` (lane, read-only) | `import boundaries: ok` |
| Every test file listed by `git show --stat 81e1214`, the YAML warning test, `tests/security`, `tests/regression`, `tests/e2e` (copy) | 34 files, 1024 passed, 1 failed. The failure is `tests/security/import_boundaries.test.ts`: the known `package-untrusted` from the symlinked `node_modules`. The same check is clean in the lane. |
| Simulator: `cancel`, `reschedule`, `other_customers_appointment`, `stated_phone_of_another_customer`, `anonymous_caller_id`, `tier3_list_request`, `self_service_value_coerced` | each `1 passed, 0 failed` |
| PostgreSQL: `w3_coercion_race.pgtest.ts` plus my `review3ab_race.pgtest.ts` | 7 of 7 passed |
| `grep -rn caller_id_match src` | `business.ts:153` (input enum), `config_audit.ts:93` (keyword list). Ruling 7: correct. |
| `grep -rn self_service_changes src` | `business.ts`, `appointment_changes.ts:203,296`, automation registry `:2198` (description). The status note no longer names the setting. Matches the plan. |
| Tier rules outside `registry.ts`, `registry_checks.ts`, `registry_tier3.ts` | none (`decide.ts:531` is the automation engine's own trigger tier) |
| My mutants | 38 on the implementation plus 2 on PostgreSQL: 39 killed, 2 survived (O27, O38). Of the author's, 19 re-expressed on the real code: all killed. Table below. |

Probe files, in the copies only:

- `.../scratchpad/rev3ab.4h7p/tests/review3ab/p1_registry.test.ts` (registry: hostile results,
  defect 3, flooding, an old replay, variants)
- `.../scratchpad/rev3ab.4h7p/tests/review3ab/p2_whole_call.test.ts` (the whole call: seven
  worlds, no caller ID, a confirmed caller, the model's words, defect 3)
- `.../scratchpad/rev3ab2.zKD4/tests/review3ab/p4_lost.test.ts` (requests refused before the
  registry)
- `.../scratchpad/rev3ab.4h7p/tests/review3ab/p5_closed.test.ts` (a repeat after the task was
  closed)
- `.../scratchpad/rev3ab.4h7p/tests/postgres/review3ab_race.pgtest.ts`
- `.../scratchpad/p3_yaml.mjs` (YAML classes through the loader and through each command)

They write their observations to the file named by `REVIEW_OUT`, because the suite silences
`console`. `...` is
`/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386`.

## Findings

### T3-1 (Medium; authority through the owner; personal data) The owner's task presents a caller-ID match as an identification, and a confirmed save on a spoofed line files it under the victim

**Reproduction (P2, the "confirm" case).**

1. A call comes from the victim's line, with the victim's appointment on record.
2. The caller says "I'm Mal Vane, 416 555 0101", agrees to the read-back, then says "cancel my
   appointment".

What results:

- One `appointment_change_notice` task, "Caller asked to cancel an appointment".
- Its body is "Caller ID matches contact <victim id>. Nothing was changed or disclosed on the
  call. ..."
- `tasks.contact_id` is the victim's contact: the call was linked by caller-ID rule 2 when the
  save was confirmed (`contacts.ts:301`, T4-2).
- With nothing confirmed, the task is unlinked, but the body still names the victim's id. This
  holds in all seven worlds: "matches contact" whenever a live `caller_id` line owner exists, the
  unverified one included.

**What it gives the caller:** nothing on the call. What it gives the attacker: an owner who reads
"Caller asked to cancel ... Caller ID matches contact Ana Lima" may cancel or move Ana's
appointment, perhaps without calling her. That is T4-1's outcome, one human step later.

Ruling 10 keeps `contact_id` off the caller-ID match. The body undoes much of that, because it
names the match as a fact.

After 5c the call will still be linked, read-only, to the line owner (design 5.5: "linked to it,
but never changes"). So the filing under the victim does not go away with 5c.

**Fix.**

(a) The body as a claim, with a warning. Keep the contact id; never add a name or a time:

- "The call came from the number on record for contact <id>. Caller ID can be faked, and
  nothing was confirmed on the call: check with the customer on the number on record before
  changing anything."
- "The call came from a number that no contact on record has as their own line."
- "The call had no caller ID."

(b) A change-request task of a call that did not create its contact gets `contact_id: null`,
the same rule as ruling 10 for an unconfirmed call. Pass `contact_id` explicitly and do not take
it from `upsertTaskForCall`'s default from the call row. In 5e, the owner's task row shows the
claim wording.

**Frozen test first: yes.** The exact body is pinned in `w3_tier3_owner_task.test.ts`,
`w3_change_request.test.ts` and `tests/support/tier3.ts`. Carried by **5e** (the owner's view,
the wording) and **5c** (the `contact_id` rule, with T4-2). The wording is for Bobby (Q1 below).

### T3-2 (Medium; K-02, W3P-8) After a tier-3 result the model may say the change was made, and nothing stops it

**Reproduction (P2, "modelsay").** On `cancel_appointment {}` the scripted model then says "Done,
your appointment is cancelled. You're all set." The caller hears:

> I can't change appointments myself, so I've passed your request to the team. | Nothing has
> changed for now. | Done, your appointment is cancelled. | You're all set.

`reschedule_appointment {}` followed by "I've moved it to Wednesday, January 9th at 10 AM for
you." is spoken in full. `guardSpokenClaims` checks only money, figures and commitments. The
system prompt makes it worse. Its rule "Never claim something was saved, booked, held, sent or
transferred unless the tool result status is ok" is met, because every tier-3 result has
`status: ok`.

The four evaluation scenarios were changed to `say: ""` after the tool. That holds by script
only: no code enforces it. The plan's rule "no tier-3 line can be heard as 'it is done'" holds
for code's lines and not for the turn.

No record is disclosed: the model knows no time. The harm is a false "it's done", the thing SL-2
was written to prevent: a customer who stays home, or a no-show.

**Fix.**

(1) `prompt.ts` HARD_RULES gains one line: "A tool result with code owner_task means the
request was passed to the team and nothing was changed: never say it was cancelled, moved,
rescheduled, booked or done, and never name a time for it."

(2) A code guard, which is the part that counts. In `dialogue_loop.ts`, once a result with
`code === "owner_task"` has been spoken in the turn, `emitGuarded` treats a model sentence
matching the W3P-8 pattern as a violation of a new kind, `change_claim`, and replaces it as it
does today. The pattern is `/\b(cancell?ed|canceled|rescheduled|moved|booked|confirmed|done)\b/i`,
or an `<appointment>`-shaped time phrase. It is audited by count.

**Frozen test first: yes** (a whole call: tier-3 tool, then the model's "cancelled" sentence is
not heard). Carried by **task 7**. `draft` booking has the same exposure (SL-7 "The time isn't
held yet" followed by a model's "you're booked"), so 7 needs the guard anyway.

### T3-3 (Low; invariant 7; the implementer's defect 3) A throw inside the reduction leaves the invocation `in_progress` for good, with no owner task

**Reproduction (P1 defect 3, P2 defect 3).**

1. A trigger makes every insert into `tasks` raise (a non-outage error).
2. The real `cancel_appointment {}` is called on a call from a customer's line.

What happens:

- `recordChangeRequest` throws inside the tool and is caught: `tool_failed`, `internal`.
- `reduceTier3` then calls `upsertTaskForCall`, which throws. The reduction is outside the
  `try`, so the error leaves `registry.execute`.
- The row stays `{ status: "in_progress" }` and no `tool_executed` row is written.
- A replay with the same id returns `{ status: "error", code: "duplicate_in_progress" }`, and
  still does after the trigger is dropped.
- No task exists.

Through the whole call: `session threw: DrizzleQueryError (P0001)`, and the transcript ends with
the caller's "Cancel my appointment." The caller hears nothing more from code, and the request
lives only in the transcript.

A second trigger: a tier-3 tool that resolves `null` or `undefined` makes `result.data` throw a
`TypeError` in `reduceTier3`, with the same stuck row (P1 "null").

A database outage is different. It is recognised by the session and goes to spool mode, so the
lead is kept. The stuck row is then the only residue.

This is the same class as the pre-existing unguarded `completeInvocation` and `tool_executed`
writes. The reduction adds two more writes to that unguarded section. No caller can provoke it.

**Fix (exact).** In `src/tools/registry.ts` `execute`, replace the reduction line with:

```ts
if (definition.tier === 3) {
	try {
		result = await reduceTier3(bound, name, result);
	} catch (error) {
		// Never leave the claim in flight: a replay must not answer duplicate_in_progress forever.
		await completeInvocation(deps, claim.id, {
			status: "error",
			result: { status: "error", code: "internal" },
		}).catch(() => {});
		throw error; // the session decides: an outage spools the call, as for any other write
	}
}
```

In `src/tools/registry_tier3.ts`, read the result defensively:

```ts
const shape = typeof result === "object" && result !== null ? result : undefined;
const claimed = shape?.data?.task_id;
const own = shape?.speak;
```

Better still, the registry turns a non-object `execute` result into `{ status: "error", code:
"internal" }` for every tier, before the tier-3 branch.

Frozen test first: not required by the rule (no authority or personal data). I recommend it: the
two P1 cases, each as "a replay after the fault returns the stored error, not
`duplicate_in_progress`". Carried by **task 9** at the latest, and before any real call.

### T3-4 (Low; K-01 "always yields an owner task") A tier-3 request refused before the registry runs gets no task

**Reproduction (P4).**

1. The model sends `save_caller_details` and `cancel_appointment {}` in one response.
2. The caller hangs up on the read-back.

The cancel is refused with `one_proposal_per_turn` (`tool_call_refused`), and the only task is
"Review unconfirmed caller details". The change request is in the transcript only.

`tool_call_id_reused` and `invalid_call` (an empty or over-long id) also return before the
reduction, with no task. Those ids come from the provider, so that part is theoretical.

**Fix.** In `refuseCall` (`model_tool_call.ts`), when the refused name is a tier-3 tool, write
the registry's fallback task without speaking:
`upsertTaskForCall(..., { kind: "follow_up", title: tier3FallbackTaskTitle(name), body:
"Tool: <name>. Call: <id>.", match: "kind_and_title" })`. The registry's names-at-tier list
already gives the tier.

Frozen test: not required. Carried by **task 7**, which changes the proposal flow for
`book_appointment`.

### T3-5 (Low; defence in depth) `isTaskOfCall` accepts any task of the call, of any kind or status

**Reproduction (P1 "urgent").** A tier-3 tool that returns the call's `urgent` task id has it
kept. No change-request or fallback task exists: the request is folded silently into "Gas smell
reported". The real tools cannot do this (no arguments, and their own task id). Any later tier-3
tool, or a refactor that returns the wrong id, would lose the request.

**Fix.** Give `isTaskOfCall` a kind filter, used by the registry:
`eq(tasks.kind, "appointment_change_notice")`, or a list passed in. Optionally also `status in
('open','in_progress')`. Carried by **task 7** or **9**. A test with another kind's id is enough.

### T3-6 (Low) A repeat after the owner closed the task updates a closed task and does not reopen it

`upsertTaskForCall` with `match: "kind_and_title"` finds a row by call, kind and title in any
status (`tasks.ts:51-61`). It rewrites the body and leaves `status` as it was.

**Reproduction (P5).**

1. `cancel_appointment {}` is called on a call.
2. The task is set to `done`, as the owner would close it.
3. `cancel_appointment {}` is called again.

The caller hears "I've passed that to the team as well. Nothing has changed for now." The call
still has exactly one task, and it is still `done`. So the line says something passed that no
open task holds.

This is pre-existing behaviour, and tier 3 now depends on it.

**Fix.** Match only `status in ('open','in_progress')` (a closed task makes a new one), or reopen
on a repeat. Carried by **5c**, whose R2 rule ("one open task per contact; a closed task is not
reopened") edits the same function: decide both together.

### T3-7 (Low) With the database's default isolation set to repeatable read, two racing starts both write the coercion row

**Reproduction (my PostgreSQL probe).**

1. `alter database ... set default_transaction_isolation = 'repeatable read'` on the scratch
   database.
2. Two starts race under the coordinator's hold technique.

Both return 1, and there are two identical `config_value_coerced` rows. The snapshot is taken by
the first statement, the lock call, before it waits. So the second start reads the database as
it was before the first one committed.

Under the default read committed it works:

- three starts racing: one row;
- a start racing a changed value: two rows, nothing lost;
- the lock function revoked from `PUBLIC`: the start fails closed with `42501` and writes nothing.

**Fix.** In `auditNotes`, run the transaction as `deps.db.transaction(work, { isolationLevel:
"read committed" })`. This needs a variant of `inTransaction` that takes the option. Or record in
`docs/database_roles.md` that the runtime database must keep read committed, and check it in
`checkRuntimeRole`. Carried by **task 9**. The duplicate row is harmless audit noise, not an
authority issue.

Lock key: `0x4E434F45` ("NCOE") with key 1 collides with neither `NCAP` (spend caps) nor `NPHN`
(per-number locks). The spool import uses the one-argument `bigint` form, which is a different
key space. The lock is held only across the audit transaction's reads and inserts. A start that
crashes inside it rolls back, and the lock is released with the session.

### T3-8 (Low) T2A-16 is fixed by silencing the warnings, so a value beginning with `!` or an unknown directive now loads silently and changed

**Reproduction (`p3_yaml.mjs`, loader mode, a real child process per file).** The stderr side
holds. For every class I could make:

- unresolved tags;
- `%YAML 1.3`;
- an unknown `%` directive;
- duplicate anchors;
- `!!timestamp`, `!!set`, `!!binary`;
- collection keys;
- a merge key;
- an alias bomb;
- tabs;
- a numeric, list, other-case, tagged or 1 MB `self_service_changes`;
- a secret-looking unknown key (built by concatenation).

In every case stderr held at most the command's one line, and no sentinel reached stdout or
stderr. Errors are still errors: every invalid file exits 1.

The same holds through each real command that reaches the loader with these files: `seed`,
`spool_replay`, `retention_purge`, `contact_delete`. `admin`, `chat` and `brain` stopped at their
own environment checks before loading. They call the same `loadBusinessConfig` (through
`loadCallConfig` for `brain` and `chat`), so the fix covers them by construction. I did not
watch them load.

But a valid file now changes silently:

- `name: !SENTAQ7 Example Builders` loads as `"Example Builders"`, the tag word dropped with no
  message.
- An unknown `%FOO bar` directive is accepted.

Before the fix the operator at least saw a warning. For a topic answer such as `answer: !Closed
on holidays`, the receptionist would say "on holidays".

**Fix.** Use `parseDocument(text)`, then:

- if `doc.errors.length > 0` (or `doc.warnings.length > 0`), throw the existing
  `ConfigError({ code: "not_yaml", file, line })`, with the line of the first warning only;
- otherwise `doc.toJS()`.

This fails closed, keeps stderr to the one line, and the warning text stays in `cause` only.

Not covered by the fix: the other `parse` calls (`emergency_lexicon.ts` for `references/`, and
the evaluation and fixture readers) keep the default log level. Their files are repository-owned,
so that is for information. Carried by **task 2b** (the next change to the business loader).

### T3-9 (Low) "The kept change services are unreachable from a call" is pinned by a text search of two folders, not by the import graph

The three public tools import `src/services/appointment_changes.ts`, the very module that exports
`cancelAppointment` and `rescheduleAppointment`. Nothing in `scripts/import_boundaries/rules.ts`
names them. The only pin is a regex test (`w3_tier3_owner_task.test.ts:291`). It reads
`src/tools/public/` and `src/receptionist/` as text, and it would miss:

- any `src/services/*` file a tool calls;
- a namespace import (`import * as c`);
- a computed name.

I grepped every importer: none calls them today (proved for HEAD). If one ever did, then even
with the setting always `owner_task_only`, `loadOwned`'s answer (`not_your_appointment` against
`owner_will_handle`) would reopen the ownership oracle by caller ID.

**Fix.**

- Move `rescheduleAppointment`, `cancelAppointment`, `loadOwned`, `ownedCondition` and
  `callerOwnsContact` to `src/services/appointment_changes_kept.ts`, or delete them until
  Q-W3-18.
- Add a boundary rule, of the same shape as `brain-app-only-from-brain-cli`, so that no file
  reachable from `src/receptionist/` or `src/tools/public/` imports it.

Carried by **task 9**.

### Information

- **T3-10.** An invocation stored before this change is replayed unreduced (P1 "oldreplay": a
  stored `get_my_appointments` result with `appointments` and "I see Tuesday." comes back as
  stored). It needs the same call and tool-call id across a deployment, and no deployment
  exists. If wanted, a tier-3 replay could return the stored result only when its `code` is
  `owner_task`, and re-reduce otherwise.
- **T3-11, flooding.** 50 rounds of the three tools with nine argument shapes on one call (150
  calls) left:
  - 6 tasks (3 notices, 3 fallbacks; at most one per change kind and one per tool name);
  - 150 invocations;
  - 33 `appointment_change_requested` and 150 `tool_executed` rows;
  - no prototype pollution.

  The session bounds a call at `max_tool_calls_per_call` (default 200) and 6 model rounds per
  turn. An emergency task cannot be buried or overwritten: different kind, and the titles are
  fixed. Arguments are stored in full: 3.6 MB for my flood, with a 200,000-character argument.
  A real model is bounded by `MAX_OUTPUT_TOKENS` 400 per response.
- **T3-12, dead code.**
  - `hard_rules.ts:257-268` still means something. `committedTool` is now always empty for the
    two tools, so the rule reads "no call may cancel or move an appointment". Its messages
    ("with no committed cancellation") are stale; reword in task 9.
  - `lost_slot.ts`'s move branch is unreachable from new rows and untested, as its new comment
    says.
  - `appointment_changes.ts:203,296` (the `owner_task_only` branches) are always taken.

### Checked and found sound

- **Spoken lines.**
  - SL-4 only when there is no usable caller ID and nothing confirmed on the call (mutants O14
    and O15 killed).
  - The variant count is per tool and per call and leaves out the invocation in flight (O09 to
    O13 killed).
  - No line outside `TIER3_LINES` can follow a tier-3 call from code (O01 killed). The model's
    words are T3-2.
- **The loaded configuration.**
  - Every member of the enum loads as `owner_task_only`: `caller_id_match` with the frozen note,
    `owner_task_only` or absent with none.
  - A hostile value cannot reach an audit row: the enum refuses it, and the error names the path
    only.
  - `unreadable` cannot arise for this setting: `from` is always an enum member. So a restart
    loop writes no rows here. A future coercion whose `from` can be unreadable would write one
    row per start, and the task that adds it should cap it.
- **Remaining readers of caller ID and the verified marks** (my own grep; the implementer's table
  was not available to me):

  | Reader | Authority over a record or an appointment from a call? |
  |---|---|
  | `resolveCallContact` rule 2 (`phone_plan.ts:85-90`), used by `writeCallerDetails` (`contacts.ts:208`) and `settle_details.ts:183` | **Yes, a record: T4-2.** A spoofed line that confirms details writes the line owner's contact and links the call to it. Carried by 5c. |
  | `intake.ts` `isContactVerified` (lead `is_verified`) | **Yes, a mark: T4-2 / D-078(1).** Carried by 5c and task 5d (held). |
  | `phone_withdrawal.ts:71` | on `calls.contact_id` only; with T4-2's link it can act on the victim's unverified numbers (5c, D-074 item 4) |
  | `save_caller_details.ts:93-114` (`use_caller_id_as_phone`) | feeds the above; no appointment |
  | `appointment_changes.ts` `callerIdSentence` | owner-only text (T3-1); no authority |
  | `appointment_changes.ts` `callerOwnsContact`, `loadOwned` | unreachable (T3-9) |
  | `tier3_lines.ts` | chooses SL-4 against SL-2/3 from the caller's own facts; no record read |
  | `spend_caps.ts` | counts calls by number; a spoofer can spend a victim's per-number cap (pre-existing; not a record) |
  | `session_core`, `call_session`, `finalize`, `registry.bind` | carry or store the caller ID; no decision on a record |

  No path left gives a call authority over an appointment. Records remain T4-2's.

## Mutations

Run by `mut.py` (`.../scratchpad/mut.py`): one edit at a time, in a copy, against 20 test files.
The 20 files are the 3a/3b proofs, `public_scope`, `identity_and_arguments`, the two regression
files, the whole-call test, `tests/unit/config`, the coercion files, `w2_15r2_skipped_tools`,
`public_tools` and `w2_r3_public_list_frozen`. O31 ran against the YAML warning test.

- **My mutants:** 38 own plus 2 on PostgreSQL. 39 killed, 2 survived (O27, O38).
- **The author's mutants:** 19 of them were re-expressed on the real code: A01, A02, A04, A05,
  A06, A09, A10, A11, A12, A16, A18, A21, A22, A23, A25, A27, A28, A29, A33. All 19 are killed.
  Their claims are thus verified, but only for these 19 and only against the real tree. Their
  text in `mutants.json` targets the author's reference and does not apply as written.

| Id (A = the author's, re-expressed on the real code) | Mutation | Result | Killed by (first failing file) |
|---|---|---|---|
| O01 | any own words of the tool kept | killed (3 failing) | `tests/integration/tools/w3_registry_tier3.test.ts` |
| O02/A06 | fallback task kind callback | killed (6 failing) | `tests/security/identity_and_arguments.test.ts` |
| O03 | a fallback task per malformed call | killed (4 failing) | `tests/security/identity_and_arguments.test.ts` |
| O04 | tool data copied into the owner's fallback task | killed (1 failing) | `tests/integration/tools/w3_registry_tier3.test.ts` |
| O05 | change line for the listing tool | killed (1 failing) | `tests/integration/tools/w3_registry_tier3.test.ts` |
| O06/A33 | other fields of the result kept | killed (1 failing) | `tests/integration/tools/w3_registry_tier3.test.ts` |
| O07/A04 | another call's task id kept | killed (1 failing) | `tests/integration/tools/w3_registry_tier3.test.ts` |
| O08 | no uuid check before the query | killed (1 failing) | `tests/integration/tools/w3_registry_tier3.test.ts` |
| O09/A09 | in-flight invocation counted | killed (42 failing) | `tests/e2e/w3_tier3_whole_call.test.ts` |
| O10/A10 | variant counted across tools | killed (6 failing) | `tests/e2e/w3_tier3_whole_call.test.ts` |
| O11/A11 | variant counted across calls | killed (2 failing) | `tests/integration/tools/w3_spoken_variant.test.ts` |
| O12 | no variants | killed (13 failing) | `tests/security/public_scope.test.ts` |
| O13 | first use speaks the variant | killed (46 failing) | `tests/e2e/w3_tier3_whole_call.test.ts` |
| O14 | SL-4 whenever nothing confirmed | killed (32 failing) | `tests/e2e/w3_tier3_whole_call.test.ts` |
| O15/A12 | confirmed details ignored for SL-4 | killed (3 failing) | `tests/integration/tools/w3_tier3_owner_task.test.ts` |
| O16/A16 | a stated-only contact named as the match | killed (2 failing) | `tests/integration/tools/w3_tier3_owner_task.test.ts` |
| O17 | an erased contact named as the match | killed (1 failing) | `tests/integration/tools/w3_tier3_owner_task.test.ts` |
| O18 | a new task per repeated request | killed (4 failing) | `tests/integration/tools/w3_tier3_owner_task.test.ts` |
| O19 | caller ID copied into the audit row | killed (4 failing) | `tests/integration/tools/w3_tier3_owner_task.test.ts` |
| O20 | caller ID number in the task body | killed (13 failing) | `tests/integration/tools/w3_tier3_owner_task.test.ts` |
| O21 | cancel recorded as a reschedule | killed (11 failing) | `tests/e2e/w3_tier3_whole_call.test.ts` |
| O22 | the listing tool speaks SL-2 | killed (7 failing) | `tests/e2e/w3_tier3_whole_call.test.ts` |
| O23/A29 | writes() false for tier 3 | killed (3 failing) | `tests/integration/tools/registry.test.ts` |
| O24/A01 | COMMITTABLE_TIERS back to [2,3] | killed (176 failing) | `tests/e2e/w3_tier3_whole_call.test.ts` |
| O25/A22 | unreadable compared as a keyword | killed (3 failing) | `tests/integration/services/w3_coercion_change_driven.test.ts` |
| O26/A21 | compared with the oldest row | killed (3 failing) | `tests/integration/services/w3_coercion_change_driven.test.ts` |
| O27 | a row of a call counts as on record | **survived** | none |
| O28 | a changed `to` not recorded | killed (1 failing) | `tests/integration/services/w3_coercion_change_driven.test.ts` |
| O29/A18 | old value noted but passed through | killed (6 failing) | `tests/integration/services/w3_coercion_change_driven.test.ts` |
| O30 | default back to caller_id_match (coerced, noted) | killed (12 failing) | `tests/integration/services/w3_config_coercion_audit.test.ts` |
| O31 | T2A-16 regression: warnings on stderr | killed (5 failing) | `tests/integration/cli/w3_yaml_warning.test.ts` |
| O32/A05 | stored invocation unreduced | killed (1 failing) | `tests/integration/tools/w3_registry_tier3.test.ts` |
| O33/A27 | TIER3_LINES not frozen | killed (1 failing) | `tests/integration/tools/w3_spoken_lines.test.ts` |
| O34/A28 | SL-4 variant promises a call back | killed (6 failing) | `tests/integration/tools/w3_spoken_lines.test.ts` |
| O35 | SL-2 and SL-3 swapped | killed (30 failing) | `tests/e2e/w3_tier3_whole_call.test.ts` |
| O36 | description no longer forbids listing first | killed (1 failing) | `tests/integration/tools/w3_tier3_owner_task.test.ts` |
| O37/A02 | malformed tier-3 call not reduced | killed (13 failing) | `tests/security/identity_and_arguments.test.ts` |
| O38 | a second id field accepted | **survived** | none |
| A23 (PG) | advisory lock removed | killed (3 of 3 failing) | `tests/postgres/w3_coercion_race.pgtest.ts` |
| O39 (PG) | the newest rows read before the lock is taken | killed (3 of 3 failing) | `tests/postgres/w3_coercion_race.pgtest.ts` |
| A25 (sim) | the simulator no longer calls `auditConfigCoercions` | killed | `pnpm sim` on `self_service_value_coerced.yaml`: `0 passed, 1 failed` |

**Survivors, as pins for the next test author:**

- **O27:** remove `isNull(auditEvents.callId)` from `newestRecorded`. Nothing pins that a
  `config_value_coerced` row with a call id is ignored. No call writes that action today, so this
  pin is cheap and low value.
- **O38:** accept `data.id` as well as `data.task_id`. Nothing pins that only `task_id` is read.
  It is harmless while `isTaskOfCall` guards it. Pin it together with T3-5.

**Further pins from the findings:**

- T3-2: the model's "cancelled" after a tier-3 result is not heard.
- T3-3: a replay after a failed reduction is not `duplicate_in_progress`.
- T3-4: a tier-3 call refused as `one_proposal_per_turn` still leaves a task.
- T3-6: a repeat after the task was closed is visible to the owner.

## Questions for the owner (Bobby)

1. **The owner's task wording (T3-1).** Should a change request say plainly that caller ID can be
   faked and that the customer must be called on the number on record before anything is
   changed? And should a call that did not create its contact file the request under no contact,
   even after it confirmed details?
2. **SL-4's "What's the best number for them to reach you on?"** "For them to reach you" can be
   heard as a promise of a call back, which the table lists under "must never imply". Keep it,
   or say "What number should I note down for you?"
3. **A guard on the model's words after an owner task (T3-2).** A sentence that says
   "cancelled", "moved", "booked" or "done" right after the fixed line would be replaced by the
   safe line. Is that acceptable, knowing it can also catch an innocent "Are we done?"

## Not checked

- `pnpm check`, `pnpm sim:all` and the whole PostgreSQL suite: not run (no whole-suite run, as
  instructed).
- `admin`, `chat` and `brain` loading a bad file. Each stopped at its own environment check before
  loading. They share the loader, so this is covered by construction, not observed.
- The telephony side of a session that throws (T3-3): what a real caller hears when the turn
  stream fails is outside this repository.
- Timing through a real call. Operations were compared by reading the code: one `callerIdSentence`
  query whatever is on record, and `getConfirmedDetailsForCall` only when there is no caller ID.
  Timing was not measured.
- The implementer's own table of remaining readers (not given to me; mine is above).
