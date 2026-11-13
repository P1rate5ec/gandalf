// Wave 2 task 12, fix round 1 (ruling K): closeAction is the only way to decline. A confirmation
// with source dtmf and digits "2" is refused dtmf_invalid like any digits other than "1", and
// writes nothing to the action: no terminal `declined` (a second writer of `declined`, with
// another result shape and audit, would be a trap for task 13's settling).
import { and, eq } from "drizzle-orm";
import { afterEach, expect, test } from "vitest";
import { auditEvents } from "../../../src/db/schema.js";
import { CallHarness } from "./harness.js";

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

test('a dtmf confirmation with digits "2" is refused dtmf_invalid and leaves the action proposed', async () => {
	h = await CallHarness.open();
	await h.callerSays("my name is Ana");
	const proposed = await h.tool("save_caller_details", { full_name: "Ana" });
	const id = String(proposed.data?.confirmation_id);
	await h.callerPresses("2");
	// Precondition: heard, after a caller turn; a "1" here would confirm.
	const before = await h.actionRow(id);
	expect(before.status).toBe("proposed");
	expect(before.readBackSpokenAt).not.toBeNull();
	expect(
		await h.registry.confirmAndCommit(await h.ctx(), {
			action_id: id,
			source: "dtmf",
			dtmf_digits: "2",
		}),
	).toEqual({ status: "refused", code: "dtmf_invalid" });
	const after = await h.actionRow(id);
	expect(after.status).toBe("proposed");
	expect(after.result).toBeNull();
	expect(after.resolvedAt).toBeNull();
	const refused = await h.deps.db
		.select()
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.callId, h.callId),
				eq(auditEvents.action, "action_refused"),
			),
		);
	expect(refused.map((a) => a.data)).toEqual([
		{ code: "dtmf_invalid", source: "dtmf" },
	]);
	const actions = await h.auditActions();
	expect(actions).not.toContain("action_declined");
	expect(actions).not.toContain("action_confirmed");
	// The positive control: the same action is still decided by keypad 1.
	expect(await h.dtmf("1")).toMatchObject({
		kind: "committed",
		result: { status: "ok" },
	});
});
