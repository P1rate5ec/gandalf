import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	campaignRunMembers,
	campaignRuns,
	carrierDeliveries,
	contacts,
	outboundApprovals,
	outboundMessages,
	sendApprovals,
} from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { APPROVAL_ANSWERS } from "../../../src/http/admin/approval_actions.js";
import { inTransaction } from "../../../src/services/deps.js";
import { RUN_LIFE_MS } from "../../../src/services/follow_ups/builders_campaigns.js";
import { recordClock, recordWorker } from "../../../src/services/heartbeats.js";
import type { MessagePort } from "../../../src/services/office/approvals_types.js";
import { reviseEstimate } from "../../../src/services/office/estimates.js";
import { recordPayment } from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import {
	approveOutboundMessage,
	dropOutboundMessage,
} from "../../../src/services/owner/outbound_approval.js";
import { refreshVisitMessages } from "../../../src/services/visit_messages.js";
import { addCall, addVisit } from "../follow_ups/records.js";
import { HOUR, must, outbox, type World } from "../follow_ups/support.js";
import {
	approvalsWorld,
	assistantLine,
	buyerRequest,
	proposedFact,
	realPort,
	waitingCampaign,
	waitingReminder,
} from "../office/approvals_world.js";
import { customer, ownerLine } from "../office/support.js";
import {
	documentRow,
	messageRow,
	plainDraft,
	touchDocument,
	waitingDocument,
} from "../office/waiting_documents.js";
import { auditRows, TEST_CARD } from "../services/support.js";
import { activeContentProblems, structureProblems } from "./page_checks.js";
import { listPages } from "./page_claims.js";
import {
	buildFixtureLogin,
	checksumDatabase,
	GOOD_AUTH,
	OWN_ORIGIN,
} from "./support.js";
import { watchWords } from "./words_watch.js";

/*
 * F-04, Task 7: the one page of what waits for the owner's yes. A yes covers exactly what was
 * shown; a form that is old, doubled, cut short or made up moves nothing.
 */

const watch = watchWords(8);
const CHANGED = "This changed since you saw it. Look again.";
const ANSWERED = "Already answered.";
const INCOMPLETE = "The form was not complete. Look again.";
const WITHDRAWN = "The estimate was changed, so this message was withdrawn.";
const VISIT_WITHDRAWN = "This message was withdrawn because the visit changed.";
const VISIT =
	"If the visit moves, this message is withdrawn and a new one is made, without your words.";
const LINES = {
	off: "Test mode: nothing is sent. It may go out later if sending is turned on.",
	on: "Sending: on. This may go out.",
	not_known: "Sending: not known",
} as const;
/** What a page says of sending, each once: its lines and its foot must say one thing. */
const sendingSaid = (page: string) => [
	...new Set(
		page.match(/Test mode: nothing is sent|Sending: (?:on\b|not known)/g),
	),
];

let w: World;
let app: FastifyInstance;
let who: { contact_id: string; lead_id: string };
const extra: FastifyInstance[] = [];
beforeEach(async () => {
	w = await approvalsWorld();
	who = await customer(w.deps);
	app = await appWith(realPort(w));
});
afterEach(async () => {
	for (const one of extra.splice(0)) await one.close();
	await w.close();
});

async function appWith(
	messages: MessagePort | undefined,
): Promise<FastifyInstance> {
	const one = buildAdminApp({
		services: w.deps,
		login: await buildFixtureLogin(),
		...(messages === undefined ? {} : { messages }),
	});
	watch(one);
	await one.ready();
	extra.push(one);
	return one;
}
const get = (url: string, on: FastifyInstance = app) =>
	on.inject({ method: "GET", url, headers: { authorization: GOOD_AUTH } });
const post = (url: string, fields: Form, on: FastifyInstance = app) =>
	on.inject({
		method: "POST",
		url,
		headers: {
			authorization: GOOD_AUTH,
			"content-type": "application/x-www-form-urlencoded",
			...OWN_ORIGIN,
		},
		payload: new URLSearchParams(fields).toString(),
	});
const answer = (path: string, fields: Form, on?: FastifyInstance) =>
	post(`/approvals/${path}`, fields, on);

type Form = Record<string, string>;
const plain = (text: string) =>
	text
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&#10;", "\n")
		.replaceAll("&amp;", "&");
const mainOf = (body: string) =>
	body.slice(body.indexOf("<main"), body.indexOf("</main>"));

/** The one kind of control these pages have is a plain form. */
const activeProblems = (body: string) =>
	activeContentProblems(body).filter(
		(problem) =>
			!/^(?:contains|unexpected element) <(?:form|input|button|textarea|label)\b/.test(
				problem,
			),
	);

/** The page's own forms: where each posts, its hidden fields, its button. */
function formsOf(body: string) {
	return [...body.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].map((m) => {
		const fields: Form = {};
		for (const [, tag = ""] of (m[2] ?? "").matchAll(/<input\b([^>]*)>/g)) {
			const name = /\bname="([^"]*)"/.exec(tag)?.[1];
			if (name !== undefined)
				fields[name] = plain(/\bvalue="([^"]*)"/.exec(tag)?.[1] ?? "");
		}
		return {
			action: /\baction="([^"]*)"/.exec(m[1] ?? "")?.[1] ?? "",
			method: (/\bmethod="([^"]*)"/.exec(m[1] ?? "")?.[1] ?? "").toLowerCase(),
			inner: m[2] ?? "",
			fields,
			buttons: [
				...(m[2] ?? "").matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g),
			].map((b) => (b[1] ?? "").replace(/<[^>]*>/g, "").trim()),
		};
	});
}
async function formOf(path: string, id: string): Promise<Form> {
	const form = formsOf((await get("/approvals")).body).find(
		(one) => one.action === `/approvals/${path}` && one.fields.id === id,
	);
	if (form === undefined) throw new Error(`no form ${path} for ${id}`);
	return form.fields;
}
const offered = async (id: string) =>
	formsOf((await get("/approvals")).body)
		.filter((one) => one.fields.id === id)
		.map((one) => one.action)
		.sort();
/** One item of each kind that is answered here, and the form of its yes and of its no. */
async function three() {
	const draft = await plainDraft(w.deps, who.contact_id, "First words");
	const reminder = await waitingReminder(w);
	const campaign = await waitingCampaign(w);
	return {
		draft,
		reminder,
		campaign,
		forms: [
			["message/approve", await formOf("message/approve", draft)],
			["message/drop", await formOf("message/drop", draft)],
			[
				"follow-up/approve",
				await formOf("follow-up/approve", reminder.queue_id),
			],
			[
				"follow-up/decline",
				await formOf("follow-up/decline", reminder.queue_id),
			],
			["campaign/approve", await formOf("campaign/approve", campaign)],
			["campaign/cancel", await formOf("campaign/cancel", campaign)],
		] as [string, Form][],
	};
}
const changeForm = async (id: string): Promise<Form> => ({
	id,
	content_sha256: (await formOf("message/approve", id)).content_sha256 ?? "",
	from: "approvals",
});
/** Refused: nothing in any table is another than before. */
async function nothingMoves(work: () => Promise<void>): Promise<void> {
	const before = await checksumDatabase(w.deps);
	await work();
	expect(await checksumDatabase(w.deps)).toEqual(before);
}

describe("the page", () => {
	test("behind the login; in the second tab of Home; opening it writes nothing", async () => {
		await three();
		expect(
			(await app.inject({ method: "GET", url: "/approvals" })).statusCode,
		).toBe(401);
		await nothingMoves(async () => {
			const { statusCode, body } = await get("/approvals");
			expect(statusCode).toBe(200);
			expect(body).toMatch(/<h1[^>]*>\s*Approvals/);
			expect(activeProblems(body)).toEqual([]);
			expect(structureProblems(body)).toEqual([]);
			expect(body).toMatch(/<a href="\/approvals" aria-current="page"/);
		});
	});

	test("nothing waits: it says so, and offers nothing", async () => {
		const { statusCode, body } = await get("/approvals");
		expect(statusCode).toBe(200);
		expect(formsOf(body)).toEqual([]);
		expect(body).not.toContain("Could not load");
	});

	// Catches: a masked address, words cut short, a document nobody can open, no time of its end.
	test("what a yes would cover is all there", async () => {
		const made = await three();
		const estimate = await waitingDocument(w.deps, "estimate", who);
		const total = (await documentRow(w.deps, "estimate", estimate.document_id))
			.totalMinor;
		await assistantLine(w, { summary: "Open the calendar" });
		const body = mainOf((await get("/approvals")).body);
		for (const text of [
			"First words",
			"+14165550123",
			made.reminder.phone,
			"pat@example.test",
			"cedar fencing",
			"Casey Audience",
			"Drew Audience",
			"Open the calendar",
			"It waits here and does not go out.",
			`${Math.trunc(total / 100)}.`,
		])
			expect(body, text).toContain(text);
		expect(body).toMatch(new RegExp(`href="/[a-z/-]*${estimate.document_id}"`));
		expect(body).toContain("It lapses at");
		expect(body).toContain(
			`datetime="${new Date(w.now().getTime() + 15 * 60_000).toISOString()}"`,
		);
		expect(body).toContain("Too late after");
	});

	// Catches: one form that answers for many, and an address or an approver taken from the form.
	test("one form, one id; nothing but the seven answers; no field but those of the table", async () => {
		const made = await three();
		await waitingDocument(w.deps, "invoice", who);
		await buyerRequest(w);
		await proposedFact(w);
		await assistantLine(w);
		const { body } = await get("/approvals");
		const forms = formsOf(body);
		expect(forms.length).toBeGreaterThanOrEqual(8);
		for (const form of forms) {
			expect(form.method).toBe("post");
			expect(form.inner.match(/name="id"/g)).toHaveLength(1);
			expect(form.inner).not.toMatch(/checkbox|radio|name="[^"]*\[\]"/);
			expect(form.buttons).toHaveLength(1);
			const path = form.action.replace("/approvals/", "");
			expect(APPROVAL_ANSWERS.has(path), form.action).toBe(true);
			expect(Object.keys(form.fields).sort(), form.action).toEqual(
				path === "message/approve"
					? ["content_sha256", "document", "flags_seen", "from", "id"]
					: path.startsWith("message/")
						? ["content_sha256", "document", "from", "id"]
						: path.startsWith("campaign/")
							? ["content_sha256", "from", "id"]
							: ["from", "id", "payload_sha256"],
			);
			expect(form.fields.from).toBe("approvals");
		}
		expect([...APPROVAL_ANSWERS.keys()].sort()).toEqual([
			"campaign/approve",
			"campaign/cancel",
			"follow-up/approve",
			"follow-up/decline",
			"message/approve",
			"message/change",
			"message/drop",
		]);
		expect(await offered(made.reminder.queue_id)).toHaveLength(2);
	});

	test("buyer requests, facts and the assistant's lines are links; nothing here answers them", async () => {
		const ids = [
			await buyerRequest(w),
			await proposedFact(w),
			await assistantLine(w),
		];
		const body = mainOf((await get("/approvals")).body);
		expect(formsOf(body)).toEqual([]);
		for (const href of ["/resale", "/unanswered", "/assistant"])
			expect(body).toContain(`href="${href}"`);
		await nothingMoves(async () => {
			for (const id of ids)
				for (const kind of [
					"assistant",
					"buyer-request",
					"buyer_request",
					"proposed-fact",
					"proposed_fact",
					"fact",
				])
					for (const said of ["approve", "decline", "drop"])
						expect(
							(
								await answer(`${kind}/${said}`, {
									id,
									content_sha256: "0".repeat(64),
									from: "approvals",
								})
							).statusCode,
							`${kind}/${said}`,
						).toBe(404);
		});
	});

	test("what the assistant also asks about says so, once", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "First words");
		await assistantLine(w, {
			action: "outgoing_release",
			payloadText: JSON.stringify({ message_id: id }),
			summary: "Release the message to Pat",
		});
		const body = mainOf((await get("/approvals")).body);
		expect(body).toContain("Your assistant is asking about this too.");
		expect(body).not.toContain("Release the message to Pat");
		expect(await offered(id)).toContain("/approvals/message/approve");
	});

	test("two hundred messages: it says there may be more", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "First words");
		const [one] = await realPort(w).list();
		if (one === undefined) throw new Error("none waits");
		const full = await appWith({
			...realPort(w),
			list: async () =>
				Array.from({ length: 200 }, (_, i) =>
					i === 0 ? one : { ...one, id: randomUUID() },
				),
		});
		expect((await get("/approvals", full)).body).toMatch(/may be more/i);
		expect((await get("/approvals")).body).not.toMatch(/may be more/i);
		expect(one.id).toBe(id);
	});
});

describe("a source that cannot be read", () => {
	// Catches: "nothing waits" over a failure.
	test("the port fails: 'Could not load messages', the rest shown, its forms still work", async () => {
		const made = await three();
		const failing = await appWith({
			...realPort(w),
			list: () => Promise.reject(new Error("Pat Example, +14165550123")),
		});
		const { statusCode, body } = await get("/approvals", failing);
		expect(statusCode).toBe(200);
		expect(body).toContain("Could not load messages");
		expect(body).not.toContain("First words");
		expect(body).not.toContain("Pat Example, +14165550123");
		expect(body).toContain(made.reminder.phone);
		expect(body).toContain("cedar fencing");
	});

	test("no port: the same, and no message can be answered", async () => {
		const { forms } = await three();
		const bare = await appWith(undefined);
		const { statusCode, body } = await get("/approvals", bare);
		expect(statusCode).toBe(200);
		expect(body).toContain("Could not load messages");
		await nothingMoves(async () => {
			for (const [path, fields] of forms.filter(([p]) =>
				p.startsWith("message/"),
			))
				expect(
					(await answer(path, fields, bare)).statusCode,
					path,
				).toBeGreaterThanOrEqual(400);
		});
	});

	test("every source at once: six lines, status 200, never 'nothing waits'", async () => {
		await three();
		const empty = (await get("/approvals")).statusCode;
		expect(empty).toBe(200);
		for (const table of [
			"outbound_messages",
			"follow_up_queue",
			"campaign_runs",
			"product_requests",
			"fact_proposals",
			"owner_agent_approvals",
		])
			await w.deps.db.execute(
				sql.raw(`alter table ${table} rename to ${table}_gone`),
			);
		const { statusCode, body } = await get("/approvals");
		expect(statusCode).toBe(200);
		for (const name of [
			"messages",
			"automatic messages",
			"campaigns",
			"buyer requests",
			"new facts",
			"the assistant",
		])
			expect(body).toContain(`Could not load ${name}`);
		expect(formsOf(body)).toEqual([]);
	});
});

describe("an answer", () => {
	test("each yes and each no does its own thing, once, and goes back where it came from", async () => {
		const { forms, draft, reminder, campaign } = await three();
		for (const [path, fields] of forms.filter(([p]) => p.endsWith("approve"))) {
			const done = await answer(path, { ...fields, from: "home" });
			expect([done.statusCode, done.headers.location], path).toEqual([
				303,
				"/",
			]);
		}
		expect(await w.deps.db.select().from(outboundApprovals)).toMatchObject([
			{
				messageId: draft,
				approvedBy: "owner",
				contentSha256: forms[0]?.[1].content_sha256,
			},
		]);
		expect(await w.deps.db.select().from(sendApprovals)).toMatchObject([
			{ state: "approved", payloadSha256: forms[2]?.[1].payload_sha256 },
		]);
		const [run] = await w.deps.db.select().from(campaignRuns);
		expect(run).toMatchObject({ id: campaign, status: "approved" });
		await w.run();
		expect(
			(await outbox(w)).filter((row) => row.queueId === reminder.queue_id),
		).toHaveLength(1);
	});

	test("each no", async () => {
		const { forms, draft, campaign } = await three();
		for (const [path, fields] of forms.filter(
			([p]) => !p.endsWith("approve"),
		)) {
			const done = await answer(path, fields);
			expect([done.statusCode, done.headers.location], path).toEqual([
				303,
				"/approvals",
			]);
		}
		expect((await messageRow(w.deps, draft)).status).toBe("cancelled");
		const [run] = await w.deps.db.select().from(campaignRuns);
		expect(run).toMatchObject({ id: campaign, status: "cancelled" });
		await w.run();
		expect(await outbox(w)).toEqual([]);
		expect(formsOf((await get("/approvals")).body)).toEqual([]);
	});

	// Catches: a second approval or a second audit row, and an error page for a double click.
	test("two clicks, one after the other or at once: one answer, the second says Already answered", async () => {
		const { forms } = await three();
		for (const [path, fields] of forms.filter(([p]) => p.endsWith("approve"))) {
			const both = await Promise.all([
				answer(path, fields),
				answer(path, fields),
			]);
			expect(both.map((one) => one.statusCode).sort(), path).toEqual([
				303, 409,
			]);
			const stands = await checksumDatabase(w.deps);
			const third = await answer(path, fields);
			expect(third.statusCode, path).toBe(409);
			for (const one of [third, both.find((b) => b.statusCode === 409)]) {
				expect(one?.body).toContain(ANSWERED);
				expect(one?.body).toMatch(/<h1[^>]*>\s*Approvals/);
			}
			expect(await checksumDatabase(w.deps)).toEqual(stands);
		}
		expect(await w.deps.db.select().from(outboundApprovals)).toHaveLength(1);
		for (const action of [
			"outbound_message_approved",
			"follow_up_send_approved",
			"campaign_run_approved",
		])
			expect(await auditRows(w.deps.db, action), action).toHaveLength(1);
	});

	test.each([
		["yes, then no", 0],
		["no, then yes", 1],
	])(
		"%s: the first stands, the second says Already answered",
		async (_n, first) => {
			const { forms } = await three();
			for (const pair of [
				forms.slice(0, 2),
				forms.slice(2, 4),
				forms.slice(4),
			]) {
				const [path, fields] = pair[first] ?? ["", {}];
				const [other, otherFields] = pair[1 - first] ?? ["", {}];
				expect((await answer(path, fields)).statusCode, path).toBe(303);
				await nothingMoves(async () => {
					const late = await answer(other, otherFields);
					// A run already started can still be stopped, on the follow-ups page and not from here.
					expect(late.statusCode, other).toBe(409);
					expect(late.body).toContain(ANSWERED);
				});
			}
		},
	);

	test("the assistant answered first: Already answered, nothing moves", async () => {
		const yes = await plainDraft(w.deps, who.contact_id, "One");
		const no = await plainDraft(w.deps, who.contact_id, "Two");
		const forms = [
			await formOf("message/approve", yes),
			await formOf("message/approve", no),
			await formOf("message/drop", yes),
		];
		await must(
			approveOutboundMessage(w.deps, { message_id: yes, by: "owner" }),
		);
		await must(dropOutboundMessage(w.deps, { message_id: no, by: "owner" }));
		await nothingMoves(async () => {
			for (const [i, path] of [
				"message/approve",
				"message/approve",
				"message/drop",
			].entries()) {
				const late = await answer(path, forms[i] ?? {});
				expect(late.statusCode).toBe(409);
				expect(late.body).toContain(ANSWERED);
			}
		});
	});
});

describe("a form that is old", () => {
	type Make = () => Promise<[string, Form][]>;
	/** The yes and the no as they stood on the screen. */
	const both = async (
		kind: string,
		no: string,
		id: string,
	): Promise<[string, Form][]> => [
		[`${kind}/approve`, await formOf(`${kind}/approve`, id)],
		[`${kind}/${no}`, await formOf(`${kind}/${no}`, id)],
	];
	const draftForm =
		(set: Record<string, unknown>): Make =>
		async () => {
			const id = await plainDraft(w.deps, who.contact_id, "First words");
			const forms = await both("message", "drop", id);
			await w.deps.db
				.update(outboundMessages)
				.set(set)
				.where(eq(outboundMessages.id, id));
			return forms;
		};
	const estimateForm =
		(set: Record<string, unknown>): Make =>
		async () => {
			const made = await waitingDocument(w.deps, "estimate", who);
			const forms = await both("message", "drop", made.message_id);
			await touchDocument(w.deps, "estimate", made.document_id, set);
			return forms;
		};
	const OLD: Readonly<Record<string, Make>> = {
		"other words": draftForm({ body: "Second words" }),
		"another address": draftForm({ toAddress: "+14165550199" }),
		"another channel": draftForm({ channel: "email" }),
		"another version of the estimate": estimateForm({ version: 2 }),
		"another total, and the time it was written": estimateForm({
			totalMinor: 1,
			updatedAt: new Date("2030-02-01T00:00:00Z"),
		}),
		"its estimate gone from it": estimateForm({ messageId: null }),
		"an estimate put on a plain draft": async () => {
			const id = await plainDraft(w.deps, who.contact_id, "First words");
			const forms = await both("message", "drop", id);
			const made = await waitingDocument(w.deps, "estimate", who);
			await touchDocument(w.deps, "estimate", made.document_id, {
				messageId: id,
			});
			return forms;
		},
		"one person fewer in the audience": async () => {
			const id = await waitingCampaign(w);
			const forms = await both("campaign", "cancel", id);
			const [member] = await w.deps.db.select().from(campaignRunMembers);
			await w.deps.db
				.delete(campaignRunMembers)
				.where(
					and(
						eq(campaignRunMembers.runId, id),
						eq(campaignRunMembers.contactId, member?.contactId ?? ""),
					),
				);
			return forms;
		},
		"another announcement": async () => {
			const id = await waitingCampaign(w);
			const forms = await both("campaign", "cancel", id);
			await w.deps.db.execute(
				sql`update announcements set subject = 'half price roofs'`,
			);
			return forms;
		},
		"the automatic message to another number": async () => {
			const { queue_id, phone } = await waitingReminder(w);
			const forms = await both("follow-up", "decline", queue_id);
			await w.deps.db
				.update(contacts)
				.set({ phoneE164: "+14165550177" })
				.where(eq(contacts.phoneE164, phone));
			return forms;
		},
		"the automatic message of another amount": async () => {
			const { queue_id, invoice_id } = await waitingReminder(w);
			const forms = await both("follow-up", "decline", queue_id);
			await must(
				recordPayment(w.deps, {
					invoice_id,
					amount: "100",
					method: "cheque",
					received_on: w.now().toISOString().slice(0, 10),
				}),
			);
			return forms;
		},
	};

	// Catches: an approval, or a no, of words, a document, an audience or an address other than shown.
	test.each(Object.entries(OLD))(
		"%s: refused, the list is shown again, nothing is written",
		async (_name, make) => {
			const forms = await make();
			await nothingMoves(async () => {
				for (const [path, form] of forms) {
					const refused = await answer(path, form);
					expect(refused.statusCode, path).toBe(409);
					expect(refused.body, path).toContain(CHANGED);
					expect(refused.body, path).toMatch(/<h1[^>]*>\s*Approvals/);
					// The item is there again, with a form of its own.
					expect(
						formsOf(refused.body).map((one) => one.fields.id),
						path,
					).toContain(form.id);
				}
			});
		},
	);

	// Catches: "Already answered." said of a message nobody answered.
	test("an estimate really revised meanwhile: its message was withdrawn, and the page says so", async () => {
		const made = await waitingDocument(w.deps, "estimate", who);
		const forms = await both("message", "drop", made.message_id);
		await must(
			reviseEstimate(
				w.deps,
				{
					estimate_id: made.document_id,
					title: "Deck",
					notes: "",
					valid_until: "2030-01-31",
					lines: [ownerLine({ quantity: "1", amount: "2000" })],
					reopen: true,
				},
				OWNER_PAGE,
			),
		);
		await nothingMoves(async () => {
			for (const [path, form] of forms) {
				const refused = await answer(path, form);
				expect(refused.statusCode, path).toBe(409);
				expect(refused.body, path).toMatch(/<h1[^>]*>\s*Approvals/);
				expect(refused.body, path).toContain(WITHDRAWN);
				expect(mainOf(refused.body), path).toMatch(
					new RegExp(`href="/[a-z/-]*${made.document_id}"`),
				);
				expect(refused.body, path).not.toContain(ANSWERED);
			}
		});
	});

	// A visit that moved is the same shape: nobody answered, so "Already answered." is not true.
	test("a visit moved meanwhile: its message was withdrawn, and the page says so", async () => {
		const call_id = await addCall(w, {});
		const starts = new Date(w.now().getTime() + 2 * 86_400_000);
		const visit_id = await addVisit(w, who.contact_id, starts, {
			createdByCallId: call_id,
			visitNumber: "20301129",
		});
		const message_id = randomUUID();
		await w.deps.db.insert(outboundMessages).values({
			id: message_id,
			callId: call_id,
			contactId: who.contact_id,
			channel: "sms",
			toAddress: "+14165550123",
			template: "web_first_reply",
			body: "Your visit is booked.",
			idempotencyKey: randomUUID(),
			createdAt: w.now(),
		});
		const forms = await both("message", "drop", message_id);
		const moved = new Date(starts.getTime() + 86_400_000);
		await inTransaction(w.deps, (_tx, txDeps) =>
			refreshVisitMessages(txDeps, {
				old: {
					id: visit_id,
					starts_at: starts,
					ends_at: new Date(starts.getTime() + HOUR),
				},
				moved_to: {
					id: randomUUID(),
					starts_at: moved,
					ends_at: new Date(moved.getTime() + HOUR),
					visit_number: "20301129",
				},
				actor: "owner",
			}),
		);
		const [fresh] = await w.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.template, "visit_moved"));
		if (fresh === undefined) throw new Error("no new message");
		expect(fresh.id).not.toBe(message_id);
		expect(fresh.body).toContain("your visit is now on");
		await nothingMoves(async () => {
			for (const [path, form] of forms) {
				const refused = await answer(path, form);
				expect(refused.statusCode, path).toBe(409);
				expect(refused.body, path).toMatch(/<h1[^>]*>\s*Approvals/);
				expect(refused.body, path).toContain(VISIT_WITHDRAWN);
				expect(refused.body, path).not.toContain(ANSWERED);
				expect(
					formsOf(refused.body).map((one) => one.fields.id),
					path,
				).toContain(fresh.id);
				expect(
					formsOf(refused.body).map((one) => one.fields.id),
					path,
				).not.toContain(message_id);
				expect(refused.body, path).toContain(fresh.body);
			}
		});
	});

	test("an estimate that was answered is Already answered, not withdrawn", async () => {
		for (const path of ["message/approve", "message/drop"]) {
			const made = await waitingDocument(w.deps, "estimate", who);
			const form = await formOf(path, made.message_id);
			expect((await answer(path, form)).statusCode).toBe(303);
			const late = await answer(path, form);
			expect(late.statusCode, path).toBe(409);
			expect(late.body, path).toContain(ANSWERED);
			expect(late.body, path).not.toContain(WITHDRAWN);
		}
	});

	// C4: the automatic message's own words moved: No is all that is offered.
	test("an automatic message whose words have moved offers No, and says why", async () => {
		const { queue_id, phone } = await waitingReminder(w);
		const form = await formOf("follow-up/approve", queue_id);
		await w.deps.db
			.update(contacts)
			.set({ phoneE164: "+14165550177" })
			.where(eq(contacts.phoneE164, phone));
		expect(await offered(queue_id)).toEqual(["/approvals/follow-up/decline"]);
		expect((await get("/approvals")).body).toContain(
			"Its words have changed since it was prepared, so it cannot go.",
		);
		expect(
			(
				await answer(
					"follow-up/decline",
					await formOf("follow-up/decline", queue_id),
				)
			).statusCode,
		).toBe(303);
		expect(form.id).toBe(queue_id);
	});

	// An answer after the end of what was shown.
	test("a campaign that lapsed, an estimate past its last day: 422 in the service's words", async () => {
		const run = await waitingCampaign(w);
		const campaign = await formOf("campaign/approve", run);
		const made = await waitingDocument(w.deps, "estimate", who);
		const estimate = await formOf("message/approve", made.message_id);
		w.advance(Math.max(RUN_LIFE_MS, 40 * 86_400_000));
		await nothingMoves(async () => {
			for (const [path, form] of [
				["campaign/approve", campaign],
				["message/approve", estimate],
			] as const) {
				const refused = await answer(path, form);
				expect(refused.statusCode, path).toBe(422);
				expect(refused.body, path).not.toContain(INCOMPLETE);
			}
		});
	});

	test("an automatic message whose last moment has passed is not approved, and never goes", async () => {
		const { queue_id } = await waitingReminder(w);
		const form = await formOf("follow-up/approve", queue_id);
		w.advance(3 * 86_400_000);
		await nothingMoves(async () => {
			expect(
				(await answer("follow-up/approve", form)).statusCode,
			).toBeGreaterThanOrEqual(400);
		});
		await w.run();
		expect(await outbox(w)).toEqual([]);
		expect(await offered(queue_id)).not.toContain(
			"/approvals/follow-up/approve",
		);
	});
});

describe("a form that is cut short or made up", () => {
	// Catches: a hash that may be left out, a field that is not looked at, one that is added (`by`).
	test("every field of every answer is needed, and no other is let in: 422, nothing written", async () => {
		const { forms, draft } = await three();
		const all: [string, Form][] = [
			...forms,
			[
				"message/change",
				{ ...(await changeForm(draft)), body: "Second words" },
			],
		];
		expect(all).toHaveLength(APPROVAL_ANSWERS.size);
		await nothingMoves(async () => {
			for (const [path, fields] of all) {
				for (const name of Object.keys(fields)) {
					const { [name]: _gone, ...rest } = fields;
					const refused = await answer(path, rest);
					expect(refused.statusCode, `${path} without ${name}`).toBe(422);
					expect(refused.body).toContain(INCOMPLETE);
					if (name !== "body")
						expect(
							(await answer(path, { ...fields, [name]: "" })).statusCode,
							`${path}, ${name} empty`,
						).toBe(422);
				}
				for (const more of [
					{ by: "someone" },
					{ to: "+14165550199" },
					{ approved: "1" },
				])
					expect(
						(await answer(path, { ...fields, ...more })).statusCode,
						`${path} with ${Object.keys(more)}`,
					).toBe(422);
				expect((await answer(path, {})).statusCode, path).toBe(422);
			}
		});
	});

	// The answer goes back to one of two pages; no address from a form is followed.
	test.each([
		"https://evil.example/",
		"//evil.example",
		"/calls",
		"/",
		"Home",
		"home ",
		"approvals\r\nlocation: //evil.example",
	])(
		"a place to go back to that is not one of the two (%j) is 422",
		async (from) => {
			const { forms } = await three();
			await nothingMoves(async () => {
				for (const [path, fields] of forms) {
					const refused = await answer(path, { ...fields, from });
					expect(refused.statusCode, path).toBe(422);
					expect(refused.headers.location).toBeUndefined();
				}
			});
		},
	);

	test("a document that is not one: 422; another than the one shown: 409; nothing written", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "First words");
		const made = await waitingDocument(w.deps, "estimate", who);
		const form = await formOf("message/approve", made.message_id);
		const bare = await formOf("message/approve", id);
		expect(bare.document).toBe("none");
		const [kind, doc, version, ms] = (form.document ?? "").split(":");
		expect([kind, doc, version]).toEqual(["estimate", made.document_id, "1"]);
		await nothingMoves(async () => {
			for (const document of [
				"None",
				"estimate",
				`estimate:${doc}`,
				`estimate:${doc}:1`,
				`estimate:${doc}:1:${ms}:`,
				`estimate:${doc}:1:${ms}:x`,
				`estimate:${doc}:one:${ms}`,
				`estimate:${doc}:-1:${ms}`,
				`estimate:${doc}:1.5:${ms}`,
				`estimate:${doc}:1:`,
				`estimate:not-an-id:1:${ms}`,
				`quote:${doc}:1:${ms}`,
				`toString:${doc}:1:${ms}`,
				` ${form.document}`,
			])
				for (const path of ["message/approve", "message/drop"])
					expect(
						(await answer(path, { ...form, document })).statusCode,
						document,
					).toBe(422);
			for (const document of [
				"none",
				`estimate:${doc}:2:${ms}`,
				`estimate:${doc}:1:${Number(ms) + 1}`,
				`estimate:${randomUUID()}:1:${ms}`,
				`invoice:${doc}:1:${ms}`,
			])
				for (const path of ["message/approve", "message/drop"]) {
					const refused = await answer(path, { ...form, document });
					expect(refused.statusCode, document).toBe(409);
					expect(refused.body).toContain(CHANGED);
				}
			expect(
				(
					await answer("message/approve", {
						...bare,
						document: form.document ?? "",
					})
				).statusCode,
			).toBe(409);
		});
	});

	// Catches: one item's hash good for another.
	test("the hash of another item, or none of anyone's: refused, nothing written", async () => {
		const { forms } = await three();
		const other = await plainDraft(w.deps, who.contact_id, "Other words");
		const theirs = await formOf("message/approve", other);
		await nothingMoves(async () => {
			for (const [path, fields] of forms) {
				const name =
					"payload_sha256" in fields ? "payload_sha256" : "content_sha256";
				for (const wrong of [theirs.content_sha256 ?? "", "0".repeat(64)]) {
					expect(
						(await answer(path, { ...fields, [name]: wrong })).statusCode,
						path,
					).toBe(409);
				}
			}
		});
	});

	test("an item that is not there: 404; an answer that is not one: 404; nothing written", async () => {
		const { forms } = await three();
		await nothingMoves(async () => {
			for (const [path, fields] of forms)
				expect(
					(await answer(path, { ...fields, id: randomUUID() })).statusCode,
					path,
				).toBe(404);
			for (const path of [
				"message/send",
				"message/release",
				"message/constructor",
				"constructor/approve",
				"__proto__/approve",
				"follow_up/approve",
				"campaign/decline",
				"follow-up/drop",
				"all/approve",
				"message/approve/all",
			])
				expect((await answer(path, forms[0]?.[1] ?? {})).statusCode, path).toBe(
					404,
				);
			for (const method of ["GET", "PUT", "DELETE"] as const)
				expect(
					(
						await app.inject({
							method,
							url: "/approvals/message/approve",
							headers: { authorization: GOOD_AUTH, ...OWN_ORIGIN },
						})
					).statusCode,
					method,
				).toBe(404);
		});
	});

	// FL-74 on the new routes, item by item (the walk of every route is admin_origin.test.ts).
	test("from another site, or with no origin: 403, nothing written", async () => {
		const { forms } = await three();
		await nothingMoves(async () => {
			for (const [path, fields] of forms)
				for (const headers of [
					{},
					{ host: OWN_ORIGIN.host, origin: "http://evil.example" },
					{ host: OWN_ORIGIN.host, origin: "null" },
				])
					expect(
						(
							await app.inject({
								method: "POST",
								url: `/approvals/${path}`,
								headers: {
									authorization: GOOD_AUTH,
									"content-type": "application/x-www-form-urlencoded",
									...headers,
								},
								payload: new URLSearchParams(fields).toString(),
							})
						).statusCode,
						path,
					).toBe(403);
		});
	});
});

describe("Change", () => {
	const change = (form: Form, body: string) =>
		answer("message/change", { ...form, body });
	const page = (id: string) => get(`/approvals/message/${id}`);

	test("only for a message without a document that waits", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "First words");
		const made = await waitingDocument(w.deps, "estimate", who);
		const gone = await plainDraft(w.deps, who.contact_id, "Gone words");
		await must(dropOutboundMessage(w.deps, { message_id: gone, by: "owner" }));
		const list = mainOf((await get("/approvals")).body);
		expect(list).toContain(`href="/approvals/message/${id}"`);
		expect(list).not.toContain(`href="/approvals/message/${made.message_id}"`);
		expect((await page(id)).statusCode).toBe(200);
		for (const no of [made.message_id, gone, randomUUID(), "not-an-id", "%00"])
			expect((await page(no)).statusCode, no).toBe(404);
	});

	// C9. The program makes such a message again when the visit moves, and the owner's words go.
	test("beside Change on a message about a visit it says that a moved visit takes the words", async () => {
		const plainId = await plainDraft(w.deps, who.contact_id, "First words");
		expect(mainOf((await get("/approvals")).body)).not.toContain(VISIT);
		for (const template of [
			"web_first_reply",
			"visit_moved",
			"visit_cancelled",
		])
			await w.deps.db.insert(outboundMessages).values({
				contactId: who.contact_id,
				channel: "sms",
				toAddress: "+14165550123",
				template,
				body: `About the visit: ${template}`,
				idempotencyKey: randomUUID(),
				createdAt: w.now(),
			});
		const main = mainOf((await get("/approvals")).body);
		expect(main.split(VISIT).length - 1).toBe(3);
		expect(main).toContain(`href="/approvals/message/${plainId}"`);
	});

	test("the form holds the words as they are, and its hash", async () => {
		const id = await plainDraft(
			w.deps,
			who.contact_id,
			"Line one\nLine two </textarea><script>alert(1)</script>",
		);
		const { body } = await page(id);
		expect(activeProblems(body)).toEqual([]);
		expect(structureProblems(body)).toEqual([]);
		const form = formsOf(body).find(
			(one) => one.action === "/approvals/message/change",
		);
		expect(form?.fields).toEqual(await changeForm(id));
		expect(
			plain(
				/<textarea[^>]*>([\s\S]*?)<\/textarea>/.exec(form?.inner ?? "")?.[1] ??
					"",
			).trim(),
		).toBe("Line one\nLine two </textarea><script>alert(1)</script>");
		expect(form?.inner).toMatch(/<textarea[^>]*name="body"/);
	});

	test("the new words wait; every old form is refused as changed; the new one works", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "First words");
		const yes = await formOf("message/approve", id);
		const no = await formOf("message/drop", id);
		const old = await changeForm(id);
		const done = await change(old, "Second words");
		expect([done.statusCode, done.headers.location]).toEqual([
			303,
			"/approvals",
		]);
		const { body } = await get("/approvals");
		expect(body).toContain("Second words");
		expect(body).not.toContain("First words");
		await nothingMoves(async () => {
			for (const refused of [
				await answer("message/approve", yes),
				await answer("message/drop", no),
				await change(old, "Third words"),
			]) {
				expect(refused.statusCode).toBe(409);
				expect(refused.body).toContain(CHANGED);
				expect(refused.body).toContain("Second words");
			}
		});
		expect(
			(await answer("message/approve", await formOf("message/approve", id)))
				.statusCode,
		).toBe(303);
		expect(await w.deps.db.select().from(outboundApprovals)).toHaveLength(1);
	});

	// A browser sends a text box's line ends as CRLF.
	test("sent back as it was, with a browser's line ends: nothing is written", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "Line one\nLine two");
		const form = await changeForm(id);
		await nothingMoves(async () => {
			expect((await change(form, "Line one\r\nLine two")).statusCode).toBe(303);
		});
	});

	test("words that cannot be used, a message with a document, one answered: refused, nothing written", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "First words");
		const form = await changeForm(id);
		const made = await waitingDocument(w.deps, "estimate", who);
		const gone = await plainDraft(w.deps, who.contact_id, "Gone words");
		const goneForm = await changeForm(gone);
		const carried = {
			id: made.message_id,
			content_sha256:
				(await formOf("message/approve", made.message_id)).content_sha256 ?? "",
			from: "approvals",
		};
		await must(
			approveOutboundMessage(w.deps, { message_id: gone, by: "owner" }),
		);
		await nothingMoves(async () => {
			expect([400, 422]).toContain((await change(form, "")).statusCode);
			// `bad_words` is 400, with words; what was typed is not given back.
			for (const body of [
				"   ",
				"x".repeat(4001),
				`Pay with ${TEST_CARD}`,
				"New\u0000words",
				"New\u0007words",
				"New\u001b[31mwords",
				"New\u007fwords",
			]) {
				const refused = await change(form, body);
				expect(refused.statusCode, JSON.stringify(body.slice(0, 20))).toBe(400);
				expect(refused.headers["content-type"]).toMatch(/^text\/html/);
				expect(refused.body).not.toContain(TEST_CARD);
				for (const code of [0, 7, 27, 127])
					expect(refused.body).not.toContain(String.fromCharCode(code));
			}
			expect((await change(carried, "Cheaper words")).statusCode).toBe(422);
			const late = await change(goneForm, "Other words");
			expect(late.statusCode).toBe(409);
			expect(late.body).toContain(ANSWERED);
		});
	});
});

describe("what the buttons say (the Coordinator's second ruling)", () => {
	const state = async (sending: "off" | "on" | "not_known") => {
		if (sending === "not_known") return;
		await recordClock(w.deps, { ok: true });
		await recordWorker(w.deps, sending);
	};
	/*
	 * One button word; the line beside it says what is known of sending, and the foot says the same.
	 * Catches: "Approve and send", which nothing can promise for one message; a yes in test mode that
	 * reads as if nothing could ever come of it; and a line that says another thing than the foot.
	 */
	test.each(["off", "on", "not_known"] as const)(
		"sending %s: Approve, with its line, and the foot agrees",
		async (sending) => {
			const { forms } = await three();
			await state(sending);
			const { body } = await get("/approvals");
			// The list that a refusal shows again says it too.
			const again = await answer("message/approve", {
				...(forms[0]?.[1] ?? {}),
				content_sha256: "0".repeat(64),
			});
			expect(again.statusCode).toBe(409);
			for (const page of [body, again.body]) {
				const main = mainOf(page);
				const yes = formsOf(main).filter((one) =>
					one.action.endsWith("/approve"),
				);
				expect(yes).toHaveLength(3);
				for (const one of yes) expect(one.buttons).toEqual(["Approve"]);
				expect(main.split(LINES[sending]).length - 1).toBeGreaterThanOrEqual(3);
				for (const other of ["off", "on", "not_known"] as const)
					if (other !== sending) expect(page).not.toContain(LINES[other]);
				expect(page).not.toContain("Approve and send");
				const said = sendingSaid(page);
				expect(said).toHaveLength(1);
				expect(LINES[sending].startsWith(said[0] ?? "-")).toBe(true);
				expect(
					page.slice(page.indexOf('<footer class="site-footer"')),
				).toContain(said[0]);
			}
		},
	);

	test("with nothing that waits the foot still says what is known, and one thing", async () => {
		await state("on");
		expect(sendingSaid((await get("/approvals")).body)).toEqual([
			"Sending: on",
		]);
	});

	test("the state cannot be read: not known, and the page stands", async () => {
		await three();
		await state("off");
		await w.deps.db.execute(sql`alter table process_heartbeats rename to gone`);
		const { statusCode, body } = await get("/approvals");
		expect(statusCode).toBe(200);
		expect(sendingSaid(body)).toEqual(["Sending: not known"]);
		expect(mainOf(body)).toContain("Sending: not known");
	});
});

describe("lately answered (FL-119)", () => {
	const lately = async () => {
		const { body } = await get("/approvals");
		const at = body.indexOf("Lately answered");
		return at < 0 ? "" : body.slice(at, body.indexOf("</main>"));
	};

	test("each answered message with its own record's words, whatever the worker does now", async () => {
		const prepared = await plainDraft(w.deps, who.contact_id, "Prepared one");
		const delivered = await plainDraft(w.deps, who.contact_id, "Delivered one");
		for (const id of [prepared, delivered])
			await answer("message/approve", await formOf("message/approve", id));
		const at = new Date(w.now().getTime() - 86_400_000);
		await w.deps.db.insert(carrierDeliveries).values({
			id: randomUUID(),
			source: "outbound_message",
			sourceId: delivered,
			idempotencyKey: `outbound:${delivered}`,
			recipientKind: "customer",
			channel: "sms",
			toAddress: "+14165550123",
			state: "delivered",
			attempts: 1,
			createdAt: at,
			updatedAt: at,
		});
		await recordClock(w.deps, { ok: true });
		await recordWorker(w.deps, "off");
		const shown = await lately();
		expect(shown.match(/>Delivered</g)).toHaveLength(1);
		expect(shown.match(/>Prepared</g)).toHaveLength(1);
	});

	// "Prepared" beside a message that was taken back would say that it may still go.
	test("one that was dropped is not called Prepared", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "Dropped one");
		await answer("message/drop", await formOf("message/drop", id));
		expect(await lately()).not.toContain(">Prepared<");
	});

	test("ten at the most", async () => {
		for (let i = 0; i < 12; i++) {
			const id = await plainDraft(w.deps, who.contact_id, `Words ${i}`);
			await must(
				approveOutboundMessage(w.deps, { message_id: id, by: "owner" }),
			);
		}
		expect((await lately()).match(/>Prepared</g)).toHaveLength(10);
	});
});

describe("hostile stored text", () => {
	const HOSTILE =
		'<script>alert(1)</script>"><svg onload=alert(2)></textarea></form><form action="//evil.example" method="post">';

	// Catches: a name, an address, words or a subject put on the page as markup.
	test("in words, names, subjects, summaries: shown as text, and adds no form", async () => {
		await w.deps.db
			.update(contacts)
			.set({ fullName: HOSTILE })
			.where(eq(contacts.id, who.contact_id));
		await plainDraft(w.deps, who.contact_id, `${HOSTILE} in the words`);
		await waitingDocument(w.deps, "estimate", who);
		await waitingCampaign(w, "<b>fencing</b> & more", HOSTILE);
		await buyerRequest(w, { name: HOSTILE });
		await proposedFact(w, HOSTILE);
		await assistantLine(w, { summary: HOSTILE });
		await w.deps.db.insert(outboundMessages).values({
			channel: "email",
			toAddress: `"><img src=x onerror=alert(3)>@example.test`,
			template: "owner_draft",
			body: "Words",
			idempotencyKey: randomUUID(),
			createdAt: w.now(),
		});
		const { statusCode, body } = await get("/approvals");
		expect(statusCode).toBe(200);
		expect(activeProblems(body)).toEqual([]);
		expect(structureProblems(body)).toEqual([]);
		expect(body).not.toMatch(/<script>|<svg onload|<img src=x|<b>fencing/);
		expect(body).toContain("&lt;b&gt;fencing&lt;/b&gt; &amp; more");
		for (const form of formsOf(body))
			expect(form.action).toMatch(/^\/approvals\/[a-z-]+\/[a-z]+$/);
	});

	test("in what a form sends: not given back as markup", async () => {
		const id = await plainDraft(w.deps, who.contact_id, "First words");
		const form = await formOf("message/approve", id);
		for (const fields of [
			{ ...form, document: HOSTILE },
			{ ...form, from: HOSTILE },
			{ ...form, content_sha256: HOSTILE },
			{ ...form, id: HOSTILE },
		]) {
			const refused = await answer("message/approve", fields);
			expect(refused.statusCode).toBeGreaterThanOrEqual(400);
			expect(refused.body).not.toContain("<script>alert(1)");
		}
		const odd = await get(`/approvals/message/${encodeURIComponent(HOSTILE)}`);
		expect(odd.statusCode).toBe(404);
		expect(odd.body).not.toContain("<script>alert(1)");
	});
});

describe("one queue only (C10)", () => {
	test("no other page offers one of these approvals, and the old posts are gone", async () => {
		const { draft, reminder, campaign, forms } = await three();
		for (const url of [...listPages(), `/contacts/${who.contact_id}`]) {
			if (url === "/approvals") continue;
			const { body } = await get(url);
			expect(body, url).not.toMatch(
				/run-approve|send-approve|send-decline|action="\/approvals/,
			);
			for (const id of [draft, reminder.queue_id])
				expect(
					formsOf(body).filter((form) =>
						Object.values(form.fields).includes(id),
					),
					url,
				).toEqual([]);
		}
		expect(mainOf((await get("/follow-ups")).body)).toContain(
			'href="/approvals"',
		);
		await nothingMoves(async () => {
			for (const [path, fields] of [
				["run-approve", { run_id: campaign }],
				[
					"send-approve",
					{
						queue_id: reminder.queue_id,
						payload_sha256: forms[2]?.[1].payload_sha256 ?? "",
					},
				],
				["send-decline", { queue_id: reminder.queue_id }],
			] as const)
				expect(
					(await post(`/follow-ups/${path}`, { ...fields })).statusCode,
					path,
				).toBe(404);
		});
	});

	test("a run already approved can still be stopped on its own page; one that waits only here", async () => {
		const run = await waitingCampaign(w);
		const stop = async () =>
			formsOf((await get("/follow-ups")).body).filter(
				(form) =>
					form.action === "/follow-ups/run-cancel" &&
					form.fields.run_id === run,
			);
		expect(await stop()).toEqual([]);
		await answer("campaign/approve", await formOf("campaign/approve", run));
		expect(await stop()).toHaveLength(1);
	});
});
