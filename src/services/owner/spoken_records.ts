import { eq } from "drizzle-orm";
import {
	announcements,
	appointments,
	buyLeads,
	calls,
	campaignRuns,
	changeOrders,
	contacts,
	deliveries,
	estimates,
	factProposals,
	followUpQueue,
	invoices,
	jobPhotos,
	jobs,
	leads,
	listingDrafts,
	messageTemplates,
	negotiationPolicies,
	offerPolicies,
	ownerAgentSkills,
	ownerAlerts,
	payments,
	productRequests,
	products,
	purchaseRequests,
	stockItems,
	stockSales,
	supplierRecords,
	suppliers,
	tasks,
} from "../../db/schema.js";
import {
	isReference,
	moneyWords,
	type SpeakContext,
	type SpokenRecord,
	textWords,
} from "../../domain/owner_agent/speak_payload.js";
import type { ServiceDeps } from "../deps.js";
import { campaignWording } from "../follow_ups/campaign_shown.js";
import { scrubText } from "./agent_redact.js";

/**
 * Who and what the ids of an approval name, read from the records when it is spoken: an id is
 * never read out, so without this the owner would not hear whom it is about. Only words for the
 * owner's ear; the approval stays bound to the payload's own bytes.
 */

type Find = (
	deps: ServiceDeps,
	id: string,
	say: SpeakContext,
) => Promise<SpokenRecord | undefined>;

const quoted = (text: string | null, say: SpeakContext): string =>
	text === null || text === ""
		? "with no title"
		: `"${textWords(text, say, 100)}"`;

async function person(deps: ServiceDeps, id: string | null): Promise<string> {
	if (id === null) return "a person not on file";
	const [row] = await deps.db
		.select({ name: contacts.fullName, deleted: contacts.deletedAt })
		.from(contacts)
		.where(eq(contacts.id, id));
	if (row === undefined) return "a person not on file";
	const name = textWords(
		row.name ?? "",
		{ timezone: "UTC", records: new Map() },
		80,
	);
	return row.deleted !== null || name === ""
		? "a customer whose name is not on file"
		: name;
}

const supplierName = async (deps: ServiceDeps, id: string): Promise<string> =>
	(
		await deps.db
			.select({ name: suppliers.name })
			.from(suppliers)
			.where(eq(suppliers.id, id))
	)[0]?.name ?? "a supplier not on file";

async function jobWords(deps: ServiceDeps, id: string): Promise<string> {
	const [row] = await deps.db.select().from(jobs).where(eq(jobs.id, id));
	if (row === undefined) return "a job not on file";
	const service = row.serviceId?.replaceAll("_", " ") ?? "";
	return `the ${service}${service === "" ? "" : " "}job for ${await person(deps, row.contactId)}`;
}

async function saleOf(
	deps: ServiceDeps,
	id: string,
	say: SpeakContext,
): Promise<string> {
	const [item] = await deps.db
		.select({ title: stockItems.title, product: products.name })
		.from(stockItems)
		.leftJoin(products, eq(products.id, stockItems.productId))
		.where(eq(stockItems.id, id));
	return quoted(item?.title ?? item?.product ?? null, say);
}

const at = (when: Date, say: SpeakContext): string =>
	textWords(when.toISOString(), say);

const FIND: Readonly<Record<string, Find>> = {
	contact_id: async (deps, id) => ({ words: await person(deps, id) }),
	lead_id: async (deps, id) => {
		const [row] = await deps.db
			.select({ contact: leads.contactId })
			.from(leads)
			.where(eq(leads.id, id));
		return (
			row && { words: `the inquiry of ${await person(deps, row.contact)}` }
		);
	},
	job_id: async (deps, id) => ({ words: await jobWords(deps, id) }),
	appointment_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select()
			.from(appointments)
			.where(eq(appointments.id, id));
		return (
			row && {
				words: `${await person(deps, row.contactId)}'s visit on ${at(row.startsAt, say)}`,
			}
		);
	},
	estimate_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select()
			.from(estimates)
			.where(eq(estimates.id, id));
		return (
			row && {
				words: `the estimate ${quoted(row.title, say)} for ${await person(deps, row.contactId)}`,
				currency: row.currency,
			}
		);
	},
	change_order_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select()
			.from(changeOrders)
			.where(eq(changeOrders.id, id));
		return (
			row && {
				words: `the change order ${quoted(row.title, say)} on ${await jobWords(deps, row.jobId)}`,
				currency: row.currency,
			}
		);
	},
	invoice_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select()
			.from(invoices)
			.where(eq(invoices.id, id));
		return (
			row && {
				words: `the ${row.kind} invoice ${quoted(row.title, say)} for ${await person(deps, row.contactId)}`,
				currency: row.currency,
			}
		);
	},
	payment_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select()
			.from(payments)
			.where(eq(payments.id, id));
		if (row === undefined) return undefined;
		const invoice = await FIND.invoice_id?.(deps, row.invoiceId, say);
		return {
			words: `the payment of ${moneyWords(row.amountMinor, row.currency)} by ${row.method.replaceAll("_", " ")} on ${invoice?.words ?? "an invoice not on file"}`,
		};
	},
	supplier_id: async (deps, id) => ({ words: await supplierName(deps, id) }),
	purchase_request_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select()
			.from(purchaseRequests)
			.where(eq(purchaseRequests.id, id));
		return (
			row && {
				words: `a request to ${await supplierName(deps, row.supplierId)} for ${textWords(row.items, say, 400)}${row.neededBy === null ? "" : `, needed by ${textWords(row.neededBy, say)}`}`,
			}
		);
	},
	supplier_record_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select()
			.from(supplierRecords)
			.where(eq(supplierRecords.id, id));
		return (
			row && {
				words: `${await supplierName(deps, row.supplierId)} said: ${textWords(row.said, say, 300)}${row.amountMinor === null ? "" : `, ${moneyWords(row.amountMinor, row.currency ?? undefined)}`}`,
			}
		);
	},
	delivery_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select()
			.from(deliveries)
			.where(eq(deliveries.id, id));
		return (
			row && {
				words: `the delivery of ${textWords(row.items, say, 200)} from ${await supplierName(deps, row.supplierId)}, expected ${at(row.expectedFrom, say)}`,
			}
		);
	},
	product_request_id: async (deps, id) => {
		const [row] = await deps.db
			.select({
				contact: productRequests.contactId,
				product: products.name,
				quantity: productRequests.quantity,
				price: productRequests.unitPriceCents,
				currency: productRequests.currency,
				kind: productRequests.kind,
			})
			.from(productRequests)
			.innerJoin(products, eq(products.id, productRequests.productId))
			.where(eq(productRequests.id, id));
		if (row === undefined) return undefined;
		return {
			words: `the ${row.kind.replaceAll("_", " ")} of ${await person(deps, row.contact)}: ${row.quantity} of ${row.product}${row.price === null ? "" : ` at ${moneyWords(row.price, row.currency ?? undefined)} each`}`,
			...(row.currency === null ? {} : { currency: row.currency }),
		};
	},
	item_id: async (deps, id, say) => ({ words: await saleOf(deps, id, say) }),
	listing_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select()
			.from(listingDrafts)
			.where(eq(listingDrafts.id, id));
		return (
			row && {
				words: `the listing ${quoted(row.title, say)} for ${row.channel.replaceAll("_", " ")}, which says: ${textWords(row.body, say, 400)}`,
			}
		);
	},
	buy_lead_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select()
			.from(buyLeads)
			.where(eq(buyLeads.id, id));
		return (
			row && {
				words: `an offer to sell us ${textWords(row.description ?? "something not described", say, 200)} from ${await person(deps, row.contactId)}${row.askingUnitMinor === null ? "" : `, asking ${moneyWords(row.askingUnitMinor, row.currency ?? undefined)} each`}`,
				...(row.currency === null ? {} : { currency: row.currency }),
			}
		);
	},
	sale_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select()
			.from(stockSales)
			.where(eq(stockSales.id, id));
		return (
			row && {
				words: `the sale of ${row.quantity} of ${await saleOf(deps, row.itemId, say)}${row.contactId === null ? "" : ` to ${await person(deps, row.contactId)}`}`,
				currency: row.currency,
			}
		);
	},
	queue_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select()
			.from(followUpQueue)
			.where(eq(followUpQueue.id, id));
		return (
			row && {
				words: `a ${row.triggerId.replaceAll("_", " ")} ${row.channel === "sms" ? "text message" : "email"} to ${await person(deps, row.contactId)}, due ${at(row.dueAt, say)}`,
			}
		);
	},
	campaign_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select({
				trigger: campaignRuns.triggerId,
				count: campaignRuns.audienceCount,
				subject: announcements.subject,
			})
			.from(campaignRuns)
			.leftJoin(
				announcements,
				eq(announcements.id, campaignRuns.announcementId),
			)
			.where(eq(campaignRuns.id, id));
		if (row === undefined) return undefined;
		// What it would send, as it stands now: a yes to a campaign is a yes to its words.
		const wording = (await campaignWording(deps.db, id)) ?? [];
		const says = wording.map(
			(one) =>
				`by ${one.channel === "sms" ? "text" : one.channel}, ${one.body === "" ? "with no wording" : `saying: ${textWords(one.body, say, 400)}`}`,
		);
		return {
			words: `the ${row.trigger.replaceAll("_", " ")} campaign to ${row.count} people${row.subject === null ? "" : `, about ${textWords(row.subject, say, 200)}`}${says.length === 0 ? "" : `; ${says.join("; ")}`}`,
		};
	},
	task_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select({ title: tasks.title, contact: tasks.contactId })
			.from(tasks)
			.where(eq(tasks.id, id));
		return (
			row && {
				words: `the task ${quoted(row.title, say)}${row.contact === null ? "" : ` about ${await person(deps, row.contact)}`}`,
			}
		);
	},
	call_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select({ at: calls.startedAt, contact: calls.contactId })
			.from(calls)
			.where(eq(calls.id, id));
		return (
			row && {
				words: `the call of ${at(row.at, say)}${row.contact === null ? "" : ` from ${await person(deps, row.contact)}`}`,
			}
		);
	},
	alert_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select({ call: ownerAlerts.callId, kind: ownerAlerts.kind })
			.from(ownerAlerts)
			.where(eq(ownerAlerts.id, id));
		if (row === undefined) return undefined;
		const call = await FIND.call_id?.(deps, row.call, say);
		return { words: `the ${row.kind} alert about ${call?.words ?? "a call"}` };
	},
	photo_id: async (deps, id, say) => {
		const [row] = await deps.db
			.select()
			.from(jobPhotos)
			.where(eq(jobPhotos.id, id));
		return (
			row && {
				words: `a ${row.stage} photo ${quoted(row.caption, say)} of ${await jobWords(deps, row.jobId)}`,
			}
		);
	},
	policy_id: async (deps, id) => {
		const [row] = await deps.db
			.select({ kind: offerPolicies.kind })
			.from(offerPolicies)
			.where(eq(offerPolicies.id, id));
		if (row !== undefined)
			return { words: `the ${row.kind.replaceAll("_", " ")} policy` };
		const [rules] = await deps.db
			.select({ version: negotiationPolicies.version })
			.from(negotiationPolicies)
			.where(eq(negotiationPolicies.id, id));
		return rules && { words: `negotiation policy version ${rules.version}` };
	},
	template_id: async (deps, id) => {
		const [row] = await deps.db
			.select({ trigger: messageTemplates.triggerId })
			.from(messageTemplates)
			.where(eq(messageTemplates.id, id));
		return (
			row && { words: `the wording for ${row.trigger.replaceAll("_", " ")}` }
		);
	},
	proposal_id: async (deps, id) => {
		const [row] = await deps.db
			.select({ path: factProposals.path })
			.from(factProposals)
			.where(eq(factProposals.id, id));
		return (
			row && { words: `the proposal for ${row.path.replaceAll("_", " ")}` }
		);
	},
	content_sha256: async (deps, hash, say) => {
		const [row] = await deps.db
			.select()
			.from(ownerAgentSkills)
			.where(eq(ownerAgentSkills.contentSha256, hash));
		return (
			row && {
				words: `the skill ${quoted(row.name, say)} from ${textWords(row.source, say, 100)}, ${textWords(row.description, say, 200)}, all of it on your page`,
			}
		);
	},
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function speakContext(
	deps: ServiceDeps,
	payload_text: string,
): Promise<SpeakContext> {
	const { timezone, currency } = deps.config.locale;
	const base: SpeakContext = {
		timezone: timezone ?? "UTC",
		...(currency === undefined ? {} : { currency }),
		records: new Map(),
	};
	let payload: unknown;
	try {
		payload = JSON.parse(payload_text);
	} catch {
		return base;
	}
	const records = new Map<string, SpokenRecord>();
	for (const [key, value] of Object.entries(payload ?? {})) {
		const find = FIND[key];
		if (find === undefined || !isReference(value)) continue;
		if (key.endsWith("_id") && !UUID.test(value)) continue;
		const record = await find(deps, value, base);
		if (record !== undefined)
			records.set(value, { ...record, words: scrubText(record.words) });
	}
	return { ...base, records };
}
