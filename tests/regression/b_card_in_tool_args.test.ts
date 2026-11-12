import { expect, test } from "vitest";
import { leads, tasks, toolInvocations } from "../../src/db/schema.js";
import { CallHarness } from "../integration/tools/harness.js";

test("POC-6: a PAN in model tool arguments is stored unredacted in leads/tasks (only tool_invocations is redacted)", async () => {
	const h = await CallHarness.open();
	try {
		await h.tool("create_lead", {
			kind: "general",
			details: "pay with 4111 1111 1111 1111 exp 12/29",
		});
		await h.tool("request_callback", { reason: "card 4111111111111111" });
		console.log(
			"leads.details:",
			(await h.deps.db.select().from(leads))[0]?.details,
		);
		console.log(
			"tasks.body:",
			(await h.deps.db.select().from(tasks)).map((t) => t.body),
		);
		console.log(
			"tool_invocations.args:",
			JSON.stringify(
				(await h.deps.db.select().from(toolInvocations)).map((t) => t.args),
			),
		);
		expect(JSON.stringify(await h.deps.db.select().from(leads))).not.toContain(
			"4111",
		);
		// Added (regression copy): tasks too.
		expect(JSON.stringify(await h.deps.db.select().from(tasks))).not.toContain(
			"4111",
		);
	} finally {
		await h.deps.close();
	}
});
