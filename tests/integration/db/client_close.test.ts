import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { isDatabaseUnavailable } from "../../../src/receptionist/dependency_error.js";
import {
	captureLogger,
	clientOf,
	FAST_LIMITS,
	openPg,
	rejection,
	unavailable,
} from "../../support/db_edge.js";
import {
	type FakePgServer,
	type FakeStartup,
	startFakePgServer,
} from "../../support/fake_pg_server.js";
import { until } from "../../support/until.js";

/**
 * Fix round 1 of the database edge (D-031):
 * - DR-3 `close()` destroys a socket whose peer ignores the goodbye, after a short grace
 *   that does not itself hold the process open;
 * - DR-5 a server that accepts and then closes during start-up is a typed connect failure;
 *   a connection stays usable and healthy well past the read deadline after a successful
 *   query (the deadline's timer is cleared).
 */

const CHILD = fileURLToPath(
	new URL("../../support/db_close_child.ts", import.meta.url),
);
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
/** Longer than the grace the client gives a peer, far shorter than "never". */
const EXIT_WITHIN_MS = 4_000;
const HANG_GUARD_MS = 15_000;

let fake: FakePgServer | undefined;
const handles: { close(): Promise<void> }[] = [];

afterEach(async () => {
	for (const h of handles.splice(0)) await h.close().catch(() => undefined);
	await fake?.close();
	fake = undefined;
});

/** Runs the child; returns how long it lived after printing `closed`, or null if killed. */
function runCloseChild(port: number): Promise<{
	afterClosedMs: number | null;
	code: number | null;
	stdout: string;
	stderr: string;
}> {
	return new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			["--import", "tsx", CHILD, String(port)],
			{ cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] },
		);
		let stdout = "";
		let stderr = "";
		let closedAt: number | undefined;
		let killed = false;
		const guard = setTimeout(() => {
			killed = true;
			child.kill("SIGKILL");
		}, HANG_GUARD_MS);
		child.stdout.on("data", (chunk) => {
			stdout += String(chunk);
			if (closedAt === undefined && stdout.includes("closed"))
				closedAt = performance.now();
		});
		child.stderr.on("data", (chunk) => {
			stderr += String(chunk);
		});
		child.on("error", reject);
		child.on("exit", (code) => {
			clearTimeout(guard);
			resolve({
				afterClosedMs:
					killed || closedAt === undefined
						? null
						: performance.now() - closedAt,
				code,
				stdout,
				stderr,
			});
		});
	});
}

describe("DR-3 close() never leaves a socket holding the process open", () => {
	test("DR-3 a peer that ignores Terminate and the FIN: the process still exits promptly", {
		timeout: 60_000,
	}, async () => {
		fake = await startFakePgServer({ ignoreTerminate: true });
		const result = await runCloseChild(fake.port);
		expect(result.stdout).toContain("closed");
		expect(result.afterClosedMs).not.toBeNull();
		expect(result.afterClosedMs ?? Infinity).toBeLessThan(EXIT_WITHIN_MS);
		expect(result.code).toBe(0);
	});

	test("DR-3 control: a peer that answers the goodbye lets the process exit at once (the grace holds nothing open)", {
		timeout: 60_000,
	}, async () => {
		fake = await startFakePgServer();
		const result = await runCloseChild(fake.port);
		expect(result.stdout).toContain("closed");
		expect(result.code).toBe(0);
		expect(result.afterClosedMs ?? Infinity).toBeLessThan(800);
	});
});

describe("DR-5 a server that accepts and closes during start-up", () => {
	for (const startup of [
		"close_on_accept",
		"reset_on_accept",
		"close_after_startup",
	] as const satisfies readonly FakeStartup[]) {
		test(`DR-5 ${startup}: a typed connect failure, within the connect timeout`, {
			timeout: 20_000,
		}, async () => {
			fake = await startFakePgServer({ startup });
			const log = captureLogger();
			const handle = await openPg(fake.url(), { logger: log.logger });
			handles.push(handle);
			const { error, ms } = await rejection(() =>
				handle.db.execute(sql`select 1`),
			);
			expect(unavailable(error)?.reason).toBe("connect_failed");
			expect(unavailable(error)?.code).toBe("08001");
			expect(isDatabaseUnavailable(error)).toBe(true);
			expect(ms).toBeLessThan(FAST_LIMITS.connectTimeoutMs + 1_000);
			expect(handle.health?.()).toEqual({
				ok: false,
				reason: "connect_failed",
			});
		});
	}
});

describe("DR-5 the read deadline's timer is cleared after a successful query", () => {
	test("DR-5 a connection idle for several read deadlines stays open, usable and healthy", {
		timeout: 20_000,
	}, async () => {
		fake = await startFakePgServer();
		const log = captureLogger();
		const handle = await openPg(fake.url(), { logger: log.logger });
		handles.push(handle);
		const pool = clientOf(handle) as {
			idleCount: number;
			connect(): Promise<{
				query(t: string): Promise<unknown>;
				release(): void;
			}>;
		};
		// One session stays checked out past the deadline, after a successful query...
		const session = await pool.connect();
		await session.query("select 'held'");
		// ...and one connection goes back to the pool idle after its query.
		await handle.db.execute(sql`select 1`);
		await until(() => pool.idleCount === 1);
		expect(fake.connections).toHaveLength(2);
		await new Promise((resolve) =>
			setTimeout(resolve, FAST_LIMITS.readDeadlineMs * 3),
		);
		expect(fake.connections.map((c) => c.closed)).toEqual([false, false]);
		expect(log.entries).toEqual([]);
		expect(handle.health?.()).toEqual({ ok: true });
		await session.query("select 'still held'");
		session.release();
		await handle.db.execute(sql`select 2`);
		// Both queries ran on the connections that were already open.
		expect(fake.connections).toHaveLength(2);
		expect(handle.health?.()).toEqual({ ok: true });
	});
});
