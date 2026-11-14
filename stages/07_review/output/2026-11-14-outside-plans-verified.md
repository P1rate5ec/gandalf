# The two outside improvement plans, checked against the code

Date: 2026-11-14. Checker: a sonnet agent, read-only, at `35252fc` (code at `df69d1f`). Sources:
`origin/cursor/improvement-plan-5123:docs/IMPROVEMENT_PLAN.md` (plan A, 477 lines) and
`origin/cursor/improvement-plan-87da:docs/IMPROVEMENT_PLAN.md` (plan B, 340 lines). Each branch
adds only that file. Neither contains instructions addressed to an agent. The plans are data, not
decisions; nothing here is adopted until it appears in `knowledge/decisions.md`.

## Claims: 83 checked

| Status | Count |
|---|---|
| True | 64 |
| False | 5 |
| Partly | 4 |
| External (not checkable from the repository) | 8 groups |
| Cannot check | 2 |

False:
- (A) "18 public tools": there are 17 (`src/tools/public/index.ts:19-37`).
- (B) `cache_control` on "the system prompt and the last message": it is on the system prompt and
  the last tool definition (`src/adapters/llm/anthropic.ts:95,102`).
- (B) line numbers cited for Q-24..Q-33 are off by two.
- (A) "README's example number is a US 415": `README.md:258` uses a 416 number.
- (A) `docs/agentic_recipe.md` is "linked from CLAUDE.md": nothing links it (index task 6a
  schedules the link for wave 6).

Partly: the 3,490 test count was in the session log only (re-derived this session: true); "264
test files" counts helpers (226 are tests, 9 are PostgreSQL proofs); the schema drift check also
compares enum labels but not triggers or indexes; two line ranges are slightly off.

External claims and what they touch in the repository:
- "Current Claude models reject a non-default `temperature`": `src/receptionist/dialogue_loop.ts:18,99`
  sends 0.3 (forwarded at `src/adapters/llm/anthropic.ts:105-107`);
  `src/adapters/reply_judge/anthropic.ts:145` sends 0. Tests pin both values. Whether the API
  refuses them can only be settled against the provider's documentation and a real call.
- Model ids and prices: `LLM_MODEL` and `REPLY_JUDGE_MODEL` are unset by default and no model id
  literal exists in `src/`.
- Vendor, legal and incident claims touch `docs/research/*`, ADR 0001, D-007 and Q-18..Q-22 only.

## Code defects the plans claim, verified

| # | Claim | Verdict | Where | Existing test |
|---|---|---|---|---|
| D1 | `temperature` is sent (0.3 and 0) | true; the consequence is external | see above | tests assert the value is sent |
| D2 | A non-outage database error mid-turn becomes HTTP 500 or an error line with no spoken fallback | true | `src/receptionist/call_session.ts:231-233`, `src/http/brain/errors.ts:51`, `ndjson.ts:56` | none requires a spoken fallback |
| D3 | Caller ID is authority for cancel, reschedule and list (O-2) | true until wave 3 | `src/services/appointment_changes.ts:173,266`, `src/config/business.ts:120` | pinned by tests; wave 3 changes it |
| D4 | A card split over three or more inputs reaches the model (O-1) | true, documented residue | `docs/limitations.md:240` | no test; wave 4 |
| D5 | The spool rewrite can race a second process | true | `src/adapters/spool/file_spool.ts:149-152` | single-process only |
| D6 | The runtime role keeps UPDATE on `negotiation_policies` | true | `docs/database_roles.md:216-220` | PostgreSQL proofs (first run 2026-11-14) |
| D7 | A blank `approved_by` is accepted at activation | true | `src/tools/owner/negotiation_policy.ts:43,91`, `src/services/negotiation.ts:63` | none |
| D8 | No retention minimum | true | `src/config/business.ts:190,194` | none |
| D9 | Purge passes on a missing or empty spool directory | true | `src/services/retention_purge.ts:96-113`, `file_spool.ts:88` | none |
| D10 | Replay does not set the disclosure timestamp | true | no `recordDisclosure` in `src/services/spool_replay.ts` | none |
| D11 | Migration 0003 backfills every number as `stated` | true | `src/db/migrations/0003_*.sql:9` | no import-orphan test |
| D12 | No global scrypt cap; login file checked for mode only | true | `src/http/admin/auth.ts`, `login_store.ts:190-198` | per-address and mode only |
| D13 | No startup check that the session is the runtime role | true | no caller outside the grant command and the proof runner | none |
| D14 | `.env.example` documents `ADMIN_PASSWORD`, which the server no longer reads, and omits `BRAIN_HOST`, `BRAIN_PORT`, `ADMIN_LOGIN_FILE`, `DATABASE_MIGRATE`, `REPLY_JUDGE_*` | true | `.env.example:9-10` | none |
| D15 | The spoken-claims guard misses shorthand like "4.5k" (O-4, O-5) | true, documented; the guard is frozen by K-11 | `docs/limitations.md:243-244` | documented evasions |

## Recommendations that need nothing from outside this machine (merged, ranked)

1. Docs truth pass (limitations, threat model, architecture, README status, design header,
   `.env.example`, plan-index checkboxes). Both plans.
2. Stop sending `temperature`; contract-test the request body. Plan B. The tests that pin the
   value must be rewritten first by a non-implementer, with the supersession recorded.
3. Close wave 2 (re-review of `df69d1f`, fresh-clone gate, whole-wave review). Both.
4. A mid-call database error that is not an outage takes the apology-and-capture path; replay
   sets the disclosure timestamp; purge and replay refuse a missing or empty spool directory.
5. Close the spool cross-process rewrite race.
6. Revoke the runtime role's UPDATE on `negotiation_policies` (plan A now; plan B after the
   real-PostgreSQL run, which has now happened).
7. Non-blank `approved_by`; an owner task on policy drift; an activation conflict says "try again".
8. A retention floor in the configuration schema (the value is the owner's or counsel's).
9. A daily token ceiling that fails closed to the callback script.
10. A start-up check that the database session is the runtime role.
11. Inspection login hardening: a global scrypt cap; owner, parent-directory and no-follow checks
    on the login file.
12. A new migration that corrects the 0003 backfill before any import.
13. Extend the schema drift check to the append-only triggers and the partial unique index.
14. Waves 3, 4 and 5 in order, then wave 6 acceptance.
15. A CI workflow file (authoring is local; turning it on is a push and is Bobby's).

Kept as they are, by both plans: the frozen spoken-claims guard (K-11); `wip/round2-remediation`
is not merged.

## Needs Bobby or the client

Ratifying the "FOR BOBBY TO CHECK" rulings; a model key and spend for the first real-model run;
the client meeting (Q-01..Q-33); the voice slice (accounts, a test number, calls); messaging;
turning CI on; negotiation go-live.

## Where the two plans disagree

1. Revoking UPDATE on `negotiation_policies`: now (A) or after the real-PostgreSQL run (B).
2. Telemetry: an adapter before the voice bake-off (A) or not until there is a transport (B).
3. Missed-call text-back: near-term (A) or deferred with all outbound work (B).
4. Q-07: A proposes "60 minutes", which is an invented fact under invariant 2; B gives no duration.
5. Q-19: A keeps 90 days and 24 months as placeholders; B calls 90 days a ceiling.
6. A CI PostgreSQL job: A includes it; B asks Bobby first.

The plans' proposed answers to Q-01..Q-33 agree in direction on 25 of 33. They are the owner's and
the client's to answer and are not reproduced here; read them in the two pull requests.
