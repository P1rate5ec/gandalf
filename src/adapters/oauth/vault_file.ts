import { createCipheriv, createDecipheriv } from "node:crypto";
import {
	closeSync,
	fstatSync,
	linkSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { RandomBytes } from "./pkce.js";
import type { GrantVault, OAuthGrant, VaultRead } from "./port.js";

/*
 * OWNER ONLY. The connections' grants, encrypted at rest (D-157): AES-256-GCM under a 32-byte key in
 * its own file (CONNECTIONS_KEY_FILE, default var/connections.key), mode 0600 in a 0700 folder, made
 * by the first `pnpm connect` that Bobby runs and refused when anyone else may read it. Each grant is
 * its own file (var/connections/<name>.grant, 0600), bound to its name by the cipher's associated
 * data, so one cannot be renamed into another. Nothing here prints, logs or throws a token; the
 * database never holds one. `var/` is ignored by git.
 */

export const DEFAULT_CONNECTIONS_DIR = "var/connections";
export const DEFAULT_CONNECTIONS_KEY_FILE = "var/connections.key";
const KEY_BYTES = 32;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const KEY_TEXT = /^[0-9a-f]{64}\n?$/;
const NAME = /^[a-z_]{1,30}$/;

export type KeyRead =
	| { readonly ok: true; readonly key: Uint8Array }
	| {
			readonly ok: false;
			readonly reason:
				| "missing"
				| "unreadable"
				| "invalid"
				| "insecure_permissions";
	  };

/** A regular file nobody but its owner may read or write, or why not. */
function readPrivate(
	path: string,
):
	| { ok: true; text: string }
	| { ok: false; reason: "missing" | "unreadable" | "insecure_permissions" } {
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
		return { ok: true, text: readFileSync(fd, "utf8") };
	} catch {
		return { ok: false, reason: "unreadable" };
	} finally {
		closeSync(fd);
	}
}

export function readVaultKey(path: string): KeyRead {
	const read = readPrivate(path);
	if (!read.ok) return read;
	if (!KEY_TEXT.test(read.text)) return { ok: false, reason: "invalid" };
	return {
		ok: true,
		key: new Uint8Array(Buffer.from(read.text.trim(), "hex")),
	};
}

/** The key; made first when there is none (only `pnpm connect` calls this). Never replaces a file. */
export function ensureVaultKey(path: string, random: RandomBytes): KeyRead {
	const read = readVaultKey(path);
	if (read.ok || read.reason !== "missing") return read;
	const bytes = random(KEY_BYTES);
	if (bytes.length !== KEY_BYTES)
		throw new Error("ensureVaultKey: not enough random bytes");
	mkdirSync(dirname(path), { recursive: true, mode: DIR_MODE });
	let fd: number;
	try {
		fd = openSync(path, "wx", FILE_MODE);
	} catch (error) {
		if ((error as { code?: unknown }).code === "EEXIST")
			return readVaultKey(path);
		return { ok: false, reason: "unreadable" };
	}
	try {
		writeSync(fd, `${Buffer.from(bytes).toString("hex")}\n`);
	} finally {
		closeSync(fd);
	}
	return readVaultKey(path);
}

const aad = (name: string) =>
	Buffer.from(`gandalf-connection-grant:v1:${name}`, "utf8");

/** The stored form: version, nonce, tag and ciphertext, base64. */
interface Sealed {
	v: 1;
	iv: string;
	tag: string;
	data: string;
}

export function sealGrant(
	key: Uint8Array,
	name: string,
	grant: OAuthGrant,
	random: RandomBytes,
): string {
	const iv = random(12);
	if (iv.length !== 12) throw new Error("sealGrant: not enough random bytes");
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	cipher.setAAD(aad(name));
	const data = Buffer.concat([
		cipher.update(JSON.stringify(grant), "utf8"),
		cipher.final(),
	]);
	const sealed: Sealed = {
		v: 1,
		iv: Buffer.from(iv).toString("base64"),
		tag: cipher.getAuthTag().toString("base64"),
		data: data.toString("base64"),
	};
	return `${JSON.stringify(sealed)}\n`;
}

/** undefined when the file was changed, belongs to another name, or the key is not the one. */
export function openGrant(
	key: Uint8Array,
	name: string,
	text: string,
): OAuthGrant | undefined {
	try {
		const sealed = JSON.parse(text) as Partial<Sealed>;
		if (
			sealed.v !== 1 ||
			typeof sealed.iv !== "string" ||
			typeof sealed.tag !== "string" ||
			typeof sealed.data !== "string"
		)
			return undefined;
		const decipher = createDecipheriv(
			"aes-256-gcm",
			key,
			Buffer.from(sealed.iv, "base64"),
		);
		decipher.setAAD(aad(name));
		decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
		const plain = Buffer.concat([
			decipher.update(Buffer.from(sealed.data, "base64")),
			decipher.final(),
		]).toString("utf8");
		const grant = JSON.parse(plain) as OAuthGrant;
		if (
			typeof grant.refresh_token !== "string" ||
			grant.refresh_token === "" ||
			!Array.isArray(grant.scopes)
		)
			return undefined;
		return grant;
	} catch {
		return undefined;
	}
}

export interface FileVaultOptions {
	readonly dir: string;
	readonly key_path: string;
	readonly random: RandomBytes;
	/** How long `exclusive` waits for another process's lock before refusing (default 30 s). */
	readonly lock_wait_ms?: number;
	/** A lock older than this is a crashed holder's and is taken over (default 2 minutes). */
	readonly lock_stale_ms?: number;
}

const LOCK_WAIT_MS = 30_000;
// Longer than one refresh or revoke can take (adapters/oauth/http.ts: 20 s per request).
const LOCK_STALE_MS = 120_000;
const LOCK_POLL_MS = 25;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** True when the process is known not to run on this computer (ESRCH); unsure is alive. */
function deadProcess(pid: number): boolean {
	if (!Number.isSafeInteger(pid) || pid <= 0) return true;
	try {
		process.kill(pid, 0);
		return false;
	} catch (error) {
		return (error as { code?: unknown }).code === "ESRCH";
	}
}

export class FileGrantVault implements GrantVault {
	constructor(private readonly options: FileVaultOptions) {}

	private path(name: string): string {
		if (!NAME.test(name)) throw new Error("vault: not a connection name");
		return join(this.options.dir, `${name}.grant`);
	}

	async read(name: string): Promise<VaultRead> {
		const key = readVaultKey(this.options.key_path);
		if (!key.ok)
			return {
				ok: false,
				reason:
					key.reason === "missing"
						? "no_key"
						: key.reason === "insecure_permissions"
							? "insecure_permissions"
							: "unreadable",
			};
		const file = readPrivate(this.path(name));
		if (!file.ok) return { ok: false, reason: file.reason };
		const grant = openGrant(key.key, name, file.text);
		return grant === undefined
			? { ok: false, reason: "tampered" }
			: { ok: true, grant };
	}

	async write(name: string, grant: OAuthGrant): Promise<void> {
		const key = readVaultKey(this.options.key_path);
		if (!key.ok)
			throw new Error(`vault: the key cannot be used (${key.reason})`);
		const target = this.path(name);
		mkdirSync(this.options.dir, { recursive: true, mode: DIR_MODE });
		const temp = `${target}.${Buffer.from(this.options.random(6)).toString("hex")}.tmp`;
		const fd = openSync(temp, "wx", FILE_MODE);
		try {
			writeSync(fd, sealGrant(key.key, name, grant, this.options.random));
		} finally {
			closeSync(fd);
		}
		renameSync(temp, target);
	}

	/**
	 * Runs `work` while holding `<name>.lock` (review F-5, D-161): made with O_CREAT|O_EXCL, so
	 * one process at a time refreshes, writes or removes a connection's grant, across the phone API,
	 * the admin pages and `pnpm connect`. A lock whose holder is not running here, or that is older
	 * than the stale age, is moved aside and checked before it is deleted, so two waiters cannot
	 * both take it. Waiting longer than lock_wait_ms refuses with "busy".
	 */
	async exclusive<T>(name: string, work: () => Promise<T>): Promise<T> {
		const lock = `${this.path(name).slice(0, -".grant".length)}.lock`;
		const wait = this.options.lock_wait_ms ?? LOCK_WAIT_MS;
		const stale = this.options.lock_stale_ms ?? LOCK_STALE_MS;
		mkdirSync(this.options.dir, { recursive: true, mode: DIR_MODE });
		const mine = `${process.pid}\n${Buffer.from(this.options.random(12)).toString("hex")}\n${Date.now()}\n`;
		const deadline = Date.now() + wait;
		for (;;) {
			try {
				const fd = openSync(lock, "wx", FILE_MODE);
				try {
					writeSync(fd, mine);
				} finally {
					closeSync(fd);
				}
				break;
			} catch (error) {
				if ((error as { code?: unknown }).code !== "EEXIST")
					throw new Error("vault: the lock file could not be made");
			}
			this.clearStale(lock, stale);
			if (Date.now() >= deadline)
				throw new Error(
					"vault: busy (another Gandalf program is using this connection's sign-in)",
				);
			await sleep(LOCK_POLL_MS);
		}
		try {
			return await work();
		} finally {
			try {
				if (readFileSync(lock, "utf8") === mine) unlinkSync(lock);
			} catch {
				// Already gone (taken over as stale): nothing of ours to remove.
			}
		}
	}

	/** Moves a dead or too-old lock aside, and deletes it only if it is still the one judged. */
	private clearStale(lock: string, staleMs: number): void {
		let text: string;
		let since: number;
		try {
			text = readFileSync(lock, "utf8");
			since = statSync(lock).mtimeMs;
		} catch {
			return;
		}
		const [pid, , at] = text.split("\n");
		const written = Number(at);
		const age = Date.now() - (Number.isFinite(written) ? written : since);
		if (!(age >= staleMs || deadProcess(Number(pid)))) return;
		const aside = `${lock}.${Buffer.from(this.options.random(6)).toString("hex")}.stale`;
		try {
			renameSync(lock, aside);
		} catch {
			return;
		}
		try {
			if (readFileSync(aside, "utf8") !== text) {
				// Another waiter replaced it in between: put the live one back if the place is free.
				try {
					linkSync(aside, lock);
				} catch {
					// Someone holds the place again; the next turn judges that one.
				}
			}
		} finally {
			try {
				unlinkSync(aside);
			} catch {
				// Nothing left to tidy.
			}
		}
	}

	async remove(name: string): Promise<boolean> {
		try {
			unlinkSync(this.path(name));
			return true;
		} catch (error) {
			if ((error as { code?: unknown }).code === "ENOENT") return false;
			throw new Error("vault: the grant file could not be removed");
		}
	}
}

/** For tests and the practice drive: the same contract, in memory. */
export class MemoryGrantVault implements GrantVault {
	readonly grants = new Map<string, OAuthGrant>();
	async read(name: string): Promise<VaultRead> {
		const grant = this.grants.get(name);
		return grant === undefined
			? { ok: false, reason: "missing" }
			: { ok: true, grant };
	}
	async write(name: string, grant: OAuthGrant): Promise<void> {
		this.grants.set(name, grant);
	}
	async remove(name: string): Promise<boolean> {
		return this.grants.delete(name);
	}
	private readonly locks = new Map<string, Promise<unknown>>();
	/** One at a time per name, in this process (the file vault's lock, without a file). */
	async exclusive<T>(name: string, work: () => Promise<T>): Promise<T> {
		const before = this.locks.get(name) ?? Promise.resolve();
		const run = before.then(work, work);
		const settled = run.catch(() => undefined);
		this.locks.set(name, settled);
		try {
			return await run;
		} finally {
			if (this.locks.get(name) === settled) this.locks.delete(name);
		}
	}
}
