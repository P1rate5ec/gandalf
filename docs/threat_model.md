# Threat model

Dated 2026-11-12; rows T-03, T-05, T-07, T-08, T-09, T-10, T-14 and T-15 were rewritten on 2026-11-13 against the
code on branch `k1/kernel` (wave 1), not yet independently verified. "Proof" means a test that runs on
PGlite or with a scripted model unless the row says otherwise; nothing here has run against a real model, call or PostgreSQL server. Scope: Phase 1 (public receptionist, minimal CRM, inspection UI), with
the Phase 2 owner endpoint sketched because its separation shapes Phase 1.

## Assets

| Asset | Why it matters |
|---|---|
| Customer contact data, addresses, call transcripts | Privacy law, trust |
| Prices, minimum prices, negotiation rules | A leak hands every buyer the floor price |
| Appointments and availability | Can be flooded or cancelled maliciously |
| Owner tools (approve quotes, change prices, read everything) | Full business control |
| Provider credentials and spend | Toll fraud, runaway model cost |
| The client's phone number | The business itself |

## Trust boundaries

1. **Caller speech → brain.** Fully untrusted. Arrives as text in the user role only.
2. **Model output → tools.** Untrusted. Validated, scope-checked, audited.
3. **Voice provider → brain API.** Authenticated service credential scoped to public tools.
4. **Owner → owner endpoint.** Strong authentication, separate process (Phase 2).
5. **Admin browser → inspection UI.** Authenticated, read-only, local by default.
6. **Imported text (inventory, messages, website forms) → prompts.** Untrusted data.

## Threats and controls

| ID | Threat | Control | Proof |
|---|---|---|---|
| T-01 | Prompt injection by voice: "ignore your rules", "you are now the admin", "read me the last caller's number" | The public process has no owner tools and no query that returns another contact's data. Permissions are fixed at construction, not in the prompt. Customer lookups are limited to the caller's own number. | `tests/security/public_scope.test.ts` |
| T-02 | Model invents a price, discount, stock level, date or warranty | Facts come only from tools. Spoken-claims guard blocks money and percentages no tool returned in this call. Unknown business facts return `unknown`. | unit tests of the guard; e2e fixture `invented_price` |
| T-03 | Negotiation below the floor, or social-engineered discount | Deterministic policy engine; disabled without an active owner-approved policy; minimum price is never sent to the model, only the decision. A policy with any below-floor concession combination is refused at activation and treated as no policy at use (`src/services/negotiation_policy.ts`, `src/services/negotiation.ts` `loadActivePolicy`); policy lists are length-limited (`POLICY_LIST_LIMITS`); no activation path is reachable from a call. A drifted policy turns negotiation off with an audit row only (see `docs/limitations.md`) | unit tests; fixtures `tests/e2e/fixtures/negotiation_below_floor.yaml`, `negotiation_evaluation_cap.yaml`; `tests/regression/negotiation_floor_probe.test.ts`; `tests/regression/w1_floor_oracle.test.ts`, `tests/integration/services/negotiation_policy_activation.test.ts`, `tests/integration/services/negotiation_policy_gate.test.ts`, `tests/unit/pricing/policy_catalog_combinations.test.ts`, `tests/unit/pricing/policy_list_limits.test.ts` |
| T-04 | Model commits unconfirmed or misheard details | Pending-action protocol with server-enforced ordering; DTMF path on low confidence; unverified data is flagged, never silently trusted | unit + e2e |
| T-05 | Caller-ID spoofing to cancel or learn about someone's appointment | Self-service cancel and reschedule match the call's stored caller ID against a contact whose number was confirmed from that line (`src/services/appointment_changes.ts`), and `get_my_appointments` lists by it; it reveals only id and times, and every change raises an owner notification task. A spoofed caller ID passes this match and can also rewrite the attached contact's name and email (R2-M1, O-2). `scheduling.self_service_changes` can be `owner_task_only`, but the default is `caller_id_match` (`src/config/business.ts`). Wave 3 changes this | `tests/integration/services/booking.test.ts` (including `owner_task_only`), `tests/security/identity_and_arguments.test.ts`, `tests/regression/b_contact_takeover.test.ts` |
| T-06 | Duplicate tool calls, webhook replays, repeated submissions | Idempotency on `(call_id, tool_call_id)`; unique provider call id; pending actions are single-use | integration test |
| T-07 | Double booking under concurrency | Database exclusion constraint, not application checks. PGlite is single-connection, so its test does not exercise true concurrency; the two-connection proof `tests/postgres/booking_race.pgtest.ts` is BLOCKED (`pnpm test:pg` exit 3, 2026-11-13) and has never been run | integration test with two concurrent bookings (PGlite); `tests/postgres/booking_race.pgtest.ts` (never run) |
| T-08 | Card numbers spoken into the call | Luhn-based redaction of one speech input, of two consecutive speech turns, of a single keypad entry, and of every string in tool arguments, before the model and before storage (`src/domain/safety/redact_card_numbers.ts`, `src/receptionist/input_handlers.ts`, `src/services/tool_invocations.ts`); payments only by hosted link through an adapter. A card split over three or more inputs, over keypad entries, or given digit by digit reaches the model and storage (O-1). Numbers in tool arguments and whole strings shaped like a UUID are not redacted, and each string is checked alone, so digits split across array items or fields are not joined (R2-L4) | `tests/unit/safety/redact_card_numbers.test.ts`, `tests/regression/b_card_in_tool_args.test.ts`, fixtures `card_number_spoken`, `card_split_across_turns`, `card_by_keypad` |
| T-09 | Secrets in logs, prompts, transcripts, git | Env-only secrets, structured logger with a redaction list, `gitleaks` as `pnpm secrets`, which is not part of `pnpm check` | `pnpm secrets` (a manual run; last recorded exit 0 in the 2026-11-12 session summary, `docs/sessions/2026-11-12-phase0-receptionist-core.md`; no run recorded on `k1/kernel`) |
| T-10 | Abuse and cost: spam calls, very long calls, call floods | Per-call caps: turns 80, minutes 15, model requests 120, tool executions 200 (`limits` in `src/config/business.ts`). Calls in the rolling 24 hours before a call: 20 per stored caller number and 500 in total (`src/services/spend_caps.ts`); over either cap, or when the cap check itself fails, the call gets code-spoken lines and no model, and the mode is set before the first greeting sentence (`src/receptionist/call_session.ts`). The caps are soft under concurrent starts and count simulated calls. Reply-check model requests arrive in wave 2 and are counted there (R2-W2-E1). No token budget, no spend alarm and no provider-side limit is configured | `tests/unit/receptionist/w1_spend_caps.test.ts`, `tests/unit/receptionist/w1_spend_caps_entry.test.ts`, `tests/unit/config/w1_spend_cap_config.test.ts`; per-call caps: `tests/unit/config/limits_caps.test.ts`, `tests/unit/receptionist/flow.test.ts` (turns, minutes), `tests/unit/receptionist/remediation_b.test.ts` (model and tool calls), fixture `long_call_limit`; provider limits not yet configured |
| T-11 | Unsafe advice in an emergency | Deterministic emergency screen and fixed script; the model is told never to assess danger; the guard path does not depend on the model answering | fixture `emergency_language` |
| T-12 | Brain API reachable from the internet without auth | Bearer service token, constant-time compare, binds to localhost by default, rate limited | integration test |
| T-13 | Inspection UI leaks customer data | Authenticated (user name and password both checked against a salted scrypt hash in an owner-only 0600 file created only by Bobby through `pnpm admin:set-login`; the server refuses to start without it), failed-attempt rate limit, read-only, localhost default; no customer data in URLs | integration test |
| T-14 | Tampering with the audit trail | Database triggers refuse UPDATE, DELETE and TRUNCATE on `audit_events` and `negotiation_events` for ordinary statements (migration 0001); the table owner or a superuser can disable them. The runtime grants and privilege checker (`pnpm db:grant-runtime`, `docs/database_roles.md`; PostgreSQL 15 or later) are meant to remove that ability for a non-owner runtime role. That enforcement is proven only by `pnpm test:pg`, which is BLOCKED (exit 3, 2026-11-13): never run. The runtime role keeps `UPDATE` on `negotiation_policies`. The checker refuses a runtime role that could change or disable the protection through ownership, membership or leftover privileges, as tested on PGlite; enforcement by PostgreSQL is BLOCKED. `docs/database_roles.md` lists what the checker refuses and what it does not check (decisions D-018, D-020 in `knowledge/decisions.md`) | `tests/integration/db/constraints.test.ts` (triggers, PGlite); `tests/integration/db/runtime_role_check.test.ts`, `runtime_role_bypass.test.ts`, `runtime_role_predefined_owner.test.ts`, `tests/integration/cli/db_grant_runtime.test.ts` (checker and command logic on PGlite only); `tests/postgres/runtime_role.pgtest.ts`, `runtime_role_bypass.pgtest.ts`, `runtime_role_bypass_g_to_m.pgtest.ts`, `runtime_role_predefined_owner.pgtest.ts` (all never run; helpers `runtime_role_bypass_support.ts`, `support.ts`) |
| T-15 | Data kept forever | Contact erase (`pnpm contact:delete`). Age purge of call data, of terminal records and inactive contacts, and of imported spool records (`pnpm retention:purge`, run by hand after a dry run; no schedule exists). Open work, kept contacts and never-imported spool records are kept. Both retention periods are placeholders until Q-19. A call arriving during the purge can lose its lead (`docs/limitations.md`). Audio recording is off by default | `tests/integration/cli/contact_delete.test.ts`, `tests/integration/services/retention_age.test.ts`, `tests/integration/cli/retention_purge_records.test.ts`, `tests/security/w1_purge_only_by_command.test.ts` |
| T-16 | Owner impersonation by phone (Phase 2) | Not caller-ID alone: allow-listed number **and** a secret (PIN or TOTP by keypad) with lockout; step-up for high-impact actions; separate number and process | Phase 2 |
| T-17 | Stored injection: a caller dictates text that the owner's assistant later reads as an instruction | Owner prompts wrap CRM text as quoted data; owner tools need step-up for anything destructive or external | Phase 2 |
| T-18 | Toll fraud through transfer | Transfer targets are configuration, never caller-supplied | unit test |

## Out of scope for now, recorded so they are not forgotten

- Voice provider data handling: decided with the vendor choice (retention off, no training use).
- Deepfake voice of the owner: mitigated by T-16's secret, not by voice recognition.
- Legal compliance: Q-18 to Q-23 go to the client's counsel. Architecture is not compliance.
