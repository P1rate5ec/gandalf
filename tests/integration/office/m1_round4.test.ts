import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import {
	contacts,
	outboundApprovals,
	outboundMessages,
	purchaseRequests,
	suppliers,
} from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { contentHash } from "../../../src/services/delivery/source_outbound.js";
import { followUpsView } from "../../../src/services/follow_ups/console.js";
import {
	addAnnouncement,
	prepareCampaignRun,
} from "../../../src/services/follow_ups/owner_campaigns.js";
import { approveSend } from "../../../src/services/follow_ups/owner_offers.js";
import { setExtraSwitch } from "../../../src/services/follow_ups/owner_switches.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import { issueInvoice } from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import {
	draftPurchaseRequest,
	sendPurchaseRequest,
} from "../../../src/services/office/purchases.js";
import { saveSupplier } from "../../../src/services/office/suppliers.js";
import {
	approveOutboundMessage,
	changeWaitingWords,
	listWaitingMessages,
} from "../../../src/services/owner/outbound_approval.js";
import {
	createDelivery,
	contactWith as deliveryContact,
	queued,
} from "../delivery/support.js";
import {
	approved,
	completedJob,
	contactWith,
	must,
	on,
	queue,
	type World,
} from "../follow_ups/support.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "../http/support.js";
import { approvalsWorld, realPort } from "./approvals_world.js";
import { customer, ownerLine } from "./support.js";
import { plainDraft } from "./waiting_documents.js";

/*
 * M1-Q9: m-1 round 4, the independent review of 27e0e0b (findings 1 to 6). Invariant 6: card
 * digits never reach the owner's page in full, and nothing approves or sends them.
 * "guard:" tests hold where the build is right. Every name, number and address is made up; the
 * card is a published test number.
 */

const CARD = "4111 1111 1111 1111";
const MARK = "[card number removed]";
const IN_NAME = `Ada ${CARD}`;
/** FL-183: a card followed by more digits in its run (an expiry after a comma). */
const CARD_EXPIRY = `Pay ${CARD}, 12 28 thanks`;
/** FL-180: two ordinary phones with a comma read as a card number to the redactor. */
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

const readable = (html: string) => html.replace(/<[^>]*>/g, " ");
/** Runs of 13 or more digits, single spaces or dashes between them allowed: a card's shape. */
const cardRuns = (text: string): string[] =>
	[...text.matchAll(/\d(?:[ -]?\d){12,}/g)].map((m) => m[0]);
/** The test card's leading digits, however they are spaced. */
const holdsTestCard = (text: string) =>
	cardRuns(text).some((run) => run.replace(/\D/g, "").includes("411111111111"));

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

function formsFor(body: string, id: string) {
	return [...body.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)]
		.map((m) => ({
			action: /\baction="([^"]*)"/.exec(m[1] ?? "")?.[1] ?? "",
			fields: Object.fromEntries(
				[...(m[2] ?? "").matchAll(/name="([^"]+)" value="([^"]*)"/g)].map(
					(f) => [f[1] ?? "", f[2] ?? ""],
				),
			),
		}))
		.filter((form) => form.fields.id === id);
}
const actions = (body: string, id: string) =>
	formsFor(body, id)
		.map((form) => form.action)
		.sort();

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

/* One-digit edits next to the mark the box shows for CARD_EXPIRY: "Pay [mark], 12 28 thanks". */
const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
const NEXT_TO_MARK: [string, string][] = [
	...DIGITS.map((d): [string, string] => [`"${d}" glued after`, `${MARK}${d}`]),
	...DIGITS.map((d): [string, string] => [
		`"${d}" glued before`,
		`${d}${MARK}`,
	]),
	...DIGITS.map((d): [string, string] => [`" ${d}" after`, `${MARK} ${d}`]),
	...DIGITS.map((d): [string, string] => [`"${d} " before`, `${d} ${MARK}`]),
];
const edited = (withMark: string) => `Pay ${withMark}, 12 28 thanks`;

/*
 * Finding 1: keptFromBox puts the stored digits back behind a mark without checking that they
 * stay a card; a digit typed next to the mark makes the redactor miss them. The page then shows
 * them in full, Approve opens, and approveOutboundMessage takes the yes.
 */
describe("finding 1: an edit next to a mark reveals and approves the hidden card", () => {
	test("through the page: the save is refused, the page never shows the digits, approve refuses", async () => {
		const w = await world();
		const id = await message(w, CARD_EXPIRY);
		const app = await page(w);
		const shown = (await listWaitingMessages(w.deps)).find((m) => m.id === id);
		const done = await app.post("message/change", {
			id,
			content_sha256: shown?.content_sha256 ?? "",
			body: edited(`${MARK}0`),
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
			cardOnPage: holdsTestCard(readable(after)),
			cardOnChangePage: holdsTestCard(changePage),
			approveOffered: actions(after, id).includes("/approvals/message/approve"),
			approved: approve.ok,
			stored: await storedBody(w, id),
		}).toEqual({
			saved: false,
			cardOnPage: false,
			cardOnChangePage: false,
			approveOffered: false,
			approved: false,
			stored: CARD_EXPIRY,
		});
	});

	test.each(NEXT_TO_MARK)(
		"a digit %s the mark: refused, no card digits shown, no yes taken",
		async (_label, withMark) => {
			const w = await world();
			const id = await message(w, CARD_EXPIRY);
			const done = await change(w, id, edited(withMark));
			const after = readable(await (await page(w)).get());
			const approve = await approveOutboundMessage(w.deps, {
				message_id: id,
				by: "owner",
			});
			expect({
				saved: done.ok,
				cardOnPage: holdsTestCard(after),
				approved: approve.ok,
				stored: await storedBody(w, id),
			}).toEqual({
				saved: false,
				cardOnPage: false,
				approved: false,
				stored: CARD_EXPIRY,
			});
		},
	);

	/* The worker's own look is the last line: even a row approved by any path sends no card. */
	async function changedThenApproved(body: string, edit: string) {
		const d = await createDelivery();
		closing.push(() => d.close());
		const contact = await deliveryContact(d.w, null);
		const id = await queued(d.w, contact, { body });
		const shown = (await listWaitingMessages(d.deps)).find((m) => m.id === id);
		const done = await changeWaitingWords(d.deps, {
			message_id: id,
			by: "owner",
			content_sha256: shown?.content_sha256 ?? "",
			body: edit,
		});
		const [row] = await d.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id));
		if (row === undefined) throw new Error("no message");
		/* As an approval stored by any path would be: it covers exactly what is there. */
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
		const report = await d.pass();
		return { d, done, report };
	}

	test.each(DIGITS)(
		'the worker sends no card digits after "%s" was typed after the mark',
		async (digit) => {
			const { d } = await changedThenApproved(
				CARD_EXPIRY,
				edited(`${MARK}${digit}`),
			);
			expect(
				d.sender.sent.filter((one) => holdsTestCard(JSON.stringify(one))),
			).toEqual([]);
		},
	);

	test("guard: an ordinary change, approved, is sent with the new words", async () => {
		const words = "Pay by cheque, thanks.";
		const { d, done, report } = await changedThenApproved(CARD_EXPIRY, words);
		expect(done.ok).toBe(true);
		expect(report.sent).toBe(1);
		expect(d.sender.sent[0]?.body).toBe(words);
	});
});

/*
 * Finding 4: keptFromBox compares only how many marks there are. FL-183 says moving or taking out
 * only some marks is refused where stored digits stand behind one.
 */
describe("finding 4: a moved or partly removed mark is refused", () => {
	/* The box shows "Call [mark] 0100 or at home [mark] 0100.": digits stand behind each mark. */
	const TWO_PAIRS =
		"Call 416 555 0105, 905 555 0100 or at home 416 555 0105, 905 555 0100.";

	/** What the change-words box holds, as the owner's page shows it. */
	async function box(w: World, id: string): Promise<string> {
		const html = await (await page(w)).get(`/approvals/message/${id}`);
		return (/<textarea[^>]*>([\s\S]*?)<\/textarea>/.exec(html)?.[1] ?? "")
			.replaceAll("&#10;", "\n")
			.replaceAll("&quot;", '"')
			.replaceAll("&#39;", "'")
			.replaceAll("&lt;", "<")
			.replaceAll("&gt;", ">")
			.replaceAll("&amp;", "&");
	}

	test.each([
		[
			"the two phones' mark moved to the start",
			TWO_PHONES,
			`Call ${MARK} 0100.`,
			`${MARK} Call 0100.`,
		],
		[
			"the two phones' mark moved to the end",
			TWO_PHONES,
			`Call ${MARK} 0100.`,
			`Call 0100. ${MARK}`,
		],
		[
			"the card's mark moved to the end",
			CARD_EXPIRY,
			`Pay ${MARK}, 12 28 thanks`,
			`Pay, 12 28 thanks ${MARK}`,
		],
		[
			"the card's mark moved past its expiry",
			CARD_EXPIRY,
			`Pay ${MARK}, 12 28 thanks`,
			`Pay, 12 28 ${MARK} thanks`,
		],
	])(
		"%s: marks_moved, the stored words stay",
		async (_label, stored, shown, edit) => {
			const w = await world();
			const id = await message(w, stored);
			/* The check is sound: the box shows the mark where the test says. */
			expect(await box(w, id)).toBe(shown);
			const done = await change(w, id, edit);
			expect({
				refused: done.ok ? null : done.error.code,
				stored: await storedBody(w, id),
			}).toEqual({ refused: "marks_moved", stored });
		},
	);

	test("one of two marks taken out: marks_moved, the stored words stay", async () => {
		const w = await world();
		const id = await message(w, TWO_PAIRS);
		const shown = await box(w, id);
		expect(shown.split(MARK).length - 1).toBe(2);
		const done = await change(w, id, shown.replace(MARK, "the shop"));
		expect({
			refused: done.ok ? null : done.error.code,
			stored: await storedBody(w, id),
		}).toEqual({ refused: "marks_moved", stored: TWO_PAIRS });
	});

	test("guard: the two phones' box kept as shown keeps the phones", async () => {
		const w = await world();
		const id = await message(w, TWO_PHONES);
		await must(change(w, id, await box(w, id)));
		expect(await storedBody(w, id)).toBe(TWO_PHONES);
	});

	test("guard: the two phones' box with words changed around the mark keeps the phones", async () => {
		const w = await world();
		const id = await message(w, TWO_PHONES);
		await must(change(w, id, `Please call ${MARK} 0100 after nine.`));
		expect(await storedBody(w, id)).toBe(
			"Please call 416 555 0105, 905 555 0100 after nine.",
		);
	});

	test("guard: ordinary words with no mark are kept exactly, shown and approvable", async () => {
		const w = await world();
		const id = await message(w, TWO_PHONES);
		const words = "Call 416 555 0105 or 905 555 0100.";
		await must(change(w, id, words));
		expect(await storedBody(w, id)).toBe(words);
		const body = await (await page(w)).get();
		expect(readable(body)).toContain("416 555 0105");
		expect(actions(body, id)).toContain("/approvals/message/approve");
	});
});

/* Finding 2: a campaign card shows its subject, its template words and first names raw. */
describe("finding 2: campaign cards on the approvals page are masked", () => {
	async function campaign(over: {
		template?: string;
		name?: string;
		subject?: string;
	}) {
		const w = await world();
		await approved(
			w,
			"announcement_run",
			`{{business_name}}: ${over.template ?? "news"}. {{announcement}}. Reply STOP to opt out.`,
		);
		const person = await contactWith(w, "marketing", {
			fullName: over.name ?? "Ada Lovelace",
		});
		await completedJob(w, person.id);
		await on(w, 25);
		const { announcement_id } = await must(
			addAnnouncement(w.deps, { subject: over.subject ?? "cedar fencing" }),
		);
		const { run_id } = await must(
			prepareCampaignRun(w.deps, {
				trigger_id: "announcement_run",
				announcement_id,
			}),
		);
		const body = await (await page(w)).get();
		return { body, run_id };
	}

	test.each([
		["its subject", { subject: `cedar ${CARD}` }],
		["its template words", { template: `card ${CARD}` }],
		["a first name", { name: IN_NAME }],
	])(
		"a card number in %s: no card run in the HTML, the mark shown",
		async (_label, over) => {
			const { body, run_id } = await campaign(over);
			/* The check is sound: the run is on the page. */
			expect(formsFor(body, run_id).length).toBeGreaterThan(0);
			expect({
				cardInHtml: holdsTestCard(body),
				cardInText: holdsTestCard(readable(body)),
				mark: body.includes(MARK),
			}).toEqual({ cardInHtml: false, cardInText: false, mark: true });
		},
	);

	test.each([
		["its subject", { subject: `cedar ${CARD}` }],
		["its template words", { template: `card ${CARD}` }],
	])(
		"a card number in %s: no Approve (the service refuses it); Decline stays",
		async (_label, over) => {
			const { body, run_id } = await campaign(over);
			expect(actions(body, run_id)).toEqual(["/approvals/campaign/cancel"]);
		},
	);

	test("guard: an ordinary campaign shows its subject, a first name and Approve", async () => {
		const { body, run_id } = await campaign({});
		expect(readable(body)).toContain("cedar fencing");
		expect(readable(body)).toContain("Ada");
		expect(actions(body, run_id)).toEqual([
			"/approvals/campaign/approve",
			"/approvals/campaign/cancel",
		]);
		/* The check is sound: an ordinary page holds no card-shaped run. */
		expect(cardRuns(readable(body))).toEqual([]);
	});
});

/** An invoice reminder that waits for a yes; `extra` goes into the approved wording. */
async function reminder(
	w: World,
	over: { fullName?: string; extra?: string } = {},
): Promise<{ id: string; contact_id: string }> {
	const person = await contactWith(w, "service", {
		fullName: over.fullName ?? "Robin Payer",
		phoneE164: "+14165550100",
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
	await approved(
		w,
		"invoice_due",
		`{{business_name}}: on invoice {{invoice_number}}, {{amount_due}} is open; its due day is {{due_date}}. ${over.extra ?? "Any question?"} Reply STOP to opt out.`,
	);
	await must(
		setExtraSwitch(w.deps, { item_id: "invoice_reminders", enabled: true }),
	);
	await w.run();
	const row = (await queue(w)).find((r) => r.contactId === person.id);
	if (row?.state !== "pending_approval") throw new Error("no reminder waits");
	return { id: row.id, contact_id: person.id };
}

/* Finding 3: "Lately answered" shows a follow-up's person name as stored. */
describe("finding 3: Lately answered masks a follow-up's name", () => {
	async function declinedOnPage(fullName: string) {
		const w = await world();
		const { id } = await reminder(w, { fullName });
		const app = await page(w);
		const decline = formsFor(await app.get(), id).find((f) =>
			f.action.endsWith("/follow-up/decline"),
		);
		const done = await app.post("follow-up/decline", decline?.fields ?? {});
		expect(done.statusCode).toBe(303);
		const body = await app.get();
		const at = body.indexOf("Lately answered");
		/* The check is sound: the table is on the page. */
		expect(at).toBeGreaterThan(-1);
		return body.slice(at);
	}

	test("a declined reminder to a name holding a card: no card digits in the table", async () => {
		const lately = await declinedOnPage(IN_NAME);
		expect({
			cardInHtml: holdsTestCard(lately),
			cardInText: holdsTestCard(readable(lately)),
		}).toEqual({ cardInHtml: false, cardInText: false });
	});

	test("guard: an ordinary name is shown in the table", async () => {
		const lately = await declinedOnPage("Robin Payer");
		expect(readable(lately)).toContain("Robin Payer");
	});
});

/*
 * Finding 5: the follow-up approve looks at the words only when the message can be rebuilt; when
 * it cannot (the record moved on after the owner looked), only the name is checked. The
 * assistant's release_message reaches approveSend with the hash it was shown.
 */
describe("finding 5: the follow-up approve covers the words when the message cannot be rebuilt", () => {
	test("a reminder whose wording holds a card, its contact's phone gone after the look: refused", async () => {
		const w = await world();
		const { id, contact_id } = await reminder(w, { extra: `Card ${CARD}.` });
		const view = await followUpsView(w.deps, { now: w.deps.clock.now() });
		const row = view.waiting.find((one) => one.id === id);
		/* The check is sound: what was looked at held the card. */
		expect(row?.payload_sha256).toBeTruthy();
		await w.deps.db
			.update(contacts)
			.set({ phoneE164: null })
			.where(eq(contacts.id, contact_id));
		const done = await approveSend(w.deps, {
			queue_id: id,
			payload_sha256: row?.payload_sha256 ?? "",
		});
		expect(done.ok).toBe(false);
		expect(JSON.stringify(done)).not.toContain("4111");
		expect((await queue(w)).find((r) => r.id === id)?.state).toBe(
			"pending_approval",
		);
	});
});

/*
 * Finding 6: the worker's re-check reads only the contact's name; the approve path reads the
 * supplier's too. A purchase request names a supplier and often no contact.
 */
describe("finding 6: the worker's re-check reads a supplier's name", () => {
	async function supplierMessage(name: string) {
		const d = await createDelivery();
		closing.push(() => d.close());
		const { supplier_id } = await must(
			saveSupplier(d.deps, {
				supplier_id: "",
				name: "Example Lumber",
				contact_id: "",
				phone: "",
				email: "desk@lumber.test",
				notes: "",
				active: true,
			}),
		);
		const one = await must(
			draftPurchaseRequest(d.deps, {
				supplier_id,
				job_id: "",
				items: "20 boards",
				needed_by: "",
			}),
		);
		const sent = await must(
			sendPurchaseRequest(d.deps, { ...one, channel: "email" }),
		);
		const id = sent.message_id;
		if (id === null || id === undefined) throw new Error("no message waits");
		/* The supplier's name as a stored row could hold it, after the message was made. */
		await d.deps.db
			.update(suppliers)
			.set({ name })
			.where(eq(suppliers.id, supplier_id));
		const [request] = await d.deps.db
			.select()
			.from(purchaseRequests)
			.where(eq(purchaseRequests.messageId, id));
		expect(request?.supplierId).toBe(supplier_id);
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
		return { d, report: await d.pass() };
	}

	test("a supplier whose name holds a card number: nothing is sent", async () => {
		const { d, report } = await supplierMessage(`Example Lumber ${CARD}`);
		expect({ sent: report.sent, handed: d.sender.sent.length }).toEqual({
			sent: 0,
			handed: 0,
		});
	});

	test("guard: an ordinary supplier's message is sent", async () => {
		const { d, report } = await supplierMessage("Example Lumber");
		expect({ sent: report.sent, handed: d.sender.sent.length }).toEqual({
			sent: 1,
			handed: 1,
		});
	});
});
