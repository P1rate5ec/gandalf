import { z } from "zod";
import { scrub } from "./agent_redact.js";

/**
 * SHA-256 values, the one place they are declared and the one exception to the card scrub
 * (invariant 6). A hash is 64 hex characters, and about one in 220 holds a run of digits the
 * redactor takes for a card number; scrubbed, it is no longer the hash, and what it names can
 * never be approved. So:
 *
 * - Arguments. A field is a hash only if the tool's schema uses SHA256_ARG itself (or
 *   SHA256_ARG.optional()). Only such a field, and only when its raw value is exactly 64 lower-case
 *   hex characters, skips the scrub (scrubArgs). Anything else is scrubbed and fails validation.
 *   A value that skipped it is only compared with the server's own hash (unconfirmedSha256, from
 *   the tool's `sha256.server`); until it matches, whatever is shown holds it scrubbed (shownArgs).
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

/** The fields a tool's argument schema declares as SHA-256 hashes. */
export function sha256ArgFields(args: z.ZodType): readonly string[] {
	if (!(args instanceof z.ZodObject)) return [];
	return Object.entries(args.shape as Record<string, z.ZodType>).flatMap(
		([key, field]) => {
			const inner = field instanceof z.ZodOptional ? field.unwrap() : field;
			return inner === SHA256_ARG ? [key] : [];
		},
	);
}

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
			isSha256(raw[field]) &&
			args[field] !== raw[field],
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

/** The first exempt field whose value is not the server's own hash; undefined: all are. */
export function unconfirmedSha256(
	args: unknown,
	exempt: readonly string[],
	server: Readonly<Record<string, string | undefined>>,
): string | undefined {
	if (!isPlainObject(args)) return exempt[0];
	return exempt.find(
		(field) => !isSha256(server[field]) || server[field] !== args[field],
	);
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

const OPEN = "";
const CLOSE = "";
const MARK = /([a-p]+)/g;
const letters = (n: number): string =>
	[...n.toString(16)]
		.map((d) => String.fromCharCode(97 + Number.parseInt(d, 16)))
		.join("");

/**
 * Scrubbed as ever, except a whole hash in `keep`: it is set aside before the scrub and put
 * back after, so the redactor never sees its digits and nothing next to it hides in it.
 * (A marker someone wrote can only bring back a hash in `keep`.)
 */
export function scrubKeeping<T>(value: T, keep: ReadonlySet<string>): T {
	if (keep.size === 0) return scrub(value);
	const aside: string[] = [];
	const masked = mapStrings(value, (text) =>
		text.replace(SHA256_IN_TEXT, (hash) =>
			keep.has(hash) ? `${OPEN}${letters(aside.push(hash) - 1)}${CLOSE}` : hash,
		),
	);
	return mapStrings(scrub(masked), (text) =>
		text.replace(MARK, (_mark, at: string) => {
			const index = Number.parseInt(
				[...at].map((c) => (c.charCodeAt(0) - 97).toString(16)).join(""),
				16,
			);
			return aside[index] ?? "";
		}),
	) as T;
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
