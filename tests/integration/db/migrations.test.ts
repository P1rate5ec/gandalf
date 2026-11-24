import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createDatabase, migrate } from "../../../src/db/client.js";
import * as enums from "../../../src/domain/shared/enums.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";

const EXPECTED_TABLES = [
	"contacts",
	"job_sites",
	"calls",
	"call_turns",
	"leads",
	"appointments",
	"tasks",
	"products",
	"product_requests",
	"negotiation_policies",
	"negotiation_events",
	"pending_actions",
	"tool_invocations",
	"consent_records",
	"outbound_messages",
	"owner_alerts",
	"audit_events",
];

const ENUM_MAP: Record<string, readonly string[]> = {
	lead_kind: enums.LEAD_KINDS,
	lead_status: enums.LEAD_STATUSES,
	task_kind: enums.TASK_KINDS,
	task_status: enums.TASK_STATUSES,
	appointment_status: enums.APPOINTMENT_STATUSES,
	product_request_kind: enums.PRODUCT_REQUEST_KINDS,
	product_request_status: enums.PRODUCT_REQUEST_STATUSES,
	pending_action_status: enums.PENDING_ACTION_STATUSES,
	call_end_reason: enums.CALL_END_REASONS,
	recording_consent: enums.RECORDING_CONSENTS,
	turn_role: enums.TURN_ROLES,
	turn_kind: enums.TURN_KINDS,
	actor_type: enums.ACTOR_TYPES,
	negotiation_policy_status: enums.NEGOTIATION_POLICY_STATUSES,
	negotiation_decision: enums.NEGOTIATION_DECISIONS,
	outbound_message_status: enums.OUTBOUND_MESSAGE_STATUSES,
	consent_kind: enums.CONSENT_KINDS,
	phone_ownership: enums.PHONE_OWNERSHIPS,
};

describe("migrations", () => {
	let t: TestDatabase;
	beforeAll(async () => {
		t = await createTestDatabase();
	});
	afterAll(async () => {
		await t.close();
	});

	test("apply from scratch and create every table", async () => {
		const res = await t.db.execute(
			sql`select table_name from information_schema.tables where table_schema = 'public'`,
		);
		const names = res.rows.map((r) => String(r.table_name));
		for (const table of EXPECTED_TABLES) expect(names).toContain(table);
	});

	test("apply a second time without error (idempotent)", async () => {
		await expect(migrate(t.db)).resolves.toBeUndefined();
		await expect(migrate(t.db)).resolves.toBeUndefined();
	});

	test("a separate fresh database also migrates from scratch", async () => {
		const other = await createDatabase({});
		try {
			await expect(migrate(other.db)).resolves.toBeUndefined();
		} finally {
			await other.close();
		}
	});

	test("every database enum has exactly the values of src/domain/shared/enums.ts", async () => {
		const res = await t.db.execute(
			sql`select t.typname as name, e.enumlabel as label
				from pg_type t join pg_enum e on e.enumtypid = t.oid
				join pg_namespace n on n.oid = t.typnamespace
				where n.nspname = 'public'
				order by t.typname, e.enumsortorder`,
		);
		const actual = new Map<string, string[]>();
		for (const row of res.rows) {
			const name = String(row.name);
			actual.set(name, [...(actual.get(name) ?? []), String(row.label)]);
		}
		expect([...actual.keys()].sort()).toEqual(Object.keys(ENUM_MAP).sort());
		for (const [name, values] of Object.entries(ENUM_MAP)) {
			expect(actual.get(name), name).toEqual([...values]);
		}
	});
});
