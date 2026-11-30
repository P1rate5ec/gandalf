import { randomUUID } from "node:crypto";
import type { ManualClock } from "../adapters/clock/manual.js";
import { parseBusinessConfig } from "../config/business.js";
import {
	buyLeads,
	changeOrders,
	contacts,
	deliveries,
	estimates,
	invoices,
	leads,
	ownerAgentApprovals,
	ownerAgentRuns,
	ownerAgentSchedules,
	ownerAgentTasks,
	priceBookItems,
	purchaseRequests,
	stockItems,
	supplierRecords,
	suppliers,
	unansweredHits,
	unansweredQuestions,
} from "../db/schema.js";
import { dateKey, localDate } from "../domain/automations/run/local_days.js";
import { STARTER_TEMPLATES } from "../domain/automations/run/templates.js";
import type { ServiceDeps } from "../services/deps.js";
import { createTemplateDraft } from "../services/follow_ups/owner_templates.js";
import { recordClock, recordWorker } from "../services/heartbeats.js";
import {
	draftChangeOrder,
	stepChangeOrder,
} from "../services/office/change_orders.js";
import { planDelivery } from "../services/office/deliveries.js";
import {
	draftEstimate,
	openJobFromEstimate,
	sendEstimate,
	stepEstimate,
} from "../services/office/estimates.js";
import {
	draftDeposit,
	draftJobInvoice,
} from "../services/office/invoice_drafts.js";
import { issueInvoice, recordPayment } from "../services/office/invoices.js";
import type { LineInput } from "../services/office/lines.js";
import { OWNER_PAGE } from "../services/office/owner_words.js";
import { savePriceBookItem } from "../services/office/price_book.js";
import { draftPurchaseRequest } from "../services/office/purchases.js";
import { recordSupplierWords } from "../services/office/supplier_words.js";
import { saveSupplier } from "../services/office/suppliers.js";
import {
	activateLimits,
	addBuyLead,
	draftLimits,
	judgeBuyLead,
} from "../services/resale/buying.js";
import {
	proposeAgreement,
	recordInquiry,
} from "../services/resale/conversations.js";
import { proposeItem } from "../services/resale/intake.js";
import { draftListing } from "../services/resale/listings.js";
import { recordReturn, recordSale } from "../services/resale/sales.js";
import { confirmItem } from "../services/resale/stock.js";

/*
 * Made-up office and shop records for `pnpm ui:preview` only, so its pages show filled lists and
 * a record of each kind, not only empty ones. Every name begins with "Demo", every row that can
 * say so is marked as example data, and nothing is sent: no message is written or approved here
 * that a worker could pick up from this throw-away database.
 */

const DAY_MS = 86_400_000;

type Answer<T> = { ok: true; value: T } | { ok: false; error: unknown };

async function must<T>(what: string, answer: Promise<Answer<T>>): Promise<T> {
	const made = await answer;
	if (!made.ok)
		throw new Error(`preview rows: ${what}: ${JSON.stringify(made.error)}`);
	return made.value;
}

const line = (over: Partial<LineInput>): LineInput => ({
	item_code: "",
	description: "Labour",
	quantity: "10",
	unit: "hour",
	amount: "85.00",
	tax_class: "standard",
	markup_percent: "",
	owner_words: "",
	...over,
});

async function office(deps: ServiceDeps, clock: ManualClock): Promise<void> {
	const now = clock.now();
	const ago = (days: number) =>
		clock.set(new Date(now.getTime() - days * DAY_MS));
	/* The services read a day in the business's zone, so the seed's days are of that zone too. */
	const zone = deps.config.locale.timezone ?? "UTC";
	const day = (days: number) => {
		const date = localDate(now.getTime() + days * DAY_MS, zone);
		if (date === undefined)
			throw new Error(`preview rows: no such day in ${zone}`);
		return dateKey(date);
	};
	ago(9);
	for (const [code, description, unit, cost, price] of [
		["DEMO-DECK", "Demo cedar decking", "sqft", "4.10", "12.50"],
		["DEMO-LAB", "Demo labour", "hour", "", "85.00"],
	] as const)
		await must(
			"price book",
			savePriceBookItem(deps, {
				code,
				description,
				unit,
				cost,
				price,
				tax_class: "standard",
			}),
		);
	const [person] = await deps.db
		.insert(contacts)
		.values({
			fullName: "Demo Customer Four",
			phoneE164: "+12025550104",
			phoneOwnership: "stated",
			isSeeded: true,
		})
		.returning({ id: contacts.id });
	const contact_id = person?.id ?? "";
	const [asked] = await deps.db
		.insert(leads)
		.values({
			contactId: contact_id,
			kind: "construction",
			jobType: "Demo cedar deck",
			locationText: "12 Sample Street",
			timingText: "in spring",
			isSeeded: true,
		})
		.returning({ id: leads.id });
	const draft = (title: string) =>
		must(
			"estimate",
			draftEstimate(
				deps,
				{
					contact_id,
					lead_id: asked?.id ?? "",
					product_request_id: "",
					title,
					notes: "Made up for the preview.",
					valid_until: day(30),
					lines: [
						line({
							item_code: "DEMO-DECK",
							description: "",
							quantity: "120",
							unit: "",
							amount: "",
						}),
						line({}),
					],
				},
				OWNER_PAGE,
			),
		);
	const taken = await draft("Demo cedar deck");
	const seen = {
		estimate_id: taken.estimate_id,
		version: 1,
		total_minor: 235000,
	};
	await must("approve", stepEstimate(deps, { ...seen, to: "approved" }));
	await must(
		"send",
		sendEstimate(deps, { ...seen, channel: "paper", by_owner: true }),
	);
	ago(5);
	await must("accept", stepEstimate(deps, { ...seen, to: "accepted" }));
	const { job_id } = await must(
		"job",
		openJobFromEstimate(deps, { estimate_id: taken.estimate_id }),
	);
	ago(2);
	await draft("Demo back steps");
	const order = await must(
		"change order",
		draftChangeOrder(
			deps,
			{
				job_id,
				title: "Demo extra step",
				lines: [
					line({
						description: "Demo step",
						quantity: "1",
						unit: "each",
						amount: "250.00",
					}),
				],
			},
			OWNER_PAGE,
		),
	);
	await must(
		"change order yes",
		stepChangeOrder(deps, {
			change_order_id: order.change_order_id,
			total_minor: 25000,
			to: "approved",
		}),
	);
	const deposit = await must(
		"deposit",
		draftDeposit(
			deps,
			{
				estimate_id: taken.estimate_id,
				amount: "500",
				percent: "",
				owner_words: "",
			},
			OWNER_PAGE,
		),
	);
	await must(
		"issue",
		issueInvoice(deps, {
			invoice_id: deposit.invoice_id,
			total_minor: 50000,
			due_on: day(7),
			channel: "paper",
			by_owner: true,
		}),
	);
	ago(1);
	await must(
		"payment",
		recordPayment(deps, {
			invoice_id: deposit.invoice_id,
			amount: "200",
			method: "cheque",
			received_on: day(-1),
		}),
	);
	await must(
		"invoice",
		draftJobInvoice(deps, {
			job_id,
			include_estimate: true,
			change_order_ids: [],
		}),
	);
	const { supplier_id } = await must(
		"supplier",
		saveSupplier(deps, {
			supplier_id: "",
			name: "Demo Lumber",
			contact_id: "",
			phone: "+12025550105",
			email: "desk@demo-lumber.test",
			notes: "",
			active: true,
		}),
	);
	await must(
		"purchase",
		draftPurchaseRequest(deps, {
			supplier_id,
			job_id,
			items: "20 boards\n2 boxes of screws",
			needed_by: day(3),
		}),
	);
	await must(
		"supplier words",
		recordSupplierWords(
			deps,
			{
				supplier_id,
				job_id,
				purchase_request_id: "",
				call_task_id: "",
				kind: "price_change",
				said: "Boards go up to $14.00 next week",
				amount: "14",
			},
			OWNER_PAGE,
		),
	);
	await must(
		"delivery",
		planDelivery(deps, {
			supplier_id,
			job_id,
			purchase_request_id: "",
			items: "Demo boards",
			day: day(1),
			from: "08:00",
			to: "12:00",
		}),
	);
	clock.set(now);
}

async function shop(deps: ServiceDeps, clock: ManualClock): Promise<void> {
	const now = clock.now();
	clock.set(new Date(now.getTime() - 3 * DAY_MS));
	const chair = await must(
		"item",
		proposeItem(deps, { owner_words: "a demo oak chair" }),
	);
	const { sku } = await must(
		"confirm",
		confirmItem(deps, {
			item_id: chair.item_id,
			sku: null,
			title: "Demo oak chair",
			category: "furniture",
			condition: "One scratch on the seat",
			measurements: "45 cm wide, 90 cm high",
			quantity: 4,
			location: "Bay 2",
			unit_cost_minor: 4321,
			list_price_minor: 12000,
			currency: "CAD",
			provenance: "Demo estate sale",
		}),
	);
	await must("proposal", proposeItem(deps, { owner_words: "a demo lamp" }));
	await must(
		"listing",
		draftListing(deps, {
			item_id: chair.item_id,
			channel: "marketplace",
			title: null,
			body: null,
		}),
	);
	const asked = await must(
		"inquiry",
		recordInquiry(deps, {
			conversation_id: null,
			sku,
			channel: "pasted",
			from: null,
			contact_id: null,
			text: "Is the demo chair still there? Would you take 100?",
			offer: {
				amount_minor: 10000,
				for: "each",
				quantity: 1,
				claimed_conditions: [],
				bundle_skus: [],
			},
		}),
	);
	await must(
		"agreement",
		proposeAgreement(deps, {
			conversation_id: asked.conversation_id,
			quantity: 1,
			unit_price_minor: 11000,
			currency: null,
		}),
	);
	clock.set(new Date(now.getTime() - DAY_MS));
	const sold = await must(
		"sale",
		recordSale(deps, {
			item_id: chair.item_id,
			product_request_id: null,
			contact_id: null,
			quantity: 1,
			unit_price_minor: 11500,
			payment_method: "cash",
			sold_at: null,
			currency: null,
			receipt: false,
		}),
	);
	await must(
		"return",
		recordReturn(deps, {
			sale_id: sold.sale_id,
			quantity: 1,
			refund_minor: 11500,
			reason: "changed_mind",
			currency: null,
		}),
	);
	await must(
		"limits",
		draftLimits(deps, {
			currency: "CAD",
			categories: {
				furniture: {
					maximum_unit_minor: 5000,
					opening_bps: 6000,
					maximum_quantity: 4,
				},
			},
		}),
	);
	await must("limits on", activateLimits(deps, 1));
	const offered = await must(
		"goods",
		addBuyLead(deps, {
			description: "Two demo stools",
			category: "furniture",
			quantity: 2,
			asking_unit_minor: 4000,
			currency: null,
			contact_id: null,
		}),
	);
	await must(
		"judged",
		judgeBuyLead(deps, { buy_lead_id: offered.buy_lead_id }),
	);
	clock.set(now);
}

async function assistant(deps: ServiceDeps): Promise<void> {
	const now = deps.clock.now();
	const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
	const [done, waiting, run] = [randomUUID(), randomUUID(), randomUUID()];
	const task = {
		conversationId: randomUUID(),
		source: "voice",
		runnerId: "preview",
		heartbeatAt: now,
	};
	await deps.db.insert(ownerAgentTasks).values([
		{
			...task,
			id: done,
			request: "Who still owes me for the demo deck?",
			state: "done",
			finalText: "Demo Customer Four owes 300.00 CAD on the deposit.",
			createdAt: at(-95),
			finishedAt: at(-94),
		},
		{
			...task,
			id: waiting,
			request: "Book Demo Customer Four for tomorrow morning.",
			state: "waiting_approval",
			createdAt: at(-20),
		},
	]);
	await deps.db.insert(ownerAgentRuns).values({
		id: run,
		taskId: waiting,
		title: "The booker",
		brief: "Made up for the preview.",
		state: "waiting_approval",
		createdAt: at(-20),
	});
	await deps.db.insert(ownerAgentApprovals).values({
		id: randomUUID(),
		taskId: waiting,
		runId: run,
		toolCallId: "preview",
		action: "book_appointment",
		payloadText: "{}",
		payloadHash: "0".repeat(16),
		payloadSha256: "0".repeat(64),
		summary: "Book a visit for Demo Customer Four tomorrow at 10:00",
		requestedById: "preview",
		createdAt: at(-19),
		expiresAt: at(60),
	});
	await deps.db.insert(ownerAgentSchedules).values({
		id: randomUUID(),
		kind: "reminder",
		text: "Ring the demo supplier about the boards",
		timezone: "America/Toronto",
		nextAt: at(26 * 60),
		createdAt: at(-60),
	});
}

/** Marks everything above that can carry the mark as example data; payments are never changed. */
async function markAsExamples(deps: ServiceDeps): Promise<void> {
	for (const table of [
		priceBookItems,
		estimates,
		changeOrders,
		invoices,
		suppliers,
		purchaseRequests,
		supplierRecords,
		deliveries,
		stockItems,
		buyLeads,
	])
		if ("isSeeded" in table)
			await deps.db.update(table as typeof estimates).set({ isSeeded: true });
}

/** Writes the made-up records. `deps.clock` is moved to each record's day and put back. */
export async function seedPreviewRows(
	base: ServiceDeps,
	clock: ManualClock,
	locale: { timezone: string; currency: string },
): Promise<void> {
	const deps: ServiceDeps = {
		...base,
		clock,
		config: parseBusinessConfig({
			business: { name: "Demo Build Co" },
			locale,
			resale: {
				listing_channels: {
					marketplace: { label: "Marketplace", title_max: 60, body_max: 400 },
				},
			},
		}),
	};
	await office(deps, clock);
	await shop(deps, clock);
	await assistant(deps);
	const now = clock.now();
	const asked = randomUUID();
	await deps.db.insert(unansweredQuestions).values({
		id: asked,
		kind: "fact",
		dedupeKey: "financing",
		label: "financing",
		firstAt: now,
		lastAt: now,
	});
	await deps.db.insert(unansweredHits).values({
		sourceKind: "tool",
		sourceId: randomUUID(),
		questionId: asked,
		at: now,
	});
	await must(
		"wording",
		createTemplateDraft(deps, {
			trigger_id: "missed_call",
			channel: "sms",
			body: STARTER_TEMPLATES.missed_call,
		}),
	);
	await markAsExamples(deps);
}

/**
 * The clock's and the sending worker's states a page can show, each written over the one before
 * it, as the two processes would write them. Before the first there is no row at all.
 */
export const CLOCK_STATES: readonly {
	readonly name: "test-mode" | "sending-on" | "late";
	write(deps: ServiceDeps, clock: ManualClock): Promise<void>;
}[] = [
	{
		name: "test-mode",
		write: (deps, clock) =>
			minutesAgo(clock, 2, async () => {
				await recordClock(deps, { ok: true });
				await recordWorker(deps, "off", { ok: true });
			}),
	},
	{
		name: "sending-on",
		write: (deps) => recordWorker(deps, "on", { ok: true }),
	},
	{
		name: "late",
		write: async (deps, clock) => {
			await minutesAgo(clock, 11, async () => {
				await recordClock(deps, { ok: true });
				await recordWorker(deps, "on", { ok: true });
			});
			await recordClock(deps, { ok: false, kind: "database" });
		},
	},
];

async function minutesAgo(
	clock: ManualClock,
	minutes: number,
	write: () => Promise<void>,
): Promise<void> {
	const now = clock.now();
	clock.set(new Date(now.getTime() - minutes * 60_000));
	await write();
	clock.set(now);
}
