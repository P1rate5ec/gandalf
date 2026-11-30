import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { outboundMessages } from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import {
	approveOutboundMessage,
	changeWaitingWords,
	listWaitingMessages,
} from "../../../src/services/owner/outbound_approval.js";
import type { World } from "../follow_ups/support.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "../http/support.js";
import { approvalsWorld, realPort } from "./approvals_world.js";
import { customer } from "./support.js";
import { plainDraft } from "./waiting_documents.js";

/*
 * M1-Q9, round 4's surviving mutant: keptFromBox's last check ("what the page shows after the
 * save is exactly what was written") was removable with every test still passing. The marks sit
 * where the box showed them in each edit below, so only that check refuses it: with the stored
 * card put back, a number written after the expiry makes the redactor read a different 16 digits
 * as the card, and the page would show "Pay 4111 [card number removed] thanks" (part of the card
 * in the clear). Invariant 6. Every name and number is made up; the card is a published test
 * number.
 */

const CARD = "4111 1111 1111 1111";
const MARK = "[card number removed]";
/** FL-183: a card followed by more digits in its run (an expiry after a comma). */
const CARD_EXPIRY = `Pay ${CARD}, 12 28 thanks`;
/** What the change-words box shows for CARD_EXPIRY. */
const BOX = `Pay ${MARK}, 12 28 thanks`;

const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
	for (const close of closing.splice(0).reverse()) await close();
});

async function world(): Promise<World> {
	const w = await approvalsWorld();
	closing.push(() => w.close());
	return w;
}

const readable = (html: string) => html.replace(/<[^>]*>/g, " ");
/** Any four-digit group of the stored card standing on its own: the card shown in part. */
const showsCardGroup = (text: string) =>
	/(?:^|[^\w-])(?:4111|1111)(?![\w-])/.test(text);

async function page(w: World) {
	const app: FastifyInstance = buildAdminApp({
		services: w.deps,
		login: await buildFixtureLogin(),
		messages: realPort(w),
	});
	await app.ready();
	closing.push(() => app.close());
	const get = async (url = "/approvals") =>
		(
			await app.inject({
				method: "GET",
				url,
				headers: { authorization: GOOD_AUTH },
			})
		).body;
	const post = (path: string, fields: Record<string, string>) =>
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
	return { get, post };
}

const approveForms = (body: string, id: string) =>
	[...body.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].filter(
		(m) =>
			(m[2] ?? "").includes(`name="id" value="${id}"`) &&
			/\baction="\/approvals\/message\/approve"/.test(m[1] ?? ""),
	).length;

/** A message waiting with these words, as a stored row could hold them. */
async function message(w: World, body: string): Promise<string> {
	const who = await customer(w.deps, {
		fullName: "Ada Owner",
		phoneE164: "+14165550100",
		phoneOwnership: "caller_id",
	});
	const id = await plainDraft(w.deps, who.contact_id, "About the deck.", "sms");
	await w.deps.db
		.update(outboundMessages)
		.set({ body })
		.where(eq(outboundMessages.id, id));
	return id;
}
const storedBody = async (w: World, id: string) =>
	(
		await w.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id))
	)[0]?.body;

/** "Keep these words" through the service, with the hash the owner saw. */
async function change(w: World, id: string, body: string) {
	const shown = (await listWaitingMessages(w.deps)).find((m) => m.id === id);
	return changeWaitingWords(w.deps, {
		message_id: id,
		by: "owner",
		content_sha256: shown?.content_sha256 ?? "",
		body,
	});
}

/** The implementer's probe: a number word written after the expiry. */
const PROBE = `Pay ${MARK}, 12 28 eight thanks`;

/* Each keeps the mark where the box shows it; each, saved, would show part of the card. */
const REFUSED_ONLY_BY_SHOWN_CHECK: [string, string][] = [
	["a number word after the expiry (the probe)", PROBE],
	["a number word after a comma", `Pay ${MARK}, 12 28, eight thanks`],
	["a word then a digit", `Pay ${MARK}, 12 28 and 8 thanks`],
	["a word then a number word", `Pay ${MARK}, 12 28 and eight thanks`],
	["a word then other digits", `Pay ${MARK}, 12 28 and 22 thanks`],
	["two number words", `Pay ${MARK}, 12 28 eight eight thanks`],
];

describe("round 4 surviving mutant: the page must show exactly what was written", () => {
	test("through the page: the probe's save is refused, no card group shown, approve refused", async () => {
		const w = await world();
		const id = await message(w, CARD_EXPIRY);
		const app = await page(w);
		const shown = (await listWaitingMessages(w.deps)).find((m) => m.id === id);
		const done = await app.post("message/change", {
			id,
			content_sha256: shown?.content_sha256 ?? "",
			body: PROBE,
			from: "approvals",
		});
		const after = await app.get();
		const changePage = await app.get(`/approvals/message/${id}`);
		const approve = await approveOutboundMessage(w.deps, {
			message_id: id,
			by: "owner",
		});
		expect({
			saved: done.statusCode === 303,
			cardGroupOnPage: showsCardGroup(readable(after)),
			cardGroupOnChangePage: showsCardGroup(readable(changePage)),
			approveOffered: approveForms(after, id) > 0,
			approved: approve.ok,
			stored: await storedBody(w, id),
		}).toEqual({
			saved: false,
			cardGroupOnPage: false,
			cardGroupOnChangePage: false,
			approveOffered: false,
			approved: false,
			stored: CARD_EXPIRY,
		});
	});

	test.each(REFUSED_ONLY_BY_SHOWN_CHECK)(
		"%s: marks_moved, stored words stay, no card group shown, no yes taken",
		async (_label, edit) => {
			const w = await world();
			const id = await message(w, CARD_EXPIRY);
			const done = await change(w, id, edit);
			const app = await page(w);
			const after = readable(await app.get());
			const changePage = readable(await app.get(`/approvals/message/${id}`));
			const approve = await approveOutboundMessage(w.deps, {
				message_id: id,
				by: "owner",
			});
			expect({
				refused: done.ok ? null : done.error.code,
				stored: await storedBody(w, id),
				cardGroupOnPage: showsCardGroup(after),
				cardGroupOnChangePage: showsCardGroup(changePage),
				approved: approve.ok,
			}).toEqual({
				refused: "marks_moved",
				stored: CARD_EXPIRY,
				cardGroupOnPage: false,
				cardGroupOnChangePage: false,
				approved: false,
			});
		},
	);

	/* Controls: ordinary edits around a mark that stays where it was still save. */
	test.each([
		["the box kept as shown", BOX, CARD_EXPIRY],
		[
			"a number word the redactor does not join",
			`Pay ${MARK}, 12 28 nine thanks`,
			`Pay ${CARD}, 12 28 nine thanks`,
		],
		[
			"a word then a digit the redactor does not join",
			`Pay ${MARK}, 12 28 or 9 thanks`,
			`Pay ${CARD}, 12 28 or 9 thanks`,
		],
		[
			"words changed after the expiry",
			`Pay ${MARK}, 12 28 by Friday`,
			`Pay ${CARD}, 12 28 by Friday`,
		],
	])(
		"guard: %s saves, the page still shows no card group",
		async (_label, edit, kept) => {
			const w = await world();
			const id = await message(w, CARD_EXPIRY);
			const done = await change(w, id, edit);
			const after = readable(await (await page(w)).get());
			expect({
				saved: done.ok,
				stored: await storedBody(w, id),
				cardGroupOnPage: showsCardGroup(after),
			}).toEqual({ saved: true, stored: kept, cardGroupOnPage: false });
		},
	);

	test("guard: ordinary words with no mark save as written", async () => {
		const w = await world();
		const id = await message(w, CARD_EXPIRY);
		const words = "Pay by cheque, thanks.";
		const done = await change(w, id, words);
		expect({ saved: done.ok, stored: await storedBody(w, id) }).toEqual({
			saved: true,
			stored: words,
		});
	});
});
