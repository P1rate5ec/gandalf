// pnpm doctor, check 7: the last recorded gate (docs/status/gate_runs.jsonl, written by
// pnpm ci:local --record) against the working tree's HEAD.
import { describe, expect, test } from "vitest";
import {
	decideGate,
	parseLastGateRecord,
} from "../../../../src/services/doctor/checks_gate.js";

const A = "a".repeat(40);
const B = "b".repeat(40);
const line = (over: Record<string, unknown> = {}) =>
	JSON.stringify({
		date: "2026-11-19T13:12:52.597Z",
		commit: A,
		source: "ci:local",
		args: ["--record"],
		complete: true,
		verdict: "passed",
		exitCode: 0,
		jobs: {},
		...over,
	});

describe("parseLastGateRecord", () => {
	test("the last non-empty line is the record", () => {
		const text = `${line({ commit: B })}\n${line()}\n\n`;
		expect(parseLastGateRecord(text)).toEqual({
			commit: A,
			verdict: "passed",
			complete: true,
			date: "2026-11-19T13:12:52.597Z",
		});
	});
	test.each([
		["an empty file", ""],
		["a last line that is not JSON", `${line()}\n{not json`],
		["a commit that is not a full hash", line({ commit: "333c1c6" })],
		["a verdict outside the gate's own words", line({ verdict: "green" })],
		["a date that is not a UTC instant", line({ date: "yesterday" })],
		["a missing complete flag", line({ complete: undefined })],
		["a JSON value that is not an object", "[1,2]"],
	])("%s is unreadable", (_name, text) => {
		expect(parseLastGateRecord(text)).toBeUndefined();
	});
});

describe("decideGate", () => {
	const record = {
		commit: A,
		verdict: "passed",
		complete: true,
		date: "2026-11-19T13:12:52.597Z",
	} as const;
	test("pass when the last run passed, was complete, and HEAD is that commit", () => {
		const got = decideGate(record, A);
		expect(got).toMatchObject({
			id: "gate.last_run",
			status: "pass",
			code: "gate_passed_on_head",
		});
		expect(got.details).toEqual({
			commit: "aaaaaaaaaaaa",
			verdict: "passed",
			complete: true,
			date: "2026-11-19T13:12:52.597Z",
			head_is_gated_commit: true,
		});
	});
	test("warn when HEAD is another commit", () => {
		const got = decideGate(record, B);
		expect(got).toMatchObject({
			status: "warn",
			code: "head_differs_from_gated_commit",
		});
		expect(got.details?.head_is_gated_commit).toBe(false);
	});
	test.each([
		[{ ...record, verdict: "failed" }],
		[{ ...record, verdict: "blocked" }],
		[{ ...record, verdict: "incomplete" }],
		[{ ...record, complete: false }],
	] as const)("fail when the last run was not a complete pass: %j", (bad) => {
		expect(decideGate(bad, A)).toMatchObject({
			status: "fail",
			code: "last_gate_not_passed",
		});
	});
	test("a failed gate is a fail even when git is unavailable", () => {
		expect(decideGate({ ...record, verdict: "failed" }, undefined).status).toBe(
			"fail",
		);
	});
	test("unknown when git gave no HEAD, still naming the recorded run", () => {
		const got = decideGate(record, undefined);
		expect(got).toMatchObject({
			status: "unknown",
			code: "git_head_not_readable",
		});
		expect(got.details?.commit).toBe("aaaaaaaaaaaa");
		expect(got.details?.head_is_gated_commit).toBeUndefined();
	});
	test("unknown when git answered something that is not a commit hash", () => {
		expect(decideGate(record, "fatal: not a git repository").code).toBe(
			"git_head_not_readable",
		);
	});
	test("unknown when there is no readable record", () => {
		expect(decideGate(undefined, A)).toMatchObject({
			status: "unknown",
			code: "gate_record_not_readable",
		});
	});
});
