// pnpm doctor: the result type, the versioned report and the exit code (the operations layer's
// first piece). A result is one line: id, status, a fixed code and message, optional details.
import { describe, expect, test } from "vitest";
import {
	buildReport,
	type CheckResult,
	doctorReportSchema,
	exitCodeFor,
	renderText,
	result,
} from "../../../../src/services/doctor/report.js";

const AT = new Date("2026-11-21T10:00:00.000Z");
const pass = result("env.brain", "pass", "ok_code", "fine");
const warn = result("spool.lock", "warn", "held", "held");
const fail = result("database.schema", "fail", "behind", "behind");
const unknown = result("gate.last_run", "unknown", "no_git", "no git");

describe("result", () => {
	test("keeps id, status, code, message and omits absent fields", () => {
		expect(pass).toEqual({
			id: "env.brain",
			status: "pass",
			code: "ok_code",
			message: "fine",
		});
	});

	test("a code that is not a lower_snake_case word is a programming error", () => {
		expect(() => result("env.brain", "pass", "Not A Code", "x")).toThrow();
	});

	test("a detail string with a control character or a line break is withheld", () => {
		const made = result("env.brain", "fail", "c", "m", {
			details: { a: "ok_NAME", b: "two\nlines", c: ["X", "bad\u001b[31m"] },
		});
		expect(made.details).toEqual({
			a: "ok_NAME",
			b: "[withheld]",
			c: ["X", "[withheld]"],
		});
	});

	test("a detail string longer than 200 characters is withheld", () => {
		const made = result("env.brain", "fail", "c", "m", {
			details: { a: "x".repeat(201) },
		});
		expect(made.details).toEqual({ a: "[withheld]" });
	});
});

describe("exitCodeFor", () => {
	test.each<[string, CheckResult[], "default" | "live", number]>([
		["all pass", [pass], "default", 0],
		["warnings are allowed", [pass, warn], "default", 0],
		["warnings are allowed before a real call too", [pass, warn], "live", 0],
		["any fail", [pass, warn, fail], "default", 1],
		["any fail, live", [fail], "live", 1],
		["unknown does not fail a default run", [pass, unknown], "default", 0],
		["unknown fails closed before a real call", [pass, unknown], "live", 1],
		["no result at all is not a pass", [], "default", 1],
	])("%s", (_name, results, mode, code) => {
		expect(exitCodeFor(results, mode)).toBe(code);
	});
});

describe("buildReport", () => {
	test("counts each status and validates against its own schema", () => {
		const report = buildReport([pass, warn, fail, unknown], "live", AT);
		expect(report.version).toBe(1);
		expect(report.generated_at).toBe("2026-11-21T10:00:00.000Z");
		expect(report.summary).toEqual({
			pass: 1,
			warn: 1,
			fail: 1,
			unknown: 1,
			ok: false,
			exit_code: 1,
		});
		expect(
			doctorReportSchema.parse(JSON.parse(JSON.stringify(report))),
		).toEqual(report);
	});

	test("the schema refuses an unknown key, id or status", () => {
		const good = JSON.parse(JSON.stringify(buildReport([pass], "default", AT)));
		expect(doctorReportSchema.safeParse(good).success).toBe(true);
		expect(doctorReportSchema.safeParse({ ...good, extra: 1 }).success).toBe(
			false,
		);
		const badId = structuredClone(good);
		badId.checks[0].id = "something.else";
		expect(doctorReportSchema.safeParse(badId).success).toBe(false);
		const badStatus = structuredClone(good);
		badStatus.checks[0].status = "ok";
		expect(doctorReportSchema.safeParse(badStatus).success).toBe(false);
		expect(doctorReportSchema.safeParse({ ...good, version: 2 }).success).toBe(
			false,
		);
	});
});

describe("renderText", () => {
	test("one line per check, details and the runbook pointer, then the summary", () => {
		const detailed = result(
			"spool.pending",
			"warn",
			"records_not_imported",
			"Not imported.",
			{
				details: { records: 3, names: ["A", "B"] },
				runbook: "docs/runbooks/operations.md section 5",
			},
		);
		const text = renderText(buildReport([pass, detailed], "default", AT));
		expect(text.split("\n")).toEqual([
			"doctor: pre-call check, mode default",
			"pass     env.brain            fine",
			"warn     spool.pending        Not imported. [records=3 names=A,B] (see docs/runbooks/operations.md section 5)",
			"doctor: 1 pass, 1 warn, 0 fail, 0 unknown: ok (exit 0)",
			"",
		]);
	});

	test("a run that is not ok says so", () => {
		const text = renderText(buildReport([fail], "live", AT));
		expect(text).toContain("doctor: pre-call check, mode live");
		expect(text).toContain(
			"doctor: 0 pass, 0 warn, 1 fail, 0 unknown: NOT ok (exit 1)",
		);
	});
});
