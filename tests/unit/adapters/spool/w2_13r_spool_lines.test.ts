// Rebuild of task 13c (D-024, D-053), OP-6 at the file: a line is a record only when it is whole.
// - OP-6a (R13B-7): after a crash mid-write the file ends in a torn line (no line break). The
//   next record the brain appends, urgent or not, must start on a line of its own and be read as
//   a record; the torn line stays, reported as corrupt (a person must look). Today the new record
//   is glued onto the torn line and both are one corrupt line.
// - OP-6b (13c review, fourth gap, R13C-5): a record line only partly visible when a rewrite reads
//   the file (the brain's write still landing) must never be split into two lines or lose its
//   rest: after the rewrite it is one whole, valid record. The rest of the line lands at the
//   rewrite's commit point (the rename that replaces or moves leads.jsonl, intercepted on
//   node:fs/promises). Today the visible part is written back as a line of its own and the rest
//   is discarded with the old file.
import { appendFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { rename } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FileLeadSpool } from "../../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../../src/adapters/spool/port.js";
import {
	linesOf,
	spoolDir,
} from "../../../integration/services/w2_13r_support.js";

vi.mock("node:fs/promises", async (importActual) => {
	const actual = await importActual<typeof FsPromises>();
	return { ...actual, rename: vi.fn(actual.rename) };
});

function record(n: number, text: string, extra: Partial<SpoolRecord> = {}) {
	const spool_id = `00000000-0000-4000-8000-0000000d00${String(n).padStart(2, "0")}`;
	const value: SpoolRecord = {
		spool_id,
		recorded_at: "2030-01-07T15:00:00.000Z",
		call: {
			provider: "testvoice",
			provider_call_id: `pc-lines-${n}`,
			from_e164: "+14165550123",
			to_e164: null,
		},
		captured: { name: "Zorbo Testcaller" },
		turns: [{ role: "caller", text }],
		reason: "database_unavailable",
		...extra,
	};
	return value;
}

let tmp: ReturnType<typeof spoolDir>;
beforeEach(() => {
	tmp = spoolDir("w2-13r-lines-");
});
afterEach(() => {
	vi.mocked(rename).mockReset();
	tmp.remove();
});

describe("OP-6: a line is a record only when it is whole", () => {
	test.each([
		["an urgent", true],
		["a non-urgent", false],
	] as const)(
		"OP-6a (R13B-7): %s record appended after a torn last line is read as a record; the torn line is kept and reported",
		async (_label, urgent) => {
			const torn = JSON.stringify(record(1, "the first attempt")).slice(0, 60);
			appendFileSync(tmp.file, torn);
			const brain = new FileLeadSpool(tmp.dir);
			const next = record(
				2,
				"there is smoke coming from the panel",
				urgent ? { urgent: true } : {},
			);
			await brain.append(next);
			const pending = await new FileLeadSpool(tmp.dir).readPending();
			expect(pending.records.map((r) => r.spool_id)).toEqual([next.spool_id]);
			expect(pending.records[0]?.urgent).toBe(urgent ? true : undefined);
			expect(pending.corrupt_lines).toHaveLength(1);
			expect(pending.corrupt_lines[0]?.line_number).toBe(1);
			// The torn bytes are kept verbatim for a person.
			expect(linesOf(tmp.file)[0]).toBe(torn);
		},
	);

	test("OP-6b (R13C-5): a line partly visible when the rewrite read the file is one whole record after it, never two lines", async () => {
		const writer = new FileLeadSpool(tmp.dir);
		const replayed = record(3, "an imported record");
		await writer.append(replayed);
		const landing = `${JSON.stringify(record(4, "the gas smell is getting stronger", { urgent: true }))}\n`;
		const cut = 70;
		appendFileSync(tmp.file, landing.slice(0, cut));
		const rewriter = new FileLeadSpool(tmp.dir);
		await rewriter.readPending();
		await rewriter.markReplayed([replayed.spool_id]);
		const actual = vi.mocked(rename).getMockImplementation();
		let landed = false;
		vi.mocked(rename).mockImplementation((async (
			from: unknown,
			to: unknown,
		) => {
			const touches = [from, to].some((p) => String(p).endsWith("leads.jsonl"));
			if (touches && !landed) {
				landed = true;
				appendFileSync(tmp.file, landing.slice(cut));
			}
			return (actual as (a: unknown, b: unknown) => Promise<void>)(from, to);
		}) as typeof rename);
		await rewriter.compact();
		// The path ran: the rest of the line landed at the rewrite's commit point.
		expect(landed).toBe(true);
		const pending = await new FileLeadSpool(tmp.dir).readPending();
		expect(pending.corrupt_lines).toEqual([]);
		expect(pending.records.map((r) => r.spool_id)).toEqual([
			record(4, "").spool_id,
		]);
		expect(pending.records[0]?.urgent).toBe(true);
		expect(linesOf(tmp.file)).toEqual([landing.trimEnd()]);
	});
});
