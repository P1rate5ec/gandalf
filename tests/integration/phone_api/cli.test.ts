// pnpm phone:pair, phone:devices, phone:unpair: what Bobby sees, and what is never printed.
import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { phoneApiSettings } from "../../../src/cli/phone_api_server.js";
import {
	isPrivateIpv4,
	makePairingOffer,
	pairingText,
	pairingUrl,
	runPhoneDevices,
} from "../../../src/cli/phone_devices.js";
import { ownerAgentPhonePairingCodes } from "../../../src/db/schema.js";
import {
	pairingKeySource,
	readPairingKey,
} from "../../../src/owner/phone_api/pairing_key.js";
import {
	codeDigest,
	redeemPairingCode,
	sha256Hex,
} from "../../../src/services/owner/phone_pairing.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { random } from "./support.js";

let deps: TestDeps;
let out = "";
let err = "";
let dir = "";
/** Where these tests keep the pairing key: never the working folder's var/. */
let keyFile = "";
const ctx = (env: Record<string, string | undefined> = {}) => ({
	deps,
	random,
	env: { PHONE_PAIRING_KEY_FILE: keyFile, ...env },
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
	dir = mkdtempSync(join(tmpdir(), "phone-key-"));
	keyFile = join(dir, "owner", "phone_pairing.key");
});
afterEach(async () => {
	await deps.close();
	rmSync(dir, { recursive: true, force: true });
});

const keyOf = (): Uint8Array => {
	const read = readPairingKey(keyFile);
	if (!read.ok) throw new Error(read.reason);
	return read.key;
};

test("pair prints a QR and the code once; the code is stored as a digest", async () => {
	expect(await runPhoneDevices("pair", [], ctx())).toBe(0);
	const code = /type the code: ([A-Z2-9]{4})-([A-Z2-9]{4})/.exec(out);
	expect(code).not.toBeNull();
	const plain = `${code?.[1]}${code?.[2]}`;
	expect(out).toContain("http://127.0.0.1:4340/m/v1");
	expect(out).toMatch(/[▀▄█]/);
	const [row] = await deps.db.select().from(ownerAgentPhonePairingCodes);
	expect(row?.codeSha256).toBe(codeDigest(keyOf(), plain));
	expect(row?.codeSha256).not.toBe(sha256Hex(plain));
	const paired = await redeemPairingCode(
		deps,
		{ code: plain, device_name: "Phone" },
		random,
		keyOf(),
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
	// Review m1: a host name that only starts like a private address is a host name.
	for (const url of [
		"http://10.evil.example/m/v1",
		"http://127.attacker.example/m/v1",
		"http://192.168.1.20.nip.io/m/v1",
		"http://100.1.2.3:4340/m/v1",
		"http://100.128.0.1/m/v1",
		"http://172.32.0.1/m/v1",
		"http://8.8.8.8/m/v1",
		"http://localhost.evil.example/m/v1",
		"http://localhost./m/v1",
		"http://[::1]/m/v1",
		"http://u@127.0.0.1/m/v1",
		"http://@127.0.0.1/m/v1",
		"https://user@mac.tail1234.ts.net/m/v1",
		"https://:p@mac.tail1234.ts.net/m/v1",
		"http://127.0.0.1/m/v1?x=1",
		"http://127.0.0.1/m/v1#x",
		"ftp://127.0.0.1/m/v1",
	])
		expect(pairingUrl(url, {}), url).toBeUndefined();
	for (const [url, want] of [
		["http://localhost:4340/m/v1", "http://localhost:4340/m/v1"],
		["http://127.0.0.1/m/v1", "http://127.0.0.1/m/v1"],
		["http://127.255.255.254/m/v1", "http://127.255.255.254/m/v1"],
		["http://10.0.0.5/m/v1", "http://10.0.0.5/m/v1"],
		["http://172.16.0.1/m/v1", "http://172.16.0.1/m/v1"],
		["http://172.31.255.255/m/v1", "http://172.31.255.255/m/v1"],
		["http://100.64.0.1/m/v1", "http://100.64.0.1/m/v1"],
		["http://100.127.255.254/m/v1", "http://100.127.255.254/m/v1"],
		["https://10.evil.example/m/v1", "https://10.evil.example/m/v1"],
	] as const)
		expect(pairingUrl(url, {}), url).toBe(want);
	expect(isPrivateIpv4("10.1.2.3")).toBe(true);
	expect(isPrivateIpv4("10.1.2.3.example")).toBe(false);
	expect(isPrivateIpv4("010.1.2.3")).toBe(false);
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

// Review M1 (2026-12-13): the key is the owner's, made once, private, never printed.
test("the first pair makes the pairing key 0600 in a 0700 folder, keeps it, and never prints it", async () => {
	expect(readPairingKey(keyFile)).toEqual({ ok: false, reason: "missing" });
	const server = pairingKeySource(keyFile);
	// phone:api started before the first phone:pair: no key yet, so no pairing.
	expect(server()).toBeUndefined();
	expect(await runPhoneDevices("pair", [], ctx())).toBe(0);
	expect(statSync(keyFile).mode & 0o777).toBe(0o600);
	expect(statSync(join(dir, "owner")).mode & 0o777).toBe(0o700);
	const text = readFileSync(keyFile, "utf8");
	expect(text).toMatch(/^[0-9a-f]{64}\n$/);
	const key = keyOf();
	expect(out + err).not.toContain(text.trim());
	// The server finds it now, and both sides digest the same way.
	expect(server()).toEqual(key);
	expect(await runPhoneDevices("pair", [], ctx())).toBe(0);
	expect(readFileSync(keyFile, "utf8")).toBe(text);
	const codes = await deps.db.select().from(ownerAgentPhonePairingCodes);
	expect(codes).toHaveLength(2);
	const plain = [
		...out.matchAll(/type the code: ([A-Z2-9]{4})-([A-Z2-9]{4})/g),
	].map((m) => `${m[1]}${m[2]}`);
	expect(codes.map((c) => c.codeSha256).sort()).toEqual(
		plain.map((c) => codeDigest(key, c)).sort(),
	);
});

test("a key file others may read, or one that is not a key, is refused and nothing is made", async () => {
	expect(await runPhoneDevices("pair", [], ctx())).toBe(0);
	out = "";
	chmodSync(keyFile, 0o644);
	expect(readPairingKey(keyFile)).toEqual({
		ok: false,
		reason: "insecure_permissions",
	});
	expect(await runPhoneDevices("pair", [], ctx())).toBe(1);
	expect(err).toContain("chmod 600");
	expect(pairingKeySource(keyFile)()).toBeUndefined();
	chmodSync(keyFile, 0o600);
	writeFileSync(keyFile, "not a key\n");
	expect(await runPhoneDevices("pair", [], ctx())).toBe(1);
	expect(err).toContain("not a key");
	expect(out).toBe("");
	expect(await deps.db.select().from(ownerAgentPhonePairingCodes)).toHaveLength(
		1,
	);
});

test("the owner page's offer: a QR of the pairing text and a code that pairs once (D-175)", async () => {
	const offer = await makePairingOffer(deps, random, {
		PHONE_PAIRING_KEY_FILE: keyFile,
		PHONE_API_PUBLIC_URL: "http://192.168.1.20:4340/m/v1",
	});
	if (!offer.ok) throw new Error(offer.problem);
	expect(offer.url).toBe("http://192.168.1.20:4340/m/v1");
	expect(offer.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
	expect(Date.parse(offer.expires_at)).toBeGreaterThan(Date.now());
	expect(offer.qr.length).toBeGreaterThan(20);
	for (const row of offer.qr) expect(row.length).toBe(offer.qr.length);
	const plain = offer.code.replace("-", "");
	const [row] = await deps.db.select().from(ownerAgentPhonePairingCodes);
	expect(row?.codeSha256).toBe(codeDigest(keyOf(), plain));
	const first = await redeemPairingCode(
		deps,
		{ code: offer.code, device_name: "Phone" },
		random,
		keyOf(),
	);
	expect(first.ok).toBe(true);
	const again = await redeemPairingCode(
		deps,
		{ code: offer.code, device_name: "Phone" },
		random,
		keyOf(),
	);
	expect(again.ok).toBe(false);
});

test("the owner page's offer refuses an address the app may not use, and makes no code", async () => {
	const offer = await makePairingOffer(deps, random, {
		PHONE_PAIRING_KEY_FILE: keyFile,
		PHONE_API_PUBLIC_URL: "http://example.com/m/v1",
	});
	expect(offer.ok).toBe(false);
	expect(await deps.db.select().from(ownerAgentPhonePairingCodes)).toEqual([]);
});
