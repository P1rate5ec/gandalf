import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runRetentionPurge } from "../../../src/cli/retention_purge.js";
import { calls, callTurns } from "../../../src/db/schema.js";
import { checksumAllTables } from "../http/support.js";
import { createTestDeps, START, type TestDeps } from "../services/support.js";
import { MemorySpool } from "./spool_memory.js";
import { capture } from "./support.js";

let deps: TestDeps;
let oldCallId: string;
let newCallId: string;
beforeEach(async () => {
	deps = await createTestDeps({ retention: { transcript_days: 30 } });
	const day = 86_400_000;
	const [oldCall] = await deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "t",
			providerCallId: "old",
			startedAt: new Date(START.getTime() - 40 * day),
		})
		.returning();
	const [newCall] = await deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "t",
			providerCallId: "new",
			startedAt: new Date(START.getTime() - 5 * day),
		})
		.returning();
	oldCallId = oldCall?.id ?? "";
	newCallId = newCall?.id ?? "";
	await deps.db.insert(callTurns).values([
		{
			callId: oldCallId,
			seq: 1,
			role: "caller",
			kind: "speech",
			text: "old secret one",
		},
		{
			callId: oldCallId,
			seq: 2,
			role: "caller",
			kind: "speech",
			text: "old secret two",
		},
		{
			callId: newCallId,
			seq: 1,
			role: "caller",
			kind: "speech",
			text: "recent words",
		},
	]);
});
afterEach(async () => {
	await deps.close();
});

const run = async (argv: string[]) => {
	const c = capture();
	// Task 8 Part A: --confirm refuses without a spool, so an empty one is configured.
	const code = await runRetentionPurge(argv, {
		deps,
		spool: new MemorySpool(),
		...c.io,
	});
	return { code, ...c };
};
const textsOf = async (id: string) =>
	(await deps.db.select().from(callTurns).where(eq(callTurns.callId, id))).map(
		(t) => t.text,
	);

describe("pnpm retention:purge", () => {
	test("dry run is the default: counts only, nothing changes", async () => {
		const before = await checksumAllTables(deps);
		const r = await run([]);
		expect(r.code).toBe(0);
		const text = r.out.join("");
		expect(text).toMatch(/dry run/i);
		expect(text).toMatch(/2 transcript turns/);
		expect(text).toMatch(/30 days/);
		expect(text).not.toContain("old secret");
		expect(await checksumAllTables(deps)).toEqual(before);
	});

	test("--confirm blanks only expired transcripts and a second run finds nothing", async () => {
		const r = await run(["--confirm"]);
		expect(r.code).toBe(0);
		expect(r.out.join("")).toMatch(/blanked 2 transcript turns/);
		expect(await textsOf(oldCallId)).toEqual(["[expired]", "[expired]"]);
		expect(await textsOf(newCallId)).toEqual(["recent words"]);
		const again = await run(["--confirm"]);
		expect(again.out.join("")).toMatch(/blanked 0 transcript turns/);
		const dry = await run([]);
		expect(dry.out.join("")).toMatch(/0 transcript turns/);
	});

	test("unknown flag exits 2 and changes nothing", async () => {
		const before = await checksumAllTables(deps);
		expect((await run(["--bogus"])).code).toBe(2);
		expect(await checksumAllTables(deps)).toEqual(before);
	});
});
