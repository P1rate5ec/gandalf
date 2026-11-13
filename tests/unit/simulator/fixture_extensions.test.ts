import { describe, expect, it, vi } from "vitest";
import type { LlmRequest } from "../../../src/adapters/llm/port.js";
import type { CallSession } from "../../../src/receptionist/types.js";
import { substitute } from "../../../src/simulator/fixture_model.js";
import { parseFixture } from "../../../src/simulator/fixture_schema.js";
import { runFixture } from "../../../src/simulator/runner.js";

// Task 8 (K-07): the runner's sessions are wrapped so a test can count the reports the
// Player sends, or make it skip them (each report is then dropped before the session sees
// it). Transparent unless `transport.skipReports` is set.
const transport = vi.hoisted(() => ({ skipReports: false, reports: 0 }));
vi.mock("../../../src/receptionist/call_session.js", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../../../src/receptionist/call_session.js")
		>();
	return {
		...actual,
		createCallSession: (
			...args: Parameters<typeof actual.createCallSession>
		): CallSession => {
			const session = actual.createCallSession(...args);
			return new Proxy(session, {
				get(target, property) {
					if (property === "noteSpoken")
						return async (...report: Parameters<CallSession["noteSpoken"]>) => {
							transport.reports += 1;
							if (transport.skipReports) return { ok: true };
							return target.noteSpoken(...report);
						};
					const value = Reflect.get(target, property, target);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
		},
	};
});

function request(toolContents: object[]): LlmRequest {
	return {
		system: "",
		tools: [],
		max_output_tokens: 100,
		messages: toolContents.map((content, index) => ({
			role: "tool" as const,
			id: `t${index}`,
			name: "save_caller_details",
			content: JSON.stringify(content),
		})),
	} as unknown as LlmRequest;
}

describe("substitute: confirmation_id:N and seeded_appointment_id:N", () => {
	const req = request([
		{ data: { confirmation_id: "first" } },
		{ data: { confirmation_id: "second" } },
	]);
	const context = { seeded_appointment_ids: ["appt-a", "appt-b"] };

	it("resolves the Nth confirmation id in order of appearance", () => {
		expect(substitute({ id: "$confirmation_id:1" }, req, context)).toEqual({
			id: "first",
		});
		expect(substitute("$confirmation_id:2", req, context)).toBe("second");
		expect(substitute("$last_confirmation_id", req, context)).toBe("second");
	});

	it("is undefined when there is no Nth confirmation", () => {
		expect(substitute("$confirmation_id:3", req, context)).toBeUndefined();
	});

	it("resolves seeded appointment ids by setup order and leaves other text alone", () => {
		expect(substitute(["$seeded_appointment_id:2"], req, context)).toEqual([
			"appt-b",
		]);
		expect(
			substitute("$seeded_appointment_id:3", req, context),
		).toBeUndefined();
		expect(substitute("plain", req, context)).toBe("plain");
	});
});

const BASE = {
	name: "ext_probe",
	description: "probe for the expectation extensions",
	covers: ["R-14"],
	script: [{ caller: "Hello there, I need a quote." }, { hangup: true }],
	model: [{ say: "Happy to help." }],
};

describe("model step substitutions", () => {
	it("a model step `say: $last_say` is refused", () => {
		expect(() =>
			parseFixture({ ...BASE, model: [{ say: "$last_say" }] }),
		).toThrow(/\$last_say was removed/);
	});
});

describe("covers", () => {
	it("covers: [K-03] parses", () => {
		expect(parseFixture({ ...BASE, covers: ["K-03"] }).covers).toEqual([
			"K-03",
		]);
	});
});

describe("expectation extensions", () => {
	it("passes call_turns matchers, none and actions checks on a matching run", async () => {
		const run = await runFixture(
			parseFixture({
				...BASE,
				expect: {
					actions_exclude: ['"kind":"transfer"'],
					records: {
						call_turns: {
							match: [{ role: "caller", text: "$contains:need a quote" }],
							none: [{ text: "$contains:zebra" }],
						},
					},
				},
			}),
		);
		expect(run.failures).toEqual([]);
	});

	it("fails when a none row matches, a $not_contains is violated, or an action is missing", async () => {
		const run = await runFixture(
			parseFixture({
				...BASE,
				expect: {
					actions_include: ['"kind":"transfer"'],
					records: {
						call_turns: {
							match: [{ role: "caller", text: "$not_contains:quote" }],
							none: [{ text: "$contains:need a quote" }],
						},
					},
				},
			}),
		);
		const joined = run.failures.join("\n");
		expect(joined).toContain("actions_include");
		expect(joined).toContain("records.call_turns: no row matches");
		expect(joined).toContain("a row matches");
	});

	// Task 10: the mirror of llm_requests_exclude.
	it("llm_requests_include passes when the text reached the model and fails by name when it did not", async () => {
		const reached = await runFixture(
			parseFixture({
				...BASE,
				expect: { llm_requests_include: ["need a quote"] },
			}),
		);
		expect(reached.failures).toEqual([]);
		const missing = await runFixture(
			parseFixture({
				...BASE,
				expect: { llm_requests_include: ["need a quote", "zebra"] },
			}),
		);
		expect(missing.failures).toHaveLength(1);
		expect(missing.failures.join("\n")).toContain("llm_requests_include");
		expect(missing.failures.join("\n")).toContain("zebra");
	});
});

// K-04 (wave 2 task 7): the reply judge's script. Nothing in the session calls the
// judge yet, so "reply judge script ran out" cannot be reached in this task.
describe("reply judge script", () => {
	it("reply_judge: [agreed] with no reply check fails with 1 unused step", async () => {
		const run = await runFixture(
			parseFixture({ ...BASE, reply_judge: ["agreed"] }),
		);
		expect(run.failures.join("\n")).toContain(
			"reply judge has 1 unused step(s)",
		);
	});

	it("reply_judge defaults to no steps; reply_judge_calls: 0 passes and 1 fails by name", async () => {
		const none = await runFixture(
			parseFixture({ ...BASE, expect: { reply_judge_calls: 0 } }),
		);
		expect(none.failures).toEqual([]);
		const one = await runFixture(
			parseFixture({ ...BASE, expect: { reply_judge_calls: 1 } }),
		);
		expect(one.failures.join("\n")).toContain("reply_judge_calls");
	});
});

// Task 8 (K-07, R2-W2-C1): the simulator enforces "report the turn before the next input".
describe("transport reports spoken", () => {
	const TWO_INPUTS = {
		...BASE,
		script: [
			{ caller: "Hello there, I need a quote." },
			{ caller: "For a deck." },
			{ hangup: true },
		],
		model: [{ say: "Happy to help." }, { say: "Great, a deck." }],
	};

	it("a fixture whose runner skips a report fails with spoken report missing before input", async () => {
		transport.skipReports = true;
		transport.reports = 0;
		try {
			const run = await runFixture(parseFixture(BASE));
			expect(transport.reports).toBeGreaterThan(0);
			expect(run.failures.join("\n")).toContain(
				"spoken report missing before input",
			);
		} finally {
			transport.skipReports = false;
		}
	});

	it("transport: { reports_spoken: false } parses; the default is true", () => {
		expect(
			parseFixture({ ...BASE, transport: { reports_spoken: false } }).transport,
		).toEqual({ reports_spoken: false });
		expect(parseFixture(BASE).transport).toEqual({ reports_spoken: true });
	});

	it("with reports_spoken: false no report is sent and the run does not fail for it", async () => {
		transport.reports = 0;
		const run = await runFixture(
			parseFixture({ ...TWO_INPUTS, transport: { reports_spoken: false } }),
		);
		expect(transport.reports).toBe(0);
		expect(run.failures).toEqual([]);
		// The same script with reports on: the Player reports before each input.
		const reported = await runFixture(parseFixture(TWO_INPUTS));
		expect(transport.reports).toBeGreaterThanOrEqual(2);
		expect(reported.failures).toEqual([]);
	});

	// Fix round 1, M: a report the session refuses fails the run by its code.
	it("a refused report fails the run with spoken report refused: <code>", async () => {
		const run = await runFixture(
			parseFixture({
				...TWO_INPUTS,
				script: [
					{ caller: "Hello there, I need a quote." },
					{ interrupt: { spoken: "We do patios" } },
					{ caller: "For a deck." },
					{ hangup: true },
				],
			}),
		);
		expect(run.failures).toContain("spoken report refused: not_a_prefix");
	});
});
