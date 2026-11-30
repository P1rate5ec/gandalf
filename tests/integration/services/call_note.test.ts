// F-01, Task 4: the records of a note. Confirmations are the receptionist's own tools' rows. "By
// call_id": nothing of the contact's record, of another call or of a later edit is in a note.
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	appointments,
	auditEvents,
	calls,
	callTurns,
	contacts,
	leads,
	outboundMessages,
	ownerAlerts,
	pendingActions,
	productRequests,
	products,
	tasks,
} from "../../../src/db/schema.js";
import { type CallNote, noteText } from "../../../src/domain/call_note/note.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import type { LeadKind, TaskKind } from "../../../src/domain/shared/enums.js";
import { recordAudit } from "../../../src/services/audit.js";
import { buildCallNote } from "../../../src/services/call_note.js";
import { readNoteRecords } from "../../../src/services/call_note_records.js";
import { appendTurn, endCall } from "../../../src/services/calls.js";
import { withdrawCardFromStorage } from "../../../src/services/card_withdrawal.js";
import {
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../../../src/services/contacts.js";
import {
	PHONE_NOT_KEPT,
	raiseIfNumberNotKept,
} from "../../../src/services/number_not_kept.js";
import {
	deleteContactData,
	purgeExpiredTranscripts,
} from "../../../src/services/retention.js";
import { purgeExpiredPersonalData } from "../../../src/services/retention_age.js";
import {
	CARD_LIKE_A_PHONE,
	LEAK,
	revealed,
} from "../../unit/receptionist/card_parts_support.js";
import { CallHarness } from "../tools/harness.js";
import { SCHEDULING_CONFIG } from "./support.js";

const LINE = "+14165550199";
const NUMBER = "+14165550107";
const SLOT = "2030-01-08T15:00:00.000Z";
const NEW_SLOT = "2030-01-09T16:00:00.000Z";
const CONFIG = {
	...SCHEDULING_CONFIG,
	website: { services: [{ name: "Roof repair" }] },
};
const CONFIRMED = "(confirmed on this call)";
const MINUTE = 60_000;

let h: CallHarness;
beforeEach(async () => {
	h = await CallHarness.open({ config: CONFIG, from: LINE });
});
afterEach(() => h.deps.close());

const later = (ms = MINUTE) => h.deps.clock.advance(ms);
async function end(
	call = h,
	reason: Parameters<typeof endCall>[2] = "caller_hangup",
): Promise<void> {
	await endCall(call.deps, call.callId, reason);
}
async function noteOf(
	id = h.callId,
): Promise<Extract<CallNote, { state: "note" }>> {
	const note = await buildCallNote(h.deps, id);
	if (note?.state !== "note") throw new Error(`no note: ${note?.state}`);
	return note;
}
const text = async (id = h.callId) => (await noteOf(id)).lines.join(" ");

/** A details action as stored, with what the test changes. */
async function action(
	over: Partial<typeof pendingActions.$inferInsert> = {},
): Promise<void> {
	await h.deps.db.insert(pendingActions).values({
		callId: h.callId,
		toolName: "save_caller_details",
		payload: { full_name: "Maria Lopez", phone_e164: NUMBER },
		payloadHash: "hash",
		readBack: "I have your name.",
		status: "confirmed",
		issuedAfterCallerSeq: 1,
		expiresAt: new Date(h.deps.clock.now().getTime() + 10 * MINUTE),
		createdAt: h.deps.clock.now(),
		resolvedAt: h.deps.clock.now(),
		result: { status: "ok", code: null },
		...over,
	});
}
const task = (kind: TaskKind, over: Partial<typeof tasks.$inferInsert> = {}) =>
	h.deps.db.insert(tasks).values({
		kind,
		title: "A task",
		callId: h.callId,
		createdAt: h.deps.clock.now(),
		updatedAt: h.deps.clock.now(),
		...over,
	});
const lead = (kind: LeadKind, over: Partial<typeof leads.$inferInsert> = {}) =>
	h.deps.db.insert(leads).values({
		kind,
		callId: h.callId,
		createdAt: h.deps.clock.now(),
		updatedAt: h.deps.clock.now(),
		...over,
	});

describe("who called", () => {
	test("confirmed on this call, through the real save and yes", async () => {
		await h.callerSays("Hello");
		await h.saveContact("Maria Lopez", "+1 416 555 0107");
		await end();
		const note = await noteOf();
		expect(note.lines[0]).toBe(`Maria Lopez ${CONFIRMED}.`);
		expect(note.lines).toContain(`Call back 416 555 0107 ${CONFIRMED}.`);
		expect(note.labels).toEqual(["Test call"]);
	});

	test("read back and not agreed to is not confirmed; turned down is not shown", async () => {
		await h.callerSays("Hello");
		const asked = await h.tool("save_caller_details", {
			full_name: "Maria Lopez",
			phone: "+1 416 555 0107",
		});
		expect(asked.status).toBe("needs_confirmation");
		await end();
		const said = await text();
		expect(said).toContain("Maria Lopez (not confirmed).");
		expect(said).toContain("Number given 416 555 0107 (not confirmed).");
		await h.dtmf("2");
		expect(
			(await h.actionRow(String(asked.data?.confirmation_id))).status,
		).toBe("declined");
		const after = await text();
		expect(after).not.toMatch(/Maria|0107/);
	});

	// Catches: the contact's record joined in. It is what a later call or an edit changes.
	test("a later call or an edit of the contact changes nothing here", async () => {
		await h.callerSays("Hello");
		await h.saveContact("Maria Lopez", "+1 416 555 0107");
		await end();
		const before = await noteOf();
		later();
		const second = await h.otherCall("call-2", LINE);
		await second.callerSays("Hello");
		await second.saveContact("Other Name", "+1 416 555 0188");
		await end(second);
		for (const [i, one] of (await h.deps.db.select().from(contacts)).entries())
			await h.deps.db
				.update(contacts)
				.set({ fullName: "Edited By Hand", phoneE164: `+1416555017${i}` })
				.where(eq(contacts.id, one.id));
		expect(await noteOf()).toEqual(before);
		const other = await text(second.callId);
		expect(other).toContain(`Other Name ${CONFIRMED}.`);
		expect(other).not.toMatch(/Maria|Edited|0107|017\d/);
	});

	test("another call's confirmation is never this call's", async () => {
		await h.callerSays("Hello");
		await h.saveContact("Maria Lopez", "+1 416 555 0107");
		await end();
		const second = await h.otherCall("call-2", LINE);
		await second.callerSays("Hello again");
		// The very same person, linked by the office to the second call.
		const [one] = await h.deps.db.select().from(contacts);
		await h.deps.db
			.update(calls)
			.set({ contactId: one?.id ?? null })
			.where(eq(calls.id, second.callId));
		await end(second);
		const said = await text(second.callId);
		expect(said).not.toMatch(/Maria|0107|\(confirmed/);
		expect(said).toContain(
			"They called from 416 555 0199 (not proof of who called).",
		);
	});

	// Catches: status alone; a result that is missing; a result that says something else.
	test.each([
		["an error", { status: "error", code: "internal" }],
		["nothing", null],
		["a word", "ok"],
		["a refusal", { status: "refused" }],
		["not the result's own status", { data: { status: "ok" } }],
	])(
		"confirmed whose commit answered %s is not confirmed",
		async (_, result) => {
			await h.callerSays("Hello");
			await action({ result });
			await end();
			const said = await text();
			expect(said).toContain("Maria Lopez (not confirmed).");
			expect(said).not.toContain(CONFIRMED);
		},
	);

	// Catches: another tool's confirmed action read as a person's details.
	test("the payload of another tool is not a person's details", async () => {
		await h.callerSays("Hello");
		await action({ toolName: "request_callback" });
		await end();
		expect(await text()).not.toMatch(/Maria|0107/);
	});

	test("saved without a read-back: fixed words and no value", async () => {
		await h.callerSays("Hello");
		await saveUnverifiedCallerDetails(h.deps, h.callId, {
			full_name: "Maria Lopez",
			phone_e164: NUMBER,
			email: "maria@example.test",
		});
		await end();
		const note = JSON.stringify(await noteOf());
		expect(note).toContain("Details were given. Not confirmed.");
		expect(note).not.toMatch(/Maria|0107|example/);
	});

	// Catches: the contact's "verified" mark read in place of this call's own action.
	test("a contact verified by another path on this call is still no confirmation of it", async () => {
		await h.callerSays("Hello");
		await saveConfirmedCallerDetails(h.deps, h.callId, {
			full_name: "Maria Lopez",
			phone_e164: NUMBER,
		});
		await end();
		expect(await text()).not.toMatch(/Maria|0107|\(confirmed/);
	});

	// Review Focus 1. Inserted as rows: the save's own rule refuses such names today, and the note
	// may not rest on it (an older row, a spool record).
	test("a hostile name in the row is stripped in the note", async () => {
		await h.callerSays("Hello");
		await action({
			payload: {
				full_name: "Maria\u202e https://evil.example/x",
				phone_raw: "call evil.example",
			},
		});
		await end();
		const note = JSON.stringify(await noteOf());
		expect(note).toContain("Maria");
		expect(note).not.toMatch(/evil|https?:|\u202e/);
	});

	test("a raw phone is shown as it was kept", async () => {
		await h.callerSays("Hello");
		await action({ payload: { phone_raw: "5550107" } });
		await end();
		expect(await text()).toContain(`Call back 5550107 ${CONFIRMED}.`);
	});
});

describe("card digits", () => {
	const HIDDEN = "A number was given and is not shown";
	async function cardEvent(action_name: string): Promise<void> {
		await recordAudit(h.deps.db, {
			actor_type: "system",
			action: action_name,
			entity_type: "call_turn",
			entity_id: randomUUID(),
			call_id: h.callId,
			data: { count: 1, role: "caller" },
			at: h.deps.clock.now(),
		});
	}

	// Review Focus 2: the first ten digits of a published test card are a Canadian-plan number. The
	// confirmed action stands through the real withdrawal, so only the note's own rule hides it.
	test("a card typed in parts, the first part confirmed as the phone", async () => {
		await h.callerSays("My number is 401 288 8888");
		await h.saveContact("Maria Lopez", "+1 401 288 8888");
		later();
		await appendTurn(h.deps, h.callId, {
			role: "caller",
			kind: "dtmf",
			text: "881881",
		});
		const turns = await h.deps.db
			.select()
			.from(callTurns)
			.where(eq(callTurns.callId, h.callId));
		await withdrawCardFromStorage(h.deps, h.callId, {
			cards: [CARD_LIKE_A_PHONE],
			burned_digits: [CARD_LIKE_A_PHONE],
			caller_rows: turns
				.filter((t) => t.role === "caller" && /401|881881/.test(t.text))
				.map((t) => ({ id: t.id, text: CARD_REDACTION_MARK })),
			masked_rows: [],
		});
		await cardEvent("card_redacted");
		await end();
		// The control: the digits are still in the row, confirmed.
		const [row] = await h.deps.db
			.select()
			.from(pendingActions)
			.where(eq(pendingActions.callId, h.callId));
		expect(row?.status).toBe("confirmed");
		expect(JSON.stringify(row?.payload)).toContain("4012888888");
		const note = JSON.stringify(await noteOf());
		expect(revealed(note, CARD_LIKE_A_PHONE)).toBeLessThan(LEAK);
		expect(note).toContain(HIDDEN);
		expect(note).toContain(`Maria Lopez ${CONFIRMED}.`);
	});

	test.each([
		"card_redacted",
		"action_card_withdrawn",
		"contact_phone_withdrawn",
	])("after %s only a number confirmed later is shown", async (event) => {
		await h.callerSays("Hello");
		await action({ payload: { phone_e164: "+14165550108" } });
		later();
		await cardEvent(event);
		await end();
		expect(await text()).not.toContain("0108");
		expect(await text()).toContain(HIDDEN);
		await action({ payload: { phone_e164: NUMBER } });
		// The same moment as the event: not strictly after.
		expect(await text()).not.toContain("0107");
		later();
		await action({ payload: { phone_e164: "+14165550109" } });
		const said = await text();
		expect(said).toContain(`Call back 416 555 0109 ${CONFIRMED}.`);
		expect(said).not.toMatch(/0107|0108/);
		// A second event, later still, hides that one too. Catches: the first event's time used.
		later();
		await cardEvent(event);
		expect(await text()).not.toContain("0109");
	});

	test("another call's card hides nothing here", async () => {
		await h.callerSays("Hello");
		await action();
		const second = await h.otherCall("call-2", LINE);
		later();
		await second.callerSays("4111 1111 1111 1111");
		await end();
		expect(await second.auditActions()).toContain("card_redacted");
		expect(await text()).toContain(`Call back 416 555 0107 ${CONFIRMED}.`);
	});

	// Catches: a row that carries the mark and no audit (an import of an old record).
	test("a mark in a turn with no event hides a number whatever its time", async () => {
		await h.deps.db.insert(callTurns).values({
			callId: h.callId,
			seq: 90,
			role: "caller",
			kind: "speech",
			text: `it is ${CARD_REDACTION_MARK}`,
		});
		later();
		await action({ payload: { full_name: "Maria Lopez", phone_e164: NUMBER } });
		await end();
		expect(await text()).not.toContain("0107");
		expect(await text()).toContain(`Maria Lopez ${CONFIRMED}.`);
	});

	test("a withdrawn phone: the hidden words, and what waits names the follow-up", async () => {
		await h.callerSays("Hello");
		await action({
			payload: { full_name: "Maria Lopez" },
			status: "expired",
			result: { [PHONE_NOT_KEPT]: true },
		});
		expect(await raiseIfNumberNotKept(h.deps, h.callId)).toBe(true);
		await end();
		const note = await noteOf();
		expect(note.lines.join(" ")).toContain(HIDDEN);
		expect(note.lines[0]).toBe("Maria Lopez (not confirmed).");
		expect(note.lines.at(-1)).toMatch(/^For you: .*follow/i);
	});

	test("a spoken or keyed card is nowhere in the note", async () => {
		for (const said of [
			"4111 1111 1111 1111",
			"my card is 4242424242424242 thanks",
		])
			await h.callerSays(said);
		await h.callerPresses("378282246310005");
		await end();
		expect(JSON.stringify(await noteOf())).not.toMatch(
			/4111|4242|3782|card number removed/,
		);
	});
});

// Security review S-1: the receptionist's own tool keeps a number with its extension in
// `phone_raw` and the number alone in `phone_e164`. Card digits said as a number and its extension
// must not reach the note by the number alone.
describe("S-1: a card said as a number and its extension", () => {
	const CARD = "4242424242424242";
	const HIDDEN = "A number was given and is not shown";
	async function judged(): Promise<void> {
		const note = await noteOf();
		const page = note.lines.join(" ");
		const sent = noteText(note) ?? "";
		for (const said of [JSON.stringify(note), page, sent]) {
			expect(revealed(said, CARD)).toBeLessThan(LEAK);
			expect(said).not.toMatch(/424/);
		}
		expect(page).toContain(HIDDEN);
		expect(sent).toContain("is not shown");
		expect(page).toContain(`Maria Lopez ${CONFIRMED}.`);
	}

	test("through the real save and yes", async () => {
		await h.callerSays("Hello");
		await h.saveContact("Maria Lopez", "424 242 4242 ext 424242");
		await end();
		// The control: the shape the tool writes, which the lane's own test did not use.
		const [row] = await h.deps.db
			.select()
			.from(pendingActions)
			.where(eq(pendingActions.callId, h.callId));
		expect(row?.status).toBe("confirmed");
		expect(row?.payload).toMatchObject({
			phone_e164: "+14242424242",
			phone_raw: expect.stringContaining("ext 424242"),
		});
		await judged();
	});

	test("a stored row: the extension in phone_raw only", async () => {
		await h.callerSays("Hello");
		await action({
			payload: {
				full_name: "Maria Lopez",
				phone_e164: "+14242424242",
				phone_raw: "+14242424242 ext 424242",
			},
		});
		await end();
		await judged();
	});
});

// Security review S-8, Bobby's ruling (via the CTO, 2026-11-29): PAGE ONLY. What the caller never
// agreed to stays in the note's lines, marked, and is left out of its text.
test("S-8: a proposal not agreed to, through the real tool, is in the lines and not the text", async () => {
	await h.callerSays("Hello");
	const asked = await h.tool("save_caller_details", {
		full_name: "Maria Lopez",
		phone: "+1 416 555 0107",
	});
	expect(asked.status).toBe("needs_confirmation");
	await end();
	const note = await noteOf();
	expect(note.lines).toContain("Maria Lopez (not confirmed).");
	expect(note.lines).toContain("Number given 416 555 0107 (not confirmed).");
	const sent = noteText(note) ?? "";
	expect(sent).not.toMatch(/Maria|Lopez|0107|Number given|\(not confirmed\)/);
	expect(sent).toContain(
		"They called from 416 555 0199 (not proof of who called).",
	);
});

describe("what they wanted and what came of it", () => {
	const MODEL = "zebra-quartz";

	// Catches: any column a model, or the caller, wrote.
	test("model text never shows", async () => {
		await h.callerSays(`I want a ${MODEL}`);
		await h.saveContact("Maria Lopez", "+1 416 555 0107");
		const booked = await h.proposeAndConfirm("book_appointment", {
			starts_at: SLOT,
			purpose: MODEL,
		});
		expect(booked.status).toBe("ok");
		await h.deps.db.update(pendingActions).set({ readBack: MODEL });
		await lead("construction", {
			jobType: MODEL,
			locationText: MODEL,
			timingText: MODEL,
			budgetText: MODEL,
			details: MODEL,
		});
		await task("estimate_request", { title: MODEL, body: MODEL });
		await h.deps.db.insert(callTurns).values({
			callId: h.callId,
			seq: 91,
			role: "assistant",
			kind: "speech",
			text: MODEL,
		});
		await h.deps.db.insert(outboundMessages).values({
			callId: h.callId,
			channel: "sms",
			toAddress: NUMBER,
			template: MODEL,
			body: MODEL,
			idempotencyKey: "m-1",
		});
		await endCall(h.deps, h.callId, "caller_hangup", MODEL);
		const note = JSON.stringify(await noteOf());
		expect(note).not.toContain(MODEL);
		expect(note).toContain("Construction inquiry.");
		expect(note).toContain("Booked Tue 8 Jan 10:00.");
		expect(note).toContain("1 message to approve");
	});

	test("a service by its configured name only", async () => {
		await h.callerSays("Hello");
		await lead("construction", { jobType: "Roof repair" });
		await end();
		expect(await text()).toContain("Construction inquiry: Roof repair.");
		// Every note holds "(not proof of who called)": the word is looked for whole.
		for (const jobType of [
			"Roof repair today",
			"roof repair",
			" Roof repair ",
		]) {
			await h.deps.db.update(leads).set({ jobType });
			expect(await text(), jobType).not.toMatch(/\broof\b/i);
		}
	});

	test("what waits is this call's and still open", async () => {
		await h.callerSays("Hello");
		const other = await h.otherCall("call-2", LINE);
		await task("urgent", { callId: other.callId });
		await task("callback", { status: "done" });
		await task("estimate_request", { status: "cancelled" });
		await end();
		expect((await noteOf()).lines.at(-1)).toBe("Nothing for you to do.");
		await task("callback", { status: "in_progress" });
		await h.deps.db.insert(outboundMessages).values([
			...["a", "b"].map((key) => ({
				callId: h.callId,
				channel: "sms",
				toAddress: NUMBER,
				template: "t",
				body: "b",
				idempotencyKey: key,
			})),
			{
				callId: h.callId,
				channel: "sms",
				toAddress: NUMBER,
				template: "t",
				body: "b",
				idempotencyKey: "c",
				status: "cancelled" as const,
			},
		]);
		expect((await noteOf()).lines.at(-1)).toBe(
			"For you: call back, 2 messages to approve.",
		);
	});

	// Catches: an acknowledged alert, or another call's, still asking for the owner.
	test("an alert waits until it is acknowledged", async () => {
		await h.callerSays("Hello");
		await task("urgent", { status: "done" });
		const [t] = await h.tasks();
		await h.deps.db.insert(ownerAlerts).values({
			kind: "emergency",
			callId: h.callId,
			taskId: t?.id ?? "",
			createdAt: h.deps.clock.now(),
			updatedAt: h.deps.clock.now(),
		});
		await end();
		expect((await noteOf()).lines.at(-1)).toMatch(/^For you: .*urgent/i);
		await h.deps.db
			.update(ownerAlerts)
			.set({ acknowledgedAt: h.deps.clock.now(), acknowledgedBy: "the owner" });
		expect((await noteOf()).lines.at(-1)).toBe("Nothing for you to do.");
	});

	test("a product asked for: its catalogue name, stripped", async () => {
		await h.callerSays("Hello");
		const [p] = await h.deps.db
			.insert(products)
			.values({
				sku: "P-1",
				name: "Sump pump evil.example",
			})
			.returning();
		await h.deps.db.insert(productRequests).values({
			callId: h.callId,
			productId: p?.id ?? "",
			quantity: 1,
			kind: "hold",
		});
		await end();
		const said = await text();
		expect(said).toContain("Sump pump");
		expect(said).not.toContain("evil");
		expect(said).toContain("1 product request");
	});

	test("booked, then moved, on the real tools: one line, the last time", async () => {
		await h.callerSays("Hello");
		await h.saveContact("Maria Lopez", "+1 416 555 0107");
		await h.proposeAndConfirm("book_appointment", {
			starts_at: SLOT,
			purpose: "deck estimate",
		});
		await h.proposeAndConfirm("reschedule_appointment", {
			new_starts_at: NEW_SLOT,
		});
		await end();
		const visits = (await noteOf()).lines.filter((l) => /\d\d:\d\d/.test(l));
		expect(visits).toEqual(["Booked Wed 9 Jan 11:00."]);
	});

	test("cancelled on the real tools says so", async () => {
		await h.callerSays("Hello");
		await h.saveContact("Maria Lopez", "+1 416 555 0107");
		await h.proposeAndConfirm("book_appointment", {
			starts_at: SLOT,
			purpose: "deck estimate",
		});
		const done = await h.proposeAndConfirm("cancel_appointment", {});
		expect(done.status).toBe("ok");
		await end();
		const said = await text();
		expect(said).toContain("Cancelled the visit of Tue 8 Jan 10:00.");
	});

	// Catches: the visit's status or a later row read in place of what this call did.
	test("the office moving the visit afterwards leaves the old note as it was", async () => {
		await h.callerSays("Hello");
		await h.saveContact("Maria Lopez", "+1 416 555 0107");
		await h.proposeAndConfirm("book_appointment", {
			starts_at: SLOT,
			purpose: "deck estimate",
		});
		await end();
		const before = await noteOf();
		const [old] = await h.deps.db.select().from(appointments);
		await h.deps.db
			.update(appointments)
			.set({ status: "cancelled" })
			.where(eq(appointments.id, old?.id ?? ""));
		const [made] = await h.deps.db
			.insert(appointments)
			.values({
				contactId: old?.contactId ?? "",
				resourceId: "estimator",
				startsAt: new Date(NEW_SLOT),
				endsAt: new Date("2030-01-09T17:00:00.000Z"),
				rescheduledFromId: old?.id ?? null,
				createdByCallId: h.callId,
			})
			.returning();
		await recordAudit(h.deps.db, {
			actor_type: "owner",
			action: "appointment_rescheduled",
			entity_type: "appointment",
			entity_id: made?.id ?? "",
			data: { from_appointment_id: old?.id },
			at: h.deps.clock.now(),
		});
		expect(await noteOf()).toEqual(before);
	});

	// Plan gap: Task 4 does not say where `transferred` comes from. Put through is a fact only when
	// the other person answered.
	test.each([
		["transfer_requested", "caller_hangup", false],
		["transfer_failed", "caller_hangup", false],
		["transfer_connected", "transferred", true],
	] as const)("%s, then %s: put through is %s", async (event, reason, put) => {
		await h.callerSays("A person please");
		await recordAudit(h.deps.db, {
			actor_type: "receptionist",
			action: event,
			call_id: h.callId,
			at: h.deps.clock.now(),
		});
		await end(h, reason);
		expect((await text()).includes("Put through to a person.")).toBe(put);
	});
});

describe("kept, missed, odd", () => {
	test("a contact erased is No longer kept, with not one fact", async () => {
		await h.callerSays("Hello");
		await h.saveContact("Maria Lopez", "+1 416 555 0107");
		await end();
		const [c] = await h.deps.db.select().from(contacts);
		expect((await deleteContactData(h.deps, c?.id ?? "", "owner")).ok).toBe(
			true,
		);
		expect(await buildCallNote(h.deps, h.callId)).toEqual({
			state: "not_kept",
		});
	});

	test("a transcript aged out is No longer kept, by either purge", async () => {
		await h.callerSays("Hello");
		await end();
		const days = h.deps.config.retention.transcript_days + 1;
		h.deps.clock.advance(days * 24 * 60 * MINUTE);
		await purgeExpiredTranscripts(h.deps, h.deps.clock.now());
		expect(await buildCallNote(h.deps, h.callId)).toEqual({
			state: "not_kept",
		});
	});

	test("a call aged out whole is No longer kept", async () => {
		await h.callerSays("Hello");
		await action();
		await end();
		const days = h.deps.config.retention.transcript_days + 1;
		h.deps.clock.advance(days * 24 * 60 * MINUTE);
		await purgeExpiredPersonalData(h.deps, h.deps.clock.now());
		const note = await buildCallNote(h.deps, h.callId);
		expect(JSON.stringify(note)).not.toMatch(/Maria|0107|0199/);
		expect(note).toEqual({ state: "not_kept" });
	});

	test("missed, and the line erased", async () => {
		await h.deps.db.update(calls).set({ fromE164: null });
		await end();
		expect((await noteOf()).lines).toEqual([
			"Missed call. No number on record.",
			"Nothing for you to do.",
		]);
	});

	// Catches: our own greeting, or an event, taken for the caller's words.
	test("a call where only we spoke is missed; a key pressed is not", async () => {
		await h.deps.db.insert(callTurns).values([
			{
				callId: h.callId,
				seq: 1,
				role: "assistant",
				kind: "speech",
				text: "Hello",
			},
			{ callId: h.callId, seq: 2, role: "system", kind: "event", text: "x" },
		]);
		await end();
		expect((await noteOf()).lines[0]).toBe("Missed call from 416 555 0199.");
		await h.callerPresses("1");
		expect(await text()).not.toContain("Missed");
	});

	test.each([
		["web_form", "Website form"],
		["web_booking", "Website form"],
		["web_visit", "Website form"],
		["text_web_chat", "Web chat"],
		["text_sms", "Text conversation"],
		["testphone", "Test phone"],
	])("provider %s is labelled %s", async (provider, label) => {
		await h.deps.db
			.update(calls)
			.set({ provider, isSimulated: false, isSeeded: false });
		await end();
		const note = await noteOf();
		expect(note.labels).toEqual([label]);
		if (provider !== "testphone")
			expect(note.lines.join(" ")).not.toMatch(/missed/i);
	});

	test("an example is labelled", async () => {
		await h.deps.db.update(calls).set({ isSeeded: true, isSimulated: false });
		await end();
		expect((await noteOf()).labels).toEqual(["Example"]);
	});

	test("a call that has not ended, and no such call", async () => {
		expect(await buildCallNote(h.deps, h.callId)).toEqual({
			state: "not_ended",
		});
		expect(await buildCallNote(h.deps, randomUUID())).toBeUndefined();
		expect(await buildCallNote(h.deps, "not-an-id")).toBeUndefined();
		expect(await readNoteRecords(h.deps, randomUUID())).toBeUndefined();
	});

	// Catches: a note that takes the whole page, or the whole pass, with it.
	test("a malformed payload, an odd end and a deleted visit do not throw", async () => {
		await h.callerSays("Hello");
		for (const payload of [
			[],
			"text",
			7,
			{ full_name: 7, phone_e164: { a: 1 }, phone_raw: ["x"] },
			{ full_name: null, phone_e164: null },
		])
			await action({ payload });
		await action({ payload: {}, result: [] });
		await recordAudit(h.deps.db, {
			actor_type: "receptionist",
			action: "appointment_booked",
			entity_type: "appointment",
			entity_id: randomUUID(),
			call_id: h.callId,
			at: h.deps.clock.now(),
		});
		await recordAudit(h.deps.db, {
			actor_type: "receptionist",
			action: "appointment_rescheduled",
			entity_type: "appointment",
			entity_id: "not-an-id",
			call_id: h.callId,
			data: { from_appointment_id: 7 },
			at: h.deps.clock.now(),
		});
		await recordAudit(h.deps.db, {
			actor_type: "system",
			action: "contact_details_saved_unverified",
			call_id: h.callId,
			data: { fields: "full_name" },
			at: h.deps.clock.now(),
		});
		await h.deps.db
			.update(calls)
			.set({ endedAt: h.deps.clock.now(), endReason: null });
		const note = await noteOf();
		expect(note.lines.join(" ")).not.toMatch(
			/undefined|null|\[object|Booked|Moved/,
		);
		expect(note.lines.join(" ")).toContain("They called from 416 555 0199");
		expect(note.lines.at(-1)).toBe("Nothing for you to do.");
	});

	test("two reads are the same and write nothing", async () => {
		await h.callerSays("Hello");
		await h.saveContact("Maria Lopez", "+1 416 555 0107");
		await task("callback");
		await end();
		const state = async () => {
			const names = await h.deps.db.execute(
				sql`select table_name from information_schema.tables where table_schema = 'public' order by 1`,
			);
			const out: Record<string, unknown> = {};
			for (const { table_name } of names.rows as { table_name: string }[])
				out[table_name] = (
					await h.deps.db.execute(
						sql.raw(
							`select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as sum, count(*)::int as n from "${table_name}" t`,
						),
					)
				).rows[0];
			return out;
		};
		const before = await state();
		expect(Object.keys(before).length).toBeGreaterThan(80);
		const once = await buildCallNote(h.deps, h.callId);
		expect(await buildCallNote(h.deps, h.callId)).toEqual(once);
		expect(once?.state).toBe("note");
		expect(await state()).toEqual(before);
		expect(await h.deps.db.select().from(auditEvents)).not.toHaveLength(0);
	});
});
