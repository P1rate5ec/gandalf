import { createHmac } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
	parseForm,
	single,
} from "../../../../src/adapters/carrier/twilio/form.js";
import { twilioProtocol } from "../../../../src/adapters/carrier/twilio/protocol.js";
import { signatureOf } from "../../../../src/adapters/carrier/twilio/signature.js";
import { twiml, xml } from "../../../../src/adapters/carrier/twilio/twiml.js";

// Built at run time: not a secret, a throw-away test key.
const KEY = ["1", "2", "3", "4", "5"].join("");
const protocol = twilioProtocol({ auth_token: KEY });
const form = (entries: [string, string][]) => {
	const out = new Map<string, string[]>();
	for (const [name, value] of entries)
		out.set(name, [...(out.get(name) ?? []), value]);
	return out;
};

describe("signature", () => {
	const url = "https://example.com/myapp.php?foo=1&bar=2";
	const params = form([
		["Digits", "1234"],
		["CallSid", "CA1234567890ABCDE"],
		["To", "+18005551212"],
		["Caller", "+14158675309"],
		["From", "+14158675309"],
	]);
	/** The documented construction, written out by hand. */
	const expected = createHmac("sha1", KEY)
		.update(
			`${url}CallSidCA1234567890ABCDECaller+14158675309Digits1234From+14158675309To+18005551212`,
		)
		.digest("base64");

	test("the published vector of the vendor's library", () => {
		// github.com/twilio/twilio-node spec: mycompany.com, key 12345.
		expect(
			signatureOf(KEY, "https://mycompany.com/myapp.php?foo=1&bar=2", params),
		).toBe("RSOYDt4T1cUTdK1PDd93/VVr8B8=");
	});
	test("accepts the documented construction, with and without the implied port", () => {
		expect(signatureOf(KEY, url, params)).toBe(expected);
		for (const u of [url, url.replace("example.com", "example.com:443")])
			expect(protocol.verifyForm({ url: u, params, signature: expected })).toBe(
				true,
			);
	});
	test("refuses a missing, empty, wrong, truncated or differently keyed signature", () => {
		const other = twilioProtocol({ auth_token: `${KEY}6` });
		for (const signature of [
			undefined,
			"",
			"x",
			expected.slice(0, -1),
			`${expected}=`,
		])
			expect(protocol.verifyForm({ url, params, signature })).toBe(false);
		expect(other.verifyForm({ url, params, signature: expected })).toBe(false);
	});
	test("refuses a changed value, an added, removed or repeated parameter, another URL or scheme", () => {
		const changed = form([...params].map(([n, v]) => [n, v[0] ?? ""]));
		changed.set("Digits", ["1235"]);
		const added = new Map([...params, ["Extra", ["1"]] as const]);
		const removed = new Map(params);
		removed.delete("To");
		const repeated = new Map(params);
		repeated.set("Digits", ["1234", "9"]);
		for (const p of [changed, added, removed, repeated])
			expect(protocol.verifyForm({ url, params: p, signature: expected })).toBe(
				false,
			);
		for (const u of [
			`${url}&x=1`,
			url.replace("https", "http"),
			url.replace("example", "examp1e"),
			url.replace("example.com", "example.com:8443"),
		])
			expect(protocol.verifyForm({ url: u, params, signature: expected })).toBe(
				false,
			);
	});
	test("repeated names: distinct values sorted, as the vendor's library", () => {
		const twice = form([
			["A", "2"],
			["A", "1"],
			["A", "2"],
		]);
		expect(signatureOf(KEY, "https://e.test/", twice)).toBe(
			createHmac("sha1", KEY).update("https://e.test/A1A2").digest("base64"),
		);
	});
	test("the upgrade: the wss address, with or without a trailing slash, and no other", () => {
		const socket_url = "wss://example.com/twilio/relay";
		const sign = (u: string) =>
			createHmac("sha1", KEY).update(u).digest("base64");
		for (const u of [socket_url, `${socket_url}/`])
			expect(protocol.verifyUpgrade({ socket_url, signature: sign(u) })).toBe(
				true,
			);
		for (const u of [
			"https://example.com/twilio/relay",
			`${socket_url}?x=1`,
			"wss://example.org/twilio/relay",
		])
			expect(protocol.verifyUpgrade({ socket_url, signature: sign(u) })).toBe(
				false,
			);
		expect(protocol.verifyUpgrade({ socket_url, signature: undefined })).toBe(
			false,
		);
	});
	test("an empty auth token builds nothing", () => {
		expect(() => twilioProtocol({ auth_token: " " })).toThrow(/auth token/);
	});
});

describe("form bodies", () => {
	test("plus, escapes, repeats, empty values", () => {
		const got = parseForm("Body=a+b%26c&From=%2B14165550147&X=&X=2");
		expect(got?.get("Body")).toEqual(["a b&c"]);
		expect(single(got ?? new Map(), "From")).toBe("+14165550147");
		expect(got?.get("X")).toEqual(["", "2"]);
		expect(single(got ?? new Map(), "X")).toBeUndefined();
	});
	test.each(["a=%zz", "&", "a=1&&b=2", "=x", Array(201).fill("a=1").join("&")])(
		"refuses %s",
		(body) => {
			expect(parseForm(body)).toBeUndefined();
		},
	);
});

describe("TwiML", () => {
	test("text cannot leave its element or attribute", () => {
		const hostile = `"><Dial>+1900</Dial><Say x='&amp;\u0000\u0007\ud800`;
		expect(xml(hostile)).toBe(
			"&quot;&gt;&lt;Dial&gt;+1900&lt;/Dial&gt;&lt;Say x=&apos;&amp;amp;",
		);
		const doc = twiml.message({ text: hostile });
		expect(doc.match(/<Dial/g)).toBeNull();
		expect(doc.endsWith("</Say><Hangup/></Response>")).toBe(true);
	});
	test("the relay document: no greeting of its own, keypad on, the ticket as a parameter", () => {
		const doc = twiml.relay({
			socket_url: "wss://e.test/twilio/relay",
			action_url: "https://e.test/twilio/after?a=1&b=2",
			ticket: 't"1',
			language: "en-CA",
		});
		expect(doc).toBe(
			'<?xml version="1.0" encoding="UTF-8"?><Response><Connect action="https://e.test/twilio/after?a=1&amp;b=2" method="POST"><ConversationRelay url="wss://e.test/twilio/relay" language="en-CA" interruptible="any" dtmfDetection="true" partialPrompts="true" profanityFilter="false"><Parameter name="ticket" value="t&quot;1"/></ConversationRelay></Connect></Response>',
		);
	});
	test("dials one E.164 number and nothing else", () => {
		const doc = twiml.dial({
			number: "+14165550100",
			timeout_seconds: 25,
			action_url: "https://e.test/a",
			answered_url: "https://e.test/b",
		});
		expect(doc).toContain(">+14165550100</Number></Dial>");
		expect(doc).toContain('timeout="25"');
		for (const number of ["911", "sip:x@y", "+1416555,0100", "+0123456789"])
			expect(() =>
				twiml.dial({
					number,
					timeout_seconds: 25,
					action_url: "a",
					answered_url: "b",
				}),
			).toThrow(/E.164/);
	});
	test("a voicemail document says the message first, then records with a beep", () => {
		const doc = twiml.message({
			text: "Please leave a message.",
			voicemail: {
				action_url: "https://e.test/vm",
				recorded_url: "https://e.test/rec",
				max_seconds: 120,
			},
		});
		expect(doc.indexOf("<Say>")).toBeLessThan(doc.indexOf("<Record"));
		expect(doc).toContain('playBeep="true"');
	});
});

describe("relay messages", () => {
	test("the documented messages", () => {
		expect(
			protocol.parseRelay(
				JSON.stringify({
					type: "setup",
					sessionId: "VX1",
					accountSid: "AC1",
					callSid: "CA1",
					from: "+1",
					customParameters: { ticket: "t" },
				}),
			),
		).toEqual({
			type: "setup",
			session_id: "VX1",
			account_id: "AC1",
			carrier_call_id: "CA1",
			ticket: "t",
		});
		expect(
			protocol.parseRelay(
				'{"type":"prompt","voicePrompt":"hi","lang":"en-US","last":false}',
			),
		).toEqual({ type: "prompt", text: "hi", last: false });
		expect(
			protocol.parseRelay(
				'{"type":"interrupt","utteranceUntilInterrupt":"Your","durationUntilInterruptMs":900}',
			),
		).toEqual({ type: "interrupt", heard: "Your" });
		expect(protocol.parseRelay('{"type":"dtmf","digit":"#"}')).toEqual({
			type: "dtmf",
			digit: "#",
		});
		expect(
			protocol.parseRelay('{"type":"error","description":"secret words"}'),
		).toEqual({ type: "error" });
		expect(protocol.parseRelay('{"type":"info","name":"x"}')).toEqual({
			type: "other",
		});
	});
	test.each([
		"",
		"[]",
		"null",
		"{}",
		'{"type":1}',
		'{"type":"prompt","voicePrompt":"x"}',
		'{"type":"prompt","voicePrompt":"x","last":"true"}',
		'{"type":"dtmf","digit":"12"}',
		'{"type":"dtmf","digit":"A"}',
		'{"type":"setup","sessionId":"VX1","accountSid":"AC1"}',
	])("refuses %s", (text) => {
		expect(protocol.parseRelay(text)).toBeUndefined();
	});
	test("outgoing messages are JSON of the documented shape", () => {
		expect(JSON.parse(protocol.sayToken('a "b"\n', true))).toEqual({
			type: "text",
			token: 'a "b"\n',
			last: true,
		});
		expect(JSON.parse(protocol.endSession("x"))).toEqual({
			type: "end",
			handoffData: "x",
		});
	});
});
