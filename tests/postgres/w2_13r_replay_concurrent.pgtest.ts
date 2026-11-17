import { afterAll, beforeAll, expect, test } from "vitest";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import { replaySpool } from "../../src/services/spool_replay.js";
import {
	concurrentRecords,
	expectImportedOnce,
	ListingSpool,
} from "../integration/services/w2_13r_support.js";
import { createScratchPg, pgServiceDeps, type ScratchPg } from "./support.js";

// Rebuild of task 13c (D-024, D-053), OP-7 (R13B-8) on a real PostgreSQL server: two replays
// running at once, each on its own server session, both handed the same records (two
// `pnpm spool:replay` processes that read the file before either marked it), never import a
// record twice: one import audit per record, each turn stored once, one callback task per call,
// and between them each record counted as imported once. PGlite's single connection cannot show
// this (D-020). Today the "already imported" check runs outside the import transaction. Run only
// through `pnpm test:pg`.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

let scratch: ScratchPg;

beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
});

afterAll(async () => {
	await scratch?.drop();
});

test("OP-7c (R13B-8, PostgreSQL): two sessions replaying the same records at once import each record once", async () => {
	const connA = scratch.connect("owner", 1);
	const connB = scratch.connect("owner", 1);
	try {
		const config = { locale: { default_country: "CA" } };
		const depsA = pgServiceDeps(connA.db, config);
		const depsB: ServiceDeps = {
			...pgServiceDeps(connB.db, config),
			ids: new SequentialIdGenerator(1_000_000),
		};
		const records = concurrentRecords();
		const [a, b] = await Promise.all([
			replaySpool(new ListingSpool(records), depsA),
			replaySpool(new ListingSpool(records), depsB),
		]);
		await expectImportedOnce(connA.db, records);
		expect(a.failed.length + b.failed.length).toBe(0);
		expect(a.imported + b.imported).toBe(records.length);
	} finally {
		await connA.close();
		await connB.close();
	}
});
