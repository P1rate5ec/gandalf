import { basename, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/*
 * Why a business configuration could not be loaded, and the one line a command prints for it
 * (wave 3 task 2a, review T2A-8). The line names the file and the failing settings by path. It
 * never carries a value from the file, the parser's words or zod's words: any of them can quote
 * what somebody typed. `message` keeps those words for a developer and is never printed by a
 * command.
 */

/**
 * `invalid`: the document was read and a setting is wrong (`paths` names each one).
 * `unreadable`: the file is missing or may not be read. `not_yaml`: the file is not YAML.
 */
export type ConfigErrorCode = "invalid" | "unreadable" | "not_yaml";

export interface ConfigErrorDetail {
	readonly code: ConfigErrorCode;
	/** The failing settings; each is made printable, and the list is sorted with no repeats. */
	readonly paths?: readonly (readonly PropertyKey[])[] | readonly string[];
	/** The path the configuration was read from; absent for a document that came from no file. */
	readonly file?: string;
	/** `not_yaml` only: the line the parser stopped at. */
	readonly line?: number;
	readonly cause?: unknown;
}

const REPOSITORY_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PLAIN_KEY = /^[A-Za-z0-9_-]{1,40}$/;
/** What stands for a key that is not a plain name: it is somebody's text, never printed as typed. */
const UNPRINTABLE_KEY = "(key)";
const MAX_SEGMENTS = 12;

/** A setting's dotted path from its keys; a key that is not a plain name becomes `(key)`. */
export function printablePath(keys: readonly PropertyKey[]): string {
	if (keys.length === 0) return "(root)";
	return keys
		.slice(0, MAX_SEGMENTS)
		.map((key) => {
			if (typeof key === "number" && Number.isSafeInteger(key) && key >= 0)
				return String(key);
			return typeof key === "string" && PLAIN_KEY.test(key)
				? key
				: UNPRINTABLE_KEY;
		})
		.join(".");
}

/**
 * The file as a command names it: relative to the repository, or its bare name when it lies
 * outside (a full path can carry a person's name). Anything but printable ASCII becomes "?".
 */
function printableFile(path: string): string {
	const inside = relative(REPOSITORY_ROOT, resolve(path));
	const outside =
		inside === "" || inside.startsWith("..") || isAbsolute(inside);
	const shown = outside ? basename(path) : inside.split("\\").join("/");
	return shown.replace(/[^\x21-\x7e]/g, "?").slice(0, 120);
}

export class ConfigError extends Error {
	readonly code: ConfigErrorCode;
	/** The failing settings, printable, sorted, no repeats. Empty unless `code` is `invalid`. */
	readonly paths: readonly string[];
	/** The file, already printable (see `printableFile`); undefined when there was no file. */
	readonly file: string | undefined;
	readonly line: number | undefined;

	constructor(message: string, detail: ConfigErrorDetail) {
		super(message, { cause: detail.cause });
		this.name = "ConfigError";
		this.code = detail.code;
		const paths = (detail.paths ?? []).map((path) =>
			printablePath(typeof path === "string" ? path.split(".") : path),
		);
		this.paths = Object.freeze([...new Set(paths)].sort());
		this.file =
			detail.file === undefined ? undefined : printableFile(detail.file);
		this.line =
			Number.isSafeInteger(detail.line) && (detail.line ?? 0) > 0
				? detail.line
				: undefined;
	}
}

/** How many paths the line names before "and N more". */
export const MAX_CONFIG_PATHS = 10;

const DID_NOT_START = "so the command did not start";

/**
 * The one line for a configuration that could not be loaded, without a line break and without
 * the command's name (the caller writes `<command>: ` before it). Fixed words, the file, and
 * setting paths: nothing else.
 */
export function describeConfigError(error: ConfigError): string {
	const what =
		error.file === undefined
			? "the business configuration"
			: `the business configuration file ${error.file}`;
	switch (error.code) {
		case "unreadable":
			return `${what} cannot be read, ${DID_NOT_START}. Check that the file exists and that this user may read it.`;
		case "not_yaml": {
			const where = error.line === undefined ? "" : ` (line ${error.line})`;
			return `${what} is not valid YAML${where}, ${DID_NOT_START}. Correct its syntax.`;
		}
		case "invalid": {
			const named = error.paths.slice(0, MAX_CONFIG_PATHS);
			const more = error.paths.length - named.length;
			const tail = more > 0 ? ` and ${more} more` : "";
			return `${what} is not valid, ${DID_NOT_START}. Correct these settings in it: ${named.join(", ")}${tail}.`;
		}
	}
}
