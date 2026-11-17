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
