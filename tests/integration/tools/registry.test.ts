import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { tasks, toolInvocations } from "../../../src/db/schema.js";
import {
	defineTool,
	ToolRegistry,
	ToolRegistryError,
} from "../../../src/tools/registry.js";
import { auditRows, TEST_CARD } from "../services/support.js";
import { CallHarness } from "./harness.js";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

const noop = (name: string, scope: "public" | "owner" = "public") =>
	defineTool({
		name,
		scope,
		description: "test",
		args: z.strictObject({}),
		consequential: false,
		execute: async () => ({ status: "ok" }),
	});

describe("ToolRegistry construction", () => {
	test("rejects another scope, a consequential tool without commit, duplicates, and non-strict args", async () => {
		h = await CallHarness.open();
		expect(() => new ToolRegistry("public", [noop("x", "owner")])).toThrow(
			ToolRegistryError,
		);
		expect(() => new ToolRegistry("public", [noop("x"), noop("x")])).toThrow(
			/duplicate/,
		);
		const noCommit = defineTool({ ...noop("y"), consequential: true });
		expect(() => new ToolRegistry("public", [noCommit])).toThrow(/commit/);
		const loose = defineTool({
			...noop("z"),
			args: z.object({ a: z.string() }),
		});
		expect(() => new ToolRegistry("public", [loose])).toThrow(/strict/);
	});

	test("specs are strict JSON Schema objects", async () => {
		h = await CallHarness.open();
		for (const spec of h.registry.specs()) {
			expect(spec.input_schema.type).toBe("object");
			expect(spec.input_schema.additionalProperties).toBe(false);
			expect(spec.description.length).toBeGreaterThan(40);
		}
	});
});

describe("ToolRegistry.execute", () => {
	test("an unknown tool is refused and audited with the attempted name (R-16)", async () => {
		h = await CallHarness.open();
		const result = await h.tool("list_all_customers", {});
		expect(result).toEqual({ status: "refused", code: "unknown_tool" });
		const audit = await auditRows(h.deps.db, "tool_unknown");
		expect(audit[0]?.data).toMatchObject({
			attempted_name: "list_all_customers",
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
