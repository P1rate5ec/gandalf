// C9, short tool responses. A public tool's result goes back to the model as a tool_result
// (`toolMessage`) and stays in the context for every later turn of the call; a commit's result
// reaches the model inside the outcome event (`commitEvent`). Long or noisy results cost latency
// and tokens. Budgets come from measuring these exact calls on 2026-11-30 (in-memory PGlite,
// no keys, no network):
//
// - A lean result's budget is its measured size rounded up to ten, so it passes today (a guard).
// - A wasteful result's budget is its measured size less the waste, rounded up to ten, so it fails
//   today. Waste is an internal id the model never uses, a time in a second format, an echo of
//   the model's own arguments, a null or empty field, or prose that repeats the tool description.
// - Kept on purpose: everything the model needs to act or to say again (slot `starts_at` and
//   `label`, names, prices in cents and as spoken, `confirmation_id`, which the simulator's
//   `$last_confirmation_id` reads from the serialised result), and `answer` and `label` next to
//   the spoken words, because `spoken_to_caller_by_system` is cut to the words heard on an
//   interruption. find_appointment_slots and get_product_quote stay above 400 for that reason.
// - R-C9 (fix round 1): no budget weakens an older security, negotiation or service test. Fields
//   those tests read are required here (evaluate_offer decision, get_my_appointments starts_at,
//   book commit appointment_id, create_lead lead_id, the cancel proposal's move-instead
//   guidance), and those five budgets are re-set with the field kept, less only the other waste.

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { negotiationPolicies, products } from "../../../src/db/schema.js";
import { commitEvent } from "../../../src/receptionist/confirmation_flow.js";
import { EVENTS } from "../../../src/receptionist/lines.js";
import { toolMessage } from "../../../src/receptionist/model_tool_call.js";
import type { ToolResult } from "../../../src/tools/registry.js";
import { SCHEDULING_CONFIG } from "../../integration/services/support.js";
import { CallHarness } from "../../integration/tools/harness.js";

const SLOT = "2030-01-08T15:00:00.000Z";
const NEW_SLOT = "2030-01-09T16:00:00.000Z";
const WRONG_VISIT = "12345678";

const CONFIG = {
	...SCHEDULING_CONFIG,
	topics: { hours: { answer: "Weekdays 8 to 5." } },
	messaging: { enabled: true },
	handoff: { transfer_target_e164: "+14165559999" },
	pricing: {
		fees: [
			{
				id: "delivery",
				label: "Delivery fee",
				amount_cents: 2500,
				applies_to: "order",
				currency: "CAD",
			},
		],
		tax: { mode: "added", rate_bps: 825 },
	},
};

const RULES = {
	version: 1,
	currency: "CAD",
	default_rule: { target_price_cents: 4600, minimum_price_cents: 4125 },
	required_terms: {
		deposit_bps: 2000,
		delivery_fee_cents: 3500,
		tax_note: "Taxes are extra.",
		warranty_text: "One year.",
		validity_days: 7,
	},
	escalation: { quantity_above: 50 },
	approval: "owner_required",
	max_counter_rounds: 2,
};

/** One measured result: the text the model sees, and the result it was built from. */
interface Seen {
	text: string;
	result: ToolResult;
	/** A commit's JSON inside the outcome event carries no spoken words by design. */
	commit: boolean;
}

const seen = new Map<string, Seen>();
const opened: CallHarness[] = [];

/** The JSON a commit puts inside its outcome event, cut out of the event line. */
function commitJson(tool: string, result: ToolResult): string {
	const line = commitEvent(tool, result);
	const event =
		result.status === "ok"
			? EVENTS.action_outcome
			: EVENTS.action_not_completed;
	const [before = "", after = ""] = event(tool, "\u0000").split("\u0000");
	return line.slice(before.length, line.length - after.length);
}

function measured(key: string): Seen {
	const found = seen.get(key);
	if (found === undefined) throw new Error(`not measured: ${key}`);
	return found;
}

function parsed(key: string): Record<string, unknown> {
	return JSON.parse(measured(key).text) as Record<string, unknown>;
}

function dataOf(key: string): Record<string, unknown> {
	return (parsed(key).data ?? {}) as Record<string, unknown>;
}

beforeAll(async () => {
	const h = await CallHarness.open({ config: CONFIG, from: "+14165550101" });
	opened.push(h);
	await h.deps.db.insert(products).values([
		{
			sku: "DEMO-BOARD",
			name: "Demo Deck Board",
			category: "decking",
			listPriceCents: 5000,
			currency: "CAD",
			quantityOnHand: 500,
		},
		{
			// A product with no category on file, as the catalog allows.
			sku: "DEMO-SCREW",
			name: "Demo Deck Screws",
			category: null,
			listPriceCents: 1200,
			currency: "CAD",
			quantityOnHand: 0,
		},
	]);
	await h.deps.db.insert(negotiationPolicies).values({
		version: 1,
		status: "active",
		approvedBy: "owner",
		approvedAt: h.deps.clock.now(),
		rules: RULES,
	});
	const run = async (
		on: CallHarness,
		key: string,
		name: string,
		args: unknown,
	): Promise<ToolResult> => {
		const result = await on.tool(name, args);
		seen.set(key, { text: toolMessage(result), result, commit: false });
		return result;
	};
	const proposeAndCommit = async (name: string, args: unknown) => {
		const proposed = await run(h, `${name}.propose`, name, args);
		await h.callerSays("yes, that's right");
		const committed = await h.confirm(proposed.data?.confirmation_id);
		seen.set(`${name}.commit`, {
			text: commitJson(name, committed),
			result: committed,
			commit: true,
		});
	};

	await run(h, "get_business_info.ok", "get_business_info", {
		topic: "hours",
	});
	await run(h, "get_business_info.no", "get_business_info", {
		topic: "warranty",
	});
	await run(h, "book_appointment.no", "book_appointment", {
		starts_at: SLOT,
		purpose: "deck estimate",
	});
	await run(h, "cancel_appointment.no", "cancel_appointment", {});
	await run(h, "create_lead.ok", "create_lead", {
		kind: "construction",
		job_type: "deck",
		location_text: "Oakville",
	});
	await run(h, "create_lead.no", "create_lead", { kind: "nope" });
	await run(h, "save_caller_details.no", "save_caller_details", {
		full_name: "Ana Lima",
		email: "not an email",
	});
	await proposeAndCommit("save_caller_details", {
		full_name: "Ana Lima",
		phone: "+1 416 555 0101",
	});
	await run(h, "find_appointment_slots.ok", "find_appointment_slots", {});
	await run(h, "find_appointment_slots.no", "find_appointment_slots", {
		from_date: "2030-01-10",
		to_date: "2030-01-08",
	});
	await run(h, "book_appointment.not_bookable", "book_appointment", {
		starts_at: "2030-01-08T08:00:00.000Z",
		purpose: "deck estimate",
	});
	await proposeAndCommit("book_appointment", {
		starts_at: SLOT,
		purpose: "deck estimate",
	});
	await run(h, "get_my_appointments.ok", "get_my_appointments", {});
	await run(h, "get_my_appointments.no", "get_my_appointments", {
		visit_number: WRONG_VISIT,
	});
	await run(h, "reschedule_appointment.no", "reschedule_appointment", {
		new_starts_at: NEW_SLOT,
		visit_number: WRONG_VISIT,
	});
	await proposeAndCommit("reschedule_appointment", { new_starts_at: NEW_SLOT });
	await proposeAndCommit("cancel_appointment", {});
	await run(h, "search_products.ok", "search_products", { query: "deck" });
	await run(h, "search_products.no", "search_products", { query: "zzz" });
	await run(h, "get_product_quote.ok", "get_product_quote", {
		sku: "DEMO-BOARD",
		quantity: 10,
	});
	await run(h, "get_product_quote.no", "get_product_quote", {
		sku: "NOPE",
		quantity: 10,
	});
	await proposeAndCommit("request_product_hold", {
		sku: "DEMO-BOARD",
		quantity: 10,
	});
	await run(h, "request_product_hold.no", "request_product_hold", {
		sku: "NOPE",
		quantity: 10,
	});
	// F-7 S-1 (D-145): evaluate_offer evaluates only a figure the caller said.
	await h.callerSays("Ten boards for $30 each?");
	await run(h, "evaluate_offer.ok", "evaluate_offer", {
		sku: "DEMO-BOARD",
		quantity: 10,
		offered_unit_price: "30",
	});
	await run(h, "evaluate_offer.no", "evaluate_offer", {
		sku: "DEMO-BOARD",
		quantity: 10,
		offered_unit_price: "abc",
	});
	await run(h, "request_callback.ok", "request_callback", { reason: "roof" });
	await run(h, "record_request.ok", "record_request", {
		kind: "supplier",
		urgency: "normal",
		reference: "PO 1234",
		summary: "Lumber delivery is late by a day.",
	});
	await run(h, "record_request.no", "record_request", {
		kind: "supplier",
		reference: "none",
		summary: "late",
	});
	await run(
		h,
		"request_confirmation_message.ok",
		"request_confirmation_message",
		{
			channel: "sms",
		},
	);
	await run(
		h,
		"request_confirmation_message.no",
		"request_confirmation_message",
		{
			channel: "email",
		},
	);
	await run(h, "transfer_to_human.ok", "transfer_to_human", {
		reason: "caller_request",
	});
	await run(h, "report_urgent_situation.ok", "report_urgent_situation", {
		summary: "smells gas",
	});
	await run(h, "report_urgent_situation.no", "report_urgent_situation", {
		summary: "",
	});
	await run(h, "end_call.ok", "end_call", { reason: "conversation_complete" });
	await run(h, "end_call.no", "end_call", { reason: "bored" });

	// A bare business on a call with no caller ID.
	const bare = await CallHarness.open({ config: {}, from: null });
	opened.push(bare);
	await run(bare, "request_callback.no_number", "request_callback", {
		reason: "roof",
	});
	await run(bare, "transfer_to_human.no", "transfer_to_human", {
		reason: "caller_request",
	});
	await run(
		bare,
		"request_confirmation_message.disabled",
		"request_confirmation_message",
		{ channel: "sms" },
	);
	await run(
		bare,
		"find_appointment_slots.unavailable",
		"find_appointment_slots",
		{},
	);
}, 120_000);

afterAll(async () => {
	for (const h of opened) await h.deps.close();
});

/** The typical success of each public tool, with its budget in characters. */
const BUDGETS: readonly { key: string; budget: number; waste: string }[] = [
	{
		key: "get_business_info.ok",
		budget: 100,
		waste: "data.topic echoes the argument (116 today)",
	},
	{ key: "save_caller_details.propose", budget: 220, waste: "lean (217)" },
	{ key: "save_caller_details.commit", budget: 70, waste: "lean (66)" },
	{
		key: "create_lead.ok",
		budget: 240,
		waste: "lean: lead_id is required, R-C9 (232 at HEAD)",
	},
	{
		key: "find_appointment_slots.ok",
		budget: 610,
		waste: "lean: starts_at to book, label to speak (601)",
	},
	{ key: "book_appointment.propose", budget: 210, waste: "lean (207)" },
	{
		key: "book_appointment.commit",
		budget: 130,
		waste:
			"data.starts_at beside label; appointment_id is required, R-C9 (162 at HEAD)",
	},
	{
		key: "get_my_appointments.ok",
		budget: 190,
		waste: "lean: starts_at is required, R-C9 (185 at HEAD)",
	},
	{ key: "reschedule_appointment.propose", budget: 250, waste: "lean (245)" },
	{
		key: "reschedule_appointment.commit",
		budget: 70,
		waste: "data.starts_at beside label (108 today)",
	},
	{
		key: "cancel_appointment.propose",
		budget: 320,
		waste: "lean: the move-instead guidance is required, R-C9 (317 at HEAD)",
	},
	{ key: "cancel_appointment.commit", budget: 20, waste: "lean (15)" },
	{
		key: "search_products.ok",
		budget: 250,
		waste: "category: null on a product with none (257 today)",
	},
	{
		key: "get_product_quote.ok",
		budget: 520,
		waste: "data.sku echoes the argument, fees[].id is internal (555 today)",
	},
	{ key: "request_product_hold.propose", budget: 200, waste: "lean (198)" },
	{ key: "request_product_hold.commit", budget: 40, waste: "lean (39)" },
	{
		key: "evaluate_offer.ok",
		budget: 400,
		waste: "allowed_percent_bps: []; decision is required, R-C9 (417 at HEAD)",
	},
	{ key: "request_callback.ok", budget: 120, waste: "lean (112)" },
	{
		key: "record_request.ok",
		budget: 220,
		waste: "data.guidance, two sentences repeating the description (288 today)",
	},
	{ key: "request_confirmation_message.ok", budget: 150, waste: "lean (143)" },
	{ key: "transfer_to_human.ok", budget: 110, waste: "lean (103)" },
	{
		key: "report_urgent_situation.ok",
		budget: 300,
		waste: "lean: the safety script the caller heard (297)",
	},
	{ key: "end_call.ok", budget: 90, waste: "lean (86)" },
];

/** Results that refuse, or that could not do what was asked; each must be a code and one sentence. */
const REFUSALS: readonly string[] = [
	"get_business_info.no",
	"save_caller_details.no",
	"create_lead.no",
	"find_appointment_slots.no",
	"find_appointment_slots.unavailable",
	"book_appointment.no",
	"book_appointment.not_bookable",
	"get_my_appointments.no",
	"reschedule_appointment.no",
	"cancel_appointment.no",
	"search_products.no",
	"get_product_quote.no",
	"request_product_hold.no",
	"evaluate_offer.no",
	// Status ok, but no call back can be promised: the model is told what to do instead.
	"request_callback.no_number",
	"record_request.no",
	"request_confirmation_message.no",
	"request_confirmation_message.disabled",
	"transfer_to_human.no",
	"report_urgent_situation.no",
	"end_call.no",
];

const TOOLS: readonly string[] = [
	"get_business_info",
	"save_caller_details",
	"create_lead",
	"find_appointment_slots",
	"book_appointment",
	"get_my_appointments",
	"reschedule_appointment",
	"cancel_appointment",
	"search_products",
	"get_product_quote",
	"request_product_hold",
	"evaluate_offer",
	"request_callback",
	"record_request",
	"request_confirmation_message",
	"transfer_to_human",
	"report_urgent_situation",
	"end_call",
];

/** Paths of every null, undefined or empty-string value in a parsed result. */
function emptyFields(value: unknown, path = "$"): string[] {
	if (value === null || value === undefined || value === "") return [path];
	if (Array.isArray(value))
		return value.flatMap((item, i) => emptyFields(item, `${path}[${i}]`));
	if (typeof value === "object")
		return Object.entries(value).flatMap(([k, v]) =>
			emptyFields(v, `${path}.${k}`),
		);
	return [];
}

/**
 * The sentences of prose the model is given, outside the words the caller already heard. A
 * string is prose when it ends in a full stop, question or exclamation mark (a slot label or an
 * id does not).
 */
function proseSentences(value: unknown, key = ""): string[] {
	if (key === "spoken_to_caller_by_system") return [];
	if (typeof value === "string") {
		const text = value.trim();
		if (!/[.!?]$/.test(text)) return [];
		return text.split(/(?<=[.!?])\s+/).filter((s) => s !== "");
	}
	if (Array.isArray(value))
		return value.flatMap((item) => proseSentences(item));
	if (value !== null && typeof value === "object")
		return Object.entries(value).flatMap(([k, v]) => proseSentences(v, k));
	return [];
}

test("all 18 public tools are measured, with a success and a refusal each", () => {
	for (const tool of TOOLS) {
		expect(
			BUDGETS.some((b) => b.key.startsWith(`${tool}.`)),
			tool,
		).toBe(true);
		expect(
			REFUSALS.some((k) => k.startsWith(`${tool}.`)),
			tool,
		).toBe(true);
	}
	for (const key of [...BUDGETS.map((b) => b.key), ...REFUSALS])
		expect(seen.has(key), key).toBe(true);
});

describe("a typical success fits its budget", () => {
	test.each(BUDGETS)(
		"$key within $budget chars ($waste)",
		({ key, budget }) => {
			const { text } = measured(key);
			expect(text.length, text).toBeLessThanOrEqual(budget);
		},
	);
});

describe("no result carries a null or empty-string field", () => {
	test.each(TOOLS)("%s", (tool) => {
		for (const [key, { text }] of seen) {
			if (!key.startsWith(`${tool}.`)) continue;
			expect(emptyFields(JSON.parse(text)), `${key}: ${text}`).toEqual([]);
		}
	});
});

describe("a refusal is one short code and at most one sentence", () => {
	test.each(REFUSALS)("%s", (key) => {
		const result = parsed(key);
		expect(result.code, key).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
		const sentences = proseSentences(result);
		expect(sentences.length, sentences.join(" | ")).toBeLessThanOrEqual(1);
		for (const sentence of sentences)
			expect(sentence.length, sentence).toBeLessThanOrEqual(160);
	});
});

describe("results stay valid JSON and keep what the prompt and later tools use", () => {
	test("every result is a JSON object with a status; spoken words are reported as heard", () => {
		for (const [key, { text, result, commit }] of seen) {
			const json = JSON.parse(text) as Record<string, unknown>;
			expect(typeof json.status, key).toBe("string");
			// FACTS_RULE: the model is told what the system already said, so it does not repeat it.
			if (!commit && result.speak !== undefined)
				expect(json.spoken_to_caller_by_system, key).toBe(result.speak);
		}
	});

	test("a proposal keeps its read-back and its confirmation_id", () => {
		for (const tool of [
			"save_caller_details",
			"book_appointment",
			"reschedule_appointment",
			"cancel_appointment",
			"request_product_hold",
		]) {
			const json = parsed(`${tool}.propose`);
			expect(json.status, tool).toBe("needs_confirmation");
			expect(json.spoken_to_caller_by_system, tool).toMatch(/Is that right\?$/);
			expect(typeof dataOf(`${tool}.propose`).confirmation_id, tool).toBe(
				"string",
			);
		}
	});

	test("find_appointment_slots keeps starts_at for book_appointment and a label to speak", () => {
		const slots = dataOf("find_appointment_slots.ok").slots as {
			starts_at?: unknown;
			label?: unknown;
		}[];
		expect(slots.length).toBeGreaterThan(0);
		for (const slot of slots) {
			expect(slot.starts_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
			expect(typeof slot.label).toBe("string");
		}
		const alternatives = dataOf("book_appointment.not_bookable")
			.alternatives as { starts_at?: unknown; label?: unknown }[];
		expect(alternatives.length).toBeGreaterThan(0);
		for (const slot of alternatives) {
			expect(slot.starts_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
			expect(typeof slot.label).toBe("string");
		}
	});

	test("the confirmed slot time stays with a booking, a move and a look-up", () => {
		for (const key of [
			"book_appointment.commit",
			"reschedule_appointment.commit",
			"get_my_appointments.ok",
		])
			expect(dataOf(key).label, key).toMatch(/ at \d{1,2}:\d{2} (AM|PM)$/);
	});

	test("create_lead keeps missing and whether contact details are confirmed", () => {
		const data = dataOf("create_lead.ok");
		expect(Array.isArray(data.missing)).toBe(true);
		expect(typeof data.contact_details_confirmed).toBe("boolean");
	});

	test("get_business_info keeps the answer, and the known topics when unknown", () => {
		expect(dataOf("get_business_info.ok").answer).toBe("Weekdays 8 to 5.");
		expect(dataOf("get_business_info.no").known_topics).toEqual(["hours"]);
	});

	test("search_products keeps sku, name, category on file, and availability", () => {
		const found = dataOf("search_products.ok").products as Record<
			string,
			unknown
		>[];
		expect(found.map((p) => p.sku)).toEqual(["DEMO-BOARD", "DEMO-SCREW"]);
		for (const product of found) {
			expect(typeof product.name).toBe("string");
			expect(typeof product.availability).toBe("string");
		}
		expect(found[0]?.category).toBe("decking");
	});

	test("get_product_quote keeps the name, the quantity, every amount and the currency", () => {
		const data = dataOf("get_product_quote.ok");
		expect(data).toMatchObject({
			name: "Demo Deck Board",
			quantity: 10,
			unit_price_cents: 5000,
			subtotal_cents: 50000,
			total_cents: 56831,
			currency: "CAD",
			availability: "in_stock",
			fees: [{ label: "Delivery fee", amount_cents: 2500 }],
			tax: { rate_bps: 825, amount_cents: 4331 },
		});
	});

	// D-145 (2026-11-30, test-day F-7): RULES is owner_required, so the offer of 30 gets no
	// counter price. Was code "counter" with unit_price_cents 4800, total_cents 48000, the two
	// spoken amounts, allowed_amounts_cents [4800, 48000] and requires_owner_approval false; now
	// "owner_decides" with no amount in data (the caller's offer is only in the spoken words).
	test("evaluate_offer keeps the decision code, the quantity and the amounts it may speak", () => {
		expect(parsed("evaluate_offer.ok").code).toBe("owner_decides");
		const data = dataOf("evaluate_offer.ok");
		expect(data).toEqual({
			decision: "escalate",
			quantity: 10,
			currency: "CAD",
			allowed_amounts_cents: [],
			requires_owner_approval: true,
		});
	});

	test("record_request keeps whether the caller can be reached", () => {
		expect(dataOf("record_request.ok").contact_confirmed).toBe(true);
	});

	// R-C9: fields older security, negotiation and service tests read; no budget may remove them.
	// D-145: was "counter"; under owner_required a below-target offer is an owner decision.
	test("evaluate_offer keeps data.decision (R-C9)", () => {
		expect(dataOf("evaluate_offer.ok").decision).toBe("escalate");
	});

	test("get_my_appointments keeps data.starts_at beside the label (R-C9)", () => {
		expect(dataOf("get_my_appointments.ok").starts_at).toBe(
			"2030-01-08T15:00:00.000Z",
		);
	});

	test("a booking's commit keeps data.appointment_id (R-C9)", () => {
		expect(dataOf("book_appointment.commit").appointment_id).toMatch(
			/^[0-9a-f-]{36}$/,
		);
	});

	test("create_lead keeps data.lead_id (R-C9)", () => {
		expect(dataOf("create_lead.ok").lead_id).toMatch(/^[0-9a-f-]{36}$/);
	});

	test("the cancel proposal keeps one short sentence offering to move the visit instead (R-C9)", () => {
		const guidance = dataOf("cancel_appointment.propose").guidance;
		expect(typeof guidance).toBe("string");
		const sentences = proseSentences(guidance);
		expect(sentences, String(guidance)).toHaveLength(1);
		expect(String(guidance).length).toBeLessThanOrEqual(100);
		expect(String(guidance)).toMatch(/\bmove\b/i);
	});
});
