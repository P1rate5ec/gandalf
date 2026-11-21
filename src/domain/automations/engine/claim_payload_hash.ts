import {
	type ClaimHasher,
	type ClaimSendPayload,
	claimSendPayloadSchema,
	type FailedEffect,
	type SkipEffect,
} from "./claim_contract.js";
import { field, isRecord, readList } from "./read.js";

/*
 * What is hashed and what is transmitted (spec E-27, contract C9). No crypto lives here:
 * the domain imports no Node built-in, so the hasher is handed in.
 *
 *   canonicalPayload   the exact text that is hashed: canonical JSON, keys sorted by code
 *                      unit at every depth, no white space.
 *   claimPayloadHash   hash(canonicalPayload(payload)), whatever the hasher answers.
 *   hashClaimPayload   the checked form the planner and the runner use: the payload is
 *                      read back from the very text that was hashed, so the object that
 *                      is transmitted cannot differ from it; the hasher is asked only
 *                      for a text of the send payload's shape (C9), and its answer is
 *                      taken only when it is 64 lower-case hex characters.
 *
 * Plain data only: text, finite numbers, booleans, null, lists and plain objects of
 * those. Anything else (a date, a function, an accessor, a number that is not finite, a
 * hole in a list) cannot be written down exactly and is refused, never approximated. An
 * object member that is undefined is left out, as JSON leaves it out.
 */

const MAX_DEPTH = 64;
const MAX_NODES = 100_000;
const HASH_SHAPE = /^[0-9a-f]{64}$/;

/** Thrown by canonicalPayload; the message is fixed and names nothing of the payload. */
class NotPlainData extends TypeError {
	constructor() {
		super("claim payload is not plain data");
	}
}

function write(
	value: unknown,
	budget: { nodes: number },
	depth: number,
): string {
	budget.nodes--;
	if (budget.nodes < 0 || depth > MAX_DEPTH) throw new NotPlainData();
	if (value === null) return "null";
	switch (typeof value) {
		case "string":
			return JSON.stringify(value);
		case "boolean":
			return value ? "true" : "false";
		case "number":
			if (!Number.isFinite(value)) throw new NotPlainData();
			return JSON.stringify(value);
		case "object":
			return writeObject(value, budget, depth);
		default:
			throw new NotPlainData();
	}
}

function writeObject(
	value: object,
	budget: { nodes: number },
	depth: number,
): string {
	const items = readList(value);
	if (items !== undefined)
		return `[${items.map((item) => write(item, budget, depth + 1)).join(",")}]`;
	if (!isRecord(value)) throw new NotPlainData();
	const parts: string[] = [];
	for (const key of Object.keys(value).sort()) {
		const item = field(value, key);
		if (item === undefined) continue;
		parts.push(`${JSON.stringify(key)}:${write(item, budget, depth + 1)}`);
	}
	return `{${parts.join(",")}}`;
}

/**
 * The canonical JSON text of a payload. Pure; the payload is not changed. Throws
 * NotPlainData when the payload is not plain data or cannot be read as data.
 */
export function canonicalPayload(payload: unknown): string {
	try {
		return write(payload, { nodes: MAX_NODES }, 0);
	} catch {
		throw new NotPlainData();
	}
}

/** The hasher's answer for the payload's canonical text; the hasher is called once. */
export function claimPayloadHash(payload: unknown, hash: ClaimHasher): string {
	return hash(canonicalPayload(payload));
}

/** Why a payload was not hashed: the skip invalid_input, or the fault hash_unavailable (C12). */
export type HashRefusal =
	| (SkipEffect & { reason: "invalid_input" })
	| (FailedEffect & { fault: "hash_unavailable" });

export type HashedPayload =
	| { ok: true; payload: ClaimSendPayload; payload_hash: string }
	| { ok: false; refusal: HashRefusal };

const NOT_A_PAYLOAD: HashedPayload = Object.freeze({
	ok: false,
	refusal: Object.freeze({ kind: "skip", reason: "invalid_input" }),
});
const NO_HASH: HashedPayload = Object.freeze({
	ok: false,
	refusal: Object.freeze({ kind: "failed", fault: "hash_unavailable" }),
});

/**
 * The payload as it is to be transmitted, and its hash. Never throws. The skip
 * `invalid_input`: the payload is not plain data of the contract's shape (the hasher is
 * then not called). The fault `hash_unavailable`: the hasher is no function, throws, or
 * answers anything but 64 lower-case hex characters. The hasher is called at most once,
 * on the canonical text only.
 */
export function hashClaimPayload(
	payload: unknown,
	hash: unknown,
): HashedPayload {
	let canonical: string;
	let parsed: ClaimSendPayload;
	try {
		canonical = canonicalPayload(payload);
		const read = claimSendPayloadSchema.safeParse(JSON.parse(canonical));
		if (!read.success) return NOT_A_PAYLOAD;
		parsed = read.data;
	} catch {
		return NOT_A_PAYLOAD;
	}
	if (typeof hash !== "function") return NO_HASH;
	let answer: unknown;
	try {
		answer = hash(canonical);
	} catch {
		return NO_HASH;
	}
	if (typeof answer !== "string" || !HASH_SHAPE.test(answer)) return NO_HASH;
	return { ok: true, payload: parsed, payload_hash: answer };
}
