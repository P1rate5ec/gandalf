import { describe, expect, test } from "vitest";
import { ownerServerSettings } from "../../../src/cli/owner_server.js";
import {
	carrierServerProblems,
	deliveryProblems,
} from "../../../src/config/carrier_env.js";
import { EnvError, loadEnv } from "../../../src/config/env.js";

const token = "t".repeat(32);
const sid = `AC${"0".repeat(32)}`;
const FULL = {
	TWILIO_ACCOUNT_SID: sid,
	TWILIO_AUTH_TOKEN: token,
	TWILIO_PHONE_NUMBER: "+14165550100",
	CARRIER_PUBLIC_URL: "https://phone.example.test",
};

describe("defaults", () => {
	test("nothing is on and nobody is allowed", () => {
		const env = loadEnv({});
		expect(env).toMatchObject({
			CARRIER_VOICE: false,
			CARRIER_TEXTS: false,
			CARRIER_TEXT_REPLIES: false,
			CARRIER_VOICEMAIL: false,
			DELIVERY_OUTBOUND_MESSAGES: false,
			DELIVERY_FOLLOW_UPS: false,
			DELIVERY_OWNER_ALERTS: false,
			DELIVERY_CALL_NOTES: false,
			DELIVERY_ALLOW_LIST: { kind: "nobody" },
			DELIVERY_DAILY_CAP: 20,
		});
		expect(env.DELIVERY_SINCE).toBeUndefined();
		expect(deliveryProblems(env)).toEqual([]);
		expect(carrierServerProblems(env).length).toBeGreaterThan(0);
	});
});
test("secrets are redacted when the environment is printed", () => {
	const hook = `whsec_${"a".repeat(20)}`;
	const env = loadEnv({
		...FULL,
		RESEND_API_KEY: token,
		RESEND_WEBHOOK_SECRET: hook,
	});
	const printed = JSON.stringify(env);
	expect(printed).not.toContain(token);
	expect(printed).not.toContain(hook);
});
test.each([
	["TWILIO_ACCOUNT_SID", "AC123"],
	["TWILIO_PHONE_NUMBER", "4165550100"],
	["CARRIER_PUBLIC_URL", "http://phone.example.test"],
	["CARRIER_PUBLIC_URL", "https://phone.example.test/"],
	["CARRIER_PUBLIC_URL", "https://u:p@phone.example.test"],
	["CARRIER_BRAIN_URL", "http://127.0.0.1:4300/v1"],
	["CARRIER_VOICE", "yes"],
	["DELIVERY_CALL_NOTES", "yes"],
	["DELIVERY_CALL_NOTES", "true"],
	["DELIVERY_ALLOW_LIST", "everybody"],
	["DELIVERY_ALLOW_LIST", "everyone,+14165550100"],
	["DELIVERY_ALLOW_LIST", "4165550100"],
	["DELIVERY_SINCE", "yesterday"],
	["DELIVERY_DAILY_CAP", "-1"],
	["DELIVERY_DAILY_CAP", "1e3"],
	["OWNER_ALERT_MAX_CHASES", "0"],
	["RESEND_WEBHOOK_SECRET", "plain-secret-text-here"],
])("%s = %s is refused by name, without its value", (name, value) => {
	let message = "";
	try {
		loadEnv({ [name]: value });
	} catch (error) {
		expect(error).toBeInstanceOf(EnvError);
		message = (error as EnvError).message;
	}
	expect(message).toContain(name);
	expect(message).not.toContain(value);
});
test("the allow-list", () => {
	const list = (value: string) =>
		loadEnv({ DELIVERY_ALLOW_LIST: value }).DELIVERY_ALLOW_LIST;
	expect(list(" , ")).toEqual({ kind: "nobody" });
	expect(list("everyone")).toEqual({ kind: "everyone" });
	expect(list("+14165550100, A@Example.test")).toEqual({
		kind: "only",
		addresses: ["+14165550100", "a@example.test"],
	});
});
test("pnpm carrier needs its settings; replies need a start date", () => {
	expect(
		carrierServerProblems(loadEnv({ ...FULL, CARRIER_VOICE: "on" })),
	).toEqual([]);
	expect(carrierServerProblems(loadEnv({ CARRIER_VOICE: "on" }))).toHaveLength(
		4,
	);
	expect(
		carrierServerProblems(
			loadEnv({ ...FULL, CARRIER_TEXTS: "on", CARRIER_TEXT_REPLIES: "on" }),
		),
	).toEqual(["DELIVERY_SINCE is required before anything is sent"]);
	expect(
		carrierServerProblems(
			loadEnv({
				...FULL,
				CARRIER_VOICE: "on",
				CARRIER_TRANSFER_NUMBER: FULL.TWILIO_PHONE_NUMBER,
			}),
		),
	).toHaveLength(1);
});
// L2 (review of 2026-11-24)
test("no two processes have the same port by default", () => {
	const env = loadEnv({});
	const owner = ownerServerSettings({
		OWNER_API_TOKEN: "o".repeat(40),
		OWNER_DATABASE_URL: "postgres://u@127.0.0.1/x",
	});
	const ports = [
		env.BRAIN_PORT,
		env.ADMIN_PORT,
		env.SITE_PORT,
		env.CARRIER_PORT,
		owner.port,
		// The test phone, the follow-ups and the voice box.
		4310,
		4311,
		4399,
	];
	expect(new Set(ports).size).toBe(ports.length);
});
test("the worker needs its settings the moment anything is on", () => {
	expect(
		deliveryProblems(loadEnv({ DELIVERY_OWNER_ALERTS: "on" })).join(" "),
	).toMatch(/DELIVERY_SINCE.*TWILIO_ACCOUNT_SID.*OWNER_ALERT_TO/s);
	expect(
		deliveryProblems(
			loadEnv({
				...FULL,
				DELIVERY_OWNER_ALERTS: "on",
				DELIVERY_SINCE: "2030-01-01T00:00:00Z",
				OWNER_ALERT_TO: "+14165550111",
				OWNER_ALERT_SECOND_TO: "+14165550111",
			}),
		),
	).toHaveLength(1);
});

// F-01, Task 6: the fifth switch. Alone it sends text messages to the owner, so it needs what that
// needs, and no more.
describe("the call note's switch", () => {
	const ON = {
		...FULL,
		DELIVERY_CALL_NOTES: "on",
		DELIVERY_SINCE: "2030-01-01T00:00:00Z",
		OWNER_ALERT_TO: "+14165550111",
	};
	const without = (name: keyof typeof ON) => {
		const { [name]: _, ...rest } = ON;
		return deliveryProblems(loadEnv(rest)).join(" ");
	};

	// Catches: the worker running with the switch on and no floor, no account or nobody to send to.
	test("alone, it asks for the date, the account and the owner's number, by name", () => {
		expect(loadEnv(ON).DELIVERY_CALL_NOTES).toBe(true);
		expect(
			deliveryProblems(loadEnv({ DELIVERY_CALL_NOTES: "on" })).join(" "),
		).toMatch(/DELIVERY_SINCE.*TWILIO_ACCOUNT_SID.*OWNER_ALERT_TO/s);
		for (const name of [
			"DELIVERY_SINCE",
			"TWILIO_ACCOUNT_SID",
			"TWILIO_AUTH_TOKEN",
			"TWILIO_PHONE_NUMBER",
			"OWNER_ALERT_TO",
		] as const)
			expect(without(name), name).toContain(name);
	});

	test("complete, it asks for nothing else: no second person and no WhatsApp", () => {
		expect(deliveryProblems(loadEnv(ON))).toEqual([]);
		expect(
			deliveryProblems(loadEnv({ ...ON, OWNER_ALERT_CHANNEL: "whatsapp" })),
		).toEqual([]);
	});

	// Catches: the business texting itself, where every reply is taken for a customer's.
	test("the owner's number cannot be the business's own", () => {
		expect(
			deliveryProblems(
				loadEnv({ ...ON, OWNER_ALERT_TO: FULL.TWILIO_PHONE_NUMBER }),
			),
		).toHaveLength(1);
	});

	test("with the alerts on as well nothing is asked twice", () => {
		const all = deliveryProblems(
			loadEnv({ DELIVERY_CALL_NOTES: "on", DELIVERY_OWNER_ALERTS: "on" }),
		);
		expect(new Set(all).size).toBe(all.length);
	});

	test("it is no setting of the phone line's server", () => {
		expect(
			carrierServerProblems(
				loadEnv({ ...FULL, CARRIER_VOICE: "on", DELIVERY_CALL_NOTES: "on" }),
			),
		).toEqual([]);
	});
});
