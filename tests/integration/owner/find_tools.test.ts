// C6: the orchestrator lists grantable tool names only, and find_tools returns
// descriptions on demand. Scripted models only. Failing until that lands.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { PROVIDER_TOOL_LIMITS } from "../../../src/domain/owner_agent/tool_budget.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { listApprovals } from "../../../src/services/owner/agent_approvals.js";
import { listSteps } from "../../../src/services/owner/agent_runs.js";
import { listSpecialists } from "../../../src/services/owner/agent_specialists.js";
import {
	createOwnerRegistry,
	ORCHESTRATOR_TOOL_NAMES,
	withheldTools,
} from "../../../src/tools/owner/index.js";
import { ORCHESTRATOR_TOOLS } from "../../../src/tools/owner/orchestration_tools.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { createRunner, finished, RoleLlm } from "./support.js";

const DESCRIBED = [
	"search_contacts",
	"morning_briefing",
	"resale_desk",
] as const;

let deps: TestDeps;
let runner: OwnerRunner | undefined;

beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(async () => {
	await runner?.close();
	runner = undefined;
	await deps.close();
});

const grantableNames = (): string[] => {
	const withheld = new Set(withheldTools({}));
	return createOwnerRegistry()
		.names()
		.filter(
			(name) => !ORCHESTRATOR_TOOL_NAMES.includes(name) && !withheld.has(name),
		);
};

const optionals = (schema: Record<string, unknown>): number => {
	const props = Object.entries(
		(schema.properties ?? {}) as Record<string, Record<string, unknown>>,
	);
	const required = (schema.required ?? []) as string[];
	return props.reduce(
		(n, [key, value]) =>
			n + (required.includes(key) ? 0 : 1) + optionals(value),
		schema.items === undefined
			? 0
			: optionals(schema.items as Record<string, unknown>),
	);
};

/** Words of a query: runs of letters or digits, two or longer. */
const wordsOf = (query: string): string[] =>
	query
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((word) => word.length >= 2);

type Listed = { name: string; description: string };

/** Grantable tools whose name or description holds every word of the query. */
const matches = (query: string): Listed[] => {
	const words = wordsOf(query);
	return createOwnerRegistry()
		.specs(grantableNames())
		.filter((spec) => {
			const blob = `${spec.name} ${spec.description}`.toLowerCase();
			return words.every((word) => blob.includes(word));
		})
		.map((spec) => ({ name: spec.name, description: spec.description }));
};

const start = async (
	script: (string | { calls: { name: string; args?: unknown }[] })[],
) => {
	const llm = new RoleLlm({ orchestrator: script });
	runner = createRunner(deps, llm);
	const submitted = await runner.submit("please handle it", "terminal");
	if (!submitted.ok) throw new Error(submitted.code);
	await finished(deps, submitted.task_id);
	return { llm, task_id: submitted.task_id };
};

const wholeWord = (prompt: string, name: string): number =>
	prompt.match(new RegExp(`\\b${name}\\b`, "g"))?.length ?? 0;

type Step = {
	kind: string;
	tool_name: string | null;
	args: unknown;
	result: unknown;
};

const resultOf = (step: Step) =>
	step.result !== null && typeof step.result === "object"
		? (step.result as {
				status?: string;
				code?: string;
				data?: Record<string, unknown>;
			})
		: {};

const queryOf = (step: Step): string | undefined => {
	const args = step.args as { query?: unknown } | null;
	return typeof args?.query === "string" ? args.query : undefined;
};

describe("find_tools and the names-only grant list", () => {
	test("the orchestrator prompt lists each grantable name once, with no description, under 6,000 characters", async () => {
		const { llm } = await start(["Done."]);
		const prompt = llm.of("orchestrator")[0]?.system ?? "";
		expect(prompt.length).toBeLessThan(6_000);
		const specs = createOwnerRegistry().specs([...DESCRIBED]);
		expect(specs).toHaveLength(DESCRIBED.length);
		for (const spec of specs)
			expect(prompt, spec.name).not.toContain(spec.description);
		for (const name of grantableNames())
			expect(wholeWord(prompt, name), name).toBe(1);
	});

	test("the orchestrator system prompt is byte-identical across two calls", async () => {
		const llm = new RoleLlm({
			orchestrator: [
				() => {
					deps.clock.advance(60_000);
					return { calls: [{ name: "list_specialists", args: {} }] };
				},
				"Done.",
			],
		});
		runner = createRunner(deps, llm);
		const submitted = await runner.submit("please handle it", "terminal");
		if (!submitted.ok) throw new Error(submitted.code);
		await finished(deps, submitted.task_id);
		const [first, second] = llm.of("orchestrator");
		expect(second?.system).toBe(first?.system);
	});

	test("find_tools is an orchestrator read tool with a strict query and no approval", async () => {
		const { llm, task_id } = await start([
			{ calls: [{ name: "find_tools", args: { query: "search_contacts" } }] },
			"Done.",
		]);
		const tools = llm.of("orchestrator")[0]?.tools ?? [];
		expect(tools.map((tool) => tool.name)).toContain("find_tools");
		const spec = tools.find((tool) => tool.name === "find_tools");
		expect(spec?.input_schema).toEqual({
			type: "object",
			properties: {
				query: { type: "string", minLength: 2, maxLength: 100 },
			},
			required: ["query"],
			additionalProperties: false,
		});
		const defined = ORCHESTRATOR_TOOLS.find(
			(tool) => tool.name === "find_tools",
		);
		expect(defined?.effects({ query: "ab" })).toEqual(["read"]);
		const steps = (await listSteps(deps, task_id)) as Step[];
		const result = resultOf(
			steps.find(
				(step) =>
					step.kind === "tool_result" && step.tool_name === "find_tools",
			) ?? { kind: "", tool_name: null, args: null, result: null },
		);
		expect(result).toMatchObject({ status: "ok" });
		expect(await listApprovals(deps)).toEqual([]);
	});

	test("find_tools returns at most ten matching grantable tools, and an empty match is an empty list", async () => {
		const queries = [
			"search_contacts",
			"simulated outbox",
			"zzzzqqqq",
			"read_file",
			"dispatch",
			"the",
			"the",
		];
		const { task_id } = await start([
			{
				calls: queries.map((query) => ({
					name: "find_tools",
					args: { query },
				})),
			},
			"Done.",
		]);
		const steps = (await listSteps(deps, task_id)) as Step[];
		// The query is stored on the tool_call row; the result row carries the outcome.
		const calls = steps.filter(
			(step) => step.kind === "tool_call" && step.tool_name === "find_tools",
		);
		const outcomes = steps.filter(
			(step) => step.kind === "tool_result" && step.tool_name === "find_tools",
		);
		const byQuery = new Map<string, ReturnType<typeof resultOf>[]>();
		for (const [index, call] of calls.entries()) {
			const query = queryOf(call) ?? "";
			const list = byQuery.get(query) ?? [];
			list.push(resultOf(outcomes[index] ?? call));
			byQuery.set(query, list);
		}
		const banned = new Set([...ORCHESTRATOR_TOOL_NAMES, ...withheldTools({})]);
		const read = (query: string) => {
			const result = byQuery.get(query)?.[0] ?? {};
			expect(result, query).toMatchObject({ status: "ok" });
			expect(result.code, query).toBeUndefined();
			expect(Object.keys(result.data ?? {}).sort(), query).toEqual(["tools"]);
			const tools = (result.data?.tools ?? []) as Listed[];
			expect(tools.length, query).toBeLessThanOrEqual(10);
			for (const tool of tools) {
				expect(Object.keys(tool).sort(), tool.name).toEqual([
					"description",
					"name",
				]);
				expect(banned.has(tool.name), tool.name).toBe(false);
			}
			return tools;
		};
		const same = (query: string, tools: Listed[]) => {
			const names = tools.map((tool) => tool.name).sort();
			expect(names, query).toEqual(
				matches(query)
					.map((tool) => tool.name)
					.sort(),
			);
			const wanted = new Map(
				matches(query).map((tool) => [tool.name, tool.description]),
			);
			for (const tool of tools)
				expect(tool.description, tool.name).toBe(wanted.get(tool.name));
		};
		same("search_contacts", read("search_contacts"));
		same("simulated outbox", read("simulated outbox"));
		expect(read("zzzzqqqq")).toEqual([]);
		const lookedUp = read("read_file");
		expect(lookedUp.map((tool) => tool.name)).not.toContain("read_file");
		same("read_file", lookedUp);
		const dispatched = read("dispatch");
		expect(dispatched.map((tool) => tool.name)).not.toContain("dispatch");
		same("dispatch", dispatched);
		const broad = read("the");
		expect(broad).toHaveLength(10);
		const allowed = new Set(matches("the").map((tool) => tool.name));
		expect(broad.every((tool) => allowed.has(tool.name))).toBe(true);
		const again = byQuery.get("the")?.[1] ?? {};
		expect(again).toMatchObject({ status: "ok" });
		expect(again.data?.tools).toEqual(broad);
	});

	test("granting a real tool still works, and a bad name is refused without the whole catalogue", async () => {
		const { task_id } = await start([
			{
				calls: [
					{
						name: "create_specialist",
						args: {
							name: "finder",
							purpose: "p",
							instructions: "i",
							tools: ["search_contacts"],
						},
					},
				],
			},
			{
				calls: [
					{
						name: "create_specialist",
						args: {
							name: "bad-one",
							purpose: "p",
							instructions: "i",
							tools: ["dispatch"],
						},
					},
				],
			},
			"Done.",
		]);
		expect((await listSpecialists(deps)).map((row) => row.name)).toEqual([
			"finder",
		]);
		const steps = ((await listSteps(deps, task_id)) as Step[]).filter(
			(step) =>
				step.kind === "tool_result" && step.tool_name === "create_specialist",
		);
		const refusal = resultOf(
			steps[1] ?? { kind: "", tool_name: null, args: null, result: null },
		);
		expect(refusal).toMatchObject({
			status: "refused",
			code: "tool_not_grantable",
		});
		const suggested = Object.values(refusal.data ?? {}).flatMap((value) =>
			Array.isArray(value)
				? value.filter((item): item is string => typeof item === "string")
				: [],
		);
		expect(suggested.length).toBeLessThanOrEqual(10);
		expect(JSON.stringify(refusal)).toContain("find_tools");
	});

	test("the orchestrator stays within the strict tool limit and find_tools adds no optional parameter", async () => {
		const { llm } = await start(["Done."]);
		const tools = llm.of("orchestrator")[0]?.tools ?? [];
		expect(tools.length).toBeLessThanOrEqual(PROVIDER_TOOL_LIMITS.strict_tools);
		const spec = tools.find((tool) => tool.name === "find_tools");
		expect(spec).toBeDefined();
		expect(optionals(spec?.input_schema ?? {})).toBe(0);
	});

	test("create_specialist points at find_tools instead of the instruction list", async () => {
		const { llm } = await start(["Done."]);
		const spec = llm
			.of("orchestrator")[0]
			?.tools.find((tool) => tool.name === "create_specialist");
		expect(spec?.description).not.toContain(
			"from the list in your instructions",
		);
		expect(spec?.description).toContain("find_tools");
	});
});
