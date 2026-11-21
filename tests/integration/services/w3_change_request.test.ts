// Wave 3 task 3a (K-01): `recordChangeRequest`, the one thing a tier-3 request does. It writes
// the owner's task and one audit row, reads no appointment, and takes the caller-ID match by the
// line rule (a live contact whose own line is the caller ID), never by a stated number.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { recordChangeRequest } from "../../../src/services/appointment_changes.js";
import { startCall } from "../../../src/services/calls.js";
import {
	auditOfCall,
	BODY_TAIL,
	CONTACT_ID,
	LINE,
	seedAppointment,
	seedCustomer,
	TIER3,
	tasksOfCall,
	untouchable,
} from "../../support/tier3.js";
import { createTestDeps, type TestDeps } from "./support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(async () => {
	await deps.close();
});

async function call(from: string | null, provider_call_id = "call-1") {
	const started = await startCall(deps, {
		provider: "sim",
		provider_call_id,
		from_e164: from,
		to_e164: null,
		is_simulated: true,
	});
	return started.call.id;
}

describe("W3 3a: recordChangeRequest", () => {
	// Kills: a wrong kind or title; a task not linked to the call; a returned id of another row.
	test.each(TIER3)(
		"$change: one open change-notice task of this call with the fixed title",
		async ({ change, title }) => {
			const call_id = await call(LINE);
			const { task_id } = await recordChangeRequest(deps, { call_id, change });
			const rows = await tasksOfCall(deps, call_id);
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				id: task_id,
				kind: "appointment_change_notice",
				title,
				status: "open",
				callId: call_id,
			});
		},
	);

	// Kills: each of the three first sentences swapped or missing; the fixed tail reworded.
	test("the body says what the caller ID matches, then the fixed sentences and the call", async () => {
		await seedCustomer(deps);
		const matched = await call(LINE, "c-1");
		const unmatched = await call("+14165550177", "c-2");
		const withheld = await call(null, "c-3");
		for (const call_id of [matched, unmatched, withheld])
			await recordChangeRequest(deps, { call_id, change: "cancel" });
		expect((await tasksOfCall(deps, matched))[0]?.body).toBe(
			`Caller ID matches contact ${CONTACT_ID}. ${BODY_TAIL(matched)}`,
		);
		expect((await tasksOfCall(deps, unmatched))[0]?.body).toBe(
			`Caller ID matches no contact. ${BODY_TAIL(unmatched)}`,
		);
		expect((await tasksOfCall(deps, withheld))[0]?.body).toBe(
			`No caller ID. ${BODY_TAIL(withheld)}`,
		);
	});

	// Kills: `match: "none"` (a task per request) and `match: "kind"` (one task for all three).
	test("the same request twice is one task; another kind of request is another task", async () => {
		const call_id = await call(LINE);
		const first = await recordChangeRequest(deps, {
			call_id,
			change: "cancel",
		});
		const again = await recordChangeRequest(deps, {
			call_id,
			change: "cancel",
		});
		const other = await recordChangeRequest(deps, {
			call_id,
			change: "reschedule",
		});
		expect(again.task_id).toBe(first.task_id);
		expect(other.task_id).not.toBe(first.task_id);
		expect(await tasksOfCall(deps, call_id)).toHaveLength(2);
	});

	// Kills: a task shared between two calls from the same line.
	test("each call gets its own task", async () => {
		const one = await call(LINE, "c-1");
		const two = await call(LINE, "c-2");
		const a = await recordChangeRequest(deps, { call_id: one, change: "list" });
		const b = await recordChangeRequest(deps, { call_id: two, change: "list" });
		expect(b.task_id).not.toBe(a.task_id);
		expect(await tasksOfCall(deps, one)).toHaveLength(1);
		expect(await tasksOfCall(deps, two)).toHaveLength(1);
	});

	// Kills: a missing audit row, one per task instead of one per request, or data beyond `change`.
	test("every request writes one appointment_change_requested row with the change kind only", async () => {
		const call_id = await call(LINE);
		await recordChangeRequest(deps, { call_id, change: "cancel" });
		await recordChangeRequest(deps, { call_id, change: "cancel" });
		await recordChangeRequest(deps, { call_id, change: "list" });
		const rows = (await auditOfCall(deps, call_id)).filter(
			(row) => row.action === "appointment_change_requested",
		);
		expect(rows.map((row) => row.data)).toEqual([
			{ change: "cancel" },
			{ change: "cancel" },
			{ change: "list" },
		]);
		for (const row of rows) expect(row.actorType).toBe("receptionist");
	});

	// Kills: a request that cancels, moves or reads into the task anything of the appointment.
	test("the customer's appointment and contact are untouched and unnamed", async () => {
		await seedCustomer(deps);
		const appointment_id = await seedAppointment(deps);
		const before = await untouchable(deps);
		const call_id = await call(LINE);
		for (const { change } of TIER3)
			await recordChangeRequest(deps, { call_id, change });
		expect(await untouchable(deps)).toEqual(before);
		const text = JSON.stringify([
			await tasksOfCall(deps, call_id),
			await auditOfCall(deps, call_id),
		]);
		expect(text).not.toContain(appointment_id);
		expect(text).not.toContain("2030-01-08");
	});

	// Kills: the match taken from a number that another caller merely stated.
	test("a contact that only stated the number is not the match", async () => {
		await seedCustomer(deps, { ownership: "stated" });
		const call_id = await call(LINE);
		await recordChangeRequest(deps, { call_id, change: "reschedule" });
		expect((await tasksOfCall(deps, call_id))[0]?.body).toBe(
			`Caller ID matches no contact. ${BODY_TAIL(call_id)}`,
		);
	});
});
