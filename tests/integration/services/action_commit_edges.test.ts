// Task 6, fix round 1: the bound call cannot be overridden (J3), a slot lost to the
// real exclusion constraint inside the commit transaction, and a commit that swallows
// a failed statement.
import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { tasks } from "../../../src/db/schema.js";
import { recordAudit } from "../../../src/services/audit.js";
import { saveConfirmedCallerDetails } from "../../../src/services/contacts.js";
import { propose } from "../../../src/services/pending_actions.js";
import { OUTCOME } from "../../../src/tools/outcome_lines.js";
import { alternativesSay } from "../../../src/tools/public/common.js";
import {
	defineTool,
	ToolRegistry,
	type ToolResult,
} from "../../../src/tools/registry.js";
import type { HookedDatabase } from "../../support/hooked_db.js";
import type { CallHarness } from "../tools/harness.js";
import {
	FOLLOW_UP_TITLE,
	openHooked,
	PROBE,
	probeDefinition,
	probeRegistry,
	proposeHeard,
} from "./action_commit_support.js";
import { auditActions, auditRows, SCHEDULING_CONFIG } from "./support.js";

const SLOT = "2030-01-08T15:00:00.000Z";
const SLOT_END = "2030-01-08T16:00:00.000Z";

let opened: HookedDatabase[] = [];
afterEach(async () => {
	for (const hooked of opened) await hooked.close();
	opened = [];
});

async function open(
	options: Parameters<typeof openHooked>[0] = {},
): Promise<{ h: CallHarness; hooked: HookedDatabase }> {
	const out = await openHooked(options);
	opened.push(out.hooked);
	return out;
}

const keypadOne = async (
	h: CallHarness,
	action_id: string,
): Promise<ToolResult> =>
	h.registry.confirmAndCommit(await h.ctx(), {
		action_id,
		source: "dtmf",
		dtmf_digits: "1",
	});

async function followUps(h: CallHarness) {
	return h.deps.db
		.select()
		.from(tasks)
		.where(and(eq(tasks.callId, h.callId), eq(tasks.title, FOLLOW_UP_TITLE)));
}

describe("fix round 1 (K-06)", () => {
	test("J3: a call_id on the request cannot make confirmAndCommit act on another call's action", async () => {
		const { h } = await open({ registry: probeRegistry({ mode: "ok" }) });
		const other = await h.otherCall("call-2", "+14165550202");
		const read_back = "Probe read-back on the other call.";
		const { action_id } = await propose(h.deps, {
			call_id: other.callId,
			tool_name: PROBE,
			payload: { value: "other" },
			read_back,
			requires_dtmf: false,
		});
		await other.spoken(read_back);
		await other.callerPresses("1");
		await h.callerPresses("1");
		const result = await h.registry.confirmAndCommit(await h.ctx(), {
			action_id,
			source: "dtmf",
			dtmf_digits: "1",
			call_id: other.callId,
		} as never);
		expect(result).toMatchObject({ status: "refused", code: "not_found" });
		expect((await other.actionRow(action_id)).status).toBe("proposed");
		const all = await auditActions(h.deps.db);
		expect(all).not.toContain("probe_write");
		expect(all).not.toContain("action_confirmed");
	});

	test("a slot lost to the exclusion constraint after the availability check: failed, alternatives, no appointment, no follow-up", async () => {
		const { h: a, hooked } = await open({ config: SCHEDULING_CONFIG });
		await a.saveContact();
		const action_id = await proposeHeard(a, "book_appointment", {
			starts_at: SLOT,
			purpose: "estimate",
		});
		const b = await a.otherCall("call-2", "+14165550202");
		const ben = await saveConfirmedCallerDetails(b.deps, b.callId, {
			full_name: "Ben Ode",
			phone_e164: "+14165550202",
		});
		let raced = false;
		hooked.beforeStatement = async (s, run) => {
			if (raced || !s.sql.startsWith('insert into "appointments"')) return;
			raced = true;
			// Inside the commit's own transaction, after checkSlot and right before the
			// booking insert: another booked appointment takes the same slot.
			await run(
				"insert into appointments (contact_id, resource_id, starts_at, ends_at, status) values ($1, 'estimator', $2, $3, 'booked')",
				[ben.contact_id, SLOT, SLOT_END],
			);
		};
		const result = await keypadOne(a, action_id);
		hooked.beforeStatement = null;
		expect(raced).toBe(true);
		expect(result).toMatchObject({
			status: "unavailable",
			code: "slot_taken",
		});
		expect(result.speak).toBe(
			alternativesSay(result.data?.alternatives as { label: string }[]),
		);
		expect(await a.actionRow(action_id)).toMatchObject({
			status: "failed",
			result: { status: "unavailable", code: "slot_taken" },
		});
		expect(await a.appointmentsForCall(a.callId)).toHaveLength(0);
		// Written only when the insert failed with SQLSTATE 23P01 (the real constraint).
		const [taken] = await auditRows(a.deps.db, "booking_slot_taken");
		expect(taken?.data).toEqual({ detected_by: "exclusion_constraint" });
		expect(await a.auditActions()).toContain("booking_slot_taken");
		expect(await followUps(a)).toHaveLength(0);
	});

	test("a commit that swallows a failed statement and returns ok is closed failed, followed up, and keeps none of its writes", async () => {
		const swallowing = defineTool({
			...probeDefinition({ mode: "ok" }),
			async commit(ctx): Promise<ToolResult> {
				await recordAudit(ctx.deps.db, {
					actor_type: "receptionist",
					action: "probe_write",
					call_id: ctx.call.call_id,
					data: {},
					at: ctx.deps.clock.now(),
				});
				try {
					await ctx.deps.db.execute(sql`select 1 / 0`);
				} catch {
					// swallowed on purpose
				}
				return { status: "ok", speak: "Probe done." };
			},
		});
		const { h } = await open({
			registry: new ToolRegistry("public", [swallowing]),
		});
		const action_id = await proposeHeard(h, PROBE, {});
		const result = await keypadOne(h, action_id);
		expect(result).toMatchObject({
			status: "error",
			code: "internal",
			speak: OUTCOME.not_completed,
		});
		expect(await h.actionRow(action_id)).toMatchObject({
			status: "failed",
			result: { status: "error", code: "internal" },
		});
		expect(await followUps(h)).toHaveLength(1);
		expect(await h.auditActions()).not.toContain("probe_write");
	});
});
