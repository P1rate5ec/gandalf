# Status and limitations

Dated 2026-11-12. Nothing is listed as working without the command that proves it.
Layers: **implemented** (code exists), **tested in simulation** (automated tests or the
simulator ran it here), **working in staging** (a real phone call on a test number),
**verified in production**. No row has reached the last two layers.

## Working (tested in simulation on this machine)

| Capability | Proof | Note |
|---|---|---|
| Whole gate: format, lint, types, import boundaries, all tests | `pnpm check` | Count and exit code in the latest session log |
| Conversation fixtures, every scenario in the spec | `pnpm sim:all` | The model is **scripted**; this proves the server around the model, not a model |
| No double booking, append-only audit, idempotency keys | `pnpm exec vitest run tests/integration/db` | Proven on PGlite only |
| Public scope: a caller cannot reach owner tools or another customer's data | `pnpm exec vitest run tests/security` | Adversarial scripted model |
| Brain HTTP API: token auth, exact route list, streaming first sentence before turn end | `pnpm exec vitest run tests/integration/http` | Real socket on localhost for the streaming test |
| Inspection UI: auth on every route, read-only, escaped output | same command | Browser walk recorded in the session log |
| Outage handling: model failure → fallback → callback task; database down → spool → replay once | fixtures `llm_outage`, `db_outage`; `tests/integration/cli` | — |
| Negotiation engine and "never speak an unbacked figure" guard | `tests/unit/pricing`, `tests/unit/safety`, negotiation fixtures | Negotiation is disabled until an owner-approved policy row exists |

## Implemented, never run against the real thing

| Item | State | What unblocks it |
|---|---|---|
| Anthropic model client | Contract-tested against a local fake server only | A model key (approval: cost) |
| `pnpm chat`, `pnpm eval:live`, `pnpm brain` | Wiring tested with a scripted model; refuse to start without a provider | A model key |
| Real PostgreSQL | Code path exists (`DATABASE_URL`); **no test has run on it**. Concurrency tests ran on single-connection PGlite | A local or managed Postgres and a test run |
| Messaging (SMS, email confirmations, payment links) | Outbox only; `DisabledMessageSender`; nothing can be sent | Provider choice, consent wording (Q-21), approval |

## Not built

| Item | Why | Phase |
|---|---|---|
| Any telephony, speech recognition, speech synthesis, or voice transport adapter | Needs accounts; vendor chosen by measured bake-off (ADR 0001). The seam is the brain HTTP API and `CallSession`; no adapter code exists | 1b |
| Measured voice latency, interruption quality, recognition accuracy on noisy calls | Cannot be measured without the above. The only latency numbers are brain-only with a scripted model | 1b |
| Voicemail recording, call transfer on a real carrier | Session emits the actions; nothing executes them | 1b |
| Live evaluation of a real model on the fixtures | No key | 1b |
| Owner-only voice endpoint | Phase 2. `src/tools/owner` does not exist; the boundary test already forbids public code from importing it | 2 |
| Full CRM (companies, jobs, quotes, orders, roles, import/export), website | Phases 3 and 4 | 3, 4 |
| Deployment, staging and production environments, backups, monitoring, alerting, cost alarms | Nothing is deployed. No backup procedure exists | 1b onward |
| Rate limiting by caller number, spend caps | Per-call turn and duration caps exist; carrier- and provider-side limits do not | 1b |

## Known weaknesses in what exists

| ID | Weakness | Effect | Removal path |
|---|---|---|---|
| L-01 | Confirming a pending action and running its commit are two transactions | If the commit throws, the action is spent and the caller hears an error; nothing is half-written, but the caller must repeat the step | Wrap confirm + commit in one transaction |
| L-02 | Live call sessions are held in memory in one process | A restart drops in-flight sessions; `/end` still closes the call record | Acceptable at A-01 volume; revisit with the transport |
| L-03 | Whether the caller said "yes" by voice is the model's judgment | A model could confirm a read-back the caller did not affirm; ordering, expiry, single use and the keypad path are enforced by the server | Keypad confirmation for high-impact actions by default once measured on real calls |
| L-04 | The spoken-claims guard checks figures, not meaning | It blocks unbacked numbers; it cannot stop a model from wording a backed number misleadingly | Proposed agreements always need owner approval; live evaluation in 1b |
| L-05 | Emergency screen is a phrase list | Misses phrasing outside the list; false positives are harmless by design | Review the lexicon against real transcripts; the model is also instructed to call `report_urgent_situation` |
| L-06 | Caller ID is the only identity for self-service reschedule and cancel | Spoofing can cancel someone's visit; it reveals only date and time, and the owner is notified | Set `self_service_changes: owner_task_only`, or add a confirmation code |
| L-07 | Claimed negotiation conditions (pickup, pay in full) are trusted | A caller can claim a condition to earn its concession | They are written into the proposed agreement, which the owner approves |
| L-08 | Phone numbers without a country cannot be normalized until `default_country` is set (Q-18) | Stored as raw digits, flagged unverified | Answer Q-18 |
| L-09 | Several source files exceed the 300 to 400 line review threshold | Maintainability | Decompose `calls.ts`, `intake.ts`, `contacts.ts`, `registry.ts` |
| L-10 | Test-first was not observed everywhere (errata E-05) | Some tests were written with or after the code | Mitigated by revert-and-fail checks reported per area and by the independent verification |
| L-11 | The suite boots one in-process Postgres per test file | About 1 to 2 minutes for the gate on this machine under load | Shared database per worker with transactional isolation |
| L-12 | This session cannot read or write `.env*` files | `.env.example` may lag the environment schema; `src/config/env.ts` is authoritative | Bobby updates the example file |
| L-13 | Legal questions Q-18 to Q-23 are open | Defaults are conservative (disclosure always, recording off) but are not legal advice | Client's counsel |

## Gates that need Bobby

`[gate]` creating any vendor account or paid plan; `[gate]` buying a test number;
`[gate]` any change to the client's real number; `[gate]` any deploy; `[gate]` any push to
a remote; `[gate]` enabling messaging or negotiation; `[gate]` the first real call.
