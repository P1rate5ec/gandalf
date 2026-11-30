import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	followUpQueue,
	outboundApprovals,
	outboundMessages,
} from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { setExtraSwitch } from "../../../src/services/follow_ups/owner_switches.js";
import {
	listWaitingFollowUps,
	MAX_WAITING_FOLLOW_UPS,
} from "../../../src/services/follow_ups/waiting.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import { issueInvoice } from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { listWaitingMessages } from "../../../src/services/owner/outbound_approval.js";
import {
	approved,
	contactWith,
	must,
	queue,
	type World,
} from "../follow_ups/support.js";
import { approvalsWorld, realPort } from "../office/approvals_world.js";
import { customer, ownerLine } from "../office/support.js";
import { plainDraft } from "../office/waiting_documents.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "./support.js";

/*
 * m-1, the gaps (M1-Q2). A card-shaped address (D-116) is not shown, and no yes to it is taken
 * from a form: not from the page, and not from a form sent by hand, whether or not the item is
 * among those the page lists. Every name, number and address is made up.
 */

const NOT_SHOWN = "a number not shown (it may be a card number)";
const CANNOT =
	"Its address may be a card number, so it cannot be approved here.";
/** The most messages the port gives (src/services/owner/outbound_approval.ts). */
const MOST_MESSAGES = 200;
const WORDS = "About the deck boards.";
/*
 * A reminder goes only to a number the phone library calls valid, so the usual test cards cannot
 * be one. This one is: 13 digits that pass the Luhn check (mayBeCard), made up.
 */
const PHONE_CARD = "+4915735797008";

let w: World;
let app: FastifyInstance;

beforeEach(async () => {
	w = await approvalsWorld();
	app = buildAdminApp({
		services: w.deps,
		login: await buildFixtureLogin(),
		messages: realPort(w),
	});
	await app.ready();
});
afterEach(async () => {
	await app.close();
	await w.close();
});

type Form = Record<string, string>;

const get = (url: string) =>
	app.inject({ method: "GET", url, headers: { authorization: GOOD_AUTH } });
const post = (path: string, fields: Form) =>
	app.inject({
		method: "POST",
		url: `/approvals/${path}`,
		headers: {
			authorization: GOOD_AUTH,
			"content-type": "application/x-www-form-urlencoded",
			...OWN_ORIGIN,
		},
		payload: new URLSearchParams(fields).toString(),
	});

function formsOf(body: string) {
	return [...body.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].map((m) => {
		const fields: Form = {};
		for (const [, tag = ""] of (m[2] ?? "").matchAll(/<input\b([^>]*)>/g)) {
			const name = /\bname="([^"]*)"/.exec(tag)?.[1];
			if (name !== undefined)
				fields[name] = /\bvalue="([^"]*)"/.exec(tag)?.[1] ?? "";
		}
		return {
			action: /\baction="([^"]*)"/.exec(m[1] ?? "")?.[1] ?? "",
			fields,
		};
	});
}
const formFor = (body: string, action: string, id: string): Form => {
	const form = formsOf(body).find(
		(one) => one.action === action && one.fields.id === id,
	);
	if (form === undefined) throw new Error(`no ${action} form`);
	return form.fields;
};
const actionsFor = (body: string, id: string) =>
	formsOf(body)
		.filter((one) => one.fields.id === id)
		.map((one) => one.action)
		.sort();

/** Tags hold ids. What is left is what a person can read. */
const readable = (html: string) => html.replace(/<[^>]*>/g, " ");

/** The 4-digit runs of the address that can be read in the page. */
function runsRead(page: string, address: string): string[] {
	const digits = address.replace(/\D/g, "");
	const text = readable(page);
	const found = new Set<string>();
	for (let i = 0; i <= digits.length - 4; i++) {
		const run = digits.slice(i, i + 4);
		if (text.includes(run)) found.add(run);
	}
	return [...found];
}

const CARDS: [string, string][] = [
	["16 digits", "+4111111111111111"],
	["spaced", "+4111 1111 1111 1111"],
	["13 digits", "+4222222222222"],
	["19 digits", "+4111111111111111110"],
];

async function draftTo(
	address: string,
	channel: "sms" | "email" = "sms",
	fullName: string | null = "Ada Owner",
): Promise<string> {
	const who = await customer(w.deps, {
		fullName,
		phoneE164: channel === "sms" ? address : null,
		phoneOwnership: channel === "sms" ? "caller_id" : null,
		email: channel === "email" ? address : "ada@example.test",
	});
	return plainDraft(w.deps, who.contact_id, WORDS, channel);
}

/** An invoice reminder that waits for a yes, to this number. */
async function reminderTo(phoneE164: string): Promise<string> {
	const person = await contactWith(w, "service", {
		fullName: "Robin Payer",
		phoneE164,
	});
	const made = await must(
		draftInvoiceFromLines(
			w.deps,
			{
				contact_id: person.id,
				job_id: "",
				kind: "other",
				title: "Deck",
				lines: [ownerLine()],
			},
			OWNER_PAGE,
		),
	);
	await must(
		issueInvoice(w.deps, {
			invoice_id: made.invoice_id,
			total_minor: made.total_minor,
			due_on: w.now().toISOString().slice(0, 10),
			channel: "paper",
		}),
	);
	await approved(w, "invoice_due");
	await must(
		setExtraSwitch(w.deps, { item_id: "invoice_reminders", enabled: true }),
	);
	await w.run();
	const row = (await queue(w)).find((r) => r.contactId === person.id);
	if (row?.state !== "pending_approval") throw new Error("no reminder waits");
	return row.id;
}

const statusOf = async (id: string) =>
	(
		await w.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id))
	)[0]?.status;
const approvalsOf = async (id: string) =>
	(
		await w.deps.db
			.select()
			.from(outboundApprovals)
			.where(eq(outboundApprovals.messageId, id))
	).length;
const stateOf = async (id: string) =>
	(await queue(w)).find((r) => r.id === id)?.state;

describe("a yes sent by hand to a card-shaped address", () => {
	test.each(CARDS)(
		"message, %s: 422 with the page's words, nothing approved, no digits",
		async (_label, address) => {
			const id = await draftTo(address);
			const page = (await get("/approvals")).body;
			// The page gives no Approve, so the fields are the Decline form's.
			const fields = formFor(page, "/approvals/message/drop", id);
			const done = await post("message/approve", fields);
			expect({
				status: done.statusCode,
				words: done.body.includes(CANNOT),
				runs: runsRead(done.body, address),
				row: await statusOf(id),
				approvals: await approvalsOf(id),
			}).toEqual({
				status: 422,
				words: true,
				runs: [],
				row: "pending_approval",
				approvals: 0,
			});
		},
	);

	test("follow-up: 422 with the page's words, nothing approved, no digits", async () => {
		const address = PHONE_CARD;
		const id = await reminderTo(address);
		const page = (await get("/approvals")).body;
		const fields = formFor(page, "/approvals/follow-up/decline", id);
		const done = await post("follow-up/approve", fields);
		expect({
			status: done.statusCode,
			words: done.body.includes(CANNOT),
			runs: runsRead(done.body, address),
			row: await stateOf(id),
		}).toEqual({
			status: 422,
			words: true,
			runs: [],
			row: "pending_approval",
		});
	});
});

describe("the follow-up card and its answered row", () => {
	test("the card: not-shown line, no Approve, Decline stays", async () => {
		const address = PHONE_CARD;
		const id = await reminderTo(address);
		const { body } = await get("/approvals");
		expect({
			phrase: body.includes(NOT_SHOWN),
			why: body.includes(CANNOT),
			runs: runsRead(body, address),
			actions: actionsFor(body, id),
		}).toEqual({
			phrase: true,
			why: true,
			runs: [],
			actions: ["/approvals/follow-up/decline"],
		});
	});

	test("Lately answered: a declined follow-up row holds none of the number", async () => {
		const address = PHONE_CARD;
		const id = await reminderTo(address);
		const fields = formFor(
			(await get("/approvals")).body,
			"/approvals/follow-up/decline",
			id,
		);
		await post("follow-up/decline", fields);
		const { body } = await get("/approvals");
		const at = body.indexOf("Lately answered");
		const section = at < 0 ? "" : body.slice(at, body.indexOf("</main>"));
		expect({
			row: section.includes("Declined"),
			runs: runsRead(section, address),
		}).toEqual({ row: true, runs: [] });
	});
});

/*
 * The change-words page names who the words go to: the person's name, or the address when there
 * is no name. It is a page of this surface too.
 */
describe("the change-words page", () => {
	test("a card-shaped number of a person with no name is not shown", async () => {
		const address = "+4111111111111111";
		const id = await draftTo(address, "sms", null);
		const { statusCode, body } = await get(`/approvals/message/${id}`);
		expect({
			status: statusCode,
			runs: runsRead(body, address),
		}).toEqual({ status: 200, runs: [] });
	});

	test("an ordinary number of a person with no name stays", async () => {
		const address = "+14165550100";
		const id = await draftTo(address, "sms", null);
		const { body } = await get(`/approvals/message/${id}`);
		expect(body).toContain(address);
	});
});

/*
 * Past the list cap. Both lists are oldest first and stop at 200, so the item that is not listed
 * is the newest: 200 older ones wait ahead of it. Its form fields are read while it is still
 * listed, as from a page left open.
 */
describe("an item past the list cap still gets the card check", () => {
	test("message: the 201st is refused and stays waiting", async () => {
		const address = "+4111111111111111";
		const id = await draftTo(address);
		const fields = formFor(
			(await get("/approvals")).body,
			"/approvals/message/drop",
			id,
		);
		const [row] = await w.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id));
		if (row === undefined) throw new Error("no row");
		await w.deps.db.insert(outboundMessages).values(
			Array.from({ length: MOST_MESSAGES }, (_, i) => ({
				...row,
				id: randomUUID(),
				toAddress: "+14165550100",
				idempotencyKey: `older-${i}`,
				createdAt: new Date(row.createdAt.getTime() - (i + 1) * 1_000),
			})),
		);
		const listed = await listWaitingMessages(w.deps);
		expect(listed).toHaveLength(MOST_MESSAGES);
		expect(listed.map((one) => one.id)).not.toContain(id);

		const done = await post("message/approve", fields);
		expect({
			status: done.statusCode,
			row: await statusOf(id),
			approvals: await approvalsOf(id),
		}).toEqual({ status: 422, row: "pending_approval", approvals: 0 });
	});

	test("follow-up: the 201st is refused and stays waiting", async () => {
		const address = PHONE_CARD;
		const id = await reminderTo(address);
		const fields = formFor(
			(await get("/approvals")).body,
			"/approvals/follow-up/decline",
			id,
		);
		const [row] = await w.deps.db
			.select()
			.from(followUpQueue)
			.where(eq(followUpQueue.id, id));
		if (row === undefined) throw new Error("no row");
		await w.deps.db.insert(followUpQueue).values(
			Array.from({ length: MAX_WAITING_FOLLOW_UPS }, (_, i) => ({
				...row,
				id: randomUUID(),
				idempotencyKey: `older-${i}`,
				createdAt: new Date(row.createdAt.getTime() - (i + 1) * 1_000),
			})),
		);
		const listed = await listWaitingFollowUps(w.deps);
		expect(listed).toHaveLength(MAX_WAITING_FOLLOW_UPS);
		expect(listed.map((one) => one.queue_id)).not.toContain(id);

		const done = await post("follow-up/approve", fields);
		expect({
			status: done.statusCode,
			words: done.body.includes(CANNOT),
			row: await stateOf(id),
		}).toEqual({ status: 422, words: true, row: "pending_approval" });
	});
});

describe("guards: an ordinary address is approved as before", () => {
	test.each([
		["sms", "+14165550100"],
		["email", "ada@example.test"],
	] as const)("message by %s", async (channel, address) => {
		const id = await draftTo(address, channel);
		const fields = formFor(
			(await get("/approvals")).body,
			"/approvals/message/approve",
			id,
		);
		const done = await post("message/approve", fields);
		expect({
			status: done.statusCode,
			row: await statusOf(id),
			approvals: await approvalsOf(id),
		}).toEqual({ status: 303, row: "approved", approvals: 1 });
	});

	test("follow-up", async () => {
		const id = await reminderTo("+14165550100");
		const fields = formFor(
			(await get("/approvals")).body,
			"/approvals/follow-up/approve",
			id,
		);
		const done = await post("follow-up/approve", fields);
		expect(done.statusCode).toBe(303);
		expect(await stateOf(id)).not.toBe("pending_approval");
	});
});
