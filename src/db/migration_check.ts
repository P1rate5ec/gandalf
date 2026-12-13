import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { type Database, MIGRATIONS_FOLDER } from "./client.js";

/*
 * Re-review R5 (2026-12-13): the column and enum gate (schema_check.ts) cannot see a migration
 * that changes only a constraint, such as 0020. This gate compares the migrations the code ships
 * (meta/_journal.json) with the ones the database records as applied (drizzle's own table,
 * `drizzle.__drizzle_migrations`, one row per migration keyed by the journal entry's time, which is
 * how drizzle itself decides what to apply). It is run by `pnpm phone:api`, which connects as the
 * owner role and may read that table. A table that cannot be read refuses: fail closed.
 */

export interface JournalMigration {
	readonly tag: string;
	readonly when: number;
}

/** The migrations the code ships, in journal order. Throws on a journal that is not one. */
export function journalMigrations(
	folder: string = MIGRATIONS_FOLDER,
): JournalMigration[] {
	const journal = JSON.parse(
		readFileSync(join(folder, "meta", "_journal.json"), "utf8"),
	) as { entries?: unknown };
	if (!Array.isArray(journal.entries))
		throw new Error("migration check: the journal has no entries");
	return journal.entries.map((entry: unknown) => {
		const e = entry as { tag?: unknown; when?: unknown };
		if (
			typeof e.tag !== "string" ||
			!/^[0-9]{4}_[a-z0-9_]+$/.test(e.tag) ||
			typeof e.when !== "number" ||
			!Number.isSafeInteger(e.when)
		)
			throw new Error("migration check: a journal entry is malformed");
		return { tag: e.tag, when: e.when };
	});
}

export type MissingMigrations =
	| { readonly ok: true; readonly missing: readonly string[] }
	| { readonly ok: false };

/** The tags of the shipped migrations the database has not recorded; `ok: false` when unreadable. */
export async function missingMigrations(
	db: Database,
	folder: string = MIGRATIONS_FOLDER,
): Promise<MissingMigrations> {
	const shipped = journalMigrations(folder);
	let applied: Set<number>;
	try {
		const result = await db.execute(
			sql`select created_at from drizzle.__drizzle_migrations`,
		);
		if (!Array.isArray(result.rows)) return { ok: false };
		applied = new Set(result.rows.map((row) => Number(row.created_at)));
	} catch {
		return { ok: false };
	}
	return {
		ok: true,
		missing: shipped.filter((m) => !applied.has(m.when)).map((m) => m.tag),
	};
}

const SHOWN = 5;

/** The start gate's plain lines: none when every shipped migration is applied. */
export async function migrationProblems(
	db: Database,
	folder: string = MIGRATIONS_FOLDER,
): Promise<string[]> {
	const found = await missingMigrations(db, folder);
	if (!found.ok)
		return [
			"the database's list of applied migrations could not be read; run pnpm db:migrate as the owner role, then start again",
		];
	if (found.missing.length === 0) return [];
	const more = found.missing.length - SHOWN;
	const names = `${found.missing.slice(0, SHOWN).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
	return [
		`the database has not had every migration (missing: ${names}); run pnpm db:migrate as the owner role, then start again`,
	];
}
