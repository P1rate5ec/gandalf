import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import {
	type Database,
	type DatabaseHandle,
	MIGRATIONS_FOLDER,
	migrate,
} from "./client.js";
import * as schema from "./schema.js";

export interface MigrationFile {
	readonly path: string;
	readonly content: string;
}

/**
 * Cache key for a migrated template: a SHA-256 over every migration file's
 * relative path and content, in path order. Any changed, added, removed or
 * renamed file yields a different key.
 */
export function hashMigrationFiles(files: readonly MigrationFile[]): string {
	const hash = createHash("sha256");
	for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
		hash.update(`${file.path}\0${file.content}\0`);
	}
	return hash.digest("hex");
}

function readMigrationFiles(folder: string, prefix = ""): MigrationFile[] {
	const files: MigrationFile[] = [];
	for (const entry of readdirSync(folder, { withFileTypes: true })) {
		const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
		if (entry.isDirectory()) {
			files.push(...readMigrationFiles(join(folder, entry.name), relative));
		} else {
			files.push({
				path: relative,
				content: readFileSync(join(folder, entry.name), "utf8"),
			});
		}
	}
	return files;
}

/** Per-process cache: migration hash -> migrated data-directory snapshot. */
const templateCache = new Map<string, Promise<Blob>>();

function openPglite(loadDataDir?: Blob): PGlite {
	return new PGlite({
		...(loadDataDir !== undefined ? { loadDataDir } : {}),
		extensions: { btree_gist },
	});
}

function asDatabase(client: PGlite): Database {
	// Same cast as createDatabase(): the query builder API is identical.
	return drizzlePglite(client, { schema }) as unknown as Database;
}

async function buildTemplate(): Promise<Blob> {
	const client = openPglite();
	try {
		await client.waitReady;
		await migrate(asDatabase(client));
		return await client.dumpDataDir("none");
	} finally {
		await client.close();
	}
}

/** The migrated data-directory snapshot for the current migration files (cached per process). */
function migratedTemplate(): Promise<Blob> {
	const key = hashMigrationFiles(readMigrationFiles(MIGRATIONS_FOLDER));
	let template = templateCache.get(key);
	if (template === undefined) {
		template = buildTemplate();
		templateCache.set(key, template);
		// A failed build must not poison later callers.
		template.catch(() => templateCache.delete(key));
	}
	return template;
}

/** An in-memory database whose whole content can be saved as a snapshot. */
export interface SnapshotDatabaseHandle extends DatabaseHandle {
	/** The data directory as an uncompressed tarball (PGlite `dumpDataDir`). */
	snapshot(): Promise<Uint8Array<ArrayBuffer>>;
}

/**
 * An in-memory PGlite database, either fresh and migrated (no argument) or loaded from a
 * snapshot taken earlier with `snapshot()`. Used by `pnpm ui:preview` to hand data from
 * its data step (which runs the simulator) to its render step (which renders the
 * inspection pages): two commands, so neither one's import closure holds the other's.
 */
export async function openSnapshotDatabase(
	from?: Uint8Array<ArrayBuffer>,
): Promise<SnapshotDatabaseHandle> {
	const client = openPglite(
		from === undefined ? await migratedTemplate() : new Blob([from]),
	);
	await client.waitReady;
	return {
		db: asDatabase(client),
		driver: "pglite",
		close: () => client.close(),
		snapshot: async () =>
			new Uint8Array(await (await client.dumpDataDir("none")).arrayBuffer()),
	};
}

/**
 * A fresh, fully migrated, in-memory PGlite database. The first call per
 * process (and per migration-file hash) migrates once and snapshots the data
 * directory; every call, including the first, then boots an independent
 * PGlite from that snapshot, which skips initdb and all migration SQL.
 */
export async function createMigratedMemoryDatabase(): Promise<DatabaseHandle> {
	const client = openPglite(await migratedTemplate());
	await client.waitReady;
	return {
		db: asDatabase(client),
		driver: "pglite",
		close: () => client.close(),
	};
}
