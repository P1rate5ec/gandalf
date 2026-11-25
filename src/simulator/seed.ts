import type { Clock } from "../adapters/clock/port.js";
import type { IdGenerator } from "../adapters/ids/port.js";
import type { Database } from "../db/client.js";
import {
	appointments,
	contacts,
	negotiationPolicies,
	products,
} from "../db/schema.js";
import type { Fixture } from "./fixture_schema.js";

export interface SeededIds {
	/** Ids of the seeded appointments, in setup.appointments order. */
	appointment_ids: string[];
}

/** Seeds a fixture's setup rows. Every row is flagged is_seeded (where the table has the flag). */
export async function seedFixture(
	db: Database,
	clock: Clock,
	ids: IdGenerator,
	setup: Fixture["setup"],
): Promise<SeededIds> {
	const now = clock.now();
	for (const p of setup.products) {
		await db.insert(products).values({
			id: ids.uuid(),
			sku: p.sku,
			name: p.name,
			description: p.description ?? null,
			category: p.category ?? null,
			listPriceCents: p.list_price_cents ?? null,
			currency: p.currency ?? null,
			quantityOnHand: p.quantity_on_hand ?? null,
			isActive: p.is_active,
			source: "fixture",
			isSeeded: true,
			updatedAt: now,
		});
	}
	if (setup.negotiation_policy !== undefined) {
		await db.insert(negotiationPolicies).values({
			id: ids.uuid(),
			version: setup.negotiation_policy.version,
			status: "active",
			rules: setup.negotiation_policy.rules ?? {},
			approvedBy: setup.negotiation_policy.approved_by,
			approvedAt: now,
			createdAt: now,
		});
	}
	const contactByPhone = new Map<string, string>();
	for (const c of setup.contacts) {
		const id = ids.uuid();
		const verifiedAt = c.verified ? now : null;
		await db.insert(contacts).values({
			id,
			fullName: c.full_name ?? null,
			phoneE164: c.phone_e164 ?? null,
			// A seeded customer's number stands for a line that called before.
			phoneOwnership: c.phone_e164 !== undefined ? "caller_id" : null,
			email: c.email ?? null,
			nameVerifiedAt: c.full_name !== undefined ? verifiedAt : null,
			phoneVerifiedAt: c.phone_e164 !== undefined ? verifiedAt : null,
			emailVerifiedAt: c.email !== undefined ? verifiedAt : null,
			isSeeded: true,
			createdAt: now,
			updatedAt: now,
		});
		if (c.phone_e164 !== undefined) contactByPhone.set(c.phone_e164, id);
	}
	const appointmentIds: string[] = [];
	for (const a of setup.appointments) {
		const contactId = contactByPhone.get(a.contact_phone_e164);
		if (contactId === undefined) {
			throw new Error(
				`seeded appointment refers to an unseeded contact phone ${a.contact_phone_e164}`,
			);
		}
		const startsAt = new Date(a.starts_at);
		const appointmentId = ids.uuid();
		appointmentIds.push(appointmentId);
		await db.insert(appointments).values({
			id: appointmentId,
			contactId,
			resourceId: a.resource_id,
			startsAt,
			endsAt: new Date(startsAt.getTime() + a.minutes * 60_000),
			status: "booked",
			purpose: a.purpose ?? null,
			visitNumber: a.visit_number ?? null,
			isSeeded: true,
			createdAt: now,
			updatedAt: now,
		});
	}
	return { appointment_ids: appointmentIds };
}
