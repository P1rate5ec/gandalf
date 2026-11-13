import { spawn } from "node:child_process";
import { createDatabase, type DatabaseHandle } from "../db/client.js";
import { MIN_SERVER_VERSION_NUM } from "../db/runtime_role_check.js";
import { isDirectRun } from "./open_database.js";
import { runCli } from "./run_cli.js";

export const BLOCKED_EXIT = 3;
export { MIN_SERVER_VERSION_NUM };

const PROBE_TIMEOUT_MS = 5_000;
const CLOSE_WAIT_MS = 1_000;
/** Driver and network codes look like this (ECONNREFUSED, 28P01); anything else is not printed. */
const PRINTABLE_CODE = /^[A-Z0-9_]{1,32}$/;

type Io = { stdout(text: string): void; stderr(text: string): void };

/** Why a server is too old for the real-PostgreSQL proofs, or undefined when it is not. */
export function pgVersionProblem(
	server_version_num: number,
): string | undefined {
	if (!Number.isInteger(server_version_num) || server_version_num <= 0) {
		return "PostgreSQL 15 or later is required; the server version could not be read.";
	}
	if (server_version_num >= MIN_SERVER_VERSION_NUM) return undefined;
	return `PostgreSQL 15 or later is required; the server is ${Math.floor(server_version_num / 10000)}.`;
}

/**
 * `pnpm test:pg`: runs tests/postgres against the server at PG_TEST_ADMIN_URL.
 * Never prints the URL. Exit 3 = BLOCKED, otherwise vitest's exit code.
 */
export async function runPgTests(
	env: Readonly<Record<string, string | undefined>>,
	io: Io,
	spawnVitest?: () => Promise<number>,
): Promise<number> {
	const adminUrl = env.PG_TEST_ADMIN_URL;
	if (!adminUrl) {
		io.stdout(
			"test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given.\n",
		);
		return BLOCKED_EXIT;
	}
	const probe = await probeServerVersion(adminUrl);
	if (!probe.ok) {
		io.stdout(
			`test:pg BLOCKED: no PostgreSQL server reachable at PG_TEST_ADMIN_URL (${probe.reason}).\n`,
		);
		return BLOCKED_EXIT;
	}
	const problem = pgVersionProblem(probe.version);
	if (problem !== undefined) {
		io.stdout(`test:pg BLOCKED: ${problem}\n`);
		return BLOCKED_EXIT;
	}
	io.stdout(
		`test:pg: PostgreSQL ${Math.floor(probe.version / 10000)} reachable; running tests/postgres\n`,
	);
	return spawnVitest === undefined ? spawnPgVitest(env) : spawnVitest();
}

type Probe = { ok: true; version: number } | { ok: false; reason: string };

/**
 * One connection, one query, at most PROBE_TIMEOUT_MS. The driver error's message
 * names the host, so only its code (or "connection failed") leaves this function.
 * The connection goes through src/db/client.ts: the import-boundary check keeps
 * the `pg` package out of src/cli.
 */
async function probeServerVersion(adminUrl: string): Promise<Probe> {
	let handle: DatabaseHandle;
	try {
		handle = await createDatabase({ connectionString: adminUrl });
	} catch (error) {
		return { ok: false, reason: printableCode(error) };
	}
	// A real-PostgreSQL proof is never replaced by a PGlite run (fail closed).
	if (handle.driver !== "postgres") {
		await handle.close().catch(() => undefined);
		return { ok: false, reason: "connection failed" };
	}
	let timer: NodeJS.Timeout | undefined;
	const timedOut = new Promise<Probe>((resolve) => {
		timer = setTimeout(
			() => resolve({ ok: false, reason: "connection failed" }),
			PROBE_TIMEOUT_MS,
		);
	});
	const query = (async (): Promise<Probe> => {
		try {
			const result = await handle.db.execute(
				"select current_setting('server_version_num') as v",
			);
			return { ok: true, version: Number(result.rows[0]?.v) };
		} catch (error) {
			return { ok: false, reason: printableCode(error) };
		}
	})();
	try {
		return await Promise.race([query, timedOut]);
	} finally {
		clearTimeout(timer);
		// A connection attempt still pending after the timeout would hold close();
		// wait briefly, then let main end the process.
		await Promise.race([
			handle.close().catch(() => undefined),
			new Promise((resolve) => setTimeout(resolve, CLOSE_WAIT_MS).unref()),
		]);
	}
}

/** `code` on the error or its cause (drizzle wraps driver errors), only if it is a plain code. */
function printableCode(error: unknown): string {
	for (const candidate of [error, (error as { cause?: unknown })?.cause]) {
		const code = (candidate as { code?: unknown } | undefined)?.code;
		if (typeof code === "string" && PRINTABLE_CODE.test(code)) return code;
	}
	return "connection failed";
}

/** `pnpm exec vitest run --config vitest.pg.config.ts`, environment inherited. */
function spawnPgVitest(
	env: Readonly<Record<string, string | undefined>>,
): Promise<number> {
	return new Promise((resolve, reject) => {
		const child = spawn(
			"pnpm",
			["exec", "vitest", "run", "--config", "vitest.pg.config.ts"],
			{ stdio: "inherit", env: { ...env } },
		);
		child.on("error", reject);
		child.on("exit", (code) => resolve(code ?? 1));
	});
}

async function main(): Promise<void> {
	const code = await runPgTests(process.env, {
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	});
	// Exit explicitly: a timed-out connection attempt can keep the event loop alive.
	// Flush both streams first (pipes are asynchronous on macOS).
	process.exitCode = code;
	process.stdout.write("", () =>
		process.stderr.write("", () => process.exit(code)),
	);
}

if (isDirectRun(import.meta.url)) await runCli("test:pg", main);
