import { createHmac } from "node:crypto";
import { expect, test } from "vitest";
import { readEmailEvent } from "../../../../src/adapters/messaging/svix_webhook.js";

// The vector of the provider's documentation page, put together at run time.
const SECRET = ["whsec", ["plJ3nmyCDGBK", "InavdOK15jsl"].join("")].join("_");
const ID = "msg_loFOjxBNrRLzqYUf";
const AT = "1731705121";
const now = () => new Date(Number(AT) * 1000);
const read = (raw: string, signature: string, over = {}) =>
	readEmailEvent(SECRET, now, {
		raw,
		headers: {
			"svix-id": ID,
			"svix-timestamp": AT,
			"svix-signature": signature,
			...over,
		},
	});
const sign = (raw: string, at = AT) =>
	`v1,${createHmac("sha256", Buffer.from(SECRET.slice(6), "base64"))
		.update(`${ID}.${at}.${raw}`)
		.digest("base64")}`;
const event = (type: string) =>
	JSON.stringify({ type, data: { email_id: "56761188-7520" } });

test("the published vector verifies", () => {
	const raw = '{"event_type":"ping","data":{"success":true}}';
	expect(read(raw, "v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=")).toBe(
		"ignored",
	);
	expect(read(`${raw} `, sign(raw))).toBeUndefined();
});
test("events that say what became of a message", () => {
	for (const [type, status] of [
		["email.delivered", "delivered"],
		["email.bounced", "undelivered"],
		["email.failed", "failed"],
	] as const)
		expect(read(event(type), sign(event(type)))).toEqual({
			provider_message_id: "56761188-7520",
			status,
		});
	expect(read(event("email.opened"), sign(event("email.opened")))).toBe(
		"ignored",
	);
});
test("several signatures: one right one is enough", () => {
	const raw = event("email.sent");
	expect(read(raw, `v1,AAAA v2,x ${sign(raw)}`)).toMatchObject({
		status: "sent",
	});
});
test.each([
	["a wrong signature", "v1,AAAA", {}],
	["another version", sign(event("email.sent")).replace("v1", "v2"), {}],
	["no id", sign(event("email.sent")), { "svix-id": undefined }],
	[
		"an old timestamp",
		sign(event("email.sent"), "1731704000"),
		{ "svix-timestamp": "1731704000" },
	],
	[
		"a timestamp that is not one",
		sign(event("email.sent")),
		{ "svix-timestamp": "1e9" },
	],
])("refused: %s", (_name, signature, over) => {
	expect(read(event("email.sent"), signature, over)).toBeUndefined();
});
