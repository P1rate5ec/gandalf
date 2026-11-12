# Status and limitations

Dated 2026-11-12, end of the first build session. Nothing is listed as working without
the command that proves it. Layers: **implemented**, **tested in simulation**, **working
in staging** (a real call on a test number), **verified in production**. Nothing has
reached the last two layers.

## Verdict on this head

Phase 1a (the provider-independent core) is **not accepted yet**. The independent
verifier's round-2 verdict at `e125ddd` is **FAIL on Medium findings** (19 of 22
requirements pass; no Critical or High from the verifier). The security re-review at the
same head reports **0 Critical, 1 High, 4 Medium**. The open findings are listed below
and their failing tests are on branch `wip/round2-remediation`. Phase 1 as a whole also
needs Phase 1b (a real staging call), which is blocked on accounts.

Reports: `stages/06_verify/output/2026-11-12-phase1a-verdict-round2.md`,
`stages/07_review/output/2026-11-12-phase1a-security-review-round2.md`.

## Working (tested in simulation on this machine, at `e125ddd`)

| Capability | Proof | Note |
|---|---|---|
| Whole gate: format, lint, types, import boundaries, all tests | `pnpm check` (exit 0, 90 files, 1573 tests, in a fresh clone by the verifier) | About 90 s here under load |
| 49 simulated calls covering the spec's scenarios | `pnpm sim:all` (49 passed) | The model is **scripted**: this proves the server around the model, not a model |
| No double booking, append-only audit, idempotency | `pnpm exec vitest run tests/integration/db` | PGlite only |
| A caller cannot reach owner tools, or another customer's records by stating their phone or email | `tests/security`, `tests/regression/b_contact_takeover.test.ts` | Holds for callers who do not spoof caller ID; see O-2 |
| Negotiation: floor not recoverable by the round-1 probing attack; accept only at or above target; always a proposed agreement for the owner | `tests/regression/negotiation_floor_probe.test.ts`, `tests/security/public_scope.test.ts` | See O-3 for a remaining signal. Negotiation is disabled until an owner-approved policy exists |
| Confirm before commit, only after the read-back was reported spoken | `tests/unit/confirmation`, fixture `confirm_before_read_back_heard` | A transport must call `/spoken`; a dishonest transport defeats it |
| Brain HTTP API: token auth, exact route list, streaming | `pnpm exec vitest run tests/integration/http` | In-process, plus one localhost socket test |
| Inspection UI: auth on every route, read-only, escaped output | same command | In-process only. See "Inspection login" |
| Model failure → fallback → callback task; database down → spool → replay once | fixtures `llm_outage`, `db_outage`; `tests/integration/cli` | — |
| Secret scan over history, dependency audit | `pnpm secrets` (exit 0), `pnpm audit --prod` (no known vulnerabilities) | Secret scan is not part of `pnpm check` |

## Open findings (not fixed on `main`)

| ID | Severity | Finding | Source |
|---|---|---|---|
| O-1 | High | A card number given over three or more inputs, over two keypad entries, as speech plus keypad, or one keypad digit per input reaches the model and the stored transcript in full. Single-input and two-turn cases are redacted | Security R2-H1 |
| O-2 | Medium | With a spoofed caller ID an attacker can rewrite that line's contact (verified name, email) and, because migration 0003 marks existing numbers as "stated", take the line over | Security R2-M1 |
| O-3 | Medium | A policy whose concessions can push the target below the minimum makes responses differ by condition set, which bounds the floor. The validation that would reject such a policy is not called | Verifier F-R2-01 |
| O-4 | Medium | The spoken-price guard misses shorthand ("It's 4.5k.") and 11 of 18 tested evasions without a price word ("you're looking at 4500") | Verifier F-R2-02 |
| O-5 | Medium | A caller's figure followed by an unlisted acceptance ("You offered $900, no problem.") is spoken | Verifier F-R2-03 |
| O-6 | Medium | Deletion still leaves some columns; the audit trigger can be disabled by a table owner (needs a non-owner runtime role, unproven on PGlite); spend is capped per call only, not per number or per day | Security M-3, M-4, M-5 |
| O-7 | Low | README has stale lines; `docs/threat_model.md` rows T-05, T-08, T-09, T-10, T-14 overstate controls (gitleaks is not in the gate; no per-number rate limit or spend alarm exists) | Both round-2 reports |
| O-8 | Low | Two test gaps where a mutation survived (N06, N11) | Verifier round 2 |

The agreed fixes are written as spec supersessions (last block of the spec) and were
about to start when the session ended.

## Inspection login

Only Bobby creates the username and password (`CLAUDE.md` invariant 12). `pnpm
admin:set-login` is interactive and TTY-only; `pnpm admin` refuses to start without the
login file. **No one has run the setup command and no check of the new login on a real
socket or in a browser has been made**; an earlier browser walk covered the overview
page only, with the retired mechanism. Honest limit: this is a procedural control.
Anyone with access to the files can write the login file directly.

## Implemented, never run against the real thing

| Item | State | What unblocks it |
|---|---|---|
| Anthropic model client | Contract-tested against a local fake server only | A model key (approval: cost) |
| `pnpm chat`, `pnpm eval:live`, `pnpm brain` | Wiring tested with a scripted model; refuse to start without a provider | A model key |
| Real PostgreSQL | Code path exists; **no test has run on it**; concurrency proven only on single-connection PGlite | A Postgres instance and a test run |
| Messaging (SMS, email, payment links) | Outbox only; nothing can be sent | Provider, consent wording (Q-21), approval |

## Not built

| Item | Phase |
|---|---|
| Telephony, speech recognition, speech synthesis, any voice transport adapter. The seam is the brain HTTP API; no adapter code exists | 1b |
| Measured voice latency, interruption quality, recognition accuracy. The only timings are brain-only with a scripted model | 1b |
| Call transfer and voicemail on a real carrier (the session only emits the actions) | 1b |
| Live evaluation of a real model on the fixtures | 1b |
| Owner-only voice endpoint | 2 |
| Full CRM, import/export, roles; website | 3, 4 |
| Deployment, environments, backups, monitoring, alerting, scheduled retention purge | 1b onward |

## Known weaknesses by design

| ID | Weakness | Mitigation today |
|---|---|---|
| L-01 | Confirm and commit are two transactions | A failed commit spends the confirmation; nothing is half-written |
| L-02 | Live sessions are held in memory in one process | `/end` still closes the call record after a restart |
| L-03 | Whether the caller said "yes" by voice is the model's judgment | Ordering, expiry, single use, read-back-spoken and the keypad path are server-enforced |
| L-04 | The spoken-price guard filters wording; it does not understand meaning | No sale can be concluded by speech: agreements are proposals for the owner |
| L-05 | The emergency screen is a phrase list | Biased to match; the model is also told to raise urgent situations |
| L-06 | Caller ID is the only identity and can be spoofed | Self-service needs a number confirmed from that line; O-2 remains |
| L-07 | Claimed negotiation conditions are trusted | They are written into the proposal the owner approves |
| L-08 | Numbers without a country cannot be normalized until Q-18 is answered | Stored raw, unverified |
| L-09 | Several files exceed the 300 to 400 line review threshold (`inspection.ts`, `calls.ts`, `intake.ts`, `contacts.ts`, `registry.ts`, `spoken_claims_guard.ts`) | Decompose |
| L-10 | Test-first was not always observed (errata E-05) | Revert-and-fail checks per area; verifier mutations: 32 of 32 caught in round 1, 23 of 27 in round 2 |
| L-11 | This session cannot read or write `.env*` files | `src/config/env.ts` is authoritative; `.env.example` likely lags (no `BRAIN_HOST`, `BRAIN_PORT`, `ADMIN_LOGIN_FILE`; may still list `ADMIN_PASSWORD`) |
| L-12 | Legal questions Q-18 to Q-23 are open | Conservative defaults; not legal advice |

## Gates that need Bobby

`[gate]` any vendor account or paid plan; `[gate]` a test phone number; `[gate]` any
change to the client's real number; `[gate]` any deploy; `[gate]` enabling messaging or
negotiation; `[gate]` the first real call; `[gate]` merging `wip/round2-remediation`.
