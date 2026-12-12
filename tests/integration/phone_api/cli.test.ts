// pnpm phone:pair, phone:devices, phone:unpair: what Bobby sees, and what is never printed.
import { afterEach, beforeEach, expect, test } from "vitest";
import { phoneApiSettings } from "../../../src/cli/phone_api_server.js";
import {
	pairingText,
	pairingUrl,
	runPhoneDevices,
} from "../../../src/cli/phone_devices.js";
import { ownerAgentPhonePairingCodes } from "../../../src/db/schema.js";
import {
	redeemPairingCode,
	sha256Hex,
} from "../../../src/services/owner/phone_pairing.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { random } from "./support.js";

let deps: TestDeps;
let out = "";
let err = "";
const ctx = (env: Record<string, string | undefined> = {}) => ({
	deps,
	random,
	env,
	stdout: (t: string) => {
		out += t;
	},
	stderr: (t: string) => {
		err += t;
	},
});
beforeEach(async () => {
	deps = await createTestDeps();
	out = "";
	err = "";
});
afterEach(async () => {
	await deps.close();
});

test("pair prints a QR and the code once; the code is stored as a digest", async () => {
	expect(await runPhoneDevices("pair", [], ctx())).toBe(0);
	const code = /type the code: ([A-Z2-9]{4})-([A-Z2-9]{4})/.exec(out);
	expect(code).not.toBeNull();
	const plain = `${code?.[1]}${code?.[2]}`;
	expect(out).toContain("http://127.0.0.1:4340/m/v1");
	expect(out).toMatch(/[▀▄█]/);
	const [row] = await deps.db.select().from(ownerAgentPhonePairingCodes);
	expect(row?.codeSha256).toBe(sha256Hex(plain));
	const paired = await redeemPairingCode(
		deps,
		{ code: plain, device_name: "Phone" },
		random,
	);
	if (!paired.ok) throw new Error("not paired");
	out = "";
	expect(await runPhoneDevices("devices", [], ctx())).toBe(0);
	expect(out).toContain(paired.value.device_id);
	expect(out).toContain('"Phone"');
	expect(out).not.toContain(paired.value.token);
	expect(await runPhoneDevices("unpair", [paired.value.device_id], ctx())).toBe(
		0,
	);
	expect(await runPhoneDevices("unpair", [paired.value.device_id], ctx())).toBe(
		1,
	);
	expect(await runPhoneDevices("unpair", [], ctx())).toBe(2);
	expect(err).toContain("usage: pnpm phone:unpair");
});

test("the pairing address: https, or http only on this machine or a private network", () => {
	expect(pairingUrl(undefined, {})).toBe("http://127.0.0.1:4340/m/v1");
	expect(pairingUrl("https://mac.tail1234.ts.net/m/v1", {})).toBe(
		"https://mac.tail1234.ts.net/m/v1",
	);
	expect(pairingUrl("http://192.168.1.20:4340/m/v1/", {})).toBe(
		"http://192.168.1.20:4340/m/v1",
	);
	expect(pairingUrl("http://example.com/m/v1", {})).toBeUndefined();
	expect(pairingUrl("https://u:p@example.com/m/v1", {})).toBeUndefined();
	expect(pairingUrl("https://example.com/other", {})).toBeUndefined();
	expect(pairingText("https://a.ts.net/m/v1", "ABCDEFGH")).toBe(
		"gandalf-pair:v1?url=https%3A%2F%2Fa.ts.net%2Fm%2Fv1&code=ABCDEFGH",
	);
});

test("the server's settings: loopback by default, problems by name", () => {
	expect(
		phoneApiSettings({ OWNER_DATABASE_URL: "postgres://x" }),
	).toMatchObject({ host: "127.0.0.1", port: 4340 });
	expect(() => phoneApiSettings({})).toThrow();
	expect(() =>
		phoneApiSettings({ OWNER_DATABASE_URL: "x", PHONE_API_HOST: "http://a/" }),
	).toThrow();
	expect(() =>
		phoneApiSettings({ OWNER_DATABASE_URL: "x", NODE_ENV: "production" }),
	).toThrow();
});
