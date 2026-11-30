import { z } from "zod";
import { digitNormalText, scrub, scrubText } from "./agent_redact.js";

/**
 * SHA-256 values, the one place they are declared and the one exception to the card scrub
 * (invariant 6). A hash is 64 hex characters, and about one in 220 holds a run of digits the
 * redactor takes for a card number; scrubbed, it is no longer the hash, and what it names can
 * never be approved. So:
 *
 * - Arguments. A field is a hash only if the tool's schema uses SHA256_ARG itself, or a list of
 *   it (z.array(SHA256_ARG)), either one optional or not. Only such a field, and only when its raw
 *   value is exactly 64 lower-case hex characters (a list: every element is), skips the scrub
 *   (scrubArgs). Anything else is scrubbed and fails validation. A value that skipped it is only
 *   compared with the server's own hash (unconfirmedSha256, from the tool's `sha256.server`; a
 *   list element by element); until it matches, whatever is shown holds it scrubbed (shownArgs).
 * - Results. A hash the server made comes through whole under one of SHA256_RESULT_KEYS
 *   (scrubResult). Every other string is scrubbed as before. No tool puts a model's unconfirmed
 *   value under those keys.
 * - Stored runs. A stored conversation keeps whole only the hashes the server handed the model in
 *   it (confirmedSha256In: the code-written head of each tool answer), wherever they appear,
 *   whole and alone; every other string is scrubbed as before (scrubKeeping, scrubStored).
 */

const SHA256_HEX = /^[0-9a-f]{64}$/;
/** A whole hash inside a text: 64 hex characters, with no hex character on either side. */
const SHA256_IN_TEXT = /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g;

export const isSha256 = (value: unknown): value is string =>
	typeof value === "string" && SHA256_HEX.test(value);

/** The schema of a SHA-256 argument. Use this instance; a copy of it is not a hash field. */
export const SHA256_ARG = z.string().regex(SHA256_HEX);

/** The keys under which a tool's result gives a server-made hash. */
export const SHA256_RESULT_KEYS: ReadonlySet<string> = new Set([
	"content_sha256",
	"payload_sha256",
	"sha256",
]);

/**
 * What a tool's `sha256.server` gives: for each hash field, the server's own hash now; for a
 * list field, the server's own hash of each element, in the same order (undefined: none).
 */
export type Sha256Server = Readonly<
	Record<string, string | readonly (string | undefined)[] | undefined>
>;

/** The fields a tool's argument schema declares as SHA-256 hashes, or lists of them. */
export function sha256ArgFields(args: z.ZodType): readonly string[] {
	if (!(args instanceof z.ZodObject)) return [];
	return Object.entries(args.shape as Record<string, z.ZodType>).flatMap(
		([key, field]) => {
			const inner = field instanceof z.ZodOptional ? field.unwrap() : field;
			const declared =
				inner === SHA256_ARG ||
				(inner instanceof z.ZodArray && inner.element === SHA256_ARG);
			return declared ? [key] : [];
		},
	);
}

/** A hash, or a non-empty list of nothing but hashes. */
const isSha256Value = (value: unknown): boolean =>
	isSha256(value) ||
	(Array.isArray(value) && value.length > 0 && value.every(isSha256));

/**
 * The arguments scrubbed, except a declared hash field whose raw value is a SHA-256 that the
 * scrub would alter: `exempt` names those, and each must be confirmed before it is shown.
 */
export function scrubArgs(
	raw: unknown,
	fields: readonly string[],
): { args: unknown; exempt: readonly string[] } {
	const args = scrub(raw);
	if (!isPlainObject(raw) || !isPlainObject(args)) return { args, exempt: [] };
	const exempt = fields.filter(
		(field) =>
			Object.hasOwn(raw, field) &&
			isSha256Value(raw[field]) &&
			JSON.stringify(args[field]) !== JSON.stringify(raw[field]),
	);
	const kept = Object.fromEntries(exempt.map((field) => [field, raw[field]]));
	return { args: { ...args, ...kept }, exempt };
}

/** The arguments as they may be shown before the server confirmed the exempt hashes. */
export function shownArgs(args: unknown, exempt: readonly string[]): unknown {
	if (exempt.length === 0 || !isPlainObject(args)) return args;
	return {
		...args,
		...Object.fromEntries(
			exempt.map((field) => [field, scrub(args[field])] as const),
		),
	};
}

/**
 * The first exempt field whose value is not the server's own hash (a list: any element that is
 * not the server's own at its place); undefined: all are.
 */
export function unconfirmedSha256(
	args: unknown,
	exempt: readonly string[],
	server: Sha256Server,
): string | undefined {
	if (!isPlainObject(args)) return exempt[0];
	return exempt.find((field) => {
		const stated = args[field];
		const own = server[field];
		if (!Array.isArray(stated)) return !isSha256(own) || own !== stated;
		return (
			!Array.isArray(own) ||
			own.length !== stated.length ||
			stated.some((hash, at) => !isSha256(own[at]) || own[at] !== hash)
		);
	});
}

/** A result scrubbed for the model, a server-made hash under SHA256_RESULT_KEYS kept whole. */
export function scrubResult<T>(result: T): T {
	return scrubKeeping(result, sha256UnderKeys(result));
}

/** The hashes the server handed the model in a conversation: under SHA256_RESULT_KEYS in the
 * code-written first line of each tool answer. */
export function confirmedSha256In(messages: unknown): Set<string> {
	const found = new Set<string>();
	if (!Array.isArray(messages)) return found;
	for (const message of messages) {
		if (!isPlainObject(message) || message.role !== "tool") continue;
		if (typeof message.content !== "string") continue;
		let head: unknown;
		try {
			head = JSON.parse(message.content.split("\n", 1)[0] ?? "");
		} catch {
			continue;
		}
		for (const hash of sha256UnderKeys(head)) found.add(hash);
	}
	return found;
}

/** A conversation scrubbed for storing: the hashes the server handed out in it stay whole. */
export function scrubStored<T>(messages: T): T {
	return scrubKeeping(messages, confirmedSha256In(messages));
}

/**
 * Scrubbed as ever, except a whole hash in `keep`. There is no placeholder: each string is cut
 * at its kept hashes, every piece between them is scrubbed on its own, and the pieces are joined
 * again with the hashes between them (64 hex characters keep two pieces apart). The joined text
 * is then cut and scrubbed the same way once more; a hash that is no longer whole then is
 * scrubbed with the rest. So nothing comes out next to anything it was not next to when it was
 * scrubbed, and no character anyone writes can bring back or join anything.
 */
export function scrubKeeping<T>(value: T, keep: ReadonlySet<string>): T {
	if (keep.size === 0) return scrub(value);
	return mapStrings(value, (text) =>
		scrubAround(scrubAround(text, keep), keep),
	) as T;
}

function scrubAround(text: string, keep: ReadonlySet<string>): string {
	// The scrub puts every piece in the digit normal form (D-137: it drops NUL, controls, marks
	// and invisible characters); put in it first, none of them can make a hash whole or join two
	// pieces after they were scrubbed apart.
	const plain = digitNormalText(text);
	const out: string[] = [];
	let cursor = 0;
	for (const match of plain.matchAll(SHA256_IN_TEXT)) {
		if (!keep.has(match[0])) continue;
		out.push(scrubText(plain.slice(cursor, match.index)), match[0]);
		cursor = match.index + match[0].length;
	}
	out.push(scrubText(plain.slice(cursor)));
	return out.join("");
}

/** Every hash under SHA256_RESULT_KEYS in a value that code wrote. */
export function sha256UnderKeys(
	value: unknown,
	depth = 0,
	found = new Set<string>(),
): Set<string> {
	if (depth > 32) return found;
	if (Array.isArray(value))
		for (const item of value) sha256UnderKeys(item, depth + 1, found);
	else if (isPlainObject(value))
		for (const [key, item] of Object.entries(value))
			if (SHA256_RESULT_KEYS.has(key) && isSha256(item)) found.add(item);
			else sha256UnderKeys(item, depth + 1, found);
	return found;
}

function mapStrings(
	value: unknown,
	map: (text: string) => string,
	depth = 0,
): unknown {
	if (depth > 32) return null;
	if (typeof value === "string") return map(value);
	if (Array.isArray(value))
		return value.map((item) => mapStrings(item, map, depth + 1));
	if (isPlainObject(value))
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				mapStrings(item, map, depth + 1),
			]),
		);
	return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
