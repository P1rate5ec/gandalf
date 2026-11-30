import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	campaignRunMembers,
	campaignRuns,
	followUpOutbox,
	followUpQueue,
	outboundMessages,
} from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import type { World } from "../follow_ups/support.js";
import {
	approvalsWorld,
	realPort,
	waitingCampaign,
	waitingReminder,
} from "../office/approvals_world.js";
import { customer } from "../office/support.js";
import {
	documentRow,
	plainDraft,
	touchDocument,
	waitingDocument,
} from "../office/waiting_documents.js";
import {
	buildFixtureLogin,
	checksumDatabase,
	GOOD_AUTH,
	OWN_ORIGIN,
} from "./support.js";

/*
 * F-04 edge cases. Each test names an input the approvals page handles wrongly.
 * A case the code gets right is not kept here.
 */

const WITHDRAWN = "This message was withdrawn.";
const ESTIMATE_WITHDRAWN =
	"The estimate was changed, so this message was withdrawn.";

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

const get = (url: string) =>
	app.inject({
		method: "GET",
		url,
		headers: { authorization: GOOD_AUTH },
	});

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

const answer = (path: string, fields: Form) =>
	post(`/approvals/${path}`, fields);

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

async function formOf(path: string, id: string): Promise<Form> {
	const form = formsOf((await get("/approvals")).body).find(
		(one) => one.action === `/approvals/${path}` && one.fields.id === id,
	);
	if (form === undefined) throw new Error(`no form ${path} for ${id}`);
	return form.fields;
}

async function nothingMoves(work: () => Promise<void>): Promise<void> {
	const before = await checksumDatabase(w.deps);
	await work();
	expect(await checksumDatabase(w.deps)).toEqual(before);
}

describe("what the page says of a change", () => {
	// The count column is who was prepared; the member rows are who would be sent.
	test("one person erased from the audience: the page counts who is left", async () => {
		const id = await waitingCampaign(w);
		const members = await w.deps.db
			.select()
			.from(campaignRunMembers)
			.where(eq(campaignRunMembers.runId, id));
		expect(members).toHaveLength(2);
		const gone = members[0];
		if (gone === undefined) throw new Error("no member");
		await w.deps.db
			.delete(campaignRunMembers)
			.where(eq(campaignRunMembers.id, gone.id));
		const { statusCode, body } = await get("/approvals");
		expect(statusCode).toBe(200);
		expect(body).toContain("1 person");
		expect(body).not.toContain("and 1 more");
		expect(body).not.toContain("2 people");
	});

	// A form can name any estimate. The sentence is only true of the message's own.
	test("a message taken back on its own is not blamed on some other estimate", async () => {
		const who = await customer(w.deps);
		const id = await plainDraft(w.deps, who.contact_id, "First words");
		const form = await formOf("message/approve", id);
		const made = await waitingDocument(w.deps, "estimate", who);
		const row = await documentRow(w.deps, "estimate", made.document_id);
		await touchDocument(w.deps, "estimate", made.document_id, {
			version: row.version + 1,
		});
		await w.deps.db
			.update(outboundMessages)
			.set({ status: "cancelled" })
			.where(eq(outboundMessages.id, id));
		await nothingMoves(async () => {
			const refused = await answer("message/approve", {
				...form,
				document: `estimate:${made.document_id}:${row.version}:${row.updatedAt.getTime()}`,
			});
			expect(refused.statusCode).toBe(409);
			expect(refused.body).toContain(WITHDRAWN);
			expect(refused.body).not.toContain(ESTIMATE_WITHDRAWN);
		});
	});

	// No carrier record and no outbox: "Sent" would say it went out.
	test("a follow-up marked sent, with no delivery record, is not called Sent", async () => {
		const { queue_id } = await waitingReminder(w);
		const done = await answer(
			"follow-up/approve",
			await formOf("follow-up/approve", queue_id),
		);
		expect(done.statusCode).toBe(303);
		const outbox = await w.deps.db
			.select()
			.from(followUpOutbox)
			.where(eq(followUpOutbox.queueId, queue_id));
		expect(outbox).toHaveLength(0);
		await w.deps.db
			.update(followUpQueue)
			.set({ state: "sent" })
			.where(eq(followUpQueue.id, queue_id));
		const { body } = await get("/approvals");
		const at = body.indexOf("Lately answered");
		const lately = at < 0 ? "" : body.slice(at);
		expect(lately).not.toContain(">Sent<");
		expect(lately).toContain(">Prepared<");
	});
});

describe("a cancel from the follow-up page", () => {
	const runStatus = async (run_id: string) => {
		const [run] = await w.deps.db
			.select({ status: campaignRuns.status })
			.from(campaignRuns)
			.where(eq(campaignRuns.id, run_id));
		return run?.status;
	};

	// A waiting campaign is answered on /approvals. run-cancel has no hash.
	test("run-cancel refuses a campaign that is still waiting for its yes", async () => {
		const run_id = await waitingCampaign(w);
		expect(await runStatus(run_id)).toBe("prepared");
		expect((await get("/approvals")).body).toContain(
			`/approvals/campaign/approve`,
		);
		const before = await checksumDatabase(w.deps);
		const refused = await post("/follow-ups/run-cancel", { run_id });
		expect(await runStatus(run_id), String(refused.statusCode)).toBe(
			"prepared",
		);
		expect(await checksumDatabase(w.deps)).toEqual(before);
		const refusal =
			(refused.statusCode >= 400 && refused.statusCode < 500) ||
			(refused.statusCode === 303 && /refus/i.test(refused.body));
		expect(refusal, String(refused.statusCode)).toBe(true);
	});

	test("run-cancel on an approved run still cancels it", async () => {
		const run_id = await waitingCampaign(w);
		const approved = await answer(
			"campaign/approve",
			await formOf("campaign/approve", run_id),
		);
		expect(approved.statusCode).toBe(303);
		expect(await runStatus(run_id)).toBe("approved");
		const done = await post("/follow-ups/run-cancel", { run_id });
		expect(done.statusCode).toBe(303);
		expect(await runStatus(run_id)).toBe("cancelled");
	});
});

describe("lately answered when the records cannot be read", () => {
	test("a No stays Declined when the delivery records cannot be read", async () => {
		const who = await customer(w.deps);
		const id = await plainDraft(w.deps, who.contact_id, "Declined one");
		const dropped = await answer(
			"message/drop",
			await formOf("message/drop", id),
		);
		expect(dropped.statusCode).toBe(303);
		await w.deps.db.execute(
			sql.raw(
				"alter table carrier_deliveries rename to carrier_deliveries_gone",
			),
		);
		const { statusCode, body } = await get("/approvals");
		expect(statusCode).toBe(200);
		const at = body.indexOf("Lately answered");
		const lately = at < 0 ? "" : body.slice(at);
		expect(lately).toContain(">Declined<");
		expect(lately).not.toContain("Not known whether it went out");
	});
});
