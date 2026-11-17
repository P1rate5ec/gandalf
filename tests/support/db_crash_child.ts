import { sql } from "drizzle-orm";
import { clientOf, openPg } from "./db_edge.js";
import { startFakePgServer } from "./fake_pg_server.js";
import { until } from "./until.js";

/**
 * Child process for tests/integration/db/client_crash.test.ts. Runs one scenario against a
 * fake server in this process and prints `survived` when the process is still alive at the
 * end. An uncaught error would kill it with a non-zero exit code instead.
 *
 *   idle: a pooled idle connection is dropped by the server.
 *   in_transaction: the backend is terminated while a transaction holds the connection.
 */
const scenario = process.argv[2];
const fake = await startFakePgServer();
const handle = await openPg(fake.url("Pw-Child-Secret"), {
	logger: { warn: () => undefined },
});
const pool = clientOf(handle) as { idleCount: number };

if (scenario === "idle") {
	await handle.db.execute(sql`select 1`);
	await until(() => pool.idleCount === 1);
	fake.connections[0]?.drop();
	await until(() => fake.connections[0]?.closed === true);
	await new Promise((resolve) => setTimeout(resolve, 200));
	await handle.db.execute(sql`select 2`);
} else if (scenario === "in_transaction") {
	await handle.db
		.transaction(async (tx) => {
			await tx.execute(sql`select 'first'`);
			fake.connections[0]?.fatal("57P01");
			await until(() => fake.connections[0]?.closed === true);
			await new Promise((resolve) => setTimeout(resolve, 200));
			await tx.execute(sql`select 'after'`);
		})
		.catch(() => undefined);
	await handle.db.execute(sql`select 3`);
} else {
	throw new Error("unknown scenario");
}
await handle.close();
await fake.close();
process.stdout.write("survived\n");
