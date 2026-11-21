import { ConfigError, describeConfigError } from "../config/config_error.js";
import { EnvError } from "../config/env.js";
import {
	describeFailure,
	failureFrames,
	isDependencyFailure,
} from "../db/describe_failure.js";

/** Flushes stdout and stderr, then ends the process (fix round 2, DR2-1; as run_pg_tests.ts does). */
export async function flushAndExit(code: number): Promise<never> {
	process.exitCode = code;
	await new Promise<void>((resolve) =>
		process.stdout.write("", () => process.stderr.write("", () => resolve())),
	);
	process.exit(code);
}

/**
 * Runs a command's `main`. A bad environment prints one line per problem
 * (variable names only, never values). A business configuration that cannot be
 * loaded prints one line (`describeConfigError`: the file and the failing
 * settings' paths, never a value). Any other error prints one line,
 * `<name>: failed: <class> (<code or reason>)` (DR-1, D-031): never the error
 * object, its message, SQL parameters or a host. A programming error (not a
 * database or typed dependency error) is followed by its stack frames, file
 * and line only. Either way the command then exits with code 1 at once: an
 * open database handle or timer must not keep a failed command alive (DR2-1).
 */
export async function runCli(
	name: string,
	main: () => Promise<void>,
	stderr: (text: string) => void = (text) => process.stderr.write(text),
	exit: (code: number) => Promise<void> = flushAndExit,
): Promise<void> {
	try {
		await main();
	} catch (error) {
		if (error instanceof EnvError)
			for (const problem of error.problems) stderr(`${name}: ${problem}\n`);
		else if (error instanceof ConfigError)
			stderr(`${name}: ${describeConfigError(error)}\n`);
		else {
			stderr(`${name}: failed: ${describeFailure(error)}\n`);
			if (!isDependencyFailure(error))
				for (const frame of failureFrames(error)) stderr(`${frame}\n`);
		}
		await exit(1);
	}
}
