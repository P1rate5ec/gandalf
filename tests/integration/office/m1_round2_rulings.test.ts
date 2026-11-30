import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, test } from "vitest";
import { deliverySender } from "../../../src/cli/carrier_settings.js";
import { type DeliverContext, runDeliver } from "../../../src/cli/deliver.js";
import { loadEnv } from "../../../src/config/env.js";
import {
	contacts,
	outboundApprovals,
	outboundMessages,
	sendApprovals,
} from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { contentHash } from "../../../src/services/delivery/source_outbound.js";
import { followUpsView } from "../../../src/services/follow_ups/console.js";
import {
	addAnnouncement,
	approveCampaignRun,
	prepareCampaignRun,
} from "../../../src/services/follow_ups/owner_campaigns.js";
import { approveSend } from "../../../src/services/follow_ups/owner_offers.js";
import {
	setExtraSwitch,
	setSetting,
} from "../../../src/services/follow_ups/owner_switches.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import { issueInvoice } from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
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
	HOUR,
	must,
	on,
	outbox,
	queue,
	type World,
} from "../follow_ups/support.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "../http/support.js";
import { toolBench } from "../owner/tool_bench.js";
import { approvalsWorld, realPort } from "./approvals_world.js";
import { customer, ownerLine } from "./support.js";
import { plainDraft } from "./waiting_documents.js";

/*
 * M1-Q7, the lead's rulings on m-1's edge review:
 *  (a) an item whose words or name hold a card number cannot be approved, as a card-shaped
 *      address cannot: the page shows the mark and no Approve, and every approve path refuses;
 *  (e) the delivery worker looks again before it sends, at the address, the words and the name,
 *      and sends no card number, whatever the row's state;
 *  (b) such a message can be changed, and then approved.
 * Every name, number and address is made up; the card is a published test number.
 */

const CARD = "4111 1111 1111 1111";
const MARK = "[card number removed]";
/** Valid as a phone number, and mayBeCard. */
const PHONE_CARD = "+4915735797008";
const IN_WORDS = `Your card ${CARD} is on file.`;
const IN_NAME = `Ada ${CARD}`;

const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
	for (const close of closing.splice(0).reverse()) await close();
});

async function world() {
	const w = await approvalsWorld();
	closing.push(() => w.close());
	return w;
}

async function page(w: World) {
	const app: FastifyInstance = buildAdminApp({
		services: w.deps,
		login: await buildFixtureLogin(),
		messages: realPort(w),
	});
	await app.ready();
	closing.push(() => app.close());
	const get = async () =>
		(
			await app.inject({
				method: "GET",
				url: "/approvals",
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
const readable = (html: string) => html.replace(/<[^>]*>/g, " ");

async function message(
	w: World,
	over: { fullName?: string; body?: string } = {},
): Promise<string> {
	const who = await customer(w.deps, {
		fullName: over.fullName ?? "Ada Owner",
		phoneE164: "+14165550100",
		phoneOwnership: "caller_id",
	});
	const id = await plainDraft(
		w.deps,
		who.contact_id,
		"About the deck boards.",
		"sms",
	);
	/* As a stored row could hold it. */
	if (over.body !== undefined)
		await w.deps.db
			.update(outboundMessages)
			.set({ body: over.body })
			.where(eq(outboundMessages.id, id));
	return id;
}
const messageState = async (w: World, id: string) => ({
	status: (
		await w.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id))
	)[0]?.status,
	approvals: (
		await w.deps.db
			.select()
			.from(outboundApprovals)
			.where(eq(outboundApprovals.messageId, id))
	).length,
});
const UNTOUCHED = { status: "pending_approval", approvals: 0 };

/** An invoice reminder that waits for a yes; `extra` goes into the approved wording. */
async function reminder(
	w: World,
	over: { fullName?: string; extra?: string } = {},
): Promise<string> {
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
	return row.id;
}
const followUpState = async (w: World, id: string) => ({
	state: (await queue(w)).find((r) => r.id === id)?.state,
	approvals: (
		await w.deps.db
			.select()
			.from(sendApprovals)
			.where(eq(sendApprovals.queueId, id))
	).length,
});
const STILL_WAITS = { state: "pending_approval", approvals: 0 };

const HOLDS: readonly [
	string,
	{ fullName?: string; body?: string; extra?: string },
][] = [
	["in its words", { body: IN_WORDS, extra: `Card ${CARD}.` }],
	["in the person's name", { fullName: IN_NAME }],
];

describe.each(HOLDS)("(a) a message with a card number %s", (_label, over) => {
	test("the approve service refuses; nothing is approved", async () => {
		const w = await world();
		const id = await message(w, over);
		const done = await approveOutboundMessage(w.deps, {
			message_id: id,
			by: "owner",
		});
		expect(done.ok).toBe(false);
		expect(JSON.stringify(done)).not.toContain("4111");
		expect(await messageState(w, id)).toEqual(UNTOUCHED);
	});

	test("the page shows the mark, no Approve; Decline and Change stay", async () => {
		const w = await world();
		const id = await message(w, over);
		const body = await (await page(w)).get();
		expect({
			mark: body.includes(MARK),
			card: readable(body).includes("4111"),
			actions: actions(body, id),
			change: body.includes(`href="/approvals/message/${id}"`),
		}).toEqual({
			mark: true,
			card: false,
			actions: ["/approvals/message/drop"],
			change: true,
		});
	});

	test("an Approve sent by hand: 422, nothing approved", async () => {
		const w = await world();
		const id = await message(w, over);
		const app = await page(w);
		const drop = formsFor(await app.get(), id).find((f) =>
			f.action.endsWith("/drop"),
		);
		const done = await app.post("message/approve", drop?.fields ?? {});
		expect(done.statusCode).toBe(422);
		expect(readable(done.body)).not.toContain("4111");
		expect(await messageState(w, id)).toEqual(UNTOUCHED);
	});

	test("the assistant's outgoing_release does not release it", async () => {
		const w = await world();
		const id = await message(w, over);
		const bench = await toolBench(w.deps);
		const result = await bench.run("outgoing_release", { message_id: id });
		expect(result.status).not.toBe("ok");
		expect(await messageState(w, id)).toEqual(UNTOUCHED);
	});

	test("deliver --approve refuses it", async () => {
		const w = await world();
		const id = await message(w, over);
		const env = loadEnv({});
		let out = "";
		const ctx: DeliverContext = {
			deps: w.deps,
			env,
			sender: deliverySender(env),
			stdout: (text) => {
				out += text;
			},
			stderr: (text) => {
				out += text;
			},
			wait: async () => false,
		};
		expect(await runDeliver(["--approve", id, "--by", "the owner"], ctx)).toBe(
			1,
		);
		expect(out).not.toContain("4111");
		expect(await messageState(w, id)).toEqual(UNTOUCHED);
	});
});

describe.each(HOLDS)(
	"(a) a follow-up with a card number %s",
	(_label, over) => {
		test("the approve service refuses; it still waits", async () => {
			const w = await world();
			const id = await reminder(w, over);
			const done = await approveSend(w.deps, { queue_id: id });
			expect(done.ok).toBe(false);
			expect(JSON.stringify(done)).not.toContain("4111");
			expect(await followUpState(w, id)).toEqual(STILL_WAITS);
		});

		test("the page offers no Approve; Decline stays", async () => {
			const w = await world();
			const id = await reminder(w, over);
			const body = await (await page(w)).get();
			expect({
				card: readable(body).includes("4111"),
				actions: actions(body, id),
			}).toEqual({ card: false, actions: ["/approvals/follow-up/decline"] });
		});

		test("the assistant's release_message does not release it", async () => {
			const w = await world();
			const id = await reminder(w, over);
			const view = await followUpsView(w.deps, { now: w.deps.clock.now() });
			const row = view.waiting.find((one) => one.id === id);
			const bench = await toolBench(w.deps);
			const listed = await bench.bare("list_waiting_messages");
			const body = (
				listed.untrusted?.find((one) => one.id === id)?.text ?? ""
			).replace(/^message: /, "");
			const result = await bench.run("release_message", {
				queue_id: id,
				payload_sha256: row?.payload_sha256,
				to: row?.to,
				body,
			});
			expect(result.status).not.toBe("ok");
			expect(await followUpState(w, id)).toEqual(STILL_WAITS);
		});
	},
);

describe("(a) a campaign whose wording holds a card number", () => {
	test("the approve service refuses; nothing is queued", async () => {
		const w = await world();
		await approved(
			w,
			"announcement_run",
			`{{business_name}}: card ${CARD}. {{announcement}}. Reply STOP to opt out.`,
		);
		const person = await contactWith(w, "marketing");
		await completedJob(w, person.id);
		await on(w, 25);
		const { announcement_id } = await must(
			addAnnouncement(w.deps, { subject: "cedar fencing" }),
		);
		const { run_id } = await must(
			prepareCampaignRun(w.deps, {
				trigger_id: "announcement_run",
				announcement_id,
			}),
		);
		const done = await approveCampaignRun(w.deps, { run_id });
		expect(done.ok).toBe(false);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});
});

describe("(b) guard: the words are changed, and then it can be approved", () => {
	/* Two ordinary phones with a comma between them read as a card number to the redactor. */
	const TWO_PHONES = "Call 416 555 0105, 905 555 0100.";
	const CHANGED = "Call 416 555 0105 or 905 555 0100.";

	test("guard: Change is offered, and the changed message is approved", async () => {
		const w = await world();
		const id = await message(w, { body: TWO_PHONES });
		const app = await page(w);
		expect(await app.get()).toContain(`href="/approvals/message/${id}"`);
		const shown = (await listWaitingMessages(w.deps)).find((m) => m.id === id);
		await must(
			changeWaitingWords(w.deps, {
				message_id: id,
				by: "owner",
				content_sha256: shown?.content_sha256 ?? "",
				body: CHANGED,
			}),
		);
		const body = await app.get();
		expect(body).toContain(CHANGED);
		expect(actions(body, id)).toContain("/approvals/message/approve");
		expect(
			await approveOutboundMessage(w.deps, { message_id: id, by: "owner" }),
		).toMatchObject({ ok: true });
	});
});

/*
 * (e) The worker. Each row is stored as one approved before the check could hold: the approval
 * covers exactly what is there.
 */
async function delivery() {
	const d = await createDelivery();
	closing.push(() => d.close());
	return d;
}
async function storedApproved(
	d: Awaited<ReturnType<typeof createDelivery>>,
	over: { phone?: string; body?: string; fullName?: string },
) {
	const contact = await deliveryContact(d.w, null, {
		...(over.phone === undefined ? {} : { phoneE164: over.phone }),
		...(over.fullName === undefined ? {} : { fullName: over.fullName }),
	});
	const id = await queued(
		d.w,
		contact,
		over.body === undefined ? {} : { body: over.body },
	);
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
}

describe("(e) the worker sends no stored approval that holds a card number", () => {
	test.each([
		["as its address", { phone: PHONE_CARD }],
		["in its words", { body: IN_WORDS }],
		["in the person's name", { fullName: IN_NAME }],
	])("a message with one %s", async (_label, over) => {
		const d = await delivery();
		await storedApproved(d, over);
		const report = await d.pass();
		expect({ sent: report.sent, handed: d.sender.sent.length }).toEqual({
			sent: 0,
			handed: 0,
		});
	});

	test("guard: an ordinary stored approval is sent", async () => {
		const d = await delivery();
		await storedApproved(d, {});
		expect((await d.pass()).sent).toBe(1);
		expect(d.sender.sent).toHaveLength(1);
	});

	/* A follow-up the engine made and put in its outbox, as it goes today. */
	async function madeFollowUp(over: {
		phone?: string;
		extra?: string;
		fullName?: string;
	}) {
		const d = await delivery();
		await must(setSetting(d.deps, { key: "review_wait_minutes", value: 60 }));
		await must(
			setSetting(d.deps, {
				key: "review_link",
				value: "https://reviews.example/leave",
			}),
		);
		await approved(
			d.w,
			"review_after_completion",
			`{{business_name}}: thank you. ${over.extra ?? ""} Leave a review: {{review_link}} Reply STOP to opt out.`,
		);
		const contact = await deliveryContact(
			d.w,
			"service",
			over.phone === undefined ? {} : { phoneE164: over.phone },
		);
		await completedJob(d.w, contact.id);
		d.w.advance(2 * HOUR);
		await on(d.w, 3);
		await d.w.run();
		expect(await outbox(d.w)).toHaveLength(1);
		/* The name is on the contact's record, not in the outbox row. */
		if (over.fullName !== undefined)
			await d.deps.db
				.update(contacts)
				.set({ fullName: over.fullName })
				.where(eq(contacts.id, contact.id));
		return d;
	}

	test.each([
		["as its address", { phone: PHONE_CARD }],
		["in its words", { extra: `Card ${CARD}.` }],
		["in the person's name", { fullName: IN_NAME }],
	])("a follow-up with one %s", async (_label, over) => {
		const d = await madeFollowUp(over);
		const report = await d.pass();
		expect({ sent: report.sent, handed: d.sender.sent.length }).toEqual({
			sent: 0,
			handed: 0,
		});
	});

	test("guard: an ordinary follow-up is sent", async () => {
		const d = await madeFollowUp({});
		expect((await d.pass()).sent).toBe(1);
	});
});
