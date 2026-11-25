// Two worlds (invariant 1) for the owner agent: the public side cannot reach its tools, its
// loop or its computer drivers; no tool or loop file can answer an approval; and the provider's
// tool limits hold for the orchestrator and for the largest specialist.
import { describe, expect, test } from "vitest";
import { OWNER_FOLDERS } from "../../scripts/import_boundaries/rules.js";
import { PROVIDER_TOOL_LIMITS } from "../../src/domain/owner_agent/tool_budget.js";
import { READY_MADE } from "../../src/owner/ready_made.js";
import {
	createOwnerRegistry,
	ORCHESTRATOR_TOOL_NAMES,
} from "../../src/tools/owner/index.js";
import { OFFICE_TOOLS } from "../../src/tools/owner/office_tools.js";
import { MAX_SPECIALIST_TOOLS } from "../../src/tools/owner/orchestration_tools.js";
import {
	RESALE_PHOTO_TOOLS,
	RESALE_TOOLS,
} from "../../src/tools/owner/resale_tools.js";
import {
	requirePublicRegistry,
	ToolRegistry,
} from "../../src/tools/registry.js";
import { transitiveImporters } from "../support/import_graph.js";

describe("the owner agent's walls", () => {
	test("nothing public reaches the owner registry, its loop, its services or its drivers", () => {
		// The import-boundary check holds the whole rule; these are the doors.
		for (const file of [
			"tools/owner/registry.ts",
			"owner/agent.ts",
			"services/owner/agent_approval_decision.ts",
			"adapters/computer/sandboxed_shell.ts",
			"adapters/practice/child.ts",
			"services/owner_day/unanswered.ts",
			"services/owner_day/facts.ts",
			"services/owner/facts_apply.ts",
			"services/owner/agent_schedules.ts",
			"config/business_file.ts",
		]) {
			const importers = transitiveImporters("src", `src/${file}`);
			expect(
				importers.filter((f) =>
					/^src\/(receptionist|tools\/public|simulator|voice_loop|http\/(?!admin))/.test(
						f,
					),
				),
				file,
			).toEqual([]);
		}
		for (const folder of [
			"adapters/computer",
			"adapters/skills",
			"adapters/photo_store",
			"adapters/stock_describer",
			"services/resale",
			"adapters/practice",
			"services/owner_day",
		])
			expect(OWNER_FOLDERS).toContain(folder);
	}, 240_000);

	test("only the owner's surface can answer an approval", () => {
		const importers = transitiveImporters(
			"src",
			"src/services/owner/agent_approval_decision.ts",
		);
		expect(
			importers.filter((f) =>
				/^src\/(tools|adapters|services|receptionist|domain)\//.test(f),
			),
		).toEqual([]);
		for (const file of [
			"agent.ts",
			"runner.ts",
			"compaction.ts",
			"model_turn.ts",
		])
			expect(importers).not.toContain(`src/owner/${file}`);
	});

	test("no page and no service but the owner's can write the business file", () => {
		const importers = transitiveImporters(
			"src",
			"src/services/owner/facts_apply.ts",
		);
		expect(
			importers.filter((f) => /^src\/(http|services|receptionist)\//.test(f)),
		).toEqual([]);
	}, 240_000);

	test("the public registry refuses an owner tool, and an owner registry is not a public one", () => {
		const owner = createOwnerRegistry();
		expect(() => requirePublicRegistry(owner as never)).toThrow();
		expect(
			() =>
				new ToolRegistry("public", [
					{ name: "x", scope: "owner", execute: () => undefined } as never,
				]),
		).toThrow();
	});

	test("no owner tool decides an approval or touches a login", () => {
		for (const name of createOwnerRegistry().names())
			expect(name).not.toMatch(
				/^(approve|decide|answer|login|set_login|claim)/,
			);
	});
});

describe("the provider's limits", () => {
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
	const weigh = (names: readonly string[]) => {
		const specs = createOwnerRegistry().specs(names);
		return {
			tools: specs.length,
			optional: specs.reduce((n, s) => n + optionals(s.input_schema), 0),
		};
	};

	test("the orchestrator fits", () => {
		const w = weigh(ORCHESTRATOR_TOOL_NAMES);
		expect(w.tools).toBeLessThanOrEqual(PROVIDER_TOOL_LIMITS.strict_tools);
		expect(w.optional).toBeLessThanOrEqual(
			PROVIDER_TOOL_LIMITS.optional_parameters,
		);
	});

	const unions = (schema: unknown): number => {
		if (schema === null || typeof schema !== "object") return 0;
		const own =
			"anyOf" in schema ||
			"oneOf" in schema ||
			Array.isArray((schema as { type?: unknown }).type)
				? 1
				: 0;
		return Object.values(schema).reduce((n, part) => n + unions(part), own);
	};

	test("every resale tool fits one specialist, beside its question to the owner", () => {
		const names = [...RESALE_TOOLS, ...RESALE_PHOTO_TOOLS].map((t) => t.name);
		expect(names.length).toBeLessThanOrEqual(MAX_SPECIALIST_TOOLS);
		const w = weigh([...names, "ask_owner"]);
		expect(w.tools).toBeLessThanOrEqual(PROVIDER_TOOL_LIMITS.strict_tools);
		expect(weigh(names).optional).toBe(0);
		expect(
			createOwnerRegistry()
				.specs(names)
				.reduce((n, s) => n + unions(s.input_schema), 0),
		).toBe(0);
	});

	test.each(READY_MADE.map((one) => [one.name, one.tools] as const))(
		"the ready-made %s fits, beside its question to the owner",
		(_, tools) => {
			expect(tools.length).toBeLessThanOrEqual(MAX_SPECIALIST_TOOLS);
			expect(new Set(tools).size).toBe(tools.length);
			const w = weigh([...tools, "ask_owner"]);
			expect(w.tools).toBe(tools.length + 1);
			expect(w.tools).toBeLessThanOrEqual(PROVIDER_TOOL_LIMITS.strict_tools);
			expect(w.optional).toBeLessThanOrEqual(
				PROVIDER_TOOL_LIMITS.optional_parameters,
			);
		},
	);

	test("the worst specialist the stockpile accepts fits: most tools, most optional parameters", () => {
		const grantable = createOwnerRegistry()
			.names()
			.filter((n) => !ORCHESTRATOR_TOOL_NAMES.includes(n))
			.map((name) => ({ name, optional: weigh([name]).optional }))
			.sort((a, b) => b.optional - a.optional)
			.slice(0, MAX_SPECIALIST_TOOLS)
			.map((t) => t.name);
		const w = weigh([...grantable, "ask_owner"]);
		expect(w.tools).toBeLessThanOrEqual(PROVIDER_TOOL_LIMITS.strict_tools);
		expect(w.optional).toBeLessThanOrEqual(
			PROVIDER_TOOL_LIMITS.optional_parameters,
		);
	});

	test("the office tools add no optional parameter, and each one's gate is declared", () => {
		for (const tool of OFFICE_TOOLS) {
			expect(weigh([tool.name]).optional, tool.name).toBe(0);
			expect(tool.scope).toBe("owner");
		}
		/* A specialist of office tools only, at its most, still fits. */
		const names = OFFICE_TOOLS.slice(0, MAX_SPECIALIST_TOOLS).map(
			(t) => t.name,
		);
		expect(weigh([...names, "ask_owner"]).tools).toBeLessThanOrEqual(
			PROVIDER_TOOL_LIMITS.strict_tools,
		);
	});
});
