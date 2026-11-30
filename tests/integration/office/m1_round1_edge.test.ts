import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { deliverySender } from "../../../src/cli/carrier_settings.js";
import { type DeliverContext, runDeliver } from "../../../src/cli/deliver.js";
import { loadEnv } from "../../../src/config/env.js";
import {
	outboundMessages,
	ownerAgentApprovals,
} from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import {
	addAnnouncement,
	approveCampaignRun,
	prepareCampaignRun,
} from "../../../src/services/follow_ups/owner_campaigns.js";
import {
	approveOutboundMessage,
	listWaitingMessages,
} from "../../../src/services/owner/outbound_approval.js";
import {
	approved,
	completedJob,
	contactWith,
	must,
	on,
	outbox,
	queue,
	type World,
} from "../follow_ups/support.js";
import { buildFixtureLogin, GOOD_AUTH } from "../http/support.js";
import { toolBench } from "../owner/tool_bench.js";
import { approvalsWorld, realPort } from "./approvals_world.js";
import { customer } from "./support.js";
import { plainDraft } from "./waiting_documents.js";

/*
 * M1-Q6: edge review of m-1 round 1 (36dd3a7). "guard:" tests hold where the build is right.
 * The change-words box and the approval_facts readers are another author's (m1_round2). Every
 * name, number and address is made up; the card is a published test number.
 */

/** A reminder or campaign goes only to a number the phone library calls valid; this one passes mayBeCard. */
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

async function message(
	over: { fullName?: string; body?: string; to?: string; email?: string } = {},
): Promise<string> {
	const email = over.email;
	const who = await customer(w.deps, {
		fullName: over.fullName ?? "Ada Owner",
		phoneE164: over.to ?? "+14165550100",
		phoneOwnership: "caller_id",
		email: email ?? "ada@example.test",
	});
	const id = await plainDraft(
		w.deps,
		who.contact_id,
		"About the deck boards.",
		email === undefined ? "sms" : "email",
	);
	/* As a stored row could hold it. */
	if (over.body !== undefined)
		await w.deps.db
			.update(outboundMessages)
			.set({ body: over.body })
			.where(eq(outboundMessages.id, id));
	return id;
}

const pageText = async () =>
	(
		await app.inject({
			method: "GET",
			url: "/approvals",
			headers: { authorization: GOOD_AUTH },
		})
	).body.replace(/<[^>]*>/g, " ");

/** What the owner is asked when the assistant wants to release the message. */
async function askedFor(message_id: string): Promise<string> {
	const bench = await toolBench(w.deps);
	await bench.run("outgoing_release", { message_id });
	const rows = await w.deps.db.select().from(ownerAgentApprovals);
	return rows.map((r) => r.payloadText).join("\n");
}

const IDS =
	/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{64}\b/g;
const cardRuns = (text: string): string[] =>
	["4111", "1111"].filter((run) => text.replace(IDS, " ").includes(run));

describe("a card number split between the person's name and the words", () => {
	const split = { fullName: "Ada 4111 1111", body: "1111 1111 is the rest." };

	test("the approvals card shows none of it", async () => {
		await message(split);
		expect(cardRuns(await pageText())).toEqual([]);
	});

	test("the assistant's approval holds none of it", async () => {
		expect(cardRuns(await askedFor(await message(split)))).toEqual([]);
	});
});

describe("guards: the forms of a card in the words that are masked", () => {
	test.each([
		["spaced", "4111 1111 1111 1111"],
		["dashed", "4111-1111-1111-1111"],
		["spaced dashes", "4111 - 1111 - 1111 - 1111"],
		["digit words", `four one one one ${"one ".repeat(11)}one`],
		["full-width", "４１１１ １１１１ １１１１ １１１１"],
		["zero-width inside", "4111 1111 1111​1111"],
		["over lines", "4111\n1111\n1111\n1111"],
	])("%s", async (_label, form) => {
		const id = await message({ body: `Card: ${form} thanks.` });
		const page = await pageText();
		expect(page).toContain("[card number removed]");
		expect(cardRuns(page)).toEqual([]);
		const asked = await askedFor(id);
		expect(asked).toContain("[card number removed]");
		expect(cardRuns(asked)).toEqual([]);
	});
});

/* Invariant 7: what the owner needs in order to answer is not hidden. */
describe("guards: ordinary numbers and addresses are shown and can be approved", () => {
	test.each([
		"Call 416 555 0100 or 905 555 0100.",
		"Invoice 1042, due 2030-01-31, total 960.50.",
		"Call me at +1 416 555 0100 ext 1234.",
	])("words: %s", async (body) => {
		const id = await message({ body });
		expect(await pageText()).toContain(body);
		expect(await askedFor(id)).toContain(body);
	});

	test.each([
		"job.4165550100.2030@example.test",
		"4165550100@sms.example.test",
		"bob2024@example.test",
	])("an email address: %s", async (email) => {
		const id = await message({ email });
		expect(await pageText()).toContain(email);
		expect(
			await approveOutboundMessage(w.deps, { message_id: id, by: "owner" }),
		).toMatchObject({ ok: true });
	});
});

/*
 * A campaign is approved once for everyone in it: that yes is a yes to each of their addresses.
 */
describe("a campaign's yes and a card-shaped address among its people", () => {
	async function campaign() {
		await approved(w, "announcement_run");
		const card = await contactWith(w, "marketing", {
			fullName: "Casey Audience",
			phoneE164: PHONE_CARD,
		});
		const other = await contactWith(w, "marketing", {
			fullName: "Drew Audience",
		});
		for (const one of [card, other]) await completedJob(w, one.id);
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
		return { run_id, card, other };
	}

	test("nothing is queued or made for the card-shaped address", async () => {
		const { run_id, other } = await campaign();
		await approveCampaignRun(w.deps, { run_id });
		await w.run();
		const queued = (await queue(w)).map((row) => row.address);
		/* Non-vacuous: the run did go to the other person. */
		expect(queued).toContain(other.phone);
		expect({
			queued: queued.filter((a) => a === PHONE_CARD),
			made: (await outbox(w)).filter((row) => row.toAddress === PHONE_CARD),
		}).toEqual({ queued: [], made: [] });
	});
});

/* The 200-item cap: the check is in the services, so no list stands between. */
describe("guards: past the 200 listed, every path still refuses", () => {
	async function twoHundredAndFirst(): Promise<string> {
		const id = await message({ to: "+4111111111111111" });
		const [row] = await w.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id));
		if (row === undefined) throw new Error("no row");
		await w.deps.db.insert(outboundMessages).values(
			Array.from({ length: 200 }, (_, i) => ({
				...row,
				id: randomUUID(),
				toAddress: "+14165550100",
				idempotencyKey: `older-${i}`,
				createdAt: new Date(row.createdAt.getTime() - (i + 1) * 1_000),
			})),
		);
		expect((await listWaitingMessages(w.deps)).map((m) => m.id)).not.toContain(
			id,
		);
		return id;
	}
	const statusOf = async (id: string) =>
		(
			await w.deps.db
				.select()
				.from(outboundMessages)
				.where(eq(outboundMessages.id, id))
		)[0]?.status;

	test("the assistant's outgoing_release", async () => {
		const id = await twoHundredAndFirst();
		const bench = await toolBench(w.deps);
		const result = await bench.run("outgoing_release", { message_id: id });
		expect(result.status).not.toBe("ok");
		expect(await statusOf(id)).toBe("pending_approval");
	});

	test("deliver --approve", async () => {
		const id = await twoHundredAndFirst();
		const env = loadEnv({});
		const ctx: DeliverContext = {
			deps: w.deps,
			env,
			sender: deliverySender(env),
			stdout: () => {},
			stderr: () => {},
			wait: async () => false,
		};
		expect(await runDeliver(["--approve", id, "--by", "the owner"], ctx)).toBe(
			1,
		);
		expect(await statusOf(id)).toBe("pending_approval");
	});
});
