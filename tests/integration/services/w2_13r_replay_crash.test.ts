// Rebuild of task 13c (D-024, D-053), OP-2: a record line leaves the spool only after a run has
// applied its content, and a crash between applying and removing neither loses nor doubles the
// content on the next run.
//
// The crash seams are the spool port's own steps after the import: a run dies (the step throws
// and the run rejects) when it marks the records replayed, or when it compacts. The next run is a
// fresh adapter on the same directory, as a new process would be. A record that a run could not
// apply (the database fails during its import) stays in the file, verbatim.
//
// OP-2a and OP-2b pass today for a single record (regression pins); OP-2c and OP-2d fail today:
// the second attempt's words are never applied (R13B-1), yet its line is removed.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type {
	SpoolCompaction,
	SpoolRecord,
} from "../../../src/adapters/spool/port.js";
import { tasks } from "../../../src/db/schema.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createFailingTestDatabase } from "../../support/failing_db.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import {
	callByProviderId,
	expectEachTurnOnce,
	importAudits,
	linesOf,
	NAME,
	PHONE,
	spoolDir,
	storedPairs,
} from "./w2_13r_support.js";

const ID = "00000000-0000-4000-8000-00000000c201";
const OTHER_ID = "00000000-0000-4000-8000-00000000c202";
const PROVIDER_CALL = "pc-crash-1";

function record(
	spool_id: string,
	provider_call_id: string,
	turns: SpoolRecord["turns"],
): SpoolRecord {
	return {
		spool_id,
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id,
			from_e164: PHONE,
			to_e164: null,
		},
		captured: { name: NAME, phone: PHONE },
		turns,
		reason: "database_unavailable",
	};
}

const GREETING = {
	role: "assistant" as const,
	text: "You're speaking with an automated assistant.",
};
const FIRST_WORDS = { role: "caller" as const, text: "my basement is wet" };
const LATER_WORDS = {
	role: "caller" as const,
	text: "the sump pump stopped this morning",
};
const FIRST = record(ID, PROVIDER_CALL, [GREETING, FIRST_WORDS]);
const LATER = record(ID, PROVIDER_CALL, [GREETING, FIRST_WORDS, LATER_WORDS]);

/** A crash after the import: the named port step throws once, so the run rejects there. */
class CrashingSpool extends FileLeadSpool {
	crashed = false;
	constructor(
		dir: string,
		private readonly at: "markReplayed" | "compact",
	) {
		super(dir);
	}
	override async markReplayed(ids: string[]): Promise<void> {
		if (this.at === "markReplayed" && !this.crashed) {
			this.crashed = true;
			throw new Error("process died after the import committed");
		}
		return super.markReplayed(ids);
	}
	override async compact(): Promise<SpoolCompaction> {
		if (this.at === "compact" && !this.crashed) {
			this.crashed = true;
			throw new Error("process died before compaction");
		}
		return super.compact();
	}
}

let deps: TestDeps;
let tmp: ReturnType<typeof spoolDir>;
beforeEach(async () => {
	deps = await createTestDeps({ locale: { default_country: "CA" } });
	tmp = spoolDir("w2-13r-crash-");
});
afterEach(async () => {
	await deps.close();
	tmp.remove();
});

async function expectAppliedOnce(records: readonly SpoolRecord[]) {
	const call = await callByProviderId(deps.db, PROVIDER_CALL);
	await expectEachTurnOnce(deps.db, call.id, records);
	expect(await importAudits(deps.db, ID)).toHaveLength(1);
	const callbacks = (await deps.db.select().from(tasks)).filter(
		(t) => t.callId === call.id && t.kind === "callback",
	);
	expect(callbacks).toHaveLength(1);
}

describe("OP-2: a crash between applying and removing", () => {
	test.each(["markReplayed", "compact"] as const)(
		"OP-2a (regression pin): a crash at %s after the import: the next run neither loses nor doubles, then removes the line",
		async (at) => {
			const writer = new FileLeadSpool(tmp.dir);
			await writer.append(FIRST);
			const crashing = new CrashingSpool(tmp.dir, at);
			await expect(replaySpool(crashing, deps)).rejects.toThrow(/process died/);
			// The path ran: the run died at that step, after the import.
			expect(crashing.crashed).toBe(true);
			expect(await importAudits(deps.db, ID)).toHaveLength(1);
			const next = await replaySpool(new FileLeadSpool(tmp.dir), deps);
			expect(next.failed).toEqual([]);
			await replaySpool(new FileLeadSpool(tmp.dir), deps);
			await expectAppliedOnce([FIRST]);
			expect(linesOf(tmp.file)).toEqual([]);
		},
	);

	test("OP-2b (regression pin): a record whose import fails (the database is down) stays in the file verbatim, and the next run applies it", async () => {
		const database = await createFailingTestDatabase();
		const failing: TestDeps = {
			...deps,
			db: database.db,
			close: () => database.close(),
		};
		try {
			const writer = new FileLeadSpool(tmp.dir);
			await writer.append(FIRST);
			const before = linesOf(tmp.file);
			database.goDown();
			const run1 = await replaySpool(new FileLeadSpool(tmp.dir), failing).catch(
				() => undefined,
			);
			expect(run1?.imported ?? 0).toBe(0);
			expect(linesOf(tmp.file)).toEqual(before);
			database.goUp();
			const run2 = await replaySpool(new FileLeadSpool(tmp.dir), failing);
			expect(run2.failed).toEqual([]);
			expect(run2.imported).toBe(1);
			expect(linesOf(tmp.file)).toEqual([]);
		} finally {
			database.goUp();
			await database.close();
		}
	});

	test.each(["markReplayed", "compact"] as const)(
		"OP-2c: the fuller attempt appended after the first was imported, then a crash at %s: its words are applied once and only then removed",
		async (at) => {
			const writer = new FileLeadSpool(tmp.dir);
			await writer.append(FIRST);
			expect(
				(await replaySpool(new FileLeadSpool(tmp.dir), deps)).imported,
			).toBe(1);
			await writer.append(LATER);
			const crashing = new CrashingSpool(tmp.dir, at);
			await replaySpool(crashing, deps).catch(() => undefined);
			// Whatever the crashed run did, the later words are either applied or still in the file.
			const call = await callByProviderId(deps.db, PROVIDER_CALL);
			const stillThere = linesOf(tmp.file).some((l) =>
				l.includes(LATER_WORDS.text),
			);
			const applied = (await storedPairs(deps.db, call.id)).includes(
				`caller: ${LATER_WORDS.text}`,
			);
			expect(stillThere || applied, "never lost between runs").toBe(true);
			await replaySpool(new FileLeadSpool(tmp.dir), deps);
			await replaySpool(new FileLeadSpool(tmp.dir), deps);
			await expectAppliedOnce([FIRST, LATER]);
			expect(linesOf(tmp.file)).toEqual([]);
		},
	);

	test("OP-2d: with another call in the same file, the fuller attempt appended after both were imported leaves the file only once its words are stored", async () => {
		const writer = new FileLeadSpool(tmp.dir);
		await writer.append(FIRST);
		await writer.append(record(OTHER_ID, "pc-crash-2", [FIRST_WORDS]));
		const run1 = await replaySpool(new FileLeadSpool(tmp.dir), deps);
		expect(run1.imported).toBe(2);
		await writer.append(LATER);
		const run2 = await replaySpool(new FileLeadSpool(tmp.dir), deps);
		expect(run2.failed).toEqual([]);
		// The later line may leave only with its words stored.
		const call = await callByProviderId(deps.db, PROVIDER_CALL);
		const applied = (await storedPairs(deps.db, call.id)).includes(
			`caller: ${LATER_WORDS.text}`,
		);
		const stillThere = linesOf(tmp.file).some((l) =>
			l.includes(LATER_WORDS.text),
		);
		expect(applied || stillThere, "the later line left unapplied").toBe(true);
		await replaySpool(new FileLeadSpool(tmp.dir), deps);
		await expectAppliedOnce([FIRST, LATER]);
	});
});
