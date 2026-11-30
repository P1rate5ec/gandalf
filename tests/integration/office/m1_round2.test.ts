import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	announcements,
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
	productRequests,
	products,
	stockItems,
	stockSales,
	tasks,
} from "../../../src/db/schema.js";
import {
	alertFacts,
	buyLeadFacts,
	callFacts,
	campaignFacts,
	contactFacts,
	type Facts,
	itemFacts,
	jobFacts,
	leadFacts,
	listingFacts,
	queuedFacts,
	requestFacts,
	requestLine,
	saleFacts,
	taskFacts,
	visitFacts,
} from "../../../src/services/owner/approval_facts.js";
import type { World } from "../follow_ups/support.js";
import { approvalsWorld } from "./approvals_world.js";

/*
 * m-1 round 2, item 2 (invariant 6): every record reader in src/services/owner/approval_facts.ts
 * hands its facts to the owner agent, an approval or a page. When a text field it passes on holds
 * a card number, the facts it returns hold no 4-digit run of it. The readers, fifteen:
 *
 *   contactFacts, leadFacts, jobFacts, visitFacts, taskFacts, callFacts, alertFacts, queuedFacts,
 *   campaignFacts, requestFacts, requestLine, itemFacts, listingFacts, saleFacts, buyLeadFacts.
 *
 * queuedFacts masks today (a guard). campaignFacts passes on no free text (trigger_id is a key
 * of the config); its guard puts the card in the announcement it was made from. Every name,
 * number and address is made up; the cards are published test numbers.
 */

const CARDS: [string, string][] = [
	["16 digits", "4111111111111111"],
	["spaced", "4111 1111 1111 1111"],
	["13 digits", "4222222222222"],
	["19 digits", "4111111111111111110"],
];
const ORDINARY_PHONE = "+14165550100";

const IDS =
	/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{64}\b/g;

/** The 4-digit runs of a number that stand in a text; ids and hashes are left out. */
function runsIn(text: string, number: string): string[] {
	const digits = number.replace(/\D/g, "");
	const bare = text.replace(IDS, " ");
	const found = new Set<string>();
	for (let i = 0; i <= digits.length - 4; i++) {
		const run = digits.slice(i, i + 4);
		if (bare.includes(run)) found.add(run);
	}
	return [...found];
}

let w: World;
beforeAll(async () => {
	w = await approvalsWorld();
});
afterAll(async () => {
	await w.close();
});

/**
 * What a reader is given: `text(field)` is a text field it passes on, and `address` an address
 * it passes on. Each returns the record's id.
 */
interface Fill {
	text(field: string): string;
	readonly address: string;
}
type Make = (fill: Fill) => Promise<string>;

const one = <T>(rows: readonly T[]): T => {
	const [row] = rows;
	if (row === undefined) throw new Error("no row");
	return row;
};

async function person(fill: Fill): Promise<string> {
	return one(
		await w.deps.db
			.insert(contacts)
			.values({ fullName: fill.text("name") })
			.returning({ id: contacts.id }),
	).id;
}

async function lead(fill: Fill, contactId: string): Promise<string> {
	return one(
		await w.deps.db
			.insert(leads)
			.values({
				contactId,
				kind: "construction",
				jobType: fill.text("job type"),
				details: fill.text("details"),
			})
			.returning({ id: leads.id }),
	).id;
}

async function task(fill: Fill, contactId: string | null): Promise<string> {
	return one(
		await w.deps.db
			.insert(tasks)
			.values({
				kind: "callback",
				title: fill.text("task title"),
				body: fill.text("task body"),
				contactId,
			})
			.returning({ id: tasks.id }),
	).id;
}

async function call(fill: Fill): Promise<string> {
	return one(
		await w.deps.db
			.insert(calls)
			.values({
				direction: "inbound",
				provider: "simulated",
				providerCallId: randomUUID(),
				fromE164: fill.address,
				contactId: await person(fill),
				startedAt: w.now(),
				summary: fill.text("call summary"),
				isSimulated: true,
			})
			.returning({ id: calls.id }),
	).id;
}

async function product(fill: Fill): Promise<string> {
	return one(
		await w.deps.db
			.insert(products)
			.values({
				sku: `SKU-${randomUUID()} lot ${fill.text("sku")}`,
				name: fill.text("product name"),
				listPriceCents: 2500,
				currency: "CAD",
			})
			.returning({ id: products.id }),
	).id;
}

async function request(fill: Fill): Promise<string> {
	return one(
		await w.deps.db
			.insert(productRequests)
			.values({
				contactId: await person(fill),
				productId: await product(fill),
				quantity: 2,
				kind: "hold",
				unitPriceCents: 1250,
				currency: "CAD",
			})
			.returning({ id: productRequests.id }),
	).id;
}

/** A stock item; its title, or with no title the owner's words, is what is passed on. */
async function item(fill: Fill, by: "title" | "owner words"): Promise<string> {
	const productId = await product(fill);
	return one(
		await w.deps.db
			.insert(stockItems)
			.values({
				productId,
				state: "available",
				confirmedAt: w.now(),
				title: by === "title" ? fill.text("item title") : null,
				ownerWords: by === "owner words" ? fill.text("owner words") : null,
				quantityOnHand: 3,
			})
			.returning({ id: stockItems.id }),
	).id;
}

const MAKERS: [
	string,
	(deps: World["deps"], id: string) => Promise<Facts | undefined>,
	Make,
][] = [
	["contactFacts", contactFacts, (fill) => person(fill)],
	["leadFacts", leadFacts, async (fill) => lead(fill, await person(fill))],
	[
		"jobFacts",
		jobFacts,
		async (fill) => {
			const contactId = await person(fill);
			return one(
				await w.deps.db
					.insert(jobs)
					.values({ contactId, leadId: await lead(fill, contactId) })
					.returning({ id: jobs.id }),
			).id;
		},
	],
	[
		"visitFacts",
		visitFacts,
		async (fill) =>
			one(
				await w.deps.db
					.insert(appointments)
					.values({
						contactId: await person(fill),
						// One resource of its own each: booked visits of one may not overlap.
						resourceId: `resource-${randomUUID()}`,
						startsAt: w.now(),
						endsAt: new Date(w.now().getTime() + 3_600_000),
						purpose: fill.text("purpose"),
					})
					.returning({ id: appointments.id }),
			).id,
	],
	["taskFacts", taskFacts, async (fill) => task(fill, await person(fill))],
	["callFacts", callFacts, (fill) => call(fill)],
	[
		"alertFacts",
		alertFacts,
		async (fill) =>
			one(
				await w.deps.db
					.insert(ownerAlerts)
					.values({
						kind: "emergency",
						callId: await call(fill),
						taskId: await task(fill, null),
					})
					.returning({ id: ownerAlerts.id }),
			).id,
	],
	[
		"queuedFacts (masked today)",
		queuedFacts,
		async (fill) => {
			const contactId = await person(fill);
			return one(
				await w.deps.db
					.insert(followUpQueue)
					.values({
						triggerId: "invoice_due",
						idempotencyKey: randomUUID(),
						contactRef: contactId,
						contactId,
						sourceId: randomUUID(),
						subjectId: randomUUID(),
						occurrence: "0",
						channel: "sms",
						address: fill.address,
						dueAt: w.now(),
						state: "pending_approval",
					})
					.returning({ id: followUpQueue.id }),
			).id;
		},
	],
	[
		"campaignFacts (no free text; its announcement's words)",
		campaignFacts,
		async (fill) => {
			const announcement = one(
				await w.deps.db
					.insert(announcements)
					.values({
						// Not passed on: never part of what is expected to be seen.
						subject: `Notice ${fill.address} ${fill.text("announcement")}`,
						createdBy: "owner",
					})
					.returning({ id: announcements.id }),
			);
			return one(
				await w.deps.db
					.insert(campaignRuns)
					.values({
						triggerId: "announcement",
						announcementId: announcement.id,
						audienceCount: 3,
						templates: {},
					})
					.returning({ id: campaignRuns.id }),
			).id;
		},
	],
	["requestFacts", requestFacts, (fill) => request(fill)],
	["requestLine", requestLine, (fill) => request(fill)],
	["itemFacts (its title)", itemFacts, (fill) => item(fill, "title")],
	[
		"itemFacts (the owner's words, with no title)",
		itemFacts,
		(fill) => item(fill, "owner words"),
	],
	[
		"listingFacts",
		listingFacts,
		async (fill) =>
			one(
				await w.deps.db
					.insert(listingDrafts)
					.values({
						itemId: await item(fill, "title"),
						channel: "marketplace",
						title: fill.text("listing title"),
						body: fill.text("listing body"),
						factsSha256: "0".repeat(64),
					})
					.returning({ id: listingDrafts.id }),
			).id,
	],
	[
		"saleFacts",
		saleFacts,
		async (fill) =>
			one(
				await w.deps.db
					.insert(stockSales)
					.values({
						itemId: await item(fill, "title"),
						contactId: await person(fill),
						quantity: 1,
						unitPriceMinor: 2500,
						subtotalMinor: 2500,
						taxMode: "unknown",
						currency: "CAD",
						paymentMethod: "cash",
						recordedBy: "owner",
						soldAt: w.now(),
						recordedAt: w.now(),
					})
					.returning({ id: stockSales.id }),
			).id,
	],
	[
		"buyLeadFacts (its description)",
		buyLeadFacts,
		async (fill) =>
			one(
				await w.deps.db
					.insert(buyLeads)
					.values({
						source: "owner",
						contactId: await person(fill),
						description: fill.text("offered"),
						quantity: 4,
					})
					.returning({ id: buyLeads.id }),
			).id,
	],
	[
		"buyLeadFacts (the task's words, with no description)",
		buyLeadFacts,
		async (fill) => {
			const contactId = await person(fill);
			return one(
				await w.deps.db
					.insert(buyLeads)
					.values({
						source: "call",
						contactId,
						taskId: await task(fill, contactId),
						quantity: 4,
					})
					.returning({ id: buyLeads.id }),
			).id;
		},
	],
];

/** The text fields each reader passes on today, by the maker's field names. */
const PASSED: Readonly<Record<string, readonly string[]>> = {
	contactFacts: ["name"],
	leadFacts: ["name", "job type", "details"],
	jobFacts: ["name", "details"],
	visitFacts: ["name", "purpose"],
	taskFacts: ["name", "task title", "task body"],
	callFacts: ["name", "call summary"],
	alertFacts: ["name", "call summary", "task title", "task body"],
	"queuedFacts (masked today)": ["name"],
	"campaignFacts (no free text; its announcement's words)": [],
	requestFacts: ["name", "sku", "product name"],
	requestLine: ["name", "sku", "product name"],
	"itemFacts (its title)": ["item title", "sku"],
	"itemFacts (the owner's words, with no title)": ["owner words", "sku"],
	listingFacts: ["listing title", "listing body", "item title"],
	saleFacts: ["item title", "name"],
	"buyLeadFacts (its description)": ["name", "offered"],
	"buyLeadFacts (the task's words, with no description)": ["name", "task body"],
};
const WITH_ADDRESS = ["callFacts", "alertFacts", "queuedFacts (masked today)"];

describe.each(CARDS)("a card number, %s, in a record", (_label, card) => {
	/** Every text field holds the card in words; every address is the card as a number. */
	const fill: Fill = {
		text: (field) => `${field} card ${card} on file`,
		address: `+${card.replace(/\D/g, "")}`,
	};

	test.each(MAKERS)(
		"%s: the facts hold no 4-digit run of it",
		async (_name, read, make) => {
			const id = await make(fill);
			const facts = await read(w.deps, id);
			expect(facts).toBeDefined();
			expect(runsIn(JSON.stringify(facts), card)).toEqual([]);
		},
	);
});

describe("a card-shaped phone number, valid as a phone, as an address", () => {
	const phone = "+4915735797008";
	const fill: Fill = { text: (field) => `${field} plain`, address: phone };
	test.each(MAKERS.filter(([name]) => WITH_ADDRESS.includes(name)))(
		"%s: the facts hold no 4-digit run of it",
		async (_name, read, make) => {
			const facts = await read(w.deps, await make(fill));
			expect(facts).toBeDefined();
			expect(runsIn(JSON.stringify(facts), phone)).toEqual([]);
		},
	);
});

/* Guards: ordinary words and an ordinary number are passed on as they are today. */
describe("guards: ordinary text is passed on unchanged", () => {
	test.each(MAKERS)("%s", async (name, read, make) => {
		const fill: Fill = {
			text: (field) => `${field} plain words 2024`,
			address: ORDINARY_PHONE,
		};
		const seen = JSON.stringify(await read(w.deps, await make(fill)));
		const expected = [
			...(PASSED[name] ?? []).map((field) => fill.text(field)),
			...(WITH_ADDRESS.includes(name) ? [ORDINARY_PHONE] : []),
		];
		expect(expected.filter((said) => !seen.includes(said))).toEqual([]);
	});
});
