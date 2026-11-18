// Sweep SB-1, fix round 1, B2 (review SBR-2), at the spool adapter: the brain releases its
// start-up lock only after this process's last spool write has landed. The adapter gives the
// release what it needs:
// - idle(): resolves once no write of this spool is queued or running, a write queued while it
//   waits included;
// - writing() (fix round 2, C1, replacing round 1's sealWrites): true while a write is queued or
//   running, read at the release's one synchronous check. Nothing ever refuses a write: the
//   round-1 seal lost a lead's words at shutdown (SBC-1) and is removed.
//
// Ordering is by a gate on the spool file's open (vi.mock of node:fs/promises; every other call is
// the real one), never by time.
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SpoolRecord } from "../../../../src/adapters/spool/port.js";

const gate = vi.hoisted(() => ({
	armed: false,
	reached: undefined as (() => void) | undefined,
	wait: Promise.resolve(),
}));

vi.mock("node:fs/promises", async (original) => {
	const real = await original<typeof import("node:fs/promises")>();
	return {
		...real,
		open: (async (...args: Parameters<typeof real.open>) => {
			if (gate.armed && String(args[0]).endsWith("leads.jsonl")) {
				gate.reached?.();
				await gate.wait;
			}
			return real.open(...args);
		}) as typeof real.open,
	};
});

const { FileLeadSpool } = await import(
	"../../../../src/adapters/spool/file_spool.js"
);

function record(): SpoolRecord {
	return {
		spool_id: randomUUID(),
		recorded_at: "2026-11-17T10:00:00.000Z",
		call: {
			provider: "sim",
			provider_call_id: "pc-1",
			from_e164: null,
			to_e164: null,
		},
		captured: {},
		turns: [{ role: "caller", text: "hello" }],
		reason: "db_unavailable",
	};
}

function holdOpens(): { reached: Promise<void>; open: () => void } {
	let open: () => void = () => {};
	gate.wait = new Promise<void>((resolve) => {
		open = resolve;
	});
	const reached = new Promise<void>((resolve) => {
		gate.reached = resolve;
	});
	gate.armed = true;
	return {
		reached,
		open: () => {
			gate.armed = false;
			open();
		},
	};
}

let dir: string | undefined;
afterEach(() => {
	gate.armed = false;
	if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

const linesIn = (d: string) =>
	readFileSync(join(d, "leads.jsonl"), "utf8")
		.split("\n")
		.filter((l) => l !== "");

describe("SB-1 r1 B2 the spool says when its last write has landed; it never refuses a write (r2 C1)", () => {
	test("SB-1 r1 B2 idle() waits for a write held in flight and for one queued meanwhile; writing() says so while they are pending (r2 C1)", async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r1-idle-"));
		const spool = new FileLeadSpool(dir);
		const held = holdOpens();
		const first = spool.append(record());
		await held.reached;
		const idle = spool.idle();
		const second = spool.append(record());
		expect(spool.writing(), "a write is pending").toBe(true);
		held.open();
		await idle;
		expect(linesIn(dir), "both writes landed before idle()").toHaveLength(2);
		await first;
		await second;
		expect(spool.writing()).toBe(false);
	});

	test("SB-1 r2 C1 (supersedes r1's seal test) after idle() the spool still takes writes: a later write lands", async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r1-idle-"));
		const spool = new FileLeadSpool(dir);
		await spool.append(record());
		await spool.idle();
		expect(spool.writing()).toBe(false);
		expect("sealWrites" in spool, "no seal exists").toBe(false);
		await spool.append(record());
		expect(linesIn(dir)).toHaveLength(2);
	});

	test("SB-1 r1 B2 a spool with nothing written is idle at once and not writing (r2 C1)", async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r1-idle-"));
		const spool = new FileLeadSpool(dir);
		await spool.idle();
		expect(spool.writing()).toBe(false);
	});
});
