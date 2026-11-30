import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { outboundMessages } from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import type { World } from "../follow_ups/support.js";
import { approvalsWorld, realPort } from "../office/approvals_world.js";
import { customer } from "../office/support.js";
import { messageRow, plainDraft } from "../office/waiting_documents.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "./support.js";

/*
 * m-1 round 2, item 1 (invariant 6): the change-words page (GET /approvals/message/:id) holds no
 * card number from the stored words, in full or in part: no 4-digit run of it anywhere in the
 * page's HTML, the text box and every hidden field included. How the page does that (the words
 * masked, shown again only on editing, or a named limit) is not pinned here. Guards: ordinary
 * words still go into the text box as they are and come back unchanged. Every name, number and
 * address is made up; the cards are published test numbers.
 */

const WORDS = "Deck 2024: 12 boards, we come at 9.";
const CARDS: [string, string][] = [
	["16 digits", "4111111111111111"],
	["spaced", "4111 1111 1111 1111"],
	["13 digits", "4222222222222"],
	["19 digits", "4111111111111111110"],
];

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
const post = (url: string, fields: Form) =>
	app.inject({
		method: "POST",
		url,
		headers: {
			authorization: GOOD_AUTH,
			"content-type": "application/x-www-form-urlencoded",
			...OWN_ORIGIN,
		},
		payload: new URLSearchParams(fields).toString(),
	});

const plain = (text: string) =>
	text
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&#10;", "\n")
		.replaceAll("&amp;", "&");

const IDS =
	/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{64}\b/g;

/** The 4-digit runs of a number anywhere in the HTML, tags and fields too; ids, hashes and the style sheet left out. */
function runsIn(html: string, number: string): string[] {
	const digits = number.replace(/\D/g, "");
	// The page's own style sheet is left out too: it holds a colour, #111111.
	const bare = plain(html.replace(/<style\b[\s\S]*?<\/style>/g, " ")).replace(
		IDS,
		" ",
	);
	const found = new Set<string>();
	for (let i = 0; i <= digits.length - 4; i++) {
		const run = digits.slice(i, i + 4);
		if (bare.includes(run)) found.add(run);
	}
	return [...found];
}

/** The change form as the page serves it: its hidden fields, and its text box as a browser reads it. */
function changeFormOf(page: string): { fields: Form; words: string } {
	const form = [...page.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].find(
		(m) => /action="\/approvals\/message\/change"/.test(m[1] ?? ""),
	);
	if (form === undefined) throw new Error("no change form");
	const inner = form[2] ?? "";
	const fields: Form = {};
	for (const [, tag = ""] of inner.matchAll(/<input\b([^>]*)>/g)) {
		const name = /\bname="([^"]*)"/.exec(tag)?.[1];
		if (name !== undefined)
			fields[name] = plain(/\bvalue="([^"]*)"/.exec(tag)?.[1] ?? "");
	}
	const box = /<textarea\b[^>]*name="body"[^>]*>([\s\S]*?)<\/textarea>/.exec(
		inner,
	);
	if (box === undefined || box === null) throw new Error("no text box");
	// A browser drops one line end straight after the opening tag.
	return { fields, words: plain(box[1] ?? "").replace(/^\r?\n/, "") };
}

async function draft(fullName = "Ada Owner", words = WORDS): Promise<string> {
	const who = await customer(w.deps, {
		fullName,
		phoneE164: "+14165550100",
		phoneOwnership: "caller_id",
	});
	return plainDraft(w.deps, who.contact_id, words, "sms");
}

/** A waiting message whose stored words hold a card, as a stored row could hold them. */
async function draftSaying(body: string, fullName?: string): Promise<string> {
	const id = await draft(fullName);
	await w.deps.db
		.update(outboundMessages)
		.set({ body })
		.where(eq(outboundMessages.id, id));
	return id;
}

describe.each(CARDS)(
	"the change-words page, a card number in the stored words, %s",
	(_label, card) => {
		test("the page's HTML holds no 4-digit run of it", async () => {
			const id = await draftSaying(`Your card ${card} is on file. ${WORDS}`);
			// It waits, and the list offers its change page.
			expect((await get("/approvals")).body).toContain(
				`href="/approvals/message/${id}"`,
			);
			const { body } = await get(`/approvals/message/${id}`);
			expect(runsIn(body, card)).toEqual([]);
		});
	},
);

describe("guards: the change-words page", () => {
	test("a card number in the person's name: none of it on the page", async () => {
		const card = "4111 1111 1111 1111";
		const id = await draft(`Ada ${card} Owner`);
		const { statusCode, body } = await get(`/approvals/message/${id}`);
		expect({ status: statusCode, runs: runsIn(body, card) }).toEqual({
			status: 200,
			runs: [],
		});
	});

	test("the page of ordinary words holds none of the test cards' runs (the check is sound)", async () => {
		const id = await draft();
		const { body } = await get(`/approvals/message/${id}`);
		expect(CARDS.flatMap(([, card]) => runsIn(body, card))).toEqual([]);
	});

	test("ordinary words are in the text box as they are stored", async () => {
		const words = "Line one: 12 boards.\nLine two: call 416 555 0100 at 9.";
		const id = await draft("Ada Owner", words);
		const { statusCode, body } = await get(`/approvals/message/${id}`);
		expect(statusCode).toBe(200);
		expect(changeFormOf(body).words).toBe(words);
	});

	test("ordinary words sent back unchanged: 303, the stored words are the same", async () => {
		const words = "Line one: 12 boards.\nLine two: call 416 555 0100 at 9.";
		const id = await draft("Ada Owner", words);
		const { fields, words: shown } = changeFormOf(
			(await get(`/approvals/message/${id}`)).body,
		);
		const done = await post("/approvals/message/change", {
			...fields,
			body: shown.replaceAll("\n", "\r\n"),
		});
		expect(done.statusCode).toBe(303);
		expect((await messageRow(w.deps, id)).body).toBe(words);
	});

	test("ordinary words edited: 303, the new words are stored exactly", async () => {
		const id = await draft();
		const { fields, words: shown } = changeFormOf(
			(await get(`/approvals/message/${id}`)).body,
		);
		expect(shown).toBe(WORDS);
		const edited = `${shown} Bring 14 boards, order 2024-117.`;
		const done = await post("/approvals/message/change", {
			...fields,
			body: edited,
		});
		expect(done.statusCode).toBe(303);
		expect((await messageRow(w.deps, id)).body).toBe(edited);
	});
});
