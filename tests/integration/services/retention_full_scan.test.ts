// R-21 extended (security T-15, M-3): after deleteContactData no column of any table
// holds the contact's name, phone digits, email or address. The tombstone audit event
// carries the contact id and counts only.
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	calls,
	outboundMessages,
	productRequests,
	products,
} from "../../../src/db/schema.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { CallHarness } from "../tools/harness.js";
import { SCHEDULING_CONFIG } from "./support.js";

const NEEDLES = [
	"Zebulon",
	"Quartermaine",
	"4165550101",
	"416 555 0101",
	"416-555-0101",
	"zq@example",
	"Wysteria",
];
/** Worker A owns negotiation_events (structured values only); not scanned here. */
const NOT_SCANNED = new Set(["negotiation_events"]);

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

async function leaksIn(harness: CallHarness): Promise<string[]> {
	const tables = (await harness.deps.db.execute(
		sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`,
	)) as unknown as { rows: { table_name: string }[] };
	const leaks: string[] = [];
	for (const { table_name } of tables.rows) {
		if (NOT_SCANNED.has(table_name)) continue;
		const res = (await harness.deps.db.execute(
			sql.raw(`SELECT row_to_json(t)::text AS j FROM "${table_name}" t`),
		)) as unknown as { rows: { j: string }[] };
		for (const { j } of res.rows)
			for (const needle of NEEDLES)
				if (j.includes(needle)) leaks.push(`${table_name}: ${needle}`);
	}
	return leaks;
}

describe("deleteContactData covers every personal column (T-15)", () => {
	test("a dump of every table after deletion contains none of the contact's values", async () => {
		h = await CallHarness.open({ config: SCHEDULING_CONFIG });
		await h.callerSays(
			"hi, Zebulon Quartermaine here, 77 Wysteria Lane, zq@example.org, 416-555-0101",
		);
		const save = await h.proposeAndConfirm("save_caller_details", {
			full_name: "Zebulon Quartermaine",
			phone: "+1 416 555 0101",
			email: "zq@example.org",
			address: "77 Wysteria Lane, Toronto",
		});
		expect(save.status).toBe("ok");
		await h.tool("create_lead", {
			kind: "construction",
			job_type: "deck for Zebulon",
			location_text: "77 Wysteria Lane",
			timing_text: "when Zebulon is home",
			budget_text: "Quartermaine budget",
			details: "Zebulon Quartermaine wants a deck at 77 Wysteria Lane",
			wants_estimate: true,
		});
		await h.tool("request_callback", {
			reason: "Call Zebulon Quartermaine at zq@example.org",
		});
		await h.proposeAndConfirm("book_appointment", {
			starts_at: "2030-01-08T15:00:00.000Z",
			purpose: "deck for Zebulon Quartermaine",
		});
		// An unconfirmed read-back that is never confirmed stays as a pending action.
		await h.tool("save_caller_details", { address: "78 Wysteria Lane" });
		await h.tool("transfer_to_human", { reason: "caller_request" });
		const [call] = await h.deps.db.select().from(calls);
		const contactId = call?.contactId as string;
		await h.deps.db
			.update(calls)
			.set({ summary: "Zebulon Quartermaine asked for a deck" });
		const [product] = await h.deps.db
			.insert(products)
			.values({
				sku: "DECK-1",
				name: "Deck kit",
				listPriceCents: 100,
				currency: "CAD",
			})
			.returning();
		await h.deps.db.insert(productRequests).values({
			callId: call?.id ?? null,
			contactId,
			productId: product?.id as string,
			quantity: 1,
			kind: "hold",
			terms: { note: "hold for Zebulon at 77 Wysteria Lane" },
		});
		await h.deps.db.insert(outboundMessages).values({
			callId: call?.id ?? null,
			contactId,
			channel: "email",
			toAddress: "zq@example.org",
			template: "confirmation",
			body: "Hello Zebulon Quartermaine",
			idempotencyKey: "retention-k1",
		});
		expect((await leaksIn(h)).length).toBeGreaterThan(0);

		const deleted = await deleteContactData(h.deps, contactId, "owner");
		expect(deleted.ok).toBe(true);
		expect(await leaksIn(h)).toEqual([]);

		const tombstone = (await h.deps.db.select().from(auditEvents)).filter(
			(a) => a.action === "contact_deleted",
		);
		expect(tombstone).toHaveLength(1);
		expect(tombstone[0]?.entityId).toBe(contactId);
		for (const value of Object.values(
			tombstone[0]?.data as Record<string, unknown>,
		))
			expect(typeof value).toBe("number");
		expect(deleted.ok && deleted.value.product_requests).toBe(1);
	});

	test("a contact that only STATED a number does not take the line owner's calls with it", async () => {
		h = await CallHarness.open({
			config: SCHEDULING_CONFIG,
			from: "+14165550101",
		});
		await h.callerSays("this is the line owner speaking");
		const stater = await h.otherCall("stater", "+14165559999");
		await stater.proposeAndConfirm("save_caller_details", {
			full_name: "Mallory",
			phone: "+1 416 555 0101",
		});
		const [staterCall] = (await h.deps.db.select().from(calls)).filter(
			(c) => c.fromE164 === "+14165559999",
		);
		const result = await deleteContactData(
			h.deps,
			staterCall?.contactId as string,
			"owner",
		);
		expect(result.ok && result.value.calls).toBe(1);
		const ownerTurns = (await h.deps.db.execute(
			sql`SELECT text FROM call_turns WHERE call_id = ${h.callId}`,
		)) as unknown as { rows: { text: string }[] };
		expect(ownerTurns.rows.map((r) => r.text)).toEqual([
			"this is the line owner speaking",
		]);
	});
});
