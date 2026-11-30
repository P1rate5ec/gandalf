// F-01, Task 1: the source word `call_note` and the one check beside it (migration 0019). The
// database itself refuses a note to anyone but the owner, or by any way but a text message (Q4).
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq, getTableColumns } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
	carrierDeliveries,
	DELIVERY_SOURCES,
	type DeliverySource,
} from "../../../src/db/schema.js";
import { sqlState } from "../../../src/services/deps.js";
import { createTestDeps, START, type TestDeps } from "../services/support.js";

let deps: TestDeps;
beforeAll(async () => {
	deps = await createTestDeps();
});
afterAll(async () => {
	await deps?.close();
});

type Over = Partial<
	Omit<typeof carrierDeliveries.$inferInsert, "source"> & { source: string }
>;
/** A valid `sent` row, with what the test changes. */
async function put(over: Over = {}): Promise<string> {
	const id = randomUUID();
	const { source = "call_note", ...rest } = over;
	await deps.db.insert(carrierDeliveries).values({
		id,
		source: source as DeliverySource,
		sourceId: randomUUID(),
		idempotencyKey: `k-${id}`,
		recipientKind: "owner",
		channel: "sms",
		toAddress: "+14165550111",
		state: "sent",
		attempts: 1,
		createdAt: START,
		updatedAt: START,
		...rest,
	});
	return id;
}
/** The state and the constraint the database refused it by, or "stored". */
async function refusal(over: Over): Promise<string> {
	try {
		await put(over);
		return "stored";
	} catch (error) {
		for (let e: unknown = error; e instanceof Error; e = e.cause) {
			const { constraint } = e as { constraint?: unknown };
			if (typeof constraint === "string")
				return `${sqlState(error)} ${constraint}`;
		}
		return String(sqlState(error));
	}
}

// Catches: the word added with no check beside it. The constraint is named, because today the
// source check refuses all four for another reason.
test.each([
	["owner, sms", { recipientKind: "owner", channel: "sms" }, true],
	["a customer", { recipientKind: "customer", channel: "sms" }, false],
	["whatsapp", { recipientKind: "owner", channel: "whatsapp" }, false],
	["email", { recipientKind: "owner", channel: "email" }, false],
	[
		"a customer by email",
		{ recipientKind: "customer", channel: "email" },
		false,
	],
])("a call note to %s", async (_, over, allowed) => {
	expect(await refusal(over)).toBe(
		allowed ? "stored" : "23514 carrier_deliveries_call_note_check",
	);
});

// Catches: a check that only looks at inserts (a trigger), or a row turned into a customer's later.
test("a note on record cannot become a customer's or a WhatsApp one", async () => {
	const id = await put();
	for (const set of [
		{ recipientKind: "customer" },
		{ channel: "whatsapp" },
	] as const) {
		const error = await deps.db
			.update(carrierDeliveries)
			.set(set)
			.where(eq(carrierDeliveries.id, id))
			.then(
				() => undefined,
				(e: unknown) => e,
			);
		expect(sqlState(error)).toBe("23514");
	}
});

// Catches: the new check or the new source list taking a kind of message away from the old ones.
test("the old sources are as they were, and an unknown one is refused", async () => {
	for (const source of [
		"outbound_message",
		"follow_up",
		"owner_alert",
		"text_reply",
	])
		for (const recipientKind of ["owner", "customer"])
			for (const channel of ["sms", "whatsapp", "email"])
				expect(await refusal({ source, recipientKind, channel })).toBe(
					"stored",
				);
	for (const source of ["call_notes", "", "Call_note"])
		expect(await refusal({ source })).toBe(
			"23514 carrier_deliveries_source_check",
		);
});

test("the code's list ends with the new word", () => {
	expect([...DELIVERY_SOURCES]).toEqual([
		"outbound_message",
		"follow_up",
		"owner_alert",
		"text_reply",
		"call_note",
	]);
});

// Catches: a stored copy of the note, or of who it is about, slipped in with the migration.
test("no column was added, so no retention entry is owed", () => {
	expect(Object.keys(getTableColumns(carrierDeliveries))).toHaveLength(18);
});

test("the migration changes two checks and nothing else", () => {
	const statements = readFileSync(
		"src/db/migrations/0019_call_note_source.sql",
		"utf8",
	)
		.split("--> statement-breakpoint")
		.map((s) => s.replace(/--.*$/gm, "").trim())
		.filter((s) => s !== "");
	expect(statements).toHaveLength(3);
	for (const s of statements)
		expect(s).toMatch(
			/^ALTER TABLE "carrier_deliveries" (?:DROP CONSTRAINT "carrier_deliveries_source_check"|ADD CONSTRAINT "carrier_deliveries_(?:source|call_note)_check" CHECK )/,
		);
});

// Catches: a trigger dropped or made to look at the old sources only (0014's is for every row).
test("a sent note cannot go back to sending or to a retry", async () => {
	const id = await put();
	const at = new Date(START.getTime() + 1);
	for (const [set, says] of [
		[
			{ state: "sending", leaseOwner: randomUUID(), leasedUntil: at },
			/never sent again/,
		],
		[{ state: "retry", notBefore: at }, /never tried again/],
	] as const) {
		const error = await deps.db
			.update(carrierDeliveries)
			.set(set)
			.where(eq(carrierDeliveries.id, id))
			.then(
				() => undefined,
				(e: unknown) => e,
			);
		expect(String((error as Error | undefined)?.cause)).toMatch(says);
	}
	const [row] = await deps.db
		.select()
		.from(carrierDeliveries)
		.where(eq(carrierDeliveries.id, id));
	expect(row?.state).toBe("sent");
});
