import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import { runContactDelete } from "../../../src/cli/contact_delete.js";
import {
	auditEvents,
	calls,
	callTurns,
	contacts,
	leads,
	tasks,
} from "../../../src/db/schema.js";
import { expectPresent } from "../../support/narrow.js";
import { checksumAllTables } from "../http/support.js";
import {
	auditRows,
	createTestDeps,
	type TestDeps,
} from "../services/support.js";
import { capture } from "./support.js";

let deps: TestDeps;
let contactId: string;
beforeEach(async () => {
	deps = await createTestDeps();
	const [contact] = await deps.db
		.insert(contacts)
		.values({
			fullName: "Pat Private",
			phoneE164: "+15550100123",
			email: "pat@example.test",
		})
		.returning();
	contactId = contact?.id ?? "";
	const [call] = await deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "t",
			providerCallId: "x",
			fromE164: "+15550100123",
			contactId,
			startedAt: new Date("2030-01-07T15:00:00.000Z"),
		})
		.returning();
	await deps.db.insert(callTurns).values({
		callId: call?.id ?? "",
		seq: 1,
		role: "caller",
		kind: "speech",
		text: "my secret address is 12 Oak Lane",
	});
	await deps.db.insert(leads).values({
		contactId,
		callId: call?.id ?? null,
		kind: "general",
		details: "private details",
	});
	await deps.db
		.insert(tasks)
		.values({ kind: "callback", title: "Call Pat Private", contactId });
});
afterEach(async () => {
	await deps.close();
});

let spoolDir: string;
beforeEach(() => {
	spoolDir = mkdtempSync(join(tmpdir(), "cd-spool-"));
});
afterEach(() => {
	rmSync(spoolDir, { recursive: true, force: true });
});

const run = async (argv: string[]) => {
	const c = capture();
	const code = await runContactDelete(argv, { deps, spoolDir, ...c.io });
	return { code, ...c };
};

describe("pnpm contact:delete", () => {
	test("dry run is the default: prints counts only and changes nothing", async () => {
		const before = await checksumAllTables(deps);
		const r = await run(["--contact-id", contactId]);
		expect(r.code).toBe(0);
		const text = r.out.join("");
		expect(text).toMatch(/dry run/i);
		expect(text).toMatch(/turns\D+1/);
		expect(text).not.toContain("Pat Private");
		expect(text).not.toContain("12 Oak Lane");
		expect(await checksumAllTables(deps)).toEqual(before);
	});

	test("--confirm removes personal text and leaves a tombstone audit event", async () => {
		const r = await run(["--contact-id", contactId, "--confirm"]);
		expect(r.code).toBe(0);
		const [contact] = await deps.db
			.select()
			.from(contacts)
			.where(eq(contacts.id, contactId));
		expect(contact?.fullName).toBeNull();
		expect(expectPresent(contact).deletedAt).not.toBeNull();
		const turns = await deps.db.select().from(callTurns);
		expect(turns.map((t) => t.text)).toEqual(["[deleted]"]);
		const tombstones = await auditRows(deps.db, "contact_deleted");
		expect(tombstones).toHaveLength(1);
		expect(JSON.stringify(tombstones[0])).not.toContain("Pat");
		expect(
			JSON.stringify(await deps.db.select().from(auditEvents)),
		).not.toContain("Oak Lane");
	});

	test("dry-run counts equal the counts of the real deletion", async () => {
		const dry = (await run(["--contact-id", contactId])).out.join("");
		const real = (await run(["--contact-id", contactId, "--confirm"])).out.join(
			"",
		);
		const numbers = (s: string) => s.match(/\d+/g)?.join(",");
		const lines = (s: string) =>
			s
				.split("\n")
				.filter((l) => /^\s+\w+\s+\d+/.test(l))
				.join("\n");
		expect(numbers(lines(dry))).toBe(numbers(lines(real)));
		expect(lines(dry).length).toBeGreaterThan(0);
	});

	test("usage and failure exit codes", async () => {
		expect((await run([])).code).toBe(2);
		expect((await run(["--contact-id", contactId, "--bogus"])).code).toBe(2);
		expect((await run(["--contact-id", "not-a-uuid", "--confirm"])).code).toBe(
			1,
		);
		expect(
			(await run(["--contact-id", "00000000-0000-4000-8000-000000000000"]))
				.code,
		).toBe(1);
		await run(["--contact-id", contactId, "--confirm"]);
		const again = await run(["--contact-id", contactId, "--confirm"]);
		expect(again.code).toBe(1);
		expect(again.err.join("")).toMatch(/already/i);
	});

	test("warns with a count only when the spool holds un-replayed records", async () => {
		const quiet = await run(["--contact-id", contactId]);
		expect(quiet.out.join("")).not.toMatch(/spool/i);
		const spool = new FileLeadSpool(spoolDir);
		for (const n of [1, 2]) {
			await spool.append({
				spool_id: `00000000-0000-4000-8000-00000000000${n}`,
				recorded_at: "2030-01-07T15:00:00.000Z",
				call: {
					provider: "p",
					provider_call_id: `pc-${n}`,
					from_e164: "+15550100123",
					to_e164: null,
				},
				captured: { name: "Spooled Person" },
				turns: [],
				reason: "database_unavailable",
			});
		}
		for (const argv of [
			["--contact-id", contactId],
			["--contact-id", contactId, "--confirm"],
		]) {
			const r = await run(argv);
			expect(r.code).toBe(0);
			const text = r.out.join("");
			expect(text).toMatch(/2 un-replayed spool record/);
			expect(text).not.toContain("Spooled Person");
		}
	});
});
