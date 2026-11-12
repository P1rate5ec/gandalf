import { createDatabase, migrate } from "./client.js";

/** `pnpm db:migrate`: DATABASE_URL set => real Postgres, else on-disk PGlite under var/pglite. */
const connectionString = process.env.DATABASE_URL;
const handle = await createDatabase(
	connectionString
		? { connectionString }
		: { dataDir: process.env.PGLITE_DATA_DIR ?? "var/pglite" },
);
try {
	await migrate(handle.db);
	process.stdout.write(`migrations applied (${handle.driver})\n`);
} finally {
	await handle.close();
}
