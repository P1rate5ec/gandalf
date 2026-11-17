# Review: the model edge (lane A, commit `486a911` on `rebuild/model-edge`)

Date: 2026-11-16. Reviewer: an independent agent (opus) that wrote none of the code, working in
its own copy; filed by the coordinator. Nothing was run against the real API.

## Verdict, round 0: APPROVED WITH FIXES

The request the two adapters send matches the provider's current reference for Opus 5.5, Sonnet
5.5 and Haiku 5.5, field by field, streaming and not, with and without fallbacks. Nothing
Critical or High. Five Medium findings to fix before the lane merges.

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| MR-1 | Medium | The reply judge accepts `stop_sequence` as a clean stop although it sends no stop sequences (`src/adapters/reply_judge/anthropic.ts:96-99`); it still yields a verdict, "agreed" included | Fix. A stop reason is clean only if the request could produce it. The existing test "the right word with stop reason stop_sequence counts" is superseded and rewritten to expect a bad answer |
| MR-2 | Medium | A repeated `content_block_stop`, or two tool blocks with one id, deliver the same tool call twice (`anthropic.ts:527-554`, `:443-451`): the tool's words are spoken twice and the next request carries two results for one id, which the provider refuses | Fix: both are an unusable response |
| MR-3 | Medium | A clean stop with only a thinking block leaves the caller in silence (`src/receptionist/dialogue_loop.ts:351`) | Fix: a clean response with no visible text and no tool call is unusable; retried once, then the controlled fallback |
| MR-4 | Medium | Inside a turn the model is sent, as its own words, text the caller never heard (text the guard replaced, text dropped before a tool call) | Fix: when the spoken text differs from the captured text, that message is stale: its spoken form is sent and reasoning is dropped from there on. The history's rule stands: assistant text is exactly what was emitted |
| MR-5 | Medium | With fallbacks on, one request can bill several attempts but the spend estimate covers one; an unusable response loses its usage; the judge is charged one attempt | Fix: the estimate covers every attempt in the chain at the dearest rate in it; an unusable response carries the usage it read and the meter charges it |
| MR-6 | Low | After the 400 backstop resends a round without reasoning, every later round of the turn replays the earlier blocks and pays another refused request | Fix |
| MR-7 | Low | The adapter's `timeoutMs` does not bound the stream body (the SDK clears its timer at the headers); the dialogue loop's own timer protects calls today | Fix: a deadline over the whole stream |
| MR-8 | Low | A verdict with a duplicate key counts (the last key wins) | Fix: the text must equal the canonical form of the parsed object |
| MR-9 | Low | The reasoning allowance is fixed whatever the effort; `max_tokens` and context-window stops are retried with the identical request | Fix: the allowance scales with effort; those two stops are not retried |
| MR-10 | Low | `anthropic.ts` is 862 lines | Split along the reviewer's seams: request building, the stream reader, error mapping |
| MR-11 | Low | `provider_content` (raw unguarded text and tool input) stays in the history after its turn | Fix: dropped when the turn ends or is rewritten |
| MR-12 | Info | Text before the first tool block is spoken before the stop reason is known; inherent to live streaming | Recorded as a known limit |
| MR-13 | Info | A current model id outside the table (for example the most capable one, which the price list names) gets no effort field, so it runs slow at its default | Add the current ids the repository names to the table, from the reference |
| MR-14 | Info | `src/receptionist/confirmation_flow.ts:150-161` can leave the history ending with an assistant message, which the adapter now refuses before sending; the end state is the same controlled fallback as before | Recorded in `docs/limitations.md` for the call-path work |
| MR-15 | Info | `docs/limitations.md` rows CORE-1, CORE-2, F2-R2 are stale; a comment in `metered.ts` is wrong | Documents pass at the merge |

Also ruled into the fix round, from the implementer's own list: the stale sentence in
`src/cli/eval_callers.ts` that both adapters send `temperature` (and the assertion that pins it);
the evaluation providers' SDK client built without logging switched off; effort values not
checked against the model's range at configuration load.

## Verified and found sound

Scope (only the three rewritten assertions the record lists; no test deleted or skipped). ME-1 no
sampling field anywhere. ME-2 and ME-3 per model as the reference requires; the judge's closed
schema is supported by every model in the table and by their fallback targets; the 17 real tools
come out closed. ME-4 every unclean, missing or unknown stop is unusable and nothing held is
released. ME-5 hostile streams throw only the adapter's typed error (unknown block types, deltas
before their block, a 10,000-character tool name, a `__proto__` key, a lone surrogate). ME-7 the
digest is at least as strict as the server's check; across turns no reasoning is sent; the
backstop resends once per call and nothing runs or is spoken twice. ME-8, ME-9, ME-10 as
required. Judge: extra keys, other casing, arrays, nested objects, two objects, text around the
JSON and every unclean stop are all "cannot tell".

## Cannot be verified without the real API

Whether adaptive thinking, effort, strict tools and fallbacks are accepted together and by the
fallback models; whether the server's prefix check agrees with the digest; whether 4,096
reasoning tokens, the 8,000 ms model timeout and the 1,500 ms reply-check deadline suit a phone
turn; whether refusal categories and the beta stream format arrive as documented.

## Reviewer's commands (in its own copy), each exit 0

`pnpm lint`; `pnpm typecheck`; `pnpm boundaries`; `npx vitest run tests/contract tests/unit/receptionist tests/unit/evals tests/unit/config tests/unit/adapters`
(100 files, 1,182 tests); its 27 probe tests in three files (each "FINDING" test passes while its
defect is present; the fix round adopts them inverted).

## Re-review of fix round 1 (commit `3a83231`): APPROVED WITH FIXES

Every finding MR-1 to MR-11 and MR-13, the stale notice, the evaluation client's logging and the
effort check at configuration load: CLOSED. Each of the reviewer's ten round-0 probes that marked
a defect now fails because the defect is gone. The split of the adapter changes no behaviour. The
six rewritten assertions are superseded only as far as the rulings require. The three prices
added to `evals/model_prices.yaml` match the reference; the fallback chains in the capability
table match what the reference says the default fallback can route to; charging every attempt at
the dearest rate in the chain is an upper bound as long as only the listed models serve.

One new finding:

| ID | Severity | Finding | Coordinator's ruling |
|---|---|---|---|
| MR2-1 | Low | The spend meter charges a fallback-served response at the dearest model listed for the chain, never at the model that actually served it; a dearer model outside the chain would be under-charged (the reference says the targets are read at run time and more are expected) | Fix in round 2: a serving model outside the chain is charged at its own price, or the whole reservation if it has none, and logged |

Info, settled in round 2: a receptionist effort of `xhigh` or `max` asks for a 64,000-token
allowance inside an 8,000 ms deadline; refused at configuration load unless the timeout is raised.
Info, registered: once one message in a turn is stale, reasoning is dropped from every later
message of that turn (as ruled); the dry run sizes the receptionist's estimate for one attempt
and the reply check's for the whole chain (both labelled).

Reviewer's commands at `3a83231`, in its own copy: `pnpm lint` 0; `pnpm typecheck` 0;
`pnpm boundaries` 0; the contract, receptionist, evals, config, adapters and evals-integration
suites 0 (114 files, 1,369 tests); 14 new probes pass.

Round 2 is the last fix round for this lane (two-role process, D-032). There is no third review:
the coordinator runs the round's own tests and the reviewer's probe for MR2-1.
