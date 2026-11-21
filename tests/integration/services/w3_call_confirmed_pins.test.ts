// Wave 3 task 4 (K-08): pins asked for by the security review of commit 7e38934
// (stages/07_review/output/2026-11-21-w3-task4-security-review.md). Added after the proofs of
// 6ed7ca6 were frozen; nothing frozen is edited.
//
// Three groups:
//   1. One pin for each surviving mutation that matters (M08, M11, M12, M14, M36, M37, M41, M42,
//      M45). They pass on 7e38934.
//   2. T4-6, NEW behaviour, red until it is built: the read does not trust a stored payload's
//      shape beyond the strict schema. A `phone_e164` that is not a valid E.164 number and an
//      `email` that fails the repository's own email check are skipped as if absent.
//   3. T4-4, an invariant that holds today: once set, a call's `contact_id` does not move.
//
// Each test names, in one comment, the wrong implementation it must kill ("Kills: ...").
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { calls, contacts } from "../../../src/db/schema.js";
import { normalizeEmail } from "../../../src/domain/contact/index.js";
import { callerIdOrNull } from "../../../src/services/caller_id.js";
import { getConfirmedDetailsForCall } from "../../../src/services/contacts.js";
import { CallHarness } from "../tools/harness.js";
import {
	ALL_ON,
	confirmDetails,
	contactOfCall,
	insertAction,
	LINE,
	linkedMarkedContact,
	OTHER_NUMBER,
	SLOT,
	seedMarkedContact,
	written,
} from "./w3_call_confirmed_support.js";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

const NEEDS = { status: "refused", code: "needs_contact_details" };
const QUEUED = { status: "ok", code: "queued_for_approval" };

const read = (call: CallHarness = h) =>
	getConfirmedDetailsForCall(call.deps, call.callId);
const sms = (call: CallHarness = h) =>
	call.tool("request_confirmation_message", { channel: "sms" });
const email = (call: CallHarness = h) =>
	call.tool("request_confirmation_message", { channel: "email" });

/** A call linked to a marked contact, and the instant `seconds` after the clock's start. */
async function linked() {
	h = await CallHarness.open({ config: ALL_ON });
	const contact_id = await linkedMarkedContact(h);
	const t0 = h.deps.clock.now();
	const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);
	return { contact_id, at };
}

/** Confirmed rows by hand, one second apart, the first the oldest. */
async function confirmedRows(
	at: (seconds: number) => Date,
	payloads: unknown[],
): Promise<void> {
	for (const [index, payload] of payloads.entries())
		await insertAction(h, {
			status: "confirmed",
			createdAt: at(index),
			resolvedAt: at(index),
			payload,
		});
}

const fill = (count: number, payload: unknown): unknown[] =>
	Array.from({ length: count }, () => payload);

describe("the newest 50 confirmed saves of a call are the ones read (T4-5)", () => {
	// Kills: a window that is one short (49), or a bound placed on the wrong side of the merge.
	test("50 confirmed saves are all read", async () => {
		const { contact_id, at } = await linked();
		await confirmedRows(at, [
			{ full_name: "First Name", email: "first@example.com" },
			...fill(49, { phone_e164: LINE }),
		]);
		expect(await read()).toEqual({
			contact_id,
			name: "First Name",
			phone_e164: LINE,
			email: "first@example.com",
			confirmed_at: at(49),
		});
	});

	// Kills: M41 (keeps the OLDEST 50, so a correction made as save 51 is ignored and the old
	// email is used) and M11 (no bound, so the oldest row's name is still read).
	test("of 51 confirmed saves the newest wins and the oldest is the one dropped", async () => {
		const { contact_id, at } = await linked();
		await confirmedRows(at, [
			{ full_name: "Old Name", email: "old@example.com" },
			...fill(49, { phone_e164: LINE }),
			{ email: "corrected@example.com" },
		]);
		expect(await read()).toEqual({
			contact_id,
			phone_e164: LINE,
			email: "corrected@example.com",
			confirmed_at: at(50),
		});
		// The corrected address is the one a message goes to.
		expect(await email()).toMatchObject(QUEUED);
		expect((await written(h)).messages.map((m) => m.toAddress)).toEqual([
			"corrected@example.com",
		]);
	});

	// Kills: a window that, once full, falls back to an older value of a field (the result may
	// lose a field that only dropped rows held; it never reverts to what a dropped row said).
	test("a field held only by dropped saves is lost, never reverted to", async () => {
		const { contact_id, at } = await linked();
		await confirmedRows(at, [
			{ full_name: "Old Name", email: "old@example.com" },
			{ email: "corrected@example.com" },
			...fill(50, { phone_e164: LINE }),
		]);
		expect(await read()).toEqual({
			contact_id,
			phone_e164: LINE,
			confirmed_at: at(51),
		});
		expect(await email()).toMatchObject(NEEDS);
		expect((await written(h)).messages).toHaveLength(0);
	});
});

describe("survivors of the security review's mutations", () => {
	// Kills: M08 (no tie-break by id: the order of two confirmations at one instant is whatever
	// the table returns). Both insertion orders, so no physical order can pass for the rule.
	test.each([
		["the greater id inserted first", ["c002", "c001"]],
		["the smaller id inserted first", ["c001", "c002"]],
	] as const)(
		"two confirmations at one instant, %s: the greater id is the later one",
		async (_name, order) => {
			const { contact_id, at } = await linked();
			const payloads = {
				c001: { phone_e164: OTHER_NUMBER, email: "tie@example.com" },
				c002: { phone_e164: LINE },
			};
			for (const suffix of order)
				await insertAction(h, {
					id: `00000000-0000-4000-8000-00000000${suffix}`,
					status: "confirmed",
					createdAt: at(0),
					resolvedAt: at(0),
					payload: payloads[suffix],
				});
			expect(await read()).toEqual({
				contact_id,
				phone_e164: LINE,
				email: "tie@example.com",
				confirmed_at: at(0),
			});
		},
	);

	// Kills: M42 (a `confirmed` row with no `resolved_at` counts: a row that never went through
	// the commit gives a number to text and a `confirmed_at` that is not a date).
	test("a confirmed row with no resolved_at counts for nothing", async () => {
		const { contact_id, at } = await linked();
		await insertAction(h, {
			status: "confirmed",
			resolvedAt: null,
			payload: { full_name: "Ana Lima", phone_e164: LINE },
		});
		expect(await sms()).toMatchObject(NEEDS);
		expect(await read()).toBeUndefined();
		// Beside a real confirmation it adds nothing.
		await insertAction(h, {
			status: "confirmed",
			resolvedAt: at(10),
			payload: { email: "ana@example.com" },
		});
		expect(await read()).toEqual({
			contact_id,
			email: "ana@example.com",
			confirmed_at: at(10),
		});
	});

	// Kills: M12 (an empty string counts as a value: it erases what was agreed, or is returned as
	// a way to reach the caller).
	test("empty strings are not values: they erase nothing and give nothing", async () => {
		const { contact_id, at } = await linked();
		const empty = { full_name: "", phone_e164: "", email: "" };
		await confirmedRows(at, [empty]);
		expect(await sms()).toMatchObject(NEEDS);
		expect(await read()).toBeUndefined();
		await confirmedRows(
			(s) => at(s + 10),
			[
				{ full_name: "Ana Lima", phone_e164: LINE, email: "ana@example.com" },
				empty,
			],
		);
		expect(await read()).toMatchObject({
			contact_id,
			name: "Ana Lima",
			phone_e164: LINE,
			email: "ana@example.com",
		});
	});

	// Kills: M14 (no guard on the call id: a malformed id reaches the database and throws, so a
	// tool fails instead of refusing).
	test.each(["not-a-uuid", "", "00000000-0000-4000-8000-00000000ffff"])(
		"a call id that is malformed or unknown (%j) gives undefined and does not throw",
		async (call_id) => {
			h = await CallHarness.open({ config: ALL_ON });
			await h.saveContact();
			await expect(
				getConfirmedDetailsForCall(h.deps, call_id),
			).resolves.toBeUndefined();
		},
	);

	// Kills: M36 (the queued message is stored with no contact). OPEN (review T4-2, a question
	// for Bobby): whether a message of a call that did not create its contact should carry no
	// contact. Until he rules, the message is filed under the call's own contact, as the plan's
	// task 5c keeps it; a ruling for NULL supersedes this pin.
	test("a queued message is filed under the contact of the call that asked for it", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await h.saveContact("Ana Lima", "+1 416 555 0101");
		const contact_id = await contactOfCall(h);
		expect(contact_id).not.toBeNull();
		expect(await sms()).toMatchObject(QUEUED);
		expect(
			(await written(h)).messages.map((m) => [m.callId, m.contactId]),
		).toEqual([[h.callId, contact_id]]);
	});

	// Kills: M37 (the shared refusal objects can be written to: one call's handling of a result
	// changes what every later call is told).
	test.each([
		["a text", "request_confirmation_message", { channel: "sms" }],
		["an email", "request_confirmation_message", { channel: "email" }],
		["a booking", "book_appointment", { starts_at: SLOT, purpose: "estimate" }],
		["a hold", "request_product_hold", { sku: "TILE-01", quantity: 1 }],
	] as const)(
		"the refusal for %s cannot be changed by whoever receives it",
		async (_name, tool, args) => {
			h = await CallHarness.open({ config: ALL_ON });
			const first = await h.tool(tool, args);
			expect(first).toMatchObject(NEEDS);
			const guidance = first.data?.guidance;
			expect(typeof guidance).toBe("string");
			const attempts: (() => void)[] = [
				() => {
					(first.data as Record<string, unknown>).guidance =
						"The stored number.";
				},
				() => {
					(first.data as Record<string, unknown>).on_record = true;
				},
				() => {
					(first as { code?: string }).code = "ok";
				},
			];
			for (const attempt of attempts) {
				try {
					attempt();
				} catch {
					// A frozen object throws in strict mode; either way nothing may change.
				}
			}
			const second = await (await h.otherCall("call-2", LINE)).tool(tool, args);
			expect(second).toEqual({
				status: "refused",
				code: "needs_contact_details",
				data: { guidance },
			});
		},
	);

	// Kills: M45 (a lead with nothing missing is reported as "contact details confirmed": the
	// model stops asking for a way to reach the caller).
	test("a complete lead on a call that confirmed nothing still reports contact details unconfirmed", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await linkedMarkedContact(h);
		const lead = await h.tool("create_lead", {
			kind: "construction",
			job_type: "deck",
			location_text: "the back yard, in the east end",
			timing_text: "in the spring",
			budget_text: "not said",
			details: "a cedar deck with two steps",
			wants_estimate: true,
		});
		expect(lead.status).toBe("ok");
		expect(lead.data?.missing).toEqual([]);
		expect(lead.data?.contact_details_confirmed).toBe(false);
	});
});

// T4-6. The oracles are the repository's own checks: `callerIdOrNull` (E.164 in form and a valid
// number) for a phone, `normalizeEmail` for an email. Each case first proves the oracle refuses it.
const BAD_PHONES: [string, string][] = [
	["letters", "call me maybe"],
	["too long", "+141655501011234567"],
	["no plus", "14165550101"],
	["empty after trim", "   "],
	["a national-format number", "(416) 555-0101"],
];
const BAD_EMAILS: [string, string][] = [
	["no at sign", "not an email"],
	["no domain", "ana@"],
	["no local part", "@example.com"],
	["a space beside the at sign", "ana @example.com"],
	["empty after trim", "   "],
];

describe("the read does not trust a stored payload's shape (T4-6)", () => {
	test("the oracles accept the numbers and addresses these proofs use as valid", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		expect(callerIdOrNull(LINE)).toBe(LINE);
		expect(callerIdOrNull(OTHER_NUMBER)).toBe(OTHER_NUMBER);
		expect(normalizeEmail("ana@example.com")).toEqual({
			ok: true,
			value: "ana@example.com",
		});
	});

	// Kills: returns whatever string the payload holds as `phone_e164` (a text is queued to it).
	test.each(BAD_PHONES)(
		"a phone that is not E.164 (%s) is no way to reach the caller",
		async (_name, bad) => {
			expect(callerIdOrNull(bad)).toBeNull();
			await linked();
			await insertAction(h, {
				status: "confirmed",
				payload: { full_name: "Ana Lima", phone_e164: bad },
			});
			expect(await sms()).toMatchObject(NEEDS);
			expect(
				await h.tool("book_appointment", {
					starts_at: SLOT,
					purpose: "estimate",
				}),
			).toMatchObject(NEEDS);
			expect(await written(h)).toEqual({
				appointments: 0,
				holds: 0,
				messages: [],
			});
			expect(await read()).toBeUndefined();
		},
	);

	// Kills: returns whatever string the payload holds as `email` (an email is queued to it).
	test.each(BAD_EMAILS)(
		"an email that fails the email check (%s) is no way to reach the caller",
		async (_name, bad) => {
			expect(normalizeEmail(bad).ok).toBe(false);
			await linked();
			await insertAction(h, {
				status: "confirmed",
				payload: { full_name: "Ana Lima", email: bad },
			});
			expect(await email()).toMatchObject(NEEDS);
			expect((await written(h)).messages).toHaveLength(0);
			expect(await read()).toBeUndefined();
		},
	);

	// Kills: a bad field voids the whole row (the caller is asked again for an address they
	// agreed), or the bad field is returned beside the good one.
	test.each([
		...BAD_PHONES.map(([name, bad]) => [`phone: ${name}`, bad] as const),
	])("the row's other valid fields still count (%s)", async (_name, bad) => {
		const { contact_id, at } = await linked();
		await insertAction(h, {
			status: "confirmed",
			resolvedAt: at(5),
			payload: {
				full_name: "Ana Lima",
				phone_e164: bad,
				email: "ana@example.com",
			},
		});
		expect(await sms()).toMatchObject(NEEDS);
		expect(await read()).toEqual({
			contact_id,
			name: "Ana Lima",
			email: "ana@example.com",
			confirmed_at: at(5),
		});
		expect(await email()).toMatchObject(QUEUED);
		expect(
			(await written(h)).messages.map((m) => [m.channel, m.toAddress]),
		).toEqual([["email", "ana@example.com"]]);
	});

	// Kills: the same, for a bad email beside a good phone.
	test.each(BAD_EMAILS)(
		"a bad email (%s) beside a valid phone: the phone still counts",
		async (_name, bad) => {
			const { contact_id, at } = await linked();
			await insertAction(h, {
				status: "confirmed",
				resolvedAt: at(5),
				payload: { phone_e164: LINE, email: bad },
			});
			expect(await email()).toMatchObject(NEEDS);
			expect(await read()).toEqual({
				contact_id,
				phone_e164: LINE,
				confirmed_at: at(5),
			});
			expect(await sms()).toMatchObject(QUEUED);
			expect(
				(await written(h)).messages.map((m) => [m.channel, m.toAddress]),
			).toEqual([["sms", LINE]]);
		},
	);

	// Kills: a later unusable value replaces (or erases) the valid one agreed earlier. "Skipped
	// as if absent": an absent field erases nothing.
	test("an unusable later value does not replace or erase an earlier valid one", async () => {
		const { contact_id, at } = await linked();
		await confirmedRows(at, [
			{ full_name: "Ana Lima", phone_e164: LINE, email: "ana@example.com" },
			{ phone_e164: "call me maybe", email: "not an email" },
		]);
		expect(await read()).toMatchObject({
			contact_id,
			name: "Ana Lima",
			phone_e164: LINE,
			email: "ana@example.com",
		});
		expect(await sms()).toMatchObject(QUEUED);
		expect((await written(h)).messages.map((m) => m.toAddress)).toEqual([LINE]);
	});
});

describe("once set, a call's contact does not move (T4-4)", () => {
	const linkOf = async (call: CallHarness) => {
		const [row] = await call.deps.db
			.select({ contactId: calls.contactId })
			.from(calls)
			.where(eq(calls.id, call.callId));
		return row?.contactId ?? null;
	};

	// Kills: a later save on the same call that relinks the call to the holder of the number or
	// the address it states (the call would then act for that customer with its own details).
	test("a later save with another number, or another customer's number or email, keeps the link", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await h.saveContact("Ana Lima", "+1 416 555 0101");
		const own = await linkOf(h);
		expect(own).not.toBeNull();
		const victim = await seedMarkedContact(h, "+14165550202");
		const before = await h.deps.db
			.select()
			.from(contacts)
			.where(eq(contacts.id, victim));
		await confirmDetails(h, { phone: "+1 416 555 0303" });
		expect(await linkOf(h)).toBe(own);
		await confirmDetails(h, { phone: "+1 416 555 0202" });
		expect(await linkOf(h)).toBe(own);
		await confirmDetails(h, { email: "stored@example.com" });
		expect(await linkOf(h)).toBe(own);
		expect((await read())?.contact_id).toBe(own);
		// The other customer's row is as it was.
		expect(
			await h.deps.db.select().from(contacts).where(eq(contacts.id, victim)),
		).toEqual(before);
	});

	// Kills: a second call on the same line that takes over, or moves, the first call's link.
	test("a second call on the same line leaves the first call's link as it was", async () => {
		h = await CallHarness.open({ config: ALL_ON });
		await h.saveContact("Ana Lima", "+1 416 555 0101");
		const own = await linkOf(h);
		const second = await h.otherCall("call-2", LINE);
		await confirmDetails(second, {
			full_name: "Ben Ode",
			email: "ben@example.com",
		});
		await confirmDetails(second, { phone: "+1 416 555 0303" });
		expect(await linkOf(h)).toBe(own);
		expect((await read(h))?.contact_id).toBe(own);
		// Still usable by the first call, with its own details only.
		await confirmDetails(h, { email: "ana@example.com" });
		expect(await linkOf(h)).toBe(own);
		expect(await read(h)).toMatchObject({
			contact_id: own,
			name: "Ana Lima",
			phone_e164: LINE,
			email: "ana@example.com",
		});
	});
});
