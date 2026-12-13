// The pairing key file (re-review R1 and R6, 2026-12-13): a running phone:api follows the key file
// when it is replaced, and the key is written whole or not at all.
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ownerAgentPhonePairingCodes } from "../../../src/db/schema.js";
import {
	ensurePairingKey,
	pairingKeySource,
	readPairingKey,
} from "../../../src/owner/phone_api/pairing_key.js";
import {
	createPairingCode,
	redeemPairingCode,
} from "../../../src/services/owner/phone_pairing.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { random } from "./support.js";

let dir = "";
let keyFile = "";
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "phone-keyfile-"));
	keyFile = join(dir, "owner", "phone_pairing.key");
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

const hex = (byte: number) =>
	`${byte.toString(16).padStart(2, "0").repeat(32)}\n`;
const keyOf = (byte: number) =>
	new Uint8Array(Buffer.from(hex(byte).trim(), "hex"));

/** Puts a key in place as an editor or a restore from backup would: a new file renamed over. */
function replaceKey(byte: number): void {
	const temp = `${keyFile}.new`;
	writeFileSync(temp, hex(byte), { mode: 0o600 });
	renameSync(temp, keyFile);
}

test("R1: the server follows a key file that is replaced, and stops on one that is removed", () => {
	mkdirSync(join(dir, "owner"), { mode: 0o700 });
	replaceKey(0x11);
	const source = pairingKeySource(keyFile);
	expect(source()).toEqual(keyOf(0x11));
	replaceKey(0x22);
	expect(source()).toEqual(keyOf(0x22));
	rmSync(keyFile);
	expect(source()).toBeUndefined();
	replaceKey(0x33);
	expect(source()).toEqual(keyOf(0x33));
});

test("R1: a key rewritten in place (same inode, new time) is read again", () => {
	mkdirSync(join(dir, "owner"), { mode: 0o700 });
	writeFileSync(keyFile, hex(0x44), { mode: 0o600 });
	const source = pairingKeySource(keyFile);
	expect(source()).toEqual(keyOf(0x44));
	const ino = statSync(keyFile).ino;
	writeFileSync(keyFile, hex(0x55));
	const later = new Date(Date.now() + 5_000);
	utimesSync(keyFile, later, later);
	expect(statSync(keyFile).ino).toBe(ino);
	expect(source()).toEqual(keyOf(0x55));
});

test("R1: a key made readable by others after it was read is no longer used", () => {
	mkdirSync(join(dir, "owner"), { mode: 0o700 });
	writeFileSync(keyFile, hex(0x66), { mode: 0o600 });
	const source = pairingKeySource(keyFile);
	expect(source()).toEqual(keyOf(0x66));
	chmodSync(keyFile, 0o644);
	expect(source()).toBeUndefined();
});

test("R1: after the key is replaced, a fresh code pairs and nothing counts as a wrong try", async () => {
	const deps: TestDeps = await createTestDeps();
	try {
		mkdirSync(join(dir, "owner"), { mode: 0o700 });
		replaceKey(0x77);
		const source = pairingKeySource(keyFile);
		// phone:api has read the first key.
		expect(source()).toEqual(keyOf(0x77));
		// Bobby moves the key away; phone:pair makes a new one and a code under it.
		replaceKey(0x88);
		const { code } = await createPairingCode(deps, random, keyOf(0x88));
		const paired = await redeemPairingCode(
			deps,
			{ code, device_name: "Bobby's phone" },
			random,
			source(),
		);
		expect(paired.ok).toBe(true);
		const rows = await deps.db.select().from(ownerAgentPhonePairingCodes);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.failedAttempts ?? 0).toBe(0);
	} finally {
		await deps.close();
	}
});

test("R6: the key is written whole under a temporary name, then linked into place; nothing else is left", () => {
	const made = ensurePairingKey(keyFile, (n) => new Uint8Array(n).fill(0x9a));
	expect(made).toEqual({ ok: true, key: new Uint8Array(32).fill(0x9a) });
	expect(readdirSync(join(dir, "owner"))).toEqual(["phone_pairing.key"]);
	expect(statSync(keyFile).mode & 0o777).toBe(0o600);
	expect(statSync(keyFile).nlink).toBe(1);
	expect(readFileSync(keyFile, "utf8")).toBe(hex(0x9a));
});

test("R6: a key already there is kept, never replaced, and a stray temporary file does not block", () => {
	mkdirSync(join(dir, "owner"), { mode: 0o700 });
	// What a crash between write and link leaves behind.
	writeFileSync(join(dir, "owner", ".phone_pairing.key.crashed.tmp"), "", {
		mode: 0o600,
	});
	const first = ensurePairingKey(keyFile, (n) => new Uint8Array(n).fill(1));
	const second = ensurePairingKey(keyFile, (n) => new Uint8Array(n).fill(2));
	expect(first).toEqual(second);
	expect(readPairingKey(keyFile)).toEqual(first);
});

test("R6: an empty or half-written key file is never made by ensurePairingKey", () => {
	// Short random bytes throw before anything is written.
	expect(() => ensurePairingKey(keyFile, () => new Uint8Array(8))).toThrow();
	expect(readPairingKey(keyFile)).toEqual({ ok: false, reason: "missing" });
});
