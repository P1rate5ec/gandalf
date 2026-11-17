/**
 * CORE-9 / SEC-1 / D-031: the typed errors of the database client.
 *
 * Every message here is a fixed text plus a reason word. None carries a connection
 * string, a host, a password, SQL text or a query parameter (DB-11), and none keeps the
 * driver's error as `cause` (a driver message can name the host). The original code, when
 * it is a plain code (SQLSTATE or a socket code), is kept in `sourceCode`.
 */

/** Why a database call ended as an outage. */
export type DatabaseUnavailableReason =
	/** No connection (new or pooled) within the connect timeout. */
	| "connect_timeout"
	/** The connection attempt failed (refused, reset, the server is starting or full). */
	| "connect_failed"
	/** The server went silent mid-query: the client-side read deadline fired. */
	| "read_deadline"
	/** The server cancelled the statement (SQLSTATE 57014: statement timeout, or an operator). */
	| "statement_timeout"
	/** The statement waited for a lock longer than the lock timeout (SQLSTATE 55P03). */
	| "lock_timeout"
	/** The connection died under a query or a transaction. */
	| "connection_lost";

const CONNECT_REASONS: ReadonlySet<DatabaseUnavailableReason> = new Set([
	"connect_timeout",
	"connect_failed",
]);

/**
 * The database cannot serve this call. `code` is always a class-08 SQLSTATE, which the
 * receptionist's outage path (`isDatabaseUnavailable`) recognises: 08001 when no
 * connection could be had, 08006 when one failed under a call.
 */
export class DatabaseUnavailableError extends Error {
	readonly dependency = "database";
	readonly reason: DatabaseUnavailableReason;
	readonly code: "08001" | "08006";
	/** The driver's own code (for example 57014, 57P01, ECONNRESET), when it was a plain code. */
	readonly sourceCode: string | undefined;
	constructor(reason: DatabaseUnavailableReason, sourceCode?: string) {
		super(`database unavailable (${reason})`);
		this.name = "DatabaseUnavailableError";
		this.reason = reason;
		this.code = CONNECT_REASONS.has(reason) ? "08001" : "08006";
		this.sourceCode = printableCode(sourceCode);
	}
}

/**
 * The client was used after `close()`. A programming error, not an outage: its code is
 * outside every class the outage path recognises, so it never sends a caller to the
 * fallback and never hides the bug (DB-6).
 */
export class DatabaseClosedError extends Error {
	readonly code = "ERR_DATABASE_CLOSED";
	constructor() {
		super("the database client was used after it was closed");
		this.name = "DatabaseClosedError";
	}
}

/** A use of the client it does not support (a programming error, never an outage). */
export class DatabaseUsageError extends Error {
	readonly code = "ERR_DATABASE_USAGE";
	constructor(message: string) {
		super(message);
		this.name = "DatabaseUsageError";
	}
}

/** The database settings or connection string are unusable. Names the setting, never its value. */
export class DatabaseConfigError extends Error {
	readonly code = "ERR_DATABASE_CONFIG";
	constructor(message: string) {
		super(message);
		this.name = "DatabaseConfigError";
	}
}

const PRINTABLE_CODE = /^[A-Z0-9_]{1,32}$/;

/** A driver code is kept only when it is a plain code; anything else is dropped. */
export function printableCode(code: unknown): string | undefined {
	return typeof code === "string" && PRINTABLE_CODE.test(code)
		? code
		: undefined;
}

const PRINTABLE_CLASS = /^[A-Za-z0-9_]{1,64}$/;
/** A `name` that reads as a class name (node-postgres names its errors "error"). */
const CLASS_LIKE = /^[A-Z][A-Za-z0-9_]{0,63}$/;

/**
 * An error's class name, when it is a plain identifier; otherwise "Error". The `name` wins
 * when it reads as a specific class name; the generic "Error" and a lower-case name (the
 * driver's "error") give way to the constructor's name (DrizzleQueryError, DatabaseError).
 */
export function printableClass(error: unknown): string {
	const name = error instanceof Error ? error.name : undefined;
	if (typeof name === "string" && name !== "Error" && CLASS_LIKE.test(name))
		return name;
	const className = classNameOf(error);
	return typeof className === "string" && PRINTABLE_CLASS.test(className)
		? className
		: "Error";
}

/**
 * The name of a value's class, read only as `.constructor.name` behind a guard (the import
 * boundary check allows no other form): undefined for null and undefined, the wrapper's
 * name for a primitive (Number, String, ...), undefined for an object without a prototype
 * or whose chain has no class link, and undefined, never a throw, if reading it fails.
 */
function classNameOf(value: unknown): unknown {
	if (value === null || value === undefined) return undefined;
	const boxed: object = Object(value);
	if (Object.getPrototypeOf(boxed) === null) return undefined;
	try {
		return (boxed as Error).constructor.name;
	} catch {
		return undefined;
	}
}
