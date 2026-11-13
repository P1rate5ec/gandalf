import { describe, expect, test, vi } from "vitest";
import { pgVersionProblem, runPgTests } from "../../../src/cli/run_pg_tests.js";
import { capture } from "./support.js";

describe("runPgTests (F: real-PostgreSQL runner)", () => {
	test("no PG_TEST_ADMIN_URL: BLOCKED, exit 3, vitest never started", async () => {
		const { out, io } = capture();
		const spawnVitest = vi.fn(async () => 0);
		const code = await runPgTests({}, io, spawnVitest);
		expect(code).toBe(3);
		expect(out.join("")).toBe(
			"test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given.\n",
		);
		expect(spawnVitest).not.toHaveBeenCalled();
	});

	test("unreachable server: BLOCKED, exit 3, and the URL is never printed", async () => {
		const { out, err, io } = capture();
		const spawnVitest = vi.fn(async () => 0);
		const code = await runPgTests(
			{ PG_TEST_ADMIN_URL: "postgres://w1:unused@127.0.0.1:1/postgres" },
			io,
			spawnVitest,
		);
		expect(code).toBe(3);
		const stdout = out.join("");
		expect(
			stdout.startsWith(
				"test:pg BLOCKED: no PostgreSQL server reachable at PG_TEST_ADMIN_URL (",
			),
		).toBe(true);
		const printed = stdout + err.join("");
		expect(printed).not.toContain("127.0.0.1");
		expect(printed).not.toContain("unused");
		expect(spawnVitest).not.toHaveBeenCalled();
	});
});

describe("pgVersionProblem", () => {
	test("a server older than PostgreSQL 15 is a problem; 15 and later are not", () => {
		expect(pgVersionProblem(140011)).toBe(
			"PostgreSQL 15 or later is required; the server is 14.",
		);
		expect(pgVersionProblem(150000)).toBeUndefined();
		expect(pgVersionProblem(170002)).toBeUndefined();
	});
});
