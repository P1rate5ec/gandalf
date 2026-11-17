# Implementation record: the model edge (lane A, `rebuild/model-edge`, commit `486a911`)

Date: 2026-11-16. Written by the implementer (opus), condensed and filed by the coordinator.
These are the implementer's claims. They are not a verdict; the review is separate. Nothing here
has run against the real API.

## Requirements

ME-1 no sampling parameter. ME-2 thinking and effort set on purpose per model; an unknown model
id gets the most conservative request. ME-3 `max_tokens` sized for thinking plus the reply; the
reply judge answers through a closed schema and anything else is "cannot tell". ME-4 only a clean
stop (`end_turn`, `tool_use`) is acted on. ME-5 a malformed tool block is an unusable response.
ME-6 every tool definition is strict. ME-7 thinking blocks are replayed unchanged inside one
turn's tool loop and never in a way the provider can refuse. ME-8 no forced tool choice, no
prefill. ME-9 typed errors, nothing leaked, explicit timeout and retries. ME-10 refusal fallbacks
behind a setting. ME-11 model ids reported. ME-12 token usage includes thinking.

## Files

New: `src/adapters/llm/anthropic_models.ts` (the capability table both adapters share). Rewritten:
`src/adapters/llm/anthropic.ts`, `src/adapters/llm/port.ts`, `src/adapters/reply_judge/anthropic.ts`.
Edited: both factories, `src/adapters/reply_judge/port.ts` (`REPLY_JUDGE_MAX_TOKENS = 1024`),
`src/config/env.ts`, `src/receptionist/dialogue_loop.ts`, `tests/contract/llm/fake_provider.ts`
(new helpers only). Outside the brief's scope, smallest change, each with its reason:
`src/receptionist/history.ts` (`addAssistant` takes an optional fourth argument so a response's
content can reach the next round, ME-7); `src/evals/metered.ts` (spend estimates use the new
token ceiling, ME-12); `src/evals/dry_run.ts` (`temperature_set` by `Object.hasOwn`);
`src/cli/live_model.ts` (passes the new settings to the factories).

New tests: `tests/contract/llm/model_edge.test.ts` (89), `tests/contract/llm/strict_tools_registry.test.ts`
(4), `tests/contract/reply_judge/model_edge_judge.test.ts` (49), `tests/unit/receptionist/model_edge_loop.test.ts`
(5), `tests/unit/config/model_edge_env.test.ts` (9), `tests/unit/evals/model_edge_spend.test.ts` (5).

## Failing first, then passing (the implementer's runs)

Against the old adapters and loop: `model_edge` 67 failed of 83 (later 72 of 89 after six tests
were added, shown failing by swapping the old adapter back in); `strict_tools_registry` 3 of 4;
`model_edge_judge` 22 of 49; `model_edge_loop` 5 of 5; `model_edge_env` 9 of 9; `model_edge_spend`
5 of 5. Final: all pass. Final commands, each exit 0: `pnpm lint`; `pnpm typecheck`;
`pnpm boundaries`; `npx vitest run tests/contract` (12 files, 325 tests); the unit suites of the
receptionist, evals, config, adapters, simulator, engine, security and regression folders (129
files, 1,416 tests); the CLI, evals and HTTP integration suites (45 files, 330 tests).

## Existing assertions rewritten (each superseded by D-025 or by ME-3)

- `tests/contract/llm/anthropic_contract.test.ts`, "sends cache_control markers": the request
  literal no longer has `temperature: 0.2`; `expect(body.temperature).toBe(0.2)` became an
  absence check; `expect(body.max_tokens).toBe(256)` became `256 + REASONING_ALLOWANCE_TOKENS`.
- `tests/contract/reply_judge/anthropic_reply_judge.test.ts`, "max_tokens 5, temperature 0"
  (renamed): `toBe(5)` became `toBe(REPLY_JUDGE_MAX_TOKENS)`; the temperature assertion became an
  absence check. Same file, "the user content is exactly": `"temperature"` left the allowed keys.

## Decisions the implementer made (to be checked by the review)

1. Capability table: the three 5.5 models get `thinking: {type: "adaptive"}` (no `display`) and
   `output_config.effort`; never `disabled`, `budget_tokens`, `between_tools` or `tool_choice`.
   Haiku 5.5 gets no fallbacks. An unknown id gets no thinking, effort, strict tools or fallbacks,
   and one warning.
2. Effort defaults to `low` for the receptionist and the judge. New settings: `LLM_EFFORT`,
   `REPLY_JUDGE_EFFORT`, `LLM_REFUSAL_FALLBACKS` (on or off, default on).
3. `max_tokens`: receptionist 400 for the reply plus 4,096 for reasoning; judge 1,024. Neither
   number has been measured.
4. The judge's verdict is a closed JSON schema with one `verdict` key; only exactly that object
   counts. `stop_sequence` still counts as a clean stop for the judge.
5. Strict tools: schemas go through the SDK's own `transformJSONSchema`; unsupported constraints
   move into the description; every object is closed; `eager_input_streaming` is not set.
6. Text before the first tool block streams live; from the first tool block on everything is held
   until a clean stop; anything unclean throws `LlmUnusableResponse` and discards what was held.
7. Fallbacks: `fallbacks: "default"` on the beta endpoint, only for Opus and Sonnet with the
   setting on. A fallback block after a tool block makes the response unusable.
8. Thinking blocks (ME-7): a response with a tool call returns its content verbatim, bound to a
   digest of the model, system prompt, tools and messages it answered. Inside the current caller
   turn that content goes back unchanged while the digest still matches. From the first message
   whose prefix changed, thinking blocks are left out of it and every later one. Earlier turns
   always go back as spoken text and tool calls with no thinking. Backstop 1: a 400 on a request
   that carried thinking blocks is resent once with all of them removed. Backstop 2: a warning
   counts the thinking blocks sent when a fallback model served the turn. Cost: no reasoning
   carries over between caller turns; inside a turn the model sees its own raw text, including
   text the guard replaced, which the caller never heard, held in memory for the call.
9. Errors: most specific first; fixed messages and a `detail` field; no SDK error kept as
   `cause`; SDK retries 0; SDK logging off; `LLM_TIMEOUT_MS` stays 8,000.
10. A refusal or a refused request shape is never retried by the loop; every other unusable
    response keeps the existing one retry.
11. `LLM_MODEL` and `REPLY_JUDGE_MODEL` with surrounding whitespace are refused.

## Not proven

Every request-shape claim rests on the reference and the SDK 1.8.0 types alone: adaptive thinking
with effort, strict tools and fallbacks accepted together; the fallback models accepting the same
request; the beta stream format; whether the server judges a changed prefix as the digest does;
whether the token limits and the 8,000 ms timeout fit a phone turn; refusal categories arriving
as documented. ME-11: `LLM_MODEL` and `REPLY_JUDGE_MODEL` have no default in the repository; the
evaluation defaults (`claude-haiku-5-5` caller, `claude-opus-5-5` judge) are current.

## Found outside the scope, not fixed by the implementer

1. `src/tools/registry.ts:203` still coerces a tool name with `String(name)` (F2-R2); the adapter
   now stops non-string names first.
2. `src/cli/eval_callers.ts:554` and `:556` still say both adapters send `temperature`; the text
   is pinned by `tests/integration/evals/eval_callers_live_cli.test.ts:546-549`.
3. `docs/limitations.md` rows CORE-1, CORE-2 and F2-R2 need new entries.
4. `fallback_flow.ts`: the reason and the refusal category reach the structured log but not the
   audit row.
5. The evaluation budget prices every fallback attempt at the requested model's rate, which is
   not an upper bound if a fallback model costs more.
6. `src/adapters/eval_models/anthropic_request.ts:181` builds the SDK client without
   `logLevel: "off"`.
7. Effort values are not checked against each model's supported range.
