# Security check: sweep A, fix round 1 (`3864a69..6b9d42b`)

Reviewer: the same independent reviewer as the first review (role 3 of 3). I wrote none of this code or
these tests. Date: 2026-11-17. Worktree `var/wt/sweep-a` read only, HEAD `6b9d42b`, status clean; no git
state changed. All runs were in a fresh real copy, `scratchpad/rv2-sweep-a` (`cp -R` of the worktree at
`6b9d42b`; `diff -rq` of `src` against the worktree: identical). Mutations ran in `scratchpad/m2c0..2`
(rsync of the worktree without `node_modules`; `node_modules` is a symlink to `rv2-sweep-a/node_modules`).
The old/new behaviour diff also ran in the first review's copy `scratchpad/rv-sweep-a` (its `src` is
`a28bddc`). Load average was 67 to 98.

## Verdict

**approved with fixes**

SAR-1 to SAR-5 are all closed. I found two new Low findings (SAC-1, SAC-2) and one test gap (SAC-3).
None of them has a path from the real adapter. Each can be fixed with a pin, or registered instead: none
blocks the merge if registered.

## SAR-1 to SAR-5

| | Status | Evidence (observed) |
|---|---|---|
| SAR-1 (TOCTOU on `name`, `id`; widened to `type`, `arguments`) | **closed** | I used a port that hands the loop a plain async iterator, so nothing but the loop reads the event. Counting getters on `type`, `name`, `id`, `arguments` (string name) and `text` were each read exactly once. Each second read would have returned a trapped Proxy or the other type. The turn did not throw and the model's next answer was spoken: `{"reads":{"type":1,"name":1,"id":1,"arguments":1},"out":{"threw":false,"said":"Sorry about that. How can I help?"},"touched":[]}` (5 cases). My first-review attacks, re-run unchanged on the new code: `RV-TOCTOU-NAME` and `RV-TOCTOU-ID` now `reads: 1`, `threw: false`, snapshot ok. |
| SAR-2 (raw arguments of a non-string-name call) | **closed** | A counting getter on `arguments` with name `42` was never read (`reads.arguments` absent). The history holds `arguments: {}`. With Proxy or function arguments the turn does not throw, the next answer is spoken, and the caller-like text is in no audit row (`RV2-ARGS-HOSTILE ... false`). The old `RV-ARGS` cases now pass too. |
| SAR-3 (reason and category closed at run time; widened to the log line) | **closed** | Through the loop: a refusal with category `ana_lima_4165550123` gave row `{error_kind, error_class, unusable_reason: "stop_refusal", refusal_category: null}`, and the log line held the same (1 request, not retried). An outside reason gave row and log `{error_kind: "invalid_response", error_class: "LlmUnusableResponse"}` with no reason (2 requests: retried once, as before). Membership is exact for `constructor`, `__proto__`, `toString`, `hasOwnProperty`, a `String` object, an array, `42`, an object whose `toString` gives a word, a trapped Proxy (no trap ran), `STOP_REFUSAL`, and `" stop_refusal"`: all are rejected, and the category becomes `null`. |
| SAR-4 (non-string id; record) | **closed** | Record corrected (`stages/05_implement/output/2026-11-17-sweep-a-round1-fixes.md`, "Correction for G4"). It matches what I observed in round 0 and again now (`RV-ID-ONE`, `RV-ID-TWO`: no throw, refused `invalid_call`, normal mode, next answer spoken). The pins in `sweep_a_r1_non_string_id.test.ts` kill M07 adapted to the new code (below). |
| SAR-5 (test gaps M07, M10, M11, M17) | **closed** | Re-run on the new code: M07 (id `String()`-coerced) killed by `sweep_a_r1_non_string_id` (2 of the PIN tests failed). M10 killed by `sweep_a_r1_pins` "M10 ... asserted whole". M11 killed by `sweep_a_r1_pins` "M11: a timeout whose error is an unusable response". M17 and M27 were accepted without a test: **I agree with both** (see below). |

**M17 and M27.** I agree, on reasoning (not run):
- **M17.** During `handleCallerInput` the mode leaves `normal` only on paths that speak (the fallback apology, the spool apology) or throw (an outage goes to `recover`, which skips `sayIfNothingSaid`). The one quiet switch to spool, `keepLateInput` (`caller_input.ts:325-367`), runs outside `handleCallerInput` (`call_session.ts` returns before it). So the mode guard is defence in depth only.
- **M27.** In normal mode, no path through `routeInput` ends with nothing said without a model round. So the flag is equivalent in effect.

## New findings

### SAC-1 (Low): a text delta's `text` is read once but never type-checked; a non-string is spoken and stored

Where: `src/receptionist/model_tool_call.ts:63` (`modelEventOf` passes `text` through as given), then
`src/receptionist/lookahead.ts:25` (`NON_WHITESPACE.test(delta)` converts it) and
`src/domain/safety/sentence_splitter.ts:63` (`this.buffer += delta` converts it again).

Reproduction (scratch `rv2-sweep-a/tests/unit/receptionist/zz_rv2_sweep_a.test.ts`, "text is $label").
One text event with a non-string `text`, then `done`; caller speech "Hello?". Observed:
```
text undefined:                     said "undefined"                         mode normal
text 4165550123 (a number):         said "4165550123"                         history carries it
text { toString: () => "Your number is ana_lima_4165550123. " }: said that sentence; history carries it
text { toString counting }:         toString called 2 times; said "Hi."
text Symbol(...):                   no throw; the attempt failed and was retried; the next step was spoken
text trapped Proxy:                 a trap ran (touched ["trap get"]); retried; the next step was spoken
```
No audit row carried the text. The spoken text passed the spoken-claims guard. The object case is a
second read in the conversion sense: two conversions that may answer differently (whitespace first, then
words). The text can reach the transcript, so the spool record too (reasoned, not run). Real-adapter path:
none (`anthropic_reader.ts:195` yields only when `typeof delta.text === "string"`).
Smallest fix: in `modelEventOf`, `text: typeof text === "string" ? text : ""` (or treat a non-string as
an unusable response). Needs a test first: yes.

### SAC-2 (Low): `error_class` is still the thrown error's own `name`, in the audit row and the log line

Where: `src/receptionist/model_failure.ts:12` (`error instanceof Error ? error.name : typeof error`),
written by `src/receptionist/fallback_flow.ts:61-64`. This is unchanged code (the move is textually
identical, see item 4).

Reproduction (scratch, "type getter throws an Error named with caller text"): an event whose `type`
getter throws an `Error` with `name = "ana_lima_4165550123"`. Observed: no throw; the fallback apology was
spoken; the row was `{"error_kind":"invalid_response","error_class":"ana_lima_4165550123"}`.
G3 closed the reason and the category; `error_class` is now the one open text field in that row and
line. This was already in my first review's limit 3 and in the implementer's "known weaknesses".
Real-adapter path: only if a dependency throws an error whose `name` carries data (not run; adapter and SDK
error names are fixed class names). Smallest fix: write the constructor name only for the port's own
error classes, else a fixed word such as `"Error"`. Or keep it as the registered limit. Test first if
fixed: yes.

### SAC-3 (Low, test gap): membership by `String(value)` survives the frozen proofs

The mutant N13 (`REASON_SET.has(String(value))`) passes all 93 `sweep_a_r1_*` tests and the broad set
(20 files). It would accept a `String` object, a one-element array or an object whose `toString` gives a
word. It would also run a Proxy's traps inside the `catch` of `streamOnce`. My scratch membership test
kills it (4 failures: `String` object, array, object with `toString`, Proxy). Smallest fix: pin those four
values in `sweep_a_r1_reason_closed_set` (for both the reason and the category). No code change.
Also N12 survives: reading `content` on every event, a read the kind does not need. The G1 proofs count the
needed fields but not extra ones. My Proxy-event test shows that today only the needed fields are read:
`["type","name","id","arguments"]` for a tool call, `["type","text"]` for text, `["type","content"]` for
done. Optional pin.

## Item 2: the event itself a Proxy (observed)

- A Proxy event whose `get` trap records every key, and whose `has`, `ownKeys`, `getPrototypeOf` and
  `getOwnPropertyDescriptor` traps throw. `modelEventOf` read exactly `["type","name","id","arguments"]`
  (string name), `["type","name","id"]` (number name), `["type","text"]` and `["type","content"]`. Each key
  was read once and no throwing trap ran. No destructuring or spread touches the event. The `extra` and
  `usage` keys were never read.
- Through a real turn the same Proxy saw `["type","then","type","name","id","arguments"]`. The first `type`
  is `ScriptedLlmClient`'s own `withDone` (`scripted.ts`, `events.some((e) => e.type === "done")`). The
  `then` is the async generator's `yield` awaiting the value. Both are the test port's reads, not the
  loop's. With a plain iterator port the loop's count is 1 (SAR-1 row).
- `type` getter that throws: caught as an adapter failure; the fallback apology is spoken; no throw (and
  SAC-2's `error_class`).
- `type` that is `5`, `null` or a symbol: treated as the end of the response (compared by `===` only). On a
  model-only turn nothing is said, so MR-3 retries once and then speaks the fallback apology. Never silent,
  never a throw.
- `done.content` a trapped Proxy after a tool call: the next round's `snapshot()` throws
  (`{"threw":true,"error_class":"DOMException"}`). This is the registered limit (provider content not
  normalised); unchanged. No real-adapter path: the adapter builds its own captured blocks.
- With the real adapter: no path for any of the above. It yields plain literals, with `text` checked as a
  string and the tool name and id refused when not strings.

## Item 3: G3

- **Exact membership**: two `Set`s, `has` by SameValueZero, no property lookup (`port.ts:248-263`).
  Observed rejections are listed in the SAR-3 row.
- **One source**: `UnusableReason = (typeof UNUSABLE_REASONS)[number]` and `RefusalCategory =
  (typeof REFUSAL_CATEGORIES)[number] | null`, so the type cannot gain a word the list lacks.
  `anthropic_models.ts:140` keeps its own provider list typed `readonly RefusalCategory[]`, so it can only
  hold port words.
- **No bypass today**: the only caller of `enterLlmFallback` is `model_turn.ts:95`, with the loop's
  outcome. The outcome's reason and category come only from `unusableOf` (`dialogue_loop.ts:113-118`) or the
  literal `empty_reply` (`dialogue_loop.ts:170`). No other code under `src/` reads `unusable_reason`,
  `refusal_category` or `error.reason` (searched with grep).
- **Retries and the fallback unchanged**: I ran one script against the old code (`a28bddc`, in
  `rv-sweep-a`) and the new code (`rv2-sweep-a`). It covered all 18 reasons, each followed by the same
  error again and by a good answer, a refusal with each of the 8 category values (the 6 words, `null`,
  none), and an outside reason (twice, and then a good answer). It recorded the request count, mode, words
  spoken, audit row and log line. **45 of 46 cases are identical.** The one difference is the intended one:
  the outside reason, which now has no `unusable_reason` in the row and the log line.

## Item 4: `classify`

The function body `classify` in `a28bddc:src/receptionist/dialogue_loop.ts` and in
`src/receptionist/model_failure.ts` (with `export` removed) are identical: `diff` exit 0, no output.
`pnpm boundaries` in `rv2-sweep-a`: exit 0, "import boundaries: ok".

## Item 5: mutation sweep of the new code

The suite was the five `sweep_a_r1_*` files (93 tests). A survivor then also ran against a broad set: those
five, `sweep_a_sa1`, `sweep_a_sa2`, `sweep_a_sa5`, `model_edge_loop`, `model_edge_loop_round1` and
`tests/unit/adapters` (20 files, 264 tests). Each file was restored from the worktree by absolute path;
`diff -rq` of each copy's `src` against the worktree printed nothing at the end. Runner:
`scratchpad/mutants2.py`; results: `scratchpad/mutants2-{0,1,2}.jsonl`.

| # | Mutation | Result |
|---|---|---|
| N01 | `toolCallOf` reads `name` twice | killed: 3 failed; "name: the getter is read exactly once" |
| N02 | `modelEventOf` reads `type` twice | killed: 2 failed; "a tool-call event whose type turns into text_delta: the getter is read exactly once" |
| N03 | `arguments` read and kept for a non-string name | killed: 13 failed; "name a number, arguments a trapped Proxy: the turn does not throw" |
| N04 | one shared `{}` for every refused call | **survived** (93 passed; broad 263 passed, 1 skipped). Equivalent today: nothing writes to a refused call's arguments, and each `snapshot()` clones. Does not matter. |
| N05 | reason check dropped in `unusableOf` | killed: 19 failed |
| N06 | category check dropped | killed: 16 failed |
| N07 | membership by `in` on an object instead of the `Set` | killed: 8 failed; "reason constructor" |
| N08 | check moved to the audit row only (log line raw) | killed: 17 failed; "the log line has no unusable_reason field" |
| N09 | outside reason mapped to `request_shape` (not retried) | killed: 19 failed |
| N10 | outside category written as `"other"` | killed: 16 failed |
| N11 | `toolCallOf` reads `id` twice | killed: 3 failed; "id: the getter is read exactly once" |
| N12 | `modelEventOf` reads `content` for every event | **survived** (broad passed). A read the kind does not need; no test counts extra reads (SAC-3, optional pin). |
| N13 | membership by `String(value)` | **survived** the 93 and the broad set; **killed by my scratch test** (4 failed). Matters: SAC-3. |
| N14 | `refusal_category` read for every reason | **survived**. Equivalent: an error field, read once, unused. |
| N15 | `arguments` read as `event.arguments ?? event.arguments` | **survived**. A weak mutant: equivalent for any non-nullish arguments (one read). Not meaningful. |

Plus the first review's survivors re-run on the new code: M07 (adapted to `rawId`), M10 and M11, all
killed (see the SAR-5 row).

## Item 6: nothing the first round held is weakened

The fresh copy ran 14 files, exit 0, **365 passed** (394 s):
- the five `sweep_a_sa*` files;
- the five `sweep_a_r1_*` files;
- `unknown_tool_name_never_stored`, `model_edge_loop`, `model_edge_loop_round1`;
- `tests/e2e` (65 fixtures).

My first-review attack file, run unchanged on the new code, passed every case it had passed before. The
SA-4 notes are identical to round 0. The five cases that failed in round 0 (SAR-1, SAR-2 and SAR-3) now
pass. The EC-10a load failure was not hit (that file was not in my set).

## Changes to the limits for `docs/limitations.md`

1. Limit 1 (non-normalised model values) narrows. The arguments of a call whose name was not a string are
   now `{}` and never read. What stays: hostile `arguments` on a known string name, and `provider_content`
   (observed: a Proxy `done.content` still makes the next `snapshot()` throw).
2. Limit 3 narrows. `unusable_reason` and `refusal_category` are closed at run time in the row and the log
   line, and a category outside the set is written `null` (not `"other"`, by ruling). What stays:
   `error_class` is the thrown error's own `name` (SAC-2), unless it is fixed.
3. New, unless SAC-1 is fixed: a text delta's `text` is read once but not type-checked. A port other than
   the real adapter can have `undefined` or a number spoken and stored in the history.
4. Test note (not a limit): `ScriptedLlmClient` reads each event's `type` once itself (`withDone`), and its
   async generator reads `then`. A read-count test through it sees those reads too.
5. Limits 2 and 4 to 9 of the first review are unchanged. For limit 2, the record now states the
   in-process behaviour correctly.

## Commands run (exit codes)

| Command (cwd) | Exit | Output |
|---|---|---|
| `git -C var/wt/sweep-a log/status/diff` (read only) | 0 | HEAD `6b9d42b`, clean; `diff --stat 3864a69 6b9d42b`: 12 files |
| `cp -R var/wt/sweep-a scratchpad/rv2-sweep-a`; `diff -rq` of `src` | 0 | identical |
| `diff` of `classify` (old `dialogue_loop.ts` vs `model_failure.ts`) | 0 | no difference |
| `pnpm exec vitest run zz_rv2_sweep_a.test.ts zz_rv_sweep_a.test.ts` (rv2) | 1 | 71 tests, 5 failed: my own counting-getter tests through `ScriptedLlmClient`, which reads `type` itself (`reads.type: 2`). A harness artefact, settled by the next run. The other 66 passed. |
| `pnpm exec vitest run zz_rv2_sweep_a.test.ts -t "never reads the event"` (rv2, plain-iterator port) | 0 | 5 passed: one read per field |
| `RV_DIFF_OUT=... pnpm exec vitest run zz_rv2_retry_diff.test.ts` (rv2, new code) | 0 | 46 cases |
| same in `rv-sweep-a` (old code `a28bddc`) | 0 | 46 cases; 45 of 46 identical to new |
| `python3 mutants2.py m2c{0,1,2} i 3` (three in parallel) | 0 | 15 mutations: 10 killed, 5 survived (N04, N12, N14, N15 equivalent or weak; N13 a gap) |
| N13 applied in `m2c0` + `vitest run zz_rv2_sweep_a.test.ts -t "reason .* is not a word"` | 1 | 4 failed (the mutant is killed by my scratch test); file restored |
| M07r, M10r, M11r on the new code, `vitest run sweep_a_r1_non_string_id sweep_a_r1_pins` (three copies in parallel) | 1, 1, 1 | all three killed; files restored |
| `pnpm boundaries` (rv2) | 0 | "import boundaries: ok" |
| `pnpm exec vitest run` the 14-file set of item 6 (rv2) | 0 | 14 files, 365 passed |

Not run: the transport after a thrown turn; a real provider; the spool record for SAC-1's text; lint and
typecheck (the coordinator's gate).
