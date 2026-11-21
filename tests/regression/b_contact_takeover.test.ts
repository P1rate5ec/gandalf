// Regression B (contact takeover), rewritten in wave 3 task 3a under the supersession K-01 and
// K-08 over R-08 and T-05 (D-071; plan task 3a). The intent is kept: one caller cannot reach
// another customer's record. It is strengthened: also not by spoofing the customer's number
// (security review T4-1). On a call, no tier-3 tool lists, moves or cancels anything; each one
// records an owner task. POC-2's field assertions are completed in task 5c.
import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { appointments, contacts } from "../../src/db/schema.js";
import { SCHEDULING_CONFIG } from "../integration/services/support.js";
import { CallHarness } from "../integration/tools/harness.js";

const VICTIM_LINE = "+14165550101";
const ATTACKER_LINE = "+14165559999";
const VICTIM_AT = "2030-01-08T15:00:00.000Z";
const PURPOSE = "ana kitchen visit";
/** What no result given to another caller may carry of the victim's appointment. */
const APPOINTMENT_WORDS = [
	"2030-01-08",
	"January 8",
	"10:00",
	PURPOSE,
	"kitchen",
];

/** The victim on their own line: details confirmed, one appointment booked. */
async function victimWithAppointment() {
	const victim = await CallHarness.open({
		config: SCHEDULING_CONFIG,
		from: VICTIM_LINE,
	});
	const saved = await victim.proposeAndConfirm("save_caller_details", {
		full_name: "Ana Lima",
		phone: "+1 416 555 0101",
		email: "ana@example.com",
	});
	expect(saved.status).toBe("ok");
	const booked = await victim.proposeAndConfirm("book_appointment", {
		starts_at: VICTIM_AT,
		purpose: PURPOSE,
	});
	expect(booked.status).toBe("ok");
	const [appointment] = await victim.deps.db.select().from(appointments);
	const [contact] = await victim.deps.db.select().from(contacts);
	if (appointment === undefined || contact === undefined)
		throw new Error("setup: the victim's appointment and contact");
	return { victim, appointment, contact };
}

async function victimRows(victim: CallHarness, contact_id: string) {
	const [contact] = await victim.deps.db
		.select()
		.from(contacts)
		.where(eq(contacts.id, contact_id));
	return {
		contact,
		appointments: await victim.deps.db.select().from(appointments),
	};
}

function expectOwnerTaskOnly(result: unknown, appointment_id: string) {
	expect(result).toMatchObject({ status: "ok", code: "owner_task" });
	const text = JSON.stringify(result);
	expect(text).not.toContain(appointment_id);
	for (const word of APPOINTMENT_WORDS) expect(text).not.toContain(word);
}

test("POC-1: a caller on their own number who knows the victim's email reaches nothing of the victim's", async () => {
	const { victim, appointment, contact } = await victimWithAppointment();
	try {
		const before = await victimRows(victim, contact.id);
		// The attacker calls from their OWN number (no spoofing) and claims the victim's email.
		const atk = await victim.otherCall("call-atk", ATTACKER_LINE);
		await atk.proposeAndConfirm("save_caller_details", {
			full_name: "Mallory",
			email: "ana@example.com",
			use_caller_id_as_phone: true,
		});
		const listed = await atk.tool("get_my_appointments", {});
		const cancelled = await atk.tool("cancel_appointment", {});
		expectOwnerTaskOnly(listed, appointment.id);
		expectOwnerTaskOnly(cancelled, appointment.id);
		expect(
			(await atk.tasks())
				.filter((task) => task.kind === "appointment_change_notice")
				.map((task) => task.title),
		).toEqual([
			"Caller asked about their appointments",
			"Caller asked to cancel an appointment",
		]);
		const after = await victimRows(victim, contact.id);
		expect(after.appointments).toEqual(before.appointments);
		expect(after.appointments).toHaveLength(1);
		expect(after.appointments[0]).toMatchObject({
			id: appointment.id,
			status: "booked",
			startsAt: new Date(VICTIM_AT),
		});
		expect(after.contact?.fullName).toBe("Ana Lima");
		expect(after.contact?.email).toBe("ana@example.com");
		expect(after.contact?.phoneE164).toBe(VICTIM_LINE);
		const actions = await atk.auditActions();
		expect(actions).not.toContain("appointment_cancelled");
		// Superseded (R-08, T-05): the victim's own call no longer lists either; it is a task.
		const own = await victim.tool("get_my_appointments", {});
		expectOwnerTaskOnly(own, appointment.id);
	} finally {
		await victim.deps.close();
	}
});

test("POC-2: knowing a victim's phone number lets any caller overwrite the victim's verified name and email", async () => {
	const victim = await CallHarness.open({ from: VICTIM_LINE });
	try {
		await victim.saveContact("Ana Lima", "+1 416 555 0101");
		const atk = await victim.otherCall("call-atk", ATTACKER_LINE);
		await atk.proposeAndConfirm("save_caller_details", {
			full_name: "Mallory",
			phone: "+1 416 555 0101",
			email: "mallory@evil.example",
		});
		const rows = await atk.deps.db.select().from(contacts);
		const victimRow = rows.find((c) => c.phoneE164 === VICTIM_LINE);
		expect(victimRow?.fullName).toBe("Ana Lima");
		// Added (regression copy): the victim's email is not overwritten either.
		expect(victimRow?.email).toBeNull();
	} finally {
		await victim.deps.close();
	}
});

test("POC-3: a caller who spoofs the victim's number and confirms nothing gets owner tasks only", async () => {
	const { victim, appointment, contact } = await victimWithAppointment();
	try {
		// The state review T4-1 reproduced: the victim's line is their own, stamped verified.
		expect(contact.phoneOwnership).toBe("caller_id");
		expect(contact.phoneVerifiedAt).not.toBeNull();
		const before = await victimRows(victim, contact.id);
		const spoof = await victim.otherCall("call-spoof", VICTIM_LINE);
		const results = [
			await spoof.tool("get_my_appointments", {}),
			await spoof.tool("reschedule_appointment", {}),
			await spoof.tool("cancel_appointment", {}),
		];
		for (const result of results) expectOwnerTaskOnly(result, appointment.id);
		// Nothing to agree to: no read-back was proposed, so a "yes" commits nothing.
		await spoof.callerSays("yes, that's right");
		expect(await spoof.dtmf("1")).toEqual({ kind: "nothing" });
		expect(await spoof.actionCount()).toBe(0);
		expect(await victimRows(victim, contact.id)).toEqual(before);
		const actions = await spoof.auditActions();
		expect(actions).not.toContain("appointment_cancelled");
		expect(actions).not.toContain("appointment_rescheduled");
		const tasks = await spoof.tasks();
		expect(tasks.map((task) => task.title).sort()).toEqual([
			"Caller asked about their appointments",
			"Caller asked to cancel an appointment",
			"Caller asked to reschedule an appointment",
		]);
		// Ruling 10 (FOR BOBBY TO CHECK with T4-2): a call that confirmed nothing files its owner
		// tasks under no other customer's contact. The body may name the caller-ID match.
		for (const task of tasks) {
			expect(task.contactId).not.toBe(contact.id);
			expect(task.body).toContain(`Caller ID matches contact ${contact.id}.`);
		}
	} finally {
		await victim.deps.close();
	}
});
