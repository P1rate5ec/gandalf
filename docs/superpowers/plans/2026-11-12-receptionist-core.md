# Plan: receptionist core (Phase 1a)

Spec: `docs/superpowers/specs/2026-11-12-receptionist-core.md`. Errata: `docs/plan_errata.md`.

Rules for every task: test first and record the RED run; touch only the files listed;
do not edit `package.json`, `tsconfig.json`, `biome.json` or `vitest.config.ts` unless the
task says so; do not commit (the main session commits each wave with explicit files);
format with `pnpm exec biome check --write <your paths>`; finish with `pnpm exec tsc --noEmit`
and your tests green. Implementers never verify their own work.

## Wave 1 (parallel, no shared files)

- [ ] **T-01 Database foundation** — `src/db/**`, `drizzle.config.ts`, `tests/support/db.ts`,
  `tests/integration/db/**`. Schema for every table in `docs/architecture.md`, enums from
  `src/domain/shared/enums.ts`, SQL migrations, client factory (PGlite default, Postgres
  when `DATABASE_URL` is set), no-overlap constraint on booked appointments, append-only
  trigger on `audit_events`, idempotency uniques. Proves R-04 (trigger), R-08 (constraint),
  R-17 (uniques). May add scripts to `package.json`.
- [ ] **T-02 Import-boundary check** — `scripts/check_import_boundaries.ts`,
  `tests/security/import_boundaries.test.ts`. Proves part of R-16.
- [ ] **T-03 Business config** — `src/config/**`, `config/business/business.yaml`,
  `config/business/README.md`, `tests/unit/config/**`. Proves R-01.
- [ ] **T-04 Contact rules** — `src/domain/contact/**`, `tests/unit/contact/**`. R-06.
- [ ] **T-05 Scheduling rules** — `src/domain/scheduling/**`, `tests/unit/scheduling/**`. R-08.
- [ ] **T-06 State machines** — `src/domain/lead/**`, `tests/unit/lead/**`. R-07.
- [ ] **T-07 Pricing and negotiation** — `src/domain/pricing/**`, `tests/unit/pricing/**`. R-09, R-10.
- [ ] **T-08 Safety screens and spoken-claims guard** — `src/domain/safety/**`,
  `references/emergency_lexicon.yaml`, `tests/unit/safety/**`. R-11, R-15.
- [ ] **T-09 Confirmation protocol** — `src/domain/confirmation/**`, `tests/unit/confirmation/**`. R-05.

## Wave 2 (after wave 1 is committed)

- [ ] **T-10 Services** — `src/services/**`, `tests/integration/services/**`. Intake, booking,
  catalog, calls, tasks, audit, outbox, retention. R-03, R-04, R-08, R-17, R-21.
- [ ] **T-11 Tool registry and public tools** — `src/tools/**`, `tests/integration/tools/**`,
  `tests/security/public_scope.test.ts`. R-05, R-16, R-17.
- [ ] **T-12 LLM port, scripted client, one real client** — `src/adapters/llm/**`,
  `tests/contract/llm/**`. Real client is contract-tested only; never run live here.
- [ ] **T-13 Call session, dialogue loop, fallback mode, spool** — `src/receptionist/**`,
  `src/adapters/{clock,ids,telephony,messaging}/**`, `tests/unit/receptionist/**`.
  R-02, R-11, R-12, R-13, R-14, R-15, R-22.

## Wave 3

- [ ] **T-14 Simulator and conversation fixtures** — `src/simulator/**`, `tests/e2e/**`. Every
  fixture named in the spec.
- [ ] **T-15 Brain HTTP API** — `src/http/brain/**`, `tests/integration/http/**`. R-16, R-17.
- [ ] **T-16 Inspection UI** — `src/http/admin/**`, tests. R-20.
- [ ] **T-17 Commands** — `sim`, `chat`, `seed`, `spool:replay`, `contact:delete`, `eval:live`.
- [ ] **T-18 README and limitations** — R-19.

## Close

- [ ] **T-19 Independent verification** against the spec (not this plan); verdict in
  `stages/06_verify/output/`. Verifier writes its own held-out checks.
- [ ] **T-20 Security review** by an actor that wrote none of the code; `pnpm audit --prod`;
  secret scan; report in `stages/07_review/output/`.
- [ ] **T-21 Record** — session log, `docs/limitations.md`, `knowledge/decisions.md`, wiki.
