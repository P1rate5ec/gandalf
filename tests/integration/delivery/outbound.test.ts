import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	consentRecords,
	contacts,
	messageConsents,
	outboundMessages,
} from "../../../src/db/schema.js";
import { begin, finish } from "../../../src/services/delivery/ledger.js";
import { recordDeliveryStatus } from "../../../src/services/delivery/status.js";
import {
	candidates,
	dryRun,
	loader,
} from "../../../src/services/delivery/worker.js";
import { recordInboundMessage } from "../../../src/services/follow_ups/inbound_messages.js";
import { setSetting } from "../../../src/services/follow_ups/owner_switches.js";
import { approveOutboundMessage } from "../../../src/services/owner/outbound_approval.js";
import { deleteContactData } from "../../../src/services/retention.js";
import {
	approve,
	contactWith,
	createDelivery,
	must,
	OFF,
	ON,
	queued,
	rows,
} from "./support.js";

let d: Awaited<ReturnType<typeof createDelivery>>;
afterEach(async () => {
	await d?.close();
});
/** One approved message to one contact who agreed on the call, in the middle of the day. */
async function ready(
	over: Parameters<typeof queued>[2] = {},
	settings: Parameters<typeof createDelivery>[0] = {},
) {
	d = await createDelivery(settings);
	const contact = await contactWith(d.w, null);
	const id = await queued(d.w, contact, over);
	await approve(d.w, id);
	return { contact, id };
}
const statusOf = async (id: string) =>
	(
		await d.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id))
	)[0];

describe("sending", () => {
	test("everything holds: sent once, recorded with the provider's id; the next pass sends nothing", async () => {
		const { contact, id } = await ready();
		expect(await d.pass()).toMatchObject({ sent: 1, held: {}, blocked: {} });
		expect(d.sender.sent).toMatchObject([
			{ channel: "sms", to: contact.phone },
		]);
		const [row] = await rows(d.w);
		expect(row).toMatchObject({
			source: "outbound_message",
			sourceId: id,
			state: "sent",
			provider: "twilio",
			leasedUntil: null,
			contactId: contact.id,
		});
		expect(d.sender.sent[0]?.idempotency_key).toBe(row?.id);
		expect(row?.providerMessageId).toMatch(/^SM/);
		expect(await statusOf(id)).toMatchObject({ status: "sent" });
		expect(await d.pass()).toMatchObject({ sent: 0 });
		expect(d.sender.sent.length).toBe(1);
	});
	test("with the defaults nothing is read, sent or written", async () => {
		await ready();
		expect(await d.pass(OFF)).toMatchObject({ sent: 0, held: {} });
		expect(await rows(d.w)).toEqual([]);
	});
	test("no audit row holds an address or a word of the message", async () => {
		const { contact } = await ready();
		await d.pass();
		const all = JSON.stringify(
			(await d.deps.db.select().from(auditEvents)).filter((a) =>
				a.action.startsWith("delivery"),
			),
		);
		expect(all).toContain("delivery_sent");
		expect(all).not.toContain(contact.phone);
		expect(all).not.toContain("Thank you");
	});
});

describe("held at the moment of sending, with no row", () => {
	test.each<[string, Parameters<typeof createDelivery>[0], string]>([
		["its switch", { outbound_messages: false }, "switch_off"],
		["nobody on the list", { allow_list: { kind: "nobody" } }, "not_allowed"],
		[
			"another number on the list",
			{ allow_list: { kind: "only", addresses: ["+14165550199"] } },
			"not_allowed",
		],
		["no sender", { channels: new Set(["email"]) }, "channel_not_configured"],
		["the day's cap", { daily_cap: 0 }, "daily_cap"],
		[
			"the person's cap",
			{ daily_cap_per_recipient: 0 },
			"daily_cap_per_recipient",
		],
	])("%s", async (_name, settings, reason) => {
		await ready();
		expect((await d.pass(settings)).held).toEqual({ [reason]: 1 });
		expect(d.sender.sent).toEqual([]);
		expect(await rows(d.w)).toEqual([]);
		expect((await d.pass()).sent).toBe(1);
	});
	test("no start date, or made before it, or too old: not considered", async () => {
		await ready();
		expect(await d.pass({ since: undefined })).toMatchObject({
			sent: 0,
			held: {},
		});
		const early = d.w.now();
		d.w.advance(1000);
		expect(
			await d.pass({ since: new Date(early.getTime() + 500) }),
		).toMatchObject({ sent: 0, held: {} });
		d.w.advance(3_600_000);
		expect(await d.pass({ max_age_ms: 60_000 })).toMatchObject({
			sent: 0,
			held: {},
		});
		expect(await rows(d.w)).toEqual([]);
		expect((await d.pass()).sent).toBe(1);
	});
	test("quiet hours in the person's zone, else the business's; unset is quiet", async () => {
		await ready();
		d.w.advance(12 * 3_600_000); // 22:00 in Toronto
		expect((await d.pass()).held).toEqual({ quiet_hours: 1 });
		await d.deps.db.execute(sql`delete from follow_up_settings`);
		expect((await d.pass()).held).toEqual({ quiet_hours_unset: 1 });
		await must(
			setSetting(d.deps, {
				key: "quiet_hours",
				value: { start: "23:30", end: "08:00" },
			}),
		);
		expect((await d.pass()).sent).toBe(1);
	});
	test("no consent; a decline; a given withdrawn afterwards by the owner", async () => {
		const { contact } = await ready({ consent: null });
		expect((await d.pass()).held).toEqual({ no_consent: 1 });
		await d.deps.db.insert(consentRecords).values({
			contactId: contact.id,
			kind: "sms",
			status: "given",
			wordingVersion: "v1",
			createdAt: d.w.now(),
		});
		d.w.advance(1000);
		await d.deps.db.insert(messageConsents).values({
			contactId: contact.id,
			address: contact.phone,
			channel: "sms",
			purpose: "transactional",
			status: "declined",
			source: "in_person",
			wordingVersion: "v1",
			recordedBy: "owner",
			recordedAt: d.w.now(),
		});
		expect((await d.pass()).held).toEqual({ no_consent: 1 });
		await d.deps.db.insert(consentRecords).values({
			contactId: contact.id,
			kind: "sms",
			status: "declined",
			wordingVersion: "v1",
			createdAt: d.w.now(),
		});
		expect((await d.pass()).held).toEqual({ no_consent: 1 });
		expect(d.sender.sent).toEqual([]);
	});
	test("the owner's recorded consent is enough; an email consent is not one for texts", async () => {
		d = await createDelivery();
		const agreed = await contactWith(d.w, "transactional");
		await approve(d.w, await queued(d.w, agreed, { consent: null }));
		expect((await d.pass()).sent).toBe(1);
		const other = await contactWith(d.w, null);
		await approve(d.w, await queued(d.w, other, { consent: null }));
		await d.deps.db.insert(consentRecords).values({
			contactId: other.id,
			kind: "email",
			status: "given",
			wordingVersion: "v1",
			createdAt: d.w.now(),
		});
		expect((await d.pass()).held).toEqual({ no_consent: 1 });
	});
	test("words that may be a STOP hold until the owner clears them", async () => {
		const { contact } = await ready();
		await recordInboundMessage(d.deps, {
			channel: "sms",
			provider: "twilio",
			provider_message_id: "SM1",
			from: contact.phone,
			body: "please cancel that",
		});
		expect((await d.pass()).held).toEqual({ opt_out_uncertain: 1 });
	});
	test("the caps count what may have gone, over 24 hours", async () => {
		d = await createDelivery({ daily_cap: 2, daily_cap_per_recipient: 1 });
		const contact = await contactWith(d.w, null);
		for (let i = 0; i < 2; i++) await approve(d.w, await queued(d.w, contact));
		for (let i = 0; i < 2; i++)
			await approve(d.w, await queued(d.w, await contactWith(d.w, null)));
		d.sender.answers.push("unknown");
		expect(await d.pass()).toMatchObject({ unknown: 1, sent: 1 });
		expect(d.sender.sent.length).toBe(2);
		d.w.advance(23 * 3_600_000);
		expect((await d.pass()).sent).toBe(0);
	});
});

describe("refused for good, and the row says why", () => {
	const blocked = async (reason: string, id?: string) => {
		expect((await d.pass()).blocked).toEqual({ [reason]: 1 });
		expect(await rows(d.w)).toMatchObject([
			{ state: "blocked", errorCode: reason },
		]);
		if (id !== undefined)
			expect(await statusOf(id)).toMatchObject({ status: "failed" });
		expect(await d.pass()).toMatchObject({ sent: 0, blocked: {} });
		expect(d.sender.sent).toEqual([]);
	};
	test("a STOP after the approval", async () => {
		const { contact, id } = await ready();
		await recordInboundMessage(d.deps, {
			channel: "sms",
			provider: "twilio",
			provider_message_id: "SM1",
			from: contact.phone,
			body: "STOP",
		});
		await blocked("opted_out", id);
	});
	test("a simulated call", async () => {
		await ready({ simulated: true });
		await blocked("simulated");
	});
	test("a made-up contact", async () => {
		const { contact } = await ready();
		await d.deps.db
			.update(contacts)
			.set({ isSeeded: true })
			.where(eq(contacts.id, contact.id));
		await blocked("simulated");
	});
	test("words changed after the approval", async () => {
		const { id } = await ready();
		await d.deps.db
			.update(outboundMessages)
			.set({ body: "Something else" })
			.where(eq(outboundMessages.id, id));
		await blocked("changed_since_approval", id);
	});
	test("the contact has another number now", async () => {
		const { contact } = await ready();
		await d.deps.db
			.update(contacts)
			.set({ phoneE164: "+14165559999" })
			.where(eq(contacts.id, contact.id));
		await blocked("address_changed");
	});
	test("the contact was erased", async () => {
		const { contact } = await ready();
		await deleteContactData(d.deps, contact.id, "owner");
		const report = await d.pass();
		expect(report.sent).toBe(0);
		expect(d.sender.sent).toEqual([]);
	});
});

describe("the owner's yes", () => {
	test("nothing goes without one, even set to approved by hand", async () => {
		d = await createDelivery();
		const id = await queued(d.w, await contactWith(d.w, null));
		expect(await d.pass()).toMatchObject({ sent: 0 });
		await d.deps.db
			.update(outboundMessages)
			.set({ status: "approved" })
			.where(eq(outboundMessages.id, id));
		expect(await d.pass()).toMatchObject({ sent: 0 });
		expect(await rows(d.w)).toEqual([]);
	});
	test("once, for a waiting message, by a named person", async () => {
		d = await createDelivery();
		const id = await queued(d.w, await contactWith(d.w, null));
		const yes = (message_id: string, by: string) =>
			approveOutboundMessage(d.deps, { message_id, by });
		expect(await yes(id, " ")).toMatchObject({ error: { code: "no_name" } });
		expect(await yes("x", "me")).toMatchObject({
			error: { code: "not_found" },
		});
		expect(await yes(id, "me")).toMatchObject({ ok: true });
		expect(await yes(id, "me")).toMatchObject({
			error: { code: "not_waiting" },
		});
	});
});

describe("two workers, crashes and answers", () => {
	test("two passes at once: one sends", async () => {
		await ready();
		const both = await Promise.all([d.pass(), d.pass()]);
		expect(both.map((r) => r.sent).sort()).toEqual([0, 1]);
		expect(d.sender.sent.length).toBe(1);
	});
	test("while one worker waits for the provider, another leaves the row alone", async () => {
		await ready();
		let second: unknown;
		d.sender.before = async () => {
			d.sender.before = undefined;
			second = await d.pass();
		};
		await d.pass();
		expect(second).toMatchObject({ sent: 0 });
		expect(d.sender.sent.length).toBe(1);
	});
	test("a crash between the claim and the answer: unknown when the lease runs out, never sent again", async () => {
		const { id } = await ready();
		d.sender.answers.push("throw");
		expect(await d.pass()).toMatchObject({ errors: 1 });
		expect(await rows(d.w)).toMatchObject([{ state: "sending" }]);
		expect(await d.pass()).toMatchObject({ expired: 0, sent: 0 });
		d.w.advance(3 * 60_000);
		expect(await d.pass()).toMatchObject({ expired: 1, sent: 0 });
		d.w.advance(3_600_000);
		expect(await d.pass()).toMatchObject({ expired: 0, sent: 0 });
		expect(await rows(d.w)).toMatchObject([
			{ state: "unknown", errorCode: "no_answer", providerMessageId: null },
		]);
		expect(await statusOf(id)).toMatchObject({ status: "approved" });
		expect(d.sender.sent.length).toBe(1);
	});
	test("the database itself refuses to send a settled row again", async () => {
		await ready();
		d.sender.answers.push("unknown");
		await d.pass();
		for (const state of ["sending", "retry"])
			await expect(
				d.deps.db.execute(
					sql`update carrier_deliveries set state = ${state}, lease_owner = 'x', leased_until = now(), not_before = ${state === "retry" ? sql`now()` : sql`null`}`,
				),
			).rejects.toThrow();
		expect(await rows(d.w)).toMatchObject([{ state: "unknown" }]);
	});
	test("an answer that comes after the lease ran out still settles the row", async () => {
		await ready();
		const [candidate] = await candidates(d.deps, ON);
		if (candidate === undefined) throw new Error("none");
		const started = await begin(d.deps, candidate, loader(ON));
		if (started.kind !== "begun") throw new Error(started.kind);
		d.w.advance(3 * 60_000);
		await d.pass();
		const done = await finish(d.deps, candidate, started.begun, {
			ok: true,
			value: { provider_message_id: "SMlate" },
		});
		expect(done).toBe("sent");
		expect(await rows(d.w)).toMatchObject([
			{ state: "sent", providerMessageId: "SMlate" },
		]);
	});
	test("certainly not sent: tried again later, judged again each time, then given up", async () => {
		const { id } = await ready();
		d.sender.answers.push(
			"unavailable",
			"unavailable",
			"unavailable",
			"unavailable",
		);
		expect(await d.pass()).toMatchObject({ retry: 1 });
		expect(await d.pass()).toMatchObject({ retry: 0, sent: 0 });
		for (const minutes of [2, 6, 31]) {
			d.w.advance(minutes * 60_000);
			await d.pass();
		}
		expect(d.sender.sent.length).toBe(4);
		expect(await rows(d.w)).toMatchObject([{ state: "failed", attempts: 4 }]);
		expect(await statusOf(id)).toMatchObject({ status: "failed" });
	});
	test("a STOP between two tries blocks the second", async () => {
		const { contact } = await ready();
		d.sender.answers.push("unavailable");
		await d.pass();
		await recordInboundMessage(d.deps, {
			channel: "sms",
			provider: "twilio",
			provider_message_id: "SM1",
			from: contact.phone,
			body: "STOP",
		});
		d.w.advance(2 * 60_000);
		expect((await d.pass()).blocked).toEqual({ opted_out: 1 });
		expect(d.sender.sent.length).toBe(1);
	});
	test("refused by the provider: failed, and not tried again", async () => {
		await ready();
		d.sender.answers.push("rejected");
		expect(await d.pass()).toMatchObject({ failed: 1 });
		d.w.advance(3_600_000);
		expect(await d.pass()).toMatchObject({ sent: 0 });
	});
	test("a refused key stops the pass", async () => {
		d = await createDelivery();
		for (let i = 0; i < 3; i++)
			await approve(d.w, await queued(d.w, await contactWith(d.w, null)));
		d.sender.answers.push("not_configured");
		expect(await d.pass()).toMatchObject({ stopped: true, retry: 1 });
		expect(d.sender.sent.length).toBe(1);
	});
	// L5 (review of 2026-11-24)
	test("a refused key uses up no try: the message goes once the key is right", async () => {
		const { id } = await ready();
		for (let i = 0; i < 6; i++) {
			d.sender.answers.push("not_configured");
			expect(await d.pass()).toMatchObject({ stopped: true, retry: 1 });
			expect(await d.pass()).toMatchObject({ stopped: false, retry: 0 });
			d.w.advance(6 * 60_000);
		}
		expect(await statusOf(id)).toMatchObject({ status: "approved" });
		expect(await d.pass()).toMatchObject({ sent: 1 });
		expect(await rows(d.w)).toMatchObject([{ state: "sent", attempts: 1 }]);
	});
});

describe("what became of it", () => {
	const report = (status: string, over = {}) =>
		recordDeliveryStatus(d.deps, {
			provider: "twilio",
			delivery_id: undefined,
			provider_message_id: "SMx",
			status,
			error_code: undefined,
			...over,
		});
	const sentRow = async () => {
		await ready();
		await d.pass();
		const [row] = await rows(d.w);
		if (row === undefined) throw new Error("no row");
		return row;
	};
	test("delivered, whatever comes after or twice", async () => {
		const row = await sentRow();
		const mine = { provider_message_id: row.providerMessageId };
		expect(await report("delivered", mine)).toBe("updated");
		expect(await report("delivered", mine)).toBe("unchanged");
		expect(await report("sent", mine)).toBe("unchanged");
		expect(await report("failed", mine)).toBe("unchanged");
		expect(await rows(d.w)).toMatchObject([{ state: "delivered" }]);
	});
	test("undelivered keeps the provider's code", async () => {
		const row = await sentRow();
		await report("undelivered", {
			provider_message_id: row.providerMessageId,
			error_code: "30003",
		});
		expect(await rows(d.w)).toMatchObject([
			{ state: "undelivered", errorCode: "30003" },
		]);
	});
	test("an unknown row is settled by the report that names it", async () => {
		await ready();
		d.sender.answers.push("unknown");
		await d.pass();
		const [row] = await rows(d.w);
		expect(await report("sent", { delivery_id: row?.id })).toBe("updated");
		expect(await report("delivered", { delivery_id: row?.id })).toBe("updated");
		expect(await rows(d.w)).toMatchObject([
			{ state: "delivered", providerMessageId: "SMx" },
		]);
	});
	test("not ours: another id, another message's name, another provider, a bad name", async () => {
		const row = await sentRow();
		expect(await report("delivered")).toBe("not_found");
		expect(await report("delivered", { delivery_id: row.id })).toBe(
			"not_found",
		);
		expect(await report("delivered", { delivery_id: "../x" })).toBe(
			"not_found",
		);
		expect(
			await report("delivered", {
				provider: "resend",
				provider_message_id: row.providerMessageId,
			}),
		).toBe("not_found");
		expect(await rows(d.w)).toMatchObject([{ state: "sent" }]);
	});
});

test("a dry run says what would go and why not, writes nothing and sends nothing", async () => {
	const { id } = await ready();
	expect(await dryRun(d.deps, d.settings)).toEqual([
		{ source: "outbound_message", source_id: id, would: "send", reason: null },
	]);
	expect(
		await dryRun(d.deps, { ...d.settings, allow_list: { kind: "nobody" } }),
	).toMatchObject([{ would: "hold", reason: "not_allowed" }]);
	expect(await rows(d.w)).toEqual([]);
	expect(d.sender.sent).toEqual([]);
});

/* Review M2: a supplier is often on no contact's record. */
describe("a message that names no contact goes to its own address", () => {
	const TO = "+14165550177";
	async function bare(
		over: Partial<typeof outboundMessages.$inferInsert> = {},
	): Promise<string> {
		d = await createDelivery();
		const id = d.w.deps.ids.uuid();
		await d.deps.db.insert(outboundMessages).values({
			id,
			channel: "sms",
			toAddress: TO,
			template: "purchase_request",
			body: "Please quote 20 boards.",
			idempotencyKey: `k-${id}`,
			createdAt: d.w.now(),
			...over,
		});
		await approve(d.w, id);
		return id;
	}

	test("sent once, to that address", async () => {
		await bare();
		expect(await d.pass()).toMatchObject({ sent: 1, blocked: {}, held: {} });
		expect(d.sender.sent).toMatchObject([{ channel: "sms", to: TO }]);
		expect((await d.pass()).sent).toBe(0);
	});

	test("changed after the yes, or not an address: blocked", async () => {
		const id = await bare();
		await d.deps.db
			.update(outboundMessages)
			.set({ toAddress: "+14165550178" })
			.where(eq(outboundMessages.id, id));
		expect((await d.pass()).blocked).toEqual({ changed_since_approval: 1 });
		await d.close();
		await bare({ toAddress: "the yard" });
		expect((await d.pass()).blocked).toEqual({ no_address: 1 });
		expect(d.sender.sent).toEqual([]);
	});

	test("a STOP from that number, whoever's it is, blocks it", async () => {
		await bare();
		await recordInboundMessage(d.deps, {
			provider: "twilio",
			provider_message_id: "SM-stop",
			channel: "sms",
			from: TO,
			body: "STOP",
		});
		expect((await d.pass()).blocked).toEqual({ opted_out: 1 });
		expect(d.sender.sent).toEqual([]);
	});

	test("a contact who holds the number and said no blocks it; a made-up one too", async () => {
		await bare();
		const holder = await contactWith(d.w, null);
		await d.deps.db
			.update(contacts)
			.set({ phoneE164: TO })
			.where(eq(contacts.id, holder.id));
		await d.deps.db.insert(consentRecords).values({
			contactId: holder.id,
			kind: "sms",
			status: "declined",
			wordingVersion: "v1",
			createdAt: d.w.now(),
		});
		expect((await d.pass()).blocked).toEqual({ opted_out: 1 });
		await d.close();
		await bare();
		const demo = await contactWith(d.w, null);
		await d.deps.db
			.update(contacts)
			.set({ phoneE164: TO, isSeeded: true })
			.where(eq(contacts.id, demo.id));
		expect((await d.pass()).blocked).toEqual({ simulated: 1 });
	});

	test("the business's quiet hours hold it; a call that gave no yes holds it", async () => {
		await bare();
		d.w.advance(12 * 3_600_000);
		expect((await d.pass()).held).toEqual({ quiet_hours: 1 });
		await d.close();
		d = await createDelivery();
		const id = await queued(
			d.w,
			{ id: (await contactWith(d.w, null)).id, phone: TO },
			{ contactId: null, consent: null },
		);
		await approve(d.w, id);
		expect((await d.pass()).held).toEqual({ no_consent: 1 });
	});
});
