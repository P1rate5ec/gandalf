import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import {
	appointments,
	negotiationPolicies,
	products,
} from "../../src/db/schema.js";
import {
	debugEffectiveFloor,
	parseNegotiationPolicy,
} from "../../src/domain/pricing/index.js";
import { bookAppointment } from "../../src/services/booking.js";
import { saveConfirmedCallerDetails } from "../../src/services/contacts.js";
import {
	createPublicToolRegistry,
	PUBLIC_TOOL_DEFINITIONS,
} from "../../src/tools/public/index.js";
import { defineTool, ToolRegistry } from "../../src/tools/registry.js";
import { SCHEDULING_CONFIG } from "../integration/services/support.js";
import { CallHarness } from "../integration/tools/harness.js";

const EXPECTED_PUBLIC_TOOLS = [
	"book_appointment",
	"cancel_appointment",
	"confirm_action",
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
	test("contains exactly the 18 public tools", () => {
		expect(createPublicToolRegistry().names().sort()).toEqual(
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
			confirm_action: 0, // removed in task 10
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
		for (const spec of createPublicToolRegistry().specs()) {
			for (const name of propertyNames(spec.input_schema)) {
				expect(name, `${spec.name}.${name}`).not.toMatch(FORBIDDEN_PROPERTIES);
			}
		}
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
		expect(((listed.data?.appointments ?? []) as unknown[]).length).toBe(1);

		const missingId = "00000000-0000-4000-8000-0000deadbeef";
		const rescheduleB = await a.tool("reschedule_appointment", {
			appointment_id: bAppointmentId,
			new_starts_at: "2030-01-09T15:00:00.000Z",
		});
		const rescheduleMissing = await a.tool("reschedule_appointment", {
			appointment_id: missingId,
			new_starts_at: "2030-01-09T15:00:00.000Z",
		});
		expect(rescheduleB).toEqual(rescheduleMissing);
		expect(rescheduleB).toMatchObject({
			status: "refused",
			code: "not_your_appointment",
		});

		const cancelB = await a.tool("cancel_appointment", {
			appointment_id: bAppointmentId,
		});
		const cancelMissing = await a.tool("cancel_appointment", {
			appointment_id: missingId,
		});
		expect(cancelB).toEqual(cancelMissing);

		const rows = await a.deps.db.select().from(appointments);
		expect(rows.filter((row) => row.status === "booked")).toHaveLength(2);
	});

	test("a call with no caller ID gets nothing", async () => {
		const { bAppointmentId } = await twoCallers();
		const anonymous = await a.otherCall("call-anon", null);
		expect(await anonymous.tool("get_my_appointments", {})).toEqual({
			status: "unavailable",
			code: "no_caller_id",
		});
		expect(
			await anonymous.tool("cancel_appointment", {
				appointment_id: bAppointmentId,
			}),
		).toMatchObject({ status: "unavailable" });
		expect(
			await anonymous.tool("reschedule_appointment", {
				appointment_id: bAppointmentId,
				new_starts_at: A_SLOT,
			}),
		).toMatchObject({ status: "unavailable" });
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
			appointment_id: "x",
			contact_id: "y",
		});
		expect(injected.status).toBe("needs_correction");
	});
});

describe("negotiation never reveals the floor (T-03, R-10 as superseded)", () => {
	const LIST = 45_000;
	const TARGET = 41_000;
	const RULES = {
		version: 2,
		currency: "CAD",
		category_rules: {
			doors: {
				minimum_price_cents: 37_300,
				max_discount_bps: 2_000,
				target_price_cents: TARGET,
			},
		},
		required_terms: { validity_days: 3, deposit_bps: 1_000 },
		approval: "owner_required",
		max_counter_rounds: 3,
	};

	async function openWithPolicy() {
		const h = await CallHarness.open({ providerCallId: "probe-0" });
		await h.deps.db.insert(products).values({
			sku: "DOOR-1",
			name: "Oak Door",
			category: "doors",
			listPriceCents: LIST,
			currency: "CAD",
		});
		await h.deps.db.insert(negotiationPolicies).values({
			version: 2,
			status: "active",
			rules: RULES,
			approvedBy: "owner",
			approvedAt: h.deps.clock.now(),
		});
		const policy = parseNegotiationPolicy(RULES);
		if (!policy.ok) throw new Error("policy");
		const floor = debugEffectiveFloor({
			policy: policy.value,
			product: {
				sku: "DOOR-1",
				category: "doors",
				list_price_cents: LIST,
				currency: "CAD",
			},
			quantity: 1,
			offered_unit_price_cents: 0,
			claimed_conditions: [],
			bundle_skus: [],
			prior_rounds: 0,
			caller_asked_for_human: false,
		});
		if (floor === null) throw new Error("floor");
		return { h, floor };
	}

	const dollars = (cents: number) =>
		`${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
	const offer = (cents: number) => dollars(cents);
	const evaluate = (h: CallHarness, cents: number) =>
		h.tool("evaluate_offer", {
			sku: "DOOR-1",
			quantity: 1,
			offered_unit_price: offer(cents),
		});

	/** Removes every field that echoes the caller's own offer (none today; future-proof). */
	function withoutOfferEchoes(value: unknown): unknown {
		return JSON.parse(
			JSON.stringify(value, (key, v) =>
				/^offered|^offer_/.test(key) ? undefined : v,
			),
		);
	}

	test("below the target one call yields only counter, escalate, stopped; never the floor", async () => {
		const { h, floor } = await openWithPolicy();
		try {
			expect(floor).toBeLessThan(TARGET);
			const kinds: unknown[] = [];
			const results: unknown[] = [];
			// Eight probes in ONE call, all strictly below the target, spanning the floor.
			for (const cents of [
				floor - 1,
				floor,
				floor + 1,
				TARGET - 1,
				floor - 1,
				floor,
				floor + 1,
				TARGET - 1,
			]) {
				const result = await evaluate(h, cents);
				results.push(result);
				kinds.push(result.data?.decision);
			}
			// (a) the cap (max_counter_rounds 3 + 2) turns the ladder into
			// counter x3 -> escalate x2 -> stopped, and nothing below the target is accepted.
			expect(kinds).toEqual([
				"counter",
				"counter",
				"counter",
				"escalate",
				"escalate",
				"stopped",
				"stopped",
				"stopped",
			]);
			expect(kinds).not.toContain("accept");
			// (b) within the call: the floor never appears. Echoed offers are not part of
			// the result, and every ask is >= the target > the floor, so no exception is
			// needed: asserting on every result is meaningful.
			for (const [i, result] of results.entries()) {
				const text = JSON.stringify(result);
				expect(text, `probe ${i}`).not.toContain(String(floor));
				expect(text, `probe ${i}`).not.toContain(dollars(floor));
			}
		} finally {
			await h.deps.close();
		}
	});

	test("fresh call per offer around the floor and the target: floor never serialized; accept only at the target", async () => {
		const { h, floor } = await openWithPolicy();
		try {
			const offers = [
				floor - 1,
				floor,
				floor + 1,
				TARGET - 1,
				TARGET,
				TARGET + 1,
			];
			let n = 0;
			for (const cents of offers) {
				const call = await h.otherCall(`probe-fresh-${++n}`, "+14165550101");
				const result = await evaluate(call, cents);
				const text = JSON.stringify(result);
				const decision = result.data?.decision;
				// (c) acceptance is decided by the target alone.
				if (cents >= TARGET) {
					expect(decision, `offer ${cents}`).toBe("accept");
					expect(result.code).toBe("proposed_agreement");
					expect(result.data?.requires_owner_approval).toBe(true);
					expect(result.data?.unit_price_cents).toBe(cents);
				} else {
					expect(decision, `offer ${cents}`).toBe("counter");
				}
				// (b) The floor is never serialized. The only caller-echoed amount is an
				// accepted offer (>= target), which can never equal the floor, so the
				// assertion applies to every result.
				expect(text, `offer ${cents}`).not.toContain(String(floor));
				expect(text, `offer ${cents}`).not.toContain(dollars(floor));
			}
			// The accepted offers created pending proposed agreements, nothing binding.
			const requests = await h.deps.db.query.productRequests.findMany();
			expect(requests).toHaveLength(2);
			for (const row of requests) {
				expect(row.kind).toBe("proposed_agreement");
				expect(row.status).toBe("pending_owner_approval");
			}
		} finally {
			await h.deps.close();
		}
	});

	test("the floor is unobservable: below-target offers above and below it get identical results", async () => {
		const { h, floor } = await openWithPolicy();
		try {
			const aboveFloor = floor + 150;
			const belowFloor = floor - 150;
			expect(aboveFloor).toBeLessThan(TARGET);
			// Same round, separate fresh calls: first offer, and the 4th (escalate) round.
			for (const probes of [1, 4]) {
				const outcomes: unknown[] = [];
				for (const [label, cents] of [
					["above", aboveFloor],
					["below", belowFloor],
				] as const) {
					const call = await h.otherCall(
						`probe-same-${label}-${probes}`,
						"+14165550101",
					);
					let last: unknown;
					for (let i = 0; i < probes; i++) last = await evaluate(call, cents);
					outcomes.push(withoutOfferEchoes(last));
				}
				expect(outcomes[0], `round ${probes}`).toEqual(outcomes[1]);
				expect(
					(outcomes[0] as { data?: { decision?: string } }).data?.decision,
				).toBe(probes === 1 ? "counter" : "escalate");
			}
		} finally {
			await h.deps.close();
		}
	});
});
