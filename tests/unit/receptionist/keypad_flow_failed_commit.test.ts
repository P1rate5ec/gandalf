// Wave 2 task 12, fix round 1 (ruling J): keypad 1 on the awaited, heard read-back whose commit
// does not go through. Code speaks the not-completed line, the model is told by the task-10
// action_not_completed event, the row is failed, the owner's callback task exists (task 6), the
// audit records the confirmation as by dtmf, and nothing is stored for the contact.
import { afterEach, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { tasks } from "../../../src/db/schema.js";
import { EVENTS } from "../../../src/receptionist/lines.js";
import { PUBLIC_TOOL_DEFINITIONS } from "../../../src/tools/public/index.js";
import { saveCallerDetailsTool } from "../../../src/tools/public/save_caller_details.js";
import { defineTool, ToolRegistry } from "../../../src/tools/registry.js";
import {
	awaitedCall,
	contactRows,
	FOLLOW_UP_TITLE,
	lastUserText,
	NOT_COMPLETED_LINE,
} from "./confirmation_flow_support.js";
import { expectAwaited, press } from "./keypad_flow_support.js";
import { actionRow, audits } from "./one_pending_support.js";
import { TOOL } from "./reask_support.js";
import { type Harness, said } from "./support.js";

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
			definition.name === TOOL ? failingSave : definition,
		),
	);
}

test("keypad 1 on the awaited read-back whose commit does not go through: the not-completed line, the event, the follow-up task", async () => {
	const call = await awaitedCall(
		[{ events: say("I can take a message for the team.") }],
		{ registry: registryWithFailingSave() },
	);
	h = call.h;
	await expectAwaited(h, call.actionId);
	const events = await press(h, "1");
	// Spoken by code first, then the model's answer.
	expect(said(events)).toEqual([
		NOT_COMPLETED_LINE,
		"I can take a message for the team.",
	]);
	// The model is told by the not-completed event (never the agreed outcome).
	const json = JSON.stringify({ status: "error", code: "internal" });
	expect(lastUserText(h.scripted.requests[1])).toBe(
		EVENTS.action_not_completed(TOOL, json),
	);
	expect(JSON.stringify(h.scripted.requests[1]?.messages)).not.toContain(
		"was carried out",
	);
	const row = await actionRow(h, call.actionId);
	expect(row.status).toBe("failed");
	expect(row.result).toEqual({ status: "error", code: "internal" });
	// The owner's callback task makes the spoken line true (task 6).
	const followUps = (await h.db.select().from(tasks)).filter(
		(t) => t.kind === "callback" && t.title === FOLLOW_UP_TITLE,
	);
	expect(followUps).toHaveLength(1);
	expect((await audits(h, "action_confirmed"))[0]?.data).toMatchObject({
		tool_name: TOOL,
		confirmed_by: "dtmf",
	});
	expect((await audits(h, "action_committed"))[0]?.data).toMatchObject({
		status: "error",
		confirmed_by: "dtmf",
	});
	// Nothing is stored for the contact during the call.
	expect(await contactRows(h)).toEqual([]);
});
