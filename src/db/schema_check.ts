import { is, sql } from "drizzle-orm";
import { getTableConfig, isPgEnum, PgTable } from "drizzle-orm/pg-core";
import type { Database } from "./client.js";
import {
	NO_ACCESS_PREFIX,
	PUBLIC_NO_ACCESS_NAMES,
	PUBLIC_NO_ACCESS_PREFIXES,
} from "./runtime_role_check.js";
import * as schema from "./schema.js";

/*
 * Task 8 (review I-3): the check `openDatabase` runs when DATABASE_MIGRATE=off, so a
 * database whose schema is behind the code is refused before any command uses it.
 * Task 3b Part A: it compares enum labels too (migration 0004 changes labels only).
 */

/**
 * Every table and column of src/db/schema.ts that schema `public` lacks, read from
 * information_schema.columns. That view lists the columns of tables the session owns
 * or holds any privilege on; the runtime role holds SELECT on every table in public
 * (the grants), so it sees them all. A catalog it cannot read throws; one it sees
 * nothing in lists every column; a table declared outside `public` cannot be seen
 * here and counts as missing: all three refuse.
 *
 * The phone tables (NO_ACCESS_PREFIX, review M1 of 2026-12-13) are the exception: the runtime
 * and office roles hold no privilege there at all, so information_schema hides them. Their
 * columns are read from pg_catalog.pg_attribute instead, which every role may read; it names
 * the columns and never gives a row. The owner records the public role may not touch (review F-2,
 * D-161: PUBLIC_NO_ACCESS_NAMES and _PREFIXES) are read the same way, for the same reason.
 *
 * Then every enum label the code declares that the database lacks, as
 * `enum <type_name>.<label>`, after the columns (declaration order of schema.ts, then
 * label order). One-directional: a label the database has and the code lacks is not a
 * mismatch.
 */
export async function missingSchemaColumns(db: Database): Promise<string[]> {
	const prefixes = [NO_ACCESS_PREFIX, ...PUBLIC_NO_ACCESS_PREFIXES].map(
		(prefix) =>
			sql`pg_catalog.starts_with(c.relname::pg_catalog.text, ${prefix})`,
	);
	const names = PUBLIC_NO_ACCESS_NAMES.map(
		(name) => sql`${name}::pg_catalog.text`,
	);
	const result = await db.execute(
		sql`select table_name, column_name from information_schema.columns where table_schema = 'public'`,
	);
	const hidden = await db.execute(
		sql`select c.relname as table_name, a.attname as column_name
			from pg_catalog.pg_attribute a
			join pg_catalog.pg_class c on c.oid = a.attrelid
			join pg_catalog.pg_namespace n on n.oid = c.relnamespace
			where n.nspname = 'public' and c.relkind in ('r', 'p')
				and (${sql.join(prefixes, sql` or `)}
					or c.relname::pg_catalog.text in (${sql.join(names, sql`, `)}))
				and a.attnum > 0 and not a.attisdropped`,
	);
	const present = new Set(
		[...result.rows, ...hidden.rows].map(
			(r) => `${String(r.table_name)}.${String(r.column_name)}`,
		),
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
	return [...missing, ...(await missingEnumLabels(db))];
}

/**
 * Every enum label of src/db/schema.ts that schema `public` lacks, read from
 * pg_catalog.pg_enum (readable by every role). A read that throws propagates; a row
 * whose type name or label is not a string throws: both refuse, never an empty list. An
 * enum declared outside `public` cannot be seen here and its labels count as missing.
 */
async function missingEnumLabels(db: Database): Promise<string[]> {
	const result = await db.execute(
		sql`select t.typname as type_name, e.enumlabel as label
			from pg_catalog.pg_enum e
			join pg_catalog.pg_type t on t.oid = e.enumtypid
			join pg_catalog.pg_namespace n on n.oid = t.typnamespace
			where n.nspname = 'public'`,
	);
	if (!Array.isArray(result.rows)) {
		throw new Error("schema check: the enum labels could not be read");
	}
	// Keyed by type, then label: a dot inside a name cannot make two pairs collide.
	const present = new Map<string, Set<string>>();
	for (const row of result.rows) {
		const { type_name: type, label } = row as Record<string, unknown>;
		if (typeof type !== "string" || typeof label !== "string") {
			throw new Error(
				"schema check: an enum label row has an unexpected shape",
			);
		}
		const labels = present.get(type) ?? new Set<string>();
		labels.add(label);
		present.set(type, labels);
	}
	const missing: string[] = [];
	for (const value of Object.values(schema)) {
		if (!isPgEnum(value)) continue;
		const labels =
			value.schema === undefined ? present.get(value.enumName) : undefined;
		for (const label of value.enumValues) {
			if (!labels?.has(label)) missing.push(`enum ${value.enumName}.${label}`);
		}
	}
	return missing;
}
