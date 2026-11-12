import { openDatabase } from "../cli/open_database.js";

/** `pnpm db:migrate`: DATABASE_URL set => real Postgres, else on-disk PGlite (shared rule in cli/open_database.ts). */
const handle = await openDatabase(process.env);
try {
	process.stdout.write(`migrations applied (${handle.driver})\n`);
} finally {
	await handle.close();
}
