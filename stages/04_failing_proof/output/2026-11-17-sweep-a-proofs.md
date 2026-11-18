# Failing proofs: sweep A (SA-1 to SA-4)

Date: 2026-11-17. Author: the sweep-A test author (role 1 of 3; opus), who wrote no code under
`src/`. Written in the worktree `var/wt/sweep-a` (branch `rebuild/sweep-a`, base `750058d`);
not committed by the author (the coordinator commits). Rulings pinned: the coordinator's four
rulings of 2026-11-17 for SA-1 (F2-R2), SA-2, SA-3 (MR-14) and SA-4 (the empty-turn ruling),
and the coordinator's second rulings of the same day (the answers to the first report below, the
fixture supersession, and SA-5). No existing test was edited; the two fixtures named below were
edited by the test author on the coordinator's supersession ruling.

## What was added

138 tests in 5 new files plus a shared helper, and two fixtures edited: 108 tests fail today for
the reason each names; 30 are pins or guards, labelled `PIN` or `(guard)` in their names, or noted
below. Both edited fixtures fail today for one reason each (the fixed line is never said).

| File | Tests | Red | Pass today |
|---|---|---|---|
| `tests/security/sweep_a_sa1_non_string_tool_name.test.ts` | 48 | 34 | 14 |
| `tests/unit/receptionist/sweep_a_sa2_fallback_reason_audit.test.ts` | 31 | 26 | 5 |
| `tests/unit/receptionist/sweep_a_sa3_reply_not_checked_history.test.ts` | 6 | 4 | 2 |
| `tests/unit/receptionist/sweep_a_sa4_empty_turn_line.test.ts` | 27 | 22 | 5 |
| `tests/unit/receptionist/sweep_a_sa5_loop_non_string_tool_name.test.ts` | 26 | 22 | 4 |
| `tests/e2e/fixtures/declined_then_hangup.yaml` (edited) | 1 fixture | 1 | 0 |
| `tests/e2e/fixtures/voice_yes_then_keypad_one.yaml` (edited) | 1 fixture | 1 | 0 |

`tests/support/sweep_a_hostile_names.ts` holds the hostile values SA-1 and SA-5 share (moved out
of the SA-1 file, unchanged).

## SA-1: a tool name that is not a string never throws in the registry

Twelve hostile names through `ToolRegistry.execute` of the public registry (`CallHarness`): six
object-like (an object whose `toString`, `valueOf`, `Symbol.toPrimitive` and other conversions are
getters that record and throw; a Proxy, of an object and of a function, whose every trap records
and throws; a poisoned function; a poisoned array and a poisoned `String` object both naming a
real tool) and six primitives (a symbol carrying caller text, a number, a bigint, a boolean,
`undefined`, `null`). Four of them again through an owner registry (same class).

| Test | Red line today |
|---|---|
| object-like: the call returns `unknown_tool` and does not throw (6) | `expected { threw: true, error_class: 'Error' } to deeply equal { threw: false, result: … }` |
| object-like: no getter, conversion or trap runs (6) | `expected [ 'getter Symbol(Symbol.toPrimitive)' ] to deeply equal []` / `expected [ 'trap get' ] …` |
| all 12: one `tool_unknown` row, exactly `{ attempted_name_length: 0, name_type, scope: "public" }` | object-like: `expected [] to deeply equal [ 'tool_unknown' ]`; primitives: `expected { scope: 'public', …(1) } to deeply equal { attempted_name_length: +0, …(2) }` |
| object-like: nothing the value carries reaches the audit table, no invocation stored (6) | `expected 0 to be greater than 0` (no row is written) |
| owner registry, 4 cases: refused, nothing ran, row names scope `owner` | as above with `scope: 'owner'` |

Pass today (pins): the six primitives' "does not throw" and "nothing carried" tests (12), and two
guards on the case lists. `name_type` follows `typeof` exactly: `null` gives `"object"`.

## SA-2: the unusable-response reason is in the fallback's audit row

**What is true today:** the structured log line `llm_fallback_entered` already carries
`unusable_reason` and `refusal_category` (the loop's outcome is spread into it; proven by
`tests/unit/receptionist/model_edge_loop.test.ts`). The audit row carries only `error_kind` and
`error_class` (`src/receptionist/fallback_flow.ts:55-58`). So nothing to pin there; the audit half
is red.

| Test | Red line today |
|---|---|
| each of the 17 non-refusal `UnusableReason`s (a compile-time check fails if the port adds one): the row is exactly `{ error_kind: "invalid_response", error_class: "LlmUnusableResponse", unusable_reason }` | `expected { Object (error_kind, error_class) } to deeply equal { Object (error_kind, error_class, ...) }` |
| a refusal with each category (six named, `null`, and none given, held as `null`): the row adds `unusable_reason: "stop_refusal"` and `refusal_category` as the loop holds it (8) | same |
| a sentence spoken, then an unusable response: the row is the reason only; the model's words are in no audit row | same |

Pass today (pins): `timeout`, `rate_limit`, `unavailable` keep exactly `{ error_kind, error_class }`;
an unexpected adapter error (a `TypeError`) keeps `{ error_kind: "invalid_response", error_class:
"TypeError" }` with no reason field and never its message; the table guard.

## SA-3 (MR-14): the history after `replyNotChecked` never ends with an assistant message

Where the hole is: `replyNotChecked` speaks `LINES.reply_not_understood` (an assistant entry), the
keypad prompt cannot be spoken (its expiry refresh fails), `noteLapsed` runs and adds an event only
if it closes a lapsed action itself. When the action is no longer `proposed` because another path
closed it (an idle sweep settling the lapse, or a key already handled), no event is added and the
request ends with "Sorry, I didn't catch that.". The plain lapse (closed by `noteLapsed` itself) is
already fine: its event is the last message (pinned). Each model step in these tests runs the real
adapter's `buildBody` on the request, so the request is refused exactly as in a live call.

| Test | Red line today |
|---|---|
| lapse closed elsewhere / action declined elsewhere: the model is asked and the request's last message is not the assistant's (2) | `expected 'assistant' not to be 'assistant'` |
| same two: no fallback; the caller hears "Sorry, I didn't catch that." then the model's answer; no keypad prompt; the action stays as the other path left it (2) | `expected [ Array(10) ] to not include 'llm_fallback_entered'` |

Pass today (pins): the U.1 lapse path ends the request with the lapse event and the model answers;
`buildBody` throws `request_shape` for a history ending with the assistant (control).

No other path in `confirmation_flow.ts` reaches `modelTurn` with an assistant entry last: every
branch of `handleAwaitedReply` adds an event after any code line. The other callers of `modelTurn`
(`keypad_flow.ts`, `input_handlers.ts`, `call_session.ts` transfer failure) were read and add an
event or caller words last.

## SA-4: a turn whose input code handled never ends with nothing said

Five code-handled inputs, each with a model round of nothing at all and of reasoning only:

1. a "No." to the heard read-back, closed as declined by code (fixture `declined_then_hangup`);
2. key 1 after the details were committed by voice, nothing awaited (fixture `voice_yes_then_keypad_one`);
3. key 5 right after the greeting, nothing pending or awaited;
4. key 2 on the heard read-back, closed as declined by code;
5. "Yes." when nothing is pending (code tells the model nothing was saved).

| Test | Red line today |
|---|---|
| `LINES` holds "Okay. What else can I help you with?" exactly once | `expected [] to have a length of 1 but got +0` |
| each input x each empty round: code says the line once, no fallback, no `empty_reply` in any audit, mode normal, no hang-up (10) | `expected '' to be 'Okay. What else can I help you with?'` |
| each input x each empty round: the model is asked once, no retry (10) | same line (the count already holds today) |
| after the declined "No.", the next request has the line as one assistant entry | `expected [] to have a length of 1 but got +0` |

Pass today (pins): the model answers the declined "No." (only its words); the "Yes." that code
commits with an empty model round (only code's outcome line); the model hangs up after "No."
without a word (no line); the model fails after "No." (fallback apology, no line); MR-3 for a
model-only turn (retried once, then the fallback, no line).

## SA-5: a non-string tool name reaching the dialogue loop by another route

The scripted model (a fake adapter port) returns a tool call whose name is one of five SA-1 values
(a poisoned object, a Proxy of an object, a Proxy of a function, a symbol carrying caller text, a
number). Placeholder named in the test: `"invalid_tool_name"`, asserted as the name the history
holds for that tool call both in the tool result and in the assistant message's tool call (the
assistant entry carries the same raw value and is cloned by `snapshot()` too).

| Test | Red line today |
|---|---|
| alone in the round: the turn does not throw, the model's next round is spoken (5) | `expected { threw: true, error_class: 'Error' } to deeply equal { threw: false, … }` (the symbol: the next round's `snapshot()` throws) |
| alone in the round: no trap or conversion runs; one `tool_unknown` row `{ attempted_name_length: 0, name_type, scope }` (5) | `expected [ 'trap get' ] to deeply equal []`; `expected [ { scope: 'public', …(1) } ] to deeply equal [ { attempted_name_length: +0, …(2) } ]` |
| alone in the round: the history holds the placeholder and nothing from the value (5) | `expected { snapshot: 'threw DOMException' } to match object { snapshot: 'ok', … }`, or the names read `<object>`, `<number>` |
| after a proposal in the same round (`refuseCall`, one proposal per turn): the turn does not throw and ends on the read-back, nothing runs (3 object-like) | `expected { threw: true, error_class: 'Error' } to match object { threw: false }` |
| same: one `tool_call_refused` row with the code, no `tool_name`, nothing carried; the history holds the placeholder (5) | `expected [] to have a length of 1 but got +0`, or the snapshot and name lines above |

Pass today (pins): an unknown string name is refused and the next round is spoken (control); a
number alone in the round does not throw; in the `refuseCall` path the symbol and the number do not
throw (`String()` of them works; their history entries are red).

## Fixtures superseded (ruled; edited by the test author)

`pnpm sim:all` before the edit: 65 passed; a scan of its transcripts found exactly two turns where
a caller input is followed by nothing. Both fixtures now expect the fixed line:

| Fixture | Turn | Edit |
|---|---|---|
| `tests/e2e/fixtures/declined_then_hangup.yaml` | script step 3, `caller: No.` (model step 4, `say: ""`) | `spoken_includes: ["Okay. What else can I help you with?"]` added; the description ("the model says nothing more") and the model-step comment ("the model adds nothing") corrected |
| `tests/e2e/fixtures/voice_yes_then_keypad_one.yaml` | script step 3, `dtmf: "1"` (model step 3, `say: ""`) | the line added to `spoken_includes`; the description ("the key is a no-op") and the model-step comment corrected |

Today both fail for that reason only. `pnpm exec vitest run tests/e2e`: 2 failed, 64 passed, each
with `expected [ Array(1) ] to deeply equal []` whose one entry is
`spoken_includes: never said "Okay. What else can I help you with?"`. `pnpm sim <file>` prints the
same single failure line for each. `llm_calls` (4 and 3) is unchanged: no retry is expected.

## Conflicts with existing tests

None found that the rulings contradict. Read and judged compatible:
`tests/unit/receptionist/model_edge_round3_loop.test.ts` (the three "empty round after code handled
the input" tests assert request counts and `not.toContain(APOLOGY)` only);
`tests/security/unknown_tool_name_never_stored.test.ts` (string names keep exactly
`attempted_name_length` and `scope`; SA-1 adds `name_type` for non-strings only);
`tests/unit/receptionist/reply_not_checked_unspoken.test.ts`;
the silent-turn assertions in `w2_13b_never_unscreened_pins.test.ts` and
`w2_13b_never_unscreened_hangup.test.ts` (input during a pending transfer or after the brain's
hang-up must stay silent: they are the "never after a hang-up or transfer" half of SA-4). Every
existing `llm_fallback_entered` audit assertion uses `toMatchObject`, so the SA-2 fields add
nothing they refuse.

## Rulings asked for, and the coordinator's answers (2026-11-17)

1. SA-3 "then the repeated read-back" is impossible on this path (nothing is pending once the
   model is asked). **Ruled:** the model's answer is the last thing said, no keypad prompt.
2. SA-3 the hole needs another path to close the action (a lapse `noteLapsed` closes itself
   already ends on its event, pinned). **Ruled as written.**
3. SA-1 `name_type` by `typeof` (`null` is `"object"`), added only for names that are not strings.
   **Ruled as written.**
4. SA-2 an unexpected adapter error keeps `invalid_response`, its class, no reason field; rows are
   asserted exactly. **Ruled as written.**
5. SA-4 covers all five inputs (any turn where the model was not the only responder to the
   caller's own words), and the line is in the next request's history. **Ruled as written.**
6. The two fixtures: supersession ruled; edited by the test author (above).
7. The `String(call.name)` in `refuseCall` and the raw name in the history: ruled as item SA-5
   (above).

## Commands for the implementer (exit codes today, 2026-11-17, in `var/wt/sweep-a`)

```
pnpm exec vitest run tests/security/sweep_a_sa1_non_string_tool_name.test.ts             # exit 1 (34 of 48 fail)
pnpm exec vitest run tests/unit/receptionist/sweep_a_sa2_fallback_reason_audit.test.ts     # exit 1 (26 of 31 fail)
pnpm exec vitest run tests/unit/receptionist/sweep_a_sa3_reply_not_checked_history.test.ts # exit 1 (4 of 6 fail)
pnpm exec vitest run tests/unit/receptionist/sweep_a_sa4_empty_turn_line.test.ts           # exit 1 (22 of 27 fail)
pnpm exec vitest run tests/unit/receptionist/sweep_a_sa5_loop_non_string_tool_name.test.ts # exit 1 (22 of 26 fail)
pnpm exec vitest run tests/e2e                                                              # exit 1 (the 2 fixtures above)
pnpm sim:all                                                                                # exit 1 (the same 2)
pnpm lint && pnpm typecheck                                                                 # exit 0
```

Existing neighbours to keep green: `tests/security/unknown_tool_name_never_stored.test.ts`,
`tests/unit/receptionist/model_edge_loop*.test.ts`, `model_edge_round3_loop.test.ts`,
`failures.test.ts`, `lookahead_failures.test.ts`, `confirmation_flow*.test.ts`,
`reply_not_checked_unspoken.test.ts`, `w2_13b_never_unscreened_*.test.ts`, and every other fixture.

## Files for the RED commit

New: `tests/support/sweep_a_hostile_names.ts`,
`tests/security/sweep_a_sa1_non_string_tool_name.test.ts`,
`tests/unit/receptionist/sweep_a_sa2_fallback_reason_audit.test.ts`,
`tests/unit/receptionist/sweep_a_sa3_reply_not_checked_history.test.ts`,
`tests/unit/receptionist/sweep_a_sa4_empty_turn_line.test.ts`,
`tests/unit/receptionist/sweep_a_sa5_loop_non_string_tool_name.test.ts`,
`stages/04_failing_proof/output/2026-11-17-sweep-a-proofs.md`.
Modified: `tests/e2e/fixtures/declined_then_hangup.yaml`,
`tests/e2e/fixtures/voice_yes_then_keypad_one.yaml`.
