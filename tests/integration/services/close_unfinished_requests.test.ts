// Wave 2 task 13, fix round 1, rulings P and T at the service level.
// P: every unconfirmed request leaves its trace. For each tool other than save_caller_details,
// that tool's LATEST action decides: not confirmed and not failed → "not finished". One
// follow-up task per call names every such tool, sorted by name, tool names only.
// T: the partial-store bodies, and a details row whose payload holds no values (scrubbed by
// retention) is closed and settled with no task and nothing stored. Synthetic values only.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { pendingActions } from "../../../src/db/schema.js";
import { saveConfirmedCallerDetails } from "../../../src/services/contacts.js";
import {
	actionRow,
	BOOKING,
	BOOKING_VALUES,
	CA,
	close,
	confirmAs,
	contactCount,
	expectTasksFreeOf,
	FAILED_PARTIAL_BODY,
	FOLLOW_UP_TITLE,
	openCall,
	PROPOSED_BODY,
	proposeAs,
	QUY,
	REVIEW_TITLE,
	statusesOf,
	storesOf,
	tasksOf,
	ZED,
	ZED_VALUES,
} from "./close_unfinished_support.js";
import { createTestDeps, type TestDeps } from "./support.js";

let deps: TestDeps;
let callId: string;
beforeEach(async () => {
	deps = await createTestDeps(CA);
	callId = await openCall(deps);
});
afterEach(async () => {
	await deps.close();
});

const HOLD = "request_product_hold";
const BOOK = "book_appointment";
const RESCHEDULE = "reschedule_appointment";
const HOLD_ARGS = { sku: "DEMO-BOARD", quantity: 5 };
const RESCHEDULE_ARGS = {
	appointment_id: "00000000-0000-4000-8000-0000000000aa",
	starts_at: "2030-01-09T15:00:00.000Z",
};
/** Caller-shaped values that must never reach a task body. */
const VALUES = [...ZED_VALUES, ...BOOKING_VALUES, "DEMO-BOARD", "2030-01-09"];
/** Ruling P bodies (settle_details.ts BODY.follow_up), verbatim: tool names only. */
const FOLLOW_UP_ONE_TOOL =
	"The caller did not confirm the request_product_hold request read back on this call, so it was not carried out. Read the call record and follow up with the caller.";
const FOLLOW_UP_THREE_TOOLS =
	"The caller did not confirm these requests read back on this call, so they were not carried out: book_appointment, request_product_hold, reschedule_appointment. Read the call record and follow up with the caller.";

async function followUps() {
	return (await tasksOf(deps, callId)).filter((t) => t.kind === "follow_up");
}

describe("P: every unconfirmed request leaves its trace", () => {
	test("a hold superseded by a booking proposal that is then confirmed: one task naming the hold, not the booking", async () => {
		const { closeUnfinishedActions } = close;
		await proposeAs(deps, callId, HOLD, HOLD_ARGS);
		const booking = await proposeAs(deps, callId, BOOK, BOOKING);
		await confirmAs(deps, callId, booking, "ok");
		// Setup guard: the hold was superseded by the proposal (result null); the booking confirmed.
		expect((await statusesOf(deps, callId)).map((s) => s.status)).toEqual([
			"superseded",
			"confirmed",
		]);
		expect(await closeUnfinishedActions(deps, callId)).toEqual({
			closed: 0,
			task: true,
		});
		const tasks = await followUps();
		expect(tasks.map((t) => t.title)).toEqual([FOLLOW_UP_TITLE]);
		expect(tasks[0]?.body).toContain(HOLD);
		expect(tasks[0]?.body).not.toContain(BOOK);
		expect(tasks[0]?.body).toBe(FOLLOW_UP_ONE_TOOL);
		await expectTasksFreeOf(deps, callId, VALUES);
		// Store-once: a second pass adds nothing.
		await closeUnfinishedActions(deps, callId);
		expect(await followUps()).toHaveLength(1);
	});

	test("three tools unfinished: one task naming all three, sorted by name (not by creation order)", async () => {
		const { closeUnfinishedActions } = close;
		// Created hold, booking, reschedule: neither creation order nor its reverse is sorted.
		await proposeAs(deps, callId, HOLD, HOLD_ARGS);
		await proposeAs(deps, callId, BOOK, BOOKING);
		await proposeAs(deps, callId, RESCHEDULE, RESCHEDULE_ARGS);
		await closeUnfinishedActions(deps, callId);
		const tasks = await followUps();
		expect(tasks).toHaveLength(1);
		const body = tasks[0]?.body ?? "";
		const at = [BOOK, HOLD, RESCHEDULE].map((tool) => body.indexOf(tool));
		expect(at.every((i) => i >= 0)).toBe(true);
		expect([...at].sort((a, b) => a - b)).toEqual(at);
		expect(body).toBe(FOLLOW_UP_THREE_TOOLS);
		await expectTasksFreeOf(deps, callId, VALUES);
	});

	test("the pinned bodies are literal text with no placeholder for caller data", () => {
		for (const text of [
			FOLLOW_UP_ONE_TOOL,
			FOLLOW_UP_THREE_TOOLS,
			FAILED_PARTIAL_BODY,
		]) {
			expect(text).not.toMatch(/\$|[{}<>[\]]|%[sd]|\b(name|phone|email)\b/i);
		}
	});

	test("control: a later confirmed action of the SAME tool means that tool is finished (no task)", async () => {
		const { closeUnfinishedActions } = close;
		await proposeAs(deps, callId, BOOK, BOOKING);
		const again = await proposeAs(deps, callId, BOOK, {
			...BOOKING,
			starts_at: "2030-01-08T16:00:00.000Z",
		});
		await confirmAs(deps, callId, again, "ok");
		expect(await closeUnfinishedActions(deps, callId)).toEqual({
			closed: 0,
			task: false,
		});
		expect(await tasksOf(deps, callId)).toEqual([]);
	});

	test("a tool whose latest action failed is not named (its own callback task covers it)", async () => {
		const { closeUnfinishedActions } = close;
		const hold = await proposeAs(deps, callId, HOLD, HOLD_ARGS);
		await confirmAs(deps, callId, hold, "error");
		await proposeAs(deps, callId, BOOK, BOOKING);
		await closeUnfinishedActions(deps, callId);
		const tasks = await followUps();
		expect(tasks).toHaveLength(1);
		expect(tasks[0]?.body).toContain(BOOK);
		expect(tasks[0]?.body).not.toContain(HOLD);
	});

	test("control: the details rule is unchanged (latest details superseded by a confirmed hold → stored unverified)", async () => {
		const { closeUnfinishedActions } = close;
		await proposeAs(deps, callId, "save_caller_details", ZED);
		const hold = await proposeAs(deps, callId, HOLD, HOLD_ARGS);
		await confirmAs(deps, callId, hold, "ok");
		await closeUnfinishedActions(deps, callId);
		expect(await storesOf(deps, callId)).toBe(1);
		expect(
			(await tasksOf(deps, callId)).map((t) => [t.kind, t.title, t.body]),
		).toEqual([["review_unverified", REVIEW_TITLE, PROPOSED_BODY]]);
	});
});

describe("T: truthful bodies, and nothing claimed for a payload with no values", () => {
	test("a FAILED save with some fields not stored: the failed wording with ruling T's second sentence", async () => {
		const { closeUnfinishedActions } = close;
		await saveConfirmedCallerDetails(deps, callId, ZED);
		const failed = await proposeAs(deps, callId, "save_caller_details", {
			full_name: ZED.full_name,
			phone_e164: QUY.phone_e164,
		});
		await confirmAs(deps, callId, failed, "error");
		await closeUnfinishedActions(deps, callId);
		const reviews = (await tasksOf(deps, callId)).filter(
			(t) => t.kind === "review_unverified",
		);
		expect(reviews.map((t) => t.title)).toEqual([REVIEW_TITLE]);
		// Pinned verbatim (follow-up after approval): a wording change must be deliberate.
		expect(reviews[0]?.body).toBe(FAILED_PARTIAL_BODY);
		await expectTasksFreeOf(deps, callId, [...ZED_VALUES, "0177"]);
	});

	test.each([
		{ how: "left proposed at the end", close: false },
		{ how: "closed by the system mid-call", close: true },
	])(
		"a details row scrubbed by retention ($how): closed and settled, no task, nothing stored",
		async ({ close: closeFirst }) => {
			const { closeUnfinishedActions } = close;
			const id = await proposeAs(deps, callId, "save_caller_details", ZED);
			// Built the way retention leaves it (retention_age.ts / retention_erase.ts): no values.
			await deps.db
				.update(pendingActions)
				.set({ payload: {}, payloadHash: "[expired]", readBack: "[expired]" })
				.where(eq(pendingActions.id, id));
			if (closeFirst) {
				const { closeAction } = await import(
					"../../../src/services/action_close.js"
				);
				await closeAction(deps, {
					call_id: callId,
					action_id: id,
					status: "expired",
					by: "system",
				});
			}
			await closeUnfinishedActions(deps, callId);
			expect((await actionRow(deps, id)).status).toBe("expired");
			expect(await tasksOf(deps, callId)).toEqual([]);
			expect(await contactCount(deps)).toBe(0);
			expect(await storesOf(deps, callId)).toBe(0);
			// Settled: a second pass adds nothing either.
			await closeUnfinishedActions(deps, callId);
			expect(await tasksOf(deps, callId)).toEqual([]);
		},
	);
});
