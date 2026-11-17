import { sql } from "drizzle-orm";
import { runCli } from "../../src/cli/run_cli.js";
import { createDatabase } from "../../src/db/client.js";

/**
 * Child process for tests/integration/cli/run_cli_exit.test.ts (DR2-1, fix round 2): a
 * command whose `main` fails while a database handle is still open (the shape of a server
 * whose `listen` throws). The handle's idle pooled connection would keep the process alive
 * for the pool's idle timeout (10 s) unless `runCli` exits.
 *
 *   plain: a programming error whose message carries the planted value.
 *   typeerror: a TypeError from the runtime itself.
 *   database: a failed query (the parent's fake server answers 23505).
 */
const [scenario, port, planted = ""] = process.argv.slice(2);

await runCli("linger", async () => {
	const handle = await createDatabase({
		connectionString: `postgres://fakeuser:pw@127.0.0.1:${port}/fakedb`,
		logger: { warn: () => undefined },
	});
	await handle.db.execute(sql`select 1`);
	if (scenario === "plain") throw new Error(`listen EADDRINUSE ${planted}`);
	if (scenario === "typeerror") {
		const missing = undefined as unknown as { x(): void };
		missing.x();
	}
	if (scenario === "database")
		await handle.db.execute(sql`select fail_me(${planted})`);
	throw new Error("unknown scenario");
});
