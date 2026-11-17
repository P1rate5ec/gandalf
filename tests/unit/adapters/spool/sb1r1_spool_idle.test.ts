// Sweep SB-1, fix round 1, B2 (review SBR-2), at the spool adapter: the brain releases its
// start-up lock only after this process's last spool write has landed. The adapter gives the
// release what it needs:
// - idle(): resolves once no write of this spool is queued or running, a write queued while it
//   waits included;
// - sealWrites(): when no write is queued or running, refuses every later write and says true;
//   while one is, it changes nothing and says false. After the seal no write of this spool
//   starts, so none can land after the lock is released.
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

describe("SB-1 r1 B2 the spool says when its last write has landed, and then takes no more", () => {
	test("SB-1 r1 B2 idle() waits for a write held in flight and for one queued meanwhile; sealWrites() refuses while they are pending", async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r1-idle-"));
		const spool = new FileLeadSpool(dir);
		const held = holdOpens();
		const first = spool.append(record());
		await held.reached;
		const idle = spool.idle();
		const second = spool.append(record());
		expect(spool.sealWrites(), "a write is pending").toBe(false);
		held.open();
		await idle;
		expect(linesIn(dir), "both writes landed before idle()").toHaveLength(2);
		await first;
		await second;
		expect(spool.sealWrites()).toBe(true);
	});

	test("SB-1 r1 B2 after sealWrites() every write is refused and nothing more is written", async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r1-idle-"));
		const spool = new FileLeadSpool(dir);
		await spool.append(record());
		await spool.idle();
		expect(spool.sealWrites()).toBe(true);
		await expect(spool.append(record())).rejects.toThrow();
		await expect(spool.markReplayed(["x"])).rejects.toThrow();
		expect(linesIn(dir)).toHaveLength(1);
	});

	test("SB-1 r1 B2 a spool with nothing written is idle at once and can be sealed", async () => {
		dir = mkdtempSync(join(tmpdir(), "sb1r1-idle-"));
		const spool = new FileLeadSpool(dir);
		await spool.idle();
		expect(spool.sealWrites()).toBe(true);
	});
});
