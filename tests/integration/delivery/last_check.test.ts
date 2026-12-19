import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	outboundApprovals,
	outboundMessages,
} from "../../../src/db/schema.js";
import { STARTER_TEMPLATES } from "../../../src/domain/automations/run/templates.js";
import { contentHash } from "../../../src/services/delivery/source_outbound.js";
import { dryRun } from "../../../src/services/delivery/worker.js";
import { setSetting } from "../../../src/services/follow_ups/owner_switches.js";
import {
	approved,
	completedJob,
	HOUR,
	must,
	on,
	outbox,
	ownerTasks,
} from "../follow_ups/support.js";
import {
	alert,
	approve,
	contactWith,
	createDelivery,
	queued,
	rows,
} from "./support.js";

/*
 * FL-339 closed (D-180): the delivery worker looks once more, at the moment of sending, at
 * exactly what it is about to hand to the provider. A message to a customer whose words or
 * address may hold a card number does not go, is recorded as blocked with the reason, and the
 * owner gets a task that names nobody and quotes nothing. And (D-179) a message that goes
 * without the owner's own yes does not go when the written-draft check flags it.
 * The card is the networks' published test number; the rest is made up.
 */

const CARD = "4111111111111111";
const SPACED = "4111 1111 1111 1111";

let d: Awaited<ReturnType<typeof createDelivery>>;
afterEach(async () => {
	await d?.close();
});

/** Approved in clean words, then changed underneath with the approval made to match. */
async function approvedThenChanged(
	change: Partial<typeof outboundMessages.$inferInsert>,
) {
	d = await createDelivery();
	const contact = await contactWith(d.w, null);
	const id = await queued(d.w, contact);
	await approve(d.w, id);
	await d.deps.db
		.update(outboundMessages)
		.set(change)
		.where(eq(outboundMessages.id, id));
	const [row] = await d.deps.db
		.select()
		.from(outboundMessages)
		.where(eq(outboundMessages.id, id));
	if (row === undefined) throw new Error("no message");
	await d.deps.db
		.update(outboundApprovals)
		.set({ contentSha256: contentHash(row) })
		.where(eq(outboundApprovals.messageId, id));
	return { contact, id };
}

const everything = async () =>
	JSON.stringify([
		await ownerTasks(d.w),
		await d.deps.db.select().from(auditEvents),
	]);

describe("FL-339: the last look for a card number", () => {
	test("an approved message whose words hold a card number is not sent, is blocked with the reason, and the owner is told", async () => {
		const { contact, id } = await approvedThenChanged({
			body: `Thanks. Card ${SPACED} noted.`,
		});
		expect(await dryRun(d.deps, d.settings)).toMatchObject([
			{ source: "outbound_message", would: "block", reason: "may_hold_card" },
		]);
		const report = await d.pass();
		expect(report).toMatchObject({ sent: 0, blocked: { may_hold_card: 1 } });
		expect(d.sender.sent).toEqual([]);
		expect(await rows(d.w)).toMatchObject([
			{ state: "blocked", errorCode: "may_hold_card", attempts: 0 },
		]);
		const [message] = await d.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id));
		expect(message).toMatchObject({ status: "failed", error: "may_hold_card" });
		const tasks = await ownerTasks(d.w);
		expect(tasks).toHaveLength(1);
		expect(tasks[0]).toMatchObject({
			kind: "follow_up",
			priority: 2,
			contactId: contact.id,
		});
		expect(tasks[0]?.title).toMatch(/not sent/i);
		expect(`${tasks[0]?.title} ${tasks[0]?.body}`).toMatch(/card number/i);
		// Nothing written about it holds the number or the words.
		const written = (await everything()).replace(/[\s-]/g, "");
		expect(written).not.toContain(CARD);
		expect(written).not.toContain("noted");
		// And it stays that way: the next pass neither sends nor tells him again.
		expect(await d.pass()).toMatchObject({ sent: 0, blocked: {} });
		expect(d.sender.sent).toEqual([]);
		expect(await ownerTasks(d.w)).toHaveLength(1);
	});
	test("a card number split by words the screen reads through is caught too", async () => {
		await approvedThenChanged({
			body: "My card is 4111-1111 then 1111-1111, thanks.",
		});
		expect(await d.pass()).toMatchObject({
			sent: 0,
			blocked: { may_hold_card: 1 },
		});
		expect(d.sender.sent).toEqual([]);
	});
	test("clean words still go", async () => {
		d = await createDelivery();
		const contact = await contactWith(d.w, null);
		await approve(d.w, await queued(d.w, contact));
		expect(await d.pass()).toMatchObject({ sent: 1, blocked: {} });
		expect(await ownerTasks(d.w)).toEqual([]);
	});
	test("the owner's own alert is not judged by it: an urgent call still reaches him", async () => {
		d = await createDelivery();
		await alert(d.w);
		expect((await d.pass()).sent).toBeGreaterThan(0);
	});
});

describe("D-179: what goes without the owner's own yes", () => {
	async function made(template: string) {
		d = await createDelivery();
		await must(setSetting(d.deps, { key: "review_wait_minutes", value: 60 }));
		await must(
			setSetting(d.deps, {
				key: "review_link",
				value: "https://reviews.example/leave",
			}),
		);
		await approved(d.w, "review_after_completion", template);
		const contact = await contactWith(d.w);
		await completedJob(d.w, contact.id);
		d.w.advance(2 * HOUR);
		await on(d.w, 3);
		await d.w.run();
		const [row] = await outbox(d.w);
		if (row === undefined) throw new Error("nothing in the outbox");
		return { contact, row };
	}
	test("an automatic message with the owner's own review link goes", async () => {
		await made(STARTER_TEMPLATES.review_after_completion);
		expect(await d.pass()).toMatchObject({ sent: 1 });
	});
	test("an automatic message with another link does not go, and the owner is told why", async () => {
		const { contact } = await made(
			`${STARTER_TEMPLATES.review_after_completion} Or here: https://elsewhere.example/win`,
		);
		expect(await dryRun(d.deps, d.settings)).toMatchObject([
			{ source: "follow_up", would: "block", reason: "draft_flagged" },
		]);
		expect(await d.pass()).toMatchObject({
			sent: 0,
			blocked: { draft_flagged: 1 },
		});
		expect(d.sender.sent).toEqual([]);
		expect(await rows(d.w)).toMatchObject([
			{ state: "blocked", errorCode: "draft_flagged" },
		]);
		const tasks = await ownerTasks(d.w);
		expect(tasks).toHaveLength(1);
		expect(tasks[0]).toMatchObject({ contactId: contact.id });
		expect(tasks[0]?.body).toContain("elsewhere.example");
		expect(await d.pass()).toMatchObject({ sent: 0, blocked: {} });
		expect(await ownerTasks(d.w)).toHaveLength(1);
	});
	test("an automatic message that asks for a gift card does not go", async () => {
		await made(
			`${STARTER_TEMPLATES.review_after_completion} Send a gift card to thank us.`,
		);
		expect(await d.pass()).toMatchObject({
			sent: 0,
			blocked: { draft_flagged: 1 },
		});
		expect(d.sender.sent).toEqual([]);
	});
});
