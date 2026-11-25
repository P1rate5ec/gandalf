import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../../src/db/schema.js";

/*
 * The tables a process may write, read from its code: every `.insert(table)` and
 * `.update(table)` in the modules its entry point imports, and every `update <table> set` in SQL.
 * A module that is imported counts whole, so this can say too much and not too little. `without`
 * names modules that are not read; the test that leaves one out says why and who may reach it.
 */

const NAMES = new Map<string, string>();
for (const [name, table] of Object.entries(schema))
	if ((table as unknown) instanceof PgTable)
		NAMES.set(name, getTableConfig(table as PgTable).name);
const TABLES = new Set(NAMES.values());

const IMPORT = /(?:from|import)\s*\(?"(\.[^"]+)\.js"/g;
const WRITE = /\.(?:insert|update)\(\s*(\w+)\s*[,)]/g;
const SQL_WRITE = /\b(?:update|insert into)\s+"?([a-z_]+)"?/gi;

export function writersOf(
	entry: string,
	without: readonly string[] = [],
): Set<string> {
	return traced(entry, without).tables;
}

/** The modules an entry point imports, at any depth, that import `target` themselves. */
export function importersOf(entry: string, target: string): string[] {
	return [...traced(entry, []).imports]
		.filter(([, paths]) => paths.includes(target))
		.map(([file]) => file)
		.sort();
}

function traced(
	entry: string,
	without: readonly string[],
): { tables: Set<string>; imports: Map<string, string[]> } {
	const seen = new Set<string>(without);
	const imports = new Map<string, string[]>();
	const waiting = [entry];
	const out = new Set<string>();
	for (let file = waiting.pop(); file !== undefined; file = waiting.pop()) {
		if (seen.has(file)) continue;
		seen.add(file);
		const source = readFileSync(file, "utf8").replace(
			/import type [^;]*;/g,
			"",
		);
		const paths = [...source.matchAll(IMPORT)]
			.map(([, path]) => normalize(join(dirname(file), `${path}.ts`)))
			.filter((next) => existsSync(next));
		imports.set(file, paths);
		waiting.push(...paths);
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
	return { tables: out, imports };
}
