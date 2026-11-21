// Wave 3 task 3a (K-01, K-08; plan S5): the three tier-3 tools record an owner task and nothing
// else. They take no arguments, propose nothing, commit nothing, read no appointment and tell the
// caller nothing about what is on record. Every case names the wrong implementation it kills.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { PUBLIC_TOOL_DEFINITIONS } from "../../../src/tools/public/index.js";
import { confirmDetailsOnCall } from "../../support/confirmed_details.js";
import {
	appointmentSecrets,
	auditOfCall,
	BODY_TAIL,
	CONTACT_ID,
	invocationsOfCall,
	LINE,
	SL2,
	SL3,
	SL4,
	seedAppointment,
	seedCustomer,
	TIER3,
	tasksOfCall,
	untouchable,
} from "../../support/tier3.js";
import { SCHEDULING_CONFIG } from "../services/support.js";
import { CallHarness } from "./harness.js";

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

/** A call from the customer's own line; the customer and one upcoming appointment are on record. */
async function open(from: string | null = LINE): Promise<CallHarness> {
	h = await CallHarness.open({ config: SCHEDULING_CONFIG, from });
	await seedCustomer(h.deps);
	await seedAppointment(h.deps);
	return h;
}

const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

describe.each(TIER3)(
	"W3 3a: $name is an owner task and nothing else",
	(tool) => {
		// Kills: a tool that still lists, proposes or returns appointment data; a wrong or missing code.
		test("the result is exactly the owner-task outcome with the fixed line", async () => {
			const call = await open();
			const result = await call.tool(tool.name, {});
			const [task] = await tasksOfCall(call.deps, call.callId);
			expect(result).toEqual({
				status: "ok",
				code: "owner_task",
				data: { task_id: task?.id },
				speak: tool.lines[0],
			});
		});

		// Kills: a tool that still proposes a pending action, cancels, moves or touches the contact.
		test("no pending action exists and the appointment and the contact are unchanged", async () => {
			const call = await open();
			const before = await untouchable(call.deps);
			await call.tool(tool.name, {});
			const after = await untouchable(call.deps);
			expect(after).toEqual(before);
			expect(after.pending_actions).toEqual([]);
			expect(await call.actionCount()).toBe(0);
			expect(after.appointments).toHaveLength(1);
			expect(after.appointments[0]?.status).toBe("booked");
		});

		// Kills: no task; a task of another kind or title; a body that leaves out the matched contact
		// or the call; a body that carries a time.
		test("exactly one change-notice task with the fixed title; its body names the matched contact and the call, and no time", async () => {
			const call = await open();
			await call.tool(tool.name, {});
			const rows = await tasksOfCall(call.deps, call.callId);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.kind).toBe("appointment_change_notice");
			expect(rows[0]?.title).toBe(tool.title);
			expect(rows[0]?.status).toBe("open");
			expect(rows[0]?.body).toBe(
				`Caller ID matches contact ${CONTACT_ID}. ${BODY_TAIL(call.callId)}`,
			);
			expect(rows[0]?.body).not.toMatch(ISO_TIME);
			for (const secret of appointmentSecrets(call.deps))
				expect(`${rows[0]?.title} ${rows[0]?.body}`).not.toContain(secret);
		});

		// Kills: a result, a stored invocation or an audit row that carries the appointment's id,
		// time, spoken label or purpose (a disclosure through any of the three places).
		test("neither the result, nor the stored invocation, nor the call's audit rows carry anything of the appointment", async () => {
			const call = await open();
			const result = await call.tool(tool.name, {});
			const invocations = await invocationsOfCall(call.deps, call.callId);
			const audit = await auditOfCall(call.deps, call.callId);
			expect(invocations).toHaveLength(1);
			expect(invocations[0]?.result).toEqual(result);
			const everything = JSON.stringify({ result, invocations, audit });
			for (const secret of appointmentSecrets(call.deps))
				expect(everything).not.toContain(secret);
		});

		// Kills: a missing audit row; a row that names an appointment as its entity; extra data.
		test("the audit trail holds appointment_change_requested with the change kind only", async () => {
			const call = await open();
			await call.tool(tool.name, {});
			const rows = (await auditOfCall(call.deps, call.callId)).filter(
				(row) => row.action === "appointment_change_requested",
			);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.data).toEqual({ change: tool.change });
			expect(rows[0]?.actorType).toBe("receptionist");
			expect(rows[0]?.entityType).not.toBe("appointment");
			expect(await call.auditActions()).not.toContain("appointment_cancelled");
			expect(await call.auditActions()).not.toContain(
				"appointment_rescheduled",
			);
		});

		// Kills: a tool that keeps `commit`, `payload` or an argument (Q-W3-4: z.strictObject({})).
		test("the definition is tier 3 with no commit, no payload and no argument", () => {
			const definition = PUBLIC_TOOL_DEFINITIONS.find(
				(item) => item.name === tool.name,
			);
			expect(definition?.tier).toBe(3);
			expect(definition?.commit).toBeUndefined();
			expect(definition?.payload).toBeUndefined();
			expect(definition?.args.safeParse({}).success).toBe(true);
			expect(definition?.args.safeParse({ appointment_id: "x" }).success).toBe(
				false,
			);
			expect(
				definition?.args.safeParse({ new_starts_at: "2030-01-08T15:00:00Z" })
					.success,
			).toBe(false);
		});

		// Kills: a second task for the same request (W3P-7); a repeat that speaks the main line again;
		// a variant that runs past the end of its list.
		test("a second and a third identical request update the same task and speak the variant, staying on the last", async () => {
			const call = await open();
			const first = await call.tool(tool.name, {});
			const second = await call.tool(tool.name, {});
			const third = await call.tool(tool.name, {});
			expect(first.speak).toBe(tool.lines[0]);
			expect(second.speak).toBe(tool.lines[1]);
			expect(third.speak).toBe(tool.lines[1]);
			expect(second.data).toEqual(first.data);
			expect(third.data).toEqual(first.data);
			expect(await tasksOfCall(call.deps, call.callId)).toHaveLength(1);
		});

		// Kills: a call with no caller ID that is refused (`unavailable`) and leaves the owner nothing.
		test("a withheld caller ID still yields a task, and its body says so", async () => {
			const call = await open(null);
			const result = await call.tool(tool.name, {});
			const rows = await tasksOfCall(call.deps, call.callId);
			expect(result).toMatchObject({ status: "ok", code: "owner_task" });
			expect(rows).toHaveLength(1);
			expect(rows[0]?.title).toBe(tool.title);
			expect(rows[0]?.body).toBe(`No caller ID. ${BODY_TAIL(call.callId)}`);
		});

		// Kills: the usual line on a call the team cannot reach (it would promise help with no number).
		test("with no caller ID and nothing confirmed on the call, the line promises nothing and asks for a number (SL-4)", async () => {
			const call = await open(null);
			expect((await call.tool(tool.name, {})).speak).toBe(SL4[0]);
			expect((await call.tool(tool.name, {})).speak).toBe(SL4[1]);
		});

		// Kills: SL-4 decided by caller ID alone, ignoring what this call confirmed (task 4's read).
		test("with no caller ID but details confirmed on the call, the usual line is spoken", async () => {
			const call = await open(null);
			await confirmDetailsOnCall(call.deps, call.callId, {
				full_name: "Bo Reyes",
				phone_e164: "+14165550144",
			});
			const result = await call.tool(tool.name, {});
			expect(result.speak).toBe(tool.lines[0]);
			expect(result).toMatchObject({ status: "ok", code: "owner_task" });
		});

		// Kills: a raw transport placeholder ("anonymous") treated as a caller ID the team could use.
		test("a caller ID that is not a real number counts as none (SL-4)", async () => {
			const call = await open("anonymous");
			expect((await call.tool(tool.name, {})).speak).toBe(SL4[0]);
			const [task] = await tasksOfCall(call.deps, call.callId);
			expect(task?.body).toBe(`No caller ID. ${BODY_TAIL(call.callId)}`);
		});
	},
);

describe("W3 3a: tier-3 requests on one call", () => {
	// Kills: the old flow in which a cancel needs a listing first, leaving two tasks and two lines
	// for one request (W3P-7).
	test("one cancel request leaves exactly one owner task and one spoken line", async () => {
		const call = await open();
		const result = await call.tool("cancel_appointment", {});
		expect(result.speak).toBe(SL2[0]);
		expect(await tasksOfCall(call.deps, call.callId)).toHaveLength(1);
		expect(await invocationsOfCall(call.deps, call.callId)).toHaveLength(1);
	});

	// Kills: one shared task for different requests (match on kind alone would overwrite the
	// cancel request with the listing request).
	test("a cancel, a move and a listing request on one call are three tasks, one per title", async () => {
		const call = await open();
		for (const tool of TIER3) await call.tool(tool.name, {});
		const rows = await tasksOfCall(call.deps, call.callId);
		expect(rows.map((row) => row.title).sort()).toEqual(
			TIER3.map((tool) => tool.title).sort(),
		);
	});

	// Kills: a variant counted over every tier-3 tool instead of over the same tool (plan, "Spoken
	// lines": the count is the earlier completed invocations of the SAME tool on this call).
	test("the first request of each tool speaks its main line, whatever other tier-3 tool ran before", async () => {
		const call = await open();
		expect((await call.tool("get_my_appointments", {})).speak).toBe(SL3[0]);
		expect((await call.tool("cancel_appointment", {})).speak).toBe(SL2[0]);
		expect((await call.tool("reschedule_appointment", {})).speak).toBe(SL2[0]);
		expect((await call.tool("cancel_appointment", {})).speak).toBe(SL2[1]);
	});

	// Kills: a variant chosen from another call's history (a stored record deciding the words).
	test("another call's requests do not move this call to the variant", async () => {
		const call = await open();
		await call.tool("cancel_appointment", {});
		const later = await call.otherCall("call-2", LINE);
		expect((await later.tool("cancel_appointment", {})).speak).toBe(SL2[0]);
	});

	// Kills: a replayed tool call that writes a second task or speaks the variant.
	test("a replayed tool call returns the stored result and writes nothing more", async () => {
		const call = await open();
		const first = await call.tool("cancel_appointment", {}, "same-id");
		const replay = await call.tool("cancel_appointment", {}, "same-id");
		expect(replay).toEqual(first);
		expect(await tasksOfCall(call.deps, call.callId)).toHaveLength(1);
		expect(
			(await auditOfCall(call.deps, call.callId)).filter(
				(row) => row.action === "appointment_change_requested",
			),
		).toHaveLength(1);
	});
});

describe("W3 3a: what the model is told (W3P-7)", () => {
	const description = (name: string) =>
		PUBLIC_TOOL_DEFINITIONS.find((item) => item.name === name)?.description ??
		"";

	// Kills: a description that still tells the model to list first or to pass an appointment id.
	test("each tool's description says what the table pins", () => {
		expect(description("cancel_appointment")).toContain(
			"Pass the caller's request to cancel an appointment to the team. It takes no arguments. It changes nothing and reads nothing. Never call get_my_appointments first.",
		);
		expect(description("reschedule_appointment")).toContain(
			"Pass the caller's request to move an appointment to the team. It takes no arguments. It changes nothing and reads nothing. Never call get_my_appointments first.",
		);
		expect(description("get_my_appointments")).toContain(
			"Use only when the caller asks what is booked for them. It takes no arguments and returns no appointment; it asks the team to help the caller.",
		);
	});

	// Kills: leftovers of the old flow in the model-facing text (the confirmation rule on a tool
	// that proposes nothing; "from get_my_appointments"; "Use it before rescheduling").
	test("no tier-3 description speaks of confirming, of an appointment id or of listing before a change", () => {
		for (const tool of TIER3) {
			const text = description(tool.name);
			expect(text).not.toContain("records the caller's answer itself");
			expect(text).not.toContain("appointment_id");
			expect(text).not.toContain("Use it before");
			expect(text).not.toContain("from get_my_appointments");
		}
	});
});

describe("W3 3a: the kept change services are out of a call's reach (T4-1)", () => {
	const SRC = fileURLToPath(new URL("../../../src/", import.meta.url));
	const filesUnder = (dir: string): string[] =>
		readdirSync(join(SRC, dir), { recursive: true, encoding: "utf8" })
			.filter((name) => name.endsWith(".ts"))
			.map((name) => join(SRC, dir, name));

	// Kills: any public tool or receptionist file that still reaches cancelAppointment,
	// rescheduleAppointment or the deleted caller-ID reads (the path `callerOwnsContact` guards).
	test("no public or receptionist file imports the kept change services", () => {
		const files = [
			...filesUnder("tools/public"),
			...filesUnder("receptionist"),
		];
		expect(files.length).toBeGreaterThan(20);
		for (const file of files) {
			const text = readFileSync(file, "utf8");
			expect(text, file).not.toMatch(/\bcancelAppointment\b/);
			expect(text, file).not.toMatch(/\brescheduleAppointment\b/);
			expect(text, file).not.toMatch(/\blistUpcomingForCaller\b/);
			expect(text, file).not.toMatch(/\bisOwnedUpcoming\b/);
		}
	});

	// Kills: a tier-3 tool that keeps the confirmation flow by another route.
	test("no tier-3 tool file imports proposeAction or the database schema", () => {
		for (const tool of TIER3) {
			const text = readFileSync(
				join(SRC, "tools/public", `${tool.name}.ts`),
				"utf8",
			);
			expect(text, tool.name).not.toMatch(/\bproposeAction\b/);
			expect(text, tool.name).not.toMatch(/db\/schema/);
			expect(text, tool.name).not.toMatch(/\bcheckSlot\b|\bfindSlots\b/);
		}
	});

	// Kills: the two reads whose only callers were the tools left exported for a later caller.
	test("listUpcomingForCaller and isOwnedUpcoming are gone from the change services", () => {
		const text = readFileSync(
			join(SRC, "services/appointment_changes.ts"),
			"utf8",
		);
		expect(text).not.toMatch(/\blistUpcomingForCaller\b/);
		expect(text).not.toMatch(/\bisOwnedUpcoming\b/);
		expect(text).toMatch(/export async function recordChangeRequest\b/);
		// Review T3-9: the kept change services moved, unchanged, to a module of their own.
		const kept = readFileSync(
			join(SRC, "services/appointment_changes_kept.ts"),
			"utf8",
		);
		expect(kept).toMatch(/export async function cancelAppointment\b/);
		expect(kept).toMatch(/export async function rescheduleAppointment\b/);
	});
});

describe("W3 3a: a tier-3 request and the customer on record", () => {
	// Kills: a body that names a contact which only STATED the line's number (not its line owner).
	test("a contact that only stated the number is not the caller-ID match", async () => {
		h = await CallHarness.open({ config: SCHEDULING_CONFIG, from: LINE });
		await seedCustomer(h.deps, { ownership: "stated" });
		await h.tool("cancel_appointment", {});
		const [task] = await tasksOfCall(h.deps, h.callId);
		expect(task?.body).toBe(
			`Caller ID matches no contact. ${BODY_TAIL(h.callId)}`,
		);
	});

	// Kills: a body that names a deleted contact.
	test("a deleted contact on the line is no match", async () => {
		h = await CallHarness.open({ config: SCHEDULING_CONFIG, from: LINE });
		await seedCustomer(h.deps, { deleted: true });
		await h.tool("get_my_appointments", {});
		const [task] = await tasksOfCall(h.deps, h.callId);
		expect(task?.body).toBe(
			`Caller ID matches no contact. ${BODY_TAIL(h.callId)}`,
		);
	});

	// Kills: a tool that works only with scheduling enabled (the request must reach the owner
	// whatever the business configured: invariant 7).
	test("with scheduling not configured the request still becomes an owner task", async () => {
		h = await CallHarness.open({ from: LINE });
		const result = await h.tool("reschedule_appointment", {});
		expect(result).toMatchObject({
			status: "ok",
			code: "owner_task",
			speak: SL2[0],
		});
		expect(await tasksOfCall(h.deps, h.callId)).toHaveLength(1);
	});
});
