# Implementation: sweep A, fix round 1 (G1 to G4)

Date: 2026-11-17. Author: the sweep-A round-1 implementer (role 2 of 3; opus), who wrote none of
the proofs and none of the code under fix. Worktree `var/wt/sweep-a`, branch `rebuild/sweep-a`, on
the frozen proofs commit `c523fd0`. Changes are under `src/` only. Nothing is committed (the
coordinator commits). `git diff c523fd0 -- tests` prints nothing. These are my claims, not a verdict.

## Files changed

| File | Lines | Change |
|---|---|---|
| `src/adapters/llm/port.ts` | 273 to 300 | `UNUSABLE_REASONS` and `REFUSAL_CATEGORIES` are `as const` arrays, and the `UnusableReason` and `RefusalCategory` types are derived from them (`RefusalCategory` adds `null`). Two private `Set`s, and `knownUnusableReason(value)` and `knownRefusalCategory(value)`, do exact-membership checks. |
| `src/receptionist/model_tool_call.ts` | 106 to 133 | `toolCallOf` reads `name` once, then `id` once, into locals. It reads `arguments` only for a string name. A non-string name records `arguments: {}`. New `modelEventOf(event)` reads `type` once, then the one field the loop uses for that kind. |
| `src/receptionist/dialogue_loop.ts` | 431 to 423 | `streamOnce` acts on `modelEventOf(event)` only. `unusableOf` keeps a reason or category only when it is a port word. `classify` moved out unchanged. |
| `src/receptionist/model_failure.ts` (new) | 21 | `classify`, moved unchanged out of `dialogue_loop.ts` to keep that file from growing. |

## How each ruling is enforced

- **G1 (SAR-1).** `modelEventOf` is the only place the loop reads a model event. It reads
  `event.type` once into a local and branches on the local. For the kind it found, it reads each
  field the loop uses once: `text` for a text delta, the tool call's fields through `toolCallOf`,
  and `content` for the end. `toolCallOf` reads `name` and `id` once each into locals. `typeof`
  and `nonStringType` then work on the locals only. `streamOnce` no longer touches `event` after
  `modelEventOf`. Nothing later in the loop sees the event, only the plain `ModelEvent` and
  `ToolCall` objects built from those locals.
- **G2 (SAR-2).** When `nonStringType(name)` gives a type word, `toolCallOf` returns
  `{ id, name: "invalid_tool_name", arguments: {}, name_type }`. The `{}` is a fresh object
  literal on every call. The event's `arguments` field is not read at all on this path, so it is
  never cloned or stored. `recordedCall` copies that `{}` into the assistant message, and
  `refuseCall` and `executeToolCall` never look at it. A string name keeps `event.arguments` as
  read (one read), as before.
- **G3 (SAR-3).** The lists live in the port, and the types are `(typeof LIST)[number]`, so a word
  added to the type without the list (or the other way round) cannot happen. `unusableOf` in
  `dialogue_loop.ts` builds the outcome that both the audit row (`fallbackAuditData`) and the
  `llm_fallback_entered` log line (`enterLlmFallback`'s spread) are made from. It reads
  `error.reason` once and keeps it only if `knownUnusableReason` finds it in the `Set`. Otherwise
  the outcome has no `unusable_reason`. For `stop_refusal` it reads `error.refusal_category` once
  and keeps it only if it is in the category `Set`; otherwise it is `null` (`undefined` is `null`,
  as before). Retries are unchanged: an outside reason becomes `undefined`, which `NOT_RETRIED`
  never held, so it is retried once like before. A refusal keeps `stop_refusal`, so it is not
  retried. The fallback decision does not read these fields.
- **G4 (SAR-4).** No code change. A non-string id is never converted: `typeof rawId === "string"
  ? rawId : ""` works on the one local read. It is recorded as `""`, refused `invalid_call` by
  the registry, and the round continues.
- **Review pins (M10, M11).** No code change. `refuseCall` and `fallbackAuditData` are untouched.

## Every event field the loop reads, now read once

| Field | Where | Pinned by a test |
|---|---|---|
| `type` (every event) | `modelEventOf` | yes: a tool-call event (red before) and a text event (pin), `sweep_a_r1_event_read_once` |
| tool call `name` | `toolCallOf` | yes (red before) |
| tool call `id` | `toolCallOf` | yes (red before) |
| tool call `arguments` (string name) | `toolCallOf` | yes (pin) |
| tool call `arguments` (non-string name) | not read at all | **not pinned** (the G2 tests use plain values, not getters, for the arguments) |
| text delta `text` | `modelEventOf` | **not pinned** (it was read once before too; now it is structurally once) |
| done `content` | `modelEventOf` | **not pinned** (same) |
| `LlmUnusableResponse.reason` | `unusableOf` | **not pinned** as a count (it is not an event field; read once anyway) |
| `LlmUnusableResponse.refusal_category` | `unusableOf`, refusal only | **not pinned** as a count (same) |

The loop reads no other field of an event. The `done` event's `usage`, `served_by_fallback` and
`served_model` are read by meters under `src/evals/`, not by the loop. Those meters were not
changed.

## Decisions no test or ruling covers

1. **G2: for a non-string name, `arguments` is not read at all.** The ruling allows "the single
   read of the field". I made it zero reads, which is stricter: a getter there never runs. No test
   counts that read.
2. **G1: reads happen in a fixed order.** In `toolCallOf` the order is `name`, `id`, then
   `arguments` (only for a string name). In `modelEventOf`, `type` is read before any other field.
   No test depends on the order.
3. **G1: an event whose type is neither `text_delta` nor `tool_call` ends the response.** This is
   unchanged: it is treated as `done` and its `content` is read once. A non-string `type` (a
   Proxy, say) is compared by `===` only, so no trap runs.
4. **G3: the membership functions live in the port** (`knownUnusableReason`,
   `knownRefusalCategory`), beside the lists. The check itself is called in `unusableOf`, where
   the loop builds the outcome. `fallbackAuditData` and `enterLlmFallback` are not changed and add
   no second check: the only caller of `enterLlmFallback` (`model_turn.ts:95`) passes the loop's
   outcome.
5. **G3: a non-string reason (for example the number 42) is dropped like an outside word.** A
   category that is an object is `null`. Neither value is read, converted or cloned: `Set.has`
   compares by SameValueZero.
6. **`anthropic_models.ts` keeps its private `REFUSAL_CATEGORIES`** (`readonly RefusalCategory[]`,
   without `"other"`). It is a different list (the provider's published values) and it already
   type-checks against the derived type. I did not merge the two.
7. **`classify` moved to `src/receptionist/model_failure.ts`, unchanged,** so that
   `dialogue_loop.ts` shrinks (it went from 431 to 423) instead of growing.

## Known weaknesses (stated plainly)

- **Hostile values on a known tool name are still trusted.** Hostile `arguments` on a known string
  name (a Proxy, a function) still reach the history and make `snapshot()` throw. This is the
  registered limit; unchanged.
- **`provider_content` is not normalised.** `content` is read once, but a non-cloneable value
  there still makes `snapshot()` throw. This is the same registered limit as the arguments.
- **`text` is read once but not type-checked** (as before). A non-string `text` goes to
  `lookahead.text`.
- **The error itself is not hardened.** `classify` still reads `error.name` (registered,
  `error_class` unchanged). An `LlmUnusableResponse` whose `reason` or `refusal_category` is a
  getter gets each read once. The `instanceof` check runs first and could run a
  `Symbol.hasInstance` only on the class, which is ours.
- **Only the loop's outcome is checked.** `fallbackAuditData` trusts its input. A future caller of
  `enterLlmFallback` that does not build its failure through `unusableOf` would bypass G3.
- **Non-string ids still collide:** two in one round are both `""` (registered, unchanged).

## Correction for G4 (the first implementation record)

The first record (`stages/05_implement/output/2026-11-17-sweep-a.md`, "Decisions" item 1 and
"Known weaknesses", "Non-string ids collide") says that a tool call whose id is not a string makes
the call go to the controlled fallback. **That is wrong for what happens in-process.** The id
becomes `""` and the registry refuses the call `invalid_call` (no audit row for `invalid_call`). The
history then holds one tool call and one tool result with id `""`. The real adapter's `buildBody`
does not refuse that, so the call stays in normal mode and the model's next answer is spoken. This
is what the review observed and what `sweep_a_r1_non_string_id.test.ts` pins. Whether the provider
itself would refuse a request with a tool_use id `""` was not run. Two such ids in one round both
become `""` and are both refused `invalid_call`, and the call still continues.

## Files over 400 lines

`src/receptionist/dialogue_loop.ts`: 423 (was 431; it did not grow). No other touched file is over
400 (`port.ts` 300, `model_tool_call.ts` 133, `model_failure.ts` 21).

## Commands (in `var/wt/sweep-a`; real exit codes)

Machine under load from other agents (load average 12 to 52 at the start).

| Command | Exit | Result |
|---|---|---|
| `pnpm typecheck` | 0 | clean |
| `pnpm exec vitest run tests/unit/receptionist/sweep_a_r1_*.test.ts` (the round's five) | 0 | 5 files, 93 passed (93) |
| `pnpm exec vitest run tests/security/sweep_a_sa1_non_string_tool_name.test.ts tests/unit/receptionist/sweep_a_sa*.test.ts` (the lane's five) | 0 | 5 files, 138 passed (138) |
| `git diff --stat c523fd0 -- tests \| wc -c` | 0 | 0 (nothing) |
| `pnpm lint` | 0 | "Checked 901 files … No fixes applied." |
| `pnpm boundaries` | 0 | "import boundaries: ok" |
| `pnpm exec vitest run tests/security tests/unit/receptionist tests/integration/tools tests/unit/adapters tests/regression tests/e2e` | 1 | 148 files: 147 passed, 1 failed. 2062 tests: 2060 passed, 1 failed, 1 skipped. The one failure is `w2_15r2_end_bound.test.ts` "EC-10a: end() resolves although the spool append never settles…", at 30567 ms (its hang-guard time), not an assertion. |
| `pnpm exec vitest run tests/unit/receptionist/w2_15r2_end_bound.test.ts` (that file alone, load average 97) | 0 | 1 file, 2 passed (2). The file exercises the end-of-call spool bound, which this change does not touch. |
| `pnpm sim:all` | 0 | "fixtures: 65 passed, 0 failed" |

`pnpm check` and `pnpm test:pg` were not run (the coordinator runs the whole gate).
