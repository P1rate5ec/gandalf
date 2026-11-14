// Wave 2 task 13, fix round 2, ruling V: ruling R holds for every way the contact is found.
// The settle must resolve the held contact as `writeCallerDetails` does (the call's own contact,
// else the contact that owns the call's caller ID), store NO unverified phone value (neither
// phone_raw nor phone_e164) over a verified number or any raw number, and never take a number
// away from another contact; only a CONFIRMED save may move a number. Dropped values stay in the
// action's payload and make the body the partial text. Synthetic values only.
// Probe of today's code (HEAD 00a329a), recorded in the report: P7 overwrites the confirmed raw
// number and says everything was stored; P9 replaces the raw-only number; V.3 clears the other
// contact's number and verified mark, whether that contact had only stated it or confirmed it.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { contacts } from "../../../src/db/schema.js";
import {
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../../../src/services/contacts.js";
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
} from "./close_unfinished_support.js";
import { createTestDeps, type TestDeps } from "./support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps(CA);
});
afterEach(async () => {
	await deps.close();
});

const LINE = "+14165550188";
const ZED = "Zed Testfake";

async function contactNamed(name: string) {
	const [row] = await deps.db
		.select()
		.from(contacts)
		.where(eq(contacts.fullName, name));
	return row;
}

/** The call's "Review unconfirmed caller details" task bodies (other tasks aside). */
async function reviewBodies(callId: string) {
	return (await tasksOf(deps, callId))
		.filter((t) => t.title === REVIEW_TITLE)
		.map((t) => t.body);
}

/** Call 1 from LINE confirms the line's number (and, if given, a raw number); call 2 opens. */
async function returningCaller(raw?: string): Promise<string> {
	const first = await openCall(deps, "c1", LINE);
	await saveConfirmedCallerDetails(deps, first, {
		full_name: ZED,
		phone_e164: LINE,
		...(raw === undefined ? {} : { phone_raw: raw }),
	});
	const held = await contactNamed(ZED);
	expect([held?.phoneOwnership, held?.phoneVerifiedAt !== null]).toEqual([
		"caller_id",
		true,
	]); // setup guard: the contact owns the caller ID, verified
	return openCall(deps, "c2", LINE);
}

describe("V.1/V.2: a returning caller (the contact found by caller ID)", () => {
	test.each([
		{ how: "lapses", end: "expired" as const },
		{
			how: "is superseded by another tool's proposal",
			end: "superseded" as const,
		},
		{ how: "is left pending at hangup", end: "proposed" as const },
	])(
		"P7: a correction with another extension $how: phoneRaw and the verified number unchanged, partial body",
		async ({ end }) => {
			const { closeUnfinishedActions } = close;
			const call = await returningCaller(`${LINE} ext 22`);
			const correction = await proposeAs(deps, call, "save_caller_details", {
				full_name: ZED,
				phone_e164: LINE,
				phone_raw: `${LINE} ext 33`,
			});
			if (end === "expired") await expireBySystem(deps, call, correction);
			if (end === "superseded")
				await proposeAs(deps, call, "request_product_hold", {
					sku: "DEMO-BOARD",
					quantity: 5,
				});
			await closeUnfinishedActions(deps, call);
			const contact = await contactNamed(ZED);
			expect(contact?.phoneRaw).toBe(`${LINE} ext 22`);
			expect(contact?.phoneE164).toBe(LINE);
			expect(expectPresent(contact).phoneVerifiedAt).not.toBeNull();
			expect(await reviewBodies(call)).toEqual([PARTIAL_BODY]);
			expect((await actionRow(deps, correction)).payload).toMatchObject({
				phone_raw: `${LINE} ext 33`,
			});
			await expectTasksFreeOf(deps, call, ["Zed", "0188", "ext"]);
		},
	);

	test("a verified E.164 number and NO raw number: no unverified raw number is added either", async () => {
		const { closeUnfinishedActions } = close;
		const call = await returningCaller();
		const correction = await proposeAs(deps, call, "save_caller_details", {
			full_name: ZED,
			phone_e164: "+14165550199",
			phone_raw: "416 555 0199 ext 33",
		});
		await closeUnfinishedActions(deps, call);
		const contact = await contactNamed(ZED);
		expect(contact?.phoneE164).toBe(LINE);
		expect(expectPresent(contact).phoneVerifiedAt).not.toBeNull();
		expect(contact?.phoneRaw ?? null).toBeNull();
		expect(await reviewBodies(call)).toEqual([PARTIAL_BODY]);
		expect((await actionRow(deps, correction)).payload).toMatchObject({
			phone_e164: "+14165550199",
			phone_raw: "416 555 0199 ext 33",
		});
	});

	test("control (today's behaviour, unchanged by V): an unverified line number only → the newer number is kept as raw, all-stored body", async () => {
		const { closeUnfinishedActions } = close;
		const first = await openCall(deps, "c1", LINE);
		await saveUnverifiedCallerDetails(deps, first, {
			full_name: ZED,
			phone_e164: LINE,
		});
		const call = await openCall(deps, "c2", LINE);
		await proposeAs(deps, call, "save_caller_details", {
			full_name: ZED,
			phone_e164: "+14165550199",
		});
		await closeUnfinishedActions(deps, call);
		// The held number is neither verified nor raw, so V.2 does not apply. planPhone keeps a
		// different stated number beside a caller-ID number as phone_raw (contacts.ts, the
		// "never replace a line-verified number" branch).
		const contact = await contactNamed(ZED);
		expect([contact?.phoneE164, contact?.phoneVerifiedAt ?? null]).toEqual([
			LINE,
			null,
		]);
		expect(contact?.phoneRaw).toBe("+14165550199");
		expect(await reviewBodies(call)).toEqual([PROPOSED_BODY]);
	});
});

describe("V.2: P9, a confirmed raw-only number", () => {
	test("a correction to a number another contact holds: the raw-only number is unchanged, partial body", async () => {
		const { closeUnfinishedActions } = close;
		const other = await openCall(deps, "o", null);
		await saveConfirmedCallerDetails(deps, other, {
			full_name: "Quy Testfake",
			phone_e164: "+14165550177",
		});
		const call = await openCall(deps, "c", null);
		await saveConfirmedCallerDetails(deps, call, {
			full_name: ZED,
			phone_raw: "02079460000",
		});
		const correction = await proposeAs(deps, call, "save_caller_details", {
			phone_e164: "+14165550177",
		});
		await closeUnfinishedActions(deps, call);
		expect((await contactNamed(ZED))?.phoneRaw).toBe("02079460000");
		expect((await contactNamed(ZED))?.phoneE164 ?? null).toBeNull();
		const quy = await contactNamed("Quy Testfake");
		expect([quy?.phoneE164, quy?.phoneVerifiedAt !== null]).toEqual([
			"+14165550177",
			true,
		]);
		expect(await reviewBodies(call)).toEqual([PARTIAL_BODY]);
		expect((await actionRow(deps, correction)).payload).toMatchObject({
			phone_e164: "+14165550177",
		});
	});
});

describe("V.3: an unverified store never takes a number away from another contact", () => {
	const D_NUMBER = "+14165550166";

	/** Contact D holds D_NUMBER (stated only, or confirmed on D's own call); E calls from it. */
	async function dHolds(confirmed: boolean): Promise<string> {
		const d = await openCall(deps, "d", null);
		const details = { full_name: "Dee Testfake", phone_e164: D_NUMBER };
		if (confirmed) await saveConfirmedCallerDetails(deps, d, details);
		else await saveUnverifiedCallerDetails(deps, d, details);
		return openCall(deps, "e", D_NUMBER);
	}

	test.each([
		{ how: "merely stated", confirmed: false },
		{ how: "confirmed on D's own call", confirmed: true },
	])(
		"D's number $how: an unconfirmed read-back of it on E's call leaves D untouched and stores no phone for E",
		async ({ confirmed }) => {
			const { closeUnfinishedActions } = close;
			const e = await dHolds(confirmed);
			const before = await contactNamed("Dee Testfake");
			const correction = await proposeAs(deps, e, "save_caller_details", {
				full_name: "Eve Testfake",
				phone_e164: D_NUMBER,
			});
			await closeUnfinishedActions(deps, e);
			const after = await contactNamed("Dee Testfake");
			expect(after?.phoneE164).toBe(D_NUMBER);
			expect(after?.phoneOwnership).toBe(before?.phoneOwnership);
			expect(after?.phoneVerifiedAt).toEqual(before?.phoneVerifiedAt);
			expect(after?.phoneRaw ?? null).toBe(before?.phoneRaw ?? null);
			const eve = await contactNamed("Eve Testfake");
			expect(eve?.phoneE164 ?? null).toBeNull();
			expect(eve?.phoneRaw ?? null).toBeNull();
			expect(await reviewBodies(e)).toEqual([PARTIAL_BODY]);
			expect((await actionRow(deps, correction)).payload).toMatchObject({
				phone_e164: D_NUMBER,
			});
			await expectTasksFreeOf(deps, e, ["Eve", "Dee", "0166"]);
		},
	);

	test.each([
		{ how: "merely stated", confirmed: false },
		{ how: "confirmed on D's own call", confirmed: true },
	])(
		"control (today's behaviour, unchanged): a CONFIRMED save of D's number ($how) on E's line moves it to E",
		async ({ confirmed }) => {
			const e = await dHolds(confirmed);
			await saveConfirmedCallerDetails(deps, e, {
				full_name: "Eve Testfake",
				phone_e164: D_NUMBER,
			});
			// contacts.ts: the line owner confirming their own number takes it from a contact that
			// holds it as 'stated' (verified or not); D keeps it as phone_raw only.
			const d = await contactNamed("Dee Testfake");
			expect([
				d?.phoneE164 ?? null,
				d?.phoneVerifiedAt ?? null,
				d?.phoneRaw,
			]).toEqual([null, null, D_NUMBER]);
			const eve = await contactNamed("Eve Testfake");
			expect([eve?.phoneE164, eve?.phoneOwnership]).toEqual([
				D_NUMBER,
				"caller_id",
			]);
			expect(expectPresent(eve).phoneVerifiedAt).not.toBeNull();
		},
	);
});

describe("control: no phone on record and the number held by nobody", () => {
	test("the unverified number is stored and the body is the all-stored text", async () => {
		const { closeUnfinishedActions } = close;
		const call = await openCall(deps, "c", null);
		await saveConfirmedCallerDetails(deps, call, {
			full_name: ZED,
			email: "zed.testfake@example.invalid",
		});
		await proposeAs(deps, call, "save_caller_details", {
			phone_e164: "+14165550155",
		});
		await closeUnfinishedActions(deps, call);
		const contact = await contactNamed(ZED);
		expect([contact?.phoneE164, contact?.phoneVerifiedAt ?? null]).toEqual([
			"+14165550155",
			null,
		]);
		expect(await reviewBodies(call)).toEqual([PROPOSED_BODY]);
	});
});
