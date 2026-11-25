// What a database left at an earlier migration lacks, read from drizzle's own snapshots of the
// schema (src/db/migrations/meta): the latest one's columns and enum labels, less that
// migration's. Not read from src/db/schema.ts, which the check under test reads.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MIGRATIONS_FOLDER } from "../../src/db/client.js";

interface Snapshot {
	tables: Record<
		string,
		{ name: string; schema: string; columns: Record<string, { name: string }> }
	>;
	enums: Record<string, { name: string; schema: string; values: string[] }>;
}

const read = (file: string): unknown =>
	JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, "meta", file), "utf8"));

/** The names the schema gate uses: `table.column` and `enum <type>.<label>`. */
function namesAt(tag: string): Set<string> {
	const snapshot = read(`${tag.slice(0, 4)}_snapshot.json`) as Snapshot;
	const names = new Set<string>();
	for (const table of Object.values(snapshot.tables))
		for (const column of Object.values(table.columns))
			names.add(`${table.name}.${column.name}`);
	for (const type of Object.values(snapshot.enums))
		for (const label of type.values) names.add(`enum ${type.name}.${label}`);
	if (names.size === 0) throw new Error(`empty snapshot for ${tag}`);
	return names;
}

/** Every migration of the journal, in order. */
export function migrationTags(): string[] {
	const journal = read("_journal.json") as { entries: { tag: string }[] };
	return journal.entries.map((entry) => entry.tag);
}

/** Everything the code's latest migration has that a database left at `tag` lacks, sorted. */
export function addedSince(tag: string): string[] {
	const tags = migrationTags();
	if (!tags.includes(tag)) throw new Error(`no migration tagged ${tag}`);
	const before = namesAt(tag);
	const after = namesAt(tags[tags.length - 1] as string);
	return [...after].filter((name) => !before.has(name)).sort();
}
