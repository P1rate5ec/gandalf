import type { DatabaseUnavailableReason } from "./errors.js";
import { printableCode } from "./errors.js";

/**
 * CORE-9 / SEC-1, D-031: how the database client reads a failure, and how it cleans a
 * driver error before handing it out (DR-1).
 */

/**
 * Socket error codes that mean the connection is gone. The client never hands one out raw:
 * each becomes a typed DatabaseUnavailableError (08001 or 08006), which the receptionist's
 * outage path recognises. Wider than the receptionist's own list by EAI_AGAIN, ECONNABORTED,
 * EHOSTDOWN, ENETDOWN and ENETUNREACH (pinned by tests/integration/db/client_socket_codes.test.ts).
 */
export const CONNECTION_LOST_SOCKET_CODES: ReadonlySet<string> = new Set([
	"ECONNREFUSED",
	"ECONNRESET",
	"ETIMEDOUT",
	"EPIPE",
	"ENOTFOUND",
	"EHOSTUNREACH",
	"EHOSTDOWN",
	"ENETUNREACH",
	"ENETDOWN",
	"EAI_AGAIN",
	"ECONNABORTED",
]);

/** SQLSTATEs that mean the connection or the server is gone, not that the SQL was wrong. */
export function connectionState(code: string): boolean {
	return (
		/^08[0-9A-Z]{3}$/.test(code) ||
		code === "57P01" || // admin shutdown / terminated by an operator
		code === "57P02" || // crash shutdown
		code === "57P03" || // cannot connect now (starting up)
		code === "53300" || // too many connections
		code === "25P03" // idle-in-transaction timeout (DB-4): the session was ended
	);
}

/**
 * DR-6: SQLSTATEs of a statement the server ended by a bound while the connection stays
 * usable. They are outages for the live caller (the lead is kept) but say nothing about the
 * database being down, so they do not mark health down.
 */
export const STATEMENT_BOUND_STATES: ReadonlyMap<
	string,
	DatabaseUnavailableReason
> = new Map([
	["57014", "statement_timeout"],
	["55P03", "lock_timeout"],
]);

export const codeOf = (error: unknown): string | undefined =>
	printableCode((error as { code?: unknown } | null | undefined)?.code);

/** An ErrorResponse from the server (node-postgres's or PGlite's DatabaseError). */
export function isDriverError(
	error: unknown,
): error is Error & Record<string, unknown> {
	if (!(error instanceof Error)) return false;
	const fields = error as unknown as Record<string, unknown>;
	return typeof fields.code === "string" && typeof fields.severity === "string";
}

/** The fields a cleaned driver error keeps: none of them carries a value from a row or a parameter. */
const KEPT_IDENTIFIERS = ["constraint", "table", "column"] as const;
/**
 * DR2-2: what `constraint`, `table` and `column` may hold to be kept: an ordinary SQL
 * identifier (a letter or underscore, then letters, digits, underscores or dollar signs; at
 * most 63 characters, PostgreSQL's limit). Anything else is dropped: a server error raised by
 * hand can put a value there (`raise ... using constraint = 'c-' || x`). A value shaped like
 * an identifier would still pass; triggers must not put values in these fields.
 */
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;

function isIdentifier(value: unknown): value is string {
	return typeof value === "string" && IDENTIFIER.test(value);
}

/** A driver's own error class, named by the client that uses that driver. */
export type DriverErrorClass = abstract new (...args: never[]) => Error;

/**
 * DR-1 (a): a copy of a driver error, of the same class, that keeps `code`, `severity`,
 * `constraint`, `table` and `column` and has a fixed message. Everything that can carry a
 * value is dropped: the server's message (`invalid input syntax ... "<value>"`), `detail`
 * (`Key (phone)=(<value>)`), `hint`, `where`, `internalQuery`, positions, the source file,
 * and PGlite's own `query` and `params`. Idempotent.
 *
 * Boundary follow-up: the copy is made without calling, or reading, anything of the error's
 * own class. It is a native Error created by the Error built-in, given the prototype of one
 * of `driverClasses` (the driver's own classes, passed by the client) only when the error's
 * prototype is exactly that one; no code of the driver class runs. An error with any other
 * prototype, a subclass included, becomes a plain Error, so a prototype carrying getters
 * cannot ride along.
 */
export function cleanDriverError(
	error: Error,
	driverClasses: readonly DriverErrorClass[],
): Error {
	const fields = error as unknown as Record<string, unknown>;
	const code = printableCode(fields.code);
	const message =
		code === undefined ? "database error" : `database error ${code}`;
	const own = Object.getPrototypeOf(error);
	const driverClass = driverClasses.find((known) => known.prototype === own);
	const clean: Error =
		driverClass === undefined
			? new Error(message)
			: Reflect.construct(Error, [message], driverClass);
	const target = clean as unknown as Record<string | symbol, unknown>;
	for (const key of Reflect.ownKeys(clean))
		if (key !== "stack" && key !== "message") delete target[key];
	Object.defineProperty(clean, "name", {
		value: "DatabaseError",
		writable: true,
		configurable: true,
		enumerable: false,
	});
	const frames = (clean.stack ?? "")
		.split("\n")
		.filter((line) => /^\s+at /.test(line));
	clean.stack = [`DatabaseError: ${message}`, ...frames].join("\n");
	target.severity = printableCode(fields.severity);
	target.code = code;
	for (const name of KEPT_IDENTIFIERS) {
		const value = fields[name];
		if (isIdentifier(value)) target[name] = value;
	}
	return clean;
}

/** What replaces each parameter of a failed query (DR-1 b). */
export const REDACTED = "[redacted]";

/**
 * DR-1 (b): overwrites, in place, the parameter array of a query that failed. drizzle builds
 * its wrapper (DrizzleQueryError, whose message and `params` field show the parameters)
 * after the driver call rejects, from this same array, so it then holds no value. Only ever
 * called on failure; a caller that reuses its own array after a failed query sees the marker.
 */
export function redactValues(values: unknown): void {
	if (!Array.isArray(values)) return;
	for (let i = 0; i < values.length; i++) values[i] = REDACTED;
}
