# Maintainability and test hygiene scan

Date: 2026-11-14. Scanner: a sonnet agent, read-only, at `35252fc`. Method: grep and regex scans
plus small scripts, not a type-aware analysis; the function-length scan is a brace heuristic. The
gate was not run by the scanner. 468 TypeScript files under `src`, `tests` and `scripts`.

## Top 15

1. HYG-1: no CI and no pre-commit hook. `pnpm secrets` is outside `pnpm check`, so nothing runs
   it unless someone remembers.
2. HYG-2: `src/cli/live_model.ts:77` and `src/cli/brain_server.ts:37` use `as unknown as` on the
   environment and hide undefined values on the path that picks the provider and key.
3. HYG-3: `if (!result.ok) expect(...)` passes silently when the result is ok:
   `tests/unit/contact/phone.test.ts:55,61`, `name_address.test.ts:33,47`, `email.test.ts:34`,
   `method_readback.test.ts:28`, `tests/unit/scheduling/rules.test.ts:77`,
   `tests/unit/safety/emergency.test.ts:26,31`, `tests/unit/safety/guard.test.ts:210`,
   `tests/unit/confirmation/can_confirm.test.ts:176`, `tests/unit/lead/qualify.test.ts:49`,
   `tests/unit/adapters/clock_ids_messaging.test.ts:57`,
   `tests/unit/http/admin_login_store.test.ts:160`.
4. HYG-4: assertions inside data-dependent `if`s in the safety and regression suites:
   `tests/integration/services/close_unfinished_atomic.test.ts:41`,
   `tests/integration/cli/w1_schema_gate.test.ts:316`,
   `tests/regression/b_integration_held_out.test.ts:229`,
   `tests/integration/http/admin_views.test.ts:46-47`.
5. HYG-5: real-time assertions that can flake under load:
   `tests/contract/reply_judge/scripted.test.ts:101,115`, `tests/contract/llm/scripted.test.ts:92`,
   `tests/integration/cli/w1_schema_gate.test.ts:142`,
   `tests/unit/receptionist/w2_13b_spool_once.test.ts:164` (a fixed 20 ms sleep as a barrier),
   `tests/contract/llm/anthropic_contract.test.ts:184`,
   `tests/contract/reply_judge/anthropic_reply_judge.test.ts:155,236`,
   `tests/unit/receptionist/reply_check.test.ts:169`,
   `tests/unit/adapters/reply_judge/factory.test.ts:133`.
6. HYG-6: `vitest.config.ts` has no coverage block (no provider installed), 90 s timeouts that
   hide hangs, and nothing that forbids a stray `.only`.
7. HYG-7: `tsconfig.json` does not set `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`;
   no type-aware lint for floating promises (`src/http/brain/app.ts:102`,
   `src/http/brain/ndjson.ts:67`, `src/cli/admin_server.ts:78`, `src/cli/brain_server.ts:88`).
8. HYG-8: `src/services/retention_age_plan.ts:251` `rows.get(id) as ContactRows` (a Map miss
   becomes a TypeError on the erase-planner path); `src/domain/contact/phone.ts:56` casts an
   optional string to `CountryCode`.
9. HYG-9: `src/receptionist/caller_input.ts:252` `recordEmergency(...).catch(() => undefined)`
   drops a failed emergency record silently; `src/receptionist/call_session.ts:124` swallows an
   audit failure with no log; `src/http/brain/live_calls.ts:176` has an uncommented empty catch.
10. HYG-10: `.env.example` lists the dead `ADMIN_PASSWORD` as required and omits
    `ADMIN_LOGIN_FILE`, `BRAIN_HOST`, `BRAIN_PORT`, `REPLY_JUDGE_MODEL`, `REPLY_JUDGE_TIMEOUT_MS`,
    `DATABASE_MIGRATE`, `PGLITE_DATA_DIR`, `SPOOL_DIR`, `PG_TEST_ADMIN_URL`. The README omits the
    two `REPLY_JUDGE_*` variables.
11. HYG-11: safety-relevant definitions duplicated and able to drift:
    `INVISIBLE` (`src/domain/safety/normalize_text.ts:17` vs `src/receptionist/history.ts:8`, two
    different definitions); `DIGIT_WORDS` (`src/domain/safety/redact_card_numbers.ts:37`,
    `src/receptionist/fallback_mode.ts:47`, a third list at `src/receptionist/cross_turn_card.ts:27`,
    and `src/domain/safety/number_words.ts`); `MAX_DTMF_DIGITS` (`src/http/brain/schemas.ts:7`,
    `src/receptionist/keypad_flow.ts:14`); the word splitter `/[^\p{L}\p{N}]+/gu`
    (`src/domain/confirmation/reply.ts:163`, `src/services/pending_actions.ts:34`).
12. HYG-12: the longest functions sit on commit, erase and write paths: `buildBrainApp`
    (`src/http/brain/app.ts:174`, 221 lines), `eraseLocked` (`src/services/retention_erase.ts:65`,
    218), `writeCallerDetails` (`src/services/contacts.ts:272`, 159), `confirmAndRun`
    (`src/services/action_commit.ts:95`, 153), `buildAdminApp` (`src/http/admin/app.ts:58`, 151).
13. HYG-13: `src/services/inspection.ts` is 648 lines with a duplicated block (`:167-203` and
    `:589-609`); `src/services/contacts.ts` is 500; `src/services/calls.ts` and `src/db/schema.ts`
    are 422; `scripts/check_import_boundaries.ts` is 453. The rule is about 400.
14. HYG-14: `src/http/admin/login_store.ts:141` (`new Date()` default) and `:143,:222`
    (`randomBytes`) read the clock and randomness outside `src/adapters/`.
15. HYG-15: dead code (`src/index.ts` `WORKSPACE_READY`, `fileLoginStore`
    `src/http/admin/login_store.ts:247`, `AUTH_REALM` `src/http/admin/auth.ts:4`, four unused enum
    types in `src/domain/shared/enums.ts:54,113,133,141`, `_fallbackDetectForTests`
    `src/receptionist/cross_turn_card.ts:65`); documents reference 11 paths and 4 hashes that do
    not exist; `pnpm audit` reports one moderate esbuild advisory (GHSA-67mh-4wv8-2f99), reached
    only through `drizzle-kit`, a development tool.

## Measured

| Check | Result |
|---|---|
| `.skip`, `.only`, `.todo`, `it.fails`, commented-out tests, snapshots | 0 |
| Test files with no assertion | 0 |
| `expect.assertions` / `hasAssertions` | 0 uses |
| Weak matchers (`toBeDefined`, `toBeTruthy`, `toBeFalsy`) | 21 |
| Conditional assertions | about 22 single-line, about 50 counting multi-line blocks |
| Sleeps in tests | 21 |
| Wall-clock delta assertions | 13 |
| `any`, non-null `!`, `@ts-ignore`, `@ts-expect-error` in `src/` | 0 |
| `as unknown as` in `src/` | 9 |
| Plain `as Type` casts in `src/` | about 45 |
| `catch` sites in `src/` | 86 |
| TODO / FIXME / HACK | 0 |
| Import cycles (madge, `src/`) | 1, type-only (`emergency_lexicon.ts` and `emergency_screen.ts`) |
| `pnpm outdated` | nothing outdated |
| Unused or undeclared dependencies | none |
| Tracked files that should not be tracked | none |

Persisted JSON cast to a typed shape without parsing: `src/services/settle_details.ts:84,110,186`,
`src/services/action_commit.ts:188`, `src/services/tool_invocations.ts:142`,
`src/tools/registry.ts:231,234`, `src/adapters/spool/file_spool.ts:112,344`.

Used only by tests: `src/services/calls.ts:266 setRecordingConsent`, `:407 listCalls`,
`src/receptionist/fallback_mode.ts:77 extractDigits`, `:90 matchYesNo`,
`src/services/policy_check_cache.ts:19 PolicyCheckCache`,
`src/db/runtime_role.ts:45 runtimeRoleStatements`.

Other duplicated constants: the UUID pattern (three files), the E.164 pattern (two),
`PRINTABLE_CODE` (two), `MS_PER_DAY` (four), `MS_PER_MINUTE` (three), `NOT_YOURS` (two),
`FILE_MODE` (two), `MAX_SAFE` (two), `MONTHS` / `WEEKDAYS` (two).

Documents: 11 absolute home-directory paths in `docs/` and `stages/` (two different roots, neither
resolves here); two `docs/research/` directories have spaces in their names.

`tsconfig.json` has on: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
`noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`. `biome.json` uses the
recommended preset with no rule switched off. The scenario fixtures also run inside `pnpm check`
(`tests/e2e/fixtures.test.ts`), so `sim:all` is covered by the gate; the secret scan is not.
