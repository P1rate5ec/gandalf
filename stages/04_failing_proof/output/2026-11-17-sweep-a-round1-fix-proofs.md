# Failing proofs: sweep A, fix round 1 (G1 to G4 and the review's pins)

Date: 2026-11-17. Author: the sweep-A test author (role 1 of 3; opus), who wrote no code under
`src/`. Written in the worktree `var/wt/sweep-a` (branch `rebuild/sweep-a`, at `3864a69`); not
committed by the author (the coordinator commits). Rulings pinned: the coordinator's rulings for
fix round 1 (G1 = SAR-1, G2 = SAR-2, G3 = SAR-3, G4 = SAR-4 and M07, and the pins for M17, M10,
M11, M27), from the security review `stages/07_review/output/2026-11-17-sweep-a-review.md`. No
existing test was edited. The reviewer's scratch attack file was read as a starting point only.

## What was added

| File | Tests | Red today | Pins (pass today) |
|---|---|---|---|
| `tests/unit/receptionist/sweep_a_r1_event_read_once.test.ts` (G1, with `type`) | 13 | 8 | 5 |
| `tests/unit/receptionist/sweep_a_r1_refused_call_arguments.test.ts` (G2) | 14 | 13 | 1 |
| `tests/unit/receptionist/sweep_a_r1_reason_closed_set.test.ts` (G3, with the log line) | 49 | 35 | 2 guards, 10 controls, 2 pins |
| `tests/unit/receptionist/sweep_a_r1_non_string_id.test.ts` (G4) | 9 | 0 | 9 |
| `tests/unit/receptionist/sweep_a_r1_pins.test.ts` (M10, M11) | 8 | 0 | 8 |
| **total** | **93** | **56** | **37** |

The coordinator's second rulings (2026-11-17) added the G3 log-line proofs and the G1 `type`
proofs (rows marked "second ruling" below) and accepted M17 and M27 as not provable.

`tests/unit/receptionist/sweep_a_r1_support.ts` (not a test file) holds the helpers the five
share: `speak` (a rejected turn returned as data), `snapshotOf` (the history's `snapshot()` or
how it failed), `entriesFor` (the tool calls and results of one id), `auditText`,
`spoolTextAfterOutageEnd` (ends the call with the database down so one spool record is written,
and returns it as text), `carries`. They import the lane's helpers (`support.ts`,
`confirmation_flow_support.ts`, `one_pending_support.ts`, `tests/support/sweep_a_hostile_names.ts`).

## G1 (SAR-1): each field of a tool-call event is read exactly once

A tool-call event (scripted port) whose `name`, `id` or `arguments` is a getter counting its reads:
the first read answers a string (`"made_up_tool"`, `"toolu_once"`, `"{}"`), every later read a
trapped Proxy carrying caller-like text. The other fields are plain.

| Test (per field) | name | id | arguments |
|---|---|---|---|
| the getter is read exactly once | red: `expected 2 to be 1` | red: `expected 2 to be 1` | PIN |
| the turn does not throw and the model's next answer is spoken (two requests, mode normal) | red: `expected { threw: true, …(1) } to deeply equal { threw: false, …(1) }` (`error_class: "DOMException"`) | red: same | PIN |
| `snapshot()` works; nothing the second value carries reaches the history, an audit row or a spool record (one record, written at an outage end) | red: `expected 'threw DOMException' to be 'ok'` | red: same | PIN |

`arguments` is read once today (only one branch of `toolCallOf` runs), so its three tests are pins.
Mutation (ARGS2), the string branch reads it twice
(`arguments: typeof event.arguments === "string" ? event.arguments : event.arguments`): exit 1,
`Tests 3 failed | 6 skipped (9)`: read once `expected 2 to be 1`; no throw `expected { threw: true,
…(1) } to deeply equal { threw: false, …(1) }`; snapshot `expected 'threw DOMException' to be 'ok'`.

**Second ruling: `type` is read once too.** An event whose `type` is a getter counting its reads,
answering its true type first and another type after. These tests use a port of their own that
yields the events as given (the scripted port reads `type` itself in `withDone`, which would
count against the loop).

| Test | Red line today |
|---|---|
| a tool-call event (`made_up_tool`) whose type turns into `text_delta`: the getter is read exactly once | `expected 2 to be 1` |
| same: no throw; handled as a tool call (one `tool_unknown` row `{ attempted_name_length: 12, scope: "public" }`), then the model's next answer, two requests | `expected [] to deeply equal [ { attempted_name_length: 12, …(1) } ]` (today the second read sends it to the `done` branch: the call is dropped, MR-3 retries, and the retry's answer is spoken) |
| PIN a text event whose type turns into `tool_call`: the getter is read exactly once | PIN (decided on the first read today); mutation TYPE2 below |
| PIN same: no throw; handled as text: its words are said, no tool call, one request | PIN; mutation TYPE2 below |

Mutation TYPE2 (`if (event.type === "text_delta" && event.type === "text_delta")` in
`dialogue_loop.ts`): exit 1, `Tests 2 failed` (the two pins): read once `expected 3 to be 1`; handled as text `expected { threw: false, …(1) } to deeply equal { threw: false, said: 'Hello there.' }`.

## G2 (SAR-2): a refused call whose name was not a string records empty arguments

Names: a number, a trapped Proxy. Arguments: a trapped Proxy, a function, an object holding
caller-like text (`{ full_name: "Ana Lima", note: CARRIED }`).

| Test | Red line today |
|---|---|
| alone in the round, name x arguments (Proxy, function; 4): the turn does not throw, the next round is spoken, no trap ran | `expected { threw: true, …(1) } to deeply equal { threw: false, …(1) }` (`DOMException`) |
| alone in the round, name x arguments (all 6): the history's tool call holds exactly `{}` (an empty plain object), nothing of the arguments in the history, in the next request or in an audit row | Proxy, function: `expected { snapshot: 'threw DOMException' } to deeply equal { snapshot: 'ok', args: [ {} ], …(2) }`; object: `expected { snapshot: 'ok', …(3) } to deeply equal { snapshot: 'ok', args: [ {} ], …(2) }` |
| refused by the loop after a proposal (`refuseCall`), name a number, each arguments (3): the turn does not throw; the history's tool call holds `{}` | Proxy, function: `expected 'threw DOMException' to be 'ok'`; object: `expected [ { full_name: 'Ana Lima', …(1) } ] to deeply equal [ {} ]` |
| PIN `get_business_info` with `{ topic: "hours" }`: the history's tool call holds exactly those arguments | PIN; mutation ARGS_EMPTY (`arguments: {}` in the string branch too): exit 1, `expected [ {} ] to deeply equal [ { topic: 'hours' } ]` |

The plain-object arguments do not make the turn throw today, so their "does not throw" case is
not a separate test (no mutation would kill it); their red test is the history one, which also
requires `snapshot()` to work. Hostile arguments on a known name are not tested (a registered
limit, per the ruling).

## G3 (SAR-3): the audit row's reason and category are a closed set at run time

The port (`src/adapters/llm/port.ts`) has `UnusableReason` and `RefusalCategory` as TypeScript
types only; no run-time list is exported (`anthropic_models.ts` has a private
`REFUSAL_CATEGORIES`). The test lists both with compile-time checks (`satisfies` plus an
`Exclude` that must be `never`), exactly as the SA-2 proofs do; the lists agree with the SA-2
file. **The implementer must provide a run-time list of each** (for example exported from the
port with the types derived from them) and check against it with an exact-membership test
(a `Set`, not a lookup in a plain object: the cases include `constructor`, `__proto__`,
`toString`, `hasOwnProperty`).

| Test | Red line today |
|---|---|
| guard: every word listed once | pass (guard) |
| guard: no outside case is a word of its set | pass (guard) |
| reason outside the set (caller-like text, `""`, `STOP_MAX_TOKENS`, `"stop_max_tokens "`, `constructor`, `__proto__`, `toString`, `hasOwnProperty`, the number 42; 9): the apology is said, one row, exactly `{ error_kind: "invalid_response", error_class: "LlmUnusableResponse" }` | `expected { Object (error_kind, error_class, ...) } to deeply equal { Object (error_kind, error_class) }` |
| reason caller-like text: the text is in no audit row of the call | `expected '[{"action":"call_started","data":{"is…' not to contain 'ana_lima_4165550123'` |
| `stop_refusal` with a category outside the set (caller-like text, `""`, `CYBER`, `constructor`, `__proto__`, `toString`, the number 7, an object holding caller-like text; 8): the row is exactly `{ …, unusable_reason: "stop_refusal", refusal_category: null }`, the caller-like text in no audit row | `expected { Object (error_kind, error_class, ...) } to deeply equal { Object (error_kind, error_class, ...) }` |

Every word inside the sets is written as today: pinned by `sweep_a_sa2_fallback_reason_audit.test.ts`
(not duplicated).

**Second ruling: the log line too, and no change to retries.** The `llm_fallback_entered` log
line is captured with a logger passed to `openSession`, as `model_edge_loop.test.ts` does.

| Test | Red line today |
|---|---|
| reason outside the set (the same 9 values): one log line; no `unusable_reason` field; no field holds the value (equal, or containing it for non-empty text); no field contains `CARRIED` | `expected true to be false` (the field is there) |
| `stop_refusal` with a category outside the set (the same 8 values): the log line matches `{ error_kind: "invalid_response", error_class: "LlmUnusableResponse", unusable_reason: "stop_refusal", refusal_category: null }`, no `CARRIED` | `expected { …(7) } to match object { Object (error_kind, error_class, ...) }` |
| PIN control: reasons `stream_incomplete`, `tool_name_not_string`, `stop_max_tokens` reach the log line as `unusable_reason`, with no `refusal_category` (3) | PIN; mutation LOG_CTRL below |
| PIN control: a refusal with each category word and with `null` reaches the log line as `unusable_reason: "stop_refusal"` and that category (7) | PIN; mutation LOG_CTRL below |
| PIN a reason outside the set makes as many model requests as `stream_incomplete` (2: retried once), then the fallback | PIN; mutation RETRY_A below |
| PIN a refusal with a category outside the set makes as many model requests as one with `cyber` (1: not retried), then the fallback | PIN; mutation RETRY_B below |

Mutations, each a plausible wrong fix in `unusableOf` (`dialogue_loop.ts`):
LOG_CTRL (`unusableOf` returns `{}` for every error): exit 1, `Tests 10 failed` (all 10 controls): `expected { …(5) } to match object { Object (error_kind, error_class, ...) }`.
RETRY_A (an outside reason is replaced by `request_shape`, which is not retried, using an inline
`Set` of the 18 words): exit 1, `Tests 1 failed`: `expected 1 to be 2`.
RETRY_B (a refusal with a category outside the set loses its reason, so it is retried):
exit 1, `Tests 1 failed`: `expected 2 to be 1`.

## G4 (SAR-4, M07): a tool-call id that is not a string is never converted and never throws

Ids: a trapped Proxy, an object whose conversions throw, a symbol carrying caller text, a number.
The name is `get_business_info` with valid arguments, so only the id decides the refusal.

| Test | Today | Mutation M07 (`const id = String(event.id);`) |
|---|---|---|
| PIN per id (4): no trap or conversion runs; the tool never runs (no invocation stored); the turn does not throw; mode normal; the model's next answer is spoken | pass | red, all 4: Proxy `expected [ 'trap get' ] to deeply equal []`; poisoned object `expected [ 'getter Symbol(Symbol.toPrimitive)' ] to deeply equal []`; symbol and number `expected [ { …(8) } ] to deeply equal []` (the tool ran under the converted id) |
| PIN per id (4): the next request has one tool call and one tool result with id `""`, the result `{"status":"refused","code":"invalid_call"}`, nothing of the value | pass | red, all 4: `expected [] to deeply equal [ 'get_business_info' ]` |
| PIN a Proxy id and a number id in one round: no throw, both recorded `""`, both refused `invalid_call`, the next answer spoken, mode normal | pass | red |

Under M07 the whole file is `Tests 9 failed (9)`, exit 1. (A first version of the per-id test
without the invocation check passed under M07 for the symbol and the number, since `String()` of
them neither throws nor traps; the check that the tool never ran was added so every pin is red.)

This is what the review observed: no fallback. The implementation record's "the call goes to the
fallback" is wrong (the implementer corrects it).

## The review's surviving mutations

| Mutation | Pin | Today | Under the mutation |
|---|---|---|---|
| M10: `refuseCall` writes `attempted_name_length: name.length` (17, the placeholder's) for a non-string name | `sweep_a_r1_pins.test.ts`, 5 hostile names after a proposal: one `tool_call_refused` row, exactly `{ attempted_name_length: 0, name_type, code: "one_proposal_per_turn" }` | pass | exit 1, `Tests 5 failed`: `expected [ { …(3) } ] to deeply equal [ { attempted_name_length: +0, …(2) } ]` |
| M11 (decision (c)): `fallbackAuditData` adds the reason for any error kind | `sweep_a_r1_pins.test.ts`, a timeout whose error is an `LlmUnusableResponse` (`stream_incomplete`, `stop_max_tokens`, `stop_refusal` with `cyber`): the row is exactly `{ error_kind: "timeout", error_class: "LlmUnusableResponse" }` | pass | mutation `if (unusable_reason === undefined)` for the kind check: exit 1, `Tests 3 failed`: `expected [ { error_kind: 'timeout', …(2) } ] to deeply equal [ { error_kind: 'timeout', …(1) } ]` (`…(3)` for the refusal) |
| M17 (SA-4 mode guard) | none: not reachable, see below | | |
| M27 (decision (d)) | none: not reachable, see below | | |

M11, the timeout: the port's stream waits for the loop's own abort signal (its timer, at
`llm_timeout_ms: 1`) and then throws the `LlmUnusableResponse`; no test clock, no sleep. There is
no separate abort case: `classify` (`dialogue_loop.ts`) maps only an `LlmError` of kind `aborted`
to a timeout, an `LlmUnusableResponse` is always kind `invalid_response`, and the only abort is
the loop's timer.

## Not provable by a real sequence (no test written; accepted by the coordinator)

**M17, the mode guard of `sayIfNothingSaid`.** To be decisive the guard needs, at the end of
`handleCallerInput`: `turn.modelAfterCode` true, nothing emitted in the turn, not ended, no
hang-up or transfer, and the mode not normal. Read, every path:
- `modelAfterCode` is set only in `runModelTurn`, which runs only in normal mode: in fallback or
  spool mode every branch of `routeInput` (speech, keypad, keyed emergency, silence) goes to
  `handleFallbackInput` or `closeForLimit`, never to the model.
- Inside `handleCallerInput` the only change of mode is `enterLlmFallback` (`model_turn.ts:95`),
  which always speaks: `FallbackConversation.start` returns the apology first
  (`fallback_mode.ts:162-165`) and `speakCode` pushes every line into `turn.texts`.
- Every quiet spool entry is outside `handleCallerInput`: `keepLateInput` (reached from
  `ReceptionistSession.input` before `handleCallerInput`, `call_session.ts:351-354`), the
  transfer result (`call_session.ts:382`), `finish` and `after_end.ts` (both set `ended` first,
  synchronously). An outage inside the turn throws out of `handleCallerInput`, so
  `sayIfNothingSaid` does not run; `recover` speaks the spool apology.
- A concurrent mode change during the model round: turns and reports are serialised by the
  brain's call lock (`src/http/brain/call_lock.ts`, `live_calls.ts:207-223`); `/end` is not
  locked but `finish` sets `ended` and `hungUp` before its first `await`, so the `ended` guard
  holds first. `spoken_report.ts:108` sets `pendingSpool`, not the mode.
So no real sequence reaches the guard; it is defence in depth (the coordinator registers it).

**M27, decision (d) (the flag ignored).** The silent code-handled turns the implementation record
names (late input after a hang-up or during a transfer, input after the end) return from
`ReceptionistSession.input` before `handleCallerInput` (`call_session.ts:345-354`), so
`sayIfNothingSaid` never runs for them: the `w2_13b_never_unscreened_*` pins cannot kill M27
(the review's broad run, which includes both files, shows it surviving). Inside
`handleCallerInput`, every code-handled input with no model round speaks or hangs up (emergency
script, card removed, keyed emergency, silence reprompt or close, limit and cap closes,
`replyNotChecked` with its keypad prompt), and a model-only turn that ends with nothing said is
sent to the fallback by MR-3 (`empty_reply`) or ends on a hang-up, transfer, limit close, the
tool-round line, or a read-back. The one silent model-only end found by reading is a proposal
whose result has no `speak` (`emitPrompt` with empty text); `proposeAction`
(`src/tools/public/common.ts:79-83`) always sets `speak`, so no registered tool reaches it. M27 is
equivalent in effect, like M24; no test.

## Conflicts with existing tests

None found. Read and judged compatible: `sweep_a_sa5_loop_non_string_tool_name.test.ts` (its
hostile names use `arguments: {}`, which G2 keeps), `sweep_a_sa2_fallback_reason_audit.test.ts`
(in-set words only; G3's lists agree), `model_edge_loop.test.ts` and
`model_edge_loop_round1.test.ts` (in-set reasons in the log line only),
`unknown_tool_name_never_stored.test.ts` (string names).

## Rulings asked for, and the coordinator's answers (2026-11-17)

1. **G3 and the log line.** An outside reason or category reached the `llm_fallback_entered` log
   line too. Recommended: check where the loop builds the outcome (`unusableOf`), so the row and
   the log are cleaned together with no change to retries. **Ruled as recommended:** neither the
   audit row nor the log line carries it; retries and the fallback decision do not change. Proofs
   added (G3, second ruling).
2. **G1 and `type`.** The loop reads `event.type` up to twice per event. **Ruled: read once too.**
   Proofs added (G1, second ruling).
3. **M17 and M27:** accepted as not provable; registered by the coordinator (defence in depth;
   equivalent in effect).

## Commands for the implementer (in `var/wt/sweep-a`, today's exit codes)

```
pnpm exec vitest run tests/unit/receptionist/sweep_a_r1_event_read_once.test.ts        # exit 1 (8 of 13 fail)
pnpm exec vitest run tests/unit/receptionist/sweep_a_r1_refused_call_arguments.test.ts # exit 1 (13 of 14 fail)
pnpm exec vitest run tests/unit/receptionist/sweep_a_r1_reason_closed_set.test.ts      # exit 1 (35 of 49 fail)
pnpm exec vitest run tests/unit/receptionist/sweep_a_r1_non_string_id.test.ts          # exit 0 (9 pins)
pnpm exec vitest run tests/unit/receptionist/sweep_a_r1_pins.test.ts                   # exit 0 (8 pins)
pnpm lint                                                                               # exit 0
pnpm typecheck                                                                          # exit 0
```

Neighbours to keep green (run with the new files in place, today: exit 0, 8 files, 206 passed):
`tests/security/sweep_a_sa1_non_string_tool_name.test.ts`, the four lane files
`tests/unit/receptionist/sweep_a_sa{2,3,4,5}_*.test.ts`,
`tests/security/unknown_tool_name_never_stored.test.ts`,
`tests/unit/receptionist/model_edge_loop.test.ts`, `model_edge_loop_round1.test.ts`. The fix also
touches what `model_edge_round{2,3}_*`, `reply_not_checked_unspoken` and
`w2_13b_never_unscreened_*` read; the review's broad set is the fuller check.

## Files for the RED commit

New: `tests/unit/receptionist/sweep_a_r1_support.ts`,
`tests/unit/receptionist/sweep_a_r1_event_read_once.test.ts`,
`tests/unit/receptionist/sweep_a_r1_refused_call_arguments.test.ts`,
`tests/unit/receptionist/sweep_a_r1_reason_closed_set.test.ts`,
`tests/unit/receptionist/sweep_a_r1_non_string_id.test.ts`,
`tests/unit/receptionist/sweep_a_r1_pins.test.ts`,
`stages/04_failing_proof/output/2026-11-17-sweep-a-round1-fix-proofs.md`.
No file modified.

## Mutation runs

All in the real copy `scratchpad/ta-sweep-a` (`cp -R` of the worktree with the new test files
copied in; not a symlink), one mutation at a time, each file restored from the worktree by
absolute path after its run (runner `scratchpad/ta_mutants.py`, logs `scratchpad/ta-mutants-*.log`).
Nine mutations, nine killed (the last four for the second rulings). After the last run `diff -rq` of the worktree's `src` against the
copy's printed nothing (exit 0).

| Mutation | File, change | Run | Result |
|---|---|---|---|
| M07 | `model_tool_call.ts`: `const id = String(event.id);` | `sweep_a_r1_non_string_id` | exit 1, 9 of 9 failed |
| ARGS2 | `model_tool_call.ts`: the string branch reads `arguments` twice | `sweep_a_r1_event_read_once -t "PIN arguments"` | exit 1, 3 of 3 failed |
| ARGS_EMPTY | `model_tool_call.ts`: the string branch records `arguments: {}` | `sweep_a_r1_refused_call_arguments -t PIN` | exit 1, 1 of 1 failed |
| M10 | `model_tool_call.ts`: `attempted_name_length: name.length` in the non-string branch of `refuseCall` | `sweep_a_r1_pins -t M10` | exit 1, 5 of 5 failed |
| M11 | `fallback_flow.ts`: `if (unusable_reason === undefined)` (reason for any kind) | `sweep_a_r1_pins -t M11` | exit 1, 3 of 3 failed |
| TYPE2 | `dialogue_loop.ts`: `type` read twice for a text event | `sweep_a_r1_event_read_once -t "PIN a text event"` | exit 1, 2 of 2 failed |
| LOG_CTRL | `dialogue_loop.ts`: `unusableOf` returns `{}` | `sweep_a_r1_reason_closed_set -t "PIN control"` | exit 1, 10 of 10 failed |
| RETRY_A | `dialogue_loop.ts`: an outside reason becomes `request_shape` (not retried) | `sweep_a_r1_reason_closed_set -t "PIN a reason outside"` | exit 1, 1 of 1 failed |
| RETRY_B | `dialogue_loop.ts`: a refusal with an outside category loses its reason (retried) | `sweep_a_r1_reason_closed_set -t "PIN a refusal with a category outside"` | exit 1, 1 of 1 failed |
