// pnpm preflight: the result type, the versioned report and the exit code (the operations layer's
// first piece). A result is one line: id, status, a fixed code and message, optional details.
import { describe, expect, test } from "vitest";
import {
	buildReport,
	type CheckResult,
	crashDocument,
	exitCodeFor,
	preflightCrashSchema,
	preflightReportSchema,
	renderText,
	result,
} from "../../../../src/services/preflight/report.js";

const AT = new Date("2026-11-21T10:00:00.000Z");
const pass = result("env.brain", "pass", "ok_code", "fine");
const warn = result("spool.lock", "warn", "held", "held");
const fail = result("database.schema", "fail", "behind", "behind");
const unknown = result("gate.last_run", "unknown", "no_git", "no git");
const skipped = result("database.schema", "skipped", "not_opened", "by design");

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

	test("a long string is let through only when it is one of the caller's fixed strings", () => {
		const fixedLine = `NAME ${"fixed text ".repeat(30)}`;
		const made = result("env.brain", "fail", "c", "m", {
			details: { a: [fixedLine, `${fixedLine}!`], b: fixedLine },
			fixed: [fixedLine],
		});
		expect(made.details).toEqual({
			a: [fixedLine, "[withheld]"],
			b: fixedLine,
		});
	});

	test("a fixed string with a line break is still withheld", () => {
		const made = result("env.brain", "fail", "c", "m", {
			details: { a: "two\nlines" },
			fixed: ["two\nlines"],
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
		["unknown fails closed in a default run", [pass, unknown], "default", 1],
		["unknown fails closed before a real call", [pass, unknown], "live", 1],
		["skipped by design is allowed by default", [pass, skipped], "default", 0],
		["skipped fails before a real call", [pass, skipped], "live", 1],
		["no result at all is not a pass", [], "default", 1],
	])("%s", (_name, results, mode, code) => {
		expect(exitCodeFor(results, mode)).toBe(code);
	});
});

describe("buildReport", () => {
	test("counts each status, names why lines were not checked, and validates", () => {
		const report = buildReport(
			[pass, warn, fail, skipped, unknown],
			"live",
			AT,
		);
		expect(report.version).toBe(2);
		expect(report.generated_at).toBe("2026-11-21T10:00:00.000Z");
		expect(report.summary).toEqual({
			pass: 1,
			warn: 1,
			fail: 1,
			skipped: 1,
			unknown: 1,
			not_checked: 2,
			not_checked_reasons: ["not_opened", "no_git"],
			ok: false,
			exit_code: 1,
		});
		expect(
			preflightReportSchema.parse(JSON.parse(JSON.stringify(report))),
		).toEqual(report);
	});

	test.each([
		["no clock reading", undefined],
		["an invalid date", new Date(Number.NaN)],
	])("%s costs the timestamp, not the lines", (_name, at) => {
		const report = buildReport([pass, warn], "default", at);
		expect(report.generated_at).toBeNull();
		expect(report.checks).toHaveLength(2);
		expect(
			preflightReportSchema.safeParse(JSON.parse(JSON.stringify(report)))
				.success,
		).toBe(true);
	});

	test("the schema refuses an unknown key, id, status or version", () => {
		const good = JSON.parse(JSON.stringify(buildReport([pass], "default", AT)));
		expect(preflightReportSchema.safeParse(good).success).toBe(true);
		expect(preflightReportSchema.safeParse({ ...good, extra: 1 }).success).toBe(
			false,
		);
		const badId = structuredClone(good);
		badId.checks[0].id = "something.else";
		expect(preflightReportSchema.safeParse(badId).success).toBe(false);
		const badStatus = structuredClone(good);
		badStatus.checks[0].status = "ok";
		expect(preflightReportSchema.safeParse(badStatus).success).toBe(false);
		expect(
			preflightReportSchema.safeParse({ ...good, version: 1 }).success,
		).toBe(false);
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
			"preflight: pre-call check, mode default",
			"pass     env.brain            fine",
			"warn     spool.pending        Not imported. [records=3 names=A,B] (see docs/runbooks/operations.md section 5)",
			"preflight: 1 pass, 1 warn, 0 fail, 0 skipped, 0 unknown: ok (exit 0)",
			"",
		]);
	});

	test("never a bare ok while a line was skipped: how many and why", () => {
		const text = renderText(
			buildReport([pass, skipped, skipped], "default", AT),
		);
		expect(text).toContain(
			"preflight: 1 pass, 0 warn, 0 fail, 2 skipped, 0 unknown: ok, but 2 not checked (not_opened); use --for live before a real call (exit 0)",
		);
		expect(text).not.toMatch(/: ok \(exit 0\)/);
	});

	test("a run that is not ok says so, with what was not checked", () => {
		expect(renderText(buildReport([fail], "live", AT))).toContain(
			"preflight: 0 pass, 0 warn, 1 fail, 0 skipped, 0 unknown: NOT ok (exit 1)",
		);
		expect(
			renderText(buildReport([pass, unknown, skipped], "default", AT)),
		).toContain(
			"preflight: 1 pass, 0 warn, 0 fail, 1 skipped, 1 unknown: NOT ok, 2 not checked (no_git, not_opened) (exit 1)",
		);
	});
});

describe("crashDocument", () => {
	test("a small versioned document with the class only", () => {
		const doc = crashDocument("TypeError");
		expect(doc).toEqual({
			version: 2,
			error: "could_not_run",
			class: "TypeError",
		});
		expect(preflightCrashSchema.parse(JSON.parse(JSON.stringify(doc)))).toEqual(
			doc,
		);
	});
	test("a class that is not printable is withheld", () => {
		expect(crashDocument("a\nb").class).toBe("[withheld]");
	});
});
