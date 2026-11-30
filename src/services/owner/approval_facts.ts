import { createHash } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import {
	appointments,
	buyLeads,
	calls,
	campaignRuns,
	contacts,
	followUpQueue,
	jobs,
	leads,
	listingDrafts,
	ownerAlerts,
	productHolds,
	productRequests,
	products,
	stockItems,
	stockPhotos,
	stockSales,
	tasks,
} from "../../db/schema.js";
import {
	shownAddress,
	withoutCardNumbers,
} from "../../domain/delivery/card_address.js";
import { moneyWithCode } from "../../domain/pricing/index.js";
import { isUuid, type ServiceDeps } from "../deps.js";

/*
 * What an id stands for, for the owner who is asked to approve an act on it. Facts of the record
 * as it stands, read by code; undefined when there is no such record. A fact that is not known
 * is left out. The contact's id is in it wherever there is one, so an erasure finds the approval.
 * Every reader returns through facts(), which takes card numbers out of every text in one place.
 */

export type Fact = string | number | readonly string[];
export type Facts = Readonly<Record<string, Fact>>;
type Reader = (deps: ServiceDeps, id: string) => Promise<Facts | undefined>;

const MAX_TEXT = 1000;

/** Numbers to call or text: D-116's line in place of one that may be a card number. */
const ADDRESSES: ReadonlySet<string> = new Set(["called_from", "to_address"]);
/** Ids and hashes are passed on as they are: their digits are not words, and a hash binds. */
const kept = (name: string): boolean =>
	name.endsWith("_id") || name.endsWith("_sha256");

/**
 * A text fact as the owner is shown it: no card number in it (invariant 6), whichever record it
 * comes from. Masked before it is cut, so no part of a card is left at the cut.
 */
function cardless(name: string, value: string): string {
	if (kept(name)) return value;
	return ADDRESSES.has(name) ? shownAddress(value) : withoutCardNumbers(value);
}

const price = (minor: number | null, currency: string | null) =>
	minor === null || currency === null ? null : moneyWithCode(minor, currency);

function facts(
	given: Record<string, Fact | Date | null | undefined>,
): Facts | undefined {
	return Object.fromEntries(
		Object.entries(given).flatMap(([name, value]) =>
			value === null || value === undefined || value === ""
				? []
				: [
						[
							name,
							value instanceof Date
								? value.toISOString()
								: typeof value === "string"
									? cardless(name, value).slice(0, MAX_TEXT)
									: typeof value === "number"
										? value
										: value.map((one) => cardless(name, one)),
						],
					],
		),
	);
}

const first = async <T>(
	id: string,
	read: () => Promise<readonly T[]>,
): Promise<T | undefined> => (isUuid(id) ? (await read())[0] : undefined);

export const contactFacts: Reader = async (deps, id) => {
	const row = await first(id, () =>
		deps.db
			.select()
			.from(contacts)
			.where(and(eq(contacts.id, id), isNull(contacts.deletedAt))),
	);
	return (
		row &&
		facts({ recipient_name: row.fullName ?? "no name", contact_id: row.id })
	);
};

export const leadFacts: Reader = async (deps, id) => {
	const row = await first(id, () =>
		deps.db
			.select({ lead: leads, name: contacts.fullName })
			.from(leads)
			.leftJoin(contacts, eq(contacts.id, leads.contactId))
			.where(eq(leads.id, id)),
	);
	return (
		row &&
		facts({
			recipient_name: row.name ?? "no name",
			contact_id: row.lead.contactId,
			lead_status: row.lead.status,
			job_type: row.lead.jobType,
			details: row.lead.details,
		})
	);
};

export const jobFacts: Reader = async (deps, id) => {
	const row = await first(id, () =>
		deps.db
			.select({ job: jobs, name: contacts.fullName, details: leads.details })
			.from(jobs)
			.innerJoin(contacts, eq(contacts.id, jobs.contactId))
			.leftJoin(leads, eq(leads.id, jobs.leadId))
			.where(eq(jobs.id, id)),
	);
	return (
		row &&
		facts({
			recipient_name: row.name ?? "no name",
			contact_id: row.job.contactId,
			job_status: row.job.status,
			service: row.job.serviceId,
			details: row.details,
		})
	);
};

export const visitFacts: Reader = async (deps, id) => {
	const row = await first(id, () =>
		deps.db
			.select({ visit: appointments, name: contacts.fullName })
			.from(appointments)
			.innerJoin(contacts, eq(contacts.id, appointments.contactId))
			.where(eq(appointments.id, id)),
	);
	return (
		row &&
		facts({
			recipient_name: row.name ?? "no name",
			contact_id: row.visit.contactId,
			visit_starts_at: row.visit.startsAt,
			visit_ends_at: row.visit.endsAt,
			visit_status: row.visit.status,
			purpose: row.visit.purpose,
		})
	);
};

export const taskFacts: Reader = async (deps, id) => {
	const row = await first(id, () =>
		deps.db
			.select({ task: tasks, name: contacts.fullName })
			.from(tasks)
			.leftJoin(contacts, eq(contacts.id, tasks.contactId))
			.where(eq(tasks.id, id)),
	);
	return (
		row &&
		facts({
			title: row.task.title,
			body: row.task.body,
			task_kind: row.task.kind,
			task_status: row.task.status,
			recipient_name: row.name,
			contact_id: row.task.contactId,
		})
	);
};

export const callFacts: Reader = async (deps, id) => {
	const row = await first(id, () =>
		deps.db
			.select({ call: calls, name: contacts.fullName })
			.from(calls)
			.leftJoin(contacts, eq(contacts.id, calls.contactId))
			.where(eq(calls.id, id)),
	);
	return (
		row &&
		facts({
			recipient_name: row.name,
			contact_id: row.call.contactId,
			called_from: row.call.fromE164,
			called_at: row.call.startedAt,
			summary: row.call.summary,
		})
	);
};

export const alertFacts: Reader = async (deps, id) => {
	const row = await first(id, () =>
		deps.db
			.select({ alert: ownerAlerts, task: tasks })
			.from(ownerAlerts)
			.innerJoin(tasks, eq(tasks.id, ownerAlerts.taskId))
			.where(eq(ownerAlerts.id, id)),
	);
	if (row === undefined) return undefined;
	return facts({
		...(await callFacts(deps, row.alert.callId)),
		alert_kind: row.alert.kind,
		alerted_at: row.alert.createdAt,
		title: row.task.title,
		body: row.task.body,
	});
};

export const queuedFacts: Reader = async (deps, id) => {
	const row = await first(id, () =>
		deps.db
			.select({ queued: followUpQueue, name: contacts.fullName })
			.from(followUpQueue)
			.leftJoin(contacts, eq(contacts.id, followUpQueue.contactId))
			.where(eq(followUpQueue.id, id)),
	);
	return (
		row &&
		facts({
			recipient_name: row.name,
			contact_id: row.queued.contactId,
			trigger_id: row.queued.triggerId,
			channel: row.queued.channel,
			to_address: row.queued.address,
			due_at: row.queued.dueAt,
			state_now: row.queued.state,
		})
	);
};

export const campaignFacts: Reader = async (deps, id) => {
	const row = await first(id, () =>
		deps.db.select().from(campaignRuns).where(eq(campaignRuns.id, id)),
	);
	return (
		row &&
		facts({
			trigger_id: row.triggerId,
			audience_count: row.audienceCount,
			state_now: row.status,
		})
	);
};

/* The resale desk. */

async function requestRow(deps: ServiceDeps, id: string) {
	return first(id, () =>
		deps.db
			.select({
				request: productRequests,
				sku: products.sku,
				product: products.name,
				name: contacts.fullName,
				hold_ends: productHolds.expiresAt,
			})
			.from(productRequests)
			.innerJoin(products, eq(products.id, productRequests.productId))
			.leftJoin(contacts, eq(contacts.id, productRequests.contactId))
			.leftJoin(
				productHolds,
				eq(productHolds.productRequestId, productRequests.id),
			)
			.where(eq(productRequests.id, id)),
	);
}

/** A buyer's request with its figures. */
export const requestFacts: Reader = async (deps, id) => {
	const row = await requestRow(deps, id);
	if (row === undefined) return undefined;
	const { unitPriceCents, currency, quantity } = row.request;
	return facts({
		recipient_name: row.name ?? "a buyer who is no contact",
		contact_id: row.request.contactId,
		sku: row.sku,
		product: row.product,
		request_kind: row.request.kind,
		request_status: row.request.status,
		quantity,
		unit_price_minor: unitPriceCents,
		currency,
		price: price(unitPriceCents, currency) ?? "no price on it",
		hold_ends: row.hold_ends,
	});
};

/** The same in one line, for an act with figures of its own. */
export const requestLine: Reader = async (deps, id) => {
	const row = await requestRow(deps, id);
	if (row === undefined) return undefined;
	const { unitPriceCents, currency, quantity } = row.request;
	const each = price(unitPriceCents, currency);
	return facts({
		buyer: row.name ?? "a buyer who is no contact",
		buyer_contact_id: row.request.contactId,
		product: `${row.product} (${row.sku})`,
		request: `${row.request.kind.replaceAll("_", " ")}, ${row.request.status.replaceAll("_", " ")}: ${quantity}${each === null ? "" : ` at ${each} each`}`,
		hold_ends: row.hold_ends,
	});
};

export const itemFacts: Reader = async (deps, id) => {
	const row = await first(id, () =>
		deps.db
			.select({ item: stockItems, product: products })
			.from(stockItems)
			.leftJoin(products, eq(products.id, stockItems.productId))
			.where(eq(stockItems.id, id)),
	);
	if (row === undefined) return undefined;
	const { item, product } = row;
	const photos = await deps.db
		.select({ sha256: stockPhotos.sha256 })
		.from(stockPhotos)
		.where(and(eq(stockPhotos.itemId, id), isNull(stockPhotos.removedAt)))
		.orderBy(asc(stockPhotos.sha256));
	return facts({
		item: item.title ?? item.ownerWords ?? "no title",
		item_sku: product?.sku,
		item_state: item.state,
		on_hand: item.quantityOnHand,
		held: item.quantityHeld,
		returned: item.quantityReturned,
		cost_now: price(item.unitCostMinor, item.currency),
		price_now: price(
			product?.listPriceCents ?? null,
			product?.currency ?? null,
		),
		photos: photos.length,
		photos_sha256: createHash("sha256")
			.update(photos.map((p) => p.sha256).join("\n"), "utf8")
			.digest("hex"),
	});
};

export const listingFacts: Reader = async (deps, id) => {
	const row = await first(id, () =>
		deps.db.select().from(listingDrafts).where(eq(listingDrafts.id, id)),
	);
	if (row === undefined) return undefined;
	const item = await itemFacts(deps, row.itemId);
	return facts({
		channel: row.channel,
		title: row.title,
		body: row.body,
		body_sha256: createHash("sha256").update(row.body, "utf8").digest("hex"),
		state_now: row.status,
		item: item?.item,
		price_now: item?.price_now,
	});
};

export const saleFacts: Reader = async (deps, id) => {
	const row = await first(id, () =>
		deps.db
			.select({
				sale: stockSales,
				title: stockItems.title,
				name: contacts.fullName,
			})
			.from(stockSales)
			.innerJoin(stockItems, eq(stockItems.id, stockSales.itemId))
			.leftJoin(contacts, eq(contacts.id, stockSales.contactId))
			.where(eq(stockSales.id, id)),
	);
	if (row === undefined) return undefined;
	const { sale } = row;
	return facts({
		item: row.title,
		recipient_name: row.name,
		contact_id: sale.contactId,
		sold_at: sale.soldAt,
		sold: `${sale.quantity} at ${moneyWithCode(sale.unitPriceMinor, sale.currency)} each, ${sale.paymentMethod.replaceAll("_", " ")}`,
		currency: sale.currency,
	});
};

export const buyLeadFacts: Reader = async (deps, id) => {
	const row = await first(id, () =>
		deps.db
			.select({ lead: buyLeads, name: contacts.fullName, body: tasks.body })
			.from(buyLeads)
			.leftJoin(contacts, eq(contacts.id, buyLeads.contactId))
			.leftJoin(tasks, eq(tasks.id, buyLeads.taskId))
			.where(eq(buyLeads.id, id)),
	);
	if (row === undefined) return undefined;
	const { lead } = row;
	return facts({
		seller: row.name,
		seller_contact_id: lead.contactId,
		offered: lead.description ?? row.body,
		offered_quantity: lead.quantity,
		asking: price(lead.askingUnitMinor, lead.currency),
		lead_status: lead.status,
	});
};
