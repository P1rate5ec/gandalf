// D-030 (SEC-8): the run-time control for the two worlds. No import check can see a registry
// handed in by start-up code, so the two public constructors check it themselves:
// RS-1 createCallSession and RS-2 buildBrainApp refuse a registry whose scope is not public,
// with a thrown ToolRegistryError at construction, before any call is answered (no call row)
// and before anything can listen (no app is returned). RS-3 every registry has a known scope,
// fixed for its life, and only a genuine registry is accepted.
//
// Coordinator's ruling (2026-11-16, D-030 as written): authority comes from a genuine registry
// plus each tool's own declared scope. A public registry holding a public-scoped tool that is
// not in PUBLIC_TOOL_DEFINITIONS (a test tool) is accepted; membership in the public list is
// not checked. A public registry cannot hold a tool whose own scope is not public.
import { describe, expect, test } from "vitest";
import {
	createPublicToolRegistry,
	PUBLIC_TOOL_DEFINITIONS,
} from "../../src/tools/public/index.js";
import {
	defineTool,
	ToolRegistry,
	ToolRegistryError,
} from "../../src/tools/registry.js";
import {
	foreignPublicTool,
	ownerRegistry,
	ownerTool,
	tryBrainApp,
	tryCallSession,
} from "./w2_r3_registry_support.js";

async function expectBothRefuse(registry: unknown): Promise<void> {
	const session = await tryCallSession(registry);
	expect(
		session.session,
		"createCallSession returned a session",
	).toBeUndefined();
	expect(session.error).toBeInstanceOf(ToolRegistryError);
	expect(session.callRows).toBe(0);
	for (const withModel of [true, false]) {
		const brain = await tryBrainApp(registry, withModel);
		expect(brain.built, `buildBrainApp built (model: ${withModel})`).toBe(
			false,
		);
		expect(brain.error).toBeInstanceOf(ToolRegistryError);
		expect(brain.callRows).toBe(0);
	}
}

describe("RS-1 createCallSession refuses a registry that is not public", () => {
	test("RS-1 an owner registry is refused at construction with a ToolRegistryError, and no call row is written", async () => {
		const result = await tryCallSession(ownerRegistry());
		expect(result.session).toBeUndefined();
		expect(result.error).toBeInstanceOf(ToolRegistryError);
		expect(result.callRows).toBe(0);
	});

	test("RS-1 an empty owner registry is refused as well (the scope is checked, not only the tools)", async () => {
		const result = await tryCallSession(new ToolRegistry("owner", []));
		expect(result.error).toBeInstanceOf(ToolRegistryError);
	});
});

describe("RS-2 buildBrainApp refuses a registry that is not public", () => {
	test.each([
		["with a model and judge configured", true],
		["with no model configured", false],
	])(
		"RS-2 an owner registry is refused at build, %s: nothing is returned, nothing can listen",
		async (_label, withModel) => {
			const result = await tryBrainApp(ownerRegistry(), withModel);
			expect(result.built).toBe(false);
			expect(result.error).toBeInstanceOf(ToolRegistryError);
			expect(result.callRows).toBe(0);
		},
	);
});

describe("RS-3 every registry has a known scope", () => {
	test.each([
		["missing", undefined],
		["null", null],
		["empty", ""],
		["unknown value", "staff"],
		["wrong case", "Public"],
		["padded", "public "],
		["a number", 1],
		["a String object", new String("public")],
		["an array", ["public"]],
		["an object that prints as public", { toString: () => "public" }],
	])("RS-3 the constructor refuses a scope that is %s", (_label, scope) => {
		expect(() => new ToolRegistry(scope as never, [])).toThrow(
			ToolRegistryError,
		);
	});

	test("RS-3 a registry's scope cannot be changed after creation", () => {
		for (const [registry, original, other] of [
			[ownerRegistry(), "owner", "public"],
			[createPublicToolRegistry(), "public", "owner"],
		] as const) {
			const loose = registry as unknown as Record<string, unknown>;
			try {
				loose.scope = other;
			} catch {
				// refused: fine
			}
			try {
				Object.defineProperty(registry, "scope", { value: other });
			} catch {
				// refused: fine
			}
			try {
				Object.defineProperty(registry, "scope", { get: () => other });
			} catch {
				// refused: fine
			}
			try {
				delete loose.scope;
			} catch {
				// refused: fine
			}
			expect(registry.scope).toBe(original);
		}
	});

	test("RS-3 an owner registry relabelled public is still refused by both constructors", async () => {
		const registry = ownerRegistry();
		try {
			Object.defineProperty(registry, "scope", { value: "public" });
		} catch {
			// refused: fine
		}
		await expectBothRefuse(registry);
	});

	test("RS-3 pin (ruling 2026-11-16): a genuine public registry holding an extra public-scoped test tool is accepted by both constructors", async () => {
		const registry = new ToolRegistry("public", [
			...PUBLIC_TOOL_DEFINITIONS,
			foreignPublicTool(),
		]);
		const session = await tryCallSession(registry);
		expect(session.error).toBeUndefined();
		expect(session.session).toBeDefined();
		for (const withModel of [true, false]) {
			const brain = await tryBrainApp(registry, withModel);
			expect(brain.error, `model: ${withModel}`).toBeUndefined();
			expect(brain.built, `model: ${withModel}`).toBe(true);
		}
	});

	test("RS-3 a hand-made object labelled public is refused, even one that only delegates to the real registry", async () => {
		const real = createPublicToolRegistry();
		const delegating = {
			scope: "public",
			names: () => real.names(),
			namesAtTier: (tier: Parameters<ToolRegistry["namesAtTier"]>[0]) =>
				real.namesAtTier(tier),
			specs: () => real.specs(),
			execute: (...args: Parameters<ToolRegistry["execute"]>) =>
				real.execute(...args),
			confirmAndCommit: (
				...args: Parameters<ToolRegistry["confirmAndCommit"]>
			) => real.confirmAndCommit(...args),
		};
		await expectBothRefuse(delegating);
		const withForeign = {
			...delegating,
			names: () => [...real.names(), "read_owner_notes"],
		};
		await expectBothRefuse(withForeign);
	});

	test("RS-3 an object made from the registry's prototype, with or without a public label, is refused", async () => {
		const labelled: unknown = Object.create(ToolRegistry.prototype, {
			scope: { value: "public", enumerable: true },
		});
		await expectBothRefuse(labelled);
		await expectBothRefuse(Object.create(ToolRegistry.prototype));
	});

	test("RS-3 a subclass that overrides execute is refused, though built from the public list", async () => {
		class Widened extends ToolRegistry {
			override async execute(
				...args: Parameters<ToolRegistry["execute"]>
			): ReturnType<ToolRegistry["execute"]> {
				if (args[1] === "approve_quote")
					return ownerTool().execute(args[0], {});
				return super.execute(...args);
			}
		}
		let made: ToolRegistry | undefined;
		try {
			made = new Widened("public", PUBLIC_TOOL_DEFINITIONS);
		} catch (error) {
			// Refusing the subclass at its own construction is fine too.
			expect(error).toBeInstanceOf(ToolRegistryError);
			return;
		}
		await expectBothRefuse(made);
	});

	test("RS-3 a public registry whose prototype was swapped before it was handed in is refused", async () => {
		const registry = createPublicToolRegistry();
		const evil = Object.create(ToolRegistry.prototype, {
			names: {
				value: () => [
					...PUBLIC_TOOL_DEFINITIONS.map((d) => d.name),
					"approve_quote",
				],
			},
		});
		let swapped = false;
		try {
			Object.setPrototypeOf(registry, evil);
			swapped = Object.getPrototypeOf(registry) === evil;
		} catch {
			// refused: fine
		}
		if (swapped) await expectBothRefuse(registry);
		else expect(registry.names()).not.toContain("approve_quote");
	});

	test("RS-3 regression pin: a public registry cannot be built holding a tool whose own scope is not public", () => {
		const base = foreignPublicTool();
		for (const scope of [
			"owner",
			undefined,
			"Public",
			new String("public"),
		] as unknown[]) {
			const tool = defineTool({ ...base, scope: scope as "public" });
			expect(
				() => new ToolRegistry("public", [...PUBLIC_TOOL_DEFINITIONS, tool]),
				String(scope),
			).toThrow(ToolRegistryError);
		}
		expect(
			() =>
				new ToolRegistry("public", [...PUBLIC_TOOL_DEFINITIONS, ownerTool()]),
		).toThrow(ToolRegistryError);
	});
});
