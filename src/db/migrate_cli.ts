import { isDirectRun, openDatabase } from "../cli/open_database.js";
import { runCli } from "../cli/run_cli.js";
import { EnvError } from "../config/env.js";
import type { DatabaseHandle } from "./client.js";

/**
 * `pnpm db:migrate`: DATABASE_URL set => real Postgres, else on-disk PGlite (shared rule
 * in cli/open_database.ts). Always migrates, whatever DATABASE_MIGRATE says: it runs as
 * the owner role. An invalid environment prints one line per problem (variable names,
 * never values), migrates nothing and returns 1. Returns the exit code.
 */
export async function runMigrateCli(
	env: Readonly<Record<string, string | undefined>>,
	io: { stdout(text: string): void; stderr?(text: string): void },
): Promise<number> {
	let handle: DatabaseHandle;
	try {
		handle = await openDatabase(env, { migrate: "always" });
	} catch (error) {
		if (!(error instanceof EnvError)) throw error;
		const stderr =
			io.stderr ?? ((text: string) => void process.stderr.write(text));
		for (const problem of error.problems) stderr(`db:migrate: ${problem}\n`);
		return 1;
	}
	try {
		io.stdout(`migrations applied (${handle.driver})\n`);
	} finally {
		await handle.close();
	}
	return 0;
}

if (isDirectRun(import.meta.url)) {
	await runCli("db:migrate", async () => {
		process.exitCode = await runMigrateCli(process.env, {
			stdout: (text) => process.stdout.write(text),
			stderr: (text) => process.stderr.write(text),
		});
	});
}
