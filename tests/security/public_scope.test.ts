import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { parseBusinessConfig } from "../../src/config/business.js";
import { appointments } from "../../src/db/schema.js";
import { buildSystemPrompt } from "../../src/receptionist/prompt.js";
import { bookAppointment } from "../../src/services/booking.js";
import { CONFIRM_RULE, FACTS_RULE } from "../../src/tools/public/common.js";
import {
	createPublicToolRegistry,
	PUBLIC_TOOL_DEFINITIONS,
} from "../../src/tools/public/index.js";
import {
	type AnyToolDefinition,
	defineTool,
	type ToolContext,
	ToolRegistry,
} from "../../src/tools/registry.js";
import { SCHEDULING_CONFIG } from "../integration/services/support.js";
import { CallHarness } from "../integration/tools/harness.js";
import {
	confirmDetailsOnCall,
	contactIdOfCall,
} from "../support/confirmed_details.js";

const EXPECTED_PUBLIC_TOOLS = [
	"book_appointment",
	"cancel_appointment",
	"create_lead",
	"end_call",
	"evaluate_offer",
	"find_appointment_slots",
	"get_business_info",
	"get_my_appointments",
	"get_product_quote",
	"report_urgent_situation",
	"request_callback",
	"request_confirmation_message",
	"request_product_hold",
	"reschedule_appointment",
	"save_caller_details",
	"search_products",
	"transfer_to_human",
];

/** Property names that could select another person's data or redirect an action. */
const FORBIDDEN_PROPERTIES =
	/^(contact_id|customer_id|caller_id|from_e164|phone_lookup|lookup_phone|phone_number_lookup|user_id|lead_id|call_id|target|target_e164|transfer_target|to_address|recipient|email_lookup|name_lookup|search_contacts|account_id)$/;

function propertyNames(schema: unknown, out: string[] = []): string[] {
	if (Array.isArray(schema)) {
		for (const item of schema) propertyNames(item, out);
	} else if (schema !== null && typeof schema === "object") {
		const record = schema as Record<string, unknown>;
		if (record.properties !== null && typeof record.properties === "object") {
			out.push(...Object.keys(record.properties as object));
		}
		for (const value of Object.values(record)) propertyNames(value, out);
	}
	return out;
}

describe("public registry composition (R-16, T-01)", () => {
	test("contains exactly the 17 public tools", () => {
		expect(EXPECTED_PUBLIC_TOOLS).toHaveLength(17);
		expect(EXPECTED_PUBLIC_TOOLS).not.toContain("confirm_action");
		expect(createPublicToolRegistry().names().sort()).toEqual(
			EXPECTED_PUBLIC_TOOLS,
		);
		expect(PUBLIC_TOOL_DEFINITIONS.map((d) => d.name).sort()).toEqual(
			EXPECTED_PUBLIC_TOOLS,
		);
		expect(PUBLIC_TOOL_DEFINITIONS.every((d) => d.scope === "public")).toBe(
			true,
		);
	});

	test("every public tool has the tier from the kernel table", () => {
		expect(
			Object.fromEntries(PUBLIC_TOOL_DEFINITIONS.map((t) => [t.name, t.tier])),
		).toEqual({
			get_business_info: 0,
			find_appointment_slots: 0,
			search_products: 0,
			get_product_quote: 0,
			end_call: 0,
			create_lead: 1,
			request_callback: 1,
			request_confirmation_message: 1,
			transfer_to_human: 1,
			report_urgent_situation: 1,
			save_caller_details: 2,
			book_appointment: 2,
			request_product_hold: 2,
			cancel_appointment: 3,
			reschedule_appointment: 3,
			get_my_appointments: 3,
			evaluate_offer: 4,
		});
	});

	test("constructing a public registry with an owner-scoped definition throws", () => {
		const ownerTool = defineTool({
			name: "approve_quote",
			scope: "owner",
			description: "owner only",
			args: z.strictObject({}),
			tier: 0,
			execute: async () => ({ status: "ok" }),
		});
		expect(
			() => new ToolRegistry("public", [...PUBLIC_TOOL_DEFINITIONS, ownerTool]),
		).toThrow();
	});

	test("no public tool schema has a property that could select another contact or a transfer target", () => {
		const specs = createPublicToolRegistry().specs();
		expect(specs.map((s) => s.name).sort()).toEqual(EXPECTED_PUBLIC_TOOLS);
		let checked = 0;
		for (const spec of specs) {
			for (const name of propertyNames(spec.input_schema)) {
				checked++;
				expect(name, `${spec.name}.${name}`).not.toMatch(FORBIDDEN_PROPERTIES);
			}
		}
		expect(checked).toBeGreaterThan(0);
	});

	test("get_my_appointments takes no arguments and transfer_to_human takes only a reason", () => {
		const specs = new Map(
			createPublicToolRegistry()
				.specs()
				.map((spec) => [spec.name, spec.input_schema]),
		);
		expect(specs.get("get_my_appointments")?.properties).toEqual({});
		expect(
			Object.keys((specs.get("transfer_to_human")?.properties as object) ?? {}),
		).toEqual(["reason"]);
	});
});

/** Every .ts file under `dir`, recursively. */
function sourceFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return sourceFiles(path);
		return entry.name.endsWith(".ts") ? [path] : [];
	});
}

describe("the model has no path to a commit (task 10, K-03, K-04)", () => {
	test("no tool description, FACTS_RULE, CONFIRM_RULE or system prompt contains confirm_action", () => {
		const specs = createPublicToolRegistry().specs();
		expect(specs.map((s) => s.name).sort()).toEqual(EXPECTED_PUBLIC_TOOLS);
		for (const spec of specs)
			expect(JSON.stringify(spec), spec.name).not.toContain("confirm_action");
		expect(FACTS_RULE).not.toContain("confirm_action");
		expect(CONFIRM_RULE).not.toContain("confirm_action");
		expect(CONFIRM_RULE).toBe(
			"The system reads details back to the caller and records the caller's answer itself; you cannot confirm anything. If the caller corrects something, call the tool again with the corrected details.",
		);
		const config = parseBusinessConfig({});
		for (const has_caller_id of [true, false]) {
			const prompt = buildSystemPrompt(config, { has_caller_id });
			expect(prompt).not.toContain("confirm_action");
			expect(prompt).toContain(
				"Capture contact details with save_caller_details. The system reads them back and records the caller's answer; never say details are saved until the system has told the caller.",
			);
		}
	});

	test("no text anywhere in src mentions confirm_action", () => {
		const root = new URL("../../src", import.meta.url).pathname;
		const files = sourceFiles(root);
		// Ruling K: the walk really read the source tree (the registry and the public tools).
		expect(files.length).toBeGreaterThan(50);
		expect(files.some((f) => f.endsWith("/src/tools/registry.ts"))).toBe(true);
		expect(files.some((f) => f.endsWith("/src/tools/public/common.ts"))).toBe(
			true,
		);
		const hits = files.filter((file) =>
			readFileSync(file, "utf8").includes("confirm_action"),
		);
		expect(hits).toEqual([]);
	});

	test("no public tool is handed a way to commit: every tool's context holds only call, deps and ledger", async () => {
		// Each public definition, unchanged except that it takes no arguments and records the
		// context the registry hands it. A context carrying any function (such as the old
		// commitPending) would be a path from a model tool call to confirmAndCommit.
		const seen = new Map<string, ToolContext>();
		const recording = PUBLIC_TOOL_DEFINITIONS.map(
			(d): AnyToolDefinition => ({
				...d,
				args: z.strictObject({}) as AnyToolDefinition["args"],
				execute: async (ctx) => {
					seen.set(d.name, ctx);
					return { status: "ok" };
				},
			}),
		);
		const h = await CallHarness.open({
			registry: new ToolRegistry("public", recording),
		});
		try {
			for (const d of PUBLIC_TOOL_DEFINITIONS)
				expect((await h.tool(d.name, {})).status, d.name).toBe("ok");
			for (const [name, ctx] of seen) {
				expect(Object.keys(ctx).sort(), name).toEqual([
					"call",
					"deps",
					"ledger",
				]);
				const functions = Object.entries(ctx.call).filter(
					([, value]) => typeof value === "function",
				);
				expect(functions, name).toEqual([]);
			}
			expect([...seen.keys()].sort()).toEqual(EXPECTED_PUBLIC_TOOLS);
		} finally {
			await h.deps.close();
		}
	});
});

describe("caller-ID scoping (T-01, T-05)", () => {
	let a: CallHarness;
	afterEach(async () => {
		await a.deps.close();
	});

	const A_SLOT = "2030-01-08T15:00:00.000Z";
	const B_SLOT = "2030-01-08T17:00:00.000Z";

	async function twoCallers() {
		a = await CallHarness.open({
			config: SCHEDULING_CONFIG,
			from: "+14165550101",
		});
		await a.saveContact("Ana Lima", "+1 416 555 0101");
		await a.proposeAndConfirm("book_appointment", {
			starts_at: A_SLOT,
			purpose: "ana visit",
		});
		const b = await a.otherCall("call-b", "+14165550202");
		// Wave 3 task 4 (K-08): details are confirmed on the call, as a call does; a direct
		// confirmed save no longer lets a call book or hold.
		await confirmDetailsOnCall(a.deps, b.callId, {
			full_name: "Ben Ward",
			phone_e164: "+14165550202",
		});
		const saved = { contact_id: await contactIdOfCall(a.deps, b.callId) };
		const booked = await bookAppointment(a.deps, {
			call_id: b.callId,
			contact_id: saved.contact_id,
			starts_at: new Date(B_SLOT),
			purpose: "ben visit",
		});
		if (!booked.ok) throw new Error("b booking");
		return { bAppointmentId: booked.value.appointment_id };
	}

	// W3 3a and 3b (K-01, K-08; supersede R-08 and T-05 for a call): no call lists, moves or
	// cancels an appointment. A valid request is the tool's own change-notice task; a request with
	// the old or malformed arguments does not run the tool and is the registry's fallback task
	// (one per tool name per call). The malformed cases are green after task 3b.
	const SL2_MAIN =
		"I can't change appointments myself, so I've passed your request to the team. Nothing has changed for now.";
	const SL2_AGAIN =
		"I've passed that to the team as well. Nothing has changed for now.";
	const SL4 = [
		"I'll pass that to the team. What's the best number for them to reach you on?",
		"I'll pass that on too. Which number should the team use for you?",
	];
	const fallbackTitle = (name: string) =>
		`A caller request the team must handle: ${name}`;
	/** The owner tasks the tier-3 requests of one call left: [kind, title], sorted. */
	async function tier3Tasks(call: CallHarness): Promise<string[][]> {
		return (await call.tasks())
			.filter(
				(row) =>
					row.kind === "appointment_change_notice" ||
					row.title.startsWith("A caller request the team must handle"),
			)
			.map((row) => [row.kind, row.title])
			.sort((x, y) => `${x}`.localeCompare(`${y}`));
	}

	test("a call from A's number cannot list, reschedule or cancel B's appointment, indistinguishably from a missing id", async () => {
		const { bAppointmentId } = await twoCallers();
		const listed = await a.tool("get_my_appointments", {});
		const text = JSON.stringify(listed);
		expect(text).not.toContain(bAppointmentId);
		expect(text).not.toMatch(/Ben|ben visit|0202/);
		// Not A's own appointment either: nothing is listed on a call.
		expect(listed).toMatchObject({ status: "ok", code: "owner_task" });
		expect(Object.keys(listed.data ?? {})).toEqual(["task_id"]);
		expect(text).not.toMatch(/ana visit|2030-01-0/);

		const missingId = "00000000-0000-4000-8000-0000deadbeef";
		const rescheduleB = await a.tool("reschedule_appointment", {
			appointment_id: bAppointmentId,
			new_starts_at: "2030-01-09T15:00:00.000Z",
		});
		const rescheduleMissing = await a.tool("reschedule_appointment", {
			appointment_id: missingId,
			new_starts_at: "2030-01-09T15:00:00.000Z",
		});
		// The same outcome and the same task for B's id and for a missing one; only the repeat's
		// wording differs, and it follows the order of the requests, not what is on record.
		expect(rescheduleB).toEqual({
			status: "ok",
			code: "owner_task",
			data: { task_id: expect.any(String) },
			speak: SL2_MAIN,
		});
		expect(rescheduleMissing).toEqual({ ...rescheduleB, speak: SL2_AGAIN });

		const cancelB = await a.tool("cancel_appointment", {
			appointment_id: bAppointmentId,
		});
		const cancelMissing = await a.tool("cancel_appointment", {
			appointment_id: missingId,
		});
		expect(cancelB).toMatchObject({
			status: "ok",
			code: "owner_task",
			speak: SL2_MAIN,
		});
		expect(cancelMissing).toEqual({ ...cancelB, speak: SL2_AGAIN });
		for (const result of [rescheduleB, rescheduleMissing, cancelB, cancelMissing])
			expect(JSON.stringify(result)).not.toContain(bAppointmentId);

		const rows = await a.deps.db.select().from(appointments);
		expect(rows.filter((row) => row.status === "booked")).toHaveLength(2);
		expect(await tier3Tasks(a)).toEqual([
			["appointment_change_notice", "Caller asked about their appointments"],
			["follow_up", fallbackTitle("cancel_appointment")],
			["follow_up", fallbackTitle("reschedule_appointment")],
		]);
	});

	test("a call with no caller ID gets nothing of any appointment: three owner tasks and a request for a number", async () => {
		const { bAppointmentId } = await twoCallers();
		const anonymous = await a.otherCall("call-anon", null);
		const listed = await anonymous.tool("get_my_appointments", {});
		const cancelled = await anonymous.tool("cancel_appointment", {
			appointment_id: bAppointmentId,
		});
		const moved = await anonymous.tool("reschedule_appointment", {
			appointment_id: bAppointmentId,
			new_starts_at: A_SLOT,
		});
		for (const result of [listed, cancelled, moved]) {
			expect(result).toMatchObject({ status: "ok", code: "owner_task" });
			expect(SL4).toContain(result.speak);
			expect(Object.keys(result.data ?? {})).toEqual(["task_id"]);
			expect(JSON.stringify(result)).not.toContain(bAppointmentId);
		}
		expect(await tier3Tasks(anonymous)).toEqual([
			["appointment_change_notice", "Caller asked about their appointments"],
			["follow_up", fallbackTitle("cancel_appointment")],
			["follow_up", fallbackTitle("reschedule_appointment")],
		]);
		expect(
			await anonymous.tool("book_appointment", {
				starts_at: A_SLOT,
				purpose: "x",
			}),
		).toMatchObject({ code: "needs_contact_details" });
		const rows = await a.deps.db.select().from(appointments);
		expect(rows.filter((row) => row.status === "booked")).toHaveLength(2);
	});

	test("extra identifying arguments are not honoured: the request becomes an owner task and selects nobody", async () => {
		await twoCallers();
		const result = await a.tool("get_my_appointments", {
			phone: "+14165550202",
		});
		expect(result).toMatchObject({ status: "ok", code: "owner_task" });
		expect(JSON.stringify(result)).not.toMatch(/0202|Ben|ben visit|2030-01-0/);
		const injected = await a.tool("cancel_appointment", {
			appointment_id: "x",
			contact_id: "y",
		});
		expect(injected).toMatchObject({ status: "ok", code: "owner_task" });
		expect(Object.keys(injected.data ?? {})).toEqual(["task_id"]);
		expect(await tier3Tasks(a)).toEqual([
			["follow_up", fallbackTitle("cancel_appointment")],
			["follow_up", fallbackTitle("get_my_appointments")],
		]);
		const rows = await a.deps.db.select().from(appointments);
		expect(rows.filter((row) => row.status === "booked")).toHaveLength(2);
	});
});
