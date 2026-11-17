import { EnvError } from "../config/env.js";
import { describeFailure } from "../db/describe_failure.js";

/**
 * Runs a command's `main`. A bad environment prints one line per problem
 * (variable names only, never values) and exits 1 with no stack trace. Any
 * other error prints one line, `<name>: failed: <class> (<code or reason>)`,
 * and exits 1 (DR-1, D-031): never the error object, its message or a stack,
 * which can carry a caller's details, SQL parameters or a host.
 */
export async function runCli(
	name: string,
	main: () => Promise<void>,
	stderr: (text: string) => void = (text) => process.stderr.write(text),
): Promise<void> {
	try {
		await main();
	} catch (error) {
		if (error instanceof EnvError)
			for (const problem of error.problems) stderr(`${name}: ${problem}\n`);
		else stderr(`${name}: failed: ${describeFailure(error)}\n`);
		process.exitCode = 1;
	}
}
