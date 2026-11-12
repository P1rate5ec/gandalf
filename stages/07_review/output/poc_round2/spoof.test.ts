import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { appointments, contacts } from "../../src/db/schema.js";
import { SCHEDULING_CONFIG } from "../integration/services/support.js";
import { CallHarness } from "../integration/tools/harness.js";

const V = "+14165550101";
const rows = async (h: CallHarness) =>
	(await h.deps.db.select().from(contacts)).map((c) => ({ name: c.fullName, phone: c.phoneE164, own: c.phoneOwnership, raw: c.phoneRaw, email: c.email, ev: c.emailVerifiedAt !== null }));

test("POC2-C1a: with a spoofed caller ID an attacker attaches to the victim's line contact and rewrites verified name and email", async () => {
	const victim = await CallHarness.open({ config: SCHEDULING_CONFIG, from: V });
	try {
		await victim.proposeAndConfirm("save_caller_details", { full_name: "Ana Lima", use_caller_id_as_phone: true, email: "ana@example.com" });
		await victim.proposeAndConfirm("book_appointment", { starts_at: "2030-01-08T15:00:00.000Z", purpose: "kitchen" });
		const atk = await victim.otherCall("call-spoof", V);
		const r = await atk.proposeAndConfirm("save_caller_details", { full_name: "Mallory", email: "mallory@evil.example" });
		console.log("C1a save:", r.status, "| contacts:", JSON.stringify(await rows(atk)));
		const listed = await atk.tool("get_my_appointments", {});
		console.log("C1a spoofer lists:", JSON.stringify(listed.data));
		expect((await rows(atk))[0]?.email).toBe("ana@example.com");
	} finally { await victim.deps.close(); }
});

test("POC2-C1b: a spoofer strips a migrated ('stated') customer number; the real customer's next call attaches to the attacker's contact", async () => {
	const seed = await CallHarness.open({ config: SCHEDULING_CONFIG, from: "+14165550199" });
	try {
		// A pre-migration customer: number stored, provenance unknown -> backfilled 'stated' by migration 0003.
		await seed.deps.db.insert(contacts).values({ id: "00000000-0000-4000-8000-0000000000aa", fullName: "Ana Lima", phoneE164: V, phoneOwnership: "stated", phoneVerifiedAt: new Date("2029-01-01T00:00:00Z"), email: "ana@example.com", emailVerifiedAt: new Date("2029-01-01T00:00:00Z") });
		const atk = await seed.otherCall("call-spoof", V);
		await atk.proposeAndConfirm("save_caller_details", { full_name: "Mallory", use_caller_id_as_phone: true, email: "mallory@evil.example" });
		console.log("C1b after spoof:", JSON.stringify(await rows(atk)));
		const real = await seed.otherCall("call-real", V);
		const saved = await real.proposeAndConfirm("save_caller_details", { full_name: "Ana Lima", use_caller_id_as_phone: true });
		const booked = await real.proposeAndConfirm("book_appointment", { starts_at: "2030-01-08T17:00:00.000Z", purpose: "deck" });
		console.log("C1b real save:", saved.status, "book:", booked.status);
		const [appt] = await real.deps.db.select().from(appointments);
		const [owner] = appt ? await real.deps.db.select().from(contacts).where(eq(contacts.id, appt.contactId)) : [];
		console.log("C1b real customer's booking went to contact:", owner?.fullName, owner?.email, "| contacts:", JSON.stringify(await rows(real)));
		expect(owner?.email).not.toBe("mallory@evil.example");
	} finally { await seed.deps.close(); }
});
