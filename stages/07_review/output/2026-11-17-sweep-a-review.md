# Security review: sweep A (SA-1 to SA-5)

Reviewer: independent security reviewer (role 3 of 3). I wrote none of the code and none of the tests.
Date: 2026-11-17. Reviewed: `git diff bfb018d a28bddc` in `var/wt/sweep-a` (read only). All runs were in
the real copy `scratchpad/rv-sweep-a` and in three mutation copies `scratchpad/mut0..2` (rsync of the
worktree without `node_modules`, whose `node_modules` is a symlink to `rv-sweep-a/node_modules`, never to
the worktree). No git state was changed. The machine was under heavy load (load average 115 to 150).

## Verdict

**approved with fixes**

The five rulings hold on every path I read and every attack I ran with the shapes the rulings name.
One gap in SA-5's own guarantee (SAR-1) should be fixed before merge: the "normalised once" point
reads the event's `name` and `id` twice, so a port whose event has getters still makes the turn throw.
The other findings are Low and can be fixed or registered.

## Findings

### SAR-1 (Medium): `toolCallOf` reads `event.name` and `event.id` twice (time-of-check/time-of-use)

Where: `src/receptionist/model_tool_call.ts:32-36`.
`typeof event.id === "string" ? event.id : ""` reads `id` twice. `nonStringType(event.name)` reads `name`,
then `event.name as string` reads it again. A tool-call event whose `name` (or `id`) is a getter that
returns a string the first time and a Proxy the second passes the check and puts the Proxy into the
loop as a "string". The registry's own SA-1 check then refuses it (one `tool_unknown` row,
`name_type: "object"`), but the raw Proxy is in the history, and the next round's `snapshot()`
(structuredClone) throws. The turn ends in an exception, not in the model's next answer.

Reach: not from the real adapter (`anthropic_reader.ts:127-129` refuses a non-string name or id as
`tool_name_not_string` / `tool_id_not_string`, and line 246-249 builds a plain object literal). Reachable
from any other port, which is exactly the route SA-5 was ruled for. Graded Medium, not High, because no
real-adapter path exists; by the project rule a thrown turn that leaves a caller in silence is High, and
I did not run the transport to see what the caller hears after a thrown turn (not run).

Reproduction (scratch test `rv-sweep-a/tests/unit/receptionist/zz_rv_sweep_a.test.ts`, "RV loop: TOCTOU"):

```ts
let reads = 0;
const event = { type: "tool_call", id: "toolu_t1", arguments: {},
  get name() { reads++; return reads === 1 ? "made_up_tool" : trapped({ note: CARRIED }); } };
h = await openSession({ steps: [{ events: [event] }, { events: say(ANSWER) }] });
await collect(h.session.greet());
const out = await speak(h, "Can you help me?");
expect(reads).toBe(1);
expect(out).toEqual({ threw: false, said: ANSWER });
```

Observed:
```
RV-TOCTOU-NAME {"out":{"threw":true,"error_class":"DOMException","message":"#<Object> could not be cloned."},"reads":2,"touched":[],"snap":"threw DOMException","mode":"normal"} [{"action":"tool_unknown","data":{"scope":"public","name_type":"object","attempted_name_length":0}}]
RV-TOCTOU-ID {"out":{"threw":true,"error_class":"DOMException","message":"#<Object> could not be cloned."},"reads":2,"touched":[]}
```
No trap ran (`touched: []`) and nothing the value carried reached an audit row; the failure is the throw.

Smallest fix: read each field once, then work on the locals only:
`const { id: rawId, name: rawName, arguments: args } = event;` and use `rawId`, `rawName`, `args`.
Needs a new failing test first: yes (the two getter tests above, asserting one read and no throw).

### SAR-2 (Low): decision (e), raw `arguments` of a refused non-string-name call can make the turn throw

Where: `src/receptionist/model_tool_call.ts:36-42` (both branches keep `event.arguments`), cloned by
`history.snapshot()` (`src/receptionist/history.ts:212-214`).
A call whose name is not a string is refused without reading its arguments, but the arguments stay in
the assistant message. A Proxy or a function there makes the next `snapshot()` throw.

Observed (scratch, "RV loop: hostile arguments with a non-string name", name `42`):
```
arguments a trapped Proxy: {"threw":true,"error_class":"DOMException","message":"#<Object> could not be cloned."} carried-in-audit: false spool: false
arguments a function:      {"threw":true,"error_class":"DOMException","message":"() => __vite_ssr_import_10__.CARRIED could not be cloned."} carried-in-audit: false spool: false
arguments plain caller text: {"threw":false,"said":"Sorry about that. How can I help?"} carried-in-audit: false spool: false
```
Note the DataCloneError's message carries the function's source text. The brain only logs the error
class (`src/http/brain/app.ts`, `turn_stream_failed` / `brain_request_failed` log `error_class` only), so
it reaches no log today. Not reachable with the real adapter (`JSON.parse` output). Plain-text
arguments never reached an audit row or a spool record in my runs; they do go back to the model in the
next request (they are the model's own output).

Smallest fix: in the non-string branch of `toolCallOf`, record `arguments: {}` (nothing of the refused
call is needed). Needs a test first: yes. Known-name calls with hostile arguments stay a registered limit.

### SAR-3 (Low): SA-2's `unusable_reason` is a closed set only by TypeScript

Where: `src/receptionist/fallback_flow.ts:75-89` (`fallbackAuditData`), fed from
`src/receptionist/dialogue_loop.ts:105-113` (`unusableOf` copies `error.reason` as given).
Any `LlmUnusableResponse` whose `reason` is not one of the `UnusableReason` words puts that text into the
`llm_fallback_entered` audit row.

Reproduction (scratch, "RV SA-2"): a port step `respond: () => { throw new LlmUnusableResponse(CARRIED as never) }`
twice, then caller speech. Observed audit row:
```
{"error_kind":"invalid_response","error_class":"LlmUnusableResponse","unusable_reason":"ana_lima_4165550123"}
```
Reach: the real adapter only throws literal reasons, and its refusal category is closed at run time
(`anthropic_models.ts:155-157`, unknown values become `"other"`). So only a port other than the real
adapter can do this; the model's words cannot. The same is already true of `error_class`
(`classify` uses `error.name`), which is pre-existing.
Smallest fix: a runtime allowlist (a `Set` of the `UnusableReason` and `RefusalCategory` words) in
`fallbackAuditData`; anything else is dropped (or written as a fixed word). Needs a test first: yes.

### SAR-4 (Low): decision (a), the implementation record's claim "the call goes to the fallback" is not what happens in-process

Where: `src/receptionist/model_tool_call.ts:32`; record `stages/05_implement/output/2026-11-17-sweep-a.md`
("Decisions" item 1 and "Known weaknesses").
A non-string id becomes `""`; the registry refuses the call as `invalid_call` (no audit row is written
for `invalid_call`; that is pre-existing, `registry.ts:212-215`). The real adapter's `buildBody` does
**not** refuse a tool_use id `""`, nor two tool_use blocks with the same id `""`. With the scripted port
plus the real `buildBody` check, the call simply continues in normal mode and the model's next answer is
spoken. Whether the provider would refuse it (and so send the call to the fallback) was not run.

Observed (scratch, "RV loop: non-string tool-call ids", each next step runs the real `buildBody`):
```
RV-ID-ONE {"out":{"threw":false,"said":"Sorry about that. How can I help?"},"mode":"normal"} ... [{"role":"assistant","text":"","tool_calls":[{"id":"","name":"get_business_info","arguments":{}}]},{"role":"tool","tool_call_id":"","name":"get_business_info","content":"{\"status\":\"refused\",\"code\":\"invalid_call\"}","is_error":false}]
RV-ID-TWO {"out":{"threw":false,"said":"Sorry about that. How can I help?"},"mode":"normal"} ... two tool_use with id "" and two tool_result with tool_use_id ""
```
So decision (a) is safe (no throw, no silence, nothing runs), but the record overstates where it ends.
Not reachable with the real adapter (it refuses `tool_id_not_string`). Fix: correct the record and the
limitation entry; no code change needed. No new test needed (an optional pin of "no throw, refused
`invalid_call`" would be cheap).

### SAR-5 (Low): test gaps the mutation sweep found

Where: `src/receptionist/model_turn.ts:76` (mode guard), `src/receptionist/model_tool_call.ts:32` (id),
`src/receptionist/model_tool_call.ts:100` (refuseCall row).
- Removing `core.mode !== "normal"` from `sayIfNothingSaid` (M17) breaks no test: every tested fallback
  entry speaks the apology first, so the `texts` guard hides it. Nothing proves the line stays out of a
  spool or fallback turn that is otherwise silent.
- Coercing a non-string id with `String()` (M07) breaks no test; with a Proxy id that would throw.
- Writing `attempted_name_length: 17` in the SA-5 `refuseCall` row (M10) breaks no test.
Smallest fix: three pins (a quiet spool or fallback entry after code handled the input, with an empty
model round: no line; a non-string id alone in the round: no throw, refused `invalid_call`; the
`tool_call_refused` row asserted exactly as `{ attempted_name_length: 0, name_type, code }`). These are
new tests by the test author; no code change.

## The implementer's unruled decisions

| | Decision | Judgement |
|---|---|---|
| (a) | A non-string tool-call id becomes `""`; refused `invalid_call`; two collide | **Accept, with the record corrected (SAR-4).** Observed: no throw, no silence, the call stays normal and the model's next answer is spoken; it does *not* go to the fallback in-process. Collision observed: two tool_use and two tool_result with id `""`. Unreachable from the real adapter. |
| (b) | SA-3 reuses `EVENTS.confirmation_closed`, guarded only in `replyNotChecked` | **Accept.** The text ("no longer open (expired or already answered); nothing was saved") is true on this path today: the only committers are `confirmAndCommit` from this session's own turns, so another path can only have declined or lapsed it. I read every caller of `modelTurn` (`input_handlers.ts:91`, `keypad_flow.ts:86,107`, `confirmation_flow.ts:165,315`, `call_session.ts:394`): each adds caller words or an event after any code line. A general guard in `modelTurn` would be defence in depth (see limits). |
| (c) | SA-2 reason only when `error_kind` is `invalid_response` | **Accept.** A timeout (or abort) whose error was an `LlmUnusableResponse` keeps the two fields, as the ruling lists for timeouts; the log line still has the reason. No test pins it (mutation M11). |
| (d) | SA-4 trigger is "the model was asked after code handled the input", wired only in `handleCallerInput` | **Accept.** Code-handled inputs with no model round either speak (emergency, card removed, silence reprompts, limit and cap closes, fallback machine) or must stay silent (late input after a hang-up or during a transfer, input after the end). The transfer-failure turn always speaks `transfer_failed` first. Extra inputs I ran: whitespace-only model text after a key press (line said once), a read-only tool round then an empty round after a key press (line said, model asked twice, no retry), a silent `end_call` after a key press (no line, hang-up), the model failing twice after a key press (fallback apology, no line), the transport ending the call during the model round (nothing said), two code-handled turns in a row (line once in each; no request ended on an assistant message). |
| (e) | A non-string-name call keeps its raw `arguments` in the history | **Accept only with SAR-2's small fix, or register it.** Proxy or function arguments make `snapshot()` throw (observed). Unreachable with the real adapter (`JSON.parse` output). Nothing from them reached an audit row or a spool record. |

## Other checks (all observed unless marked)

- SA-1, more hostile names through the public registry (`CallHarness`): a revoked Proxy, a function whose
  `Symbol.hasInstance` getter throws, a `String` subclass naming a real tool, a cross-realm `String` object
  (`vm.runInNewContext`), a cross-realm trapped Proxy. Each: no throw, `{ status: "refused", code:
  "unknown_tool" }`, exactly one row `{ attempted_name_length: 0, name_type, scope: "public" }`, no getter
  or trap ran.
- A name with a lone surrogate and a 1,000,000-character name (strings): refused `unknown_tool`, rows
  `{ attempted_name_length: 4 }` and `{ attempted_name_length: 1000000 }`, nothing of the name stored.
- `refuseNonStringName` is reachable from model input only through `toolCallOf`, whose `name_type` comes
  from `typeof` alone; the event's own fields cannot set it (read, not run as an attack). No code under
  `src/` outside the registry and `model_tool_call.ts` calls it.
- Public/owner separation: there is no owner code under `src/` yet; the owner registry is the same class
  with its own `#scope` (SA-1 proofs cover `scope: "owner"`). `pnpm boundaries` in the copy printed
  "import boundaries: ok". `model_tool_call.ts` imports only `src/tools/registry_checks.ts`.
- `git diff bfb018d a28bddc -- tests | wc -c` printed 0: the implementer changed no test.
- The five sweep-A files in the copy: 5 files, 138 passed (227 s under load).

## Mutation sweep

27 mutations, each applied to a pristine copy of one file in a mutation copy, run against the suite named, then (if it survived) against a broad set: the five sweep-A files, `unknown_tool_name_never_stored`, `reply_not_checked_unspoken`, `model_edge_round3_loop`, `model_edge_loop`, `w2_13b_never_unscreened_pins`, `w2_13b_never_unscreened_hangup` and `tests/e2e` (12 files, 285 tests). Each file was restored from the worktree by absolute path after its run (`diff -rq` of each copy's `src` against the worktree printed nothing at the end). Runner: `scratchpad/mutants.py`; raw results `scratchpad/mutants-{0,1,2}.jsonl`.

**16 killed, 11 survived** (of which M18 to M21 and M24 are equivalent or equivalent in effect).

Survivors that matter: M17 (no test holds the mode guard), M07 (non-string id unpinned), M10 (refuseCall row not asserted exactly), M27 and M11 (decisions (d) and (c) unpinned).

| # | Mutation (file) | Ran | Result |
|---|---|---|---|
| M01 | registry: remove the non-string guard in execute (`src/tools/registry.ts`) | sweep_a_sa1_non_string_tool_name, unknown_tool_name_never_stored | Killed: Tests  32 failed | 71 passed (103); first failing test: "an object whose conversions all throw: the call returns unknown_tool and does not throw" |
| M02 | registry: tool_unknown row loses scope (`src/tools/registry.ts`) | sweep_a_sa1_non_string_tool_name, unknown_tool_name_never_stored | Killed: Tests  30 failed | 73 passed (103); first failing test: "an object whose conversions all throw: one tool_unknown row with length 0, the type word and the scope only" |
| M03 | nonStringType: treat objects as strings (`src/tools/registry_checks.ts`) | sweep_a_sa1_non_string_tool_name, unknown_tool_name_never_stored | Killed: Tests  15 failed | 88 passed (103); first failing test: "an object whose conversions all throw: the call returns unknown_tool and does not throw" |
| M04 | nonStringType: constant type word (`src/tools/registry_checks.ts`) | sweep_a_sa1_non_string_tool_name, unknown_tool_name_never_stored | Killed: Tests  9 failed | 94 passed (103); first failing test: "a Proxy of a function whose every trap …: one tool_unknown row with length 0, the type word and the scope only" |
| M05 | refuseNonStringName: attempted_name_length 1 (`src/tools/registry.ts`) | sweep_a_sa1_non_string_tool_name, unknown_tool_name_never_stored | Killed: Tests  16 failed | 87 passed (103); first failing test: "an object whose conversions all throw: one tool_unknown row with length 0, the type word and the scope only" |
| M06 | toolCallOf: raw name kept in the non-string branch (`src/receptionist/model_tool_call.ts`) | sweep_a_sa5_loop_non_string_tool_name | Killed: Tests  13 failed | 13 passed (26); first failing test: "a Proxy whose every trap throws: the turn does not throw; the call continues as for an unknown string name" |
| M07 | toolCallOf: non-string id coerced with String() (`src/receptionist/model_tool_call.ts`) | sweep_a_sa5_loop_non_string_tool_name | **Survived.** No test gives a non-string id (decision (a) is unpinned). With `String()` a Proxy id would throw in the loop. Matters (Low): add a pin. Own suite: Tests  26 passed (26); broad set: exit 0, Tests  285 passed (285). |
| M08 | recordedCall: name_type leaks into the history (`src/receptionist/model_tool_call.ts`) | sweep_a_sa5_loop_non_string_tool_name | **Survived.** `name_type` in the assistant message is ignored by `buildBody`; harmless today. Does not matter. Own suite: Tests  26 passed (26); broad set: exit 0, Tests  285 passed (285). |
| M09 | executeToolCall: always registry.execute (placeholder name) (`src/receptionist/model_tool_call.ts`) | sweep_a_sa5_loop_non_string_tool_name | Killed: Tests  5 failed | 21 passed (26); first failing test: "an object whose conversions all throw: no trap or conversion runs; the registry's tool_unknown row names the t" |
| M10 | refuseCall: name_type branch audits the placeholder length (`src/receptionist/model_tool_call.ts`) | sweep_a_sa5_loop_non_string_tool_name | **Survived.** The SA-5 `refuseCall` tests check no `tool_name` and nothing carried, not the exact `attempted_name_length: 0`. Low: the row would say 17 (the placeholder's length), nothing of the value. Assert the row exactly. Own suite: Tests  26 passed (26); broad set: exit 0, Tests  285 passed (285). |
| M11 | fallbackAuditData: reason added for any error kind (`src/receptionist/fallback_flow.ts`) | sweep_a_sa2_fallback_reason_audit | **Survived.** Decision (c) is unpinned: no test has a timeout whose error is an `LlmUnusableResponse`. Low. Own suite: Tests  31 passed (31); broad set: exit 0, Tests  285 passed (285). |
| M12 | fallbackAuditData: refusal_category on every reason (`src/receptionist/fallback_flow.ts`) | sweep_a_sa2_fallback_reason_audit | Killed: Tests  18 failed | 13 passed (31); first failing test: "stop_max_tokens: the row is exactly error_kind, error_class and unusable_reason" |
| M13 | fallbackAuditData: reason dropped (`src/receptionist/fallback_flow.ts`) | sweep_a_sa2_fallback_reason_audit | Killed: Tests  26 failed | 5 passed (31); first failing test: "stop_max_tokens: the row is exactly error_kind, error_class and unusable_reason" |
| M14 | SA-3: guard removed (`src/receptionist/confirmation_flow.ts`) | sweep_a_sa3_reply_not_checked_history, reply_not_checked_unspoken | Killed: Tests  4 failed | 3 passed (7); first failing test: "the read-back lapsed meanwhile and anot…: the model is asked and the request's last message is not the assista" |
| M15 | SA-3: event added always (`src/receptionist/confirmation_flow.ts`) | sweep_a_sa3_reply_not_checked_history, reply_not_checked_unspoken | Killed: Tests  1 failed | 6 passed (7); first failing test: "PIN the read-back lapses while 'not caught' is said: the request ends with the lapse event and the model answe" |
| M16 | SA-4: texts guard removed (`src/receptionist/model_turn.ts`) | sweep_a_sa4_empty_turn_line | Killed: Tests  2 failed | 25 passed (27); first failing test: "PIN the model answers the declined "No.": only the model's words" |
| M17 | SA-4: mode guard removed (`src/receptionist/model_turn.ts`) | sweep_a_sa4_empty_turn_line | **Survived.** Every tested fallback entry speaks the apology first, so the `texts` guard hides the mode guard. No test has a non-normal mode with nothing said (for example spool entered quietly). Low-Medium: the only line of defence for spool/fallback turns that stay silent. Own suite: Tests  27 passed (27); broad set: exit 0, Tests  285 passed (285). |
| M18 | SA-4: ended guard removed (`src/receptionist/model_turn.ts`) | sweep_a_sa4_empty_turn_line | **Survived, equivalent.** `finish()` sets `hungUp` with `ended`, so `hungUp` covers it. Own suite: Tests  27 passed (27); broad set: exit 0, Tests  285 passed (285). |
| M19 | SA-4: hungUp guard removed (`src/receptionist/model_turn.ts`) | sweep_a_sa4_empty_turn_line | **Survived, equivalent in effect.** A hang-up in this turn is also in `turn.actions`; a hang-up in an earlier turn never reaches `handleCallerInput` (`call_session.ts` returns early). Own suite: Tests  27 passed (27); broad set: exit 0, Tests  285 passed (285). |
| M20 | SA-4: awaitingTransfer guard removed (`src/receptionist/model_turn.ts`) | sweep_a_sa4_empty_turn_line | **Survived, equivalent in effect.** A transfer in this turn is in `turn.actions` and the transfer tool always speaks; an earlier transfer never reaches `handleCallerInput`. Own suite: Tests  27 passed (27); broad set: exit 0, Tests  285 passed (285). |
| M21 | SA-4: turn-action guard removed (`src/receptionist/model_turn.ts`) | sweep_a_sa4_empty_turn_line | **Survived, equivalent in effect.** `hungUp` and `awaitingTransfer` cover the same turns. Own suite: Tests  27 passed (27); broad set: exit 0, Tests  285 passed (285). |
| M22 | SA-4: hangup, transfer and action guards all removed (`src/receptionist/model_turn.ts`) | sweep_a_sa4_empty_turn_line | Killed: Tests  1 failed | 26 passed (27); first failing test: "PIN the model hangs up after the declined "No." without a word: no line after a hang-up" |
| M23 | SA-4: flag inverted (model-only turns marked) (`src/receptionist/dialogue_loop.ts`) | sweep_a_sa4_empty_turn_line | Killed: Tests  21 failed | 6 passed (27); first failing test: "a "No." to the heard read-back, closed …: code says the fixed line once and the turn ends normally" |
| M24 | SA-4: flag always set (`src/receptionist/dialogue_loop.ts`) | sweep_a_sa4_empty_turn_line | **Survived, equivalent in effect.** A model-only turn that ends silent is already sent to the fallback by MR-3 (`empty_reply`), so the line is never reached. Own suite: Tests  27 passed (27); broad set: exit 0, Tests  285 passed (285). |
| M25 | SA-4: line said before routing (`src/receptionist/input_handlers.ts`) | sweep_a_sa4_empty_turn_line | Killed: Tests  21 failed | 6 passed (27); first failing test: "a "No." to the heard read-back, closed …: code says the fixed line once and the turn ends normally" |
| M26 | SA-4: line emitted but not recorded in history (`src/receptionist/model_turn.ts`) | sweep_a_sa4_empty_turn_line | Killed: Tests  1 failed | 26 passed (27); first failing test: "after the declined "No.", the next request has the line as one assistant entry" |
| M27 | SA-4: model-only empty also gets the line (flag ignored) (`src/receptionist/model_turn.ts`) | sweep_a_sa4_empty_turn_line | **Survived.** No tested turn in normal mode ends with nothing said without a model round, so the flag is never decisive in the tests. Decision (d) ("only after the model was asked") is unpinned. Low. Own suite: Tests  27 passed (27); broad set: exit 0, Tests  285 passed (285). |

## Limits to register in `docs/limitations.md`

1. Model tool-call `arguments` and `provider_content` are not normalised: a port other than the real
   adapter that returns a Proxy, a function or another non-cloneable value there makes the turn throw at
   the next `snapshot()`. The real adapter returns `JSON.parse` output and its own captured blocks.
2. A non-string tool-call id becomes `""` and is refused `invalid_call` with no audit row; two in one round
   collide. In-process the call continues normally; whether the provider refuses the following request
   is not run. Unreachable from the real adapter.
3. `unusable_reason`, `refusal_category` and `error_class` in the `llm_fallback_entered` audit row are
   closed sets only as far as the adapter keeps them closed (the real adapter does); the session does not
   re-check them at run time (unless SAR-3 is fixed).
4. SA-4: "said" means "emitted in this turn". A line emitted and then cut by a barge-in counts as said;
   the fixed line is not added after it.
5. SA-4: a `pendingSpool` set during the turn (a failed spoken report) does not stop the fixed line; the
   next turn spools (implementer's statement; not run by me).
6. SA-4: a model that answers code-handled input with nothing, turn after turn, is not audited: each such
   turn ends on the fixed line with no row. MR-3 still catches model-only silent turns.
7. SA-3 is guarded in `replyNotChecked` only. No general check stops `modelTurn` from sending a history
   that ends with an assistant message; every current caller adds caller words or an event first (read).
8. `ToolRegistry.refuseNonStringName` is public; its `name_type` is limited to the `typeof` words only by
   TypeScript. Any code holding a registry could write a `tool_unknown` row with another word.
9. The placeholder `"invalid_tool_name"` can be sent by the model as a real string name; it is then an
   unknown name of length 17, indistinguishable in the history from the placeholder. No tool has that name.

## Commands run (exit codes)

All runs in the scratch copies; exit codes as observed. Load average 115 to 150 throughout.

| Command (cwd) | Exit | Output |
|---|---|---|
| `cp -R var/wt/sweep-a scratchpad/rv-sweep-a` | 0 | copy made; `diff -rq` of `src` against the worktree: identical |
| `git -C var/wt/sweep-a log/diff/status` (read only) | 0 | 13 files changed in `a28bddc`; `diff bfb018d a28bddc -- tests \| wc -c` = 0 |
| `pnpm exec vitest run` the five sweep-A files (rv-sweep-a) | 0 | 5 files, 138 passed, 227 s |
| `pnpm exec vitest run tests/unit/receptionist/zz_rv_sweep_a.test.ts` (rv-sweep-a; first run, console logging) | 1 | 22 tests, 5 failed (the TOCTOU name and id, Proxy and function arguments, SA-2 reason): SAR-1, SAR-2, SAR-3 |
| same file, observations written to `scratchpad/rv-notes.log` | 1 | the same 5 failed, 17 passed; notes quoted above |
| same file `-t "SA-4"` after fixing my own `end_call` arguments and adding a transfer case | 0 | 9 passed, 14 skipped |
| `pnpm exec vitest run tests/unit/receptionist/sweep_a_sa3_reply_not_checked_history.test.ts` (mut0, baseline before mutating) | 0 | 6 passed |
| `python3 scratchpad/mutants.py scratchpad/mut{0,1,2} i 3` (three in parallel) | 0 | 27 mutations: 16 killed, 11 survived (table above); each mutant run 85 to 370 s |
| `pnpm boundaries` (rv-sweep-a) | 0 | "import boundaries: ok" |

My first SA-4 `end_call` attack used empty arguments (invalid for `end_call`), so it ran out of scripted steps and went to the fallback: my mistake, not a finding; the corrected run is the one reported. No test failed from load alone that I could see: every failing test above failed on its assertion, not on a timeout.

Not run: `pnpm sim:all` separately (the e2e fixture file ran inside every broad mutation run and passed), the provider's response to a tool_use id `""`, the transport's behaviour after a thrown turn, the `pendingSpool` case of SA-4, lint and typecheck (the coordinator's gate runs them).
