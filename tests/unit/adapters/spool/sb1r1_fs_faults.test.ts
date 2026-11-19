// Sweep SB-1, fix round 1, driven through injected file system faults (vi.mock of
// node:fs/promises; every call passes through to the real one unless a fault is armed):
//
// - B6 (review SBR-6): a staged write that fails (ENOSPC while writing) leaves no staged file
//   behind.
// - The contested rounds (the reviewer's surviving mutations B6 and B10, finding SBR-9): a lock
//   that keeps vanishing and reappearing is tried three rounds plus one last time (four creates),
//   and then refused, never taken anyway, and no lock of this taker is on disk; a take that would
//   succeed on the second, third or last create does. The competition is real: a competitor's
//   lock file is written at `brain.lock` right before each of this taker's links (so the real
//   link() fails with EEXIST) and removed right before its next lstat (so the real lstat finds
//   nothing), for as many creates as the test says.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

const faults = vi.hoisted(() => ({
	/** The staged file's write fails with ENOSPC. */
	failStagedWrite: false,
	/** How many of this taker's links to `brain.lock` meet a competitor's lock (then none). */
	competed: 0,
	/** Links tried to `brain.lock`. */
	links: 0,
}));

vi.mock("node:fs/promises", async (original) => {
	const real = await original<typeof import("node:fs/promises")>();
	const COMPETITOR =
		'{"pid":1,"host":"competitor","token":"77777777-7777-4777-8777-777777777777"}';
	return {
		...real,
		open: (async (...args: Parameters<typeof real.open>) => {
			const handle = await real.open(...args);
			if (!faults.failStagedWrite || !String(args[0]).endsWith(".new"))
				return handle;
			return new Proxy(handle, {
				get(target, key, receiver) {
					if (key === "writeFile")
						return async () => {
							throw Object.assign(new Error("ENOSPC (injected)"), {
								code: "ENOSPC",
							});
						};
					const value = Reflect.get(target, key, receiver);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
		}) as typeof real.open,
		link: async (from: string, to: string) => {
			if (to.endsWith("brain.lock")) {
				faults.links++;
				if (faults.links <= faults.competed)
					await real.writeFile(to, COMPETITOR, { mode: 0o600 });
			}
			return real.link(from, to);
		},
		lstat: (async (...args: Parameters<typeof real.lstat>) => {
			const path = String(args[0]);
			if (path.endsWith("brain.lock") && faults.links <= faults.competed)
				await real.rm(path, { force: true });
			return real.lstat(...args);
		}) as typeof real.lstat,
	};
});

const { takeSpoolStartLock } = await import(
	"../../../../src/adapters/spool/start_lock.js"
);

let dir: string | undefined;
afterEach(() => {
	faults.failStagedWrite = false;
	faults.competed = 0;
	faults.links = 0;
	if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

function freshDir(): string {
	dir = mkdtempSync(join(tmpdir(), "sb1r1-faults-"));
	return dir;
}

describe("SB-1 r1 B6 a failed staged write leaves nothing behind", () => {
	test("SB-1 r1 B6 the staged file's write fails (ENOSPC): the take fails, and no staged file is left in the directory", async () => {
		const d = freshDir();
		faults.failStagedWrite = true;
		await expect(takeSpoolStartLock(d)).rejects.toMatchObject({
			code: "ENOSPC",
		});
		expect(readdirSync(d)).toEqual([]);
	});
});

describe("SB-1 r1 the contested rounds", () => {
	test("SB-1 r1 a lock that keeps vanishing and reappearing: four creates (three rounds and one last), then refused as unreadable, never taken; no lock of this taker on disk", async () => {
		const d = freshDir();
		faults.competed = Number.POSITIVE_INFINITY;
		const result = await takeSpoolStartLock(d);
		expect(result).toEqual({ status: "refused", reason: "unreadable" });
		expect(faults.links).toBe(4);
		expect(readdirSync(d)).toEqual([]);
	});

	test.each([1, 2, 3])(
		"SB-1 r1 a lock contended for %i create(s) and then free: taken on the next create, and the lock on disk is this taker's",
		async (competed) => {
			const d = freshDir();
			faults.competed = competed;
			const result = await takeSpoolStartLock(d);
			expect(result.status).toBe("held");
			expect(faults.links).toBe(competed + 1);
			const onDisk = JSON.parse(
				readFileSync(join(d, "brain.lock"), "utf8"),
			).token;
			expect(onDisk).toBe(result.status === "held" ? result.lock.token : "");
			if (result.status === "held") await result.lock.release();
			expect(readdirSync(d)).toEqual([]);
		},
	);
});
