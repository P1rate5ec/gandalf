import { printableClass, printableCode } from "./errors.js";

/**
 * DR-1 (D-031): the one way a command prints a failure. The class, then the reason of a
 * typed outage or the first plain code in the cause chain, and nothing else: never the
 * message, a field, the SQL, a parameter or a stack, any of which can carry a caller's
 * details or a host. Used by `runCli` (every command), `db:migrate`, `sim`, `eval:live`
 * and the simulator's runner.
 *
 *   DrizzleQueryError (23505)
 *   DatabaseUnavailableError (connect_timeout)
 *   TypeError
 */

const REASON = /^[a-z_]{1,32}$/;
const MAX_DEPTH = 8;

export function describeFailure(error: unknown): string {
	if (error === null || error === undefined) return String(error);
	let reason: string | undefined;
	let code: string | undefined;
	let current: unknown = error;
	for (let depth = 0; depth < MAX_DEPTH && current instanceof Error; depth++) {
		const fields = current as { reason?: unknown; code?: unknown };
		if (
			reason === undefined &&
			current.name === "DatabaseUnavailableError" &&
			typeof fields.reason === "string" &&
			REASON.test(fields.reason)
		)
			reason = fields.reason;
		code ??= printableCode(fields.code);
		current = current.cause;
	}
	const detail = reason ?? code;
	const name = printableClass(error);
	return detail === undefined ? name : `${name} (${detail})`;
}

/**
 * Classes that mark a failure of the database or of a typed dependency. Such a failure is
 * printed as its one line; anything else is a programming error and also gets its frames.
 */
const DEPENDENCY_CLASSES: ReadonlySet<string> = new Set([
	"DatabaseUnavailableError",
	"DatabaseClosedError",
	"DatabaseUsageError",
	"DatabaseConfigError",
	"DatabaseError",
	"DrizzleQueryError",
	"DependencyUnavailableError",
]);
const SQLSTATE = /^[0-9A-Z]{5}$/;

/** True when the failure (anywhere in its cause chain) is a database or typed dependency error. */
export function isDependencyFailure(error: unknown): boolean {
	let current: unknown = error;
	for (let depth = 0; depth < MAX_DEPTH && current instanceof Error; depth++) {
		if (DEPENDENCY_CLASSES.has(printableClass(current))) return true;
		const code = (current as { code?: unknown }).code;
		if (typeof code === "string" && SQLSTATE.test(code)) return true;
		current = current.cause;
	}
	return false;
}

const MAX_FRAMES = 12;
const LOCATION = /([^\s()]+:\d+:\d+)\)?$/;

/**
 * Fix round 2: the stack frames of a programming error, each reduced to its location
 * (`    at /path/file.ts:12:34`). Never the message line, never a function name; frames with
 * no file and line (`at async Promise.all (index 0)`) are left out.
 */
export function failureFrames(error: unknown): string[] {
	if (!(error instanceof Error) || typeof error.stack !== "string") return [];
	const frames: string[] = [];
	for (const line of error.stack.split("\n")) {
		if (!/^\s+at /.test(line)) continue;
		const location = LOCATION.exec(line.trim())?.[1];
		if (location !== undefined) frames.push(`    at ${location}`);
		if (frames.length === MAX_FRAMES) break;
	}
	return frames;
}
