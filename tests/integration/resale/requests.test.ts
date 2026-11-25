import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	appointments,
	appointmentTypes,
	contacts,
	productHolds,
	productRequests,
	products,
	resaleHandovers,
	stockItems,
	stockMovements,
} from "../../../src/db/schema.js";
import {
	proposeAgreement,
	recordInquiry,
} from "../../../src/services/resale/conversations.js";
import {
	bookHandover,
	cancelRequest,
	decideRequest,
	openRequests,
	releaseLapsed,
} from "../../../src/services/resale/requests.js";
import {
	createResaleWorld,
	must,
	RESALE_CONFIG,
	type ResaleWorld,
	stocked,
} from "./support.js";

let w: ResaleWorld;
let sku: string;
let product_id: string;
beforeEach(async () => {
	w = await createResaleWorld();
	({ sku, product_id } = await stocked(w, { quantity: 2 }));
});
afterEach(() => w.close());

const DAY = 86_400_000;
const inDays = (n: number) => new Date(w.deps.clock.now().getTime() + n * DAY);

async function buyer(
	contact = true,
): Promise<{ conversation_id: string; contact_id: string | null }> {
	let contact_id: string | null = null;
	if (contact) {
		const [row] = await w.deps.db
			.insert(contacts)
			.values({ fullName: "Pat" })
			.returning();
		contact_id = row?.id ?? null;
	}
	const { conversation_id } = must(
		await recordInquiry(w.deps, {
			conversation_id: null,
			sku,
			channel: "pasted",
			from: null,
			contact_id,
			text: "hello",
			offer: null,
		}),
	);
	return { conversation_id, contact_id };
}
async function agreed(quantity = 1, contact = true): Promise<string> {
	const { conversation_id } = await buyer(contact);
	return must(
		await proposeAgreement(w.deps, {
			conversation_id,
			quantity,
			unit_price_minor: 11000,
			currency: null,
		}),
	).product_request_id;
}
const counts = async () => {
	const [item] = await w.deps.db.select().from(stockItems);
	const [product] = await w.deps.db
		.select()
		.from(products)
		.where(eq(products.id, product_id));
	return [
		item?.quantityOnHand,
		item?.quantityHeld,
		product?.quantityOnHand,
		item?.state,
	];
};

describe("the owner decides a request", () => {
	test("his yes holds the units until the hold's end; the catalogue stops offering them", async () => {
		const id = await agreed(2);
		expect((await openRequests(w.deps))[0]).toMatchObject({
			request: { id, status: "pending_owner_approval" },
			product: { sku },
		});
		expect(
			await decideRequest(w.deps, {
				product_request_id: id,
				approve: true,
				hold_until: null,
			}),
		).toMatchObject({ error: { code: "no_hold_end" } });
		expect(
			await decideRequest(w.deps, {
				product_request_id: id,
				approve: true,
				hold_until: inDays(-1),
			}),
		).toMatchObject({ error: { code: "no_hold_end" } });
		must(
			await decideRequest(w.deps, {
				product_request_id: id,
				approve: true,
				hold_until: inDays(2),
			}),
		);
		expect(await counts()).toEqual([2, 2, 0, "held"]);
		expect(await w.deps.db.select().from(productHolds)).toMatchObject([
			{ productRequestId: id, expiresAt: inDays(2), recordedBy: "owner" },
		]);
		expect(
			await decideRequest(w.deps, {
				product_request_id: id,
				approve: false,
				hold_until: null,
			}),
		).toMatchObject({ error: { code: "invalid_transition" } });
	});

	test("he cannot hold more than there is; a no and a cancellation leave the stock whole", async () => {
		const many = await agreed(3);
		expect(
			await decideRequest(w.deps, {
				product_request_id: many,
				approve: true,
				hold_until: inDays(1),
			}),
		).toMatchObject({ error: { code: "not_enough" } });
		const [row] = await w.deps.db.select().from(productRequests);
		expect(row?.status).toBe("pending_owner_approval");
		must(
			await decideRequest(w.deps, {
				product_request_id: many,
				approve: false,
				hold_until: null,
			}),
		);
		const one = await agreed(1);
		must(
			await decideRequest(w.deps, {
				product_request_id: one,
				approve: true,
				hold_until: inDays(1),
			}),
		);
		expect(
			must(await cancelRequest(w.deps, { product_request_id: one })).held,
		).toBe(1);
		expect(await counts()).toEqual([2, 0, 2, "available"]);
		expect(
			await decideRequest(w.deps, {
				product_request_id: "nope",
				approve: true,
				hold_until: inDays(1),
			}),
		).toMatchObject({ error: { code: "not_found" } });
	});

	test("a lapsed hold gives its units back, once, by the system", async () => {
		const id = await agreed(1);
		must(
			await decideRequest(w.deps, {
				product_request_id: id,
				approve: true,
				hold_until: inDays(1),
			}),
		);
		expect(await releaseLapsed(w.deps)).toEqual({ lapsed: 0 });
		w.deps.clock.advance(DAY + 1000);
		expect(await releaseLapsed(w.deps)).toEqual({ lapsed: 1 });
		expect(await releaseLapsed(w.deps)).toEqual({ lapsed: 0 });
		expect(await counts()).toEqual([2, 0, 2, "available"]);
		const rows = await w.deps.db.select().from(stockMovements);
		expect(rows.find((r) => r.kind === "hold_lapsed")).toMatchObject({
			heldDelta: -1,
			recordedBy: "system",
			sourceId: id,
		});
		const [row] = await w.deps.db.select().from(productRequests);
		expect(row?.status).toBe("cancelled");
	});
});

describe("pickup or delivery", () => {
	/* The test clock stands on Monday 2030-01-07, 10:00 in Toronto. */
	const at = new Date("2030-01-08T15:00:00.000Z");

	test("is booked under the same rules as every visit, for an approved request of a contact", async () => {
		const id = await agreed(1);
		expect(
			await bookHandover(w.deps, {
				product_request_id: id,
				kind: "pickup",
				starts_at: at,
			}),
		).toMatchObject({ error: { code: "not_approved" } });
		must(
			await decideRequest(w.deps, {
				product_request_id: id,
				approve: true,
				hold_until: inDays(3),
			}),
		);
		const { appointment_id } = must(
			await bookHandover(w.deps, {
				product_request_id: id,
				kind: "pickup",
				starts_at: at,
			}),
		);
		expect(await w.deps.db.select().from(appointments)).toMatchObject([
			{ id: appointment_id, purpose: "Product pickup", status: "booked" },
		]);
		expect(await w.deps.db.select().from(appointmentTypes)).toMatchObject([
			{ type: "pickup" },
		]);
		expect(await w.deps.db.select().from(resaleHandovers)).toMatchObject([
			{ productRequestId: id, kind: "pickup" },
		]);
		expect(
			await bookHandover(w.deps, {
				product_request_id: id,
				kind: "delivery",
				starts_at: at,
			}),
		).toMatchObject({ error: { code: "slot_taken" } });
		expect(
			await bookHandover(w.deps, {
				product_request_id: id,
				kind: "pickup",
				starts_at: new Date("2030-01-12T15:00:00.000Z"),
			}),
		).toMatchObject({ ok: false });
	});

	test("needs a contact, and the type when types are configured", async () => {
		const id = await agreed(1, false);
		must(
			await decideRequest(w.deps, {
				product_request_id: id,
				approve: true,
				hold_until: inDays(3),
			}),
		);
		expect(
			await bookHandover(w.deps, {
				product_request_id: id,
				kind: "pickup",
				starts_at: at,
			}),
		).toMatchObject({ error: { code: "no_contact" } });
		await w.close();
		w = await createResaleWorld({
			...RESALE_CONFIG,
			scheduling: {
				...RESALE_CONFIG.scheduling,
				types: { pickup_slot: { minutes: 30, mode: "act" } },
			},
		});
		({ sku, product_id } = await stocked(w, { quantity: 2 }));
		const typed = await agreed(1);
		must(
			await decideRequest(w.deps, {
				product_request_id: typed,
				approve: true,
				hold_until: inDays(3),
			}),
		);
		expect(
			await bookHandover(w.deps, {
				product_request_id: typed,
				kind: "delivery",
				starts_at: at,
			}),
		).toMatchObject({ error: { code: "scheduling_disabled" } });
		const { ends_at } = must(
			await bookHandover(w.deps, {
				product_request_id: typed,
				kind: "pickup",
				starts_at: at,
			}),
		);
		expect(ends_at.getTime() - at.getTime()).toBe(30 * 60_000);
	});
});
