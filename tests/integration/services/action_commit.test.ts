// Task 6 (K-06): confirm and commit happen in one database transaction. The five
// proofs of the brief, with its names and assertions.
import { afterEach, describe, expect, test } from "vitest";
import { products } from "../../../src/db/schema.js";
import { confirmAndRun } from "../../../src/services/action_commit.js";
import { bookAppointment } from "../../../src/services/booking.js";
import { OUTCOME } from "../../../src/tools/outcome_lines.js";
import { alternativesSay } from "../../../src/tools/public/common.js";
import {
	confirmDetailsOnCall,
	contactIdOfCall,
} from "../../support/confirmed_details.js";
import { CallHarness } from "../tools/harness.js";
import {
	type ProbeMode,
	probeRegistry,
	proposeHeard,
} from "./action_commit_support.js";
import { SCHEDULING_CONFIG } from "./support.js";

const SLOT = "2030-01-08T15:00:00.000Z";

let opened: CallHarness[] = [];
afterEach(async () => {
	for (const harness of opened) await harness.deps.close();
	opened = [];
});

async function open(
	options: Parameters<typeof CallHarness.open>[0] = {},
): Promise<CallHarness> {
	const harness = await CallHarness.open(options);
	opened.push(harness);
	return harness;
}

async function probeCall(mode: ProbeMode) {
	const state = { mode };
	const h = await open({ registry: probeRegistry(state) });
	const action_id = await proposeHeard(h, "probe_commit", {});
	return { h, action_id };
}

/** The appointment id of the caller's only booking. */
async function bookedId(h: CallHarness): Promise<string> {
	const booked = await h.proposeAndConfirm("book_appointment", {
		starts_at: SLOT,
		purpose: "estimate",
	});
	if (booked.status !== "ok") throw new Error(JSON.stringify(booked));
	return booked.data?.appointment_id as string;
}

/** Each committable tool, proposed with its fixture arguments and heard; returns the action id. */
const PROPOSE: Record<string, (h: CallHarness) => Promise<string>> = {
	save_caller_details: (h) =>
		proposeHeard(h, "save_caller_details", {
			full_name: "Ana Lima",
			phone: "+1 416 555 0101",
		}),
	book_appointment: async (h) => {
		await h.saveContact();
		return proposeHeard(h, "book_appointment", {
			starts_at: SLOT,
			purpose: "deck estimate",
		});
	},
	request_product_hold: async (h) => {
		await h.deps.db.insert(products).values({
			sku: "TILE-01",
			name: "Slate Tile",
			category: "tile",
			listPriceCents: 10_000,
			currency: "CAD",
			quantityOnHand: 40,
		});
		await h.saveContact();
		return proposeHeard(h, "request_product_hold", {
			sku: "TILE-01",
			quantity: 3,
		});
	},
	cancel_appointment: async (h) => {
		await h.saveContact();
		return proposeHeard(h, "cancel_appointment", {
			appointment_id: await bookedId(h),
		});
	},
	reschedule_appointment: async (h) => {
		await h.saveContact();
		return proposeHeard(h, "reschedule_appointment", {
			appointment_id: await bookedId(h),
			new_starts_at: "2030-01-08T16:00:00.000Z",
		});
	},
};

describe("confirm and commit in one transaction (K-06)", () => {
	test("a commit that throws leaves the action failed with a result and none of its writes", async () => {
		// test tier-2 tool whose commit writes audit "probe_write" through ctx.deps and then throws
		const { h, action_id } = await probeCall("throw");
		const result = await h.registry.confirmAndCommit(await h.ctx(), {
			action_id,
			source: "dtmf",
			dtmf_digits: "1",
		});
		expect(result).toMatchObject({
			status: "error",
			code: "internal",
			speak: OUTCOME.not_completed,
		});
		expect(await h.actionRow(action_id)).toMatchObject({
			status: "failed",
			result: { status: "error", code: "internal" },
		});
		expect(await h.auditActions()).not.toContain("probe_write");
		expect(await h.auditActions()).toContain("action_failed");
	});

	test("a failure between confirm and result leaves nothing confirmed", async () => {
		const { h, action_id } = await probeCall("ok");
		const out = confirmAndRun(
			h.deps,
			{ call_id: h.callId, action_id, source: "dtmf", dtmf_digits: "1" },
			async () => {
				throw new Error("commit");
			},
			() => {
				throw new Error("result");
			},
		);
		await expect(out).rejects.toThrow("result");
		expect(await h.actionRow(action_id)).toMatchObject({
			status: "proposed",
			result: null,
		});
		expect(await h.auditActions()).not.toContain("action_confirmed");
	});

	test("a lost slot closes the action as failed, books nothing, and offers alternatives", async () => {
		// call A: saveContact, propose book_appointment for slot S, read-back reported heard;
		// call B: bookAppointment for slot S directly through the service
		const a = await open({ config: SCHEDULING_CONFIG });
		await a.saveContact();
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
		const taken = await bookAppointment(b.deps, {
			call_id: b.callId,
			contact_id: saved.contact_id,
			starts_at: new Date(SLOT),
			purpose: "x",
		});
		expect(taken.ok).toBe(true);
		const result = await a.registry.confirmAndCommit(await a.ctx(), {
			action_id,
			source: "dtmf",
			dtmf_digits: "1",
		});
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
	});

	test("two confirms at once: exactly one commit", async () => {
		const h = await open();
		const action_id = await proposeHeard(h, "save_caller_details", {
			full_name: "Ana Lima",
			phone: "+1 416 555 0101",
		});
		// Setup guard: nothing is saved before the confirmation.
		expect(await h.contactCount()).toBe(0);
		const ctx = await h.ctx();
		const [x, y] = await Promise.all([
			h.registry.confirmAndCommit(ctx, {
				action_id,
				source: "dtmf",
				dtmf_digits: "1",
			}),
			h.registry.confirmAndCommit(ctx, {
				action_id,
				source: "dtmf",
				dtmf_digits: "1",
			}),
		]);
		expect([x.status, y.status].sort()).toEqual(["ok", "refused"]);
		expect([x, y].find((r) => r.status === "refused")?.code).toBe(
			"already_resolved",
		);
		expect(await h.contactCount()).toBe(1);
	});

	test.each([
		"save_caller_details",
		"book_appointment",
		"request_product_hold",
		"cancel_appointment",
		"reschedule_appointment",
	])("%s commits inside the transaction", async (tool) => {
		// propose through the harness with its fixture arguments; a deadlock would hit the 90 s timeout
		const h = await open({ config: SCHEDULING_CONFIG });
		const propose = PROPOSE[tool];
		if (propose === undefined) throw new Error(`no fixture for ${tool}`);
		const action_id = await propose(h);
		expect(
			(
				await h.registry.confirmAndCommit(await h.ctx(), {
					action_id,
					source: "dtmf",
					dtmf_digits: "1",
				})
			).status,
		).toBe("ok");
	});
});
