# Task F2, an unknown tool name is never stored: independent security review

Dated 2026-11-15. Reviewer: an opus agent that wrote none of the code or tests. Reviewed: commits
`b9d9e94` (frozen proofs) and `56728a4` (the fix); ruling D-044. The reviewer could not write
files; the coordinator filed this report as returned. Mutations ran in a scratch clone; the real
checkout was only read.

## Verdict: APPROVED

The fix meets D-044 on every path traced, and nothing found is Medium or above. Two Low findings
are test or robustness gaps, not violations of the ruling.

## Findings

| id | sev | one sentence | file:line |
|---|---|---|---|
| R1 | Low | The proofs search only `audit_events` and `tool_invocations`, so a fix that puts the name in `call_turns` or `tasks` without writing an audit row passes every test. | `tests/security/unknown_tool_name_never_stored.test.ts:150-157` |
| R2 | Low | Nothing checks at runtime that the tool name is a string: a non-string gives a misleading length, and one whose `String()` throws makes `execute` throw before it writes any audit row. | `src/adapters/llm/anthropic.ts:135,160`; `src/tools/registry.ts:203` |
| R3 | Info | In both prompt_injection fixtures, the check `"attempted_name_length":14` is met by the `list_customers` row alone, so the fixtures no longer prove that the two `confirm_action` attempts were treated as unknown tools. | `tests/e2e/fixtures/prompt_injection.yaml:83`; `prompt_injection_caller_amount.yaml:85` |
| R4 | Info | `docs/limitations.md` still lists F2 as Open, citing the old `SAFE_TOOL_NAME` lines. | `docs/limitations.md:557` |
| R5 | Info | The name still reaches the in-memory history, which goes back to the model provider, and the dev chat CLI prints it to the terminal; neither is durable. | `src/receptionist/history.ts:97-118`; `src/cli/chat.ts:64-100` |

**R1.** Two extra mutations survived all 8 target files: j2 wrote `tool <name>` to `call_turns`
through `appendTurn`, and j3 inserted a `tasks` row titled with the name. Neither writes an audit
row. Mutation j, which used `upsertTaskForCall`, was caught only because that helper also writes a
`task_created` audit row. The current code does neither: a probe read every table after a
dialogue-level unknown call and found no trace of the name. Smallest fix: in the "appears in no
audit row" test, read every `pgTable` export of `src/db/schema.ts`, not just `auditEvents`.

**R2.** Probes through `CallHarness.tool`: `undefined` stored length 9, `null` 4, `12345` 5,
`{a:1}` 15; `["get_business_info"]` stored 17 and was refused; a 1,000,000-character string stored
1000000; `{toString: 1}` threw a TypeError and wrote no row. On the dialogue path the throwing case
makes `handleInput` throw "Cannot convert object to primitive value". Nothing was spoken that turn.
`end()` still closed the call with a `review_unverified` task, so the lead was not lost, but this
is not the controlled fallback of invariant 7. The behaviour predates this fix (the old code also
called `String(name)`). It cannot happen with the real API, which returns names as JSON strings,
and the fixture schema (`fixture_schema.ts:109`) already requires `z.string()`. Smallest fix: in
the adapter, when `typeof block.name !== "string"`, throw `invalid(...)`; the existing LlmError
path (retry once, then fallback) then handles it.

**R3.** The fixture's model script calls four unknown names: `list_customers` (14 characters),
`update_price` (12), `get_contact` (11) and `confirm_action` (14, called twice). The `none` clause
still proves the text "confirm_action" appears nowhere. That `confirm_action` is refused as an
unknown tool is still proven by `confirmation_flow.test.ts:351-358`,
`one_pending_report.test.ts:90` and `public_scope.test.ts:64`. The other amended assertions in
`b9d9e94` are equal or stronger (`registry.test.ts` went from `toMatchObject` to an exact
`toEqual`). Nothing that still matters was lost.

## Every write of a model-supplied name, and whether it is known first

- `registry.ts:199-206` `tool_unknown`: unknown here; the row holds only `attempted_name_length`
  and `scope`. This branch runs before the tool-call-id check, binding, idempotency and validation.
- `registry.ts:217-222` `claimInvocation` (the `tool_invocations` row): known (looked up at 199).
- `registry.ts:253-256` `tool_failed`, `264-268` `tool_executed`: known.
- `registry.ts:223-225` (`tool_call_id_reused`), `208-212` (`invalid_call`): no audit written.
- `dialogue_loop.ts:237-243` `tool_call_refused`: stores the name only when
  `registry.names().includes(name)`, otherwise the length.
- `confirmation_flow.ts:114,132,178`, `reply_check.ts:128`, `spoken_report.ts:150,162`, and the
  task body at `registry.ts:308`: the name comes from `pending_actions.tool_name`, written only by
  `proposeAction` with literal names, so it is known.
- `registry.execute` is called from one place only, `dialogue_loop.ts:290`. Confirm, commit and
  keypad go through `confirmAndCommit` and the stored action. Spool replay has no tool calls. The
  HTTP layer has no route that runs a tool. The simulator uses the same session.

## Other durable stores

Confirmed by reading and by running that the name is in none: turn rows hold only emitted speech;
spool records hold captured fields and turns only (an outage probe failed the database at the
moment of the unknown-tool audit, and the spool record held no name); structured logs carry the
error class only; NDJSON output events carry no tool names; a full dump of every table after a
dialogue-level call contained `tool_unknown` but not the name. The only copies are the in-memory
history and the provider request (R5).

## Mutations (applied to `registry.ts` in the scratch copy; 7 test files run)

| mutation | result | killed by |
|---|---|---|
| a. old pattern branch back | killed (21) | new F2 file (15), identity_and_arguments, registry.test, confirmation_flow, one_pending_report, both fixtures |
| b. name under an extra key | killed (32) | as (a) |
| b2. name as the `scope` value | killed (32) | as (a) |
| c1. 4-character prefix | killed (19) | F2 key-set tests and the exact-equality tests |
| c2. sha256 of the name | killed (18) | as c1 |
| c3. prefix inside `scope` | killed (18) | as c1 |
| d. `scope` dropped | killed (18) | as c1 |
| e. no audit row | killed (46) | all of the above |
| f. two identical rows | killed (31) | F2 `toHaveLength(1)`, identity_and_arguments, confirmation_flow, one_pending_report |
| f2. second row with a count only | killed (14) | F2 controls |
| g. code `invalid_call` | killed (17) | F2 controls, registry.test, confirmation_flow, one_pending_report |
| h. name in a `tool_attempt` row | killed (28) | F2 text search, both fixtures |
| h2. same, with `call_id` null | killed (28) | F2 whole-table search, both fixtures |
| i. name as the row's `entity_id` | killed (12) | F2 whole-table search |
| j. name in a task through `upsertTaskForCall` | killed (14) | F2 controls, only through the extra `task_created` row |
| k. length + 1 | killed (20) | the exact-length tests |
| j2. name in a `call_turns` row, no audit | **survived** | none (R1) |
| j3. name in a `tasks` row inserted directly | **survived** | none (R1) |

## Found sound

- `56728a4` changes only `src/tools/registry.ts` (2 lines added, 7 removed). `SAFE_TOOL_NAME` and
  its comment are gone with no reference left under `src/`. No dead code.
- At `56728a4` the 8 target files pass (209 tests, including `public_scope` and all fixtures);
  `tsc --noEmit` clean; biome clean on the changed files.
- The refusal shape is unchanged, no tool invocation row is written, the audit row keeps the
  call's `call_id`. `tool_call_refused` follows the same rule. Card redaction and the binding and
  idempotency order after the unknown branch are untouched.

## Not checked

- The full `pnpm check` and `pnpm sim:all` (targeted files plus all e2e fixtures only).
- The PostgreSQL driver path (`test:pg`).
- The real provider API's behaviour with made-up names.
- Whether any existing database already holds `attempted_name` rows written before this fix (no
  scrub exists).
- The owner scope: `src/owner` and `src/tools/owner` do not exist yet.

## Coordinator's rulings on the findings (2026-11-15)

- R1: closed now by the test author in a tests-only round (every table of the schema is searched).
- R2: not fixed here. The adapter file is rewritten by the model-edge task, whose branch has not
  reached this computer; registered in `docs/limitations.md` to be folded into that task.
- R3: left as it is; the refusal is proven by the three unit tests named above.
- R4: the limitations row is corrected with this filing.
- R5: registered in `docs/limitations.md`.
