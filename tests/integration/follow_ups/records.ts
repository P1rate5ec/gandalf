import {
	appointments,
	calls,
	leads,
	productRequests,
	products,
} from "../../../src/db/schema.js";
import { HOUR, type World } from "./support.js";

/** Rows the kernel would have written: calls, visits, leads, product requests. */

export async function addCall(
	w: World,
	values: Partial<typeof calls.$inferInsert>,
): Promise<string> {
	const id = w.deps.ids.uuid();
	await w.deps.db.insert(calls).values({
		id,
		direction: "inbound",
		provider: "simulated",
		providerCallId: `p-${id}`,
		startedAt: w.now(),
		endedAt: w.now(),
		...values,
	});
	return id;
}

export async function addVisit(
	w: World,
	contact_id: string,
	startsAt: Date,
	extra: Partial<typeof appointments.$inferInsert> = {},
): Promise<string> {
	const id = w.deps.ids.uuid();
	await w.deps.db.insert(appointments).values({
		id,
		contactId: contact_id,
		resourceId: "estimator",
		startsAt,
		endsAt: new Date(startsAt.getTime() + HOUR),
		createdAt: w.now(),
		updatedAt: w.now(),
		...extra,
	});
	return id;
}

export async function addLead(
	w: World,
	contact_id: string | null,
	extra: Partial<typeof leads.$inferInsert> = {},
): Promise<string> {
	const id = w.deps.ids.uuid();
	await w.deps.db.insert(leads).values({
		id,
		contactId: contact_id,
		kind: "construction",
		createdAt: w.now(),
		updatedAt: w.now(),
		...extra,
	});
	return id;
}

export async function addRequest(
	w: World,
	contact_id: string,
	kind: "hold" | "quote",
): Promise<string> {
	const productId = w.deps.ids.uuid();
	await w.deps.db.insert(products).values({
		id: productId,
		sku: `SKU-${productId}`,
		name: "Cedar Panel",
	});
	const id = w.deps.ids.uuid();
	await w.deps.db.insert(productRequests).values({
		id,
		contactId: contact_id,
		productId,
		quantity: 2,
		kind,
		status: "approved",
		createdAt: w.now(),
		updatedAt: w.now(),
	});
	return id;
}
