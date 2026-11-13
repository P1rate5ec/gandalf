// O-6 part 1: age-based purge of every personal-data column. Call data expires at
// retention.transcript_days, business records at retention.record_days; a contact who
// is still a customer (recent call, future appointment, open work) is kept whole.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	appointments,
	calls,
	callTurns,
	contacts,
	leads,
	outboundMessages,
	pendingActions,
	productRequests,
	products,
	tasks,
} from "../../../src/db/schema.js";
import { purgeExpiredTranscripts } from "../../../src/services/retention.js";
import {
	previewExpiredPersonalData,
	purgeExpiredPersonalData,
} from "../../../src/services/retention_age.js";
import { leaksIn } from "../../support/leaks.js";
import { checksumAllTables } from "../http/support.js";
import { CallHarness } from "../tools/harness.js";
import { auditRows, SCHEDULING_CONFIG, START } from "./support.js";

const DAY = 86_400_000;
const CONFIG = {
	...SCHEDULING_CONFIG,
	retention: { transcript_days: 90, record_days: 730 },
};
const NEEDLES = [
	"Zebulon",
	"Quartermaine",
	"4165550101",
	"416 555 0101",
	"416-555-0101",
	"zq@example",
	"Wysteria",
	"Xanthippe",
	"4165550199",
];
/** Worker A owns negotiation_events (structured values only); not scanned here. */
const NOT_SCANNED = new Set(["negotiation_events"]);

let h: CallHarness;
let opened: CallHarness | undefined;
async function open(): Promise<CallHarness> {
	h = await CallHarness.open({ config: CONFIG });
	opened = h;
	return h;
}
afterEach(async () => {
	await opened?.deps.close();
	opened = undefined;
});

/** The data of retention_full_scan.test.ts, plus an orphan call whose caller gives no details. */
async function seed(): Promise<void> {
	await open();
	await h.callerSays(
		"hi, Zebulon Quartermaine here, 77 Wysteria Lane, zq@example.org, 416-555-0101",
	);
	const save = await h.proposeAndConfirm("save_caller_details", {
		full_name: "Zebulon Quartermaine",
		phone: "+1 416 555 0101",
		email: "zq@example.org",
		address: "77 Wysteria Lane, Toronto",
	});
	expect(save.status).toBe("ok");
	await h.tool("create_lead", {
		kind: "construction",
		job_type: "deck for Zebulon",
		location_text: "77 Wysteria Lane",
		timing_text: "when Zebulon is home",
		budget_text: "Quartermaine budget",
		details: "Zebulon Quartermaine wants a deck at 77 Wysteria Lane",
		wants_estimate: true,
	});
	await h.tool("request_callback", {
		reason: "Call Zebulon Quartermaine at zq@example.org",
	});
	await h.proposeAndConfirm("book_appointment", {
		starts_at: "2030-01-08T15:00:00.000Z",
		purpose: "deck for Zebulon Quartermaine",
	});
	// An unconfirmed read-back that is never confirmed stays as a pending action.
	await h.tool("save_caller_details", { address: "78 Wysteria Lane" });
	await h.tool("transfer_to_human", { reason: "caller_request" });
	const [call] = await h.deps.db.select().from(calls);
	const contactId = call?.contactId as string;
	await h.deps.db
		.update(calls)
		.set({ summary: "Zebulon Quartermaine asked for a deck" });
	const [product] = await h.deps.db
		.insert(products)
		.values({
			sku: "DECK-1",
			name: "Deck kit",
			listPriceCents: 100,
			currency: "CAD",
		})
		.returning();
	await h.deps.db.insert(productRequests).values({
		callId: call?.id ?? null,
		contactId,
		productId: product?.id as string,
		quantity: 1,
		kind: "hold",
		terms: { note: "hold for Zebulon at 77 Wysteria Lane" },
		// Pinned to the seed's clock so no count depends on the date the suite runs.
		createdAt: START,
		updatedAt: START,
	});
	await h.deps.db.insert(outboundMessages).values({
		callId: call?.id ?? null,
		contactId,
		channel: "email",
		toAddress: "zq@example.org",
		template: "confirmation",
		body: "Hello Zebulon Quartermaine",
		idempotencyKey: "retention-k1",
		createdAt: START,
	});

	const orphan = await h.otherCall("orphan", "+14165550199");
	const lead = await orphan.tool("create_lead", {
		kind: "construction",
		job_type: "fence",
		details: "Xanthippe Orphanides wants a fence",
		wants_estimate: false,
	});
	expect(lead.status).toBe("ok");
	await orphan.tool("request_callback", {
		reason: "Call Xanthippe Orphanides",
	});
}

async function closeAllWork(): Promise<void> {
	await h.deps.db.update(leads).set({ status: "lost" });
	await h.deps.db.update(tasks).set({ status: "done" });
	await h.deps.db.update(productRequests).set({ status: "cancelled" });
	await h.deps.db.update(outboundMessages).set({ status: "cancelled" });
}

/** The distinct payload_hash values of a call's pending actions ([] when it has none). */
async function payloadHashesOf(callId: string): Promise<string[]> {
	const rows = await h.deps.db
		.select({ hash: pendingActions.payloadHash })
		.from(pendingActions)
		.where(eq(pendingActions.callId, callId));
	return [...new Set(rows.map((row) => row.hash))];
}

async function callRow(id: string) {
	return (await h.deps.db.select().from(calls).where(eq(calls.id, id)))[0];
}

async function saved(on: CallHarness, args: unknown): Promise<void> {
	const result = await on.proposeAndConfirm("save_caller_details", args);
	expect(result.status).toBe("ok");
}

describe("purgeExpiredPersonalData (O-6)", () => {
	test("closed work: after both periods nothing personal remains in any table", async () => {
		await seed();
		await closeAllWork();
		const now = new Date(START.getTime() + 800 * DAY);
		const r = await purgeExpiredPersonalData(h.deps, now);
		await purgeExpiredTranscripts(h.deps, now);
		expect(await leaksIn(h.deps.db, NEEDLES, NOT_SCANNED)).toEqual([]);
		expect(r.counts.contacts).toBe(1);
		expect(r.skipped).toEqual({
			contacts_with_open_work: 0,
			not_terminal: 0,
			kept_contact: 0,
			became_active: 0,
		});
		expect(r.call_cutoff).toEqual(new Date(START.getTime() + 710 * DAY));
		expect(r.record_cutoff).toEqual(new Date(START.getTime() + 70 * DAY));
		// The erased contact's payload hashes (reversible by guessing) are destroyed too.
		expect(await payloadHashesOf(h.callId)).toEqual(["[deleted]"]);
	});

	test("open work is kept and reported as skipped", async () => {
		await seed();
		const r = await purgeExpiredPersonalData(
			h.deps,
			new Date(START.getTime() + 800 * DAY),
		);
		expect(r.counts.contacts).toBe(0);
		expect(r.counts.call_numbers).toBe(0);
		// kept_contact 7 = the kept contact's 1 lead + 2 tasks + 1 product request + 1 message + 1 appointment
		//                  + 1 call number (call-1, attributed by contact_id).
		// not_terminal 3 = orphan lead (new) + orphan task (open) + orphan call number (its call has that open work).
		expect(r.skipped).toEqual({
			contacts_with_open_work: 1,
			not_terminal: 3,
			kept_contact: 7,
			became_active: 0,
		});
		const leaks = await leaksIn(h.deps.db, NEEDLES, NOT_SCANNED);
		expect(leaks.some((l) => l.startsWith("leads: Xanthippe"))).toBe(true);
		expect(leaks).toContain("calls: 4165550199");
		expect(leaks.some((l) => l.startsWith("contacts:"))).toBe(true);
	});

	test("open work linked only by call is still the contact's open work", async () => {
		await open();
		// use_caller_id_as_phone: true, so call-1.contact_id is set.
		await saved(h, { full_name: "Eli Ellery", use_caller_id_as_phone: true });
		await h.deps.db.insert(leads).values({
			callId: h.callId,
			contactId: null,
			kind: "construction",
			status: "new",
			details: "Eli Ellery wants a shed",
			updatedAt: START,
		});
		const r = await purgeExpiredPersonalData(
			h.deps,
			new Date(START.getTime() + 800 * DAY),
		);
		expect(r.counts.contacts).toBe(0);
		// kept_contact 2 = the lead + call-1's number.
		expect(r.skipped).toEqual({
			contacts_with_open_work: 1,
			not_terminal: 0,
			kept_contact: 2,
			became_active: 0,
		});
		expect((await h.deps.db.select().from(leads))[0]?.details).toBe(
			"Eli Ellery wants a shed",
		);
	});

	test("after the call period only call data is gone; records and call numbers stay", async () => {
		await seed();
		await closeAllWork();
		const now = new Date(START.getTime() + 100 * DAY);
		await purgeExpiredPersonalData(h.deps, now);
		await purgeExpiredTranscripts(h.deps, now);
		const leaks = await leaksIn(h.deps.db, NEEDLES, NOT_SCANNED);
		for (const table of ["call_turns", "tool_invocations", "pending_actions"])
			expect(leaks.filter((l) => l.startsWith(`${table}:`))).toEqual([]);
		// Old call data loses its payload hashes too (reversible by guessing).
		expect(await payloadHashesOf(h.callId)).toEqual(["[expired]"]);
		expect(leaks.filter((l) => l.startsWith("calls:")).sort()).toEqual([
			"calls: 4165550101",
			"calls: 4165550199",
		]);
		expect(leaks.some((l) => l.startsWith("leads:"))).toBe(true);
		expect(leaks.some((l) => l.startsWith("contacts:"))).toBe(true);
	});

	test("a second run changes nothing and counts zero", async () => {
		await seed();
		await closeAllWork();
		const now = new Date(START.getTime() + 800 * DAY);
		await purgeExpiredPersonalData(h.deps, now);
		const again = await purgeExpiredPersonalData(h.deps, now);
		expect(Object.values(again.counts).every((n) => n === 0)).toBe(true);
	});

	test("a contact with a future appointment or a recent call from their number is kept", async () => {
		await open();
		// A: call-1 from +14165550101, the line itself; an appointment far in the future.
		await saved(h, { full_name: "Ana Archer", use_caller_id_as_phone: true });
		const [ana] = await h.deps.db
			.select()
			.from(contacts)
			.where(eq(contacts.phoneE164, "+14165550101"));
		await h.deps.db.insert(appointments).values({
			contactId: ana?.id as string,
			resourceId: "estimator",
			startsAt: new Date("2032-06-01T15:00:00.000Z"),
			endsAt: new Date("2032-06-01T16:00:00.000Z"),
			status: "booked",
		});
		// B: ownership caller_id.
		await saved(await h.otherCall("b-1", "+14165550202"), {
			full_name: "Bea Bergamot",
			use_caller_id_as_phone: true,
		});
		// C and D: ownership stated.
		await saved(await h.otherCall("c-1", "+14165550303"), {
			full_name: "Cy Calloway",
			phone: "+1 416 555 0404",
		});
		await saved(await h.otherCall("d-1", "+14165550505"), {
			full_name: "Dov Dormant",
			phone: "+1 416 555 0808",
		});
		// Gus calls from D's stated number and saves nothing.
		const gus = await h.otherCall("g-1", "+14165550808");
		await gus.callerSays("this is Gus Garnet");
		const [dov] = await h.deps.db
			.select()
			.from(contacts)
			.where(eq(contacts.phoneE164, "+14165550808"));
		const dovId = dov?.id as string;
		h.deps.clock.set(new Date(START.getTime() + 790 * DAY));
		await h.otherCall("b-2", "+14165550202");
		await h.otherCall("c-2", "+14165550404");

		const r = await purgeExpiredPersonalData(
			h.deps,
			new Date(START.getTime() + 800 * DAY),
		);
		expect(r.counts.contacts).toBe(1); // only D. C is kept: activity counts its stated number (R2-W1-C2).
		const rows = await h.deps.db.select().from(contacts);
		expect(rows.filter((c) => c.deletedAt !== null).map((c) => c.id)).toEqual([
			dovId,
		]);
		// Erasure attribution is unchanged: D's number is stated, so Gus's call g-1 is not D's and its turn is not erased
		// (only the transcript purge, not run here, would blank it).
		expect(
			(await h.deps.db.select().from(callTurns)).some((t) =>
				t.text?.includes("Gus Garnet"),
			),
		).toBe(true);
	});

	test("a contact sharing a line with a kept contact is kept, and the kept contact's records survive", async () => {
		const LINE = "+14165550606";
		await open();
		// Y calls from line P and states another number, so that call's contact_id is Y.
		const yCall = await h.otherCall("y-1", LINE);
		await saved(yCall, { full_name: "Yara Yardley", phone: "+1 416 555 0707" });
		const yId = (await callRow(yCall.callId))?.contactId as string;
		// Y is kept by a future appointment and has an old closed lead on the call from P.
		await h.deps.db.insert(appointments).values({
			contactId: yId,
			resourceId: "estimator",
			startsAt: new Date("2032-06-01T15:00:00.000Z"),
			endsAt: new Date("2032-06-01T16:00:00.000Z"),
			status: "booked",
		});
		await h.deps.db.insert(leads).values({
			callId: yCall.callId,
			contactId: yId,
			kind: "construction",
			status: "lost",
			details: "Yara Yardley wants a porch",
			updatedAt: START,
		});
		// X owns line P (caller_id), so the call from P is X's row too; X is inactive by every rule.
		await saved(await h.otherCall("x-1", LINE), {
			full_name: "Xena Linewright",
			use_caller_id_as_phone: true,
		});
		const r = await purgeExpiredPersonalData(
			h.deps,
			new Date(START.getTime() + 800 * DAY),
		);
		expect(r.counts.contacts).toBe(0);
		const rows = await h.deps.db.select().from(contacts);
		expect(rows.filter((c) => c.deletedAt !== null)).toEqual([]);
		expect(rows.find((c) => c.phoneE164 === LINE)).toMatchObject({
			fullName: "Xena Linewright",
			phoneOwnership: "caller_id",
			deletedAt: null,
		});
		expect((await h.deps.db.select().from(leads))[0]?.details).toBe(
			"Yara Yardley wants a porch",
		);
		expect(await callRow(yCall.callId)).toMatchObject({
			contactId: yId,
			fromE164: LINE,
		});
	});

	test("the preview writes nothing and matches the purge on contacts, call data and skips", async () => {
		await seed();
		const now = new Date(START.getTime() + 800 * DAY);
		const before = await checksumAllTables(h.deps);
		const preview = await previewExpiredPersonalData(h.deps, now);
		expect(await checksumAllTables(h.deps)).toEqual(before);
		const done = await purgeExpiredPersonalData(h.deps, now);
		for (const key of [
			"contacts",
			"calls",
			"tool_invocations",
			"pending_actions",
		] as const)
			expect(done.counts[key]).toBe(preview.counts[key]);
		expect(done.skipped).toEqual(preview.skipped);
	});

	test("purge audit carries counts, skips and cutoffs only", async () => {
		await seed();
		await closeAllWork();
		await purgeExpiredPersonalData(
			h.deps,
			new Date(START.getTime() + 800 * DAY),
		);
		const [row] = await auditRows(h.deps.db, "personal_data_expired");
		expect(Object.keys(row?.data as object).sort()).toEqual([
			"call_cutoff",
			"counts",
			"record_cutoff",
			"skipped",
		]);
	});
});
