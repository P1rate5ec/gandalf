// Task 4 (K-02), public tool outcome lines. Kept beside public_tools.test.ts, which is
// already past the file-size limit: create_lead's outcome line, and the registry's
// fallback line for a commit result without `speak` or a commit that throws.
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { proposeAction } from "../../../src/tools/public/common.js";
import { PUBLIC_TOOL_DEFINITIONS } from "../../../src/tools/public/index.js";
import { defineTool, ToolRegistry } from "../../../src/tools/registry.js";
import { CallHarness } from "./harness.js";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

/** A tier-2 test tool: proposes a fixed read-back; its commit is given. */
function committing(name: string, commit: () => Promise<{ status: "ok" }>) {
	return defineTool({
		name,
		scope: "public",
		description: "A test tool that proposes and then commits.",
		args: z.strictObject({}),
		tier: 2,
		payload: z.strictObject({}),
		async execute(ctx) {
			return proposeAction(ctx, name, {}, "I'll do the test thing.");
		},
		commit,
	});
}

const registry = new ToolRegistry("public", [
	...PUBLIC_TOOL_DEFINITIONS,
	committing("test_commit_ok", async () => ({ status: "ok" })),
	committing("test_commit_throws", async () => {
		throw new Error("commit failed");
	}),
]);

describe("create_lead outcome line", () => {
	test("create_lead speaks that it was passed to the team only when the lead is created", async () => {
		h = await CallHarness.open();
		const created = await h.tool("create_lead", {
			kind: "construction",
			job_type: "deck",
		});
		expect(created).toMatchObject({
			status: "ok",
			data: { updated: false },
			speak: "I've passed that to the team.",
		});
		// The update repeats job_type and adds the location. (D-026: a follow-up may also omit
		// job_type once the stored lead has one; public_tools.test.ts covers both cases.)
		const updated = await h.tool("create_lead", {
			kind: "construction",
			job_type: "deck",
			location_text: "Toronto",
		});
		expect(updated).toMatchObject({ status: "ok", data: { updated: true } });
		expect(updated).not.toHaveProperty("speak");
	});
});

describe("registry fallback outcome line", () => {
	test("a commit that returns ok with no speak is announced as done", async () => {
		h = await CallHarness.open({ registry });
		expect(await h.proposeAndConfirm("test_commit_ok", {})).toEqual({
			status: "ok",
			speak: "That's done.",
		});
	});

	test("a commit that throws is announced as not completed", async () => {
		h = await CallHarness.open({ registry });
		expect(await h.proposeAndConfirm("test_commit_throws", {})).toEqual({
			status: "error",
			code: "internal",
			speak:
				"I'm sorry, that didn't go through. Someone from the team will follow up with you.",
		});
	});
});
