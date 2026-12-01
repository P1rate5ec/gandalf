# REG-GREEN review (reg2, 042722f0)

Verdict: clean, with one stale-doc note and one test-tightening.
Tests: `tests/unit/automations` 43 files, 1457 tests, all pass.

1. Entries: all code paths named by the 22 entries exist on the branch (loop over every "src/..." path in registry.ts: none missing). Each is exercised by tests/integration/follow_ups/functions_30.test.ts "function N" plus visits/campaigns/quotes/relationship/retention tests (markNoShow, markJobComplete, setNextPhaseDate, owner_campaigns, owner_offers). Entries 1 and 26 correctly partly_built (calls.end_reason not_answered stays missing).
   Source diff 06845917..c67aa49c = only registry.ts and needs.ts data (status, status_note, code, needs) plus two helper constructors (engineSwitch, setting) that build Need data. No behaviour added.
2. OUTBOUND_BASE columns exist: follow_up_queue.function_number (schema_follow_ups.ts:61, migration 0008:56), carrier_deliveries.provider_message_id and .state (schema_carrier.ts, migration 0014_carrier.sql).
3. E-02: the old `=== OUTBOUND.length` is truly contradicted (registry_status asserts built entries and OUTBOUND_BASE have no missing). Checked: exactly 3 outbound entries still carry a missing need (1:missed_call, 26:missed_call, 16:first_reply_written). The edit's comment names these correctly, but `> 0` is weak. KEEP the edit, TIGHTEN: assert the exact set, e.g. `expect(missingLabels.sort()).toEqual(["1 missed_call","16 first_reply_written","26 missed_call"])` (or toBe(3)).
4. Consumers: nothing in src reads status/status_note except schema validation; no page overclaims. Stale: docs/limitations.md:1868 (FL-80) still says the registry says not_built for 19 entries; now false. Note it as superseded (Bobby/doc lane), not a blocker.
