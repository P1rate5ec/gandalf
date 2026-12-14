import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import {
	closeSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readlinkSync,
	renameSync,
	statSync,
	unlinkSync,
	writeSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import type { RandomBytes } from "./pkce.js";
import {
	type GrantVault,
	type OAuthGrant,
	VaultBusyError,
	type VaultRead,
} from "./port.js";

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

/**
 * Where a lock's process id means something (re-review N-2, D-163): this computer's name and, on
 * Linux, this process's pid namespace. A lock or breaker file written elsewhere (another computer,
 * another container on a shared folder) is never judged dead by its pid, only by its age.
 */
function here(): string {
	let namespace = "";
	if (process.platform === "linux")
		try {
			namespace = readlinkSync("/proc/self/ns/pid");
		} catch {
			// No namespace to read: the computer's name alone.
		}
	return `${hostname()}|${namespace}`;
}

/** A lock or breaker file's text: pid, random token, time taken (ms), where. */
function holderText(random: RandomBytes): string {
	return `${process.pid}\n${Buffer.from(random(12)).toString("hex")}\n${Date.now()}\n${here()}\n`;
}

/**
 * Whether a lock or breaker file's holder is gone: older than the stale age, or a process known
 * not to run here. A file with no "where" line (written before D-163) is judged by its pid. A file
 * with no whole pid line (still empty: its maker is between making and writing it) by its age only.
 */
function staleHolder(text: string, since: number, staleMs: number): boolean {
	const [pid, , at, where] = text.split("\n");
	const written = Number(at);
	const age =
		Date.now() -
		(at !== undefined && Number.isFinite(written) && at !== ""
			? written
			: since);
	if (age >= staleMs) return true;
	if (pid === undefined || !/^[1-9]\d{0,9}$/.test(pid) || at === undefined)
		return false;
	if (where !== undefined && where !== "" && where !== here()) return false;
	return deadProcess(Number(pid));
}

/** The breaker file for exactly the lock whose text is `text` (re-review N-2, D-163). */
export function breakerName(lock: string, text: string): string {
	return `${lock}.${createHash("sha256").update(text).digest("hex").slice(0, 32)}.break`;
}

/** How many crashed breakers in a row are passed over before a waiter gives up for this turn. */
const BREAKER_LEVELS = 3;

function readOrMissing(path: string): string | "missing" | "unreadable" {
	try {
		return readFileSync(path, "utf8");
	} catch (error) {
		return (error as { code?: unknown }).code === "ENOENT"
			? "missing"
			: "unreadable";
	}
}

function unlinkQuietly(path: string): void {
	try {
		unlinkSync(path);
	} catch {
		// Already gone.
	}
}

/**
 * Removes the lock at `lock` only while it is still exactly `judged` (re-review N-2, D-163),
 * under an exclusive breaker file named for that text: `<lock>.<hash of judged>.break`, made with
 * O_EXCL, so of all the waiters that judged this one lock stale exactly one reads and removes it.
 * The lock is never renamed or put back, so its path is never free while a live holder has it.
 * A lock's text carries a random token, so a later lock never has the same breaker name.
 *
 * A breaker file that exists means another waiter is at work: `contended`, try again later. One
 * whose own holder is gone (crashed between its two steps) is passed over by one more level,
 * `<that file>.<hash of its text>`, at most BREAKER_LEVELS in all. The passed-over files are
 * removed when the lock is gone (`broken`); they then guard nothing. When every level is a crashed
 * breaker, the chain is swept and the answer is `swept`: try again (final check V-1, D-168). Otherwise only this
 * waiter's own breaker file is removed, so none of them can be made again beside a fresh one.
 * Also used by a holder to release its own lock, so a release and a break of one lock never
 * overlap. All steps are synchronous: within one process nothing runs in between.
 */
export function breakStaleLock(
	lock: string,
	judged: string,
	staleMs: number,
	mine: string,
): "broken" | "changed" | "contended" | "swept" {
	const passed: { path: string; text: string }[] = [];
	let name = breakerName(lock, judged);
	for (let level = 0; level < BREAKER_LEVELS; level++) {
		let fd: number | undefined;
		try {
			fd = openSync(name, "wx", FILE_MODE);
		} catch (error) {
			if ((error as { code?: unknown }).code !== "EEXIST") return "contended";
		}
		if (fd !== undefined) {
			let outcome: "broken" | "changed" = "changed";
			try {
				try {
					writeSync(fd, mine);
				} finally {
					closeSync(fd);
				}
				const now = readOrMissing(lock);
				if (now === "missing") outcome = "broken";
				else if (now === judged) {
					try {
						unlinkSync(lock);
						outcome = "broken";
					} catch (error) {
						if ((error as { code?: unknown }).code === "ENOENT")
							outcome = "broken";
					}
				}
				return outcome;
			} finally {
				for (const file of outcome === "broken"
					? [...passed.map((p) => p.path), name]
					: [name])
					unlinkQuietly(file);
			}
		}
		const other = readOrMissing(name);
		if (other === "missing") return "changed";
		if (other === "unreadable") return "contended";
		let since = Date.now();
		try {
			since = statSync(name).mtimeMs;
		} catch {
			return "changed";
		}
		if (!staleHolder(other, since, staleMs)) return "contended";
		passed.push({ path: name, text: other });
		name = `${name}.${createHash("sha256").update(other).digest("hex").slice(0, 16)}`;
	}
	// Final check V-1 (D-168): every level was a breaker whose holder is gone (each judged by the
	// same rule as a lock: a dead pid here, or the stale age). Nothing will ever remove them, so the
	// whole chain is swept, deepest first, each file only while it still holds the text that was
	// judged (its random token means a file made again since has other text), and the caller tries
	// again from the top. A live breaker is never judged gone, so none is removed.
	sweepCrashedBreakers(passed);
	return "swept";
}

/** Removes crashed breaker files, deepest first, each only while it still holds the judged text. */
function sweepCrashedBreakers(
	chain: readonly { readonly path: string; readonly text: string }[],
): void {
	for (const file of [...chain].reverse()) {
		if (readOrMissing(file.path) === file.text) unlinkQuietly(file.path);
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
	 * than the stale age, is removed only through `breakStaleLock` (re-review N-2, D-163), so two
	 * waiters cannot both take it. Waiting longer than lock_wait_ms refuses with "busy".
	 */
	async exclusive<T>(name: string, work: () => Promise<T>): Promise<T> {
		const lock = `${this.path(name).slice(0, -".grant".length)}.lock`;
		const wait = this.options.lock_wait_ms ?? LOCK_WAIT_MS;
		const stale = this.options.lock_stale_ms ?? LOCK_STALE_MS;
		mkdirSync(this.options.dir, { recursive: true, mode: DIR_MODE });
		const mine = holderText(this.options.random);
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
			if (Date.now() >= deadline) throw new VaultBusyError();
			await sleep(LOCK_POLL_MS);
		}
		try {
			return await work();
		} finally {
			// Under the same breaker file a waiter would use for this lock, so a release never removes
			// a lock that a waiter has just broken and another holder has just made. A lock already
			// taken over as stale is not ours any more and is left alone.
			// A sweep of crashed breakers (V-1) left the lock in place: release it once more.
			for (let tries = 0; tries < 2; tries++)
				if (
					breakStaleLock(lock, mine, stale, holderText(this.options.random)) !==
					"swept"
				)
					break;
		}
	}

	/** Breaks a dead or too-old lock (see breakStaleLock); does nothing to a live one. */
	private clearStale(lock: string, staleMs: number): void {
		let text: string;
		let since: number;
		try {
			text = readFileSync(lock, "utf8");
			since = statSync(lock).mtimeMs;
		} catch {
			return;
		}
		if (!staleHolder(text, since, staleMs)) return;
		if (
			breakStaleLock(lock, text, staleMs, holderText(this.options.random)) ===
			"swept"
		)
			breakStaleLock(lock, text, staleMs, holderText(this.options.random));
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
