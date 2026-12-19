import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { outboundMessages } from "../../../src/db/schema.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { approveOutboundMessage } from "../../../src/services/owner/outbound_approval.js";
import type { World } from "../follow_ups/support.js";
import { approvalsWorld, realPort } from "../office/approvals_world.js";
import { customer } from "../office/support.js";
import { plainDraft } from "../office/waiting_documents.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "./support.js";

/*
 * FL-340 and D-179 on the desk. A waiting message whose words alone may hold a card number gets
 * an empty box: new words, screened again, and then a yes. A message the written-draft check
 * flags shows why beside its Approve, and the yes says it was shown. Every name, number and
 * address is made up; the card is the networks' published test number.
 */

const CARD = "4111111111111111";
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

let people = 0;
async function draftWith(over: { body: string; name?: string }) {
	people++;
	const who = await customer(w.deps, {
		phoneE164: `+1416555${String(200 + people).padStart(4, "0")}`,
		email: `pat${people}@example.test`,
		...(over.name === undefined ? {} : { fullName: over.name }),
	});
	const id = await plainDraft(w.deps, who.contact_id, "About the deck boards.");
	await w.deps.db
		.update(outboundMessages)
		.set({ body: over.body })
		.where(eq(outboundMessages.id, id));
	return id;
}

describe("FL-340: words that may hold a card number can be written anew", () => {
	test.each([
		["words", { body: `Pay with ${CARD} please.` }],
		[
			"a card split between the name and the words",
			{ name: "Ada 4111 1111", body: "1111 1111 is the rest." },
		],
	] as const)(
		"%s: an empty box, never the card; new words screened, then approved",
		async (_, over) => {
			const id = await draftWith(over);
			const page = await get("/approvals");
			expect(holdsCardRun(page.body)).toBe(false);
			expect(page.body).toContain(CARD_REDACTION_MARK);
			expect(page.body).toContain(`/approvals/message/${id}"`);
			expect(page.body).toContain("Write new words");
			expect(formsFor(page.body, id).map((f) => f.action)).toEqual([
				"/approvals/message/drop",
			]);
			const change = await get(`/approvals/message/${id}`);
			expect(change.statusCode).toBe(200);
			expect(holdsCardRun(change.body)).toBe(false);
			expect(change.body).toMatch(/<textarea[^>]*><\/textarea>/);
			expect(change.body).toContain("are not shown here");
			const [box] = formsFor(change.body, id);
			if (box === undefined) throw new Error("no box");
			// New words that hold a card number are refused, and nothing changes.
			const bad = await post("/approvals/message/change", {
				...box.fields,
				body: `Use ${CARD} again.`,
			});
			expect(bad.statusCode).toBe(400);
			expect(holdsCardRun(bad.body)).toBe(false);
			// Nor may the new words finish a card with the person's name.
			if ("name" in over) {
				const split = await post("/approvals/message/change", {
					...box.fields,
					body: "1111 1111 again.",
				});
				expect(split.statusCode).toBe(400);
			}
			const good = await post("/approvals/message/change", {
				...box.fields,
				body: "We will call you about payment. See you Tuesday.",
			});
			expect(good.statusCode).toBe(303);
			const after = await get("/approvals");
			const approve = formsFor(after.body, id).find(
				(f) => f.action === "/approvals/message/approve",
			);
			if (approve === undefined) throw new Error("no Approve after new words");
			const yes = await post("/approvals/message/approve", approve.fields);
			expect(yes.statusCode).toBe(303);
			expect(await statusOf(id)).toBe("approved");
		},
	);
	test("an address that may be a card number gets no box, and the service refuses new words", async () => {
		const id = await draftWith({ body: "See you Tuesday." });
		await w.deps.db
			.update(outboundMessages)
			.set({ toAddress: `+1${CARD}` })
			.where(eq(outboundMessages.id, id));
		const change = await get(`/approvals/message/${id}`);
		expect(change.body).not.toContain("<textarea");
		const [row] = await w.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id));
		const port = realPort(w);
		const listed = (await port.list()).find((m) => m.id === id);
		const done = await port.change({
			message_id: id,
			content_sha256: listed?.content_sha256 ?? "",
			body: "Other words.",
		});
		expect(done).toMatchObject({ ok: false, error: { code: "holds_card" } });
		expect(row?.body).toBe("See you Tuesday.");
	});
});

describe("D-179: the written-draft check before the owner's yes", () => {
	test("a link to another site is shown with why, and the yes carries what was shown", async () => {
		const id = await draftWith({
			body: "Pay your deposit at https://pay-now.example.net/x today.",
		});
		const page = await get("/approvals");
		expect(page.body).toContain("Look before you approve");
		expect(page.body).toContain("pay-now.example.net");
		const approve = formsFor(page.body, id).find(
			(f) => f.action === "/approvals/message/approve",
		);
		if (approve === undefined) throw new Error("no Approve");
		expect(approve.fields.flags_seen).toBe("other_link,asks_payment");
		// A yes that does not say what it saw is not an answer.
		const { flags_seen: _, ...unseen } = approve.fields;
		const blind = await post("/approvals/message/approve", unseen);
		expect(blind.statusCode).toBe(422);
		expect(await statusOf(id)).toBe("pending_approval");
		// A yes for other findings than those there now is a change.
		const stale = await post("/approvals/message/approve", {
			...approve.fields,
			flags_seen: "none",
		});
		expect(stale.statusCode).toBe(409);
		expect(stale.body).toContain("This changed since you saw it");
		expect(await statusOf(id)).toBe("pending_approval");
		const yes = await post("/approvals/message/approve", approve.fields);
		expect(yes.statusCode).toBe(303);
		expect(await statusOf(id)).toBe("approved");
	});
	test("every path goes through the one service: no flags_seen, no yes", async () => {
		const id = await draftWith({
			body: "Buy a gift card and text us the code.",
		});
		const direct = await approveOutboundMessage(w.deps, {
			message_id: id,
			by: "owner",
		});
		expect(direct).toMatchObject({
			ok: false,
			error: {
				code: "flagged",
				reasons: expect.arrayContaining([expect.stringMatching(/gift cards/)]),
			},
		});
		expect(await statusOf(id)).toBe("pending_approval");
	});
	test("an ordinary message has nothing to look at and approves as before", async () => {
		const id = await draftWith({ body: "See you Tuesday at 10." });
		const page = await get("/approvals");
		expect(page.body).not.toContain("Look before you approve");
		const approve = formsFor(page.body, id).find(
			(f) => f.action === "/approvals/message/approve",
		);
		expect(approve?.fields.flags_seen).toBe("none");
		const yes = await post("/approvals/message/approve", approve?.fields ?? {});
		expect(yes.statusCode).toBe(303);
		expect(await statusOf(id)).toBe("approved");
		// The owner's own form without the field still works for a clean message.
		const id2 = await draftWith({ body: "Thanks again." });
		expect(
			await approveOutboundMessage(w.deps, { message_id: id2, by: "owner" }),
		).toMatchObject({ ok: true });
	});
});
