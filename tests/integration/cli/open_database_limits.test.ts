import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import * as openModule from "../../../src/cli/open_database.js";
import { EnvError } from "../../../src/config/env.js";
import { captureLogger } from "../../support/db_edge.js";
import {
	type FakePgServer,
	startFakePgServer,
} from "../../support/fake_pg_server.js";

/**
 * Fix round 1 of the database edge (D-031):
 * - DR-4 `openDatabase` applies the limits of the environment it is given (not the
 *   process's) and logs through the logger it is given;
 * - DR-7 the offline batch commands (`retention:purge`, `seed`, `contact:delete`) run under
 *   the maintenance limits, the per-turn commands (`spool:replay`) under the per-turn ones.
 * A fake server records each connection's start-up parameters; the commands then stop at
 * the schema check (the fake server has no tables), which is not what is tested here.
 */

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const TEST = { timeout: 120_000 };

type Open = (
	env: Record<string, string | undefined>,
	options?: Record<string, unknown>,
) => Promise<{ close(): Promise<void> }>;
const openDatabase = openModule.openDatabase as unknown as Open;

let fake: FakePgServer | undefined;

afterEach(async () => {
	await fake?.close();
	fake = undefined;
});

const LIMIT_ENV = {
	DATABASE_STATEMENT_TIMEOUT_MS: "2345",
	DATABASE_LOCK_TIMEOUT_MS: "765",
	DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: "4321",
	DATABASE_READ_DEADLINE_MS: "3456",
	DATABASE_MAINTENANCE_TIMEOUT_MS: "98765",
	DATABASE_MIGRATE: "off",
};

async function settle(work: Promise<{ close(): Promise<void> }>) {
	try {
		const handle = await work;
		await handle.close();
		return undefined;
	} catch (error) {
		return error;
	}
}

describe("DR-4 openDatabase applies the given environment's limits and logger", () => {
	test(
		"DR-4 a non-default limit in the passed environment reaches the server",
		TEST,
		async () => {
			fake = await startFakePgServer();
			await settle(openDatabase({ DATABASE_URL: fake.url(), ...LIMIT_ENV }));
			const params = fake.connections[0]?.params ?? {};
			expect(params.statement_timeout).toBe("2345");
			expect(params.lock_timeout).toBe("765");
			expect(params.idle_in_transaction_session_timeout).toBe("4321");
		},
	);

	test(
		"DR-4 a bad limit in the passed environment is refused before any connection",
		TEST,
		async () => {
			fake = await startFakePgServer();
			const error = await settle(
				openDatabase({
					DATABASE_URL: fake.url(),
					DATABASE_STATEMENT_TIMEOUT_MS: "1e3",
				}),
			);
			expect(error).toBeInstanceOf(EnvError);
			expect((error as EnvError).problems.join("\n")).toContain(
				"DATABASE_STATEMENT_TIMEOUT_MS",
			);
			expect((error as EnvError).problems.join("\n")).not.toContain("1e3");
			expect(fake.connections).toHaveLength(0);
		},
	);

	test(
		"DR-4 the client logs through the logger it is given",
		TEST,
		async () => {
			fake = await startFakePgServer({ startup: { fatal: "57P03" } });
			const log = captureLogger();
			await settle(
				openDatabase(
					{ DATABASE_URL: fake.url("Pw-Logger-Secret"), ...LIMIT_ENV },
					{ logger: log.logger },
				),
			);
			expect(
				log.entries.some((e) => e.fields.event === "database_connect_failed"),
			).toBe(true);
			expect(JSON.stringify(log.entries)).not.toContain("Pw-Logger-Secret");
		},
	);
});

describe("DR-7 the batch profile", () => {
	test(
		"DR-7 openDatabase with the batch profile runs every connection under the maintenance limit",
		TEST,
		async () => {
			fake = await startFakePgServer();
			await settle(
				openDatabase(
					{ DATABASE_URL: fake.url(), ...LIMIT_ENV },
					{ profile: "batch" },
				),
			);
			const params = fake.connections[0]?.params ?? {};
			expect(params.statement_timeout).toBe("98765");
			expect(params.lock_timeout).toBe("765");
		},
	);

	function runCommand(script: string, env: Record<string, string>) {
		return new Promise<{ code: number | null; out: string }>(
			(resolve, reject) => {
				const child = spawn(process.execPath, ["--import", "tsx", script], {
					cwd: ROOT,
					env: {
						PATH: process.env.PATH ?? "",
						HOME: process.env.HOME ?? "",
						...env,
					},
					stdio: ["ignore", "pipe", "pipe"],
				});
				let out = "";
				const guard = setTimeout(() => child.kill("SIGKILL"), 100_000);
				child.stdout.on("data", (c) => {
					out += String(c);
				});
				child.stderr.on("data", (c) => {
					out += String(c);
				});
				child.on("error", reject);
				child.on("exit", (code) => {
					clearTimeout(guard);
					resolve({ code, out });
				});
			},
		);
	}

	for (const [script, expected] of [
		["src/cli/retention_purge.ts", "98765"],
		["src/cli/seed.ts", "98765"],
		["src/cli/contact_delete.ts", "98765"],
		["src/cli/spool_replay.ts", "2345"],
	] as const) {
		test(
			`DR-7 ${script} connects with statement_timeout ${expected}`,
			TEST,
			async () => {
				fake = await startFakePgServer();
				const result = await runCommand(script, {
					DATABASE_URL: fake.url(),
					...LIMIT_ENV,
				});
				expect(fake.connections.length, result.out).toBeGreaterThan(0);
				for (const connection of fake.connections)
					expect(connection.params.statement_timeout).toBe(expected);
				expect(result.code).not.toBe(0);
			},
		);
	}
});
