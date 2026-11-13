import { sql } from "drizzle-orm";
import type { Database } from "../../src/db/client.js";

/**
 * Dumps every row of every public table as JSON text and reports each needle
 * found, as "<table>: <needle>" (one entry per matching row and needle).
 * Tables named in `notScanned` are skipped.
 */
export async function leaksIn(
	db: Database,
	needles: readonly string[],
	notScanned: ReadonlySet<string> = new Set(),
): Promise<string[]> {
	const tables = (await db.execute(
		sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`,
	)) as unknown as { rows: { table_name: string }[] };
	const leaks: string[] = [];
	for (const { table_name } of tables.rows) {
		if (notScanned.has(table_name)) continue;
		const res = (await db.execute(
			sql.raw(`SELECT row_to_json(t)::text AS j FROM "${table_name}" t`),
		)) as unknown as { rows: { j: string }[] };
		for (const { j } of res.rows)
			for (const needle of needles)
				if (j.includes(needle)) leaks.push(`${table_name}: ${needle}`);
	}
	return leaks;
}
