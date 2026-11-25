import { z } from "zod";
import { SUPPLIER_RECORD_KINDS } from "../../domain/office/vocabulary.js";
import {
	changeDelivery,
	type DeliveryView,
	deliveriesOfSupplier,
	expectedDeliveries,
	planDelivery,
} from "../../services/office/deliveries.js";
import { WRITTEN_CHANNELS } from "../../services/office/messages.js";
import {
	draftPurchaseRequest,
	type PurchaseRequestView,
	requestsOfSupplier,
	sendPurchaseRequest,
	stepPurchaseRequest,
} from "../../services/office/purchases.js";
import {
	decideSupplierRecord,
	openSupplierCalls,
	recordSupplierWords,
	recordsOfSupplier,
	type SupplierRecordView,
} from "../../services/office/supplier_words.js";
import {
	getSupplier,
	listSuppliers,
	saveSupplier,
} from "../../services/office/suppliers.js";
import {
	found,
	originOf,
	outside,
	settle,
	uuid,
	uuidOrBlank,
} from "./office_common.js";
import {
	deliveryRecord,
	purchaseRequestRecord,
	supplierWordsRecord,
	withAddress,
} from "./office_records.js";
import { type AnyOwnerTool, defineOwnerTool } from "./types.js";

/**
 * The supplier desk, for the owner's agents. What a supplier said is quoted, never rewritten;
 * only the owner agrees to it. A purchase request orders nothing.
 */

const suppliersList = defineOwnerTool({
	name: "suppliers_list",
	scope: "owner",
	description:
		"Suppliers, the deliveries expected from them, and captured supplier calls not yet on a record.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "list suppliers",
	async execute(ctx) {
		const rows = await listSuppliers(ctx.deps);
		const due = await expectedDeliveries(ctx.deps);
		const heard = await openSupplierCalls(ctx.deps);
		return found(
			{
				suppliers: rows.map((s) => ({
					supplier_id: s.id,
					in_use: s.active,
					has_phone: s.phone !== null,
					has_email: s.email !== null,
				})),
				expected: due.map(deliveryData),
				calls: heard.map((c) => ({
					call_task_id: c.task_id,
					supplier_id: c.supplier_id,
				})),
			},
			[
				...rows.map((s) =>
					outside("suppliers.record", s.id, { name: s.name, notes: s.notes }),
				),
				...due.map(deliveryWords),
				...heard.map((c) =>
					outside("calls.request", c.task_id, { said: c.body }),
				),
			],
		);
	},
});

const deliveryData = (d: DeliveryView) => ({
	delivery_id: d.id,
	supplier_id: d.supplier_id,
	job_id: d.job_id,
	state: d.state,
	expected_from: d.expected_from,
	expected_to: d.expected_to,
	late: d.late,
});
const deliveryWords = (d: DeliveryView) =>
	outside("deliveries.record", d.id, { items: d.items });
const requestData = (r: PurchaseRequestView) => ({
	purchase_request_id: r.id,
	number: r.number,
	job_id: r.job_id,
	state: r.state,
	needed_by: r.needed_by,
});
const recordData = (r: SupplierRecordView) => ({
	supplier_record_id: r.id,
	kind: r.kind,
	state: r.state,
	job_id: r.job_id,
	purchase_request_id: r.purchase_request_id,
	amount_minor: r.amount_minor,
	currency: r.currency,
});

const supplierGet = defineOwnerTool({
	name: "supplier_get",
	scope: "owner",
	description:
		"One supplier with purchase requests, what they said, and deliveries.",
	args: z.strictObject({ supplier_id: uuid }),
	effects: () => ["read"],
	summary: () => "read a supplier",
	async execute(ctx, a) {
		const row = await getSupplier(ctx.deps, a.supplier_id);
		if (row === undefined) return { status: "refused", code: "not_found" };
		const requests = await requestsOfSupplier(ctx.deps, row.id);
		const records = await recordsOfSupplier(ctx.deps, row.id);
		const due = await deliveriesOfSupplier(ctx.deps, row.id);
		return found(
			{
				supplier_id: row.id,
				in_use: row.active,
				requests: requests.map(requestData),
				records: records.map(recordData),
				deliveries: due.map(deliveryData),
			},
			[
				outside("suppliers.record", row.id, {
					name: row.name,
					notes: row.notes,
				}),
				...requests.map((r) =>
					outside("purchase_requests.record", r.id, { items: r.items }),
				),
				...records.map((r) =>
					outside("supplier_records.record", r.id, { said: r.said }),
				),
				...due.map(deliveryWords),
			],
		);
	},
});

const supplierSave = defineOwnerTool({
	name: "supplier_save",
	scope: "owner",
	description:
		'Add a supplier (supplier_id "") or change one, from what the owner gave. The owner is asked to approve it.',
	args: z.strictObject({
		supplier_id: uuidOrBlank,
		name: z.string().min(1).max(120),
		contact_id: uuidOrBlank,
		phone: z.string().max(40),
		email: z.string().max(200),
		notes: z.string().max(500),
		active: z.boolean(),
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		`${a.supplier_id === "" ? "add" : "change"} supplier ${a.name}${a.phone === "" ? "" : `, phone ${a.phone}`}${a.email === "" ? "" : `, email ${a.email}`}${a.active ? "" : ", out of use"}`,
	execute: (ctx, a) => settle(saveSupplier(ctx.deps, a)),
});

const requestDraft = defineOwnerTool({
	name: "purchase_request_draft",
	scope: "owner",
	description:
		"Draft a purchase request: what is needed, one item a line, no prices. Nothing is ordered or sent.",
	args: z.strictObject({
		supplier_id: uuid,
		job_id: uuidOrBlank,
		items: z.string().min(1).max(1500),
		needed_by: z.string().max(10).describe('a day such as 2030-01-31, or ""'),
	}),
	effects: () => ["draft"],
	summary: () => "draft a purchase request",
	execute: (ctx, a) => settle(draftPurchaseRequest(ctx.deps, a)),
});

const requestSend = defineOwnerTool({
	name: "purchase_request_send",
	scope: "owner",
	description:
		"Put a drafted purchase request in the outbox, with the number it has, where it waits for the owner's release. The owner is asked to approve it.",
	args: z.strictObject({
		purchase_request_id: uuid,
		number: z.number().int().min(1),
		channel: z.enum(WRITTEN_CHANNELS),
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		`put purchase request ${a.number} in the outbox by ${a.channel}, for your release`,
	record: async (ctx, a) =>
		withAddress(ctx, await purchaseRequestRecord(ctx, a), a.channel),
	execute: (ctx, a) => settle(sendPurchaseRequest(ctx.deps, a)),
});

const requestClose = defineOwnerTool({
	name: "purchase_request_close",
	scope: "owner",
	description:
		"Close or cancel a purchase request, with the number it has. The owner is asked to approve it.",
	args: z.strictObject({
		purchase_request_id: uuid,
		number: z.number().int().min(1),
		to: z.enum(["closed", "cancelled"]),
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		`mark purchase request ${a.number} ${a.to === "closed" ? "closed" : "cancelled"}`,
	record: purchaseRequestRecord,
	execute: (ctx, a) => settle(stepPurchaseRequest(ctx.deps, a)),
});

const wordsRecord = defineOwnerTool({
	name: "supplier_words_record",
	scope: "owner",
	description:
		"Record what a supplier said, copied word for word from a captured call (its call_task_id) or from what the owner passed on. Nothing is agreed; a backorder, substitution or price change is raised to the owner.",
	args: z.strictObject({
		supplier_id: uuid,
		job_id: uuidOrBlank,
		purchase_request_id: uuidOrBlank,
		call_task_id: uuidOrBlank,
		kind: z.enum(SUPPLIER_RECORD_KINDS),
		said: z.string().min(1).max(300),
		amount: z.string().max(20).describe('the amount their words state, or ""'),
	}),
	effects: () => ["crm_note"],
	summary: (a) => `record a supplier's ${a.kind}`,
	execute: (ctx, a) => settle(recordSupplierWords(ctx.deps, a, originOf(ctx))),
});

const wordsSettle = defineOwnerTool({
	name: "supplier_words_settle",
	scope: "owner",
	description:
		"The owner agrees to, or refuses, what a supplier said. Only when the owner says so; it changes no price. The owner is asked to approve it.",
	args: z.strictObject({ supplier_record_id: uuid, agree: z.boolean() }),
	effects: () => ["crm_record"],
	summary: (a) => `${a.agree ? "agree to" : "refuse"} what the supplier said `,
	record: supplierWordsRecord,
	execute: (ctx, a) => settle(decideSupplierRecord(ctx.deps, a)),
});

const WINDOW = {
	day: z.string().max(10).describe("such as 2030-01-31"),
	from: z.string().max(5).describe("such as 08:00, the business's time"),
	to: z.string().max(5).describe("such as 12:00"),
};
const deliveryPlan = defineOwnerTool({
	name: "delivery_plan",
	scope: "owner",
	description: "Note a delivery a supplier said to expect, with its window.",
	args: z.strictObject({
		supplier_id: uuid,
		job_id: uuidOrBlank,
		purchase_request_id: uuidOrBlank,
		items: z.string().min(1).max(1500),
		...WINDOW,
	}),
	effects: () => ["crm_note"],
	summary: () => "note an expected delivery",
	execute: (ctx, a) => settle(planDelivery(ctx.deps, a)),
});

const deliveryChange = defineOwnerTool({
	name: "delivery_change",
	scope: "owner",
	description:
		'Move an expected delivery (change "window", with day, from and to), or mark it arrived or cancelled (day, from and to ""). The owner is asked to approve it.',
	args: z.strictObject({
		delivery_id: uuid,
		change: z.enum(["window", "arrived", "cancelled"]),
		...WINDOW,
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		a.change === "window"
			? `move a delivery to ${a.day}, ${a.from} to ${a.to}`
			: `mark a delivery ${a.change}`,
	record: deliveryRecord,
	execute: (ctx, { delivery_id, change, ...window }) =>
		settle(
			changeDelivery(
				ctx.deps,
				change === "window"
					? { delivery_id, to_state: "expected", ...window }
					: { delivery_id, to_state: change },
			),
		),
});

export const SUPPLY_TOOLS: readonly AnyOwnerTool[] = [
	suppliersList,
	supplierGet,
	supplierSave,
	requestDraft,
	requestSend,
	requestClose,
	wordsRecord,
	wordsSettle,
	deliveryPlan,
	deliveryChange,
];
