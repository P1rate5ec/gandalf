import { expect, test } from "vitest";
import { carrierChecks } from "../../../../src/services/preflight/checks_carrier.js";

const VALUES = {
	TWILIO_ACCOUNT_SID: `AC${"0".repeat(32)}`,
	TWILIO_AUTH_TOKEN: "t".repeat(32),
	TWILIO_PHONE_NUMBER: "+14165550100",
	CARRIER_PUBLIC_URL: "https://phone.example.test",
	DELIVERY_SINCE: "2030-01-01T00:00:00Z",
	OWNER_ALERT_TO: "+14165550111",
};
const codes = (env: Record<string, string>) =>
	carrierChecks(env).map((line) => `${line.status} ${line.code}`);

test("off by default is said, not failed", () => {
	expect(codes({})).toEqual(["pass carrier_off", "pass delivery_off"]);
});
test("on and incomplete fails, by name", () => {
	const lines = carrierChecks({
		CARRIER_VOICE: "on",
		DELIVERY_OWNER_ALERTS: "on",
	});
	expect(lines.map((l) => l.status)).toEqual(["fail", "fail"]);
	expect(lines[0]?.details?.variables).toContain("TWILIO_AUTH_TOKEN");
	expect(lines[1]?.details?.variables).toContain("DELIVERY_SINCE");
});
test.each([
	["", "warn delivery_nobody_allowed"],
	["everyone", "warn delivery_everyone_allowed"],
	["+14165550111", "pass delivery_limited_to_a_list"],
])("complete, allow-list %j", (list, expected) => {
	expect(
		codes({
			...VALUES,
			CARRIER_VOICE: "on",
			DELIVERY_OWNER_ALERTS: "on",
			DELIVERY_ALLOW_LIST: list,
		}),
	).toEqual(["pass carrier_settings_complete", expected]);
});
test("a bad value fails both lines by name; a bad one elsewhere does not", () => {
	expect(codes({ TWILIO_PHONE_NUMBER: "416" })).toEqual([
		"fail carrier_settings_invalid",
		"fail carrier_settings_invalid",
	]);
	expect(codes({ LOG_LEVEL: "shout" })).toEqual([
		"pass carrier_off",
		"pass delivery_off",
	]);
});
test("no line holds a value", () => {
	const all = JSON.stringify([
		...carrierChecks({
			...VALUES,
			CARRIER_VOICE: "on",
			DELIVERY_OWNER_ALERTS: "on",
		}),
		...carrierChecks({ ...VALUES, TWILIO_PHONE_NUMBER: "416-bad" }),
	]);
	for (const value of Object.values(VALUES)) expect(all).not.toContain(value);
	expect(all).not.toContain("416-bad");
});

// F-01, Task 6. Catches: "delivery_off" said while the fifth switch is on.
test("the call note's switch alone is judged like the others", () => {
	const on = { ...VALUES, CARRIER_VOICE: "on", DELIVERY_CALL_NOTES: "on" };
	expect(codes(on)).toEqual([
		"pass carrier_settings_complete",
		"warn delivery_nobody_allowed",
	]);
	expect(codes({ ...on, DELIVERY_ALLOW_LIST: "+14165550111" })).toEqual([
		"pass carrier_settings_complete",
		"pass delivery_limited_to_a_list",
	]);
	const lines = carrierChecks({
		CARRIER_VOICE: "on",
		DELIVERY_CALL_NOTES: "on",
	});
	expect(lines[1]?.status).toBe("fail");
	expect(lines[1]?.details?.variables).toEqual(
		expect.arrayContaining(["DELIVERY_SINCE", "OWNER_ALERT_TO"]),
	);
});
