import { describe, expect, it } from "vitest";
import type { LlmRequest } from "../../../src/adapters/llm/port.js";
import { substitute } from "../../../src/simulator/fixture_model.js";
import { parseFixture } from "../../../src/simulator/fixture_schema.js";
import { runFixture } from "../../../src/simulator/runner.js";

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
