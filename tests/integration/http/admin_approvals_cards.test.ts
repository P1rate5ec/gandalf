import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	campaignRuns,
	contacts,
	followUpQueue,
	outboundMessages,
} from "../../../src/db/schema.js";
import { NOT_SHOWN } from "../../../src/domain/delivery/card_address.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { approveCampaignRun } from "../../../src/services/follow_ups/owner_campaigns.js";
import { approveShownFollowUp } from "../../../src/services/follow_ups/waiting.js";
import { approveOutboundMessage } from "../../../src/services/owner/outbound_approval.js";
import type { World } from "../follow_ups/support.js";
import {
	approvalsWorld,
	realPort,
	waitingCampaign,
	waitingReminder,
} from "../office/approvals_world.js";
import { customer } from "../office/support.js";
import { plainDraft } from "../office/waiting_documents.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "./support.js";

/*
 * m-1 on the desk (ported from lane/k1-int): what the approvals page shows never holds a whole
 * card number, and no path takes a yes for a message that may hold one. Every name, number and
 * address is made up; the card is the networks' published test number.
 */

const CARD = "4111111111111111";
/** Any four of its digits in a row (ids left out) would be a piece of it on the page. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const holdsCardRun = (body: string) =>
	/4111\D?1111\D?1111\D?1111/.test(body.replace(UUID, " "));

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

const get = (url: string) =>
	app.inject({ method: "GET", url, headers: { authorization: GOOD_AUTH } });
const post = (url: string, fields: Record<string, string>) =>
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
/** The page's forms for one id: where each posts, and its hidden fields. */
function formsFor(body: string, id: string) {
	return [...body.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)]
		.map((m) => {
			const fields: Record<string, string> = {};
			for (const [, tag = ""] of (m[2] ?? "").matchAll(/<input\b([^>]*)>/g)) {
				const name = /\bname="([^"]*)"/.exec(tag)?.[1];
				if (name !== undefined)
					fields[name] = /\bvalue="([^"]*)"/.exec(tag)?.[1] ?? "";
			}
			return {
				action: /\baction="([^"]*)"/.exec(m[1] ?? "")?.[1] ?? "",
				fields,
			};
		})
		.filter((form) => form.fields.id === id);
}
const statusOf = async (id: string) =>
	(
		await w.deps.db
			.select({ status: outboundMessages.status })
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id))
	)[0]?.status;

async function draftWith(over: {
	to?: string;
	body?: string;
	name?: string;
}): Promise<string> {
	const who = await customer(w.deps, {
		...(over.name === undefined ? {} : { fullName: over.name }),
	});
	const id = await plainDraft(w.deps, who.contact_id, "About the deck boards.");
	const set = {
		...(over.to === undefined ? {} : { toAddress: over.to }),
		...(over.body === undefined ? {} : { body: over.body }),
	};
	if (Object.keys(set).length > 0)
		await w.deps.db
			.update(outboundMessages)
			.set(set)
			.where(eq(outboundMessages.id, id));
	return id;
}

describe("a waiting message that may hold a card number", () => {
	test.each([
		["an address stored with its country code", { to: `+1${CARD}` }],
		["words", { body: `Pay with ${CARD} please.` }],
		["the person's name", { name: `Ada ${CARD}` }],
		[
			"a card split between the name and the words",
			{ name: "Ada 4111 1111", body: "1111 1111 is the rest." },
		],
	] as const)(
		"%s: shown without it, with no Approve and no Change",
		async (_, over) => {
			const id = await draftWith(over);
			const page = await get("/approvals");
			expect(page.statusCode).toBe(200);
			expect(holdsCardRun(page.body)).toBe(false);
			expect(page.body).toMatch(
				new RegExp(
					`${NOT_SHOWN.replace(/[()]/g, "\\$&")}|${CARD_REDACTION_MARK.replace(/[[\]]/g, "\\$&")}`,
				),
			);
			const actions = formsFor(page.body, id).map((form) => form.action);
			expect(actions).toEqual(["/approvals/message/drop"]);
			expect(page.body).not.toContain(`/approvals/message/${id}"`);
			// The change page shows no box that holds it either.
			const change = await get(`/approvals/message/${id}`);
			expect(holdsCardRun(change.body)).toBe(false);
			expect(change.body).not.toContain("<textarea");
		},
	);
	test("a yes posted for it anyway is refused, and Decline still works", async () => {
		const id = await draftWith({ to: `+1${CARD}` });
		const page = await get("/approvals");
		const [drop] = formsFor(page.body, id);
		if (drop === undefined) throw new Error("no decline form");
		const yes = await post("/approvals/message/approve", drop.fields);
		expect(yes.statusCode).toBe(422);
		expect(holdsCardRun(yes.body)).toBe(false);
		expect(await statusOf(id)).toBe("pending_approval");
		// Every path goes through the one service, so none can approve it.
		const direct = await approveOutboundMessage(w.deps, {
			message_id: id,
			by: "owner",
		});
		expect(direct).toMatchObject({ ok: false, error: { code: "holds_card" } });
		expect(await statusOf(id)).toBe("pending_approval");
		const no = await post("/approvals/message/drop", drop.fields);
		expect(no.statusCode).toBe(303);
		expect(await statusOf(id)).toBe("cancelled");
		// Lately answered shows its address without the card too.
		const after = await get("/approvals");
		expect(after.body).toContain("Lately answered");
		expect(holdsCardRun(after.body)).toBe(false);
	});
	test("an ordinary message keeps Approve and Change", async () => {
		const id = await draftWith({});
		const page = await get("/approvals");
		expect(
			formsFor(page.body, id)
				.map((form) => form.action)
				.sort(),
		).toEqual(["/approvals/message/approve", "/approvals/message/drop"]);
		expect(page.body).toContain(`/approvals/message/${id}"`);
		expect(page.body).not.toContain(NOT_SHOWN);
	});
});

describe("a waiting automatic message whose person's name holds a card number", () => {
	test("shown without it, with no Approve; a yes is refused by the service", async () => {
		const made = await waitingReminder(w);
		const [row] = await w.deps.db
			.select()
			.from(followUpQueue)
			.where(eq(followUpQueue.id, made.queue_id));
		if (row?.contactId == null) throw new Error("no contact");
		await w.deps.db
			.update(contacts)
			.set({ fullName: `Robin ${CARD}` })
			.where(eq(contacts.id, row.contactId));
		const page = await get("/approvals");
		expect(holdsCardRun(page.body)).toBe(false);
		const actions = formsFor(page.body, made.queue_id).map((f) => f.action);
		expect(actions).toEqual(["/approvals/follow-up/decline"]);
		const refused = await approveShownFollowUp(w.deps, {
			queue_id: made.queue_id,
			payload_sha256: row.payloadSha256 ?? "",
		});
		expect(refused.ok).toBe(false);
		const [after] = await w.deps.db
			.select({ state: followUpQueue.state })
			.from(followUpQueue)
			.where(eq(followUpQueue.id, made.queue_id));
		expect(after?.state).toBe("pending_approval");
	});
});

describe("a prepared campaign whose words hold a card number", () => {
	test("shown without it, with no Approve; a yes is refused by the service", async () => {
		const run_id = await waitingCampaign(w, `cedar fencing ${CARD}`);
		const page = await get("/approvals");
		expect(holdsCardRun(page.body)).toBe(false);
		const forms = formsFor(page.body, run_id);
		expect(forms.map((f) => f.action)).toEqual(["/approvals/campaign/cancel"]);
		const [cancel] = forms;
		if (cancel === undefined) throw new Error("no cancel form");
		const yes = await post("/approvals/campaign/approve", cancel.fields);
		expect(yes.statusCode).toBe(422);
		const direct = await approveCampaignRun(w.deps, { run_id });
		expect(direct.ok).toBe(false);
		const [run] = await w.deps.db
			.select({ status: campaignRuns.status })
			.from(campaignRuns)
			.where(eq(campaignRuns.id, run_id));
		expect(run?.status).toBe("prepared");
	});
});
