import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	calls,
	contacts,
	jobSites,
	leads,
	tasks,
} from "../../../src/db/schema.js";
import { startCall } from "../../../src/services/calls.js";
import {
	getConfirmedContactForCall,
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../../../src/services/contacts.js";
import {
	advanceLead,
	upsertLeadForCall,
	upsertTaskForCall,
} from "../../../src/services/intake.js";
import { auditRows, createTestDeps, type TestDeps } from "./support.js";

let deps: TestDeps;
let callId: string;
beforeEach(async () => {
	deps = await createTestDeps();
	const { call } = await startCall(deps, {
		provider: "sim",
		provider_call_id: "c1",
		from_e164: "+14165550101",
		to_e164: null,
		is_simulated: true,
	});
	callId = call.id;
});
afterEach(async () => {
	await deps.close();
});

async function newCall(
	id: string,
	from: string | null = null,
): Promise<string> {
	const { call } = await startCall(deps, {
		provider: "sim",
		provider_call_id: id,
		from_e164: from,
		to_e164: null,
		is_simulated: true,
	});
	return call.id;
}

describe("saveConfirmedCallerDetails (R-06)", () => {
	test("creates a contact with per-field verified timestamps, a verified job site, and links the call", async () => {
		const saved = await saveConfirmedCallerDetails(deps, callId, {
			full_name: "Ana Lima",
			phone_e164: "+14165550101",
			email: "ana@example.com",
			address: "12 King St W, Toronto",
			preferred_contact_method: "sms",
		});
		expect(saved.created).toBe(true);
		const [contact] = await deps.db.select().from(contacts);
		const now = deps.clock.now().toISOString();
		expect(contact?.nameVerifiedAt?.toISOString()).toBe(now);
		expect(contact?.phoneVerifiedAt?.toISOString()).toBe(now);
		expect(contact?.emailVerifiedAt?.toISOString()).toBe(now);
		expect(contact?.preferredContactMethod).toBe("sms");
		const sites = await deps.db.select().from(jobSites);
		expect(sites).toHaveLength(1);
		expect(sites[0]?.addressVerifiedAt).not.toBeNull();
		const [call] = await deps.db
			.select()
			.from(calls)
			.where(eq(calls.id, callId));
		expect(call?.contactId).toBe(contact?.id);
		const confirmed = await getConfirmedContactForCall(deps, callId);
		expect(confirmed?.contact_id).toBe(contact?.id);
		const audit = await auditRows(deps.db, "contact_details_confirmed");
		expect(JSON.stringify(audit)).not.toContain("Ana");
	});

	test("dedupes by phone: a second call attaches to the same contact", async () => {
		await saveConfirmedCallerDetails(deps, callId, {
			full_name: "Ana Lima",
			phone_e164: "+14165550101",
		});
		const other = await newCall("c2");
		const second = await saveConfirmedCallerDetails(deps, other, {
			phone_e164: "+14165550101",
		});
		expect(second.created).toBe(false);
		expect(await deps.db.select().from(contacts)).toHaveLength(1);
		const [contact] = await deps.db.select().from(contacts);
		expect(contact?.fullName).toBe("Ana Lima");
	});

	test("dedupes by email when no phone is given", async () => {
		await saveConfirmedCallerDetails(deps, callId, {
			full_name: "Ana Lima",
			email: "ana@example.com",
		});
		const other = await newCall("c2");
		const second = await saveConfirmedCallerDetails(deps, other, {
			email: "ANA@example.com",
		});
		expect(second.created).toBe(false);
	});

	test("a just-confirmed new name on an existing phone updates the name and audits the change", async () => {
		await saveConfirmedCallerDetails(deps, callId, {
			full_name: "Ana Lima",
			phone_e164: "+14165550101",
		});
		const other = await newCall("c2");
		await saveConfirmedCallerDetails(deps, other, {
			full_name: "Ana Souza",
			phone_e164: "+14165550101",
		});
		const [contact] = await deps.db.select().from(contacts);
		expect(contact?.fullName).toBe("Ana Souza");
		const changes = await auditRows(deps.db, "contact_name_changed");
		expect(changes).toHaveLength(1);
		expect(JSON.stringify(changes[0]?.data)).not.toContain("Ana");
	});

	test("country-unknown digits go to phone_raw without a verified E.164", async () => {
		await saveConfirmedCallerDetails(deps, callId, {
			full_name: "Bo",
			phone_raw: "5550101",
		});
		const [contact] = await deps.db.select().from(contacts);
		expect(contact?.phoneRaw).toBe("5550101");
		expect(contact?.phoneE164).toBeNull();
		expect(contact?.phoneVerifiedAt).toBeNull();
		expect(await getConfirmedContactForCall(deps, callId)).toBeUndefined();
	});
});

describe("saveUnverifiedCallerDetails", () => {
	test("stores values without verified timestamps", async () => {
		await saveUnverifiedCallerDetails(deps, callId, {
			full_name: "Cy",
			phone_e164: "+14165550199",
			address: "1 Main",
		});
		const [contact] = await deps.db.select().from(contacts);
		expect(contact?.fullName).toBe("Cy");
		expect(contact?.nameVerifiedAt).toBeNull();
		expect(contact?.phoneVerifiedAt).toBeNull();
		const [site] = await deps.db.select().from(jobSites);
		expect(site?.addressVerifiedAt).toBeNull();
	});

	test("never overwrites a verified field", async () => {
		await saveConfirmedCallerDetails(deps, callId, {
			full_name: "Ana Lima",
			phone_e164: "+14165550101",
		});
		await saveUnverifiedCallerDetails(deps, callId, {
			full_name: "Anna Lemon",
			email: "a@example.com",
		});
		const [contact] = await deps.db.select().from(contacts);
		expect(contact?.fullName).toBe("Ana Lima");
		expect(contact?.email).toBe("a@example.com");
		expect(contact?.emailVerifiedAt).toBeNull();
	});
});

describe("leads and tasks (R-07, R-17)", () => {
	test("one lead per (call, kind): a second submission updates it", async () => {
		const first = await upsertLeadForCall(deps, callId, {
			kind: "construction",
			job_type: "deck",
		});
		const second = await upsertLeadForCall(deps, callId, {
			kind: "construction",
			job_type: "deck",
			location_text: "Etobicoke",
			timing_text: "spring",
		});
		expect(first.ok && second.ok).toBe(true);
		if (!first.ok || !second.ok) return;
		expect(second.value.lead_id).toBe(first.value.lead_id);
		expect(second.value.created).toBe(false);
		const rows = await deps.db.select().from(leads);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			locationText: "Etobicoke",
			timingText: "spring",
			status: "qualified",
		});
		expect(first.value.missing).toEqual(["location", "timing"]);
		expect(second.value.missing).toEqual([]);
	});

	test("concurrent duplicate submissions still produce one lead", async () => {
		await Promise.all([
			upsertLeadForCall(deps, callId, { kind: "general", details: "a" }),
			upsertLeadForCall(deps, callId, { kind: "general", details: "b" }),
		]);
		expect(await deps.db.select().from(leads)).toHaveLength(1);
	});

	test("a construction lead without a job type is refused, not invented", async () => {
		const result = await upsertLeadForCall(deps, callId, {
			kind: "construction",
		});
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.code).toBe("invalid_inquiry");
	});

	test("is_verified only with a verified name and a verified phone or email", async () => {
		const a = await upsertLeadForCall(deps, callId, {
			kind: "general",
			details: "x",
		});
		expect(a.ok && a.value.is_verified).toBe(false);
		await saveConfirmedCallerDetails(deps, callId, { full_name: "Ana Lima" });
		const [afterName] = await deps.db.select().from(leads);
		expect(afterName?.isVerified).toBe(false);
		await saveConfirmedCallerDetails(deps, callId, {
			phone_e164: "+14165550101",
		});
		const [afterPhone] = await deps.db.select().from(leads);
		expect(afterPhone?.isVerified).toBe(true);
		expect(afterPhone?.contactId).not.toBeNull();
	});

	test("wants_estimate creates one estimate_request task per call", async () => {
		await upsertLeadForCall(deps, callId, {
			kind: "construction",
			job_type: "deck",
			wants_estimate: true,
		});
		await upsertLeadForCall(deps, callId, {
			kind: "construction",
			job_type: "deck",
			wants_estimate: true,
		});
		const rows = await deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "estimate_request"));
		expect(rows).toHaveLength(1);
	});

	test("upsertTaskForCall: one per (call, kind) unless allow_multiple", async () => {
		await upsertTaskForCall(deps, callId, {
			kind: "callback",
			title: "Call back",
			body: "a",
		});
		const again = await upsertTaskForCall(deps, callId, {
			kind: "callback",
			title: "Call back",
			body: "b",
		});
		expect(again.created).toBe(false);
		await upsertTaskForCall(deps, callId, {
			kind: "follow_up",
			title: "x",
			match: "none",
		});
		await upsertTaskForCall(deps, callId, {
			kind: "follow_up",
			title: "x",
			match: "none",
		});
		const callbacks = await deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "callback"));
		expect(callbacks).toHaveLength(1);
		expect(callbacks[0]?.body).toBe("b");
		expect(
			await deps.db.select().from(tasks).where(eq(tasks.kind, "follow_up")),
		).toHaveLength(2);
	});

	test("a refused lead transition is returned, not thrown", async () => {
		const lead = await upsertLeadForCall(deps, callId, {
			kind: "general",
			details: "x",
		});
		if (!lead.ok) throw new Error("lead");
		await deps.db
			.update(leads)
			.set({ status: "won" })
			.where(eq(leads.id, lead.value.lead_id));
		const result = await advanceLead(
			deps,
			lead.value.lead_id,
			"estimate_scheduled",
			"receptionist",
		);
		expect(result.ok).toBe(false);
		const moved = await upsertLeadForCall(deps, callId, {
			kind: "general",
			details: "y",
		});
		expect(moved.ok).toBe(true);
	});
});
