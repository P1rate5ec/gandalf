// Wave 2 task 13, fix round 1, ruling R: a confirmed raw phone number is never overwritten by an
// unconfirmed correction. Before storing unverified details, phone_raw is dropped when the call's
// contact already has a verified phone or a non-null phoneRaw; that counts as "some not stored"
// for the body, and the dropped value stays in the action's payload. A contact with no phone at
// all still gets the unverified raw number (control). Synthetic values only.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { calls, contacts } from "../../../src/db/schema.js";
import { saveConfirmedCallerDetails } from "../../../src/services/contacts.js";
import { expectPresent } from "../../support/narrow.js";
import {
	actionRow,
	CA,
	close,
	expectTasksFreeOf,
	expireBySystem,
	openCall,
	PARTIAL_BODY,
	PROPOSED_BODY,
	proposeAs,
	REVIEW_TITLE,
	tasksOf,
	ZED,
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

const CONFIRMED_RAW = "416 555 0188 ext 22";
const CORRECTION = {
	full_name: ZED.full_name,
	phone_e164: "+14165550199",
	phone_raw: "416 555 0199 ext 33",
};
const VALUES = ["Zed", "Testfake", "0188", "0199", "ext 22", "ext 33"];

async function callContact() {
	const [row] = await deps.db
		.select({ contact: contacts })
		.from(calls)
		.innerJoin(contacts, eq(contacts.id, calls.contactId))
		.where(eq(calls.id, callId));
	return row?.contact;
}

async function reviewBodies() {
	return (await tasksOf(deps, callId))
		.filter((t) => t.kind === "review_unverified")
		.map((t) => [t.title, t.body]);
}

describe("R: a confirmed raw phone number is never overwritten", () => {
	test.each([
		{ how: "lapses (closed by the system)", end: "expired" as const },
		{
			how: "is superseded by another tool's proposal",
			end: "superseded" as const,
		},
		{ how: "is left pending at hangup", end: "proposed" as const },
	])(
		"a confirmed number with an extension; a correction with another extension $how: phone and phoneRaw unchanged",
		async ({ end }) => {
			const { closeUnfinishedActions } = close;
			await saveConfirmedCallerDetails(deps, callId, {
				...ZED,
				phone_raw: CONFIRMED_RAW,
			});
			const before = await callContact();
			expect(before?.phoneRaw).toBe(CONFIRMED_RAW); // setup guard
			const correction = await proposeAs(
				deps,
				callId,
				"save_caller_details",
				CORRECTION,
			);
			if (end === "expired") await expireBySystem(deps, callId, correction);
			if (end === "superseded")
				await proposeAs(deps, callId, "request_product_hold", {
					sku: "DEMO-BOARD",
					quantity: 5,
				});
			await closeUnfinishedActions(deps, callId);
			const after = await callContact();
			expect(after?.phoneE164).toBe(ZED.phone_e164);
			expect(expectPresent(after).phoneVerifiedAt).not.toBeNull();
			expect(after?.phoneRaw).toBe(CONFIRMED_RAW);
			expect(await reviewBodies()).toEqual([[REVIEW_TITLE, PARTIAL_BODY]]);
			// The correction is kept in the call's own record.
			expect((await actionRow(deps, correction)).payload).toMatchObject({
				phone_raw: CORRECTION.phone_raw,
				phone_e164: CORRECTION.phone_e164,
			});
			await expectTasksFreeOf(deps, callId, VALUES);
		},
	);

	test("a contact with only a confirmed raw number (no E.164): its phoneRaw is unchanged too", async () => {
		const { closeUnfinishedActions } = close;
		await saveConfirmedCallerDetails(deps, callId, {
			full_name: ZED.full_name,
			phone_raw: CONFIRMED_RAW,
		});
		expect(expectPresent(await callContact()).phoneE164).toBeNull(); // setup guard
		const correction = await proposeAs(deps, callId, "save_caller_details", {
			phone_raw: CORRECTION.phone_raw,
		});
		await closeUnfinishedActions(deps, callId);
		expect((await callContact())?.phoneRaw).toBe(CONFIRMED_RAW);
		expect(await reviewBodies()).toEqual([[REVIEW_TITLE, PARTIAL_BODY]]);
		expect((await actionRow(deps, correction)).payload).toMatchObject({
			phone_raw: CORRECTION.phone_raw,
		});
		await expectTasksFreeOf(deps, callId, VALUES);
	});

	test("control: a contact with no phone at all still gets the unverified raw number", async () => {
		const { closeUnfinishedActions } = close;
		await saveConfirmedCallerDetails(deps, callId, {
			full_name: ZED.full_name,
			email: "zed.testfake@example.invalid",
		});
		await proposeAs(deps, callId, "save_caller_details", {
			phone_raw: CORRECTION.phone_raw,
		});
		await closeUnfinishedActions(deps, callId);
		const contact = await callContact();
		expect(contact?.phoneRaw).toBe(CORRECTION.phone_raw);
		expect(contact?.phoneVerifiedAt ?? null).toBeNull();
		expect(await reviewBodies()).toEqual([[REVIEW_TITLE, PROPOSED_BODY]]);
	});
});
