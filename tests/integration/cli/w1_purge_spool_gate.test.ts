// Task 8 Part A (review I-1): `pnpm retention:purge --confirm` refuses while spool
// records are not imported. A returning customer whose only recent call sits in an
// unreplayed spool record must not be erased after 730 idle days. The refusal comes
// before any write; the dry run keeps its output and warns.
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { runRetentionPurge } from "../../../src/cli/retention_purge.js";
import { calls, callTurns, contacts, leads } from "../../../src/db/schema.js";
import { checksumAllTables } from "../http/support.js";
import { createTestDeps, START, type TestDeps } from "../services/support.js";
import { capture } from "./support.js";

const DAY = 86_400_000;
const NUMBER = "+14165550123";
const SPOOL_ID = "00000000-0000-4000-8000-000000000081";
const REFUSED_PENDING =
	"retention:purge: refused: 1 spool records have not been imported and 0 lines are unreadable. Run pnpm spool:replay first. Nothing was changed.\n";
const REFUSED_CORRUPT =
	"retention:purge: refused: 0 spool records have not been imported and 1 lines are unreadable. Run pnpm spool:replay first. Nothing was changed.\n";
const REFUSED_NO_SPOOL =
	"retention:purge: refused: no spool is configured (SPOOL_DIR), so calls waiting to be imported cannot be checked. Nothing was changed.\n";
const WARN_PENDING =
	"retention:purge: warning: --confirm would refuse: 1 spool records have not been imported and 0 lines are unreadable.\n";
const WARN_NO_SPOOL =
	"retention:purge: warning: --confirm would refuse: no spool is configured (SPOOL_DIR), so calls waiting to be imported cannot be checked.\n";

let deps: TestDeps;
let dir: string;
let spool: FileLeadSpool;
let contactId: string;

/** A spool record from the contact's number, 2 days old: their only recent call. */
function recentSpoolRecord(): SpoolRecord {
	return {
		spool_id: SPOOL_ID,
		recorded_at: new Date(START.getTime() - 2 * DAY).toISOString(),
		call: {
			provider: "sim",
			provider_call_id: "outage-1",
			from_e164: NUMBER,
			to_e164: null,
		},
		captured: { name: "Imogen Idleworth" },
		turns: [{ role: "caller", text: "I want the deck after all" }],
		reason: "database_unavailable",
	};
}

beforeEach(async () => {
	// record_days 730: the contact's last call, 800 days ago, makes them inactive.
	deps = await createTestDeps({
		retention: { transcript_days: 90, record_days: 730 },
	});
	const [contact] = await deps.db
		.insert(contacts)
		.values({
			fullName: "Imogen Idleworth",
			phoneE164: NUMBER,
			phoneOwnership: "caller_id",
			createdAt: new Date(START.getTime() - 800 * DAY),
			updatedAt: new Date(START.getTime() - 800 * DAY),
		})
		.returning();
	contactId = contact?.id as string;
	const [call] = await deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "t",
			providerCallId: "idle-1",
			fromE164: NUMBER,
			contactId,
			summary: "Imogen asked about a deck",
			startedAt: new Date(START.getTime() - 800 * DAY),
		})
		.returning();
	await deps.db.insert(callTurns).values({
		callId: call?.id as string,
		seq: 1,
		role: "caller",
		kind: "speech",
		text: "Imogen here about a deck",
	});
	await deps.db.insert(leads).values({
		contactId,
		callId: call?.id as string,
		kind: "construction",
		status: "lost",
		details: "Imogen wanted a deck",
		updatedAt: new Date(START.getTime() - 800 * DAY),
	});
	dir = await mkdtemp(join(tmpdir(), "spool-gate-"));
	spool = new FileLeadSpool(dir);
});
afterEach(async () => {
	await deps.close();
	await rm(dir, { recursive: true, force: true });
});

const run = async (argv: string[], withSpool = true) => {
	const c = capture();
	const code = await runRetentionPurge(
		argv,
		withSpool ? { deps, spool, ...c.io } : { deps, ...c.io },
	);
	return { code, out: c.out.join(""), err: c.err.join("") };
};

/** Every byte of the spool directory's two files ("" when a file does not exist). */
async function spoolBytes(): Promise<string[]> {
	const read = (name: string) =>
		readFile(join(dir, name), "utf8").catch(() => "");
	return [await read("leads.jsonl"), await read("replayed.json")];
}

async function contactDeletedAt(): Promise<Date | null | undefined> {
	return (
		await deps.db.select().from(contacts).where(eq(contacts.id, contactId))
	)[0]?.deletedAt;
}

describe("retention:purge --confirm refuses while spool records are not imported (Task 8 Part A)", () => {
	test("an unimported spool record from an idle contact's number: --confirm exits 1 and nothing changes", async () => {
		await spool.append(recentSpoolRecord());
		const tables = await checksumAllTables(deps);
		const bytes = await spoolBytes();
		const r = await run(["--confirm"]);
		expect(r.code).toBe(1);
		expect(r.err).toBe(REFUSED_PENDING);
		expect(await checksumAllTables(deps)).toEqual(tables);
		expect(await spoolBytes()).toEqual(bytes);
		expect(await contactDeletedAt()).toBeNull();
	});

	test("after the record is marked imported the same command exits 0 and proceeds", async () => {
		await spool.append(recentSpoolRecord());
		await spool.markReplayed([SPOOL_ID]);
		const dry = await run([]);
		expect(dry.code).toBe(0);
		expect(dry.err).not.toContain("would refuse");
		const r = await run(["--confirm"]);
		expect(r.code).toBe(0);
		expect(r.err).not.toContain("refused");
		expect(r.out).toMatch(/blanked \d+ transcript turns/);
		expect(r.out).toMatch(/records inactive since .*: contacts 1,/);
		expect(await contactDeletedAt()).not.toBeNull();
	});

	test("a corrupt spool line refuses", async () => {
		await appendFile(join(dir, "leads.jsonl"), "{ this is not a record\n");
		const tables = await checksumAllTables(deps);
		const bytes = await spoolBytes();
		const r = await run(["--confirm"]);
		expect(r.code).toBe(1);
		expect(r.err).toBe(REFUSED_CORRUPT);
		expect(await checksumAllTables(deps)).toEqual(tables);
		expect(await spoolBytes()).toEqual(bytes);
	});

	test("no spool configured refuses", async () => {
		const tables = await checksumAllTables(deps);
		const r = await run(["--confirm"], false);
		expect(r.code).toBe(1);
		expect(r.err).toBe(REFUSED_NO_SPOOL);
		expect(await checksumAllTables(deps)).toEqual(tables);
		expect(await contactDeletedAt()).toBeNull();
	});

	test("the dry run still exits 0, changes nothing and prints the warning", async () => {
		await spool.append(recentSpoolRecord());
		const tables = await checksumAllTables(deps);
		const bytes = await spoolBytes();
		const r = await run([]);
		expect(r.code).toBe(0);
		expect(r.out).toMatch(/dry run, nothing changed/);
		expect(r.out).toMatch(/would remove 1 contacts/);
		expect(r.err).toContain(WARN_PENDING);
		expect(await checksumAllTables(deps)).toEqual(tables);
		expect(await spoolBytes()).toEqual(bytes);

		const noSpool = await run([], false);
		expect(noSpool.code).toBe(0);
		expect(noSpool.err).toContain(WARN_NO_SPOOL);
		// Today's warning stays.
		expect(noSpool.err).toContain(
			"retention:purge: warning: no spool configured; spool files were not checked.",
		);
		expect(await checksumAllTables(deps)).toEqual(tables);
	});
});
