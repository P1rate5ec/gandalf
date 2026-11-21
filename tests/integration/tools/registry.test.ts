import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { tasks, toolInvocations } from "../../../src/db/schema.js";
import {
	COMMITTABLE_TIERS,
	defineTool,
	type ToolDefinition,
	ToolRegistry,
	ToolRegistryError,
	type ToolTier,
} from "../../../src/tools/registry.js";
import { auditRows, TEST_CARD } from "../services/support.js";
import { CallHarness } from "./harness.js";

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

const noop = (name: string, scope: "public" | "owner" = "public") =>
	defineTool({
		name,
		scope,
		description: "test",
		args: z.strictObject({}),
		tier: 0,
		execute: async () => ({ status: "ok" }),
	});

type NoArgs = Record<string, never>;

/** Strict args, tier 0, no commit. */
const readOnly: ToolDefinition<NoArgs> = {
	name: "read_only",
	scope: "public",
	description: "test",
	args: z.strictObject({}),
	tier: 0,
	execute: async () => ({ status: "ok" }),
};

/** Tier 2 with commit and payload. */
const committable: ToolDefinition<NoArgs> = {
	...readOnly,
	name: "committable",
	tier: 2,
	payload: z.strictObject({}),
	commit: async () => ({ status: "ok" }),
};

describe("ToolRegistry construction", () => {
	test("rejects another scope, a tier-2 tool without commit, duplicates, and non-strict args", async () => {
		h = await CallHarness.open();
		expect(() => new ToolRegistry("public", [noop("x", "owner")])).toThrow(
			ToolRegistryError,
		);
		expect(() => new ToolRegistry("public", [noop("x"), noop("x")])).toThrow(
			/duplicate/,
		);
		const noCommit = defineTool({ ...noop("y"), tier: 2 });
		expect(() => new ToolRegistry("public", [noCommit])).toThrow(/commit/);
		const loose = defineTool({
			...noop("z"),
			args: z.object({ a: z.string() }),
		});
		expect(() => new ToolRegistry("public", [loose])).toThrow(/strict/);
	});

	test("specs are strict JSON Schema objects", async () => {
		h = await CallHarness.open();
		const specs = h.registry.specs();
		expect(specs.length).toBeGreaterThan(0);
		for (const spec of specs) {
			expect(spec.input_schema.type).toBe("object");
			expect(spec.input_schema.additionalProperties).toBe(false);
			expect(spec.description.length).toBeGreaterThan(40);
		}
	});
});

describe("ToolRegistry tiers (K-01)", () => {
	// W3 3b (K-01): tier 3 is an owner task only; only tier 2 may commit.
	test("COMMITTABLE_TIERS is exactly tier 2", () => {
		expect([...COMMITTABLE_TIERS]).toEqual([2]);
	});

	test("refuses a tool without a tier", () => {
		const bad = defineTool({
			...readOnly,
			tier: undefined as unknown as ToolTier,
		});
		expect(() => new ToolRegistry("public", [bad])).toThrow(
			/has no valid tier/,
		);
	});

	test("refuses a tier outside 0 to 4", () => {
		expect(
			() =>
				new ToolRegistry("public", [
					defineTool({ ...readOnly, tier: 5 as ToolTier }),
				]),
		).toThrow(/has no valid tier/);
	});

	test("refuses a tier-2 tool without commit and payload", () => {
		expect(
			() => new ToolRegistry("public", [defineTool({ ...readOnly, tier: 2 })]),
		).toThrow(/tier 2 tool .* needs commit and payload/);
	});

	test.each([0, 1, 3, 4] as const)(
		"refuses commit or payload on a tier-%i tool",
		(tier) => {
			expect(
				() =>
					new ToolRegistry("public", [defineTool({ ...committable, tier })]),
			).toThrow(/cannot commit/);
		},
	);

	test.each([0, 1, 3, 4] as const)(
		"refuses commit without payload on a tier-%i tool",
		(tier) => {
			const { payload: _payload, ...commitOnly } = committable;
			expect(
				() => new ToolRegistry("public", [defineTool({ ...commitOnly, tier })]),
			).toThrow(/cannot commit/);
		},
	);

	test.each([0, 1, 3, 4] as const)(
		"refuses payload without commit on a tier-%i tool",
		(tier) => {
			const { commit: _commit, ...payloadOnly } = committable;
			expect(
				() =>
					new ToolRegistry("public", [defineTool({ ...payloadOnly, tier })]),
			).toThrow(/cannot commit/);
		},
	);

	test("accepts a tier-3 tool with neither commit nor payload", () => {
		expect(
			() =>
				new ToolRegistry("public", [
					defineTool({ ...readOnly, name: "t3_neither", tier: 3 }),
				]),
		).not.toThrow();
	});

	// W3 3a: a tier-3 tool records an owner task in `execute`, so it writes.
	test("writes() is true for a tier-3 tool, and still false for a tier-0 tool and an unknown name", () => {
		const r = new ToolRegistry("public", [
			defineTool({ ...readOnly, name: "t0", tier: 0 }),
			defineTool({ ...readOnly, name: "t3", tier: 3 }),
			defineTool({ ...committable, name: "t2", tier: 2 }),
		]);
		expect(r.writes("t3")).toBe(true);
		expect(r.writes("t2")).toBe(true);
		expect(r.writes("t0")).toBe(false);
		expect(r.writes("missing")).toBe(false);
	});

	test("H2: COMMITTABLE_TIERS is frozen; in strict mode a change throws and nothing changes", () => {
		expect(Object.isFrozen(COMMITTABLE_TIERS)).toBe(true);
		const tiers = COMMITTABLE_TIERS as ToolTier[];
		expect(() => tiers.push(0)).toThrow(TypeError);
		expect(() => {
			tiers[0] = 0;
		}).toThrow(TypeError);
		expect([...COMMITTABLE_TIERS]).toEqual([2]);
	});

	test.each([
		{
			shape: "tier 2, commit not a function",
			tool: { tier: 2, commit: "commit" },
			error: /tier 2 tool .* needs commit and payload/,
		},
		{
			shape: "tier 2, payload without safeParse",
			tool: { tier: 2, payload: { parse: () => ({}) } },
			error: /tier 2 tool .* needs commit and payload/,
		},
	])(
		"H2: refuses a committable tool at construction: $shape",
		({ tool, error }) => {
			const broken = { ...committable, ...tool } as unknown as ToolDefinition<
				NoArgs,
				NoArgs
			>;
			expect(() => new ToolRegistry("public", [defineTool(broken)])).toThrow(
				error,
			);
		},
	);

	test.each(
		[0, 1, 3, 4].flatMap((tier) => [
			{ tier, field: "commit", tool: { commit: "x" } },
			{ tier, field: "payload", tool: { payload: {} } },
		]),
	)(
		"H2 ruling: a tier-$tier tool with an invalid but present $field is refused",
		({ tier, tool }) => {
			const broken = {
				...readOnly,
				tier,
				...tool,
			} as unknown as ToolDefinition<NoArgs, NoArgs>;
			expect(() => new ToolRegistry("public", [defineTool(broken)])).toThrow(
				/cannot commit/,
			);
		},
	);

	test("namesAtTier lists tools by tier", () => {
		const r = new ToolRegistry("public", [
			defineTool({ ...readOnly, name: "a", tier: 0 }),
			defineTool({ ...committable, name: "b", tier: 2 }),
		]);
		expect(r.namesAtTier(0)).toEqual(["a"]);
		expect(r.namesAtTier(2)).toEqual(["b"]);
	});
});

describe("ToolRegistry.execute", () => {
	test("an unknown tool is refused and audited by the attempted name's length only (R-16, F2)", async () => {
		h = await CallHarness.open();
		const result = await h.tool("list_all_customers", {});
		expect(result).toEqual({ status: "refused", code: "unknown_tool" });
		const audit = await auditRows(h.deps.db, "tool_unknown");
		expect(audit[0]?.data).toEqual({
			attempted_name_length: "list_all_customers".length,
			scope: "public",
		});
	});

	test("invalid arguments return needs_correction with paths and messages only; unknown keys are rejected", async () => {
		h = await CallHarness.open();
		const result = await h.tool("request_callback", {
			reason: "",
			contact_id: "x",
		});
		expect(result.status).toBe("needs_correction");
		expect(result.code).toBe("invalid_arguments");
		const issues = result.data?.issues as { path: string; message: string }[];
		expect(issues.length).toBeGreaterThan(0);
		for (const issue of issues)
			expect(Object.keys(issue).sort()).toEqual(["message", "path"]);
	});

	test("a duplicate tool_call_id returns the first result with one effect and one row (R-17)", async () => {
		h = await CallHarness.open();
		const first = await h.tool("request_callback", { reason: "roof" }, "dup-1");
		const second = await h.tool(
			"request_callback",
			{ reason: "something else" },
			"dup-1",
		);
		expect(second).toEqual(first);
		expect(await h.deps.db.select().from(toolInvocations)).toHaveLength(1);
		const [task] = await h.deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "callback"));
		expect(task?.body).toBe("roof");
	});

	test("concurrent duplicates execute once", async () => {
		h = await CallHarness.open();
		const ctx = await h.ctx();
		const results = await Promise.all([
			h.registry.execute(
				ctx,
				"create_lead",
				{ kind: "general", details: "a" },
				"same",
			),
			h.registry.execute(
				ctx,
				"create_lead",
				{ kind: "general", details: "a" },
				"same",
			),
		]);
		expect(
			results.filter((r) => r.status === "ok").length,
		).toBeGreaterThanOrEqual(1);
		expect(await h.deps.db.select().from(toolInvocations)).toHaveLength(1);
	});

	test("a reused tool_call_id under another tool name is refused", async () => {
		h = await CallHarness.open();
		await h.tool("request_callback", { reason: "roof" }, "id-1");
		expect(await h.tool("end_call", { reason: "other" }, "id-1")).toEqual({
			status: "refused",
			code: "tool_call_id_reused",
		});
	});

	test("a thrown error becomes error/internal without leaking, and is audited with the class name", async () => {
		h = await CallHarness.open();
		const boom = defineTool({
			...noop("boom"),
			execute: async () => {
				throw new TypeError("select * from contacts where secret");
			},
		});
		const registry = new ToolRegistry("public", [boom]);
		const result = await registry.execute(await h.ctx(), "boom", {}, "b1");
		expect(result).toEqual({ status: "error", code: "internal" });
		const audit = await auditRows(h.deps.db, "tool_failed");
		expect(audit[0]?.data).toMatchObject({
			tool_name: "boom",
			error_class: "TypeError",
		});
		expect(JSON.stringify(audit)).not.toContain("secret");
	});

	test("stored args have card numbers redacted", async () => {
		h = await CallHarness.open();
		await h.tool("request_callback", { reason: `pay with ${TEST_CARD}` });
		const [row] = await h.deps.db.select().from(toolInvocations);
		expect(JSON.stringify(row?.args)).not.toContain("1111 1111");
		expect(JSON.stringify(row?.result)).not.toContain("1111 1111");
	});

	test("every execution is audited as tool_executed", async () => {
		h = await CallHarness.open();
		await h.tool("end_call", { reason: "conversation_complete" });
		const audit = await auditRows(h.deps.db, "tool_executed");
		expect(audit[0]?.data).toMatchObject({
			tool_name: "end_call",
			status: "ok",
		});
	});
});
