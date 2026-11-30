import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { dropOutboundMessage } from "../../../src/services/owner/outbound_approval.js";
import { must, type World } from "../follow_ups/support.js";
import { approvalsWorld, realPort } from "../office/approvals_world.js";
import { customer } from "../office/support.js";
import { plainDraft } from "../office/waiting_documents.js";
import { buildFixtureLogin, GOOD_AUTH } from "./support.js";

/*
 * m-1. "Lately answered" prints the address in full. The follow-ups console masks it
 * (maskPhoneField / maskEmailField): a text ends as "[number ending NN]", an email as
 * "[email masked]". A card shown for a yes keeps the address, except when mayBeCard
 * (the call note's check, D-116) is true: the digits are a card-shaped Luhn number of
 * 13 to 19 digits. Then the page says the line below, no 4-digit run of the card is
 * readable, and that item has no Approve. Decline stays.
 */

const NOT_SHOWN = "a number not shown (it may be a card number)";
const EMAIL_MASK = "[email masked]";
const WORDS = "About the deck boards.";

let w: World;
let app: FastifyInstance;
const extra: FastifyInstance[] = [];

beforeEach(async () => {
	w = await approvalsWorld();
	app = buildAdminApp({
		services: w.deps,
		login: await buildFixtureLogin(),
		messages: realPort(w),
	});
	await app.ready();
	extra.push(app);
});
afterEach(async () => {
	for (const one of extra.splice(0)) await one.close();
	await w.close();
});

type Form = Record<string, string>;
type Channel = "sms" | "email";

const get = (url: string) =>
	app.inject({
		method: "GET",
		url,
		headers: { authorization: GOOD_AUTH },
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

const actionsFor = (body: string, id: string) =>
	formsOf(body)
		.filter((one) => one.fields.id === id)
		.map((one) => one.action)
		.sort();

/** Tags hold ids. What is left is what a person can read. */
const readable = (html: string) => html.replace(/<[^>]*>/g, " ");

const runsOf = (address: string): string[] => {
	const digits = address.replace(/\D/g, "");
	const found = new Set<string>();
	for (let i = 0; i <= digits.length - 4; i++)
		found.add(digits.slice(i, i + 4));
	return [...found];
};

const seen = (page: string, address: string) => {
	const text = readable(page);
	return {
		phrase: page.includes(NOT_SHOWN),
		address: page.includes(address),
		runs: runsOf(address).filter((run) => text.includes(run)),
	};
};

async function draft(
	channel: Channel,
	address: string,
): Promise<{ id: string; body: string }> {
	const who = await customer(w.deps, {
		fullName: "Ada Owner",
		phoneE164: channel === "sms" ? address : null,
		phoneOwnership: channel === "sms" ? "caller_id" : null,
		email: channel === "email" ? address : "ada@example.test",
	});
	const id = await plainDraft(w.deps, who.contact_id, WORDS, channel);
	const { statusCode, body } = await get("/approvals");
	expect(statusCode).toBe(200);
	return { id, body };
}

async function lately(channel: Channel, address: string): Promise<string> {
	const { id } = await draft(channel, address);
	await must(dropOutboundMessage(w.deps, { message_id: id, by: "owner" }));
	const { body } = await get("/approvals");
	const at = body.indexOf("Lately answered");
	return at < 0 ? "" : body.slice(at, body.indexOf("</main>"));
}

describe("Lately answered", () => {
	test("a text number is masked as the console masks it", async () => {
		const address = "+14165550100";
		const section = await lately("sms", address);
		expect({
			row: section.includes("Declined"),
			masked: section.includes("[number ending 00]"),
			address: section.includes(address),
		}).toEqual({ row: true, masked: true, address: false });
	});

	test("an email is masked as the console masks it", async () => {
		const address = "ada@example.test";
		const section = await lately("email", address);
		expect({
			row: section.includes("Declined"),
			masked: section.includes(EMAIL_MASK),
			address: section.includes(address),
		}).toEqual({ row: true, masked: true, address: false });
	});

	test("a card-shaped number is masked as the console masks it", async () => {
		const address = "+4111111111111111";
		const section = await lately("sms", address);
		expect({
			row: section.includes("Declined"),
			masked: section.includes("[number ending 11]"),
			address: section.includes(address),
			runs: seen(section, address).runs,
		}).toEqual({ row: true, masked: true, address: false, runs: [] });
	});
});

describe("a card shown for a yes", () => {
	test.each([
		["16 digits", "+4111111111111111"],
		["spaced", "+4111 1111 1111 1111"],
		["13 digits", "+4222222222222"],
		["19 digits", "+4111111111111111110"],
	])(
		"%s: mayBeCard hides it and takes Approve away",
		async (_label, address) => {
			const { id, body } = await draft("sms", address);
			expect(seen(body, address)).toEqual({
				phrase: true,
				address: false,
				runs: [],
			});
			expect(actionsFor(body, id)).toEqual(["/approvals/message/drop"]);
		},
	);

	test("an ordinary number stays in full, and Approve stays", async () => {
		const address = "+1 416 555 0100";
		const { id, body } = await draft("sms", address);
		expect(body).toContain(address);
		expect(actionsFor(body, id)).toEqual([
			"/approvals/message/approve",
			"/approvals/message/drop",
		]);
	});

	test("an email stays in full, and Approve stays", async () => {
		const address = "ada@example.test";
		const { id, body } = await draft("email", address);
		expect(body).toContain(address);
		expect(actionsFor(body, id)).toEqual([
			"/approvals/message/approve",
			"/approvals/message/drop",
		]);
	});
});
