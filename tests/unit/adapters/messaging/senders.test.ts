import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import { ChannelSenders } from "../../../../src/adapters/messaging/channels.js";
import type { DeliveryMessage } from "../../../../src/adapters/messaging/port.js";
import { ResendEmailSender } from "../../../../src/adapters/messaging/resend_email.js";
import { TwilioMessageSender } from "../../../../src/adapters/messaging/twilio_messages.js";

const servers: Server[] = [];
afterEach(async () => {
	for (const s of servers.splice(0)) {
		s.closeAllConnections();
		await new Promise((done) => s.close(done));
	}
});
interface Seen {
	path: string;
	headers: IncomingMessage["headers"];
	body: string;
}
type Reply = [number, unknown] | "silence" | "cut";
async function provider(...replies: Reply[]) {
	const seen: Seen[] = [];
	const server = createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", () => {
			seen.push({ path: req.url ?? "", headers: req.headers, body });
			const reply = replies[Math.min(seen.length, replies.length) - 1];
			if (reply === "silence" || reply === undefined) return;
			if (reply === "cut") return void req.socket.destroy();
			res.writeHead(reply[0], { "content-type": "application/json" });
			res.end(
				typeof reply[1] === "string" ? reply[1] : JSON.stringify(reply[1]),
			);
		});
	});
	servers.push(server);
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const { port } = server.address() as AddressInfo;
	return { base_url: `http://127.0.0.1:${port}`, seen };
}
const KEY = "k".repeat(20);
const ACCOUNT = `AC${"0".repeat(32)}`;
const sms: DeliveryMessage = {
	channel: "sms",
	to: "+14165550147",
	body: "Tuesday at 9 & a deposit+tax",
	idempotency_key: "d1",
};
const mail: DeliveryMessage = {
	channel: "email",
	to: "ann@example.test",
	subject: "Your visit",
	body: "Tuesday at nine.",
	idempotency_key: "d2",
};
const twilio = (base_url: string, more = {}) =>
	new TwilioMessageSender({
		account_sid: ACCOUNT,
		auth_token: KEY,
		sms_from: "+14165550100",
		whatsapp_from: "+14165550101",
		status_callback: (key) => `https://phone.example.test/s?d=${key}`,
		base_url,
		timeout_ms: 20_000,
		...more,
	});
const resend = (base_url: string, timeout_ms = 20_000) =>
	new ResendEmailSender({
		api_key: KEY,
		from: "Office <office@example.test>",
		base_url,
		timeout_ms,
	});
const kind = (r: Awaited<ReturnType<TwilioMessageSender["send"]>>) =>
	r.ok ? "ok" : r.error.code;

describe("SMS and WhatsApp", () => {
	test("one form POST to the account's Messages, with the callback, answers the sid", async () => {
		const p = await provider([201, { sid: "SM9", status: "queued" }]);
		expect(await twilio(p.base_url).send(sms)).toEqual({
			ok: true,
			value: { provider_message_id: "SM9" },
		});
		expect(p.seen[0]?.path).toBe(
			`/2010-04-01/Accounts/${ACCOUNT}/Messages.json`,
		);
		expect(p.seen[0]?.headers.authorization).toBe(
			`Basic ${Buffer.from(`${ACCOUNT}:${KEY}`).toString("base64")}`,
		);
		expect(Object.fromEntries(new URLSearchParams(p.seen[0]?.body))).toEqual({
			To: "+14165550147",
			From: "+14165550100",
			Body: sms.body,
			StatusCallback: "https://phone.example.test/s?d=d1",
		});
	});
	test("WhatsApp prefixes both numbers", async () => {
		const p = await provider([201, { sid: "SM9" }]);
		await twilio(p.base_url).send({ ...sms, channel: "whatsapp" });
		expect(new URLSearchParams(p.seen[0]?.body).get("To")).toBe(
			"whatsapp:+14165550147",
		);
		expect(new URLSearchParams(p.seen[0]?.body).get("From")).toBe(
			"whatsapp:+14165550101",
		);
	});
	test("the same key is one request, whoever asks; another message under it is refused", async () => {
		const p = await provider([201, { sid: "SM9" }]);
		const s = twilio(p.base_url);
		const all = await Promise.all([s.send(sms), s.send(sms), s.send(sms)]);
		expect(all.map(kind)).toEqual(["ok", "ok", "ok"]);
		expect(p.seen.length).toBe(1);
		expect(kind(await s.send({ ...sms, body: "other" }))).toBe("rejected");
		expect(p.seen.length).toBe(1);
	});
	test.each<[Reply, string]>([
		[[400, { code: 21610, message: "secret words +14165550147" }], "rejected"],
		[[401, {}], "not_configured"],
		[[429, {}], "unavailable"],
		[[500, {}], "unknown"],
		[[503, "<html>"], "unknown"],
		[[201, "not json"], "unknown"],
		[[201, { status: "queued" }], "unknown"],
		["silence", "unknown"],
		["cut", "unknown"],
		[[302, {}], "unknown"],
	])(
		"%j is %s, and the message says no address or word",
		async (reply, code) => {
			const p = await provider(reply);
			const r = await twilio(
				p.base_url,
				reply === "silence" ? { timeout_ms: 300 } : {},
			).send(sms);
			expect(kind(r)).toBe(code);
			expect(JSON.stringify(r)).not.toMatch(/4165550147|secret|deposit/);
		},
	);
	test("a refused connection certainly sent nothing, and may be tried again", async () => {
		const gone = await provider();
		for (const server of servers.splice(0))
			await new Promise((done) => server.close(done));
		expect(kind(await twilio(gone.base_url).send(sms))).toBe("unavailable");
		const p = await provider([429, {}], [201, { sid: "SM9" }]);
		const s = twilio(p.base_url);
		expect(kind(await s.send(sms))).toBe("unavailable");
		expect(kind(await s.send(sms))).toBe("ok");
	});
	test("an unknown outcome is never sent again under its key", async () => {
		const p = await provider([500, {}], [201, { sid: "SM9" }]);
		const s = twilio(p.base_url);
		await s.send(sms);
		expect(kind(await s.send(sms))).toBe("unknown");
		expect(p.seen.length).toBe(1);
	});
	test("refused before any request: a bad number, no text, too long, no line", async () => {
		const p = await provider([201, { sid: "SM9" }]);
		const s = twilio(p.base_url, { whatsapp_from: undefined });
		for (const bad of [
			{ ...sms, to: "4165550147" },
			{ ...sms, to: "whatsapp:+14165550147" },
			{ ...sms, body: " " },
			{ ...sms, body: "x".repeat(1601) },
			{ ...sms, channel: "whatsapp" as const },
			mail,
		])
			expect(kind(await s.send(bad))).not.toBe("ok");
		expect(p.seen).toEqual([]);
	});
});
describe("email", () => {
	test("one JSON POST with the key as its idempotency header", async () => {
		const p = await provider([200, { id: "49a3999c-0ce1" }]);
		expect(await resend(p.base_url).send(mail)).toEqual({
			ok: true,
			value: { provider_message_id: "49a3999c-0ce1" },
		});
		expect(p.seen[0]).toMatchObject({ path: "/emails" });
		expect(p.seen[0]?.headers).toMatchObject({
			authorization: `Bearer ${KEY}`,
			"idempotency-key": "d2",
		});
		expect(JSON.parse(p.seen[0]?.body ?? "")).toEqual({
			from: "Office <office@example.test>",
			to: ["ann@example.test"],
			subject: "Your visit",
			text: "Tuesday at nine.",
		});
	});
	test("a subject cannot hold a line break", async () => {
		const p = await provider([200, { id: "abc" }]);
		await resend(p.base_url).send({ ...mail, subject: "Hi\r\nBcc: x@y.z" });
		expect(JSON.parse(p.seen[0]?.body ?? "").subject).toBe("Hi Bcc: x@y.z");
	});
	test.each<[Reply, string]>([
		[[409, { name: "concurrent_idempotent_requests" }], "unknown"],
		[[409, { name: "invalid_idempotent_request" }], "rejected"],
		[[422, { name: "validation_error" }], "rejected"],
		[[429, {}], "unavailable"],
		[[500, {}], "unknown"],
		["silence", "unknown"],
	])("%j is %s", async (reply, code) => {
		expect(
			kind(
				await resend(
					(await provider(reply)).base_url,
					reply === "silence" ? 300 : undefined,
				).send(mail),
			),
		).toBe(code);
	});
	test("refused before any request: not an address, two addresses, no subject", async () => {
		const p = await provider([200, { id: "abc" }]);
		for (const bad of [
			{ ...mail, to: "x" },
			{ ...mail, to: "a@b.co,c@d.co" },
			{ ...mail, subject: " " },
			sms,
		])
			expect(kind(await resend(p.base_url).send(bad))).not.toBe("ok");
		expect(p.seen).toEqual([]);
	});
});
test("a channel without a sender refuses", async () => {
	expect(kind(await new ChannelSenders({}).send(sms))).toBe("not_configured");
});
