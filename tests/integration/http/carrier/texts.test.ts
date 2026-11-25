import { afterEach, expect, test } from "vitest";
import { BrainError } from "../../../../src/http/carrier/brain.js";
import {
	CALL_ID,
	CALLER,
	type Carrier,
	LINE,
	startCarrier,
	WHATSAPP_LINE,
} from "./fake_carrier.js";

let c: Carrier;
afterEach(async () => {
	await c?.close();
});
const text = async (
	body: string,
	id = "SM1",
	over: Record<string, string> = {},
) => {
	const answer = await c.post("/twilio/sms", {
		MessageSid: id,
		From: CALLER,
		To: LINE,
		Body: body,
		NumMedia: "0",
		...over,
	});
	await c.app.carrier.texts.idle();
	return answer;
};

test("a text is kept, answered empty at once, and its replies go to the reply port", async () => {
	c = await startCarrier();
	const answer = await text("Do you build decks?");
	expect(answer.body).toContain("<Response></Response>");
	expect(c.recorded).toEqual([
		{ id: "SM1", channel: "sms", from: CALLER, body: "Do you build decks?" },
	]);
	expect(c.brain.of("text")).toEqual([
		[
			"text",
			{
				conversation_id: `sms:${CALLER}`,
				message_id: "SM1",
				from_e164: CALLER,
				text: "Do you build decks?",
				in_reply_to: null,
			},
		],
	]);
	expect(c.replies).toEqual([
		{
			key: "SM1:0",
			channel: "sms",
			to: CALLER,
			body: "Hello.",
			confirms_stop: false,
		},
	]);
});
test("the same message id twice is one message, in this process and across a restart", async () => {
	c = await startCarrier();
	await Promise.all([text("hi"), text("hi")]);
	expect(c.brain.of("text").length).toBe(1);
	await c.close();
	c = await startCarrier({
		deps: { record: async () => ({ duplicate: true }) },
	});
	await text("hi");
	expect(c.brain.of("text")).toEqual([]);
});
test("WhatsApp is its own conversation from its own line, with the plain number", async () => {
	c = await startCarrier();
	await text("hi", "SM2", {
		From: `whatsapp:${CALLER}`,
		To: `whatsapp:${WHATSAPP_LINE}`,
	});
	expect(c.recorded).toEqual([
		{ id: "SM2", channel: "whatsapp", from: CALLER, body: "hi" },
	]);
	expect(c.brain.of("text")[0]?.[1]).toMatchObject({
		conversation_id: `whatsapp:${CALLER}`,
		from_e164: CALLER,
	});
	expect(c.replies[0]).toMatchObject({ channel: "whatsapp", to: CALLER });
});
test("refused: wrong signature, another line, a bad sender, a bad id; texts off is 404", async () => {
	c = await startCarrier();
	const fields = { MessageSid: "SM1", From: CALLER, To: LINE, Body: "x" };
	expect((await c.post("/twilio/sms", fields, "AAAA")).status).toBe(403);
	expect((await text("x", "SM1", { To: "+14165550199" })).status).toBe(403);
	expect(
		(await text("x", "SM1", { To: `whatsapp:${WHATSAPP_LINE}` })).status,
	).toBe(403);
	expect((await text("x", "SM1", { From: "12345" })).status).toBe(403);
	expect((await text("x", "../etc")).status).toBe(403);
	expect(c.recorded).toEqual([]);
	await c.close();
	c = await startCarrier({ settings: { texts: false } });
	expect((await text("x")).status).toBe(404);
});
test("a photo without words is kept and asks the brain nothing", async () => {
	c = await startCarrier();
	await text("", "SM1", { NumMedia: "1" });
	expect(c.recorded.length).toBe(1);
	expect(c.brain.of("text")).toEqual([]);
});
test("the database is down: the message is spooled and the brain still answers; both down is a 500 that may be sent again", async () => {
	const record = async () => {
		throw new Error("db");
	};
	c = await startCarrier({ deps: { record } });
	expect((await text("hi")).status).toBe(200);
	expect(c.spooled).toMatchObject([
		{
			reason: "inbound_text_not_recorded",
			call: {
				provider: "twilio_sms",
				provider_call_id: "SM1",
				from_e164: CALLER,
			},
			turns: [{ role: "caller", text: "hi" }],
		},
	]);
	expect(c.brain.of("text").length).toBe(1);
	await c.close();
	let broken = true;
	c = await startCarrier({
		deps: {
			record,
			spool: {
				append: async () => {
					if (broken) throw new Error("disk");
				},
				readPending: async () => ({ records: [], corrupt_lines: [] }),
				markReplayed: async () => undefined,
			},
		},
	});
	expect((await text("hi")).status).toBe(500);
	expect(c.brain.of("text")).toEqual([]);
	broken = false;
	expect((await text("hi")).status).toBe(200);
	expect(c.brain.of("text").length).toBe(1);
});
test("the brain is down: the message is spooled, card numbers removed", async () => {
	c = await startCarrier();
	c.brain.textReply = new BrainError("unreachable", "no_answer");
	await text(`pay with ${["4111", "1111", "1111", "1111"].join(" ")}`);
	expect(c.spooled.map((r) => r.reason)).toEqual(["brain_unreachable"]);
	expect(JSON.stringify(c.spooled)).not.toContain("1111 1111");
});
test("a yes answers the last reply only when the carrier said every part of it arrived", async () => {
	for (const arrived of [true, false]) {
		c = await startCarrier({ deps: { delivered: async () => arrived } });
		await text("book it", "SM1");
		await text("yes", "SM2");
		expect(c.brain.of("text")[1]?.[1]).toMatchObject({
			in_reply_to: arrived ? "t1" : null,
		});
		await c.close();
	}
	c = await startCarrier({ deps: { reply: async () => undefined } });
	await text("book it", "SM1");
	await text("yes", "SM2");
	expect(c.brain.of("text")[1]?.[1]).toMatchObject({ in_reply_to: null });
});
test("a STOP's one confirmation is marked; nothing follows an ended conversation", async () => {
	c = await startCarrier();
	c.brain.textReply = {
		call_id: CALL_ID,
		turn_id: "t1",
		replies: ["You will get no more messages."],
		ended: true,
		stopped: true,
	};
	await text("STOP");
	expect(c.replies).toMatchObject([{ confirms_stop: true }]);
	await text("hello", "SM2");
	expect(c.brain.of("text")[1]?.[1]).toMatchObject({ in_reply_to: null });
});
test("messages of one person are answered in order", async () => {
	const order: string[] = [];
	c = await startCarrier();
	const original = c.brain.text.bind(c.brain);
	c.brain.text = async (m) => {
		await new Promise((r) => setTimeout(r, m.message_id === "SM1" ? 30 : 0));
		order.push(m.message_id);
		return original(m);
	};
	await Promise.all([text("one", "SM1"), text("two", "SM2")]);
	expect([...order].sort()).toEqual(["SM1", "SM2"]);
	expect(order).toEqual(c.recorded.map((r) => (r as { id: string }).id));
});
test("a delivery status reaches its port with the delivery it names; unsigned ones do not", async () => {
	c = await startCarrier({ settings: { voice: false, texts: false } });
	const fields = {
		MessageSid: "SM5",
		MessageStatus: "undelivered",
		ErrorCode: "30003",
	};
	expect((await c.post("/twilio/message-status?d=abc", fields)).status).toBe(
		200,
	);
	expect(
		(await c.post("/twilio/message-status?d=abc", fields, "x")).status,
	).toBe(403);
	expect(c.statuses).toEqual([
		{
			provider: "twilio",
			delivery_id: "abc",
			provider_message_id: "SM5",
			status: "undelivered",
			error_code: "30003",
		},
	]);
});
test("the email status route is absent without a secret, and refuses what its port refuses", async () => {
	c = await startCarrier();
	const post = () =>
		fetch(`http://127.0.0.1:${c.port}/email/status`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
	expect((await post()).status).toBe(404);
	await c.close();
	c = await startCarrier({ deps: { email_status: { read: () => undefined } } });
	expect((await post()).status).toBe(403);
	expect(c.statuses).toEqual([]);
});
