import { sql } from "drizzle-orm";
import { runCli } from "../../src/cli/run_cli.js";
import { createDatabase } from "../../src/db/client.js";

/**
 * Child process for tests/integration/cli/error_line.test.ts (DR-1 c): a command whose
 * `main` fails with an error carrying a planted value, run through `runCli` exactly as
 * every command is. The parent scans this process's stdout and stderr for the value.
 *
 *   database: a duplicate key on the embedded database (the value in the driver's detail,
 *     drizzle's message and its params).
 *   plain: an ordinary Error whose message and a field carry the value.
 */
const [scenario, planted = ""] = process.argv.slice(2);

await runCli("probe", async () => {
	if (scenario === "database") {
		const handle = await createDatabase({});
		try {
			await handle.db.execute(sql`create table c (phone text unique)`);
			await handle.db.execute(sql`insert into c values (${planted})`);
			await handle.db.execute(sql`insert into c values (${planted})`);
		} finally {
			await handle.close();
		}
		return;
	}
	if (scenario === "plain")
		throw Object.assign(new Error(`boom ${planted}`), { value: planted });
	throw new Error("unknown scenario");
});
