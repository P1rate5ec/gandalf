import { EnvError } from "../config/env.js";

/**
 * Runs a command's `main`. A bad environment prints one line per problem
 * (variable names only, never values) and exits 1 with no stack trace; any
 * other error is not an operator mistake and still propagates.
 */
export async function runCli(
	name: string,
	main: () => Promise<void>,
	stderr: (text: string) => void = (text) => process.stderr.write(text),
): Promise<void> {
	try {
		await main();
	} catch (error) {
		if (!(error instanceof EnvError)) throw error;
		for (const problem of error.problems) stderr(`${name}: ${problem}\n`);
		process.exitCode = 1;
	}
}
