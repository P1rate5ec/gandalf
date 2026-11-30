import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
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
import { followUpsView } from "../../../src/services/follow_ups/console.js";
import { approveSend } from "../../../src/services/follow_ups/owner_offers.js";
import { setExtraSwitch } from "../../../src/services/follow_ups/owner_switches.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import { issueInvoice } from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { approveOutboundMessage } from "../../../src/services/owner/outbound_approval.js";
import {
	approved,
	contactWith,
	must,
	queue,
	type World,
} from "../follow_ups/support.js";
import { buildFixtureLogin, GOOD_AUTH } from "../http/support.js";
import { toolBench } from "../owner/tool_bench.js";
import { approvalsWorld, realPort } from "./approvals_world.js";
import { customer, ownerLine } from "./support.js";
import { plainDraft } from "./waiting_documents.js";

/*
 * m-1, round 1 ruling: the card-shaped-address check sits where every approve goes through, in the
 * services that approve a message and a follow-up, and fails closed. So no path can approve such
 * an address. Each path is driven through its public interface. Every name, number and address is
 * made up.
 */

const WORDS = "About the deck boards.";
/** A reminder needs a number the phone library calls valid; this one also passes mayBeCard. */
const PHONE_CARD = "+4915735797008";
const CARD_IN_WORDS = "4111 1111 1111 1111";
const MESSAGE_CARDS: [string, string][] = [
	["16 digits", "+4111111111111111"],
	["spaced", "+4111 1111 1111 1111"],
	["13 digits", "+4222222222222"],
	["19 digits", "+4111111111111111110"],
];
const ORDINARY = [
	["sms", "+14165550100"],
	["email", "ada@example.test"],
	["email", "bob2024@example.test"],
] as const;

let w: World;
beforeEach(async () => {
	w = await approvalsWorld();
});
afterEach(async () => {
	await w.close();
});

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** The 4-digit runs of a number that stand in a text; ids are left out. */
function runsIn(text: string, number: string): string[] {
	const digits = number.replace(/\D/g, "");
	const bare = text.replace(UUID, " ");
	const found = new Set<string>();
	for (let i = 0; i <= digits.length - 4; i++) {
		const run = digits.slice(i, i + 4);
		if (bare.includes(run)) found.add(run);
	}
	return [...found];
}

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

/** An invoice reminder that waits for a yes. */
async function reminderTo(
	phoneE164: string,
	fullName = "Robin Payer",
): Promise<string> {
	const person = await contactWith(w, "service", { fullName, phoneE164 });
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

const messageState = async (id: string) => ({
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
const followUpState = async (id: string) => ({
	state: (await queue(w)).find((r) => r.id === id)?.state,
	approvals: (
		await w.deps.db
			.select()
			.from(sendApprovals)
			.where(eq(sendApprovals.queueId, id))
	).length,
});
const UNTOUCHED = { status: "pending_approval", approvals: 0 };
const STILL_WAITS = { state: "pending_approval", approvals: 0 };

/** The arguments of release_message, as list_waiting_messages gives them. */
async function releaseArgs(queue_id: string) {
	const view = await followUpsView(w.deps, { now: w.deps.clock.now() });
	const row = view.waiting.find((one) => one.id === queue_id);
	if (!row?.body || !row.payload_sha256) throw new Error("not listed");
	return {
		queue_id,
		payload_sha256: row.payload_sha256,
		to: row.to,
		body: row.body,
	};
}

async function deliver(argv: string[]) {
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
	const code = await runDeliver(argv, ctx);
	return { code, out };
}

describe("the services that approve refuse a card-shaped address", () => {
	test.each(MESSAGE_CARDS)("message, %s", async (_label, address) => {
		const id = await draftTo(address);
		const done = await approveOutboundMessage(w.deps, {
			message_id: id,
			by: "owner",
		});
		expect({
			ok: done.ok,
			runs: runsIn(JSON.stringify(done), address),
			...(await messageState(id)),
		}).toEqual({ ok: false, runs: [], ...UNTOUCHED });
	});

	test("follow-up", async () => {
		const id = await reminderTo(PHONE_CARD);
		const done = await approveSend(w.deps, { queue_id: id });
		expect({
			ok: done.ok,
			runs: runsIn(JSON.stringify(done), PHONE_CARD),
			...(await followUpState(id)),
		}).toEqual({ ok: false, runs: [], ...STILL_WAITS });
	});
});

describe("the owner agent cannot approve a card-shaped address", () => {
	test("outgoing_release", async () => {
		const address = "+4111111111111111";
		const id = await draftTo(address);
		const bench = await toolBench(w.deps);
		const result = await bench.run("outgoing_release", { message_id: id });
		expect({
			released: result.status === "ok",
			result: runsIn(JSON.stringify(result), address),
			spoken: runsIn(bench.said(), address),
			...(await messageState(id)),
		}).toEqual({ released: false, result: [], spoken: [], ...UNTOUCHED });
	});

	test("release_message", async () => {
		const id = await reminderTo(PHONE_CARD);
		const bench = await toolBench(w.deps);
		const result = await bench.run("release_message", await releaseArgs(id));
		expect({
			released: result.status === "ok",
			result: runsIn(JSON.stringify(result), PHONE_CARD),
			spoken: runsIn(bench.said(), PHONE_CARD),
			...(await followUpState(id)),
		}).toEqual({ released: false, result: [], spoken: [], ...STILL_WAITS });
	});
});

describe("the delivery command cannot approve a card-shaped address", () => {
	test.each(MESSAGE_CARDS)("--approve, %s", async (_label, address) => {
		const id = await draftTo(address);
		const done = await deliver(["--approve", id, "--by", "the owner"]);
		expect({
			code: done.code,
			runs: runsIn(done.out, address),
			...(await messageState(id)),
		}).toEqual({ code: 1, runs: [], ...UNTOUCHED });
	});
});

/* Invariant 6: no card number on the card by way of the words or the person's name. */
describe("an approvals card holds no card number in its words or name", () => {
	let app: FastifyInstance;
	beforeEach(async () => {
		app = buildAdminApp({
			services: w.deps,
			login: await buildFixtureLogin(),
			messages: realPort(w),
		});
		await app.ready();
	});
	afterEach(async () => {
		await app.close();
	});
	const readPage = async (url = "/approvals") => {
		const { statusCode, body } = await app.inject({
			method: "GET",
			url,
			headers: { authorization: GOOD_AUTH },
		});
		expect(statusCode).toBe(200);
		return body.replace(/<[^>]*>/g, " ");
	};

	test("a message whose words hold a card number", async () => {
		const id = await draftTo("+14165550100");
		/* As a row already stored could hold it, whatever drafting refuses today. */
		await w.deps.db
			.update(outboundMessages)
			.set({ body: `Your card ${CARD_IN_WORDS} is on file.` })
			.where(eq(outboundMessages.id, id));
		expect(runsIn(await readPage(), CARD_IN_WORDS)).toEqual([]);
	});

	test("a message to a person whose name is a card number", async () => {
		await draftTo("+14165550100", "sms", `Ada ${CARD_IN_WORDS}`);
		expect(runsIn(await readPage(), CARD_IN_WORDS)).toEqual([]);
	});

	test("the change-words page of that person", async () => {
		const id = await draftTo("+14165550100", "sms", `Ada ${CARD_IN_WORDS}`);
		const page = await readPage(`/approvals/message/${id}`);
		expect(runsIn(page, CARD_IN_WORDS)).toEqual([]);
	});

	test("a follow-up to a person whose name is a card number", async () => {
		await reminderTo("+14165550100", "Robin Payer");
		await w.deps.db
			.update(contacts)
			.set({ fullName: `Robin ${CARD_IN_WORDS}` })
			.where(eq(contacts.phoneE164, "+14165550100"));
		expect(runsIn(await readPage(), CARD_IN_WORDS)).toEqual([]);
	});
});

describe("guards: an ordinary address is approved through each path", () => {
	test.each(ORDINARY)("the service, %s %s", async (channel, address) => {
		const id = await draftTo(address, channel);
		const done = await approveOutboundMessage(w.deps, {
			message_id: id,
			by: "owner",
		});
		expect(done.ok).toBe(true);
		expect(await messageState(id)).toEqual({
			status: "approved",
			approvals: 1,
		});
	});

	test.each(ORDINARY)("outgoing_release, %s %s", async (channel, address) => {
		const id = await draftTo(address, channel);
		const bench = await toolBench(w.deps);
		const result = await bench.run("outgoing_release", { message_id: id });
		expect(result.status).toBe("ok");
		expect((await messageState(id)).status).toBe("approved");
	});

	test.each(ORDINARY)("--approve, %s %s", async (channel, address) => {
		const id = await draftTo(address, channel);
		const done = await deliver(["--approve", id, "--by", "the owner"]);
		expect(done.code).toBe(0);
		expect((await messageState(id)).status).toBe("approved");
	});

	test("the follow-up service", async () => {
		const id = await reminderTo("+14165550100");
		expect((await approveSend(w.deps, { queue_id: id })).ok).toBe(true);
		expect((await followUpState(id)).state).toBe("queued");
	});

	test("release_message", async () => {
		const id = await reminderTo("+14165550100");
		const bench = await toolBench(w.deps);
		const result = await bench.run("release_message", await releaseArgs(id));
		expect(result.status).toBe("ok");
		expect((await followUpState(id)).state).toBe("queued");
	});
});
