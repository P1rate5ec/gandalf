// O-6 part 1: every text and JSON column is classified as personal (purged by age)
// or not personal (kept). A new column fails here until it is classified.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Database } from "../../../src/db/client.js";
import {
	NOT_PERSONAL_COLUMNS,
	PERSONAL_DATA_COLUMNS,
} from "../../../src/services/retention_coverage.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";

let handle: TestDatabase;
let db: Database;
beforeAll(async () => {
	handle = await createTestDatabase();
	db = handle.db;
});
afterAll(async () => {
	await handle?.close();
});

test("every text and JSON column is classified exactly once", async () => {
	const rows =
		await db.execute(sql`SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND data_type IN ('text', 'character varying', 'jsonb', 'json')`);
	const actual = rows.rows
		.map((r) => `${r.table_name}.${r.column_name}`)
		.sort();
	const classified = [...PERSONAL_DATA_COLUMNS, ...NOT_PERSONAL_COLUMNS].sort();
	expect(classified).toEqual(actual);
	expect(new Set(classified).size).toBe(classified.length);
});

test("the personal list is the table in the plan", () => {
	expect(PERSONAL_DATA_COLUMNS).toContain("pending_actions.payload_hash");
	expect(PERSONAL_DATA_COLUMNS).toContain("calls.from_e164");
	expect(PERSONAL_DATA_COLUMNS).toContain("lead_photos.file_name");
	// 88, plus the routines' instruction, read-back and run answer (D-156), the connections' five
	// (D-157), the owner's line into a live call (D-165), the quotes' five (D-166), Google reviews'
	// five (D-167), the owner's job notes (D-168) and a job's checklist lines (D-185),
	// and the numbers the owner blocked (D-188).
	expect(PERSONAL_DATA_COLUMNS).toHaveLength(110);
});
