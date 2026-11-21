// Task 6 (K-06) at the registry: what its `run` refuses, the heard-read-back gate,
// H1 (a spoken "someone will follow up" is backed by a task written in the same
// transaction) and H2 (a built registry cannot be changed through its definitions).
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { tasks } from "../../../src/db/schema.js";
import { bookAppointment } from "../../../src/services/booking.js";
import { propose } from "../../../src/services/pending_actions.js";
import { OUTCOME } from "../../../src/tools/outcome_lines.js";
import {
	defineTool,
	ToolRegistry,
	type ToolResult,
} from "../../../src/tools/registry.js";
import {
	confirmDetailsOnCall,
	contactIdOfCall,
} from "../../support/confirmed_details.js";
import type { HookedDatabase } from "../../support/hooked_db.js";
import type { CallHarness } from "../tools/harness.js";
import {
	FOLLOW_UP_TITLE,
	insertsTask,
	openHooked,
	PROBE,
	PROBE_VALUE,
	type ProbeMode,
	probeDefinition,
	probeRegistry,
	proposeHeard,
} from "./action_commit_support.js";
import { SCHEDULING_CONFIG } from "./support.js";

let opened: HookedDatabase[] = [];
afterEach(async () => {
	for (const hooked of opened) await hooked.close();
	opened = [];
});

async function open(
	registry?: ToolRegistry,
	config?: unknown,
): Promise<{ h: CallHarness; hooked: HookedDatabase }> {
	const out = await openHooked({
		...(registry !== undefined ? { registry } : {}),
		...(config !== undefined ? { config } : {}),
	});
	opened.push(out.hooked);
	return out;
}

const keypadOne = (h: CallHarness, action_id: string) =>
	h.ctx().then((ctx) =>
		h.registry.confirmAndCommit(ctx, {
			action_id,
			source: "dtmf",
			dtmf_digits: "1",
		}),
	);

/** Follow-up tasks of the H1 rule for this call. */
async function followUps(h: CallHarness) {
	return h.deps.db
		.select()
		.from(tasks)
		.where(and(eq(tasks.callId, h.callId), eq(tasks.title, FOLLOW_UP_TITLE)));
}

/**
 * H1 both ways: a task exists exactly when the result speaks OUTCOME.not_completed.
 * With `required` (J2), the line and the task with that tool and outcome must both exist.
 */
async function expectFollowUpMatchesSpeak(
	h: CallHarness,
	result: ToolResult,
	required?: { tool: string; outcome: string },
): Promise<void> {
	if (required !== undefined) {
		expect(result.speak).toBe(OUTCOME.not_completed);
		const found = await followUps(h);
		expect(found).toHaveLength(1);
		expect(found[0]).toMatchObject({
			kind: "callback",
			body: `Tool: ${required.tool}. Outcome: ${required.outcome}. Call: ${h.callId}.`,
		});
		return;
	}
	const promised = result.speak === OUTCOME.not_completed;
	expect(await followUps(h)).toHaveLength(promised ? 1 : 0);
}

/** Proposes `tool_name` with `payload` through the service, reports it heard, caller presses 1. */
async function proposeRaw(
	h: CallHarness,
	tool_name: string,
	payload: Record<string, unknown>,
): Promise<string> {
	const read_back = "Probe read-back for the test.";
	const { action_id } = await propose(h.deps, {
		call_id: h.callId,
		tool_name,
		payload,
		read_back,
	});
	await h.spoken(read_back);
	await h.callerPresses("1");
	return action_id;
}

describe("the registry's run (K-06)", () => {
	test("a tool whose tier is not committable is refused not_committable and the action ends failed", async () => {
		const readOnly = defineTool({
			name: "read_only_probe",
			scope: "public",
			description: "test",
			args: z.strictObject({}),
			tier: 0,
			execute: async () => ({ status: "ok" }),
		});
		const { h } = await open(probeRegistry({ mode: "ok" }, [readOnly]));
		const action_id = await proposeRaw(h, "read_only_probe", {});
		const result = await keypadOne(h, action_id);
		expect(result).toMatchObject({ status: "error", code: "not_committable" });
		expect(await h.actionRow(action_id)).toMatchObject({
			status: "failed",
			result: { status: "error", code: "not_committable" },
		});
		await expectFollowUpMatchesSpeak(h, result, {
			tool: "read_only_probe",
			outcome: "error/not_committable",
		});
	});

	test("a stored payload that no longer validates is refused invalid_payload and the action ends failed", async () => {
		const { h } = await open(probeRegistry({ mode: "ok" }));
		const action_id = await proposeRaw(h, PROBE, { value: 42 });
		const result = await keypadOne(h, action_id);
		expect(result).toMatchObject({ status: "error", code: "invalid_payload" });
		expect(await h.actionRow(action_id)).toMatchObject({
			status: "failed",
			result: { status: "error", code: "invalid_payload" },
		});
		expect(await h.auditActions()).not.toContain("probe_write");
		await expectFollowUpMatchesSpeak(h, result, {
			tool: PROBE,
			outcome: "error/invalid_payload",
		});
	});

	test.each([
		{ source: "reply_check" as const },
		{ source: "dtmf" as const, dtmf_digits: "1" },
	])(
		"a read-back never reported heard is refused for source $source and stays proposed",
		async (request) => {
			const { h } = await open(probeRegistry({ mode: "ok" }));
			const proposed = await h.tool(PROBE, {}, undefined, { speak: false });
			const action_id = proposed.data?.confirmation_id as string;
			await h.callerSays("yes, that's right");
			const result = await h.registry.confirmAndCommit(await h.ctx(), {
				action_id,
				...request,
			});
			expect(result).toMatchObject({
				status: "refused",
				code: "read_back_not_spoken",
			});
			expect(await h.actionRow(action_id)).toMatchObject({
				status: "proposed",
				result: null,
			});
			expect(await h.auditActions()).not.toContain("probe_write");
			expect(await h.auditActions()).not.toContain("action_confirmed");
		},
	);
});

describe("H1: a spoken follow-up is backed by a task in the same transaction", () => {
	test.each([
		{ mode: "throw" as ProbeMode, outcome: "error/internal" },
		{ mode: "non_ok" as ProbeMode, outcome: "error/probe_failed" },
	])(
		"a $mode commit with no words of its own speaks not_completed and raises one callback task",
		async ({ mode, outcome }) => {
			const { h } = await open(probeRegistry({ mode }));
			await h.callerSays("This is Zed Quill on Larkspur Lane");
			const action_id = await proposeHeard(h, PROBE, {});
			const result = await keypadOne(h, action_id);
			expect(result.speak).toBe(OUTCOME.not_completed);
			expect((await h.actionRow(action_id)).status).toBe("failed");
			const found = await followUps(h);
			expect(found).toHaveLength(1);
			expect(found[0]).toMatchObject({
				kind: "callback",
				title: FOLLOW_UP_TITLE,
				body: `Tool: ${PROBE}. Outcome: ${outcome}. Call: ${h.callId}.`,
			});
			const body = found[0]?.body ?? "";
			expect(body).not.toContain(PROBE_VALUE);
			for (const word of ["Zed", "Quill", "Larkspur"])
				expect(body).not.toContain(word);
		},
	);

	test("if the follow-up task cannot be written, nothing is confirmed and the call rejects", async () => {
		const { h, hooked } = await open(probeRegistry({ mode: "throw" }));
		const action_id = await proposeHeard(h, PROBE, {});
		hooked.beforeStatement = (s) => {
			if (insertsTask(s)) throw new Error("task write failed");
		};
		await expect(keypadOne(h, action_id)).rejects.toThrow();
		hooked.beforeStatement = null;
		expect(await h.actionRow(action_id)).toMatchObject({
			status: "proposed",
			result: null,
		});
		expect(await h.auditActions()).not.toContain("action_confirmed");
		expect(await followUps(h)).toHaveLength(0);
	});

	test("two failed commits on one call upsert one task", async () => {
		const { h } = await open(probeRegistry({ mode: "throw" }));
		for (let round = 0; round < 2; round++) {
			const action_id = await proposeHeard(h, PROBE, {});
			expect((await keypadOne(h, action_id)).speak).toBe(OUTCOME.not_completed);
		}
		expect(await followUps(h)).toHaveLength(1);
	});

	test("a lost slot speaks its own alternatives and raises no follow-up task", async () => {
		const { h: a } = await open(undefined, SCHEDULING_CONFIG);
		await a.saveContact();
		const SLOT = "2030-01-08T15:00:00.000Z";
		const action_id = await proposeHeard(a, "book_appointment", {
			starts_at: SLOT,
			purpose: "estimate",
		});
		const b = await a.otherCall("call-2", "+14165550202");
		// Wave 3 task 4 (K-08): details are confirmed on the call, as a call does; a direct
		// confirmed save no longer lets a call book or hold.
		await confirmDetailsOnCall(b.deps, b.callId, {
			full_name: "Ben Ode",
			phone_e164: "+14165550202",
		});
		const saved = { contact_id: await contactIdOfCall(b.deps, b.callId) };
		await bookAppointment(b.deps, {
			call_id: b.callId,
			contact_id: saved.contact_id,
			starts_at: new Date(SLOT),
			purpose: "x",
		});
		const result = await keypadOne(a, action_id);
		expect(result).toMatchObject({ status: "unavailable", code: "slot_taken" });
		expect(result.speak).not.toBe(OUTCOME.not_completed);
		expect(await followUps(a)).toHaveLength(0);
		expect((await a.tasks()).map((t) => t.kind)).not.toContain("callback");
	});
});

describe("H2: a built registry cannot be changed through its definitions", () => {
	test.each([
		{
			field: "tier",
			change: (d: Record<string, unknown>) => {
				d.tier = 0;
			},
		},
		{
			field: "commit",
			change: (d: Record<string, unknown>) => {
				d.commit = async () => {
					throw new Error("swapped commit");
				};
			},
		},
		{
			field: "payload",
			change: (d: Record<string, unknown>) => {
				d.payload = z.strictObject({ other: z.number() });
			},
		},
	])(
		"changing the original definition's $field after construction changes nothing",
		async ({ change }) => {
			const definition = probeDefinition({ mode: "ok" });
			const registry = new ToolRegistry("public", [defineTool(definition)]);
			const { h } = await open(registry);
			const action_id = await proposeHeard(h, PROBE, {});
			change(definition as unknown as Record<string, unknown>);
			const result = await keypadOne(h, action_id);
			expect(result).toMatchObject({ status: "ok", speak: "Probe done." });
			expect(await h.auditActions()).toContain("probe_write");
			expect((await h.actionRow(action_id)).status).toBe("confirmed");
		},
	);
});
