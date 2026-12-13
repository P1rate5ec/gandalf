import { randomBytes } from "node:crypto";
import {
	closeSync,
	fstatSync,
	fsyncSync,
	linkSync,
	mkdirSync,
	openSync,
	readFileSync,
	statSync,
	unlinkSync,
	writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { RandomBytes } from "../../services/owner/phone_pairing.js";

/*
 * OWNER ONLY. The key of the pairing codes' HMAC (review M1, 2026-12-13). A pairing code is stored
 * as HMAC-SHA256(key, code), so a digest read from the database cannot be searched offline without
 * this key, which only the owner's processes hold: `pnpm phone:pair` creates it on first use
 * (32 random bytes as hex, mode 0600, its folder 0700) and `pnpm phone:api` reads it. No public
 * process loads this module (tests/security/phone_api_owner_only.test.ts). The key is never printed,
 * logged or committed (`var/` is ignored by git).
 */

export const DEFAULT_PAIRING_KEY_FILE = "var/phone_pairing.key";
export const PAIRING_KEY_BYTES = 32;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const TEXT = /^[0-9a-f]{64}\n?$/;

export type PairingKeyFailure =
	| "missing"
	| "unreadable"
	| "invalid"
	| "insecure_permissions";
export type PairingKeyRead =
	| { readonly ok: true; readonly key: Uint8Array }
	| { readonly ok: false; readonly reason: PairingKeyFailure };

/** PHONE_PAIRING_KEY_FILE, else var/phone_pairing.key under the working folder. */
export const pairingKeyPath = (
	env: Readonly<Record<string, string | undefined>>,
): string => env.PHONE_PAIRING_KEY_FILE || DEFAULT_PAIRING_KEY_FILE;

/** The key, only from a regular file that nobody but its owner may read or write. */
export function readPairingKey(path: string): PairingKeyRead {
	let fd: number;
	try {
		fd = openSync(path, "r");
	} catch (error) {
		const code = (error as { code?: unknown }).code;
		return { ok: false, reason: code === "ENOENT" ? "missing" : "unreadable" };
	}
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) return { ok: false, reason: "unreadable" };
		if ((stat.mode & 0o077) !== 0)
			return { ok: false, reason: "insecure_permissions" };
		const text = readFileSync(fd, "utf8");
		if (!TEXT.test(text)) return { ok: false, reason: "invalid" };
		return { ok: true, key: new Uint8Array(Buffer.from(text.trim(), "hex")) };
	} catch {
		return { ok: false, reason: "unreadable" };
	} finally {
		closeSync(fd);
	}
}

/**
 * The key; made first when there is none (`pnpm phone:pair`). Never replaces a file that exists.
 * Re-review R6: the key is written whole to a temporary file (0600, `wx`), flushed to disk, then
 * hard-linked to its name, so the name only ever points at a complete key. `EEXIST` on the link
 * means another `phone:pair` made it first: that one is used. The temporary name is removed either
 * way; a crash leaves at most a stray `.phone_pairing.key.<random>.tmp`, never a half key.
 */
export function ensurePairingKey(
	path: string,
	random: RandomBytes,
): PairingKeyRead {
	const read = readPairingKey(path);
	if (read.ok || read.reason !== "missing") return read;
	const bytes = random(PAIRING_KEY_BYTES);
	if (bytes.length !== PAIRING_KEY_BYTES)
		throw new Error("ensurePairingKey: not enough random bytes");
	const folder = dirname(path);
	mkdirSync(folder, { recursive: true, mode: DIR_MODE });
	const temp = join(
		folder,
		`.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`,
	);
	let fd: number;
	try {
		fd = openSync(temp, "wx", FILE_MODE);
	} catch {
		return { ok: false, reason: "unreadable" };
	}
	try {
		try {
			writeSync(fd, `${Buffer.from(bytes).toString("hex")}\n`);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		try {
			linkSync(temp, path);
		} catch (error) {
			// Made by another phone:pair at the same moment: use that one.
			if ((error as { code?: unknown }).code !== "EEXIST")
				return { ok: false, reason: "unreadable" };
		}
	} finally {
		try {
			unlinkSync(temp);
		} catch {
			// Already gone: nothing to clean.
		}
	}
	return readPairingKey(path);
}

/**
 * For `pnpm phone:api`: the key as it is when a phone pairs (re-review R1). The file is looked at
 * on every pairing, before any code is compared: while its inode, size, modification and change
 * times are those of the read kept, the kept key is used; otherwise it is read again. So a key
 * moved away, replaced, restored from backup or made readable by others is followed at once, and
 * a right code under a new key is never counted as a wrong try.
 * Undefined (no key, or one that is not safe to use): no code can match, and pairing is refused
 * without counting.
 */
export function pairingKeySource(path: string): () => Uint8Array | undefined {
	let kept: { readonly mark: string; readonly key: Uint8Array } | undefined;
	return () => {
		let mark: string;
		try {
			const s = statSync(path, { bigint: true });
			mark = `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.mode}`;
		} catch {
			kept = undefined;
			return undefined;
		}
		if (kept !== undefined && kept.mark === mark) return kept.key;
		const read = readPairingKey(path);
		kept = read.ok ? { mark, key: read.key } : undefined;
		return kept?.key;
	};
}
