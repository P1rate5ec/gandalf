// Task 6, H4 (invariant 7: never lose the lead). Caller details the caller confirmed
// but whose commit then failed are kept at the end of the call exactly as unconfirmed
// details are: stored flagged unverified, with the review task. Task 13's
// settleUnfinishedAction leaves `failed` rows alone, so the proof lives here.
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { contacts, pendingActions, tasks } from "../../../src/db/schema.js";
import { PUBLIC_TOOL_DEFINITIONS } from "../../../src/tools/public/index.js";
import { saveCallerDetailsTool } from "../../../src/tools/public/save_caller_details.js";
import { defineTool, ToolRegistry } from "../../../src/tools/registry.js";
import {
	auditActions,
	collect,
	type Harness,
	openSession,
	played,
	sayLatestReadBack,
	tools,
} from "./support.js";

const DETAILS = { full_name: "Ana Lima", phone: "416 555 0101" };
const CA = { locale: { default_country: "CA" } };

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** The public registry, with a save_caller_details whose commit always throws. */
function registryWithFailingSave(): ToolRegistry {
	const failingSave = defineTool({
		...saveCallerDetailsTool,
		commit: async () => {
			throw new Error("database write failed");
		},
	});
	return new ToolRegistry(
		"public",
		PUBLIC_TOOL_DEFINITIONS.map((definition) =>
			definition.name === "save_caller_details" ? failingSave : definition,
		),
	);
}

describe("details are not lost when their commit fails (H4)", () => {
	it("a confirmed save_caller_details whose commit failed is stored unverified with the review task at call end", async () => {
		h = await openSession({
			config: CA,
			registry: registryWithFailingSave(),
			steps: [
				tools({ id: "s1", name: "save_caller_details", args: DETAILS }),
				sayLatestReadBack(),
				{ events: say("Sorry, let me note that for the team.") },
			],
		});
		await collect(h.session.greet());
		await played(
			h,
			await collect(
				h.session.handleInput({
					kind: "speech",
					text: "I'm Ana Lima, four one six five five five zero one zero one",
				}),
			),
		);
		await collect(h.session.handleInput({ kind: "dtmf", digits: "1" }));
		// Setup guard: the caller confirmed and the commit was attempted.
		expect(await auditActions(h)).toContain("action_confirmed");
		await h.session.end("caller_hangup");

		const rows = await h.db.select().from(contacts);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.fullName).toBe("Ana Lima");
		expect(rows[0]?.nameVerifiedAt).toBeNull();
		expect(rows[0]?.phoneVerifiedAt).toBeNull();
		const review = await h.db
			.select()
			.from(tasks)
			.where(
				and(
					eq(tasks.kind, "review_unverified"),
					eq(tasks.title, "Review unconfirmed caller details"),
				),
			);
		expect(review).toHaveLength(1);
		const [action] = await h.db
			.select()
			.from(pendingActions)
			.where(eq(pendingActions.toolName, "save_caller_details"));
		expect(action?.status).toBe("failed");
	});
});
