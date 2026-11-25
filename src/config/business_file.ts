import { createHash } from "node:crypto";
import {
	closeSync,
	existsSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { parse, parseDocument } from "yaml";
import {
	type BusinessConfig,
	ConfigError,
	DEFAULT_BUSINESS_CONFIG_PATH,
	parseBusinessConfig,
} from "./business.js";

/**
 * Writing a new version of the business file. The file is the one a setting names; the client's
 * own (config/business/business.yaml) is refused unless the caller says so. A new version is
 * validated whole before anything is written, replaces the file in one rename, and the version
 * before it is kept beside it in `versions/`. No running process reads it again by itself.
 */

export interface BusinessFile {
	readonly path: string;
	readonly text: string;
	readonly sha256: string;
	readonly raw: unknown;
	readonly config: BusinessConfig;
}

export interface FactChange {
	/** Dotted path, such as business.name. */
	readonly path: string;
	/** null takes the value out: unknown again. */
	readonly value: unknown;
}

export type WriteError =
	| "missing"
	| "client_file"
	| "changed"
	| "invalid"
	| "busy";
export type WriteResult =
	| {
			readonly ok: true;
			readonly sha256: string;
			/** Absent when the file already said so and nothing was written. */
			readonly previous?: string;
	  }
	| { readonly ok: false; readonly code: WriteError; readonly message: string };

const PATH = /^[a-z][a-z0-9_]{0,40}(\.[a-z][a-z0-9_]{0,40}){1,3}$/;
/** Engineering limits and how long data is kept are not facts a conversation changes. */
const CLOSED: ReadonlySet<string> = new Set(["limits", "retention"]);
const LOCK_STALE_MS = 60_000;
/** What a running process does with it, said wherever a fact is saved. */
export const RESTART_NOTE =
	"The receptionist and this assistant use it after their next restart, not before.";

const sha = (text: string): string =>
	createHash("sha256").update(text, "utf8").digest("hex");

/** A path a fact may have, as keys; undefined for any other. */
export function factKeys(path: string): string[] | undefined {
	if (!PATH.test(path)) return undefined;
	const keys = path.split(".");
	return CLOSED.has(keys[0] ?? "") ? undefined : keys;
}

export function readBusinessFile(path: string): BusinessFile {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (cause) {
		throw new ConfigError(`Cannot read business config file ${path}`, {
			cause,
		});
	}
	let raw: unknown;
	try {
		raw = parse(text) ?? {};
	} catch (cause) {
		throw new ConfigError(`Business config file ${path} is not valid YAML`, {
			cause,
		});
	}
	return {
		path,
		text,
		sha256: sha(text),
		raw,
		config: parseBusinessConfig(raw),
	};
}

/** What the file itself says at a path; undefined when it says nothing (a default is nothing). */
export function factAt(raw: unknown, path: string): unknown {
	const keys = factKeys(path);
	if (keys === undefined) return undefined;
	let at: unknown = raw;
	for (const key of keys) {
		if (
			at === null ||
			typeof at !== "object" ||
			Array.isArray(at) ||
			!Object.hasOwn(at, key)
		)
			return undefined;
		at = (at as Record<string, unknown>)[key];
	}
	return at ?? undefined;
}

/** The file's text with the changes, comments kept; or why it may not be. Writes nothing. */
export function previewFacts(
	file: BusinessFile,
	changes: readonly FactChange[],
):
	| { ok: true; text: string; config: BusinessConfig }
	| { ok: false; message: string } {
	const document = parseDocument(file.text);
	if (document.contents === null)
		document.contents = document.createNode({}) as never;
	for (const change of changes) {
		const keys = factKeys(change.path);
		if (keys === undefined)
			return { ok: false, message: `${change.path} is not a business fact` };
		if (change.value === null) {
			if (document.hasIn(keys)) document.deleteIn(keys);
			continue;
		}
		try {
			document.setIn(keys, document.createNode(change.value));
		} catch {
			return { ok: false, message: `${change.path} cannot be set there` };
		}
	}
	const text = document.toString();
	try {
		return { ok: true, text, config: parseBusinessConfig(parse(text) ?? {}) };
	} catch (error) {
		return {
			ok: false,
			message: error instanceof ConfigError ? error.message : "not valid",
		};
	}
}

const real = (path: string): string => {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
};
export const isClientFile = (path: string): boolean =>
	real(path) === real(DEFAULT_BUSINESS_CONFIG_PATH);

function writeWhole(path: string, text: string): void {
	const fd = openSync(path, "wx", 0o600);
	try {
		writeSync(fd, text);
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

/** Takes the lock, or says the file is being written. A lock left by a crash goes stale. */
function locked<T>(path: string, work: () => T): T | undefined {
	const lock = `${path}.lock`;
	if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS)
		rmSync(lock, { force: true });
	let fd: number;
	try {
		fd = openSync(lock, "wx", 0o600);
	} catch {
		return undefined;
	}
	try {
		return work();
	} finally {
		closeSync(fd);
		rmSync(lock, { force: true });
	}
}

export function writeFacts(
	path: string,
	changes: readonly FactChange[],
	options: {
		/** The version the owner was shown; a file that moved on since is refused. */
		readonly base_sha256?: string;
		readonly now: Date;
		/** The owner named the client's own file in this very command. */
		readonly client_file?: boolean;
	},
): WriteResult {
	const no = (code: WriteError, message: string): WriteResult => ({
		ok: false,
		code,
		message,
	});
	if (!existsSync(path)) return no("missing", "There is no such file.");
	if (isClientFile(path) && options.client_file !== true)
		return no(
			"client_file",
			"That is the client's own file. Only pnpm onboard with --client-file writes it.",
		);
	const target = real(path);
	const done = locked(target, (): WriteResult => {
		let file: BusinessFile;
		try {
			file = readBusinessFile(target);
		} catch (error) {
			return no(
				"invalid",
				error instanceof ConfigError ? error.message : "not valid",
			);
		}
		if (
			options.base_sha256 !== undefined &&
			options.base_sha256 !== file.sha256
		)
			return no("changed", "The file changed since it was shown.");
		const preview = previewFacts(file, changes);
		if (!preview.ok) return no("invalid", preview.message);
		if (
			changes.every(
				(c) =>
					JSON.stringify(factAt(file.raw, c.path) ?? null) ===
					JSON.stringify(c.value),
			)
		)
			return { ok: true, sha256: file.sha256 };
		const folder = join(dirname(target), "versions");
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		const stamp = options.now.toISOString().replace(/[:.]/g, "-");
		const previous = join(
			folder,
			`${basename(target)}.${stamp}.${file.sha256.slice(0, 8)}`,
		);
		if (!existsSync(previous)) writeWhole(previous, file.text);
		const temporary = `${target}.${process.pid}.new`;
		rmSync(temporary, { force: true });
		writeWhole(temporary, preview.text);
		renameSync(temporary, target);
		return { ok: true, sha256: sha(preview.text), previous };
	});
	return done ?? no("busy", "The file is being written. Try again.");
}
