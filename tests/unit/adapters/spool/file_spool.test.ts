import { randomUUID } from "node:crypto";
import {
	appendFile,
	mkdtemp,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../../src/adapters/spool/port.js";

function record(overrides: Partial<SpoolRecord> = {}): SpoolRecord {
	return {
		spool_id: randomUUID(),
		recorded_at: "2026-11-12T10:00:00.000Z",
		call: {
			provider: "sim",
			provider_call_id: "pc-1",
			from_e164: "+15550100",
			to_e164: null,
		},
		captured: { name: "Sam", phone: "+15550100" },
		turns: [{ role: "caller", text: "hello" }],
		reason: "db_unavailable",
		...overrides,
	};
}

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "spool-"));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe("FileLeadSpool", () => {
	test("append then readPending round trips in order", async () => {
		const spool = new FileLeadSpool(dir);
		const a = record();
		const b = record({ captured: {} });
		await spool.append(a);
		await spool.append(b);
		const { records, corrupt_lines } = await spool.readPending();
		expect(records).toEqual([a, b]);
		expect(corrupt_lines).toEqual([]);
	});

	test("an empty or missing spool reads as empty", async () => {
		const { records, corrupt_lines } = await new FileLeadSpool(
			join(dir, "nested"),
		).readPending();
		expect(records).toEqual([]);
		expect(corrupt_lines).toEqual([]);
	});

	test("the spool file is created with mode 0600", async () => {
		const spool = new FileLeadSpool(dir);
		await spool.append(record());
		const info = await stat(join(dir, "leads.jsonl"));
		expect(info.mode & 0o777).toBe(0o600);
	});

	test("concurrent appends never interleave lines", async () => {
		const spool = new FileLeadSpool(dir);
		const longText = "x".repeat(20_000);
		const all = Array.from({ length: 40 }, () =>
			record({ turns: [{ role: "caller", text: longText }] }),
		);
		await Promise.all(all.map((r) => spool.append(r)));
		const text = await readFile(join(dir, "leads.jsonl"), "utf8");
		expect(text.split("\n").filter((l) => l !== "")).toHaveLength(40);
		const { records, corrupt_lines } = await spool.readPending();
		expect(corrupt_lines).toEqual([]);
		expect(new Set(records.map((r) => r.spool_id))).toEqual(
			new Set(all.map((r) => r.spool_id)),
		);
	});

	test("a corrupt line is reported with its line number and skipped", async () => {
		const spool = new FileLeadSpool(dir);
		const a = record();
		await spool.append(a);
		await appendFile(join(dir, "leads.jsonl"), "{not json\n");
		await appendFile(
			join(dir, "leads.jsonl"),
			`${JSON.stringify({ spool_id: "nope" })}\n`,
		);
		const c = record();
		await spool.append(c);
		const { records, corrupt_lines } = await spool.readPending();
		expect(records.map((r) => r.spool_id)).toEqual([a.spool_id, c.spool_id]);
		expect(corrupt_lines.map((l) => l.line_number)).toEqual([2, 3]);
		expect(corrupt_lines[0]?.reason).toBeTruthy();
	});

	test("markReplayed hides records, is idempotent, and survives a new instance", async () => {
		const spool = new FileLeadSpool(dir);
		const a = record();
		const b = record();
		await spool.append(a);
		await spool.append(b);
		await spool.markReplayed([a.spool_id]);
		await spool.markReplayed([a.spool_id]);
		const sidecar = JSON.parse(
			await readFile(join(dir, "replayed.json"), "utf8"),
		) as string[];
		expect(sidecar).toEqual([a.spool_id]);
		const fresh = new FileLeadSpool(dir);
		expect((await fresh.readPending()).records.map((r) => r.spool_id)).toEqual([
			b.spool_id,
		]);
		await fresh.markReplayed([b.spool_id]);
		expect((await fresh.readPending()).records).toEqual([]);
	});

	test("a corrupt sidecar is an error, not an empty replayed set", async () => {
		const spool = new FileLeadSpool(dir);
		await spool.append(record());
		await writeFile(join(dir, "replayed.json"), "garbage");
		await expect(spool.readPending()).rejects.toThrow(/replayed/);
	});

	describe("compact", () => {
		test("removes replayed records from disk in clear text, keeps pending ones, clears the sidecar", async () => {
			const spool = new FileLeadSpool(dir);
			const a = record({ captured: { name: "Alice Replayed" } });
			const b = record({ captured: { name: "Bob Pending" } });
			await spool.append(a);
			await spool.append(b);
			await spool.markReplayed([a.spool_id]);
			const result = await spool.compact();
			expect(result.removed).toBe(1);
			const text = await readFile(join(dir, "leads.jsonl"), "utf8");
			expect(text).not.toContain("Alice Replayed");
			expect(text).not.toContain(a.spool_id);
			expect(text).toContain("Bob Pending");
			const sidecar = JSON.parse(
				await readFile(join(dir, "replayed.json"), "utf8"),
			) as string[];
			expect(sidecar).not.toContain(a.spool_id);
			expect(
				(await spool.readPending()).records.map((r) => r.spool_id),
			).toEqual([b.spool_id]);
		});

		test("corrupt lines survive compaction and are still reported", async () => {
			const spool = new FileLeadSpool(dir);
			const a = record();
			await spool.append(a);
			await appendFile(join(dir, "leads.jsonl"), "{not json\n");
			await spool.markReplayed([a.spool_id]);
			await spool.compact();
			const text = await readFile(join(dir, "leads.jsonl"), "utf8");
			expect(text).toBe("{not json\n");
			const { corrupt_lines } = await spool.readPending();
			expect(corrupt_lines.map((l) => l.line_number)).toEqual([1]);
		});

		test("rewritten file has mode 0600, is a no-op when nothing was replayed, and new appends still land", async () => {
			const spool = new FileLeadSpool(dir);
			const a = record();
			const b = record();
			await spool.append(a);
			await spool.append(b);
			expect((await spool.compact()).removed).toBe(0);
			await spool.markReplayed([a.spool_id]);
			await spool.compact();
			expect((await stat(join(dir, "leads.jsonl"))).mode & 0o777).toBe(0o600);
			const c = record();
			await spool.append(c);
			expect(
				(await spool.readPending()).records.map((r) => r.spool_id),
			).toEqual([b.spool_id, c.spool_id]);
		});

		test("a missing spool compacts to nothing", async () => {
			const result = await new FileLeadSpool(join(dir, "none")).compact();
			expect(result.removed).toBe(0);
		});
	});
});
