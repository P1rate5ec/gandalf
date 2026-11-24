import { expect, test } from "vitest";
import { contacts } from "../../src/db/schema.js";
import { SCHEDULING_CONFIG } from "../integration/services/support.js";
import { CallHarness } from "../integration/tools/harness.js";

test("POC-1: knowing a victim's email lets any caller rebind the victim's verified phone and manage their appointments", async () => {
	const victim = await CallHarness.open({
		config: SCHEDULING_CONFIG,
		from: "+14165550101",
	});
	try {
		const v = await victim.proposeAndConfirm("save_caller_details", {
			full_name: "Ana Lima",
			phone: "+1 416 555 0101",
			email: "ana@example.com",
		});
		expect(v.status).toBe("ok");
		const booked = await victim.proposeAndConfirm("book_appointment", {
			starts_at: "2030-01-08T15:00:00.000Z",
			purpose: "ana kitchen visit",
		});
		expect(booked.status).toBe("ok");

		// Attacker calls from their OWN number (no spoofing).
		const atk = await victim.otherCall("call-atk", "+14165559999");
		const r = await atk.proposeAndConfirm("save_caller_details", {
			full_name: "Mallory",
			email: "ana@example.com",
			use_caller_id_as_phone: true,
		});
		console.log("attacker save:", JSON.stringify(r));
		const rows = await atk.deps.db.select().from(contacts);
		console.log(
			"contacts:",
			JSON.stringify(
				rows.map((c) => ({
					id: c.id,
					name: c.fullName,
					phone: c.phoneE164,
					email: c.email,
					pv: c.phoneVerifiedAt !== null,
				})),
			),
		);
		const listed = await atk.tool("get_my_appointments", {});
		console.log("attacker lists:", JSON.stringify(listed));
		const appts = (listed.data?.appointments ?? []) as {
			appointment_id: string;
		}[];
		if (appts[0]) {
			const c = await atk.proposeAndConfirm("cancel_appointment", {
				visit_number: appts[0].appointment_id,
			});
			console.log("attacker cancel:", JSON.stringify(c));
		}
		const vList = await victim.tool("get_my_appointments", {});
		console.log("victim now lists:", JSON.stringify(vList));
		expect(appts.length).toBe(0);
		// The victim booked on this same call, so it is theirs to hear; the attacker's call is not.
		expect(listed).toMatchObject({ code: "needs_visit_number" });
		expect(vList.status).toBe("ok");
		expect(vList.data?.appointments).toBeUndefined();
		expect(JSON.stringify(listed)).not.toContain("ana kitchen visit");
		expect(JSON.stringify(vList)).not.toContain("purpose");
		const victimRow = rows.find((c) => c.phoneE164 === "+14165550101");
		expect(victimRow?.fullName).toBe("Ana Lima");
		expect(victimRow?.email).toBe("ana@example.com");
	} finally {
		await victim.deps.close();
	}
});

test("POC-2: knowing a victim's phone number lets any caller overwrite the victim's verified name and email", async () => {
	const victim = await CallHarness.open({ from: "+14165550101" });
	try {
		await victim.saveContact("Ana Lima", "+1 416 555 0101");
		const atk = await victim.otherCall("call-atk", "+14165559999");
		const r = await atk.proposeAndConfirm("save_caller_details", {
			full_name: "Mallory",
			phone: "+1 416 555 0101",
			email: "mallory@evil.example",
		});
		console.log("attacker save:", JSON.stringify(r));
		const rows = await atk.deps.db.select().from(contacts);
		console.log(
			"contacts:",
			JSON.stringify(
				rows.map((c) => ({
					name: c.fullName,
					phone: c.phoneE164,
					email: c.email,
				})),
			),
		);
		expect(rows.find((c) => c.phoneE164 === "+14165550101")?.fullName).toBe(
			"Ana Lima",
		);
		// Added (regression copy): the victim's email is not overwritten either.
		expect(rows.find((c) => c.phoneE164 === "+14165550101")?.email).toBeNull();
	} finally {
		await victim.deps.close();
	}
});
