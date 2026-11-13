import { is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import type { Database } from "./client.js";
import * as schema from "./schema.js";

/*
 * Task 8 (review I-3): the check `openDatabase` runs when DATABASE_MIGRATE=off, so a
 * database whose schema is behind the code is refused before any command uses it.
 */

/**
 * Every table and column of src/db/schema.ts that schema `public` lacks, read from
 * information_schema.columns. That view lists the columns of tables the session owns
 * or holds any privilege on; the runtime role holds SELECT on every table in public
 * (the grants), so it sees them all. A catalog it cannot read throws; one it sees
 * nothing in lists every column; a table declared outside `public` cannot be seen
 * here and counts as missing: all three refuse.
 */
export async function missingSchemaColumns(db: Database): Promise<string[]> {
	const result = await db.execute(
		sql`select table_name, column_name from information_schema.columns where table_schema = 'public'`,
	);
	const present = new Set(
		result.rows.map((r) => `${String(r.table_name)}.${String(r.column_name)}`),
	);
	const missing: string[] = [];
	for (const table of Object.values(schema)) {
		if (!is(table, PgTable)) continue;
		const config = getTableConfig(table);
		for (const column of config.columns) {
			const name = `${config.name}.${column.name}`;
			if (config.schema !== undefined || !present.has(name)) missing.push(name);
		}
	}
	return missing;
}
