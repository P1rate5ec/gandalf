# K1 Wave 1: Uncontested Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the uncontested findings O-3, O-6, O-7 and O-8, add the two real-PostgreSQL proofs, and put R2-L2, R2-L3 and R2-L6 back on the record, without touching anything waves 2 to 5 redesign.

**Architecture:** Each fix lands where its rule already lives. Policy validation sits in `src/domain/pricing/`, with the use-time gate (cached) in `src/services/negotiation.ts`. Age purge goes in a new `src/services/retention_age.ts` beside the existing per-contact erase. Spend caps are checked once per call in the greeting and fall back to the existing code-only fallback machine. Database roles get a grant builder plus a CLI. Real-PostgreSQL tests live in their own runner, which reports BLOCKED instead of running on PGlite.

**Tech Stack:** TypeScript strict on Node 26, Drizzle over PGlite (tests) and node-postgres, zod, Vitest, Biome, pnpm. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md` (K-13; section 6, "Uncontested fixes folded into K1"). Index: `docs/superpowers/plans/2026-11-13-k1-kernel-index.md`. Findings in full: `stages/06_verify/output/2026-11-12-phase1a-verdict-round2.md` (F-R2-01, N06, N11, F-R2-09), `stages/07_review/output/2026-11-12-phase1a-security-review-round2.md` (M-3, M-4, M-5, R2-L2, R2-L3, R2-L6), `stages/07_review/output/2026-11-13-grok-claims-rederived.md` (claims 15 to 17). Plan review: `stages/03_plan/output/2026-11-13-k1-plan-review-round1.md` (wave 1 findings, all addressed in this revision).

## Global Constraints

Copied verbatim from the index:

- `CLAUDE.md` invariants 1, 2, 4 to 13 hold. Invariant 3 is reworded only in wave 6.
- No push, deploy, vendor account, key, real call or login creation. The working clone has no
  `origin` remote on purpose.
- The gate is `pnpm check` (format, lint, types, import boundaries, all tests). `pnpm sim:all`
  runs the scenarios. Both must be green at the end of every wave.
- Whoever implements a task does not write or edit that task's tests, and does not verify it.
  Tests and scenarios are written or rewritten in the failing-proof step by a different actor and
  are frozen for the implementer.
- Implementing agents do not commit (D-011). The coordinating session commits each wave with
  explicit file paths on branch `k1/kernel`, never `git add .`.
- Every subagent call names its model. **All code is written by `opus`: every implementer and
  every test author, in every wave (Bobby, 2026-11-13: "i hope youre using opus agents to write the
  code as i want the code to be watertight").** Every review and verification is `opus` too.
  `sonnet` is used only for work that writes no code: docs edits, running gates and collecting
  their output, research.
- Files stay under about 400 lines; a file that would pass it is split in the same task.
- Money stays in `src/domain/pricing/` in integer minor units; commit authority stays in
  `src/domain/confirmation/`; the tier check lives in `src/tools/registry.ts` and nowhere else.
- Time is UTC inside. No secret, card number or personal data in logs, fixtures or commits.
- The spoken-claims guard (`src/domain/safety/spoken_claims_guard.ts`, `price_context.ts`) and its
  tests are not edited by any wave (K-11).

Wave 1 additions:

- Roles in this wave: every `[test author]` and `[implementer]` is `opus` (test harnesses included). Every `[reviewer]` is `opus`. Only Task 7's `[writer]`, who edits docs and writes no code, is `sonnet`.
- Do not change what waves 2 to 5 redesign: the confirmation flow (`confirm_action`, `requires_dtmf`, `/spoken`), tiers, contact identity and verified marks, card redaction, the keypad path. Each task names its collisions.
- Invariant 12 covers database credentials: no agent creates, chooses or types a password for a PostgreSQL role. Test roles are `NOLOGIN` and are reached by `SET ROLE` from a connection Bobby supplies.
- A real-PostgreSQL proof that cannot run is recorded as **BLOCKED** with the command and its output. It is never skipped silently and never replaced by a PGlite run.
- **Retention never runs by itself.** The purge runs only when a person runs `pnpm retention:purge`. The default run is a dry run; `--confirm` applies it. Nothing in this wave schedules it, runs it at start-up or runs it from another command; a test enforces this (Task 2). Both retention periods (`transcript_days` 90, `record_days` 730) are **placeholders awaiting the client's answer to Q-19** (and Q-23).
- Two existing tests are rewritten additively by a test author (never the implementer): the default-object expectations in `tests/unit/config/business.test.ts` (Tasks 2 and 3). The coordinator records them in the 2026-11-13 supersession block before the wave commit.

## Review Focus

These are the inputs most likely to bite that no requirement names. Each is pinned to a task test:

1. **Catalog drift after activation:** a product's list price drops, or a product is added, so an active policy now has a concession set whose target falls below the floor. Expected: negotiation is disabled for every product and the drift is audited. It must not show up as a difference between condition sets. (Task 1, test `catalog drift disables an active policy`)
2. **A flood of capped calls:** dozens of calls from one number, or from many spoofed numbers past the per-day cap. Expected: no model request is made, each call hears code-spoken lines, and a capped call where nothing was said raises no owner task. (Task 3, test `capped calls where nothing is said raise no callback task`)
3. **An emergency on a capped call:** the emergency script must still be spoken by code and the urgent task raised. (Task 3, test `an emergency on a capped call still gets the script and an urgent task`)
4. **A customer who is still a customer:** age purge must keep a contact who has an upcoming appointment, a recent call from their number, or open work (including work linked only through a call), and must keep that contact's records. It must also keep the number of a call whose lead is still open. (Task 2, tests `a contact with a future appointment or a recent call from their number is kept`, `open work is kept and reported as skipped` and `open work linked only by call is still the contact's open work`)
5. **A runtime role that is secretly privileged:** superuser, `CREATEROLE`, a member of the owner role, `CREATE` on `public`, or the owner of the database. Any of these voids the trigger protection. Expected: the grant command refuses and names the problem. (Task 6, tests `refuses a privileged or owner-member runtime role` and `refuses a runtime role that can create in public or owns the database`)

## Files

| File | Task | Responsibility |
|---|---|---|
| `src/domain/pricing/policy_schema.ts` (modify) | 1 | List-length limits on concessions |
| `src/domain/pricing/policy_catalog_check.ts` (modify) | 1 | Check every reachable concession combination |
| `src/services/policy_check_cache.ts` (create) | 1 | Process-local cache of the check result |
| `src/services/catalog.ts`, `src/services/negotiation.ts` (modify) | 1 | Use-time catalog check in `loadActivePolicy` |
| `src/services/negotiation_policy.ts` (create) | 1 | Owner activation path |
| `src/config/business.ts` (modify) | 2, 3 | `retention.record_days`; `limits.max_calls_per_number_per_day`, `limits.max_calls_per_day` |
| `src/services/retention_coverage.ts`, `src/services/retention_age.ts` (create); `src/services/retention.ts` (modify) | 2 | Column classification; age purge; `payload_hash` in contact erase |
| `src/adapters/spool/port.ts`, `file_spool.ts`, `src/cli/retention_purge.ts` (modify) | 2 | Spool age purge (imported records only); CLI |
| `src/services/spend_caps.ts` (create); `src/receptionist/greeting.ts`, `lines.ts`, `fallback_flow.ts`, `call_session.ts` (modify) | 3 | Cap check; capped greeting and fallback entry |
| `vitest.pg.config.ts`, `src/cli/run_pg_tests.ts`, `tests/postgres/support.ts` (create) | 5 | Real-PostgreSQL harness and BLOCKED runner |
| `src/db/runtime_role.ts`, `src/cli/db_grant_runtime.ts`, `docs/database_roles.md` (create); `src/cli/open_database.ts`, `src/db/migrate_cli.ts` (modify) | 6 | Runtime grants; `DATABASE_MIGRATE=off` |
| `docs/limitations.md`, `docs/threat_model.md`, `README.md`, `config/business/README.md` (modify) | 7 | Records |

---

### Task 1 (A, O-3): validate the negotiation policy against the catalog, at activation and at use

Roles: test author `opus`, implementer `opus`, reviewer `opus`.

**Where a policy becomes active today:** nowhere in code. `negotiation_policies.status = 'active'` is set only by direct inserts (`src/simulator/seed.ts:41-49`, tests). The one reader is `loadActivePolicy` in `src/services/negotiation.ts:42-75`. So the control goes in two places:
- `loadActivePolicy`. It runs on every `evaluate_offer` and is the load-bearing gate, because the catalog can change after activation.
- A new owner-facing `activateNegotiationPolicy` service: the activation path phase 5's owner app will call. Nothing in `src/` calls it yet; only tests do.

**The quantity-break gap:** `validatePolicyAgainstCatalog` checks quantity 1 and quantity = the largest `min_quantity`. At run time, `quantityConcession` (`negotiation_terms.ts:51-71`) applies the break with the largest `min_quantity` at or below the quantity. A smaller break with a larger `extra_discount_bps` therefore applies between the two thresholds, and the check never sees it.

**Cost on the call path (W1-F1):** the full enumeration is (breaks + 1) × 2^conditions × (bundles + 1) calls to `resolveTerms` per product. Two measures bound it.
- **List limits in the schema:** `conditions` at most 6, `quantity_breaks` at most 4, `bundle` at most 4, each bundle's `with_skus` at most 4. That caps the work at 5 × 64 × 5 = 1,600 calls per product. Measured on this machine under load: 160,000 calls (100 products at the limits) in 92 ms. No existing policy in `src/`, `tests/` or the fixtures uses more than 2 entries of any list.
- **A cache, so the enumeration runs once per (policy content, catalog content):**
  - It lives in the module `src/services/policy_check_cache.ts`, in process memory.
  - The key is `stablePayloadHash(policy)` plus `stablePayloadHash` of the active catalog's `[sku, category, list_price_cents]`, sorted by sku. `stablePayloadHash` is `src/domain/confirmation/hash.ts:68`.
  - An entry is invalidated by any change to either input, because the key changes. That covers a new policy version, a price change, and a product added, deactivated or recategorised.
  - It holds at most 16 entries; the oldest is dropped first.
  - It has no time expiry. A process restart empties it.
  - The catalog query still runs on every evaluation, so a fresh fingerprint is always used.

**Files:**
- Modify: `src/domain/pricing/policy_schema.ts` (export `POLICY_LIST_LIMITS`; `.max()` on the four arrays), `src/domain/pricing/policy_catalog_check.ts`, `src/domain/pricing/index.ts` (export `CatalogProduct`, `POLICY_LIST_LIMITS`)
- Create: `src/services/policy_check_cache.ts`, `src/services/negotiation_policy.ts`
- Modify: `src/services/catalog.ts`, `src/services/negotiation.ts:42-75`
- Test: `tests/unit/pricing/policy_catalog_combinations.test.ts`, `tests/unit/pricing/policy_list_limits.test.ts`, `tests/unit/services/policy_check_cache.test.ts`, `tests/integration/services/negotiation_policy_gate.test.ts`, `tests/integration/services/negotiation_policy_activation.test.ts`, `tests/security/w1_owner_only_imports.test.ts`, `tests/regression/r2_sec_floor_bracket.test.ts` (carried over), `tests/regression/w1_floor_oracle.test.ts`

**Interfaces:**
- Consumes: `resolveTerms`, `resolveRule`, `parseNegotiationPolicy` (unchanged signatures); `stablePayloadHash`; `recordAudit`, `inTransaction`.
- Produces:
```ts
// src/domain/pricing/policy_schema.ts
export const POLICY_LIST_LIMITS = { conditions: 6, quantity_breaks: 4, bundle: 4, bundle_skus: 4 } as const;
// src/domain/pricing/policy_catalog_check.ts
export type CatalogProduct = { sku: string; category: string; list_price_cents: number | null };
export type CatalogIssue = { code: "floor_above_list_price" | "target_below_floor"; sku: string; message: string };
export function validatePolicyAgainstCatalog(policy: NegotiationPolicy, products: readonly CatalogProduct[]): CatalogIssue[];
// src/services/catalog.ts
export function listActiveCatalogForPolicyCheck(deps: ServiceDeps): Promise<CatalogProduct[]>; // is_active only; category null -> ""
// src/services/policy_check_cache.ts
export class PolicyCheckCache {
  constructor(maxEntries?: number); // default 16
  issues(policy: NegotiationPolicy, catalog: readonly CatalogProduct[],
         check?: typeof validatePolicyAgainstCatalog): CatalogIssue[];
  readonly stats: { hits: number; misses: number; size: number };
}
export const policyCheckCache: PolicyCheckCache;
// src/services/negotiation_policy.ts
export type ActivationError =
  | { code: "not_found" } | { code: "not_draft" }
  | { code: "invalid_policy"; issues: string[] }
  | { code: "catalog_issues"; issues: CatalogIssue[] };
export function activateNegotiationPolicy(
  deps: ServiceDeps, input: { policy_id: string; approved_by: string },
): Promise<Result<{ policy_id: string; version: number; retired_version: number | null }, ActivationError>>;
```

- [ ] **Step 1 [test author]: unit tests of the combination check and the list limits.** Policies are built with `policyOf(rule) = parseNegotiationPolicy({ version: 1, currency: "CAD", default_rule: rule, required_terms: { validity_days: 7 }, approval: "owner_required" })` (throwing if not ok). The product is `DOOR = { sku: "DOOR-1", category: "doors", list_price_cents: 10_000 }`. `BOTH` = `{ conditions: [{ id: "pickup", extra_discount_bps: 200 }, { id: "pay_in_full", extra_discount_bps: 200 }], quantity_breaks: [{ min_quantity: 2, extra_discount_bps: 100 }, { min_quantity: 10, extra_discount_bps: 300 }], bundle: [{ with_skus: ["TRIM-1"], extra_discount_bps: 200 }] }`.

```ts
// tests/unit/pricing/policy_catalog_combinations.test.ts
test("a smaller quantity break with a larger discount is checked", () => {
  // q>=2: 9000-500 = 8500 < 8600. q>=10: 8900. The old check saw only q=1 and q=10.
  const policy = policyOf({ target_price_cents: 9_000, minimum_price_cents: 8_600,
    quantity_breaks: [{ min_quantity: 2, extra_discount_bps: 500 }, { min_quantity: 10, extra_discount_bps: 100 }] });
  expect(validatePolicyAgainstCatalog(policy, [DOOR])).toEqual([
    expect.objectContaining({ code: "target_below_floor", sku: "DOOR-1" })]);
});
test("every combination at or above the floor gives no issue", () => {
  // worst case 200+200+300+200 = 900 bps: 9500-900 = 8600 = floor.
  expect(validatePolicyAgainstCatalog(policyOf({ target_price_cents: 9_500, minimum_price_cents: 8_600, ...BOTH }), [DOOR])).toEqual([]);
});
test("one cent below the floor in the worst combination is reported", () => {
  expect(validatePolicyAgainstCatalog(policyOf({ target_price_cents: 9_500, minimum_price_cents: 8_601, ...BOTH }), [DOOR])
    .map((i) => i.code)).toEqual(["target_below_floor"]);
});
// tests/unit/pricing/policy_list_limits.test.ts
test("the list limits are 6 conditions, 4 breaks, 4 bundles, 4 skus per bundle", () => {
  expect(POLICY_LIST_LIMITS).toEqual({ conditions: 6, quantity_breaks: 4, bundle: 4, bundle_skus: 4 });
});
test.each([
  ["conditions", { max_discount_bps: 1_000, conditions: Array.from({ length: 7 }, (_, i) => ({ id: `c${i}`, extra_discount_bps: 0 })) }],
  ["quantity_breaks", { max_discount_bps: 1_000, quantity_breaks: [2, 3, 4, 5, 6].map((q) => ({ min_quantity: q, extra_discount_bps: 0 })) }],
  ["bundle", { max_discount_bps: 1_000, bundle: [0, 1, 2, 3, 4].map((i) => ({ with_skus: [`S${i}`], extra_discount_bps: 0 })) }],
  ["with_skus", { max_discount_bps: 1_000, bundle: [{ with_skus: ["A", "B", "C", "D", "E"], extra_discount_bps: 0 }] }],
])("one entry over the limit on %s is rejected by the schema", (field, rule) => {
  const r = parseNegotiationPolicy({ version: 1, currency: "CAD", default_rule: rule, required_terms: { validity_days: 7 }, approval: "owner_required" });
  expect(r.ok).toBe(false);
  expect(!r.ok && r.error.issues.some((i) => i.includes(field))).toBe(true);
});
test("exactly at every limit is accepted", () => {
  const r = parseNegotiationPolicy({ version: 1, currency: "CAD", required_terms: { validity_days: 7 }, approval: "owner_required",
    default_rule: { max_discount_bps: 1_000,
      conditions: Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, extra_discount_bps: 0 })),
      quantity_breaks: [2, 3, 4, 5].map((q) => ({ min_quantity: q, extra_discount_bps: 0 })),
      bundle: [0, 1, 2, 3].map((i) => ({ with_skus: [`S${i}`, "B", "C", "D"], extra_discount_bps: 0 })) } });
  expect(r.ok).toBe(true);
});
```

- [ ] **Step 2 [test author]: cache unit test** in `tests/unit/services/policy_check_cache.test.ts`. It uses `new PolicyCheckCache(2)` and a counting `check` wrapper around `validatePolicyAgainstCatalog`:
  - `the same policy and catalog run the check once`: two `issues(p, [DOOR])` calls → wrapper called 1 time; `stats` `{ hits: 1, misses: 1, size: 1 }`.
  - `an equal policy object built separately is a hit`: `policyOf(rule)` twice → wrapper called 1 time.
  - `a list price change is a miss`: then `issues(p, [{ ...DOOR, list_price_cents: 9_500 }])` → wrapper called 2 times.
  - `catalog order does not matter`: `[DOOR, TRIM]` then `[TRIM, DOOR]` → 1 call.
  - `the oldest entry goes when full`: three distinct catalogs → `size` 2; repeating the first catalog → wrapper call count 4.

- [ ] **Step 3 [test author]: use-time gate tests** in `tests/integration/services/negotiation_policy_gate.test.ts`.
  - **Setup:** `createTestDeps()`; product row `{ sku: "DOOR-1", name: "Oak Door", category: "doors", listPriceCents: 10_000, currency: "CAD" }`; a started call; one active approved policy row (`version: 1, status: "active", approvedBy: "owner", approvedAt: START, rules: { version: 1, currency: "CAD", default_rule: <rule>, required_terms: { validity_days: 7 }, approval: "owner_required" }`).
  - **Helpers:** `GAP_RULE` is the rule of the first unit test. `offer(q)` is `{ call_id, sku: "DOOR-1", quantity: q, offered_unit_price_cents: 100, claimed_conditions: [], bundle_skus: [] }`.
  - **Isolation:** each test calls `policyCheckCache` through a fresh database, so cache keys differ by content; no reset is needed.

```ts
test("a policy with a below-floor combination is no policy, at every quantity", async () => {
  for (const q of [1, 2, 10])
    expect(await evaluateOffer(deps, offer(q))).toMatchObject({ ok: true, value: { decision: { kind: "disabled", reasons: ["no_active_policy"] } } });
  const audits = await auditRows(deps.db, "negotiation_policy_invalid");
  expect(audits).toHaveLength(3);
  expect(audits[0]?.data).toEqual({ version: 1, problem: "catalog_check_failed", issue_codes: ["target_below_floor"], issue_count: 1 });
});
test("catalog drift disables an active policy", async () => {
  // rule { target_discount_bps: 1_000, minimum_price_cents: 8_600 }: list 10000 -> target 9000, valid.
  expect(await evaluateOffer(deps, offer(1))).toMatchObject({ ok: true, value: { decision: { kind: "counter" } } });
  await deps.db.update(products).set({ listPriceCents: 9_500 }).where(eq(products.sku, "DOOR-1")); // target 8550 < 8600
  expect(await evaluateOffer(deps, offer(1))).toMatchObject({ ok: true, value: { decision: { kind: "disabled", reasons: ["no_active_policy"] } } });
  expect((await auditRows(deps.db, "negotiation_policy_invalid"))[0]?.data).toMatchObject({ problem: "catalog_check_failed" });
});
test("a valid policy with concessions still negotiates; inactive products are not checked", async () => {
  // rule { target_discount_bps: 1_000, minimum_price_cents: 8_000, conditions: [{ id: "pickup", extra_discount_bps: 500 }] };
  // plus an INACTIVE product DOOR-OLD in "doors" at list 8_100 (target 6885 < 8000 if it were checked).
  expect(await evaluateOffer(deps, { ...offer(1), claimed_conditions: ["pickup"] }))
    .toMatchObject({ ok: true, value: { decision: { kind: "counter" } } });
});
test("a floor above one product's list price disables that product only", async () => {
  // rule { minimum_price_cents: 9_000, max_discount_bps: 1_000 }; second active product CHEAP-1 ("doors", list 5_000).
  expect(await evaluateOffer(deps, { ...offer(1), sku: "CHEAP-1" }))
    .toMatchObject({ value: { decision: { kind: "disabled", reasons: ["policy_floor_above_list"] } } });
  expect(await evaluateOffer(deps, offer(1))).toMatchObject({ value: { decision: { kind: "counter" } } });
});
test("a policy over a list limit is no policy", async () => {
  // rules with 7 conditions -> audit problem "invalid_rules" (existing path), decision disabled
});
```
  The last test asserts `kind: "disabled"`, `reasons: ["no_active_policy"]`, and one audit with `data.problem === "invalid_rules"`.

- [ ] **Step 4 [test author]: activation tests** in `tests/integration/services/negotiation_policy_activation.test.ts`. Rows are inserted as `status: "draft"` with `approvedBy: null`.
  - `refuses a policy with catalog issues and leaves it draft`: `GAP_RULE` → `{ ok: false, error: { code: "catalog_issues", issues: [expect.objectContaining({ code: "target_below_floor", sku: "DOOR-1" })] } }`. The row status stays `"draft"`. One audit `negotiation_policy_activation_refused` with data `{ version: 1, code: "catalog_issues", issue_count: 1 }`.
  - `refuses floor_above_list_price at activation`: rule `{ minimum_price_cents: 20_000 }` → `catalog_issues` with issue code `floor_above_list_price`.
  - `activates a valid draft and retires the active one`: an active v1 exists and a valid draft v2 is activated.
    - Result: `{ ok: true, value: { version: 2, retired_version: 1 } }`.
    - v1 is `"retired"`. v2 is `"active"`, with `approvedBy: "owner"` and `approvedAt` equal to `START`.
    - One audit `negotiation_policy_activated` with data `{ version: 2, retired_version: 1 }`.
  - `refuses unparseable rules and a version mismatch`:
    - rules `{ version: 2, currency: "cad" }` → `invalid_policy`;
    - valid rules with `version: 3` in a row with `version: 2` → `invalid_policy`, with `issues` equal to `["version: does not match the row"]`.
  - `not_found` for an unknown uuid and for a non-uuid string; `not_draft` for an active row and for a retired row.

- [ ] **Step 5 [test author]: owner-only import test** `tests/security/w1_owner_only_imports.test.ts`. It reads every `.ts` file under `src/receptionist/` and `src/tools/public/` and asserts `expect(offenders).toEqual([])`. An offender is a file whose text matches `/services\/negotiation_policy(\.js)?["']/`.

- [ ] **Step 6 [test author]: carry over the parked floor tests.**
  - Copy `tests/regression/r2_sec_floor_bracket.test.ts` unchanged from `wip/round2-remediation` (`git show wip/round2-remediation:tests/regression/r2_sec_floor_bracket.test.ts`).
  - Create `tests/regression/w1_floor_oracle.test.ts` from `tests/regression/r2_verify_integration.test.ts` on that branch. Carry exactly:
    - the imports it needs;
    - the module-level `const open: TestDeps[] = []` and its `afterEach` that closes every entry (file lines 30-33);
    - the `POLICY` constant;
    - the `negotiation()` helper;
    - the enclosing `describe("(f) negotiation", …)` holding only the two tests `FLOOR ORACLE via concessions…` and `control: with minimum 7900…`.
  - Do not carry the other tests in that file. Under this fix their `POLICY` (target 9000, minimum 8500, two 5% conditions) is invalid, so they would see `disabled`.

- [ ] **Step 7 [reviewer]: confirm each test fails or passes as predicted before any implementation.**

Run: `pnpm exec vitest run tests/unit/pricing/policy_catalog_combinations.test.ts tests/unit/pricing/policy_list_limits.test.ts tests/unit/services/policy_check_cache.test.ts tests/integration/services/negotiation_policy_gate.test.ts tests/integration/services/negotiation_policy_activation.test.ts tests/security/w1_owner_only_imports.test.ts tests/regression/r2_sec_floor_bracket.test.ts tests/regression/w1_floor_oracle.test.ts`

These are the expected results before the fix. They were measured on `main` at planning time with probes that run the same calls (the plan author cannot write test files) and agree with the plan review's own run:

| Test | Before the fix | Observed value |
|---|---|---|
| smaller quantity break with a larger discount | FAIL | check returns `[]` |
| every combination at or above the floor | PASS | `[]` |
| one cent below the floor | PASS | `["target_below_floor"]` |
| list limits: constant, four over-limit cases | FAIL | `POLICY_LIST_LIMITS` undefined; the schema accepts all four |
| exactly at every limit | PASS | accepted |
| cache tests | FAIL | module missing |
| gate: below-floor combination | FAIL | decisions `counter`, `escalate`, `counter` at quantities 1, 2, 10 |
| gate: catalog drift | FAIL | second decision `escalate`, reasons `["owner_review_required"]` |
| gate: valid policy, inactive product | PASS | `counter` |
| gate: floor above one list price | PASS | `disabled` / `["policy_floor_above_list"]`, then `counter` |
| gate: over a list limit | FAIL | 7 conditions parse, so no `invalid_rules` audit |
| activation tests | FAIL | module `negotiation_policy.js` missing |
| owner-only import test | PASS | no importer exists |
| `POC2-H3a` (carried) | FAIL | with pickup: `escalate`, `escalate`, `escalate` |
| `FLOOR ORACLE` (carried) | FAIL | `counter` vs `escalated` |
| `control: with minimum 7900` (carried) | PASS | `counter`, `counter` |

  A result that differs from this table stops the task and goes back to the coordinator.

- [ ] **Step 8 [implementer]: list limits and full enumeration.** Add `.max(POLICY_LIST_LIMITS.…)` to `conditions`, `quantity_breaks`, `bundle` and `with_skus` in `ruleSchema`. In `validatePolicyAgainstCatalog`, for each product with a rule: keep the `floor_above_list_price` check, then call `resolveTerms` for every element of quantities × condition subsets × bundle choices:
  - **Quantities:** `1` and each break's `min_quantity`. Thresholds are unique, so each break is the one applied at its own threshold.
  - **Condition subsets:** all `2^n` subsets of the `rule.conditions` ids.
  - **Bundle choices:** `[]` and each bundle's own `with_skus`. The runtime picks the best fully matched bundle, so these sets reach every bundle that can ever apply.

  Report one `target_below_floor` issue per product, at the first hit. Update the doc comment.

- [ ] **Step 9 [implementer]: `PolicyCheckCache`, `listActiveCatalogForPolicyCheck`, and the gate in `loadActivePolicy`.**
  - After a successful parse and version match, call `policyCheckCache.issues(policy, await listActiveCatalogForPolicyCheck(deps))`.
  - If any issue has code `target_below_floor`, the policy is no policy. Audit `negotiation_policy_invalid` with data `{ version, problem: "catalog_check_failed", issue_codes, issue_count }` and return `null`. `issue_codes` is sorted and unique, and the count covers that code only. Put no sku and no price in the audit.
  - `floor_above_list_price` stays a per-product `disabled` decision, as today.
  - Keep `negotiation.ts` under 400 lines.

- [ ] **Step 10 [implementer]: `activateNegotiationPolicy` in `src/services/negotiation_policy.ts`.** In one `inTransaction`:
  1. Select the row `for update`. A non-uuid id is `not_found`.
  2. If `status !== "draft"`, refuse with `not_draft`.
  3. Parse the rules. A parsed `version` that differs from the row's is `invalid_policy` with issue `"version: does not match the row"`.
  4. Run `validatePolicyAgainstCatalog` directly (not the cache) against `listActiveCatalogForPolicyCheck`, and refuse on any issue of either code.
  5. On success, set the current active row (if any) to `retired`, then this row to `active` with `approvedBy` and `approvedAt = deps.clock.now()`.

  Audits, both with actor `owner`:
  - `negotiation_policy_activated`, data `{ version, retired_version }`;
  - `negotiation_policy_activation_refused`, data `{ version, code, issue_count }`. For `invalid_policy` the count is the number of schema issues.

  The refusal audit is written outside the rolled-back work, so it persists.

- [ ] **Step 11 [reviewer]: run the task tests and the negotiation suites**

Run: `pnpm exec vitest run tests/unit/pricing tests/unit/services tests/integration/services/catalog_negotiation.test.ts tests/integration/services/negotiation_policy_gate.test.ts tests/integration/services/negotiation_policy_activation.test.ts tests/regression tests/security tests/integration/tools`
Expected: PASS. No test is edited except those created in steps 1 to 6. Then `pnpm sim:all`: `49 passed, 0 failed`.

- [ ] **Step 12 [coordinator]: stage** `src/domain/pricing/policy_schema.ts src/domain/pricing/policy_catalog_check.ts src/domain/pricing/index.ts src/services/policy_check_cache.ts src/services/catalog.ts src/services/negotiation.ts src/services/negotiation_policy.ts tests/unit/pricing/policy_catalog_combinations.test.ts tests/unit/pricing/policy_list_limits.test.ts tests/unit/services/policy_check_cache.test.ts tests/integration/services/negotiation_policy_gate.test.ts tests/integration/services/negotiation_policy_activation.test.ts tests/security/w1_owner_only_imports.test.ts tests/regression/r2_sec_floor_bracket.test.ts tests/regression/w1_floor_oracle.test.ts`.

---

### Task 2 (B, O-6 part 1): age-based purge for every personal-data column and the spool

Roles: test author `opus`, implementer `opus`, reviewer `opus`.

**Personal-data columns.** This table classifies every `text`, `varchar` and `jsonb` column in `src/db/schema.ts`. The coverage test fails on any new column until it is classified here.

| Table | Personal (purged) | Not personal (kept) |
|---|---|---|
| `contacts` | `full_name`, `phone_e164`, `phone_raw`, `email`, `preferred_contact_method`, `notes` | — |
| `job_sites` | `address_text`, `notes` | — |
| `calls` | `from_e164` (expires with records, see below), `summary` | `direction`, `provider`, `provider_call_id`, `to_e164` (the business line) |
| `call_turns` | `text`, `metrics` | — |
| `leads` | `job_type`, `location_text`, `timing_text`, `budget_text`, `details` | — |
| `appointments` | `purpose` | `resource_id` |
| `tasks` | `title`, `body` | — |
| `product_requests` | `terms` | `currency` |
| `pending_actions` | `payload`, `payload_hash` (a hash of a phone or name is reversible by guessing), `read_back`, `result` | `tool_name` |
| `tool_invocations` | `args`, `result` | `tool_call_id`, `tool_name`, `status` |
| `outbound_messages` | `to_address`, `body`, `error` | `channel`, `template`, `idempotency_key` |
| `products` | — | `sku`, `name`, `description`, `category`, `currency`, `source` |
| `negotiation_policies` | — | `rules`, `approved_by` (the owner, not a caller) |
| `negotiation_events` | — | `result` (append-only; structured ids and counts only, by R-21 and mutation N24) |
| `consent_records` | — | `status`, `wording_version` |
| `audit_events` | — | `actor_id`, `action`, `entity_type`, `entity_id`, `data` (append-only; ids and counts only, `tests/unit/receptionist/audit_no_personal_values.test.ts`) |

The spool files (`leads.jsonl`, `replayed.json`) hold `call.from_e164`, `captured.*` and `turns[].text`.

**Two retention periods**, both placeholders awaiting Q-19:
- **Call data** expires `retention.transcript_days` (existing, default 90) after the call started. It covers transcripts, tool calls, pending actions and the call summary.
- **Business records** expire `retention.record_days` (new, default 730) after their own last change:
  - leads, tasks and product requests by `updated_at`;
  - appointments by `ends_at`;
  - outbound messages by `created_at`;
  - a call's `from_e164` by `started_at`.

`calls.from_e164` is a record-lifetime column, not call data. It is how a returning caller who never re-saved details is recognised as active (W1-A2). Blanking it at 90 days would make every customer silent for 90 days look inactive.

**What is kept whatever its age (W1-C1, W1-C2; round 2: R2-W1-A1, R2-W1-C2, R2-W1-C3):**

Two definitions are used below. Both are fixed by this plan.
- **A contact's rows** use exactly the scope `deleteContactData` erases (`src/services/retention.ts:58-70,113-197`):
  - its **attributed calls**: `calls.contact_id` is the contact, or the contact's phone ownership is `caller_id` and `calls.from_e164` equals its `phone_e164`;
  - leads, tasks, product requests and outbound messages whose `contact_id` is the contact **or** whose `call_id` is one of its attributed calls;
  - appointments whose `contact_id` is the contact.
- **Open work** is a lead not `won` or `lost`, a task `open` or `in_progress`, a product request `pending_owner_approval`, or an outbound message `pending_approval`.

The rules:
- **An inactive contact** is erased through the existing `deleteContactData(deps, id, "system")`. A contact counts as active, and is kept with all its rows, when any of these holds:
  - **a recent call:** a call started at or after `record_cutoff` whose `contact_id` is the contact, or whose `from_e164` equals the contact's `phone_e164` **under any phone ownership**. This is wider than the erase attribution on purpose (R2-W1-C2). A wider test here only keeps data longer; the erase itself still uses `deleteContactData`'s narrower rule, unchanged;
  - an appointment of it ends at or after `record_cutoff`;
  - a lead, task or product request among its rows was updated at or after `record_cutoff`;
  - an outbound message among its rows was created at or after `record_cutoff`;
  - **open work among its rows** (R2-W1-C3: this includes a lead or task linked only by `call_id`). Such a contact is counted as `contacts_with_open_work`.
- **A business record** is blanked only when it is past `record_cutoff` and **both** of these hold:
  - it is not open work, and is not a call number whose call still has open work;
  - it is not among the rows of a kept contact.

  This covers leads, tasks, appointments, product requests, outbound messages and call numbers (`calls.from_e164`).
  - A call number is open while any lead, task, product request or outbound message with that `call_id` is open work. For a lead taken from a caller who gave no details, that number is the only way to call back (invariant 7).
- **Skip counts:** every old row that is not blanked is counted once.
  - A row among a kept contact's rows counts as `kept_contact`. This takes precedence; **call numbers count too**.
  - Any other old row that is open counts as `not_terminal`.
- **Spool:** only records already imported (listed in `replayed.json`) expire, at `transcript_days`. A record that was never imported is the only copy of a lead taken during an outage. It is never purged by age: the dry run and the confirmed run print how many there are and the age of the oldest. Unreadable lines are kept and counted too.

**No automatic purge.** Only `src/cli/retention_purge.ts` imports `retention_age.ts`; a test enforces it. No schedule exists, and the README says to run the dry run first.

**Collision:** wave 3 adds call-scoped confirmed details. Its new columns will fail the coverage test until they are classified, which is the intended tripwire. Contact identity behaviour is not changed here.

**Files:**
- Modify: `src/config/business.ts:174-179` (`retention.record_days: positiveInt.default(730)`, commented as a Q-19 placeholder)
- Create: `src/services/retention_coverage.ts`, `src/services/retention_age.ts`
- Modify: `src/services/retention.ts` (`deleteContactData` sets `payloadHash: DELETED` beside `payload: {}`)
- Modify: `src/adapters/spool/port.ts`, `src/adapters/spool/file_spool.ts`, `src/cli/retention_purge.ts`
- Test: `tests/integration/services/retention_age.test.ts`, `tests/integration/db/retention_coverage.test.ts`, `tests/unit/adapters/spool/file_spool_purge.test.ts`, `tests/integration/cli/retention_purge_records.test.ts`, `tests/security/w1_purge_only_by_command.test.ts`, `tests/support/leaks.ts` (new helper), `tests/unit/config/business.test.ts:59` (additive rewrite)

**Interfaces:**
- Consumes: `deleteContactData`, `purgeExpiredTranscripts`, `previewExpiredTranscripts` (unchanged signatures).
- Produces:
```ts
// src/services/retention_coverage.ts  ("table.column", as in SQL)
export const PERSONAL_DATA_COLUMNS: readonly string[];
export const NOT_PERSONAL_COLUMNS: readonly string[];
// src/services/retention_age.ts
export interface AgePurgeCounts {
  calls: number; tool_invocations: number; pending_actions: number;   // call data (transcript_days)
  contacts: number; call_numbers: number; leads: number; tasks: number; // records (record_days)
  appointments: number; product_requests: number; outbound_messages: number;
}
export interface AgePurgeSkipped { contacts_with_open_work: number; not_terminal: number; kept_contact: number }
export interface AgePurgeResult { counts: AgePurgeCounts; skipped: AgePurgeSkipped; call_cutoff: Date; record_cutoff: Date }
export function purgeExpiredPersonalData(deps: ServiceDeps, now: Date): Promise<AgePurgeResult>;
export function previewExpiredPersonalData(deps: ServiceDeps, now: Date): Promise<AgePurgeResult>; // writes nothing
// src/adapters/spool/port.ts
export interface SpoolPurge { removed_replayed: number; kept_unreplayed: number; oldest_unreplayed_at: string | null; corrupt_kept: number; skipped: boolean }
// LeadSpool gains (optional, like compact):
purgeOlderThan?(cutoff: Date, options: { dry_run: boolean }): Promise<SpoolPurge>;
// src/cli/retention_purge.ts
export interface RetentionPurgeContext { deps: ServiceDeps; spool?: LeadSpool; stdout(text: string): void; stderr(text: string): void }
```

- [ ] **Step 1 [test author]: leak helper and the purge tests.**
  - **Helper:** `tests/support/leaks.ts` exports `leaksIn(db: Database, needles: readonly string[], notScanned?: ReadonlySet<string>): Promise<string[]>`. It does the same full-table `row_to_json` scan as `tests/integration/services/retention_full_scan.test.ts:34-50` (that file is not edited) and returns strings `"<table>: <needle>"`.
  - **Shared seed** (a `seed()` helper in `tests/integration/services/retention_age.test.ts`): `CallHarness.open({ config: { ...SCHEDULING_CONFIG, retention: { transcript_days: 90, record_days: 730 } } })`, then exactly the data of `retention_full_scan.test.ts:52-118` with its needles.
  - **Orphan call in the seed:** `h.otherCall("orphan", "+14165550199")`. Its caller never gives details; it runs `create_lead` with `{ kind: "construction", job_type: "fence", details: "Xanthippe Orphanides wants a fence", wants_estimate: false }` (status `ok`, lead status `new`, no contact) and `request_callback` with `{ reason: "Call Xanthippe Orphanides" }`. Add `"Xanthippe"` and `"4165550199"` to the needles.
  - **Seed shape**, observed by probe at planning time:
    - one contact, `phone_ownership` `caller_id`;
    - lead `estimate_scheduled` on the contact; orphan lead `new`;
    - tasks: `estimate_request` open (contact), `callback` open (contact), `callback` open (orphan);
    - one product request `pending_owner_approval`, one outbound message `pending_approval`, one appointment ending `2030-01-08T16:00:00.000Z`.
  - `closeAllWork()` sets every lead to `lost`, every task to `done`, every product request to `cancelled` and every outbound message to `cancelled`. `DAY = 86_400_000`; `NOT_SCANNED = new Set(["negotiation_events"])`.

```ts
test("closed work: after both periods nothing personal remains in any table", async () => {
  await seed(); await closeAllWork();
  const now = new Date(START.getTime() + 800 * DAY);
  const r = await purgeExpiredPersonalData(h.deps, now);
  await purgeExpiredTranscripts(h.deps, now);
  expect(await leaksIn(h.deps.db, NEEDLES, NOT_SCANNED)).toEqual([]);
  expect(r.counts.contacts).toBe(1);
  expect(r.skipped).toEqual({ contacts_with_open_work: 0, not_terminal: 0, kept_contact: 0 });
  expect(r.call_cutoff).toEqual(new Date(START.getTime() + 710 * DAY));
  expect(r.record_cutoff).toEqual(new Date(START.getTime() + 70 * DAY));
});
test("open work is kept and reported as skipped", async () => {
  await seed();
  const r = await purgeExpiredPersonalData(h.deps, new Date(START.getTime() + 800 * DAY));
  expect(r.counts.contacts).toBe(0);
  expect(r.counts.call_numbers).toBe(0);
  // kept_contact 7 = the kept contact's 1 lead + 2 tasks + 1 product request + 1 message + 1 appointment
  //                  + 1 call number (call-1, attributed by contact_id).
  // not_terminal 3 = orphan lead (new) + orphan task (open) + orphan call number (its call has that open work).
  expect(r.skipped).toEqual({ contacts_with_open_work: 1, not_terminal: 3, kept_contact: 7 });
  const leaks = await leaksIn(h.deps.db, NEEDLES, NOT_SCANNED);
  expect(leaks.some((l) => l.startsWith("leads: Xanthippe"))).toBe(true);
  expect(leaks).toContain("calls: 4165550199");
  expect(leaks.some((l) => l.startsWith("contacts:"))).toBe(true);
});
test("open work linked only by call is still the contact's open work", async () => {
  // OWN harness. "Eli Ellery" saves details on call-1 (use_caller_id_as_phone: true, so call-1.contact_id is set).
  // A lead is inserted directly: { callId: call-1's id, contactId: null, kind: "construction", status: "new",
  //   details: "Eli Ellery wants a shed", updatedAt: START }.
  const r = await purgeExpiredPersonalData(h.deps, new Date(START.getTime() + 800 * DAY));
  expect(r.counts.contacts).toBe(0);
  expect(r.skipped).toEqual({ contacts_with_open_work: 1, not_terminal: 0, kept_contact: 2 }); // the lead + call-1's number
  expect((await h.deps.db.select().from(leads))[0]?.details).toBe("Eli Ellery wants a shed");
});
test("after the call period only call data is gone; records and call numbers stay", async () => {
  await seed(); await closeAllWork();
  const now = new Date(START.getTime() + 100 * DAY);
  await purgeExpiredPersonalData(h.deps, now);
  await purgeExpiredTranscripts(h.deps, now);
  const leaks = await leaksIn(h.deps.db, NEEDLES, NOT_SCANNED);
  for (const table of ["call_turns", "tool_invocations", "pending_actions"])
    expect(leaks.filter((l) => l.startsWith(`${table}:`))).toEqual([]);
  expect(leaks.filter((l) => l.startsWith("calls:")).sort()).toEqual(["calls: 4165550101", "calls: 4165550199"]);
  expect(leaks.some((l) => l.startsWith("leads:"))).toBe(true);
  expect(leaks.some((l) => l.startsWith("contacts:"))).toBe(true);
});
test("a second run changes nothing and counts zero", async () => {
  await seed(); await closeAllWork();
  const now = new Date(START.getTime() + 800 * DAY);
  await purgeExpiredPersonalData(h.deps, now);
  const again = await purgeExpiredPersonalData(h.deps, now);
  expect(Object.values(again.counts).every((n) => n === 0)).toBe(true);
});
test("a contact with a future appointment or a recent call from their number is kept", async () => {
  // OWN harness, no shared seed. All four contacts are saved at START with proposeAndConfirm("save_caller_details", …):
  //  A "Ana Archer" from +14165550101, use_caller_id_as_phone: true; an appointment row inserted directly
  //    (resource "estimator", 2032-06-01T15:00:00.000Z to 16:00:00.000Z, booked).
  //  B "Bea Bergamot" from +14165550202, use_caller_id_as_phone: true (ownership caller_id).
  //  C "Cy Calloway" from +14165550303, phone "+1 416 555 0404" (ownership stated).
  //  D "Dov Dormant" from +14165550505, phone "+1 416 555 0808" (ownership stated); nothing after.
  //  Also at START: otherCall("g-1", "+14165550808"), where the caller says "this is Gus Garnet" and saves nothing.
  //  Then clock.set(START + 790 days): otherCall("b-2", "+14165550202") and otherCall("c-2", "+14165550404"), no saves.
  const r = await purgeExpiredPersonalData(h.deps, new Date(START.getTime() + 800 * DAY));
  expect(r.counts.contacts).toBe(1); // only D. C is kept: activity counts its stated number (R2-W1-C2).
  const rows = await h.deps.db.select().from(contacts);
  expect(rows.filter((c) => c.deletedAt !== null).map((c) => c.id)).toEqual([dovId]);
  // Erasure attribution is unchanged: D's number is stated, so Gus's call g-1 is not D's and its turn is not erased
  // (only the transcript purge, not run here, would blank it).
  expect((await h.deps.db.select().from(callTurns)).some((t) => t.text?.includes("Gus Garnet"))).toBe(true);
});
test("the preview writes nothing and matches the purge on contacts, call data and skips", async () => {
  await seed();
  const now = new Date(START.getTime() + 800 * DAY);
  const before = await checksumAllTables(h.deps);
  const preview = await previewExpiredPersonalData(h.deps, now);
  expect(await checksumAllTables(h.deps)).toEqual(before);
  const done = await purgeExpiredPersonalData(h.deps, now);
  for (const key of ["contacts", "calls", "tool_invocations", "pending_actions"] as const)
    expect(done.counts[key]).toBe(preview.counts[key]);
  expect(done.skipped).toEqual(preview.skipped);
});
test("purge audit carries counts, skips and cutoffs only", async () => {
  await seed(); await closeAllWork();
  await purgeExpiredPersonalData(h.deps, new Date(START.getTime() + 800 * DAY));
  const [row] = await auditRows(h.deps.db, "personal_data_expired");
  expect(Object.keys(row?.data as object).sort()).toEqual(["call_cutoff", "counts", "record_cutoff", "skipped"]);
});
```

- [ ] **Step 2 [test author]: column coverage test and the no-automatic-purge test.**

```ts
// tests/integration/db/retention_coverage.test.ts
test("every text and JSON column is classified exactly once", async () => {
  const rows = await db.execute(sql`SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND data_type IN ('text', 'character varying', 'jsonb', 'json')`);
  const actual = rows.rows.map((r) => `${r.table_name}.${r.column_name}`).sort();
  const classified = [...PERSONAL_DATA_COLUMNS, ...NOT_PERSONAL_COLUMNS].sort();
  expect(classified).toEqual(actual);
  expect(new Set(classified).size).toBe(classified.length);
});
test("the personal list is the table in the plan", () => {
  expect(PERSONAL_DATA_COLUMNS).toContain("pending_actions.payload_hash");
  expect(PERSONAL_DATA_COLUMNS).toContain("calls.from_e164");
  expect(PERSONAL_DATA_COLUMNS).toHaveLength(30);
});
// tests/security/w1_purge_only_by_command.test.ts
test("only the retention:purge command imports the age purge", () => {
  // every .ts file under src/ whose text matches /services\/retention_age(\.js)?["']|\.\/retention_age(\.js)?["']/
  expect(importers).toEqual(["src/cli/retention_purge.ts"]);
});
```

- [ ] **Step 3 [test author]: spool purge tests** in `tests/unit/adapters/spool/file_spool_purge.test.ts`.
  - **Setup:** a temp directory; ids `00000000-0000-4000-8000-00000000000N`; three records:

    | id | Name | `recorded_at` | Imported |
    |---|---|---|---|
    | 1 | `"Old Imported Olga"` | `2029-09-01T12:00:00.000Z` | yes (in `replayed.json`) |
    | 2 | `"Old Pending Pavel"` | `2029-09-02T12:00:00.000Z` | no |
    | 3 | `"Recent Rita"` | `2030-01-06T12:00:00.000Z` | no |

    `CUTOFF = new Date("2029-10-09T15:00:00.000Z")`.
  - `removes only imported records older than the cutoff`: `purgeOlderThan(CUTOFF, { dry_run: false })` → `{ removed_replayed: 1, kept_unreplayed: 2, oldest_unreplayed_at: "2029-09-02T12:00:00.000Z", corrupt_kept: 0, skipped: false }`. `readPending()` returns ids 2 and 3. `leads.jsonl` does not contain `"Olga"` and does contain `"Pavel"`. `replayed.json` does not contain id 1. The file mode is `0o600`.
  - `a record never imported is kept however old`: only id 2, with `CUTOFF = new Date("2031-01-01T00:00:00.000Z")` → `removed_replayed: 0, kept_unreplayed: 1`, and the file is unchanged byte for byte.
  - `dry run counts and changes nothing`: the same counts as the first case with `dry_run: true`; the file bytes are unchanged.
  - `an unreadable line is always kept and counted`: append `not json`, set the file's mtime to `2029-09-03T00:00:00Z` → `corrupt_kept: 1`, and the line is still present.
  - `a missing spool is zero`: a fresh directory → `{ removed_replayed: 0, kept_unreplayed: 0, oldest_unreplayed_at: null, corrupt_kept: 0, skipped: false }`.

- [ ] **Step 4 [test author]: CLI test** in `tests/integration/cli/retention_purge_records.test.ts`. The seeding style follows `tests/integration/cli/retention_purge.test.ts`, which is not edited. Config is `retention: { transcript_days: 30, record_days: 365 }`, and the seed contains:
  - one old call at `START - 40 days` with `fromE164: "+14165550101"`, `summary: "old summary"`, and one `tool_invocations` row (`args: { reason: "call me" }`, `result: { status: "ok" }`, `status: "ok"`);
  - one lead with `contactId: null`, `status: "lost"`, `details: "old lead text"`, `updatedAt` at `START - 400 days`;
  - one lead with `contactId: null`, `status: "new"`, `details: "open lead text"`, `updatedAt` at `START - 400 days`.

  The context's `spool` is a `MemorySpool` extended with a `purgeOlderThan` that returns `{ removed_replayed: 0, kept_unreplayed: 1, oldest_unreplayed_at: "2029-09-02T12:00:00.000Z", corrupt_kept: 0, skipped: false }`. Assertions:
  - The dry run prints `/would blank 1 call records, 1 tool invocations, 0 pending actions/`, `/would remove 0 contacts and up to 0 call numbers, 1 leads/` (the old call is 40 days old, inside `record_days` 365), `/skipped: 0 inactive contacts with open work, 1 open or pending records, 0 records of kept contacts/` and `/kept 1 records never imported \(oldest 2029-09-02T12:00:00\.000Z, 127 days old\)/`. `checksumAllTables` is unchanged.
  - `--confirm` prints these lines (the existing transcript line is kept):
    - `/blanked \d+ transcript turns/`
    - `/call data before .* \(retention\.transcript_days 30 days\): calls 1, tool invocations 1, pending actions 0\./`
    - `/records inactive since .* \(retention\.record_days 365 days\): contacts 0, call numbers 0, leads 1, tasks 0, appointments 0, product requests 0, messages 0\./`
    - the same `skipped:` and `kept 1 records never imported` lines.

    `"open lead text"` is still stored.
  - No output line contains `old lead text`, `open lead text` or a run of 7 or more digits.
  - Without `spool` in the context, it prints `retention:purge: warning: no spool configured; spool files were not checked.`

  The 127 days run from `2029-09-02T12:00:00.000Z` to `START` (`2030-01-07T15:00:00.000Z`), floored to whole days.

- [ ] **Step 5 [test author]: rewrite the default expectation additively.** In `tests/unit/config/business.test.ts:59`, change only the expected object to `{ transcript_days: 90, audio_days: 30, record_days: 730 }`.

- [ ] **Step 6 [reviewer]: confirm failure**

Run: `pnpm exec vitest run tests/integration/services/retention_age.test.ts tests/integration/db/retention_coverage.test.ts tests/unit/adapters/spool/file_spool_purge.test.ts tests/integration/cli/retention_purge_records.test.ts tests/security/w1_purge_only_by_command.test.ts tests/unit/config/business.test.ts`
Expected: FAIL on missing modules (`retention_age.js`, `retention_coverage.js`), `purgeOlderThan is not a function`, and `record_days` missing from the parsed default. The import test fails because `importers` is `[]`, not `["src/cli/retention_purge.ts"]`.

- [ ] **Step 7 [implementer]: config key and coverage lists.** Add `retention.record_days: positiveInt.default(730)` with the comment `// Placeholder until Q-19 is answered.`. `retention_coverage.ts` lists exactly the table above (30 personal entries).

- [ ] **Step 8 [implementer]: `purgeExpiredPersonalData` and `previewExpiredPersonalData` in `src/services/retention_age.ts`.** The cutoffs are `call_cutoff = now - transcript_days` and `record_cutoff = now - record_days`. Steps run in this order; each rule's matching is fixed by the "kept" definitions above.
  1. **Contacts:** find inactive contacts with no open work among their rows, and call `deleteContactData(deps, id, "system")` for each. Count inactive contacts that have open work into `contacts_with_open_work`. "Inactive", "rows" and "open work" are as defined above; the recent-call test matches `from_e164` under any ownership.
  2. **Call data** (one transaction), for calls with `started_at < call_cutoff`:

     | Table | Set | Counted when |
     |---|---|---|
     | `calls` | `summary = null` | `summary` was not null |
     | `tool_invocations` | `args = {}`, `result = {"expired": true}` | `result` was not already that, or `{"deleted": true}` |
     | `pending_actions` | `payload = {}`, `payload_hash = '[expired]'`, `read_back = '[expired]'`, `result = null` | `read_back` was not `[expired]` or `[deleted]` |

     Transcript text stays with `purgeExpiredTranscripts`.
  3. **Records** (one transaction). Only rows past `record_cutoff` that are not open (a call number is open while its call has open work) and are not among a kept contact's rows:

     | Table | Past `record_cutoff` by | Set | Skip if already |
     |---|---|---|---|
     | `calls` | `started_at` | `from_e164 = null` (`call_numbers`) | null |
     | `leads` | `updated_at` | the five text columns to null | all five null |
     | `tasks` | `updated_at` | `title = 'Details removed (expired)'`, `body = null` | title `Details removed (expired)` or `Details removed (contact deleted)` |
     | `appointments` | `ends_at` | `purpose = null` | `purpose` null |
     | `product_requests` | `updated_at` | `terms = null` | `terms` null |
     | `outbound_messages` | `created_at` | `to_address = '[expired]'`, `body = '[expired]'`, `error = null` | body `[expired]` or `[deleted]` |

     Count each skipped old row once: `kept_contact` if it is among a kept contact's rows (call numbers included), otherwise `not_terminal`.
  4. **Audit:** `personal_data_expired`, actor `system`, data `{ counts, skipped, call_cutoff: ISO, record_cutoff: ISO }`.

  The preview runs the same selections as counts and writes nothing. Its contact, call-data and skip counts are exact. Its record counts are an upper bound, because the erase step clears some of those rows first; the CLI says "up to" for them.

- [ ] **Step 9 [implementer]: `FileLeadSpool.purgeOlderThan(cutoff, { dry_run })`.**
  - Serialize it like `compact`.
  - A schema-valid line is removed only when it is listed in the sidecar **and** `recorded_at < cutoff`. Every other line is kept: never-imported records are counted, with the oldest `recorded_at`, and unreadable lines are counted too.
  - Rewrite through the existing sequence: temp file, fsync, size-and-mtime re-check (`skipped: true` if the file changed), rename. Then drop the removed ids from `replayed.json`.
  - A dry run reads only.
  - Also add `payloadHash: DELETED` to the `pending_actions` update in `deleteContactData` (`src/services/retention.ts:160-167`).

- [ ] **Step 10 [implementer]: CLI.** `runRetentionPurge` keeps its two existing output lines unchanged and appends these (shown in the `--confirm` form):

```text
retention:purge: call data before <ISO> (retention.transcript_days <N> days): calls <c>, tool invocations <t>, pending actions <p>.
retention:purge: records inactive since <ISO> (retention.record_days <M> days): contacts <k>, call numbers <n>, leads <l>, tasks <t>, appointments <a>, product requests <r>, messages <m>.
retention:purge: skipped: <w> inactive contacts with open work, <o> open or pending records, <s> records of kept contacts.
retention:purge: spool: removed <x> imported records before <ISO>; kept <y> records never imported (oldest <ISO>, <d> days old) and <z> unreadable lines. Run pnpm spool:replay to import them.
```

  - **Dry-run forms:**
    - `would blank <c> call records, <t> tool invocations, <p> pending actions`;
    - `would remove <k> contacts and up to <n> call numbers, <l> leads, …`;
    - `spool: would remove <x> imported records …`.
  - **Spool line variants:** when `y` is 0, the spool line reads `kept 0 records never imported` with no parenthesis; `<d>` is whole days from the oldest record to `now`.
  - **Wiring:** `main()` passes `spool: new FileLeadSpool(process.env.SPOOL_DIR || DEFAULT_SPOOL_DIR)`.
  - **Usage text:** the usage line and the README tell the operator to run the dry run first.

- [ ] **Step 11 [reviewer]: run**

Run: `pnpm exec vitest run tests/integration/services tests/integration/cli tests/integration/db tests/unit/adapters tests/unit/config tests/security`
Expected: PASS, including the untouched `retention_full_scan.test.ts` and `retention_purge.test.ts`.

- [ ] **Step 12 [coordinator]: stage** `src/config/business.ts src/services/retention_coverage.ts src/services/retention_age.ts src/services/retention.ts src/adapters/spool/port.ts src/adapters/spool/file_spool.ts src/cli/retention_purge.ts tests/support/leaks.ts tests/integration/services/retention_age.test.ts tests/integration/db/retention_coverage.test.ts tests/unit/adapters/spool/file_spool_purge.test.ts tests/integration/cli/retention_purge_records.test.ts tests/security/w1_purge_only_by_command.test.ts tests/unit/config/business.test.ts`. Record the `business.test.ts` rewrite in the supersession block.

---

### Task 3 (C, O-6 part 2): spend caps per caller number and per day

Roles: test author `opus`, implementer `opus`, reviewer `opus`.

**Today:** there are per-call caps only.
- The caps are `limits.max_model_calls_per_call` (120) and `limits.max_tool_calls_per_call` (200) in `src/config/business.ts:169-171`.
- They are enforced in `src/receptionist/dialogue_loop.ts:26-29,205,221` and close the call through `closeForLimit` (`input_handlers.ts:149-173`).
- Calls start in `ReceptionistSession.greeting` (`src/receptionist/call_session.ts:174-196`), which calls `startCall` (`src/services/calls.ts:46`).

**New caps:** both count rows in the `calls` table over the 24 hours before this call started (a rolling window, in UTC, so no timezone is involved).
- `limits.max_calls_per_number_per_day` (default 20) applies only when the stored caller ID is not null.
- `limits.max_calls_per_day` (default 500) counts all calls.

This plan states no daily bound on model requests. Wave 2 adds reply-check requests, which are counted there (R2-W2-E1), so any such bound would stop being true. A token budget and a spend alarm stay out of scope.

**When a cap is hit:**
- After `startCall`, the greeting speaks the disclosure, the thanks line and the recording notice, with no open question.
- The call then enters the existing code-only fallback with a new intro line. No model request is made for the rest of the call.
- Emergency screening still runs; it already does in fallback mode (`input_handlers.ts:221-226`).
- An audit `spend_cap_reached` records `{ cap, calls_from_number, calls_total }`.
- **No task is raised at entry (W1-C3).** When the caller gives a name or a number, the existing `saveFallbackCapture` (`fallback_flow.ts:81-125`) raises the callback task, as it does for a model failure. That happens on completion or at `end()`, through `finish()` (`call_session.ts:124-131`). A capped call where nothing was said leaves only the audit row. A flood of spoofed numbers therefore creates no owner tasks unless each caller speaks.
- A database outage during the check enters spool mode, as today.
- The call is never silent.

**Collision:** wave 2 rewrites the dialogue loop and the keypad path, not the greeting or the fallback machine. This task adds one line to `lines.ts` and one optional parameter to `buildGreeting`.

**Files:**
- Modify: `src/config/business.ts:161-173`
- Create: `src/services/spend_caps.ts`
- Modify: `src/receptionist/greeting.ts`, `src/receptionist/lines.ts`, `src/receptionist/fallback_flow.ts`, `src/receptionist/call_session.ts:174-196`
- Test: `tests/unit/receptionist/w1_spend_caps.test.ts`, `tests/unit/config/w1_spend_cap_config.test.ts`, `tests/unit/config/business.test.ts:49-58` (additive rewrite)

**Interfaces:**
- Consumes: `startCall`, `recordDisclosure`, `FallbackConversation.start`, `saveFallbackCapture` (unchanged).
- Produces:
```ts
// src/services/spend_caps.ts
export const SPEND_CAP_WINDOW_MS = 86_400_000;
export type SpendCap = "per_number" | "per_day";
export interface SpendCapVerdict { over: SpendCap | null; calls_from_number: number; calls_total: number }
/** Counts calls with started_at in (started_at - window, started_at], excluding call_id. per_number wins when both are over. */
export function checkSpendCaps(deps: ServiceDeps, call: { call_id: string; from_e164: string | null; started_at: Date }): Promise<SpendCapVerdict>;
// src/receptionist/greeting.ts
export function buildGreeting(config: BusinessConfig, options?: { openQuestion?: boolean }): string[]; // default true
// src/receptionist/lines.ts
LINES.spend_cap_intro = "I can take a message so the team can call you back.";
// src/receptionist/fallback_flow.ts
export function enterSpendCapFallback(core: SessionCore, turn: TurnState, verdict: SpendCapVerdict & { over: SpendCap }): AsyncGenerator<OutputEvent>;
```

- [ ] **Step 1 [test author]: session tests** in `tests/unit/receptionist/w1_spend_caps.test.ts`.
  - **Harness:** `openSession`, `collect`, `said`, `auditOf` and `CALLER` (`+14165550101`) from `tests/unit/receptionist/support.ts`; `tasks` from the schema; `LINES`; `SentenceSplitter` from `src/domain/safety/index.js`.
  - **Clock:** fixed at `START` unless a test moves it.
  - **Helpers:**
    - `call(n, from?)` is `h.another({ provider_call_id: \`call-${n}\`, ...(from !== undefined ? { from_e164: from } : {}) })`; call 1 is `h.session`.
    - `capAudits()` returns the `spend_cap_reached` entries of `auditOf(h.db)`.
    - `callbacks(id)` returns the tasks with `kind === "callback"` and `callId === id`.
  - **Constants:**
    - `GREETING_CAPPED = ["You're speaking with an automated AI assistant.", "Thanks for calling.", "I can take a message so the team can call you back.", "Could I have your name, please?"]`;
    - `OPEN = "How can I help you today?"`;
    - `PER_NUMBER_2 = { limits: { max_calls_per_number_per_day: 2 } }`.

```ts
test("the third call from one number in a day is capped: code lines, no model, task from the capture", async () => {
  h = await openSession({ config: PER_NUMBER_2 });
  await collect(h.session.greet()); await collect(call(2).greet());
  const third = call(3);
  expect(said(await collect(third.greet()))).toEqual(GREETING_CAPPED);
  expect(said(await collect(third.handleInput({ kind: "speech", text: "Ana Lima" })))).toEqual([LINES.fallback_ask_use_caller_id]);
  expect(said(await collect(third.handleInput({ kind: "dtmf", digits: "1" })))).toContain(LINES.fallback_done);
  expect(h.scripted.requests).toHaveLength(0);
  expect(await capAudits()).toEqual([{ action: "spend_cap_reached", data: { cap: "per_number", calls_from_number: 2, calls_total: 2 } }]);
  const tasksFor = await callbacks(third.callId);
  expect(tasksFor).toHaveLength(1);
  expect(tasksFor[0]?.title).toBe("Callback requested (assistant fallback)");
  expect(tasksFor[0]?.body).toContain("(spend_cap)");
});
test("the first two calls greet normally", async () => {
  h = await openSession({ config: PER_NUMBER_2 });
  expect(said(await collect(h.session.greet())).at(-1)).toBe(OPEN);
  expect(said(await collect(call(2).greet())).at(-1)).toBe(OPEN);
  expect(await capAudits()).toEqual([]);
});
test("a call exactly 24 hours later is not capped", async () => {
  h = await openSession({ config: PER_NUMBER_2 });
  await collect(h.session.greet()); await collect(call(2).greet());
  h.services.clock.advance(86_400_000);
  expect(said(await collect(call(3).greet())).at(-1)).toBe(OPEN);
  expect(await capAudits()).toEqual([]);
});
test("the per-day cap applies to every number", async () => {
  h = await openSession({ config: { limits: { max_calls_per_day: 2 } } });
  await collect(h.session.greet()); await collect(call(2).greet());
  expect(said(await collect(call(3, "+14165550199").greet()))).toEqual(GREETING_CAPPED);
  expect(await capAudits()).toEqual([{ action: "spend_cap_reached", data: { cap: "per_day", calls_from_number: 0, calls_total: 2 } }]);
});
test("withheld caller IDs are not grouped by the per-number cap", async () => {
  h = await openSession({ config: PER_NUMBER_2, from: null });
  await collect(h.session.greet()); await collect(call(2).greet());
  expect(said(await collect(call(3).greet())).at(-1)).toBe(OPEN);
  expect(await capAudits()).toEqual([]);
});
test("capped calls where nothing is said raise no callback task", async () => {
  h = await openSession({ config: PER_NUMBER_2 });
  await collect(h.session.greet()); await collect(call(2).greet());
  const third = call(3); const fourth = call(4);
  await collect(third.greet()); await third.end("caller_hangup");
  await collect(fourth.greet()); await fourth.end("caller_hangup");
  expect(await callbacks(third.callId)).toEqual([]);
  expect(await callbacks(fourth.callId)).toEqual([]);
  expect((await capAudits()).map((a) => a.data)).toEqual([
    { cap: "per_number", calls_from_number: 2, calls_total: 2 },
    { cap: "per_number", calls_from_number: 3, calls_total: 3 }]);
  expect(h.scripted.requests).toHaveLength(0);
});
test("a capped caller who gives only a name and hangs up gets one callback task", async () => {
  h = await openSession({ config: PER_NUMBER_2 });
  await collect(h.session.greet()); await collect(call(2).greet());
  const third = call(3);
  await collect(third.greet());
  await collect(third.handleInput({ kind: "speech", text: "Ana Lima" }));
  await third.end("caller_hangup");
  const tasksFor = await callbacks(third.callId);
  expect(tasksFor).toHaveLength(1);
  expect(tasksFor[0]?.body).toContain("(spend_cap)");
});
test("an emergency on a capped call still gets the script and an urgent task", async () => {
  h = await openSession({ config: PER_NUMBER_2 });
  await collect(h.session.greet()); await collect(call(2).greet());
  const third = call(3);
  await collect(third.greet());
  const spoken = said(await collect(third.handleInput({ kind: "speech", text: "there's a fire in the kitchen" })));
  const splitter = new SentenceSplitter();
  const script = [...splitter.push(h.config.emergency.script_text), ...splitter.flush()];
  expect(spoken.slice(0, script.length)).toEqual(script);
  const urgent = (await h.db.select().from(tasks)).filter((t) => t.kind === "urgent" && t.callId === third.callId);
  expect(urgent).toHaveLength(1);
  expect(h.scripted.requests).toHaveLength(0);
});
```
  `"there's a fire in the kitchen"` matches the lexicon phrases `there's a fire` and `fire in the` (`references/emergency_lexicon.yaml`).

- [ ] **Step 2 [test author]: config tests** in `tests/unit/config/w1_spend_cap_config.test.ts`:
  - the defaults are `max_calls_per_number_per_day` 20 and `max_calls_per_day` 500;
  - both can be lowered to 1;
  - `test.each([0, -1, 1.5, "10"])` rejects each value for both keys.

  Additively rewrite `tests/unit/config/business.test.ts:49-58` to include `max_calls_per_number_per_day: 20, max_calls_per_day: 500` in the expected `limits` object.

- [ ] **Step 3 [reviewer]: confirm failure**

Run: `pnpm exec vitest run tests/unit/receptionist/w1_spend_caps.test.ts tests/unit/config`
Expected: FAIL. Capped greetings end with "How can I help you today?", `spend_cap_reached` audits are absent, and `max_calls_per_number_per_day` is undefined. "The first two calls greet normally", "a call exactly 24 hours later" and "withheld caller IDs" pass already. The existing config tests pass, except the rewritten `business.test.ts` default test.

- [ ] **Step 4 [implementer]: config keys.** Add `max_calls_per_number_per_day: positiveInt.default(20)` and `max_calls_per_day: positiveInt.default(500)` to `limits`, each with a one-line comment citing T-10.

- [ ] **Step 5 [implementer]: `checkSpendCaps` in `src/services/spend_caps.ts`.**
  - The window is `(started_at - SPEND_CAP_WINDOW_MS, started_at]`, with a strict lower bound.
  - `over` is `"per_number"` when `from_e164 !== null && calls_from_number >= max_calls_per_number_per_day`.
  - Otherwise it is `"per_day"` when `calls_total >= max_calls_per_day`.
  - Otherwise it is `null`.

- [ ] **Step 6 [implementer]: greeting and fallback entry.** In `greeting()`, after `startCall` and `setCallerId`, call `checkSpendCaps`. When `over !== null`:
  1. Speak `buildGreeting(config, { openQuestion: false })`, set `disclosureSpoken`, and call `recordDisclosure`.
  2. Then `yield* enterSpendCapFallback(...)`. It sets `core.mode = "fallback"` and `core.llmFailureKind = "spend_cap"`, audits `spend_cap_reached`, and speaks `core.fallback.start(LINES.spend_cap_intro)`. It creates no task.

  Keep `call_session.ts` under 400 lines.

- [ ] **Step 7 [reviewer]: run**

Run: `pnpm exec vitest run tests/unit/receptionist tests/unit/config tests/integration/http tests/e2e`, then `pnpm sim:all`
Expected: PASS, and `49 passed, 0 failed`. At planning time, no existing test created more than 12 calls from one number. If one fails on a cap, stop and report it; do not edit it.

- [ ] **Step 8 [coordinator]: stage** `src/config/business.ts src/services/spend_caps.ts src/receptionist/greeting.ts src/receptionist/lines.ts src/receptionist/fallback_flow.ts src/receptionist/call_session.ts tests/unit/receptionist/w1_spend_caps.test.ts tests/unit/config/w1_spend_cap_config.test.ts tests/unit/config/business.test.ts`. Record the second `business.test.ts` rewrite in the supersession block.

---

### Task 4 (E, O-8): close test gaps N06 and N11

Roles: test author `opus`, reviewer `opus`. There is no implementer: both gaps are missing tests over correct code, so "failing first" is shown by running each new test against the round-2 mutant in a scratch clone.

**N06** (verdict, section 6): the mutant is `this.callerId = params.from_e164 ?? null;` in `src/receptionist/session_core.ts:99`.
- With a working database, the stored call row replaces the value at greeting (`call_session.ts:183`).
- So the effect lives where the database is down from the start: the spool record (`finalize.ts:168`) and the fallback machine's "number you're calling from" question.
- `has_caller_id` in the prompt (`dialogue_loop.ts:90`) is read only after the greeting has replaced the value, so that part of the mutant is equivalent. Record it as such.

**N11:** the mutant is `ATTRIBUTION_WINDOW_TOKENS = 30` in `spoken_claims_guard.ts:62`. The new test pins today's behaviour at the window edge. It lives outside the guard's own test files, which stay untouched (K-11).

**Files:**
- Test: `tests/unit/receptionist/w1_caller_id_spool.test.ts`, `tests/regression/w1_attribution_window.test.ts`

- [ ] **Step 1 [test author]: N06 test** (values observed on `main` at planning time):

```ts
test.each(["anonymous", "+1 416 555 0101"])("database down from the start: raw caller ID %s is never used", async (from) => {
  const h = await openSession({ from });
  h.outage.goDown();
  await collect(h.session.greet());
  expect(said(await collect(h.session.handleInput({ kind: "speech", text: "Ana Lima" })))).toEqual([LINES.fallback_ask_number]);
  await h.session.end("caller_hangup");
  expect(h.spool.records[0]?.call.from_e164).toBeNull();
  expect(h.spool.records[0]?.captured).toEqual({ name: "Ana Lima" });
  await h.close();
});
test("control: a valid caller ID is offered and spooled", async () => {
  const h = await openSession({ from: "+14165550101" });
  h.outage.goDown();
  await collect(h.session.greet());
  expect(said(await collect(h.session.handleInput({ kind: "speech", text: "Ana Lima" })))).toEqual([LINES.fallback_ask_use_caller_id]);
  await h.session.end("caller_hangup");
  expect(h.spool.records[0]?.call.from_e164).toBe("+14165550101");
  await h.close();
});
```

- [ ] **Step 2 [test author]: N11 test** (values probed on `main`):

```ts
const ledger = () => { const l = new FactLedger(); l.addFromCallerText("I can pay $900 for it"); return l; };
test("three filler words between attribution and the caller's figure are allowed", () => {
  expect(guardSpokenClaims("You said about roughly maybe $900.", ledger())).toEqual({ ok: true });
  expect(guardSpokenClaims("You offered about $900.", ledger())).toEqual({ ok: true });
});
test("a fourth filler word puts the figure outside the attribution window", () => {
  expect(guardSpokenClaims("You said about roughly maybe only $900.", ledger())).toEqual({
    ok: false, violations: [{ kind: "unattributed_caller_amount", raw: "$900", amount_cents: 90_000 }] });
  expect(guardSpokenClaims("You offered about roughly maybe just $900.", ledger()).ok).toBe(false);
});
```

- [ ] **Step 3 [reviewer]: tests pass on the real code**

Run: `pnpm exec vitest run tests/unit/receptionist/w1_caller_id_spool.test.ts tests/regression/w1_attribution_window.test.ts`
Expected: PASS (3 + 2 tests).

- [ ] **Step 4 [reviewer]: each test fails against its mutant, in a scratch clone only**

```bash
S="$SCRATCH/w1-mutants"; git clone --quiet /Users/bobbymeher/Documents/gandalf "$S" && cd "$S" && git switch k1/kernel && pnpm install --frozen-lockfile --offline
cp /Users/bobbymeher/Documents/gandalf/tests/unit/receptionist/w1_caller_id_spool.test.ts tests/unit/receptionist/
cp /Users/bobbymeher/Documents/gandalf/tests/regression/w1_attribution_window.test.ts tests/regression/
sed -i '' 's/this.callerId = callerIdOrNull(params.from_e164);/this.callerId = params.from_e164 ?? null;/' src/receptionist/session_core.ts
pnpm exec vitest run tests/unit/receptionist/w1_caller_id_spool.test.ts; git checkout -- src
sed -i '' 's/export const ATTRIBUTION_WINDOW_TOKENS = 3;/export const ATTRIBUTION_WINDOW_TOKENS = 30;/' src/domain/safety/spoken_claims_guard.ts
pnpm exec vitest run tests/regression/w1_attribution_window.test.ts; git checkout -- src
```
Expected:
- First run: FAIL, 2 of 3. `from_e164` is the raw value, and the caller-ID question is asked.
- Second run: FAIL on the 4-word test.

Record both outputs in the session log. The main checkout is never mutated.

- [ ] **Step 5 [coordinator]: stage** `tests/unit/receptionist/w1_caller_id_spool.test.ts tests/regression/w1_attribution_window.test.ts`.

---

### Task 5 (F): two-connection booking race on real PostgreSQL

Roles: test author `opus`, implementer of the harness and runner `opus`, reviewer `opus`; three actors.

**Today:** the only race test is `tests/integration/services/booking.test.ts:143-161`: two promises on one PGlite connection, so it never exercises two sessions. `tests/support/db.ts` refuses real Postgres on purpose. This task adds a separate runner; `pnpm check` never runs these files.

**Server requirement:** PostgreSQL 15 or later. Version 15 gives schema `public` to the database owner and drops the default `CREATE` for `PUBLIC`, which the role model in Task 6 relies on. `btree_gist` is a trusted extension there, so the owner role can create it. The runner reports BLOCKED on an older server.

**Collision:** wave 3 changes `bookAppointment`'s input (appointment type, `draft`/`act`). Test F2 calls it and will be rewritten in wave 3's failing-proof step. F1 races at the database level and survives wave 3 unchanged.

**Files:**
- Create: `vitest.pg.config.ts` (`include: ["tests/postgres/**/*.pgtest.ts"]`, `maxWorkers: 1`, timeouts as in `vitest.config.ts`)
- Create: `src/cli/run_pg_tests.ts`; modify `package.json` (`"test:pg": "tsx src/cli/run_pg_tests.ts"`)
- Create: `tests/postgres/support.ts`
- Test: `tests/postgres/booking_race.pgtest.ts`, `tests/integration/cli/run_pg_tests.test.ts`

**Interfaces:**
- Produces:
```ts
// src/cli/run_pg_tests.ts
export const BLOCKED_EXIT = 3;
export const MIN_SERVER_VERSION_NUM = 150000;
export function pgVersionProblem(server_version_num: number): string | undefined;
/** Never prints the URL. Exit 3 = BLOCKED, otherwise vitest's exit code. */
export function runPgTests(env: Readonly<Record<string, string | undefined>>, io: { stdout(t: string): void; stderr(t: string): void },
  spawnVitest?: () => Promise<number>): Promise<number>;
// tests/postgres/support.ts
export interface ScratchPg {
  readonly database: string; readonly owner_role: string; readonly runtime_role: string;
  connect(as: "owner" | "runtime", max?: number): { db: Database; close(): Promise<void> };
  client(as: "owner" | "runtime"): Promise<pg.Client>; // one connected session with the same role option; the caller ends it
  admin(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>; // on the scratch database, as the admin login
  drop(): Promise<void>;
}
/** Creates NOLOGIN roles w1_owner_<hex>, w1_runtime_<hex> and database w1_<hex> OWNER the owner role; migrates as the owner. */
export function createScratchPg(adminUrl: string): Promise<ScratchPg>;
export function pgServiceDeps(db: Database, rawConfig: unknown): ServiceDeps; // ManualClock(START), SequentialIdGenerator
export function errorCode(e: unknown): string | undefined; // `code` on the error or on its `cause` (drizzle wraps driver errors)
export function sqlState(conn: { db: Database }, statement: string): Promise<string>; // SQLSTATE of the error, or "ok"
```
  `connect` builds `new pg.Pool({ connectionString: <admin URL with the scratch database>, max, options: "-c role=<role>" })`, wrapped with `drizzle(pool, { schema })`. `drop()` terminates the backends, then drops the database and both roles.

- [ ] **Step 1 [test author]: runner test** `tests/integration/cli/run_pg_tests.test.ts`:
  - `{}` → exit `3`; stdout `"test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given.\n"`; `spawnVitest` not called.
  - `{ PG_TEST_ADMIN_URL: "postgres://w1:unused@127.0.0.1:1/postgres" }` → exit `3`; stdout starts with `"test:pg BLOCKED: no PostgreSQL server reachable at PG_TEST_ADMIN_URL ("` and contains neither `127.0.0.1` nor `unused`.
  - `pgVersionProblem(140011)` is `"PostgreSQL 15 or later is required; the server is 14."`; `pgVersionProblem(150000)` and `pgVersionProblem(170002)` are `undefined`.

- [ ] **Step 2 [test author]: race tests** in `tests/postgres/booking_race.pgtest.ts` (`const ADMIN = process.env.PG_TEST_ADMIN_URL as string`; one scratch database per file):

```ts
test("F1: two connections insert overlapping booked appointments: the second waits, then fails 23P01", async () => {
  // contact row inserted as owner; a = connect("owner"), b = connect("owner") (separate pools, max 1)
  // a: BEGIN; INSERT appointment "estimator" 2030-01-08T15:00:00Z..16:00:00Z booked
  // b: BEGIN; bInsert = INSERT appointment "estimator" 2030-01-08T15:30:00Z..16:30:00Z booked (promise, not awaited)
  // poll admin("select count(*)::int as n from pg_stat_activity where datname = $1 and wait_event_type = 'Lock'", [database])
  //   until rows[0].n === 1, at most 5 s, else fail with "second insert never waited"
  // a: COMMIT
  expect(errorCode(await bInsert.catch((e: unknown) => e))).toBe("23P01");
  // b: ROLLBACK; select count(*) from appointments where status = 'booked' -> 1
});
test("F2: bookAppointment on two connections races for one slot: exactly one wins, five times", async () => {
  // depsA = pgServiceDeps(connect("owner").db, SCHEDULING_CONFIG), depsB likewise (separate pools)
  // two callers set up as booking.test.ts:36-56 (startCall + saveConfirmedCallerDetails) on depsA
  for (const slot of ["15:00", "16:00", "17:00", "18:00", "19:00"].map((t) => new Date(`2030-01-08T${t}:00.000Z`))) {
    const results = await Promise.all([
      bookAppointment(depsA, { call_id: a.call_id, contact_id: a.contact_id, starts_at: slot, purpose: "x" }),
      bookAppointment(depsB, { call_id: b.call_id, contact_id: b.contact_id, starts_at: slot, purpose: "y" })]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, error: { code: "slot_taken" } });
  }
  // select count(*) from appointments where status = 'booked' -> 5
});
```

- [ ] **Step 3 [reviewer]: confirm the runner test fails**

Run: `pnpm exec vitest run tests/integration/cli/run_pg_tests.test.ts`
Expected: FAIL: cannot find module `src/cli/run_pg_tests.js`.

- [ ] **Step 4 [implementer]: `runPgTests`, `pgVersionProblem`, `vitest.pg.config.ts`, `tests/postgres/support.ts`, and the `test:pg` script.**
  - The runner checks `PG_TEST_ADMIN_URL`, then connects once with `pg.Client({ connectionString, connectionTimeoutMillis: 5000 })` and runs `select current_setting('server_version_num')`.
  - On a connection failure it prints the BLOCKED line, with only the error's `code` (or `"connection failed"`) in the parentheses.
  - On a version problem it prints `test:pg BLOCKED: <problem>` and exits 3.
  - Otherwise it prints `test:pg: PostgreSQL <major> reachable; running tests/postgres` and runs `pnpm exec vitest run --config vitest.pg.config.ts` with the environment inherited.

- [ ] **Step 5 [reviewer]: check for a server and record the result**

```bash
command -v psql || echo "psql: not installed"
command -v pg_isready && pg_isready || echo "pg_isready: not installed or no server"
command -v docker && (docker info --format '{{.ServerVersion}}' 2>&1 | head -1)
echo "PG_TEST_ADMIN_URL set: ${PG_TEST_ADMIN_URL:+yes}"
pnpm test:pg; echo "exit=$?"
```
Expected results:
- **With a PostgreSQL 15+ server Bobby provides:** `exit=0`; F1 and F2 PASS.
- **On this machine:** the BLOCKED line and `exit=3`. Observed at planning time: `psql` and `pg_isready` not installed; Docker CLI present but the daemon not running; no URL.

Record the full output in the session log, and in `docs/limitations.md` (Task 7) as **BLOCKED**. Starting Docker or installing PostgreSQL is Bobby's call (install, network).

- [ ] **Step 6 [reviewer]: the gate does not pick these files up**

Run: `pnpm check`
Expected: exit 0; the vitest summary lists no file under `tests/postgres/`.

- [ ] **Step 7 [coordinator]: stage** `vitest.pg.config.ts src/cli/run_pg_tests.ts package.json tests/postgres/support.ts tests/postgres/booking_race.pgtest.ts tests/integration/cli/run_pg_tests.test.ts`.

---

### Task 6 (D, O-6 part 3): non-owner runtime role for the append-only audit trail

Roles: test author `opus`, implementer `opus`, reviewer `opus`; three actors.

**Today:** migration 0003 states the rule only in a comment and in table comments.

**Beyond the design's word "documented" (W1-B1; coordinator to record as a decision):** this task also writes code: a `DATABASE_MIGRATE=off` switch, a grant builder and a `db:grant-runtime` command. The reasons:
- Every command opens the database through `openDatabase` (`src/cli/open_database.ts:13-27`), which always runs migrations. A runtime role without `CREATE` therefore cannot start `pnpm brain` at all, so documentation alone would describe a setup that does not run.
- Hand-typed grants on a security boundary are the kind of step that silently goes wrong. The grant builder makes them testable and repeatable.

**Grants.** The runtime role only reads, inserts and updates; no service deletes a row (checked with `grep -rn "\.delete(" src/services` at planning time). These statements are copy fixed by this plan:

```sql
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO "<runtime>";
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO "<runtime>";
REVOKE UPDATE ON TABLE "audit_events", "negotiation_events" FROM "<runtime>";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "<runtime>";
ALTER DEFAULT PRIVILEGES FOR ROLE "<owner>" IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO "<runtime>";
ALTER DEFAULT PRIVILEGES FOR ROLE "<owner>" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "<runtime>";
```
  Re-run them after every migration; a new append-only table would otherwise get `UPDATE` by default. PostgreSQL 15 or later is required:
  - on 13 and 14, `public` belongs to the bootstrap superuser, so the first statement, run as the owner, silently revokes nothing;
  - on 15 and later, a role that owns the database owns `public`.

  `checkRuntimeRole` checks both conditions, plus the version.

  `create_on_public` is **not** checked before the grants are applied, because statement 1 is what fixes it (R2-W1-C1). Otherwise a database whose `public` still grants `CREATE` to `PUBLIC` (an old template, `pg_upgrade`, an old dump) would be refused for ever. It is checked after the statements run, inside the same transaction.

**Files:**
- Create: `src/db/runtime_role.ts`, `src/cli/db_grant_runtime.ts`; modify `package.json` (`"db:grant-runtime": "tsx src/cli/db_grant_runtime.ts"`)
- Modify: `src/cli/open_database.ts`, `src/db/migrate_cli.ts`
- Create: `docs/database_roles.md`
- Test: `tests/unit/db/runtime_role.test.ts`, `tests/integration/cli/open_database_migrate.test.ts`, `tests/postgres/runtime_role.pgtest.ts`

**Interfaces:**
- Consumes: `createScratchPg`, `pgServiceDeps`, `sqlState`, `MIN_SERVER_VERSION_NUM` (Task 5).
- Produces:
```ts
// src/db/runtime_role.ts
export const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
export function runtimeRoleStatements(roles: { runtime_role: string; owner_role: string }): string[]; // the seven statements above; throws on a name not matching ROLE_NAME or runtime === owner
export type RoleProblem =
  | "server_older_than_15" | "superuser" | "createrole" | "createdb" | "bypassrls" | "member_of_privileged"
  | "member_of_owner" | "owns_tables" | "create_on_public" | "owns_database_or_schema" | "not_found";
/** Problems in the order of the union above; [] when the role is safe. */
export function checkRuntimeRole(query: (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>, roles: { runtime_role: string; owner_role: string }): Promise<RoleProblem[]>;
/** Problems the statements themselves fix, so they are ignored before applying: ["create_on_public"]. */
export const FIXED_BY_GRANTS: readonly RoleProblem[];
export type GrantOutcome = { ok: true; statements: 7 } | { ok: false; stage: "before" | "after"; problems: RoleProblem[] };
/** BEGIN; check (minus FIXED_BY_GRANTS) -> ROLLBACK + stage "before"; apply; full check -> ROLLBACK + stage "after"; else COMMIT. */
export function applyRuntimeGrants(client: { query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> },
  roles: { runtime_role: string; owner_role: string }): Promise<GrantOutcome>;
// src/cli/open_database.ts
export function openDatabase(env?: Readonly<Record<string, string | undefined>>, options?: { migrate?: "env" | "always" }): Promise<DatabaseHandle>;
// DATABASE_MIGRATE: unset | "auto" -> migrate; "off" -> skip (unless options.migrate === "always"); anything else -> EnvError naming DATABASE_MIGRATE
```
  `pnpm db:grant-runtime --runtime <role> --owner <role>` connects with `DATABASE_URL` (as the owner, one `pg.Client`) and calls `applyRuntimeGrants`:
  1. It checks first, ignoring `create_on_public`. On any problem it refuses with exit 1 and prints `db:grant-runtime: refused before applying: <problems, comma-separated>`.
  2. Otherwise it applies the seven statements in the same transaction, runs the full `checkRuntimeRole` again inside it, and rolls back on any problem. Then it exits 1 with `db:grant-runtime: rolled back; still unsafe after the grants: <problems>`.
  3. On success it prints `db:grant-runtime: 7 statements applied for <runtime>`.

  It never prints the URL and never creates a role or a password.

- [ ] **Step 1 [test author]: unit and PGlite tests.**
  - `tests/unit/db/runtime_role.test.ts`: `runtimeRoleStatements({ runtime_role: "nick_runtime", owner_role: "nick_owner" })` equals the seven statements above with those names. It throws for `"Nick"`, `"a;drop"`, `""`, a 64-character name, and equal names.
  - `tests/integration/cli/open_database_migrate.test.ts` (temp `PGLITE_DATA_DIR`). The probe query is `select count(*)::int as n from information_schema.tables where table_schema = 'public'`:
    - with `DATABASE_MIGRATE: "off"`, it returns `0`;
    - with the variable unset, more than `0`;
    - with `"off"` and `{ migrate: "always" }`, more than `0`;
    - with `"sometimes"`, the call rejects with an `EnvError` whose `problems` mention `DATABASE_MIGRATE` and not `sometimes`.

- [ ] **Step 2 [test author]: real-PostgreSQL tests** in `tests/postgres/runtime_role.pgtest.ts`.
  - **Setup:** after `createScratchPg`, the owner applies the grants with `runtimeRoleStatements`. "As runtime" means `connect("runtime")`.
  - **Seed rows:** before the refusals, the runtime role inserts one row into each append-only table (a product row first, for `negotiation_events.product_id`). Without rows, the owner's `UPDATE` would never reach the row trigger.
  - Each refusal asserts the SQLSTATE.

```ts
test("the runtime role inserts and reads the audit trail", async () => {
  expect(await sqlState(runtime, "INSERT INTO audit_events (actor_type, action) VALUES ('system', 'w1_probe')")).toBe("ok");
  // select count(*) from audit_events where action = 'w1_probe' -> 1, as runtime
});
test("the runtime role cannot change the audit trail", async () => {
  const update = { audit_events: "UPDATE audit_events SET action = 'x'", negotiation_events: "UPDATE negotiation_events SET quantity = 1" };
  for (const table of ["audit_events", "negotiation_events"] as const)
    for (const stmt of [update[table], `DELETE FROM ${table}`, `TRUNCATE ${table}`,
                        `ALTER TABLE ${table} DISABLE TRIGGER ALL`, `DROP TRIGGER ${table}_append_only ON ${table}`])
      expect(await sqlState(runtime, stmt)).toBe("42501");
});
test("control: as the owner the trigger itself refuses an update", async () => {
  expect(await sqlState(owner, "UPDATE audit_events SET action = 'x'")).toBe("23001"); // restrict_violation, 0001_constraints_and_triggers.sql:18-20
  expect(await sqlState(owner, "UPDATE negotiation_events SET quantity = 1")).toBe("23001");
});
test("the runtime role cannot create tables", async () => {
  expect(await sqlState(runtime, "CREATE TABLE w1_x (id int)")).toBe("42501");
});
test("the application path works as the runtime role", async () => {
  // deps = pgServiceDeps(runtime.db, SCHEDULING_CONFIG): startCall, saveConfirmedCallerDetails, bookAppointment -> ok
  // purgeExpiredPersonalData(deps, new Date(START.getTime() + 800 * 86_400_000)) resolves
});
test("a safe runtime role has no problems", async () => {
  expect(await checkRuntimeRole(q, roles)).toEqual([]);
});
test("refuses a privileged or owner-member runtime role", async () => {
  await scratch.admin(`ALTER ROLE ${roles.runtime_role} CREATEROLE`);
  expect(await checkRuntimeRole(q, roles)).toEqual(["createrole"]);
  await scratch.admin(`ALTER ROLE ${roles.runtime_role} NOCREATEROLE`);
  await scratch.admin(`GRANT ${roles.owner_role} TO ${roles.runtime_role}`);
  expect(await checkRuntimeRole(q, roles)).toEqual(["member_of_owner", "create_on_public", "owns_database_or_schema"]);
  await scratch.admin(`REVOKE ${roles.owner_role} FROM ${roles.runtime_role}`);
});
test("refuses a runtime role that can create in public or owns the database", async () => {
  await scratch.admin(`GRANT CREATE ON SCHEMA public TO ${roles.runtime_role}`);
  expect(await checkRuntimeRole(q, roles)).toEqual(["create_on_public"]);
  await scratch.admin(`REVOKE CREATE ON SCHEMA public FROM ${roles.runtime_role}`);
  await scratch.admin(`ALTER DATABASE ${scratch.database} OWNER TO ${roles.runtime_role}`);
  expect(await checkRuntimeRole(q, roles)).toEqual(["create_on_public", "owns_database_or_schema"]);
  await scratch.admin(`ALTER DATABASE ${scratch.database} OWNER TO ${roles.owner_role}`);
});
test("refuses a runtime role that is a member of a privileged role", async () => {
  const priv = `w1_priv_${hex}`; // created and dropped by this test (NOLOGIN)
  await scratch.admin(`CREATE ROLE ${priv} NOLOGIN CREATEROLE`);
  await scratch.admin(`GRANT ${priv} TO ${roles.runtime_role}`);
  expect(await checkRuntimeRole(q, roles)).toEqual(["member_of_privileged"]);
  await scratch.admin(`REVOKE ${priv} FROM ${roles.runtime_role}`); await scratch.admin(`DROP ROLE ${priv}`);
  await scratch.admin(`GRANT pg_read_server_files TO ${roles.runtime_role}`);
  expect(await checkRuntimeRole(q, roles)).toEqual(["member_of_privileged"]);
  await scratch.admin(`REVOKE pg_read_server_files FROM ${roles.runtime_role}`);
  expect(await checkRuntimeRole(q, roles)).toEqual([]);
});
test("the grant command fixes CREATE granted to PUBLIC on public", async () => {
  await scratch.admin("GRANT CREATE ON SCHEMA public TO PUBLIC");
  expect(await checkRuntimeRole(q, roles)).toEqual(["create_on_public"]);
  const c = await scratch.client("owner");
  expect(await applyRuntimeGrants(c, roles)).toEqual({ ok: true, statements: 7 });
  await c.end();
  expect(await checkRuntimeRole(q, roles)).toEqual([]);
});
test("the grant command refuses before applying, and rolls back a problem left after applying", async () => {
  const c = await scratch.client("owner");
  await scratch.admin(`ALTER ROLE ${roles.runtime_role} CREATEROLE`);
  expect(await applyRuntimeGrants(c, roles)).toEqual({ ok: false, stage: "before", problems: ["createrole"] });
  await scratch.admin(`ALTER ROLE ${roles.runtime_role} NOCREATEROLE`);
  // A role holding CREATE on public directly; statement 1 revokes only PUBLIC's grant, so the problem survives.
  const extra = `w1_extra_${hex}`;
  await scratch.admin(`CREATE ROLE ${extra} NOLOGIN`);
  await scratch.admin(`GRANT CREATE ON SCHEMA public TO ${extra}`);
  await scratch.admin(`GRANT ${extra} TO ${roles.runtime_role}`);
  await scratch.admin(`REVOKE INSERT ON audit_events FROM ${roles.runtime_role}`); // marker for the rollback
  expect(await applyRuntimeGrants(c, roles)).toEqual({ ok: false, stage: "after", problems: ["create_on_public"] });
  expect((await scratch.admin(`select has_table_privilege('${roles.runtime_role}', 'audit_events', 'INSERT') as p`))[0]?.p).toBe(false);
  await c.end();
  // cleanup: revoke the membership, revoke CREATE from extra, drop extra, re-apply runtimeRoleStatements as owner
});
test("applying the grants twice is harmless", async () => {
  // apply runtimeRoleStatements a second time as owner: no error; "cannot change the audit trail" assertions still hold
});
```
  `q` runs a query as the admin login on the scratch database. `hex` is the scratch suffix. Every role a test creates is `NOLOGIN` and is dropped by that test. Membership in the owner role brings the owner's database ownership along, and through it `CREATE` on `public` (PostgreSQL 15 `pg_database_owner`). That is why the second `checkRuntimeRole` expectation lists three problems. If a server reports otherwise, the reviewer records the actual list and stops; nobody edits the expectation to match.

- [ ] **Step 3 [reviewer]: confirm failure**

Run: `pnpm exec vitest run tests/unit/db/runtime_role.test.ts tests/integration/cli/open_database_migrate.test.ts`
Expected: FAIL. The module `runtime_role.js` is missing, and with `DATABASE_MIGRATE: "off"` the table count is not 0. "Unset → more than 0" passes already.

- [ ] **Step 4 [implementer]: `runtime_role.ts`, `db_grant_runtime.ts`, the `openDatabase` option, and `migrate_cli.ts` passing `{ migrate: "always" }`.** `checkRuntimeRole` reads:
  - `current_setting('server_version_num')`, compared with `MIN_SERVER_VERSION_NUM`;
  - `pg_roles` (`rolsuper`, `rolcreaterole`, `rolcreatedb`, `rolbypassrls`);
  - `member_of_privileged` (R2-W1-C4): true when `pg_has_role(runtime, r.oid, 'MEMBER')` holds for any `pg_roles` row `r`, other than the runtime role itself, that either:
    - has `rolsuper` or `rolcreaterole`; or
    - is one of `pg_execute_server_program`, `pg_write_server_files` or `pg_read_server_files`;
  - `pg_has_role(runtime, owner, 'MEMBER')`;
  - `pg_tables` where `tableowner = runtime` in schema `public`;
  - `has_schema_privilege(runtime, 'public', 'CREATE')`;
  - ownership: `pg_database.datdba` of `current_database()` equals the runtime role's oid, or `pg_has_role(runtime, (select nspowner from pg_namespace where nspname = 'public'), 'MEMBER')`.

  A role that does not exist returns `["not_found"]`.

- [ ] **Step 5 [implementer]: `docs/database_roles.md`.** Sections:
  - **Why:** migration 0003, T-14, M-4.
  - **Requirement:** **PostgreSQL 15 or later**, and why.
  - **The two roles.**
  - **What Bobby runs himself:** `CREATE ROLE nick_owner LOGIN;`, `CREATE ROLE nick_runtime LOGIN;`, `\password` for each, `CREATE DATABASE … OWNER nick_owner;`.
  - **Using the owner:** `DATABASE_URL` as the owner for `pnpm db:migrate` and `pnpm db:grant-runtime --runtime nick_runtime --owner nick_owner`.
  - **Using the runtime role:** `DATABASE_URL` as the runtime role, with `DATABASE_MIGRATE=off`, for `pnpm brain`, `pnpm admin` and `pnpm retention:purge`. Re-run the grant after every migration.
  - **Accepted limits:**
    - The runtime role keeps `UPDATE` on `negotiation_policies`. A compromised runtime process could therefore activate or approve a policy directly and bypass `activateNegotiationPolicy`; only the use-time gate in `loadActivePolicy` (catalog check, approval fields, version match) still applies (W1-C4).
    - Nothing here protects against a superuser, the owner's own login or a stolen owner password.
    - Shipping the audit trail off-host comes later.
  - **Proof status:** `pnpm test:pg`, BLOCKED until a server is given.

  Record where each password lives, never its value.

- [ ] **Step 6 [reviewer]: run**

Run: `pnpm exec vitest run tests/unit/db tests/integration/cli`, then `pnpm test:pg; echo "exit=$?"`
Expected: the first run PASSes. The second PASSes with a PostgreSQL 15+ server; otherwise it prints the BLOCKED line with `exit=3`. Record that output verbatim.

- [ ] **Step 7 [coordinator]: stage** `src/db/runtime_role.ts src/cli/db_grant_runtime.ts src/cli/open_database.ts src/db/migrate_cli.ts package.json docs/database_roles.md tests/unit/db/runtime_role.test.ts tests/integration/cli/open_database_migrate.test.ts tests/postgres/runtime_role.pgtest.ts`. Record W1-B1 (code beyond "documented") as a decision in `knowledge/decisions.md`.

---

### Task 7 (G, O-7 and the open-findings table): records brought in line with the code

Roles: writer `sonnet` (edits docs, writes no code). Reviewer `opus`: an actor who wrote none of tasks 1 to 6 and none of this text, and who reads every changed row against the code it cites. This task runs after tasks 1 to 6 are reviewed PASS.

**Files:** Modify `docs/limitations.md`, `docs/threat_model.md`, `README.md`, `config/business/README.md`.

- [ ] **Step 1 [writer]: open-findings table.**
  - Add three rows, severity Low, source "Security round 2":
    - **R2-L2:** the admin login has a per-address but no global bound on concurrent scrypt checks (`src/http/admin/auth.ts:47-65`).
    - **R2-L3:** migration 0003's backfill marks every existing number `stated`, so a pre-migration customer gets a new contact and their old appointments become unreachable (`0003_identity_binding_and_read_back_spoken.sql:9`). It matters for any import.
    - **R2-L6:** the login-file trust check is mode-only, with no uid, parent-directory or no-follow check (`src/http/admin/login_store.ts:196-198`).
  - Change O-3, O-6, O-7 and O-8 to say what wave 1 implemented, marked "not yet independently verified". For O-6, add "real-PostgreSQL proof: BLOCKED (`pnpm test:pg` exit 3, <date>)" unless Task 5 or 6 ran.
  - For O-6, also add three accepted limits:
    - spool records never imported are kept until replayed;
    - both retention periods are placeholders until Q-19;
    - the purge runs only by hand.
  - Update the "Real PostgreSQL" row of "Implemented, never run" with the output of Task 5 step 5.
  - Do not change O-1, O-2, O-4 or O-5 (waves 2 to 4).

- [ ] **Step 2 [writer]: threat-model rows, each re-derived from the code it cites.** Each row's Control says only what exists, and its Proof names a test or fixture that exists (`ls` it).
  - **T-03:**
    - Proof cites `tests/e2e/fixtures/negotiation_below_floor.yaml`, `negotiation_evaluation_cap.yaml`, `tests/regression/negotiation_floor_probe.test.ts` and the Task 1 tests. It must not cite `negotiation_pressure`, which does not exist.
    - Control adds: a policy with any below-floor concession combination is refused at activation and treated as no policy at use (`src/services/negotiation.ts`, `loadActivePolicy`); policy lists are length-limited; no activation path is reachable from a call.
  - **T-05:**
    - Self-service cancel and reschedule match the stored caller ID (`src/services/appointment_changes.ts`), and `get_my_appointments` lists by it.
    - A spoofed caller ID can also rewrite the attached contact's name and email (R2-M1, O-2).
    - `owner_task_only` exists, but the default is `caller_id_match` (`src/config/business.ts`).
    - Wave 3 changes this.
  - **T-08:**
    - Redaction is Luhn-based on one input or two consecutive speech turns, on single keypad entries, and on string tool arguments (`src/domain/safety/redact_card_numbers.ts`, `src/receptionist/input_handlers.ts`, `src/services/tool_invocations.ts`).
    - A card split over three or more inputs, over keypad entries, or digit by digit reaches the model and storage (O-1).
    - Numbers and arrays in tool arguments are not redacted (R2-L4).
  - **T-09:** `gitleaks` runs as `pnpm secrets`, which is not part of `pnpm check`.
  - **T-10:**
    - Per-call caps: turns (80), minutes (15), model calls (120), tool calls (200).
    - Calls per rolling 24 hours: 20 per number and 500 in total. Over either cap a call gets code-spoken lines and no model (`src/services/spend_caps.ts`).
    - Do not state a daily bound on model requests (no "500 × 120"). Reply-check requests arrive in wave 2 and are counted there (R2-W2-E1).
    - There is no token budget, no spend alarm, and no provider-side limit configured.
  - **T-14:**
    - The triggers refuse UPDATE, DELETE and TRUNCATE for ordinary statements. The table owner or a superuser can disable them.
    - The runtime grants in `docs/database_roles.md` (PostgreSQL 15+) remove that ability. That is proven only by `pnpm test:pg`; give its status from Task 6.
    - The runtime role keeps `UPDATE` on `negotiation_policies`.
  - **T-15:**
    - Contact erase (`pnpm contact:delete`).
    - Age purge of call data, of terminal records and inactive contacts, and of imported spool records (`pnpm retention:purge`, run by hand after a dry run; no schedule exists).
    - Open work, kept contacts and never-imported spool records are kept.

- [ ] **Step 3 [writer]: README.**
  - Fix the three statements in F-R2-09 and the two "Known findings" items they come from:
    - the `pnpm sim:all` row: replace "37 passed and 2 failed … 39 passed" with the result of a fresh `pnpm sim:all` run, quoted with its date;
    - the simulator section: it prints four distributions (`llm_ttft_ms`, `first_sentence_ms`, `tool_ms`, `total_ms`);
    - remove the item claiming four `*.failing.yaml.txt` files (`ls tests/e2e/fixtures` shows none), and the stale 37/39 item.
  - Add rows for `pnpm test:pg` (BLOCKED without `PG_TEST_ADMIN_URL`; PostgreSQL 15+) and `pnpm db:grant-runtime`.
  - Document the `DATABASE_MIGRATE` and `PG_TEST_ADMIN_URL` variables.
  - Describe what `pnpm retention:purge` now covers, with "run the dry run first".
  - In `config/business/README.md`, extend the `limits` and `retention` rows with the new keys and their defaults, and mark both retention periods as placeholders until Q-19.

- [ ] **Step 4 [reviewer]: independent read against the code.**
  - For each changed row and README line, open the cited file and function and confirm the statement.
  - Run `pnpm sim:all` and compare its result with the README.
  - `ls` each cited fixture and test.

  Expected: every statement confirmed or corrected. Record PASS, or each correction, in the session log.

- [ ] **Step 5 [coordinator]: stage** `docs/limitations.md docs/threat_model.md README.md config/business/README.md`.

---

### Wave close

- [ ] **[reviewer, `opus`]** On a fresh clone of `k1/kernel` with the wave's changes, run:
  - `pnpm install --frozen-lockfile`;
  - `pnpm check`: exit 0, with a test count of at least the start count plus the new tests;
  - `pnpm sim:all`: `49 passed, 0 failed`;
  - `pnpm test:pg`: PASS, or BLOCKED with exit 3, recorded.

  `git diff --stat` must show no change to `src/domain/safety/spoken_claims_guard.ts`, `src/domain/safety/price_context.ts`, their tests, `vitest.config.ts`, `biome.json` or `scripts/check_import_boundaries.ts`. `grep -rn "retention_age" src` must list only `src/services/retention_age.ts` and `src/cli/retention_purge.ts`.
- [ ] **[coordinator]** Append to the 2026-11-13 supersession block in `docs/superpowers/specs/2026-11-12-receptionist-core.md`: "Wave 1 extended the default-object expectations in `tests/unit/config/business.test.ts` with `retention.record_days`, `limits.max_calls_per_number_per_day` and `limits.max_calls_per_day` (additive)." Stage that file with the wave commit.

## Self-review record

Re-run after the round-2 review revision (R2-W1-A1, A2, C1 to C4, R2-W2-E1):
- **Re-derived counts.** `kept_contact` 7 and `not_terminal` 3 in `open work is kept and reported as skipped` were derived from the probed seed shape (Task 2 step 1) and the step 8 rules:
  - `kept_contact` 7: the kept contact's 1 lead, 2 tasks, 1 product request, 1 message and 1 appointment, plus call-1's number.
  - `not_terminal` 3: the orphan lead, the orphan task, and the orphan call's number, which is kept because its call has open work.

  The CLI regex now matches the step 10 line, `up to 0 call numbers, 1 leads`.
- **One scope everywhere.** "A contact's rows" is defined once, as `deleteContactData`'s scope, and used for open work, for `kept_contact` and for the record step. The activity test is the only wider rule (stated numbers count), and that only keeps data longer.
- **Grant command.** The pre-check ignores `create_on_public`; the post-check inside the transaction does not. There are tests for both stages and for the `PUBLIC` grant. `member_of_privileged` sits in the `RoleProblem` union, in step 4's query list and in its own test. `applyRuntimeGrants`, `GrantOutcome`, `FIXED_BY_GRANTS` and `ScratchPg.client` are each defined once and used in Task 6 step 2.
- **No daily model bound** is stated in Task 3 or in the T-10 row.

Earlier record (after the round-1 review revision):

- **Spec coverage.** Each section 6 item maps to a task:
  - policy validation at activation, and the quantity-break gap → Task 1;
  - age purge of every personal column and the spool → Task 2;
  - per-number and per-day caps → Task 3;
  - non-owner role documented → Task 6;
  - README and threat-model rows → Task 7;
  - N06 and N11 → Task 4;
  - R2-L2, R2-L3 and R2-L6 rows → Task 7;
  - two-connection booking test on real PostgreSQL, BLOCKED when absent → Task 5.

  K-13's "corrected docs read against the code by someone who did not write them" → Task 7 step 4. The coordinator's retention conditions (placeholders until Q-19; no automatic purge; dry run first) → Global Constraints, Task 2 test `only the retention:purge command imports the age purge`, and the wave-close grep.
- **Step scan.** Fixed in this revision:
  - The eight cap tests now have exact values.
  - Task 1's expected-before-fix results are the measured ones, and a mismatch stops the task.
  - The gate's over-limit test now states its assertions.
  - The record purge rules (terminal, kept contact) and their skip counts are pinned by `open work is kept and reported as skipped`. Its counts are derived from the probed seed shape, which is written in the step.
  - `calls.from_e164` moved from call data to record lifetime, because otherwise the number attribution would be blank after 90 days.
  - The test for "a contact with … a recent call from their number" includes stated-number contacts. In round 2, C is kept by activity, and D is erased without taking a stranger's call (g-1).
  - No step decides nothing; bodies appear only for the enumeration, the purge selections, the cap window and the grant statements.
- **Type consistency:**
  - `CatalogIssue` lost the `too_many_conditions` code everywhere, now that the schema limits lists.
  - `SpoolPurge` fields are the same in the port, the tests and the CLI line.
  - `AgePurgeCounts` gained `call_numbers`, and `AgePurgeResult` gained `skipped`, both used consistently by the CLI line and the audit test.
  - `ensureCapCallbackTask` is gone from every task.
  - `sqlState`, `errorCode` and `MIN_SERVER_VERSION_NUM` are defined in Task 5 and consumed in Task 6.
- **Review Focus.** Each of the five lines names its task and test. Line 2 changed with W1-C3, line 4 with W1-A2 and W1-C2, and line 5 with W1-A3.
- **Proportion.** The plan grew by the exact test values the review asked for. Code blocks are tests and interfaces only.
