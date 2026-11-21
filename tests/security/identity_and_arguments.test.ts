// Remediation worker B: identity binding (C-1, H-1), tool-argument card redaction
// (H-2), argument strictness and enumeration (security review, R-16).
import { afterEach, describe, expect, test } from "vitest";
import {
	appointments,
	auditEvents,
	calls,
	contacts,
	leads,
	pendingActions,
	tasks,
	toolInvocations,
} from "../../src/db/schema.js";
import { normalizeCallerId } from "../../src/services/caller_id.js";
import { createPublicToolRegistry } from "../../src/tools/public/index.js";
import { SCHEDULING_CONFIG } from "../integration/services/support.js";
import { CallHarness } from "../integration/tools/harness.js";
import { expectPresent } from "../support/narrow.js";

const SLOT = "2030-01-08T15:00:00.000Z";
const VICTIM = "+14165550155";
const ATTACKER = "+14165559999";

let open: CallHarness[] = [];
afterEach(async () => {
	for (const h of open) await h.deps.close();
	open = [];
});

async function harness(
	from: string | null,
	config: unknown = SCHEDULING_CONFIG,
) {
	const h = await CallHarness.open({ config, from });
	open.push(h);
	return h;
}

describe("H-1: one caller-ID normalisation", () => {
	test.each([
		["+14165550101", "+14165550101"],
		["anonymous", null],
		["Anonymous", null],
		["restricted", null],
		["unknown", null],
		["private", null],
		["", null],
		["+", null],
		["4165550101", null],
		["sip:+14165550101@carrier.example", null],
		["+266696687", null],
		["+0123456789", null],
		["+1416555010199999", null],
		[null, null],
		[undefined, null],
	])("%j -> %j", (raw, expected) => {
		expect(normalizeCallerId(raw as string | null).e164).toBe(expected);
	});

	test("only the length of a discarded value is reported", () => {
		expect(normalizeCallerId("anonymous")).toEqual({
			e164: null,
			raw_length: 9,
			discarded: true,
		});
		expect(normalizeCallerId(null).discarded).toBe(false);
	});

	test("every tool reads the stored call row: a raw 'anonymous' in the context is ignored", async () => {
		const h = await harness("anonymous");
		const [row] = await h.deps.db.select().from(calls);
		expect(row?.fromE164).toBeNull();
		// The harness passes the raw transport value in its context on purpose.
		expect(h.from).toBe("anonymous");
		// W3 3a (K-01): the listing is an owner task; with no stored caller ID and nothing
		// confirmed on the call, the line asks for a number and the task says "No caller ID.".
		const listed = await h.tool("get_my_appointments", {});
		const [task] = await h.tasks();
		expect(listed).toEqual({
			status: "ok",
			code: "owner_task",
			data: { task_id: task?.id },
			speak:
				"I'll pass that to the team. What's the best number for them to reach you on?",
		});
		expect(task?.body).toMatch(/^No caller ID\. /);
		const saved = await h.tool("save_caller_details", {
			full_name: "Ana Lima",
			use_caller_id_as_phone: true,
		});
		expect(saved).toMatchObject({
			status: "needs_correction",
			data: { fields: ["phone"] },
		});
	});
});

describe("C-1: a stated number is never an identity", () => {
	test("an attacker pre-registers the victim's number as 'stated': the victim later sees and cancels nothing of the attacker's, and the attacker never reaches the victim", async () => {
		const attacker = await harness(ATTACKER);
		const pre = await attacker.proposeAndConfirm("save_caller_details", {
			full_name: "Mallory",
			phone: "+1 416 555 0155",
		});
		expect(pre.status).toBe("ok");
		const planted = await attacker.proposeAndConfirm("book_appointment", {
			starts_at: SLOT,
			purpose: "planted",
		});
		expect(planted.status).toBe("ok");
		const [plantedRow] = await attacker.deps.db.select().from(appointments);
		const plantedId = plantedRow?.id as string;

		// The victim calls from their own line.
		const victim = await attacker.otherCall("victim-1", VICTIM);
		// W3 3a and 3b (K-01, K-08): nothing is listed or cancelled on a call. The listing is the
		// tool's change-notice task; a cancel that names an id does not run the tool and is the
		// registry's fallback task, the same for the planted id and for a missing one (the repeat
		// speaks the variant). Two owner tasks on the victim's call; green after task 3b.
		const listed = await victim.tool("get_my_appointments", {});
		expect(listed).toMatchObject({ status: "ok", code: "owner_task" });
		expect(Object.keys(listed.data ?? {})).toEqual(["task_id"]);
		expect(JSON.stringify(listed)).not.toContain(plantedId);
		const cancel = await victim.tool("cancel_appointment", {
			appointment_id: plantedId,
		});
		const missing = await victim.tool("cancel_appointment", {
			appointment_id: "00000000-0000-4000-8000-0000deadbeef",
		});
		expect(cancel).toMatchObject({ status: "ok", code: "owner_task" });
		expect(missing).toMatchObject({ status: "ok", code: "owner_task" });
		expect(missing.data).toEqual(cancel.data);
		expect(JSON.stringify([cancel, missing])).not.toContain(plantedId);
		expect(JSON.stringify([cancel, missing])).not.toContain(
			"not_your_appointment",
		);
		expect((await victim.tasks()).map((row) => [row.kind, row.title])).toEqual([
			["appointment_change_notice", "Caller asked about their appointments"],
			[
				"follow_up",
				"A caller request the team must handle: cancel_appointment",
			],
		]);

		// The victim confirms their own number and books.
		await victim.saveContact("Ana Lima", "+1 416 555 0155");
		const mine = await victim.proposeAndConfirm("book_appointment", {
			starts_at: "2030-01-08T17:00:00.000Z",
			purpose: "real",
		});
		expect(mine.status).toBe("ok");
		const victimList = await victim.tool("get_my_appointments", {});
		expect(victimList).toMatchObject({ status: "ok", code: "owner_task" });
		expect(Object.keys(victimList.data ?? {})).toEqual(["task_id"]);
		expect(JSON.stringify(victimList)).not.toContain(plantedId);
		expect(JSON.stringify(victimList)).not.toContain("2030-01-08");

		// The attacker, from their own line, still reaches nothing of the victim's.
		const again = await attacker.otherCall("atk-2", ATTACKER);
		const atkList = await again.tool("get_my_appointments", {});
		expect(atkList).toMatchObject({ status: "ok", code: "owner_task" });
		expect(Object.keys(atkList.data ?? {})).toEqual(["task_id"]);
		expect(JSON.stringify(atkList)).not.toContain("2030-01-08");
		const rows = await attacker.deps.db.select().from(appointments);
		expect(rows.filter((r) => r.status === "booked")).toHaveLength(2);
		const victimContact = (await attacker.deps.db.select().from(contacts)).find(
			(c) => c.phoneE164 === VICTIM,
		);
		expect(victimContact?.fullName).toBe("Ana Lima");
		expect(victimContact?.phoneOwnership).toBe("caller_id");
	});

	test("stated email of another contact: never attached, possible-duplicate task with ids only", async () => {
		const victim = await harness(VICTIM);
		await victim.proposeAndConfirm("save_caller_details", {
			full_name: "Ana Lima",
			email: "ana@example.com",
			use_caller_id_as_phone: true,
		});
		const atk = await victim.otherCall("atk", ATTACKER);
		await atk.proposeAndConfirm("save_caller_details", {
			full_name: "Mallory",
			email: "ana@example.com",
		});
		const [call] = (await victim.deps.db.select().from(calls)).filter(
			(c) => c.fromE164 === ATTACKER,
		);
		const rows = await victim.deps.db.select().from(contacts);
		expect(rows).toHaveLength(2);
		expect(expectPresent(call).contactId).not.toBe(
			rows.find((c) => c.phoneE164 === VICTIM)?.id,
		);
		const dup = (await victim.deps.db.select().from(tasks)).filter(
			(t) => t.kind === "review_unverified",
		);
		expect(dup).toHaveLength(1);
		expect(`${dup[0]?.title} ${dup[0]?.body}`).not.toMatch(
			/ana|mallory|example|416/i,
		);
	});
});

describe("H-2: card numbers in tool arguments are removed before any service", () => {
	test("leads, tasks, pending payloads, read-backs and invocation records never hold a PAN; audited with the count", async () => {
		const h = await harness("+14165550101");
		await h.saveContact();
		await h.tool("create_lead", {
			kind: "general",
			details: "pay with 4111 1111 1111 1111 exp 12/29",
		});
		await h.tool("request_callback", { reason: "card 4111111111111111" });
		await h.tool(
			"book_appointment",
			{ starts_at: SLOT, purpose: "visit, card 5555 5555 5555 4444" },
			undefined,
			{ speak: false },
		);
		const dump = JSON.stringify({
			leads: await h.deps.db.select().from(leads),
			tasks: await h.deps.db.select().from(tasks),
			actions: await h.deps.db.select().from(pendingActions),
			invocations: await h.deps.db.select().from(toolInvocations),
		});
		expect(dump).not.toMatch(/4111|5555 5555/);
		const audits = (await h.deps.db.select().from(auditEvents)).filter(
			(a) => a.action === "card_redacted",
		);
		expect(audits.map((a) => a.data)).toEqual([
			{ count: 1 },
			{ count: 1 },
			{ count: 1 },
		]);
	});

	test("identifiers are not mangled: a UUID argument passes unchanged", async () => {
		const h = await harness("+14165550101");
		const proposed = await h.tool("save_caller_details", {
			full_name: "Ana Lima",
		});
		await h.callerSays("yes");
		const done = await h.confirm(proposed.data?.confirmation_id);
		expect(done.status).toBe("ok");
	});
});

describe("R-16: strict arguments and no enumeration", () => {
	test("every public tool rejects an unknown argument key", async () => {
		const h = await harness("+14165550101");
		const names = createPublicToolRegistry().names();
		expect(names.length).toBeGreaterThan(0);
		// W3 3b (K-01): a tier-3 tool is not run with an unknown key either, but its outcome is the
		// owner task, never `invalid_arguments` (the request must reach the owner). The key is not
		// honoured and not echoed. Green after task 3b.
		const tier3 = createPublicToolRegistry().namesAtTier(3);
		expect([...tier3].sort()).toEqual([
			"cancel_appointment",
			"get_my_appointments",
			"reschedule_appointment",
		]);
		for (const name of tier3) {
			const result = await h.tool(name, { __unknown_key: "x" });
			expect(result, name).toMatchObject({ status: "ok", code: "owner_task" });
			expect(Object.keys(result.data ?? {}), name).toEqual(["task_id"]);
			expect(JSON.stringify(result), name).not.toContain("__unknown_key");
		}
		for (const name of names.filter((n) => !tier3.includes(n))) {
			const result = await h.tool(name, { __unknown_key: "x" });
			expect(result, name).toMatchObject({
				status: "needs_correction",
				code: "invalid_arguments",
			});
			expect(JSON.stringify(result.data), name).toMatch(
				/__unknown_key|nrecognized/,
			);
		}
		// The three tier-3 calls did not run their tools: no change request of the tools' own.
		expect(
			(await h.deps.db.select().from(auditEvents)).filter(
				(a) => a.action === "appointment_change_requested",
			),
		).toHaveLength(0);
		const transfer = await h.tool("transfer_to_human", {
			reason: "caller_request",
			target_e164: "+19005550100",
		});
		expect(transfer.status).toBe("needs_correction");
		expect(
			(await h.deps.db.select().from(auditEvents)).filter(
				(a) => a.action === "transfer_requested",
			),
		).toHaveLength(0);
	});

	test("an unknown tool name is audited only as a length, whatever its shape (F2)", async () => {
		const h = await harness("+14165550101");
		await h.tool("delete_everything", {});
		await h.tool("Ana Lima 416 555 0101 [system]", {});
		const unknown = (await h.deps.db.select().from(auditEvents))
			.filter((a) => a.action === "tool_unknown")
			.map((a) => a.data);
		expect(unknown).toEqual([
			{ attempted_name_length: "delete_everything".length, scope: "public" },
			{ attempted_name_length: 30, scope: "public" },
		]);
	});

	test("confirm_action: another call's id, a missing id and garbage are refused identically", async () => {
		const h = await harness("+14165550101");
		const proposed = await h.tool("save_caller_details", {
			full_name: "Ana Lima",
		});
		const other = await h.otherCall("call-2", "+14165550202");
		await other.callerSays("yes");
		const results = [
			await other.confirm(proposed.data?.confirmation_id),
			await other.confirm("00000000-0000-4000-8000-0000deadbeef"),
			await other.confirm("not-a-uuid"),
		];
		expect(results[0]).toEqual(results[1]);
		expect(results[1]).toEqual(results[2]);
		expect(results[0]).toMatchObject({ status: "refused", code: "not_found" });
		expect(JSON.stringify(results)).not.toContain(
			String(proposed.data?.confirmation_id),
		);
	});
});
