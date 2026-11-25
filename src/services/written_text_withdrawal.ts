import { eq } from "drizzle-orm";
import { leads, productRequests, tasks } from "../db/schema.js";
import { maskCardDigitsDeep } from "../domain/safety/index.js";
import type { ServiceDeps } from "./deps.js";

/*
 * S-10: what the model wrote for the team before a card was complete (a call-back's reason, a
 * message, an inquiry, the terms of a product request) may hold the card's first part. Only a
 * piece of the card is replaced; the row and the rest of its words stay. `audit_events` and
 * `negotiation_events` are append-only and hold none of it.
 */
export async function withdrawWrittenText(
	deps: ServiceDeps,
	call_id: string,
	cards: readonly string[],
): Promise<void> {
	if (cards.length === 0) return;
	const { db } = deps;
	const updatedAt = deps.clock.now();
	const masked = <T>(value: T): T | undefined => {
		const out = maskCardDigitsDeep(value, cards);
		return out.changed ? (out.value as T) : undefined;
	};
	for (const row of await db
		.select({ id: tasks.id, title: tasks.title, body: tasks.body })
		.from(tasks)
		.where(eq(tasks.callId, call_id))) {
		const text = masked({ title: row.title, body: row.body });
		if (text !== undefined)
			await db
				.update(tasks)
				.set({ ...text, updatedAt })
				.where(eq(tasks.id, row.id));
	}
	for (const { id, ...row } of await db
		.select({
			id: leads.id,
			jobType: leads.jobType,
			locationText: leads.locationText,
			timingText: leads.timingText,
			budgetText: leads.budgetText,
			details: leads.details,
		})
		.from(leads)
		.where(eq(leads.callId, call_id))) {
		const text = masked(row);
		if (text !== undefined)
			await db
				.update(leads)
				.set({ ...text, updatedAt })
				.where(eq(leads.id, id));
	}
	for (const { id, terms } of await db
		.select({ id: productRequests.id, terms: productRequests.terms })
		.from(productRequests)
		.where(eq(productRequests.callId, call_id))) {
		const text = masked({ terms });
		if (text !== undefined)
			await db
				.update(productRequests)
				.set({ ...text, updatedAt })
				.where(eq(productRequests.id, id));
	}
}
