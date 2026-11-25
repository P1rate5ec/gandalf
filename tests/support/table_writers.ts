import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../../src/db/schema.js";

/*
 * The tables a process may write, read from its code: every `.insert(table)` and
 * `.update(table)` in the modules its entry point imports, and every `update <table> set` in SQL.
 * A module that is imported counts whole, so this can say too much and not too little.
 */

const NAMES = new Map<string, string>();
for (const [name, table] of Object.entries(schema))
	if ((table as unknown) instanceof PgTable)
		NAMES.set(name, getTableConfig(table as PgTable).name);
const TABLES = new Set(NAMES.values());

const IMPORT = /(?:from|import)\s*\(?"(\.[^"]+)\.js"/g;
const WRITE = /\.(?:insert|update)\(\s*(\w+)\s*[,)]/g;
const SQL_WRITE = /\b(?:update|insert into)\s+"?([a-z_]+)"?/gi;

export function writersOf(entry: string): Set<string> {
	const seen = new Set<string>();
	const waiting = [entry];
	const out = new Set<string>();
	for (let file = waiting.pop(); file !== undefined; file = waiting.pop()) {
		if (seen.has(file)) continue;
		seen.add(file);
		const source = readFileSync(file, "utf8").replace(
			/import type [^;]*;/g,
			"",
		);
		for (const [, path] of source.matchAll(IMPORT)) {
			const next = normalize(join(dirname(file), `${path}.ts`));
			if (existsSync(next)) waiting.push(next);
		}
		for (const [, name] of source.matchAll(WRITE)) {
			const table = NAMES.get(name ?? "");
			if (table !== undefined) out.add(table);
		}
		const code = source
			.replace(/\/\*[\s\S]*?\*\//g, "")
			.replace(/\/\/.*$/gm, "");
		for (const [, table] of code.matchAll(SQL_WRITE))
			if (table !== undefined && TABLES.has(table)) out.add(table);
	}
	return out;
}
