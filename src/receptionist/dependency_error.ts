/**
 * R-13: recognising "the database is unavailable" narrowly, so only that failure
 * switches a call to spool mode. Everything else (bugs, constraint violations)
 * keeps propagating.
 *
 * Recognised anywhere in the cause chain:
 * - SQLSTATE class 08 (connection exception), 57P01-57P03 (shutdown, cannot connect
 *   now), 53300 (too many connections);
 * - Node socket errors ECONNREFUSED, ECONNRESET, ETIMEDOUT, EPIPE, ENOTFOUND, EHOSTUNREACH;
 * - a DependencyUnavailableError.
 */

export class DependencyUnavailableError extends Error {
	readonly dependency: "database";
	readonly code: string;
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "DependencyUnavailableError";
		this.dependency = "database";
		this.code = "08006";
	}
}

const SOCKET_CODES = new Set([
	"ECONNREFUSED",
	"ECONNRESET",
	"ETIMEDOUT",
	"EPIPE",
	"ENOTFOUND",
	"EHOSTUNREACH",
]);
const UNAVAILABLE_STATES = new Set(["57P01", "57P02", "57P03", "53300"]);
const MAX_DEPTH = 8;

export function isDatabaseUnavailable(error: unknown): boolean {
	let current: unknown = error;
	for (let depth = 0; depth < MAX_DEPTH && current instanceof Error; depth++) {
		if (current instanceof DependencyUnavailableError) return true;
		const code = (current as { code?: unknown }).code;
		if (typeof code === "string") {
			if (SOCKET_CODES.has(code)) return true;
			if (/^08[0-9A-Z]{3}$/.test(code) || UNAVAILABLE_STATES.has(code))
				return true;
		}
		current = current.cause;
	}
	return false;
}
