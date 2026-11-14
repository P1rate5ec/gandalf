import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	appointments,
	auditEvents,
	calls,
	contacts,
	negotiationEvents,
	negotiationPolicies,
	products,
	toolInvocations,
} from "../../../src/db/schema.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";

let t: TestDatabase;
beforeAll(async () => {
	t = await createTestDatabase();
});
afterAll(async () => {
	await t.close();
});

/** Drizzle wraps driver errors; the Postgres message is in the cause chain. */
async function rejection(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		const parts: string[] = [];
		let current: unknown = error;
		while (current instanceof Error) {
			parts.push(current.message);
			current = current.cause;
		}
		return parts.join(" | ");
	}
	throw new Error("expected the statement to be rejected");
}

async function newContact(): Promise<string> {
	const [row] = await t.db
		.insert(contacts)
		.values({ fullName: "Test Caller" })
		.returning({ id: contacts.id });
	if (!row) throw new Error("insert failed");
	return row.id;
}

const at = (hhmm: string) => new Date(`2030-01-10T${hhmm}:00Z`);

describe("appointments: no overlap per resource", () => {
	async function book(
		contactId: string,
		resourceId: string,
		start: string,
		end: string,
		status: "booked" | "cancelled" = "booked",
	) {
		return t.db
			.insert(appointments)
			.values({
				contactId,
				resourceId,
				startsAt: at(start),
				endsAt: at(end),
				status,
			})
			.returning({ id: appointments.id });
	}

	test("overlapping booked appointments on one resource are rejected", async () => {
		const c = await newContact();
		await book(c, "r-overlap", "10:00", "11:00");
		const message = await rejection(book(c, "r-overlap", "10:30", "11:30"));
		expect(message).toMatch(
			/appointments_no_overlap|conflicting key|exclusion/i,
		);
	});

	test("adjacent appointments are accepted", async () => {
		const c = await newContact();
		await book(c, "r-adjacent", "10:00", "11:00");
		await expect(book(c, "r-adjacent", "11:00", "12:00")).resolves.toHaveLength(
			1,
		);
	});

	test("an overlapping booking is accepted once the first is cancelled", async () => {
		const c = await newContact();
		const [first] = await book(c, "r-cancel", "10:00", "11:00");
		await t.db.execute(
			sql`update appointments set status = 'cancelled' where id = ${first?.id}`,
		);
		await expect(book(c, "r-cancel", "10:15", "10:45")).resolves.toHaveLength(
			1,
		);
	});

	test("overlapping bookings on different resources are accepted", async () => {
		const c = await newContact();
		await book(c, "r-a", "10:00", "11:00");
		await expect(book(c, "r-b", "10:00", "11:00")).resolves.toHaveLength(1);
	});

	test("ends_at must be after starts_at", async () => {
		const c = await newContact();
		const message = await rejection(book(c, "r-check", "11:00", "10:00"));
		expect(message).toMatch(/check|violates/i);
	});

	test("concurrent overlapping inserts: exactly one wins", async () => {
		const c = await newContact();
		const results = await Promise.allSettled([
			book(c, "r-race", "14:00", "15:00"),
			book(c, "r-race", "14:30", "15:30"),
			book(c, "r-race", "14:15", "14:45"),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
	});
});

describe("append-only tables", () => {
	test("UPDATE and DELETE on audit_events fail", async () => {
		const [row] = await t.db
			.insert(auditEvents)
			.values({ actorType: "system", action: "test.action" })
			.returning({ id: auditEvents.id });
		const id = row?.id;
		expect(id).toBeDefined();
		expect(
			await rejection(
				t.db.execute(
					sql`update audit_events set action = 'x' where id = ${id}`,
				),
			),
		).toMatch(/append-only/i);
		expect(
			await rejection(
				t.db.execute(sql`delete from audit_events where id = ${id}`),
			),
		).toMatch(/append-only/i);
		expect(
			await rejection(t.db.execute(sql`truncate table audit_events`)),
		).toMatch(/append-only/i);
	});

	test("UPDATE and DELETE on negotiation_events fail", async () => {
		const [product] = await t.db
			.insert(products)
			.values({ sku: "NEG-1", name: "Negotiable" })
			.returning({ id: products.id });
		const [row] = await t.db
			.insert(negotiationEvents)
			.values({
				productId: product?.id ?? "",
				quantity: 1,
				offeredUnitPriceCents: 100,
				decision: "disabled",
				result: {},
			})
			.returning({ id: negotiationEvents.id });
		const id = row?.id;
		expect(
			await rejection(
				t.db.execute(
					sql`update negotiation_events set quantity = 2 where id = ${id}`,
				),
			),
		).toMatch(/append-only/i);
		expect(
			await rejection(
				t.db.execute(sql`delete from negotiation_events where id = ${id}`),
			),
		).toMatch(/append-only/i);
		expect(
			await rejection(t.db.execute(sql`truncate table negotiation_events`)),
		).toMatch(/append-only/i);
	});

	test("audit rows survive deletion of the call they mention", async () => {
		const [call] = await t.db
			.insert(calls)
			.values({
				direction: "inbound",
				provider: "sim",
				providerCallId: "audit-survive",
				startedAt: new Date(),
			})
			.returning({ id: calls.id });
		await t.db
			.insert(auditEvents)
			.values({ actorType: "system", action: "x", callId: call?.id ?? "" });
		await expect(
			t.db.execute(sql`delete from calls where id = ${call?.id}`),
		).resolves.toBeDefined();
		// The named outcome: the call is gone and the audit row that mentions it is still there.
		const gone = await t.db.execute(
			sql`select 1 from calls where id = ${call?.id}`,
		);
		expect(gone.rows).toHaveLength(0);
		const survived = await t.db.execute(
			sql`select 1 from audit_events where action = 'x' and actor_type = 'system'`,
		);
		expect(survived.rows).toHaveLength(1);
	});
});

describe("uniqueness and idempotency", () => {
	async function newCall(providerCallId: string, provider = "sim") {
		return t.db
			.insert(calls)
			.values({
				direction: "inbound",
				provider,
				providerCallId,
				startedAt: new Date(),
			})
			.returning({ id: calls.id });
	}

	test("unique (call_id, tool_call_id)", async () => {
		const [call] = await newCall("tc-1");
		const row = {
			callId: call?.id ?? "",
			toolCallId: "t1",
			toolName: "x",
			args: {},
			result: {},
			status: "ok",
		};
		await t.db.insert(toolInvocations).values(row);
		expect(await rejection(t.db.insert(toolInvocations).values(row))).toMatch(
			/unique|duplicate/i,
		);
		// same tool_call_id on another call is fine
		const [other] = await newCall("tc-2");
		await expect(
			t.db.insert(toolInvocations).values({ ...row, callId: other?.id ?? "" }),
		).resolves.toBeDefined();
	});

	test("unique (provider, provider_call_id)", async () => {
		await newCall("dup-1", "telco");
		expect(await rejection(newCall("dup-1", "telco"))).toMatch(
			/unique|duplicate/i,
		);
		await expect(newCall("dup-1", "other-provider")).resolves.toHaveLength(1);
	});

	test("unique sku", async () => {
		await t.db.insert(products).values({ sku: "SKU-1", name: "A" });
		expect(
			await rejection(
				t.db.insert(products).values({ sku: "SKU-1", name: "B" }),
			),
		).toMatch(/unique|duplicate/i);
	});

	test("unique non-null phone_e164, many nulls allowed", async () => {
		await t.db.insert(contacts).values({ phoneE164: "+15555550100" });
		expect(
			await rejection(
				t.db.insert(contacts).values({ phoneE164: "+15555550100" }),
			),
		).toMatch(/unique|duplicate/i);
		await t.db.insert(contacts).values({});
		await expect(t.db.insert(contacts).values({})).resolves.toBeDefined();
	});

	test("at most one active negotiation policy", async () => {
		await t.db
			.insert(negotiationPolicies)
			.values({ version: 1, status: "active", rules: {} });
		expect(
			await rejection(
				t.db
					.insert(negotiationPolicies)
					.values({ version: 2, status: "active", rules: {} }),
			),
		).toMatch(/unique|duplicate/i);
		await expect(
			t.db
				.insert(negotiationPolicies)
				.values({ version: 3, status: "draft", rules: {} }),
		).resolves.toBeDefined();
		expect(
			await rejection(
				t.db
					.insert(negotiationPolicies)
					.values({ version: 1, status: "retired", rules: {} }),
			),
		).toMatch(/unique|duplicate/i);
	});
});
