import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	contacts,
	outboundMessages,
	ownerAgentApprovals,
	productRequests,
} from "../../../src/db/schema.js";
import { RUN_LIFE_MS } from "../../../src/services/follow_ups/builders_campaigns.js";
import { listApprovals } from "../../../src/services/office/approvals.js";
import type {
	ApprovalItem,
	Approvals,
} from "../../../src/services/office/approvals_types.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { DAY, must, type World } from "../follow_ups/support.js";
import { checksumDatabase } from "../http/support.js";
import {
	approvalsWorld,
	assistantLine,
	buyerRequest,
	proposedFact,
	realPort,
	waitingCampaign,
	waitingReminder,
} from "./approvals_world.js";
import { customer } from "./support.js";
import { plainDraft, waitingDocument } from "./waiting_documents.js";

/*
 * F-04, Task 6: one list of everything that waits for the owner's yes. A source that cannot be
 * read is named; it never reads as empty, and it never takes the others with it.
 */

let w: World;
let who: { contact_id: string; lead_id: string };
beforeEach(async () => {
	w = await approvalsWorld();
	who = await customer(w.deps);
});
afterEach(async () => {
	await w.close();
});

const list = (limit?: number): Promise<Approvals> =>
	listApprovals(
		w.deps,
		{ messages: realPort(w) },
		...(limit === undefined ? [] : [{ limit }]),
	);
const names = (items: readonly ApprovalItem[]) =>
	items.map((item) => [item.kind, item.group]);
const ids = (items: readonly ApprovalItem[]) => items.map((item) => item.id);
async function item(id: string): Promise<ApprovalItem> {
	const found = (await list()).items.find((one) => one.id === id);
	if (found === undefined) throw new Error("not listed");
	return found;
}
const minute = () => w.advance(60_000);

/** One of each kind, in an order no sort would leave as it is. */
async function oneOfEach() {
	const assistant = await assistantLine(w, {
		expiresAt: new Date(w.now().getTime() + DAY),
	});
	minute();
	const plain = await plainDraft(w.deps, who.contact_id, "First words");
	minute();
	const reminder = await waitingReminder(w);
	minute();
	const estimate = await waitingDocument(w.deps, "estimate", who);
	minute();
	const buyer = await buyerRequest(w);
	minute();
	const campaign = await waitingCampaign(w);
	minute();
	const fact = await proposedFact(w);
	minute();
	const late = await plainDraft(w.deps, who.contact_id, "Last words");
	minute();
	return { assistant, plain, reminder, estimate, buyer, campaign, fact, late };
}

describe("what is listed", () => {
	test("nothing waits: an empty list, nothing failed", async () => {
		expect(await list()).toEqual({
			items: [],
			total: 0,
			failed: [],
			may_be_more: false,
		});
	});

	// Catches: one order over everything; newest first; a follow-up or a buyer request taken for a
	// plain message; the service's own order kept (proposals come newest first).
	test("money first, then messages, then the assistant; oldest first in each", async () => {
		const made = await oneOfEach();
		const { items, total, failed, may_be_more } = await list();
		expect(failed).toEqual([]);
		expect(may_be_more).toBe(false);
		expect(total).toBe(8);
		expect(names(items)).toEqual([
			["follow_up", 0],
			["message", 0],
			["buyer_request", 0],
			["message", 1],
			["campaign", 1],
			["proposed_fact", 1],
			["message", 1],
			["assistant", 2],
		]);
		expect(ids(items)).toEqual([
			made.reminder.queue_id,
			made.estimate.message_id,
			made.buyer,
			made.plain,
			made.campaign,
			made.fact,
			made.late,
			made.assistant,
		]);
	});

	test("every kind of document carries money first; made at one moment, by id", async () => {
		const plain = await plainDraft(w.deps, who.contact_id, "Older than all");
		minute();
		const carried: string[] = [];
		for (const kind of [
			"estimate",
			"change_order",
			"invoice",
			"purchase_request",
		] as const)
			carried.push((await waitingDocument(w.deps, kind, who)).message_id);
		const { items } = await list();
		expect(names(items)).toEqual([
			["message", 0],
			["message", 0],
			["message", 0],
			["message", 0],
			["message", 1],
		]);
		expect(ids(items)).toEqual([...carried.sort(), plain]);
	});

	// What the owner reads of each, and what becomes of it without an answer.
	test("each says what happens if nothing is done, and when it lapses", async () => {
		const made = await oneOfEach();
		const campaign = await item(made.campaign);
		expect(await item(made.plain)).toMatchObject({
			if_nothing: "It waits here and does not go out.",
			expires_at: null,
			link: null,
			assistant_asks: false,
		});
		expect((await item(made.estimate.message_id)).if_nothing).toBe(
			"It waits here and does not go out.",
		);
		const reminder = await item(made.reminder.queue_id);
		expect(reminder.if_nothing).toMatch(/^It waits here\./);
		expect(reminder.expires_at).toBeInstanceOf(Date);
		expect(campaign.if_nothing).toMatch(/^It lapses/);
		expect(campaign.expires_at?.getTime()).toBe(
			campaign.created_at.getTime() + RUN_LIFE_MS,
		);
		for (const [id, link] of [
			[made.buyer, "/resale"],
			[made.fact, "/unanswered"],
		] as const)
			expect(await item(id)).toMatchObject({
				if_nothing: "It waits.",
				expires_at: null,
				link,
			});
		const assistant = await item(made.assistant);
		expect(assistant.if_nothing).toMatch(/^It lapses/);
		expect(assistant.link).toBe("/assistant");
		expect(assistant.expires_at?.getTime()).toBe(
			assistant.created_at.getTime() + DAY,
		);
		for (const one of (await list()).items)
			expect(one.if_nothing).not.toMatch(/\d{4}-\d{2}-\d{2}T|undefined|null/);
	});

	// Field names of each kind are the implementer's; that the words and the address are there is not.
	test("a message has its exact words, its whole address, its hash and its document", async () => {
		const made = await oneOfEach();
		const read = async (id: string) => JSON.stringify(await item(id));
		const plain = await read(made.plain);
		expect(plain).toContain('"First words"');
		expect(plain).toContain("+14165550123");
		expect(plain).toMatch(/"content_sha256":"[0-9a-f]{64}"/);
		expect(await read(made.estimate.message_id)).toContain(
			made.estimate.document_id,
		);
		const reminder = await read(made.reminder.queue_id);
		expect(reminder).toContain(made.reminder.phone);
		expect(reminder).toMatch(/"payload_sha256":"[0-9a-f]{64}"/);
		const campaign = await read(made.campaign);
		for (const text of ["cedar fencing", "Casey Audience", "{{announcement}}"])
			expect(campaign).toContain(text);
		expect(await read(made.assistant)).toContain("Open the calendar");
	});

	test("reading writes nothing", async () => {
		await oneOfEach();
		const before = await checksumDatabase(w.deps);
		await list();
		await list(5);
		await listApprovals(w.deps, {});
		expect(await checksumDatabase(w.deps)).toEqual(before);
	});

	// Catches: the first rows of each source taken before they are put in order; the total of what
	// is shown.
	test("a limit takes the first of the whole order, and the total counts all", async () => {
		const made = await oneOfEach();
		const five = await list(5);
		expect(ids(five.items)).toEqual([
			made.reminder.queue_id,
			made.estimate.message_id,
			made.buyer,
			made.plain,
			made.campaign,
		]);
		expect(five.total).toBe(8);
		// What a limit leaves out is in the total; this says that a source was not read to its end.
		expect(five.may_be_more).toBe(false);
		expect((await list(0)).items).toEqual([]);
		expect((await list(100)).items).toHaveLength(8);
	});

	test("what is answered is not listed any more", async () => {
		const made = await oneOfEach();
		const port = realPort(w);
		const plain = (await port.list()).find((m) => m.id === made.plain);
		await must(
			port.drop({
				message_id: made.plain,
				content_sha256: plain?.content_sha256 ?? "",
				document: null,
			}),
		);
		const { items, total } = await list();
		expect(ids(items)).not.toContain(made.plain);
		expect(total).toBe(7);
	});
});

describe("what the assistant also asks about is there once (C8)", () => {
	const ASKS = [
		["outgoing_release", "message_id"],
		["outgoing_drop", "message_id"],
		["release_message", "queue_id"],
		["drop_message", "queue_id"],
		["start_campaign", "campaign_id"],
		["cancel_campaign", "campaign_id"],
	] as const;
	const target = async (field: (typeof ASKS)[number][1]) =>
		field === "message_id"
			? plainDraft(w.deps, who.contact_id, "Words")
			: field === "queue_id"
				? (await waitingReminder(w)).queue_id
				: waitingCampaign(w);
	const payload = (field: string, id: unknown) =>
		JSON.stringify({ [field]: id, note: "as the registry writes it" });

	// Catches: the item dropped in place of the line (it could then not be answered here), one action
	// forgotten, and a line about something else swallowed.
	test.each(ASKS)(
		"%s about a listed item: one item, marked; about another: its own line",
		async (action, field) => {
			const id = await target(field);
			await assistantLine(w, { action, payloadText: payload(field, id) });
			const about = await list();
			expect(ids(about.items)).toEqual([id]);
			expect(about.total).toBe(1);
			expect(about.items[0]?.assistant_asks).toBe(true);
			const other = await assistantLine(w, {
				action,
				payloadText: payload(field, randomUUID()),
			});
			const both = await list();
			expect(ids(both.items)).toEqual([id, other]);
			expect(both.total).toBe(2);
		},
	);

	// Catches: any id anywhere taken for this item's.
	test("another action, another field, or the id of another kind: its own line, nothing marked", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "Words");
		const own = [
			await assistantLine(w, {
				action: "send_text",
				payloadText: payload("message_id", id),
			}),
			await assistantLine(w, {
				action: "outgoing_release",
				payloadText: payload("queue_id", id),
			}),
			await assistantLine(w, {
				action: "release_message",
				payloadText: payload("queue_id", id),
			}),
			await assistantLine(w, {
				action: "start_campaign",
				payloadText: payload("campaign_id", id),
			}),
		];
		const { items } = await list();
		expect(items[0]).toMatchObject({ id, assistant_asks: false });
		expect(ids(items).slice(1).sort()).toEqual(own.sort());
	});

	test.each([
		"not json",
		"[]",
		"null",
		"7",
		"",
		'"text"',
		'{"message_id":7}',
		'{"message_id":null}',
		'{"message_id":["x"]}',
		'{"args":{"message_id":"x"}}',
		'{"__proto__":{"message_id":"x"}}',
	])(
		"a payload that cannot be read (%s) keeps its own line and stops nothing",
		async (payloadText) => {
			const id = await plainDraft(w.deps, who.contact_id, "Words");
			const line = await assistantLine(w, {
				action: "outgoing_release",
				payloadText,
			});
			const { items, failed } = await list();
			expect(failed).toEqual([]);
			expect(ids(items)).toEqual([id, line]);
			expect(items[0]?.assistant_asks).toBe(false);
		},
	);

	// Catches: a mark, or a hidden line, from a question nobody is asking any more.
	test("an answered or lapsed line is not listed, and marks nothing", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "Words");
		for (const over of [
			{ state: "approved" },
			{ state: "declined" },
			{ expiresAt: w.now() },
			{ expiresAt: new Date(w.now().getTime() - 1) },
		])
			await assistantLine(w, {
				action: "outgoing_release",
				payloadText: payload("message_id", id),
				...over,
			});
		const { items } = await list();
		expect(ids(items)).toEqual([id]);
		expect(items[0]?.assistant_asks).toBe(false);
	});

	// When the item itself cannot be read, the line must not be hidden behind it.
	test("the messages cannot be read: the assistant's line about one stands on its own", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "Words");
		const line = await assistantLine(w, {
			action: "outgoing_release",
			payloadText: payload("message_id", id),
		});
		const { items, failed } = await listApprovals(w.deps, {});
		expect(failed).toEqual(["messages"]);
		expect(ids(items)).toEqual([line]);
	});

	// A limit is put on the list after that, not before.
	test("marked whatever the limit", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "Words");
		await assistantLine(w, {
			action: "outgoing_drop",
			payloadText: payload("message_id", id),
		});
		const one = await list(1);
		expect(one.total).toBe(1);
		expect(one.items).toMatchObject([{ id, assistant_asks: true }]);
	});

	test("two lines about one item: one item", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "Words");
		for (const action of ["outgoing_drop", "outgoing_release"])
			await assistantLine(w, {
				action,
				payloadText: payload("message_id", id),
			});
		expect(ids((await list()).items)).toEqual([id]);
		expect(await w.deps.db.select().from(ownerAgentApprovals)).toHaveLength(2);
	});
});

describe("a source that cannot be read", () => {
	const gone = (table: string) => async () => {
		await w.deps.db.execute(
			sql.raw(`alter table ${table} rename to ${table}_gone`),
		);
	};
	const KIND = {
		messages: "message",
		"automatic messages": "follow_up",
		campaigns: "campaign",
		"buyer requests": "buyer_request",
		"new facts": "proposed_fact",
		"the assistant": "assistant",
	} as const;
	const BREAK: Readonly<Record<string, () => Promise<void>>> = {
		messages: gone("outbound_messages"),
		"automatic messages": gone("follow_up_queue"),
		campaigns: gone("campaign_runs"),
		"buyer requests": gone("product_requests"),
		"new facts": gone("fact_proposals"),
		"the assistant": gone("owner_agent_approvals"),
	};

	// Catches: one try around them all, a failure read as "nothing waits", and a page that does not
	// open.
	test.each(Object.entries(BREAK))(
		"%s: named as failed, the rest is listed",
		async (name, breakIt) => {
			await oneOfEach();
			const before = (await list()).items;
			await breakIt();
			const { items, total, failed } = await list();
			expect(failed).toEqual([name]);
			const left = before.filter(
				(one) => one.kind !== KIND[name as keyof typeof KIND],
			);
			expect(ids(items)).toEqual(ids(left));
			expect(total).toBe(left.length);
		},
	);

	test("no port: messages failed, never an empty list", async () => {
		await plainDraft(w.deps, who.contact_id, "Words");
		const { items, failed } = await listApprovals(w.deps, {});
		expect(failed).toEqual(["messages"]);
		expect(items).toEqual([]);
	});

	test("a port that fails at once, or later, is named without its own words", async () => {
		const buyer = await buyerRequest(w);
		for (const listing of [
			() => Promise.reject(new Error("said by Pat Example: +14165550123")),
			() => {
				throw new Error("said by Pat Example: +14165550123");
			},
		]) {
			const result = await listApprovals(w.deps, {
				messages: { ...realPort(w), list: listing },
			});
			expect(result.failed).toEqual(["messages"]);
			expect(ids(result.items)).toEqual([buyer]);
			expect(JSON.stringify(result)).not.toContain("Pat Example");
		}
	});

	// Catches: a message shown as if it had no document because the documents could not be read. A
	// yes to it would then be a yes to money nobody was shown.
	test.each(["estimates", "change_orders", "invoices", "purchase_requests"])(
		"the documents cannot be read (%s): no message is listed without its document",
		async (table) => {
			await plainDraft(w.deps, who.contact_id, "Words");
			await waitingDocument(w.deps, "estimate", who);
			const buyer = await buyerRequest(w);
			await gone(table)();
			const { items, failed } = await list();
			expect(failed).toContain("messages");
			expect(items.filter((one) => one.kind === "message")).toEqual([]);
			expect(ids(items)).toContain(buyer);
		},
	);

	test("everything at once: six names, no item, no throw", async () => {
		await oneOfEach();
		for (const breakIt of Object.values(BREAK)) await breakIt();
		const { items, total, failed } = await list();
		expect([...failed].sort()).toEqual(Object.keys(BREAK).sort());
		expect([items.length, total]).toEqual([0, 0]);
	});
});

describe("odd records", () => {
	const raw = (over: Partial<typeof outboundMessages.$inferInsert> = {}) =>
		w.deps.db.insert(outboundMessages).values({
			channel: "sms",
			toAddress: "+14165550199",
			template: "owner_draft",
			body: "Words",
			status: "pending_approval",
			idempotencyKey: randomUUID(),
			createdAt: w.now(),
			...over,
		});

	test("a message of nobody, of a nameless one, 4,000 characters of markup: listed as they are", async () => {
		const markup = `<script>alert(1)</script>${"<b>".repeat(1325)}`;
		await raw({ body: markup });
		await w.deps.db
			.update(contacts)
			.set({ fullName: null })
			.where(eq(contacts.id, who.contact_id));
		const nameless = await plainDraft(w.deps, who.contact_id, "Words");
		const { items, failed } = await list();
		expect(failed).toEqual([]);
		expect(items).toHaveLength(2);
		expect(ids(items)).toContain(nameless);
		expect(
			items.some((one) =>
				JSON.stringify(one).includes(JSON.stringify(markup).slice(1, -1)),
			),
		).toBe(true);
	});

	test("after the customer is erased the list stands", async () => {
		const made = await oneOfEach();
		await deleteContactData(w.deps, who.contact_id, "owner");
		const { items, failed } = await list();
		expect(failed).toEqual([]);
		expect(ids(items)).toContain(made.campaign);
		expect(ids(items)).toContain(made.reminder.queue_id);
	});

	test("two hundred and one messages: two hundred are listed, the oldest first", async () => {
		for (let i = 0; i < 201; i++)
			await raw({
				body: `Words ${i}`,
				createdAt: new Date(w.now().getTime() - i * 1000),
			});
		const { items, total, may_be_more } = await list();
		expect(may_be_more).toBe(true);
		expect(items).toHaveLength(200);
		expect(total).toBeGreaterThanOrEqual(200);
		const at = items.map((one) => one.created_at.getTime());
		expect(at).toEqual([...at].sort((a, b) => a - b));
		expect((await list(5)).items).toHaveLength(5);
	});

	// Catches: the messages' own end looked at alone.
	test("the assistant's lines and buyer requests past what is read: there may be more", async () => {
		expect((await list()).may_be_more).toBe(false);
		for (let i = 0; i < 51; i++) await assistantLine(w);
		expect((await list()).may_be_more).toBe(true);
		await w.deps.db.delete(ownerAgentApprovals);
		expect((await list()).may_be_more).toBe(false);
		const one = await buyerRequest(w);
		const [row] = await w.deps.db
			.select()
			.from(productRequests)
			.where(eq(productRequests.id, one));
		if (row === undefined) throw new Error("no request");
		await w.deps.db
			.insert(productRequests)
			.values(
				Array.from({ length: 200 }, () => ({ ...row, id: randomUUID() })),
			);
		expect((await list()).may_be_more).toBe(true);
	});
});
