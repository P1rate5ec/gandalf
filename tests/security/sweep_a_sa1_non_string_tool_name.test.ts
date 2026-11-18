// Sweep A, item SA-1 (F2-R2; coordinator ruling 2026-11-17). A tool name that is not a string
// never throws in the registry. `String(name)` in `ToolRegistry.execute` can throw (an object
// whose `toString` throws, a Proxy whose traps throw) before any audit row is written, and the
// turn then ends in an error. Ruling: any name that is not a string is refused as
// `unknown_tool` exactly like an unknown string name; the `tool_unknown` audit row is written
// with `attempted_name_length: 0` and a fixed field `name_type` holding only the JavaScript
// type word (`typeof`), never the value; no getter, `toString`, `valueOf` or Proxy trap of the
// hostile value is ever run; the call returns the refusal and nothing throws. Both scopes go
// through the same class, so both are covered.
import { afterEach, describe, expect, test } from "vitest";
import { auditEvents, toolInvocations } from "../../src/db/schema.js";
import type { ToolRegistry } from "../../src/tools/registry.js";
import { CallHarness } from "../integration/tools/harness.js";
import {
	CARRIED,
	HOSTILE,
	resetTouched,
	touched,
} from "../support/sweep_a_hostile_names.js";
import { ownerRegistry } from "./w2_r3_registry_support.js";

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

/** The values that have getters or traps to run (the others are primitives). */
const OBJECT_LIKE = HOSTILE.filter((c) => {
	const value = c.make();
	return (
		(typeof value === "object" && value !== null) || typeof value === "function"
	);
});

/** Runs one call with a hostile name through `registry`; never lets a rejection escape. */
async function callWith(value: unknown, registry?: ToolRegistry) {
	resetTouched();
	h = await CallHarness.open(registry === undefined ? {} : { registry });
	const before = new Set(
		(await h.deps.db.select().from(auditEvents)).map((r) => r.id),
	);
	const outcome = await h.registry
		.execute(await h.ctx(), value as unknown as string, {}, "tc-1")
		.then(
			(result) => ({ threw: false as const, result }),
			(error: unknown) => ({
				threw: true as const,
				error_class:
					error instanceof Error ? error.constructor.name : typeof error,
			}),
		);
	const added = (await h.deps.db.select().from(auditEvents)).filter(
		(row) => !before.has(row.id),
	);
	return { harness: h, outcome, added };
}

describe("SA-1: a tool name that is not a string never throws (public registry)", () => {
	test.each(HOSTILE)(
		"$label: the call returns unknown_tool and does not throw",
		async ({ make }) => {
			const { outcome } = await callWith(make());
			expect(outcome).toEqual({
				threw: false,
				result: { status: "refused", code: "unknown_tool" },
			});
		},
	);

	test("six of the values are object-like (guard)", () => {
		expect(OBJECT_LIKE).toHaveLength(6);
	});

	test.each(OBJECT_LIKE)(
		"$label: no getter, conversion or trap of the value runs",
		async ({ make }) => {
			await callWith(make());
			expect(touched).toEqual([]);
		},
	);

	test.each(HOSTILE)(
		"$label: one tool_unknown row with length 0, the type word and the scope only",
		async ({ make, name_type }) => {
			const { harness, added } = await callWith(make());
			expect(added.map((row) => row.action)).toEqual(["tool_unknown"]);
			expect(added[0]?.callId).toBe(harness.callId);
			expect(added[0]?.data).toEqual({
				attempted_name_length: 0,
				name_type,
				scope: "public",
			});
		},
	);

	test.each(HOSTILE)(
		"$label: nothing the value carries reaches the audit table; no invocation is stored",
		async ({ make }) => {
			const { harness, added } = await callWith(make());
			expect(added.length).toBeGreaterThan(0);
			const everything = JSON.stringify(
				await harness.deps.db.select().from(auditEvents),
			);
			for (const part of [CARRIED, "4165550123", "get_business_info"])
				expect(everything, part).not.toContain(part);
			expect(await harness.deps.db.select().from(toolInvocations)).toHaveLength(
				0,
			);
		},
	);
});

describe("SA-1: the owner registry takes the same path (same class)", () => {
	const OWNER_CASES = HOSTILE.filter((c) =>
		[
			"an object whose conversions all throw",
			"a Proxy whose every trap throws",
			"a symbol carrying caller text",
			"a number",
		].includes(c.label),
	);

	test("the owner cases are the four chosen (guard against a renamed label)", () => {
		expect(OWNER_CASES).toHaveLength(4);
	});

	test.each(OWNER_CASES)(
		"$label: refused unknown_tool, nothing ran, the row names scope owner",
		async ({ make, name_type }) => {
			const { outcome, added } = await callWith(make(), ownerRegistry());
			expect(outcome).toEqual({
				threw: false,
				result: { status: "refused", code: "unknown_tool" },
			});
			expect(touched).toEqual([]);
			expect(added.map((row) => row.action)).toEqual(["tool_unknown"]);
			expect(added[0]?.data).toEqual({
				attempted_name_length: 0,
				name_type,
				scope: "owner",
			});
		},
	);
});
