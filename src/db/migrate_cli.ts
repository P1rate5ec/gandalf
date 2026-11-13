import { isDirectRun, openDatabase } from "../cli/open_database.js";
import { runCli } from "../cli/run_cli.js";

/**
 * `pnpm db:migrate`: DATABASE_URL set => real Postgres, else on-disk PGlite (shared rule
 * in cli/open_database.ts). Always migrates, whatever DATABASE_MIGRATE says: it runs as
 * the owner role. Returns the exit code.
 */
export async function runMigrateCli(
	env: Readonly<Record<string, string | undefined>>,
	io: { stdout(text: string): void },
): Promise<number> {
	const handle = await openDatabase(env, { migrate: "always" });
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
		});
	});
}
