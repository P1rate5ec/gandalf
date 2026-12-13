import { is, type SQL, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import {
	APPEND_ONLY_TABLES,
	noAccessTables,
	OWNER_ONLY_TABLES,
	RUNTIME_SEQUENCE_PRIVILEGES,
	RUNTIME_TABLE_PRIVILEGES,
} from "../../db/runtime_role.js";
import * as schema from "../../db/schema.js";
import type { Tx } from "../deps.js";
import type { RoleFacts } from "./checks_database.js";

/*
 * `pnpm preflight`, the role line: which of the runtime role's grants the session holds
 * (reviews DR2-3, DR2-15, DR2-16). Two sources and no third: WHAT is granted comes from the
 * grant statements' own lists (src/db/runtime_role.ts), and ON WHAT comes from the tables
 * src/db/schema.ts declares. The database's catalog is asked only about those names, passed
 * as bound parameters, so a table the code does not declare is neither judged nor named,
 * whoever owns it and whatever it is called.
 */

export interface DeclaredTable {
	readonly name: string;
	/** Columns whose values come from a sequence (identity or serial), by declared name. */
	readonly sequence_columns: readonly string[];
}

/** The tables of schema public the code declares, as the schema gate lists them (schema_check.ts). */
export function declaredTables(): DeclaredTable[] {
	const out: DeclaredTable[] = [];
	for (const table of Object.values(schema)) {
		if (!is(table, PgTable)) continue;
		const config = getTableConfig(table);
		if (config.schema !== undefined) continue;
		out.push({
			name: config.name,
			sequence_columns: config.columns
				.filter(
					(column) =>
						column.generatedIdentity !== undefined ||
						column.columnType.includes("Serial"),
				)
				.map((column) => column.name),
		});
	}
	return out;
}

const text = (value: string): SQL => sql`${sql.param(value)}::pg_catalog.text`;
const rows = (values: readonly SQL[]): SQL => sql.join([...values], sql`, `);

type Row = Record<string, unknown>;
const isText = (value: unknown): value is string => typeof value === "string";

/**
 * Table privileges: each of RUNTIME_TABLE_PRIVILEGES on every declared table that exists,
 * except UPDATE on the append-only tables (statement 4 takes it away; holding it is the
 * runtime-role checker's business) and every write on the owner-only tables (statement 8). A
 * declared table the database lacks gives no row: that is the schema line's business.
 */
async function tableGrants(
	tx: Tx,
	tables: readonly DeclaredTable[],
): Promise<Row[]> {
	if (tables.length === 0) return [];
	const answer = await tx.execute(
		sql`select t.name as table_name, p.privilege,
				pg_catalog.has_table_privilege(c.oid, p.privilege) as held
			from (values ${rows(tables.map((t) => sql`(${text(t.name)})`))}) as t(name)
			join pg_catalog.pg_class c
				on c.oid = pg_catalog.to_regclass('public.' || pg_catalog.quote_ident(t.name))
			cross join (values ${rows(RUNTIME_TABLE_PRIVILEGES.map((p) => sql`(${text(p)})`))}) as p(privilege)
			order by 1, 2`,
	);
	return answer.rows;
}

/**
 * Sequence privileges (DR2-16): each of RUNTIME_SEQUENCE_PRIVILEGES on the sequence behind
 * every declared identity or serial column that exists, found with pg_get_serial_sequence
 * (the schema uses `generated always as identity` on audit_events.id and
 * negotiation_events.id). Without USAGE an insert into such a table fails. Reported by the
 * declared table and column; the sequence's own name is never read out.
 */
async function sequenceGrants(
	tx: Tx,
	tables: readonly DeclaredTable[],
): Promise<Row[]> {
	const columns = tables.flatMap((t) =>
		t.sequence_columns.map((c) => sql`(${text(t.name)}, ${text(c)})`),
	);
	if (columns.length === 0) return [];
	const answer = await tx.execute(
		sql`select v.table_name, v.column_name, p.privilege,
				pg_catalog.has_sequence_privilege(
					pg_catalog.pg_get_serial_sequence('public.' || pg_catalog.quote_ident(v.table_name), v.column_name),
					p.privilege) as held
			from (values ${rows(columns)}) as v(table_name, column_name)
			join pg_catalog.pg_attribute a
				on a.attrelid = pg_catalog.to_regclass('public.' || pg_catalog.quote_ident(v.table_name))
				and a.attname = v.column_name and not a.attisdropped
			cross join (values ${rows(RUNTIME_SEQUENCE_PRIVILEGES.map((p) => sql`(${text(p)})`))}) as p(privilege)
			order by 1, 2, 3`,
	);
	return answer.rows;
}

/**
 * `grants_held` counts table privileges only (PUBLIC has USAGE on schema public, so a role with
 * no grant has that too). `grants_missing` lists `table.PRIVILEGE`, `table.column.PRIVILEGE`
 * for a sequence, and `schema public.USAGE`: names from the code only.
 */
export async function readGrants(
	tx: Tx,
): Promise<Pick<RoleFacts, "grants_held" | "grants_missing">> {
	const tables = declaredTables();
	const declared = new Set(tables.map((t) => t.name));
	const appendOnly: readonly string[] = APPEND_ONLY_TABLES;
	const noAccess = noAccessTables("public");
	let held = 0;
	const missing: string[] = [];
	for (const row of await tableGrants(tx, tables)) {
		const { table_name: table, privilege, held: has } = row;
		if (
			!isText(table) ||
			!declared.has(table) ||
			!isText(privilege) ||
			typeof has !== "boolean"
		)
			throw new Error("preflight: a privilege row has an unexpected shape");
		if (privilege === "UPDATE" && appendOnly.includes(table)) continue;
		// Statement 9: the phone tables are the owner role's alone, and the owner records (D-161) are
		// not the public role's; holding one is the checker's business.
		if (noAccess.includes(table)) continue;
		if (privilege !== "SELECT" && OWNER_ONLY_TABLES.includes(table)) continue;
		if (has) held++;
		else missing.push(`${table}.${privilege}`);
	}
	for (const row of await sequenceGrants(tx, tables)) {
		const {
			table_name: table,
			column_name: column,
			privilege,
			held: has,
		} = row;
		if (
			!isText(table) ||
			!declared.has(table) ||
			!isText(column) ||
			!isText(privilege)
		)
			throw new Error("preflight: a privilege row has an unexpected shape");
		// null: the column has no sequence behind it; an insert would not get its value either.
		if (has !== true) missing.push(`${table}.${column}.${privilege}`);
	}
	const usage = await tx.execute(
		sql`select pg_catalog.has_schema_privilege('public', 'USAGE') as held`,
	);
	const schemaUsage = usage.rows[0]?.held;
	if (usage.rows.length !== 1 || typeof schemaUsage !== "boolean")
		throw new Error("preflight: the schema privilege could not be read");
	if (!schemaUsage) missing.push("schema public.USAGE");
	return { grants_held: held, grants_missing: missing };
}
