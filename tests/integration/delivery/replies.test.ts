import { afterEach, expect, test } from "vitest";
import { calls, consentRecords } from "../../../src/db/schema.js";
import {
	allDelivered,
	sendReply,
} from "../../../src/services/delivery/replies.js";
import { recordDeliveryStatus } from "../../../src/services/delivery/status.js";
import { recordInboundMessage } from "../../../src/services/follow_ups/inbound_messages.js";
import { contactWith, createDelivery, rows } from "./support.js";

let d: Awaited<ReturnType<typeof createDelivery>>;
afterEach(async () => {
	await d?.close();
});
const TO = "+14165550147";
const reply = (over = {}, settings = {}) =>
	sendReply(d.deps, { ...d.settings, ...settings }, d.sender, {
		key: "SM1:0",
		channel: "sms",
		to: TO,
		body: "We are open at nine.",
		confirms_stop: false,
		...over,
	});

test("answered at once, at night, to someone on no record; once per message and place", async () => {
	d = await createDelivery();
	d.w.advance(15 * 3_600_000);
	const id = await reply();
	expect(id).toBeDefined();
	expect(await reply()).toBeUndefined();
	expect(d.sender.sent).toMatchObject([{ to: TO, channel: "sms" }]);
	expect(await rows(d.w)).toMatchObject([
		{ source: "text_reply", state: "sent", contactId: null },
	]);
});
test("it is tied to the one contact with that number, so an erasure reaches it", async () => {
	d = await createDelivery();
	const contact = await contactWith(d.w, null);
	await reply({ to: contact.phone, channel: "whatsapp" });
	expect(await rows(d.w)).toMatchObject([
		{ contactId: contact.id, channel: "whatsapp" },
	]);
});
test.each([
	["off", { text_replies: false }],
	["no start date", { since: undefined }],
	["nobody on the list", { allow_list: { kind: "nobody" } }],
	["the day's cap", { reply_daily_cap: 0 }],
	["the person's cap", { reply_daily_cap_per_recipient: 0 }],
])("not sent: %s", async (_name, settings) => {
	d = await createDelivery();
	expect(await reply({}, settings)).toBeUndefined();
	expect(d.sender.sent).toEqual([]);
});
test("after a STOP only its confirmation goes; a START on the call record alone does not lift an inbound STOP", async () => {
	d = await createDelivery();
	await recordInboundMessage(d.deps, {
		channel: "sms",
		provider: "twilio",
		provider_message_id: "SM1",
		from: TO,
		body: "STOP",
	});
	expect(await reply()).toBeUndefined();
	expect(await reply({ key: "SM1:1", confirms_stop: true })).toBeDefined();
	const id = d.deps.ids.uuid();
	await d.deps.db.insert(calls).values({
		id,
		direction: "inbound",
		provider: "textline",
		providerCallId: "x",
		fromE164: TO,
		startedAt: d.w.now(),
	});
	await d.deps.db.insert(consentRecords).values({
		callId: id,
		kind: "sms",
		status: "given",
		wordingVersion: "text-stop-v1",
		createdAt: d.w.now(),
	});
	expect(await reply({ key: "SM2:0" })).toBeUndefined();
	expect(d.sender.sent.length).toBe(1);
});
test("a STOP kept on the conversation's record stops replies too", async () => {
	d = await createDelivery();
	const id = d.deps.ids.uuid();
	await d.deps.db.insert(calls).values({
		id,
		direction: "inbound",
		provider: "textline",
		providerCallId: "x",
		fromE164: TO,
		startedAt: d.w.now(),
	});
	await d.deps.db.insert(consentRecords).values({
		callId: id,
		kind: "sms",
		status: "declined",
		wordingVersion: "text-stop-v1",
		createdAt: d.w.now(),
	});
	expect(await reply()).toBeUndefined();
});
test("never tried again: unavailable is failed, an unclear answer is unknown", async () => {
	d = await createDelivery();
	d.sender.answers.push("unavailable", "unknown");
	expect(await reply()).toBeUndefined();
	expect(await reply({ key: "SM2:0" })).toBeUndefined();
	expect((await rows(d.w)).map((r) => r.state).sort()).toEqual([
		"failed",
		"unknown",
	]);
});
test("delivered means every one of them, as the carrier reported", async () => {
	d = await createDelivery();
	const a = String(await reply());
	const b = String(await reply({ key: "SM1:1" }));
	expect(await allDelivered(d.deps, [])).toBe(false);
	for (const id of [a, b]) {
		expect(await allDelivered(d.deps, [a, b])).toBe(false);
		const row = (await rows(d.w)).find((r) => r.id === id);
		await recordDeliveryStatus(d.deps, {
			provider: "twilio",
			delivery_id: id,
			provider_message_id: String(row?.providerMessageId),
			status: "delivered",
			error_code: undefined,
		});
	}
	expect(await allDelivered(d.deps, [a, b])).toBe(true);
});
