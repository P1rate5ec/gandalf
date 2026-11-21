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
/** What stands for a key that is somebody's text: it is never printed as typed. */
export const UNPRINTABLE_KEY = "(key)";
const MAX_SEGMENTS = 12;
/**
 * The only shape of an UNKNOWN key that is named (review T2A-11): a lower-case word, which is
 * how a mistyped setting is found. Digits, capitals and hyphens are refused: a phone number, an
 * access key or a name typed where a key belongs must not reach a terminal or a service journal.
 */
const UNKNOWN_KEY_NAME = /^[a-z][a-z_]{0,39}$/;

/** The part of a zod schema the walk below reads (zod 4: `def`, and `shape` on an object). */
interface SchemaNode {
	readonly def?: {
		readonly type?: string;
		readonly innerType?: SchemaNode;
		readonly element?: SchemaNode;
		readonly valueType?: SchemaNode;
	};
	readonly shape?: Readonly<Record<string, SchemaNode>>;
}

/**
 * The keys of a failing setting, each kept only when the schema itself has it at that place: a
 * key of an object's shape, or the index of a list. Every other key is somebody's text (the key
 * of a record such as a topic id; anything the walk does not recognise) and becomes `(key)`.
 * Fail closed: once the walk loses the schema, every later key is `(key)`.
 */
export function schemaPath(
	schema: unknown,
	keys: readonly PropertyKey[],
): PropertyKey[] {
	let node = schema as SchemaNode | undefined;
	return keys.map((key) => {
		while (node?.def?.innerType !== undefined) node = node.def.innerType;
		const shape = node?.shape;
		if (
			shape !== undefined &&
			typeof key === "string" &&
			Object.hasOwn(shape, key)
		) {
			node = shape[key];
			return key;
		}
		if (node?.def?.type === "array" && typeof key === "number") {
			node = node.def.element;
			return key;
		}
		node = node?.def?.type === "record" ? node.def.valueType : undefined;
		return UNPRINTABLE_KEY;
	});
}

/** An unknown key as it may be named: itself when it is a lower-case word, else `(key)`. */
export function unknownKey(key: string): string {
	return UNKNOWN_KEY_NAME.test(key) ? key : UNPRINTABLE_KEY;
}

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
