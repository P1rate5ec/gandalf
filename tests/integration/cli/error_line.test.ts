import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { runEvalLive } from "../../../src/cli/eval_live.js";
import { DatabaseUnavailableError } from "../../../src/db/errors.js";
import { loadFixture } from "../../../src/simulator/fixture_schema.js";
import { runFixture } from "../../../src/simulator/runner.js";
import {
	errorAction,
	type FakePgServer,
	startFakePgServer,
} from "../../support/fake_pg_server.js";

/**
 * DR-1 (c) (D-031): the sinks. Every command prints a failure as its class plus a code or
 * a reason, through one helper, never an error object or its message: `runCli` (every
 * command), `db:migrate`, `sim`, `eval:live` and the simulator's runner. Each test plants
 * a caller's phone number in the failure and scans everything the command printed.
 */

const PLANT = "+15550002222";
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const LEAK_CHILD = fileURLToPath(
	new URL("../../support/cli_leak_child.ts", import.meta.url),
);
const FIXTURE = join(ROOT, "tests/e2e/fixtures/abusive_caller.yaml");
const STACK_LINE = /^\s+at /m;
const TEST = { timeout: 120_000 };

let fake: FakePgServer | undefined;
const dirs: string[] = [];

afterEach(async () => {
	await fake?.close();
	fake = undefined;
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function scratchDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dbedge-cli-"));
	dirs.push(dir);
	return dir;
}

/** Spawns a script with an explicit environment; asynchronous, so a fake server here can answer. */
function run(
	args: string[],
	env: Record<string, string> = {},
): Promise<{ code: number | null; out: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, ["--import", "tsx", ...args], {
			cwd: ROOT,
			env: {
				PATH: process.env.PATH ?? "",
				HOME: process.env.HOME ?? "",
				...env,
			},
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		const guard = setTimeout(() => child.kill("SIGKILL"), 100_000);
		child.stdout.on("data", (chunk) => {
			stdout += String(chunk);
		});
		child.stderr.on("data", (chunk) => {
			stderr += String(chunk);
		});
		child.on("error", reject);
		child.on("exit", (code) => {
			clearTimeout(guard);
			resolve({ code, out: stdout + stderr, stderr });
		});
	});
}

/** A copy of a real fixture whose seed has two contacts with the planted phone (a duplicate key). */
function duplicateSeedFixture(dir: string): string {
	const fixture = parseYaml(readFileSync(FIXTURE, "utf8")) as Record<
		string,
		unknown
	>;
	fixture.name = "dbedge_duplicate_seed";
	fixture.setup = {
		...((fixture.setup as Record<string, unknown> | undefined) ?? {}),
		contacts: [{ phone_e164: PLANT }, { phone_e164: PLANT }],
	};
	const path = join(dir, "dbedge_duplicate_seed.yaml");
	writeFileSync(path, stringifyYaml(fixture));
	return path;
}

describe("DR-1 (c) the error-line helper", () => {
	test("DR-1 class plus a code or a reason, and nothing else", async () => {
		const { describeFailure } = (await import(
			"../../../src/db/describe_failure.js"
		)) as { describeFailure: (e: unknown) => string };
		const wrapped = Object.assign(new Error(`Failed query ${PLANT}`), {
			params: [PLANT],
			cause: Object.assign(new Error(`detail ${PLANT}`), { code: "23505" }),
		});
		class DrizzleQueryError extends Error {}
		const drizzle = new DrizzleQueryError(`Failed query ${PLANT}`, {
			cause: new DatabaseUnavailableError("read_deadline", "ECONNRESET"),
		});
		const cases: [unknown, string][] = [
			[new Error(`boom ${PLANT}`), "Error"],
			[new TypeError(PLANT), "TypeError"],
			[wrapped, "Error (23505)"],
			[drizzle, "DrizzleQueryError (read_deadline)"],
			[
				new DatabaseUnavailableError("connect_timeout"),
				"DatabaseUnavailableError (connect_timeout)",
			],
			[
				Object.assign(new Error(PLANT), { code: "ECONNREFUSED" }),
				"Error (ECONNREFUSED)",
			],
			[Object.assign(new Error(PLANT), { code: `x ${PLANT}` }), "Error"],
			[PLANT, "String"],
			[undefined, "undefined"],
			[null, "null"],
		];
		for (const [error, expected] of cases) {
			const line = describeFailure(error);
			expect(line).toBe(expected);
			expect(line).not.toContain(PLANT);
		}
	});
});

describe("DR-1 (c) no command prints a planted value", () => {
	for (const scenario of ["database", "plain"]) {
		test(
			`DR-1 runCli, ${scenario} failure: one line, class and code, exit 1`,
			TEST,
			async () => {
				const result = await run([LEAK_CHILD, scenario, PLANT]);
				expect(result.out).not.toContain(PLANT);
				expect(result.code).toBe(1);
				if (scenario === "database") {
					expect(result.out).not.toMatch(STACK_LINE);
					expect(result.stderr).toBe(
						"probe: failed: DrizzleQueryError (23505)\n",
					);
				} else {
					// Fix round 2: a programming error also prints its frames, location only.
					const [first, ...frames] = result.stderr.trimEnd().split("\n");
					expect(first).toBe("probe: failed: Error");
					expect(frames.length).toBeGreaterThan(0);
					for (const frame of frames)
						expect(frame).toMatch(/^ {4}at \S+:\d+:\d+$/);
				}
			},
		);
	}

	test(
		"DR-1 db:migrate against a server whose error carries the value",
		TEST,
		async () => {
			fake = await startFakePgServer({
				respond: () =>
					errorAction("42501", "ERROR", {
						message: `permission denied ${PLANT}`,
						detail: PLANT,
					}),
			});
			const result = await run(["src/db/migrate_cli.ts"], {
				DATABASE_URL: fake.url(),
			});
			expect(result.out).not.toContain(PLANT);
			expect(result.out).not.toMatch(STACK_LINE);
			expect(result.out).not.toContain(`${fake.port}`);
			expect(result.code).toBe(1);
			expect(result.stderr).toMatch(
				/^db:migrate: failed: [A-Za-z]+ \(42501\)\n$/,
			);
		},
	);

	test(
		"DR-1 sim: a fixture whose seed fails on a duplicate phone",
		TEST,
		async () => {
			const path = duplicateSeedFixture(scratchDir());
			const result = await run(["src/cli/sim.ts", path]);
			expect(result.out).toContain("FAIL");
			expect(result.out).not.toContain(PLANT);
			expect(result.out).not.toMatch(STACK_LINE);
			expect(result.code).toBe(1);
		},
	);

	test("DR-1 eval:live: the same fixture", TEST, async () => {
		const dir = scratchDir();
		duplicateSeedFixture(dir);
		const out: string[] = [];
		const code = await runEvalLive({
			fixtures_dir: dir,
			llm: () => new ScriptedLlmClient([]),
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_000,
			stdout: (text) => out.push(text),
			stderr: (text) => out.push(text),
		});
		const printed = out.join("");
		expect(code).toBe(1);
		expect(printed).toContain("evaluation threw: DrizzleQueryError (23505)");
		expect(printed).not.toContain(PLANT);
	});

	test("DR-1 the simulator's runner: a session that throws", TEST, async () => {
		const run = await runFixture(loadFixture(FIXTURE), {
			beforeInput: async () => {
				throw Object.assign(new Error(`boom ${PLANT}`), { code: "23505" });
			},
		});
		const threw = run.failures.filter((f) => f.startsWith("session threw:"));
		expect(threw).toEqual(["session threw: Error (23505)"]);
		expect(JSON.stringify(run.failures)).not.toContain(PLANT);
	});
});
