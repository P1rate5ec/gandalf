// Final check V-1 (2026-12-13, D-168): three crashed breaker files in a row on one lock used to
// leave the connection "busy" for good. Every level whose holder is gone is now swept, deepest
// first, each only while it still holds the text that was judged, and the waiter tries again.
import { createHash, randomBytes } from "node:crypto";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { isVaultBusy } from "../../../src/adapters/oauth/port.js";
import {
	breakerName,
	breakStaleLock,
	ensureVaultKey,
	FileGrantVault,
} from "../../../src/adapters/oauth/vault_file.js";

const random = (n: number) => new Uint8Array(randomBytes(n));

/** The next level's name, as breakStaleLock makes it from the level above and that file's text. */
const deeper = (name: string, text: string) =>
	`${name}.${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;

/** A lock and three breaker levels, every one written by a process that is not running. */
function plantCrashedChain(lock: string, at = Date.now()) {
	const dead = `999999999\ndead-lock\n${at}\n`;
	writeFileSync(lock, dead, { mode: 0o600 });
	const texts = [
		`999999998\ndead-breaker-0\n${at}\n`,
		`999999997\ndead-breaker-1\n${at}\n`,
		`999999996\ndead-breaker-2\n${at}\n`,
	];
	const names: string[] = [];
	let name = breakerName(lock, dead);
	for (const text of texts) {
		writeFileSync(name, text, { mode: 0o600 });
		names.push(name);
		name = deeper(name, text);
	}
	return { dead, names, texts };
}

describe("vault lock: crashed breaker files are swept (V-1)", () => {
	let dir = "";
	let key_path = "";
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "vault-sweep-"));
		key_path = join(dir, "connections.key");
		ensureVaultKey(key_path, random);
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));
	const leftovers = () =>
		readdirSync(dir).filter((f) => f.startsWith("gmail."));

	test("a dead lock under three crashed breaker levels is taken, and nothing is left behind", async () => {
		const lock = join(dir, "gmail.lock");
		plantCrashedChain(lock);
		const vault = new FileGrantVault({
			dir,
			key_path,
			random,
			lock_wait_ms: 2_000,
			lock_stale_ms: 60_000,
		});
		expect(await vault.exclusive("gmail", async () => "taken")).toBe("taken");
		expect(leftovers()).toEqual([]);
		// And again: the connection is not stuck.
		expect(await vault.exclusive("gmail", async () => "again")).toBe("again");
	});

	test("breakStaleLock answers swept for a chain of three crashed breakers, then breaks the lock on the next try", () => {
		const lock = join(dir, "gmail.lock");
		const { dead } = plantCrashedChain(lock);
		expect(breakStaleLock(lock, dead, 60_000, "me")).toBe("swept");
		// Only the lock is left: the breakers are gone, the lock is still the judged one.
		expect(leftovers()).toEqual(["gmail.lock"]);
		expect(readFileSync(lock, "utf8")).toBe(dead);
		expect(breakStaleLock(lock, dead, 60_000, "me")).toBe("broken");
		expect(leftovers()).toEqual([]);
	});

	test("a chain written on another computer is swept only once it is older than the stale age", async () => {
		const lock = join(dir, "gmail.lock");
		const where = `not-${hostname()}|pid:[1]`;
		const at = Date.now();
		const lockText = `999999999\nfar-lock\n${at}\n${where}\n`;
		writeFileSync(lock, lockText, { mode: 0o600 });
		let name = breakerName(lock, lockText);
		for (const n of [0, 1, 2]) {
			const text = `99999999${n}\nfar-breaker-${n}\n${at}\n${where}\n`;
			writeFileSync(name, text, { mode: 0o600 });
			name = deeper(name, text);
		}
		// Young and elsewhere: alive as far as this computer can tell. Busy, and nothing removed.
		const young = new FileGrantVault({
			dir,
			key_path,
			random,
			lock_wait_ms: 200,
			lock_stale_ms: 60_000,
		});
		const refused = await young
			.exclusive("gmail", async () => "no")
			.catch((e: unknown) => e);
		expect(isVaultBusy(refused)).toBe(true);
		expect(leftovers()).toHaveLength(4);
		// Older than the stale age: all of it is swept and the lock is taken.
		const old = new FileGrantVault({
			dir,
			key_path,
			random,
			lock_wait_ms: 2_000,
			lock_stale_ms: 0,
		});
		expect(await old.exclusive("gmail", async () => "stale")).toBe("stale");
		expect(leftovers()).toEqual([]);
	});

	test("a live breaker anywhere in the chain is never removed: busy, and the chain stays", async () => {
		const lock = join(dir, "gmail.lock");
		const { names, texts } = plantCrashedChain(lock);
		// The deepest level's maker is alive (this very process).
		const live = `${process.pid}\nlive-breaker\n${Date.now()}\n`;
		const last = names[2];
		if (last === undefined || texts[1] === undefined) throw new Error("chain");
		writeFileSync(last, live, { mode: 0o600 });
		const vault = new FileGrantVault({
			dir,
			key_path,
			random,
			lock_wait_ms: 200,
			lock_stale_ms: 60_000,
		});
		const refused = await vault
			.exclusive("gmail", async () => "no")
			.catch((e: unknown) => e);
		expect(isVaultBusy(refused)).toBe(true);
		expect(readFileSync(last, "utf8")).toBe(live);
		expect(leftovers()).toHaveLength(4);
	});

	test("a breaker made again since it was judged (other text) is left alone by the sweep", () => {
		const lock = join(dir, "gmail.lock");
		const { dead, names } = plantCrashedChain(lock);
		const level0 = names[0];
		if (level0 === undefined) throw new Error("chain");
		// breakStaleLock reads each level, then sweeps. Simulate the race: level 0 replaced by a live
		// waiter's breaker between the judging and the sweep is not possible to interleave from here
		// synchronously, so check the rule itself: a file whose text differs from the judged one stays.
		expect(breakStaleLock(lock, dead, 60_000, "me")).toBe("swept");
		const fresh = `${process.pid}\nfresh-breaker\n${Date.now()}\n`;
		writeFileSync(level0, fresh, { mode: 0o600 });
		// Now level 0 is alive: the waiter is told to wait, and the fresh file is kept.
		expect(breakStaleLock(lock, dead, 60_000, "me")).toBe("contended");
		expect(readFileSync(level0, "utf8")).toBe(fresh);
	});

	test("busy is a VaultBusyError (V-3), so callers can answer it plainly", async () => {
		const lock = join(dir, "gmail.lock");
		writeFileSync(lock, `${process.pid}\nlive\n${Date.now()}\n`, {
			mode: 0o600,
		});
		const vault = new FileGrantVault({
			dir,
			key_path,
			random,
			lock_wait_ms: 100,
			lock_stale_ms: 60_000,
		});
		const refused = await vault
			.exclusive("gmail", async () => "no")
			.catch((e: unknown) => e);
		expect(isVaultBusy(refused)).toBe(true);
		expect((refused as Error).message).toMatch(/busy/);
	});
});
