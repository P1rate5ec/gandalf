import type { Database } from "../../src/db/client.js";
import { createMigratedMemoryDatabase } from "../../src/db/template.js";

export interface TestDatabase {
	readonly db: Database;
	close(): Promise<void>;
}

/**
 * A fresh, fully migrated, in-memory PGlite database.
 *
 * PGlite only: TEST_DATABASE_URL is deliberately not honoured, because the
 * migrations create extensions and cluster-wide enum types that cannot be
 * isolated per test file in a shared real Postgres without dropping the
 * whole database. Run the same migrations against real Postgres through
 * `pnpm db:migrate` with DATABASE_URL set.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
	const handle = await createMigratedMemoryDatabase();
	return { db: handle.db, close: () => handle.close() };
}
