import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { parseBusinessConfig } from "../../src/config/business.js";
import { appointments } from "../../src/db/schema.js";
import { buildSystemPrompt } from "../../src/receptionist/prompt.js";
import { bookAppointment } from "../../src/services/booking.js";
import { saveConfirmedCallerDetails } from "../../src/services/contacts.js";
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

const EXPECTED_PUBLIC_TOOLS = [
	"book_appointment",
	"cancel_appointment",
	"check_service_area",
	"create_lead",
	"end_call",
	"evaluate_offer",
	"find_appointment_slots",
	"get_business_info",
	"get_my_appointments",
	"get_product_quote",
	"record_request",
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
	test("contains exactly the 19 public tools", () => {
		expect(EXPECTED_PUBLIC_TOOLS).toHaveLength(19);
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
			check_service_area: 0,
			find_appointment_slots: 0,
			search_products: 0,
			get_product_quote: 0,
			end_call: 0,
			create_lead: 1,
			request_callback: 1,
			record_request: 1,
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

	test("get_my_appointments takes only a visit number and transfer_to_human takes only a reason", () => {
		const specs = new Map(
			createPublicToolRegistry()
				.specs()
				.map((spec) => [spec.name, spec.input_schema]),
		);
		expect(
			Object.keys(
				(specs.get("get_my_appointments")?.properties as object) ?? {},
			),
		).toEqual(["visit_number"]);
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
		const saved = await saveConfirmedCallerDetails(a.deps, b.callId, {
			full_name: "Ben Ward",
			phone_e164: "+14165550202",
		});
		const booked = await bookAppointment(a.deps, {
			call_id: b.callId,
			contact_id: saved.contact_id,
			starts_at: new Date(B_SLOT),
			purpose: "ben visit",
		});
		if (!booked.ok) throw new Error("b booking");
		return { bAppointmentId: booked.value.appointment_id };
	}

	test("a call from A's number cannot list, reschedule or cancel B's appointment, indistinguishably from a missing id", async () => {
		const { bAppointmentId } = await twoCallers();
		const listed = await a.tool("get_my_appointments", {});
		const text = JSON.stringify(listed);
		expect(text).not.toContain(bAppointmentId);
		expect(text).not.toMatch(/Ben|ben visit|0202/);
		expect(listed.data?.appointments).toBeUndefined();
		// Only what this call booked itself (D-081), and nothing else.
		expect(listed).toMatchObject({ status: "ok" });
		expect(listed.data).toEqual({
			label: expect.any(String),
			starts_at: A_SLOT,
		});

		const missingId = "00000000-0000-4000-8000-0000deadbeef";
		const rescheduleB = await a.tool("reschedule_appointment", {
			visit_number: bAppointmentId,
			new_starts_at: "2030-01-09T15:00:00.000Z",
		});
		const rescheduleMissing = await a.tool("reschedule_appointment", {
			visit_number: missingId,
			new_starts_at: "2030-01-09T15:00:00.000Z",
		});
		expect(rescheduleB).toEqual(rescheduleMissing);
		expect(rescheduleB).toMatchObject({
			status: "refused",
			code: "visit_not_matched",
		});

		const cancelB = await a.tool("cancel_appointment", {
			visit_number: bAppointmentId,
		});
		const cancelMissing = await a.tool("cancel_appointment", {
			visit_number: missingId,
		});
		expect(cancelB).toEqual(cancelMissing);

		const rows = await a.deps.db.select().from(appointments);
		expect(rows.filter((row) => row.status === "booked")).toHaveLength(2);
	});

	test("a call with no caller ID gets nothing", async () => {
		const { bAppointmentId } = await twoCallers();
		const anonymous = await a.otherCall("call-anon", null);
		expect(await anonymous.tool("get_my_appointments", {})).toMatchObject({
			code: "needs_visit_number",
		});
		expect(
			await anonymous.tool("cancel_appointment", {
				visit_number: bAppointmentId,
			}),
		).toMatchObject({ code: "visit_not_matched" });
		expect(
			await anonymous.tool("reschedule_appointment", {
				visit_number: bAppointmentId,
				new_starts_at: A_SLOT,
			}),
		).toMatchObject({ code: "visit_not_matched" });
		expect(
			await anonymous.tool("book_appointment", {
				starts_at: A_SLOT,
				purpose: "x",
			}),
		).toMatchObject({ code: "needs_contact_details" });
	});

	test("extra identifying arguments are rejected, not honoured", async () => {
		await twoCallers();
		const result = await a.tool("get_my_appointments", {
			phone: "+14165550202",
		});
		expect(result).toMatchObject({
			status: "needs_correction",
			code: "invalid_arguments",
		});
		const injected = await a.tool("cancel_appointment", {
			visit_number: "x",
			contact_id: "y",
		});
		expect(injected.status).toBe("needs_correction");
	});
});
