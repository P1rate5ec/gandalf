// Wave 2 task 13, coordinator's additions B, C and D, at the service level. Only the LATEST
// save_caller_details action of the call decides (B, C): a failed one is stored unverified with
// the review task, store-once, keeping the failure's own keys; one the caller declined or
// corrected stores nothing, whatever came before it. The review task's body never claims more
// than was stored (D). Synthetic values only.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { contacts } from "../../../src/db/schema.js";
import { confirmAndRun } from "../../../src/services/action_commit.js";
import { saveConfirmedCallerDetails } from "../../../src/services/contacts.js";
import { expectPresent } from "../../support/narrow.js";
import {
	actionRow,
	BOOKING,
	CA,
	callerSays,
	close,
	closeByCaller,
	confirmAs,
	expectNoValueStored,
	expectTasksFreeOf,
	FAILED_BODY,
	openCall,
	PARTIAL_BODY,
	PROPOSED_BODY,
	proposeAs,
	QUY,
	REJECTED_BODY,
	REJECTED_TITLE,
	REVIEW_TITLE,
	storesOf,
	tasksOf,
	unverifiedContactsOf,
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

const QUY_VALUES = ["Quy", "4165550177", "0177"];

describe("B: the latest details action failed (the caller agreed, the save did not go through)", () => {
	test("it is stored unverified with the review task, once, keeping the failure's keys", async () => {
		const { closeUnfinishedActions } = close;
		const id = await proposeAs(deps, callId, "save_caller_details", ZED);
		await confirmAs(deps, callId, id, "error");
		expect((await actionRow(deps, id)).status).toBe("failed"); // setup guard
		expect(await closeUnfinishedActions(deps, callId)).toEqual({
			closed: 0,
			task: true,
		});
		expect(await unverifiedContactsOf(deps, callId)).toHaveLength(1);
		expect(await tasksOf(deps, callId)).toEqual([
			expect.objectContaining({
				kind: "review_unverified",
				title: REVIEW_TITLE,
				body: FAILED_BODY,
			}),
		]);
		await closeUnfinishedActions(deps, callId);
		expect(await storesOf(deps, callId)).toBe(1);
		expect((await actionRow(deps, id)).status).toBe("failed");
		expect((await actionRow(deps, id)).result).toEqual({
			status: "error",
			code: "internal",
			stored_unverified: true,
		});
		expect(await tasksOf(deps, callId)).toHaveLength(1);
		await expectTasksFreeOf(deps, callId, ZED_VALUES);
	});

	test("a failed request of another tool keeps its own outcome: no settle task", async () => {
		const { closeUnfinishedActions } = close;
		const id = await proposeAs(deps, callId, "book_appointment", BOOKING);
		await confirmAs(deps, callId, id, "error");
		expect(await closeUnfinishedActions(deps, callId)).toEqual({
			closed: 0,
			task: false,
		});
		expect(await tasksOf(deps, callId)).toEqual([]);
		expect((await actionRow(deps, id)).result).toEqual({
			status: "error",
			code: "internal",
		});
	});
});

describe("C: the caller's latest word wins (both orders)", () => {
	test.each([
		{ how: "declined", status: "declined" as const },
		{ how: "corrected", status: "superseded" as const },
	])(
		"a failed save followed by the same details $how by the caller stores nothing and raises the rejected-details task",
		async ({ status }) => {
			const { closeUnfinishedActions } = close;
			const failed = await proposeAs(deps, callId, "save_caller_details", ZED);
			await confirmAs(deps, callId, failed, "error");
			const again = await proposeAs(deps, callId, "save_caller_details", ZED);
			await closeByCaller(deps, callId, again, status);
			expect((await actionRow(deps, failed)).status).toBe("failed");
			expect(await closeUnfinishedActions(deps, callId)).toEqual({
				closed: 0,
				task: true,
			});
			// Rejected details are never stored: no contact, job site, task text or audit holds them.
			await expectNoValueStored(deps, ZED_VALUES);
			expect(await storesOf(deps, callId)).toBe(0);
			const reviews = (await tasksOf(deps, callId)).filter(
				(t) => t.kind === "review_unverified",
			);
			expect(reviews.map((t) => [t.title, t.body])).toEqual([
				[REJECTED_TITLE, REJECTED_BODY],
			]);
			// The failed row was not settled (only the latest decides).
			expect((await actionRow(deps, failed)).result).toEqual({
				status: "error",
				code: "internal",
			});
		},
	);

	test("a declined save followed by a failed one stores the failed one unverified", async () => {
		const { closeUnfinishedActions } = close;
		const declined = await proposeAs(deps, callId, "save_caller_details", ZED);
		await closeByCaller(deps, callId, declined, "declined");
		const failed = await proposeAs(deps, callId, "save_caller_details", QUY);
		await confirmAs(deps, callId, failed, "error");
		expect(await closeUnfinishedActions(deps, callId)).toEqual({
			closed: 0,
			task: true,
		});
		const stored = await unverifiedContactsOf(deps, callId);
		expect(stored.map((c) => [c.fullName, c.phoneE164])).toEqual([
			[QUY.full_name, QUY.phone_e164],
		]);
		expect(await storesOf(deps, callId)).toBe(1);
		// The declined values are nowhere: the one contact holds the failed save's values only.
		expect(JSON.stringify(stored)).not.toContain("Zed");
		expect(JSON.stringify(stored)).not.toContain("0188");
		expect(
			(await tasksOf(deps, callId)).map((t) => [t.kind, t.title, t.body]),
		).toEqual([["review_unverified", REVIEW_TITLE, FAILED_BODY]]);
		await expectTasksFreeOf(deps, callId, [...ZED_VALUES, ...QUY_VALUES]);
	});
});

describe("D: the review body claims no more than was stored", () => {
	test("all stored: details that overwrite no confirmed value get today's body", async () => {
		const { closeUnfinishedActions } = close;
		await saveConfirmedCallerDetails(deps, callId, ZED);
		const email = "zed.testfake@example.invalid";
		await proposeAs(deps, callId, "save_caller_details", { email });
		await closeUnfinishedActions(deps, callId);
		const [contact] = await deps.db.select().from(contacts);
		expect(contact?.email).toBe(email);
		expect(contact?.emailVerifiedAt).toBeNull();
		expect(expectPresent(contact).phoneVerifiedAt).not.toBeNull();
		expect((await tasksOf(deps, callId)).map((t) => [t.title, t.body])).toEqual(
			[[REVIEW_TITLE, PROPOSED_BODY]],
		);
		await expectTasksFreeOf(deps, callId, [...ZED_VALUES, "example.invalid"]);
	});

	test("some not stored: a correction over confirmed values keeps them, and the body says so", async () => {
		const { closeUnfinishedActions } = close;
		await saveConfirmedCallerDetails(deps, callId, ZED);
		const correction = await proposeAs(deps, callId, "save_caller_details", {
			full_name: ZED.full_name,
			phone_e164: QUY.phone_e164,
		});
		await closeUnfinishedActions(deps, callId);
		const [contact] = await deps.db.select().from(contacts);
		// The confirmed number is not overwritten by the unconfirmed one.
		expect(contact?.phoneE164).toBe(ZED.phone_e164);
		expect(expectPresent(contact).phoneVerifiedAt).not.toBeNull();
		expect(
			(await tasksOf(deps, callId)).map((t) => [t.kind, t.title, t.body]),
		).toEqual([["review_unverified", REVIEW_TITLE, PARTIAL_BODY]]);
		await expectTasksFreeOf(deps, callId, [...ZED_VALUES, ...QUY_VALUES]);
		// The corrected value is kept in the call's own record (the action's stored payload).
		expect((await actionRow(deps, correction)).payload).toMatchObject({
			phone_e164: QUY.phone_e164,
		});
	});
});

// Ruling L: action_commit.ts is unchanged; a commit refused `expired` leaves the row `expired` with
// result null. The end-path settle treats it exactly like an expiry by the system.
describe("L: a commit refused expired (result null) is settled as a system expiry", () => {
	test("stored unverified once with the review task, never as rejected", async () => {
		const { closeUnfinishedActions } = close;
		const id = await proposeAs(deps, callId, "save_caller_details", ZED);
		deps.clock.advance(86_400_000); // far past any read-back TTL
		await callerSays(deps, callId, "yes");
		const refused = await confirmAndRun(
			deps,
			{ call_id: callId, action_id: id, source: "reply_check" },
			async () => ({ status: "ok" }),
			() => ({ status: "error", code: "internal" }),
		);
		// Setup guard (today's behaviour, which stands): refused expired, row expired, result null.
		expect(refused.ok ? "ok" : refused.error.code).toBe("expired");
		const row = await actionRow(deps, id);
		expect([row.status, row.result]).toEqual(["expired", null]);
		expect(await closeUnfinishedActions(deps, callId)).toEqual({
			closed: 0,
			task: true,
		});
		expect(await unverifiedContactsOf(deps, callId)).toHaveLength(1);
		expect(
			(await tasksOf(deps, callId)).map((t) => [t.kind, t.title, t.body]),
		).toEqual([["review_unverified", REVIEW_TITLE, PROPOSED_BODY]]);
		expect((await actionRow(deps, id)).result).toEqual({
			stored_unverified: true,
		});
		await closeUnfinishedActions(deps, callId);
		expect(await storesOf(deps, callId)).toBe(1);
		await expectTasksFreeOf(deps, callId, ZED_VALUES);
	});
});
