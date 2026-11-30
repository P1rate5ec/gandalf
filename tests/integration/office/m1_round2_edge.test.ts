import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import {
	contacts,
	outboundApprovals,
	outboundMessages,
	ownerAgentApprovals,
} from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { sendReply } from "../../../src/services/delivery/replies.js";
import { contentHash } from "../../../src/services/delivery/source_outbound.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { approveOutboundMessage } from "../../../src/services/owner/outbound_approval.js";
import {
	invoiceRecord,
	withAddress,
} from "../../../src/tools/owner/office_records.js";
import {
	createDelivery,
	contactWith as deliveryContact,
	queued,
} from "../delivery/support.js";
import { contactWith, must, type World } from "../follow_ups/support.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "../http/support.js";
import { toolBench } from "../owner/tool_bench.js";
import { approvalsWorld, realPort } from "./approvals_world.js";
import { customer, ownerLine } from "./support.js";
import { plainDraft } from "./waiting_documents.js";

/*
 * M1-Q8: edge review of m-1 round 2 (4fcb305). "guard:" tests hold where the build is right.
 * Every name, number and address is made up; the card is a published test number.
 */

const CARD = "4111 1111 1111 1111";
const MARK = "[card number removed]";
/** Valid as a phone number, and mayBeCard. */
const PHONE_CARD = "+4915735797008";
/** Two ordinary phones with a comma: the redactor reads a card number across them (FL-180). */
const TWO_PHONES = "Call 416 555 0105, 905 555 0100.";

const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
	for (const close of closing.splice(0).reverse()) await close();
});

async function world(): Promise<World> {
	const w = await approvalsWorld();
	closing.push(() => w.close());
	return w;
}

const plainText = (text: string) =>
	text
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&#10;", "\n")
		.replaceAll("&amp;", "&");

/** A message waiting with these words, and the owner's pages. */
async function waiting(body: string) {
	const w = await world();
	const who = await customer(w.deps, { phoneE164: "+14165550100" });
	const id = await plainDraft(w.deps, who.contact_id, "About the deck.", "sms");
	await w.deps.db
		.update(outboundMessages)
		.set({ body })
		.where(eq(outboundMessages.id, id));
	const app: FastifyInstance = buildAdminApp({
		services: w.deps,
		login: await buildFixtureLogin(),
		messages: realPort(w),
	});
	await app.ready();
	closing.push(() => app.close());
	const stored = async () =>
		(
			await w.deps.db
				.select()
				.from(outboundMessages)
				.where(eq(outboundMessages.id, id))
		)[0]?.body ?? "";
	/** The change-words form: its hidden fields and what the box holds. */
	const changeForm = async () => {
		const page = (
			await app.inject({
				method: "GET",
				url: `/approvals/message/${id}`,
				headers: { authorization: GOOD_AUTH },
			})
		).body;
		const fields = Object.fromEntries(
			[...page.matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [
				m[1] ?? "",
				m[2] ?? "",
			]),
		);
		const box = plainText(
			/<textarea[^>]*>([\s\S]*?)<\/textarea>/.exec(page)?.[1] ?? "",
		);
		return { fields, box };
	};
	/** "Keep these words". */
	const keep = async (words: string) => {
		const { fields } = await changeForm();
		return app.inject({
			method: "POST",
			url: "/approvals/message/change",
			headers: {
				authorization: GOOD_AUTH,
				"content-type": "application/x-www-form-urlencoded",
				...OWN_ORIGIN,
			},
			payload: new URLSearchParams({ ...fields, body: words }).toString(),
		});
	};
	return { w, id, app, stored, changeForm, keep };
}

/*
 * The box shows the mark where the redactor took ordinary phones, and "Keep these words" stores
 * what the box holds: the customer's own numbers are gone, and the message with the mark in it
 * can then be approved and sent (invariant 7).
 */
describe("Change on the two-phone message", () => {
	test("keeping the words without touching them does not lose the phones", async () => {
		const m = await waiting(TWO_PHONES);
		const { box } = await m.changeForm();
		await m.keep(box);
		expect(await m.stored()).toContain("416 555 0105");
		expect(await m.stored()).not.toContain(MARK);
	});

	test("guard: the owner's new words are kept and the message is approved", async () => {
		const m = await waiting(TWO_PHONES);
		const words = "Call 416 555 0105 or 905 555 0100.";
		expect((await m.keep(words)).statusCode).toBe(303);
		expect(await m.stored()).toBe(words);
		expect(
			await approveOutboundMessage(m.w.deps, {
				message_id: m.id,
				by: "owner",
			}),
		).toMatchObject({ ok: true });
	});

	test("guard: with a real card in the words, keeping the box stores none of it", async () => {
		const m = await waiting(`Your card ${CARD} is on file.`);
		const { box } = await m.changeForm();
		expect(box).not.toContain("4111");
		await m.keep(box);
		expect((await m.stored()).replace(/\D/g, "")).not.toContain("41111111");
	});
});

/* The receptionist's answer to a text is sent by `pnpm carrier`, not by the worker. */
describe("a text reply is looked at before it goes too", () => {
	async function reply(body: string) {
		const d = await createDelivery();
		closing.push(() => d.close());
		const sent = await sendReply(d.deps, d.settings, d.sender, {
			key: "r1",
			channel: "sms",
			to: "+14165550123",
			body,
			confirms_stop: false,
		});
		return { sent, handed: d.sender.sent.length };
	}

	test("a reply with a card number in its words is not sent", async () => {
		expect(await reply(`Your card ${CARD} is on file.`)).toEqual({
			sent: undefined,
			handed: 0,
		});
	});

	test("guard: an ordinary reply is sent", async () => {
		expect((await reply("Thank you, we will call.")).handed).toBe(1);
	});
});

/*
 * The office acts read their own records (office_records.ts), not approval_facts: the title, the
 * name, the lines and the address go into the owner agent's approval as they are stored.
 */
describe("the office records hand on no card digits", () => {
	async function invoice(over: {
		title?: string;
		fullName?: string;
		line?: string;
		phone?: string;
	}) {
		const w = await world();
		const person = await contactWith(w, null, {
			fullName: over.fullName ?? "Robin Payer",
			...(over.phone === undefined ? {} : { phoneE164: over.phone }),
		});
		const made = await must(
			draftInvoiceFromLines(
				w.deps,
				{
					contact_id: person.id,
					job_id: "",
					kind: "other",
					title: over.title ?? "Deck",
					lines: [
						ownerLine(
							over.line === undefined ? {} : { description: over.line },
						),
					],
				},
				OWNER_PAGE,
			),
		);
		return { w, invoice_id: made.invoice_id };
	}

	test.each([
		["its title", { title: `Deck, card ${CARD}` }],
		["the customer's name", { fullName: `Robin ${CARD}` }],
		["a line's description", { line: `Labour, card ${CARD}` }],
	])("invoice_dispute's approval: from %s", async (_label, over) => {
		const { w, invoice_id } = await invoice(over);
		const bench = await toolBench(w.deps);
		await bench.run("invoice_dispute", { invoice_id, disputed: true });
		const rows = await w.deps.db.select().from(ownerAgentApprovals);
		/* Non-vacuous: the act was asked about. */
		expect(rows).toHaveLength(1);
		const held = `${rows[0]?.payloadText} ${rows[0]?.summary} ${bench.said()}`;
		expect(held).not.toContain("4111 1111");
	});

	test("the address a document would go to", async () => {
		const { w, invoice_id } = await invoice({ phone: PHONE_CARD });
		const read = await withAddress(
			{ deps: w.deps },
			await invoiceRecord({ deps: w.deps }, { invoice_id }),
			"sms",
		);
		expect(read.ok).toBe(true);
		expect(JSON.stringify(read)).not.toContain(PHONE_CARD.slice(1));
	});
});

/* The worker asks again before every try, not only the first. */
describe("guards: a retry is looked at again", () => {
	test("guard: a name that gets a card number between two tries stops the second", async () => {
		const d = await createDelivery();
		closing.push(() => d.close());
		const contact = await deliveryContact(d.w, null);
		const id = await queued(d.w, contact);
		const [row] = await d.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id));
		if (row === undefined) throw new Error("no message");
		await d.deps.db.insert(outboundApprovals).values({
			messageId: id,
			approvedBy: "owner",
			approvedAt: d.w.now(),
			contentSha256: contentHash(row),
		});
		await d.deps.db
			.update(outboundMessages)
			.set({ status: "approved" })
			.where(eq(outboundMessages.id, id));
		d.sender.answers.push("unavailable");
		expect(await d.pass()).toMatchObject({ retry: 1 });
		await d.deps.db
			.update(contacts)
			.set({ fullName: `Pat ${CARD}` })
			.where(eq(contacts.id, contact.id));
		d.w.advance(3 * 60_000);
		await d.pass();
		/* The first try was handed over; nothing after it. */
		expect(d.sender.sent).toHaveLength(1);
	});
});
