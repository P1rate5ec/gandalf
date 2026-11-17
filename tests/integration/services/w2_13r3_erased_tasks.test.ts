// OP-21 (re-review ER-3): erasure closes the call's proposed actions, and no task is ever raised
// on an erased call: not by the erasure, not by replay of a later attempt (the reviewer's ER-E1
// sequence in er_erased.test.ts), not by the start-up pass, not by the idle sweep. Nothing naming
// the erased caller appears anywhere, and `contact:delete` afterwards still behaves correctly
// (already deleted, nothing left to erase).
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { calls, pendingActions, tasks } from "../../../src/db/schema.js";
import { closeOrphanedActions } from "../../../src/services/action_settle.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import { saveUnverifiedCallerDetails } from "../../../src/services/contacts.js";
import {
	noteReadBackSpoken,
	propose,
} from "../../../src/services/pending_actions.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import { ListingSpool } from "./w2_13r_support.js";
import { rowsHolding } from "./w2_13r2_support.js";

const NAME = "Zorbo Testcaller";
const PHONE = "+14165550123";
const CALLER_DATA = ["Zorbo", "Fake Street", "4165550123"];

let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

/**
 * ER-E1: a live call with the caller's details and two proposed actions (one read back), then
 * the contact erased on request (`contact:delete`). Returns the call and its contact.
 */
async function erasedLiveCall(): Promise<{
	d: TestDeps;
	call_id: string;
	contact_id: string;
}> {
	const d = await createTestDeps({ locale: { default_country: "CA" } });
	deps = d;
	const { call } = await startCall(d, {
		provider: "testvoice",
		provider_call_id: "pc-er-e1",
		from_e164: PHONE,
		to_e164: null,
		is_simulated: false,
	});
	await appendTurn(d, call.id, {
		role: "caller",
		kind: "speech",
		text: `I'm ${NAME}`,
	});
	await saveUnverifiedCallerDetails(
		d,
		call.id,
		{ full_name: NAME, phone_e164: PHONE },
		"system",
	);
	const readBack = `I have your name as ${NAME}.`;
	await propose(d, {
		call_id: call.id,
		tool_name: "save_caller_details",
		payload: { full_name: NAME, phone_e164: PHONE },
		read_back: readBack,
	});
	await noteReadBackSpoken(d, {
		call_id: call.id,
		turn_row_id: null,
		spoken_text: readBack,
	});
	await propose(d, {
		call_id: call.id,
		tool_name: "book_appointment",
		payload: { starts_at: "2030-01-08T15:00:00.000Z" },
		read_back: "Tuesday at ten.",
	});
	const proposed = await proposedOf(d, call.id);
	// A call holds at most one pending action: the booking superseded the details.
	expect(proposed, "one proposed action before the erasure").toHaveLength(1);
	const [row] = await d.db.select().from(calls).where(eq(calls.id, call.id));
	const contact_id = row?.contactId ?? "";
	expect(contact_id, "the call has a contact").not.toBe("");
	expect((await deleteContactData(d, contact_id, "admin")).ok).toBe(true);
	return { d, call_id: call.id, contact_id };
}

async function proposedOf(d: TestDeps, call_id: string) {
	return (
		await d.db
			.select()
			.from(pendingActions)
			.where(eq(pendingActions.callId, call_id))
	).filter((a) => a.status === "proposed");
}

const allTasks = (d: TestDeps) => d.db.select().from(tasks);

/** No task on the erased call, nothing naming the caller, and a repeat erase finds it done. */
async function expectNothingRaised(
	d: TestDeps,
	call_id: string,
	contact_id: string,
): Promise<void> {
	expect(await allTasks(d), "no task on the erased call").toEqual([]);
	expect(await proposedOf(d, call_id)).toEqual([]);
	for (const data of CALLER_DATA)
		expect(await rowsHolding(d.db, data), data).toEqual([]);
	const repeat = await deleteContactData(d, contact_id, "admin");
	expect(repeat).toEqual({ ok: false, error: { code: "already_deleted" } });
}

describe("OP-21 (ER-3): an erased call gets no task, its proposed actions closed", () => {
	test("OP-21a the erasure itself closes the call's proposed actions and raises no task", async () => {
		const { d, call_id, contact_id } = await erasedLiveCall();
		expect(await proposedOf(d, call_id), "nothing left proposed").toEqual([]);
		await expectNothingRaised(d, call_id, contact_id);
	});

	test("OP-21b replay of the call's later attempt (ER-E1) raises no task on the erased call", async () => {
		const { d, call_id, contact_id } = await erasedLiveCall();
		const record: SpoolRecord = {
			spool_id: "00000000-0000-4000-8000-0000000000f1",
			recorded_at: START.toISOString(),
			call: {
				provider: "testvoice",
				provider_call_id: "pc-er-e1",
				from_e164: PHONE,
				to_e164: null,
			},
			captured: { name: NAME, phone: PHONE },
			turns: [
				{ role: "caller", text: `I'm ${NAME}` },
				{ role: "caller", text: "my house is 12 Fake Street" },
			],
			reason: "database_unavailable",
		};
		expect((await replaySpool(new ListingSpool([record]), d)).failed).toEqual(
			[],
		);
		await expectNothingRaised(d, call_id, contact_id);
	});

	test("OP-21c the start-up pass raises no task on the erased call", async () => {
		const { d, call_id, contact_id } = await erasedLiveCall();
		await closeOrphanedActions(d, []);
		await expectNothingRaised(d, call_id, contact_id);
	});

	test("OP-21d the idle sweep raises no task on the erased call", async () => {
		const { d, call_id, contact_id } = await erasedLiveCall();
		d.clock.advance(60 * 60 * 1000);
		await closeOrphanedActions(d, [], { idle_ms: 10 * 60 * 1000 });
		await expectNothingRaised(d, call_id, contact_id);
	});
});
