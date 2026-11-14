# Task r1-model-edge: independent review

Date: 2026-11-14. Reviewer: an opus agent that wrote neither the tests nor the code. Tree:
`task/model_edge` at `63bc32e` (proofs `4098ef6`). Probes, mutations and one real-PostgreSQL run
were done in the reviewer's own clones. Rulings: D-025. No call was made to the model provider.

## Verdict: NOT APPROVED (conditional)

The four rulings are carried out correctly on every path probed. One limitation is open and
reachable and breaks invariant 7 (RE-1). Fourteen of the planned mutations were not run (the
machine was under heavy load), so the mutation evidence is incomplete. Ruled by the coordinator:
RE-1 is fixed in this task, not registered; RE-2, RE-3, RE-4 and RE-6 are fixed; the proof gaps
are closed; the unrun mutations are run at the re-review.

## Findings

### RE-1 (Medium, invariant 7): a server that goes silent mid-query hangs the turn with no bound
- Where: `src/db/client.ts:138-143`. No read deadline and no keepalive.
- Sequence: one query succeeds through a TCP proxy; the proxy stops forwarding both ways; a query
  is run with a 500 ms statement timeout and a 500 ms connect timeout.
- Result (probe on PostgreSQL 17): after 8 077 ms the query was still pending and `health()` was
  `{ok:true}`.
- Consequence: each turn in flight at the freeze stays hung until the operating system gives up
  retransmitting (minutes). The brain has no request timeout or turn deadline, so the HTTP request
  hangs and the caller hears silence; the pooled client and any row lock stay held. New turns are
  not affected (they open new connections, hit the connect timeout and take the outage path).
- Recommended design: a socket-level read deadline in the client layer, not a turn deadline alone
  (a turn deadline abandons a database promise that can still commit after the caller was told
  "not done"). A `pg.Client` subclass passed through the pool's `Client` option, with keepalive
  on; a socket timeout of the statement timeout plus a grace, armed only while a query is active;
  on expiry the socket is destroyed with a typed error (code `08006`), which fails the active
  query structurally and makes the pool discard the client. A COMMIT in flight when the socket
  dies is ambiguous, as with any lost connection; the spool and replay idempotency must cover it.

### RE-2 (Low): values with surrounding spaces are accepted and kept untrimmed
- Where: `src/config/env.ts:31`. `LLM_MODEL=" model-x "` is accepted with its spaces, so every
  call would fail at the provider while `/readyz` reports the model configured.
- Also accepted for the `*_MS` variables: `0x10` and `1e3`.

### RE-3 (Low): a use-after-close and a TLS misconfiguration are classed as an outage
- Where: `src/db/client.ts:102-105`. A query after `close()` and `sslmode=require` against a
  server without TLS both become `DatabaseConnectError` 08001 (probes on PostgreSQL 17), so a
  programming or configuration error mid-life spools silently instead of failing loudly. At
  start-up the migration still refuses visibly. Coded failures pass through unchanged.

### RE-4 (Low): health turns ok on any release without an error, not only after a successful query
- Where: `src/db/client.ts:61`, `:164-167`. A client checked out and released with no query flips
  health back to ok. Impact is small because `/readyz` runs its own probe.

### RE-5 (Low, accepted): text that streamed before a tool block is already spoken when the stop turns out unclean
- Probe through `createCallSession` with the real adapter: the caller hears the complete first
  sentence, then the apology, then "Could I have your name, please?". The cut-off sentence is
  dropped, no tool runs, and the call goes on to lead capture. Inherent to streaming; goes to the
  limitations register.

### RE-6 (Info): an unterminated tool block is dropped silently; events after `message_stop` are delivered
- A tool block with no `content_block_stop` followed by a `tool_use` stop ends as `done` with no
  tool call. Nothing runs, but the response was unusable and should be reported as such.

## The commit path and a statement timeout
Probe on PostgreSQL 17: a COMMIT whose deferred trigger sleeps 2 s with a 300 ms statement timeout
committed and returned no error. `statement_timeout` never cancels COMMIT itself, so SQLSTATE
`57014` can only come from a statement before it, and the transaction then rolls back. A timed-out
COMMIT is never reported "not done" after it committed. A lock wait longer than the timeout now
takes the spool path, and the lead is kept.

## Mutations
| Mutation | Result |
|---|---|
| An untyped `top_p` spread into the body at the call site | compiles; caught at run time by all 5 wire-allowlist tests |
| `temperature` added to each of the three typed literals | compile error in each |
| Deliver on `max_tokens` | killed |
| A missing stop reason treated as clean | killed |
| Drop the pool error listener | killed |
| Health always ok | killed |
| No connect wrap | killed |
| Fourteen more (remove `57014`; whitespace key; build the model twice; readiness ignores health; `main()` drops the health wiring; no statement timeout; judge variants; release never clears health; no hold; a 30 s interactive default) | **not run** |

Expected survivors among the unrun ones, by reading: removing `57014` (pinned only by the
PostgreSQL proof); `main()` dropping the health wiring (not test-covered); removing the
promise-form connect wrap (only the callback form is exercised); removing the hold (no test sends
text after a tool block followed by an unclean stop).

## Per ruling, checked and found sound
1. Sampling: no `temperature`, `top_p` or `top_k` anywhere in `src`; one client per adapter; both
   bodies typed with the SDK's params types; the keys match SDK 1.8.0.
2. Stop reasons: `end_turn` and `tool_use` deliver; any other, unknown or missing stop is
   `invalid_response`; the last of two deltas wins; an error while events are held is
   `unavailable`; an abort while held is `aborted`; nothing held leaks. The judge treats an
   unknown string, `null`, a number or wrong case as unclear.
3. Environment: whitespace-only key, model and judge model refused; zero, negative, fractional,
   malformed, infinite and oversized timeouts refused; messages name the variable only;
   `resolveBrainStartup` validates once and builds once.
4. Pool: the error listener logs class and code only; the three timeouts reach `pg.Pool`
   (5 000 / 10 000 / 5 000; 30 000 for maintenance; an environment value wins); both `connect`
   overloads are covered and no client leaks; `/readyz` reads health and probes on every request
   and its body leaks no class or code.

Other: `pnpm test:pg` on PostgreSQL 17, once: 11 files, 53 tests passed. `tsc`, `biome` and
`pnpm boundaries` clean. `src/http/brain/app.ts` is at 399 lines.

Not checked: the live API; behaviour through a connection pooler; whether the idle sweep, the
orphan pass or the age purge exceed 5 s on real data volumes.
