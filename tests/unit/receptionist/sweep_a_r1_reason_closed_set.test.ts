// Sweep A, fix round 1, ruling G3 (review finding SAR-3, Low). SA-2 put the unusable response's
// reason (and a refusal's category) in the `llm_fallback_entered` audit row, but the words are a
// closed set only by TypeScript: `unusableOf` (src/receptionist/dialogue_loop.ts) copies
// `error.reason` and `error.refusal_category` as given, and `fallbackAuditData`
// (src/receptionist/fallback_flow.ts) writes them. A port other than the real adapter can put
// any text there. Ruling: a reason outside the `UnusableReason` words gives exactly
// `{ error_kind: "invalid_response", error_class: "LlmUnusableResponse" }` (no `unusable_reason`
// field) and none of that text in any audit row; a `stop_refusal` whose category is outside the
// `RefusalCategory` words gives `unusable_reason: "stop_refusal"` and `refusal_category: null`.
// Every word inside the sets is written as today: the lane's SA-2 proofs
// (sweep_a_sa2_fallback_reason_audit.test.ts) pin that; the lists below agree with them.
//
// Coordinator's second ruling (2026-11-17): the same holds for the structured log line
// `llm_fallback_entered` (the check sits where the loop builds the outcome), and retries and the
// fallback decision do not change: an outside reason makes as many model requests as a reason
// inside the set (pins), and the words inside the sets reach the log line as today (controls).
//
// The port (src/adapters/llm/port.ts) has these sets only as TypeScript types today, so they are
// listed here with compile-time checks that fail when the port adds or drops a word. The fix
// needs a run-time list of each (the implementer provides it).
import { afterEach, describe, expect, test } from "vitest";
import {
	LlmUnusableResponse,
	type RefusalCategory,
	type UnusableReason,
} from "../../../src/adapters/llm/port.js";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { CARRIED } from "../../support/sweep_a_hostile_names.js";
import {
	auditOf,
	collect,
	type Harness,
	openSession,
	said,
} from "./support.js";

/** Every reason the port names (the same list as the SA-2 proofs). */
const REASON_WORDS = [
	"stop_max_tokens",
	"stop_refusal",
	"stop_pause_turn",
	"stop_sequence",
	"stop_context_window",
	"stop_unknown",
	"stop_missing",
	"tool_name_not_string",
	"tool_id_not_string",
	"tool_input_not_object",
	"tool_input_unparseable",
	"tool_block_unterminated",
	"tool_block_unknown",
	"tool_block_repeated",
	"fallback_after_tool_call",
	"stream_incomplete",
	"request_shape",
	"empty_reply",
] as const satisfies readonly UnusableReason[];
type MissedReason = Exclude<UnusableReason, (typeof REASON_WORDS)[number]>;
const everyReasonListed: [MissedReason] extends [never] ? true : false = true;

/** Every category the port names but null (the same words as the SA-2 proofs). */
const CATEGORY_WORDS = [
	"cyber",
	"bio",
	"frontier_llm",
	"reasoning_extraction",
	"general_harms",
	"other",
] as const satisfies readonly RefusalCategory[];
type MissedCategory = Exclude<
	RefusalCategory,
	(typeof CATEGORY_WORDS)[number] | null
>;
const everyCategoryListed: [MissedCategory] extends [never] ? true : false =
	true;

/**
 * Reasons outside the set: caller-like text, near misses of real words, and the names of
 * properties every object has (a lookup in a plain object would take those as known).
 */
const OUTSIDE_REASONS: { label: string; value: unknown }[] = [
	{ label: "caller-like text", value: CARRIED },
	{ label: "the empty string", value: "" },
	{ label: "a real word in capitals", value: "STOP_MAX_TOKENS" },
	{ label: "a real word with a trailing space", value: "stop_max_tokens " },
	{ label: "constructor", value: "constructor" },
	{ label: "__proto__", value: "__proto__" },
	{ label: "toString", value: "toString" },
	{ label: "hasOwnProperty", value: "hasOwnProperty" },
	{ label: "a number", value: 42 },
];

/** Categories outside the set (null is inside it; undefined is held as null today). */
const OUTSIDE_CATEGORIES: { label: string; value: unknown }[] = [
	{ label: "caller-like text", value: CARRIED },
	{ label: "the empty string", value: "" },
	{ label: "a real word in capitals", value: "CYBER" },
	{ label: "constructor", value: "constructor" },
	{ label: "__proto__", value: "__proto__" },
	{ label: "toString", value: "toString" },
	{ label: "a number", value: 7 },
	{ label: "an object holding caller-like text", value: { note: CARRIED } },
];

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const throws = (error: unknown): ScriptedStep => ({
	respond: () => {
		throw error;
	},
});

async function fallbackRows(steps: ScriptedStep[]) {
	h = await openSession({ steps });
	await collect(h.session.greet());
	const events = await collect(
		h.session.handleInput({ kind: "speech", text: "I need a deck built." }),
	);
	const all = await auditOf(h.db);
	return {
		events,
		rows: all.filter((row) => row.action === "llm_fallback_entered"),
		all,
	};
}

describe("G3: the lists and the cases (guards)", () => {
	test("every UnusableReason and every RefusalCategory but null is listed once", () => {
		expect(everyReasonListed).toBe(true);
		expect(everyCategoryListed).toBe(true);
		expect(new Set(REASON_WORDS).size).toBe(REASON_WORDS.length);
		expect(new Set(CATEGORY_WORDS).size).toBe(CATEGORY_WORDS.length);
	});

	test("no outside case is a word of its set", () => {
		const reasons: readonly unknown[] = REASON_WORDS;
		const categories: readonly unknown[] = CATEGORY_WORDS;
		expect(OUTSIDE_REASONS.filter((c) => reasons.includes(c.value))).toEqual(
			[],
		);
		expect(
			OUTSIDE_CATEGORIES.filter(
				(c) => categories.includes(c.value) || c.value === null,
			),
		).toEqual([]);
	});
});

describe("G3: a reason outside the UnusableReason words is never written", () => {
	test.each(OUTSIDE_REASONS)(
		"reason $label: the row is exactly error_kind invalid_response and error_class LlmUnusableResponse",
		async ({ value }) => {
			const error = () => new LlmUnusableResponse(value as UnusableReason);
			// Two steps: an unknown reason is retried once today, like any reason not ruled out.
			const { events, rows } = await fallbackRows([
				throws(error()),
				throws(error()),
			]);
			// The path ran: the controlled fallback was entered once.
			expect(said(events)).toContain(LINES.llm_fallback_apology);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.data).toEqual({
				error_kind: "invalid_response",
				error_class: "LlmUnusableResponse",
			});
		},
	);

	test("reason caller-like text: the text is in no audit row of the call", async () => {
		const error = () => new LlmUnusableResponse(CARRIED as UnusableReason);
		const { rows, all } = await fallbackRows([
			throws(error()),
			throws(error()),
		]);
		expect(rows).toHaveLength(1);
		expect(JSON.stringify(all)).not.toContain(CARRIED);
	});
});

describe("G3: a refusal's category outside the RefusalCategory words is written as null", () => {
	test.each(OUTSIDE_CATEGORIES)(
		"category $label: the row has unusable_reason stop_refusal and refusal_category null",
		async ({ value }) => {
			const { events, rows, all } = await fallbackRows([
				throws(
					new LlmUnusableResponse("stop_refusal", value as RefusalCategory),
				),
				// A refusal is not retried today; this step is never used.
				{ events: say("Never asked again.") },
			]);
			expect(said(events)).toContain(LINES.llm_fallback_apology);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.data).toEqual({
				error_kind: "invalid_response",
				error_class: "LlmUnusableResponse",
				unusable_reason: "stop_refusal",
				refusal_category: null,
			});
			expect(JSON.stringify(all)).not.toContain(CARRIED);
		},
	);
});

/** One structured log line as the session wrote it (as model_edge_loop.test.ts captures it). */
interface Logged {
	fields: Record<string, unknown>;
	message: string;
}

/** Runs one caller turn with a capturing logger; returns the fallback log line and the requests. */
async function fallbackLog(steps: ScriptedStep[]) {
	const logged: Logged[] = [];
	h = await openSession({
		steps,
		logger: { warn: (fields, message) => logged.push({ fields, message }) },
	});
	await collect(h.session.greet());
	const events = await collect(
		h.session.handleInput({ kind: "speech", text: "I need a deck built." }),
	);
	const lines = logged.filter((l) => l.fields.event === "llm_fallback_entered");
	return {
		events,
		lines,
		fields: lines[0]?.fields ?? {},
		requests: h.scripted.requests.length,
	};
}

/** Two failing steps with an unusable response of this reason (an outside one is retried). */
const twice = (reason: unknown): ScriptedStep[] => [
	throws(new LlmUnusableResponse(reason as UnusableReason)),
	throws(new LlmUnusableResponse(reason as UnusableReason)),
];

/** A refusal with this category, then a step that is never used (a refusal is not retried). */
const refusal = (category: unknown): ScriptedStep[] => [
	throws(new LlmUnusableResponse("stop_refusal", category as RefusalCategory)),
	{ events: say("Never asked again.") },
];

/** Whether any field of the log line holds `value` (or, for text, contains it). */
function logHolds(fields: Record<string, unknown>, value: unknown): boolean {
	if (Object.values(fields).some((v) => Object.is(v, value))) return true;
	return (
		typeof value === "string" &&
		value !== "" &&
		Object.values(fields).some(
			(v) => typeof v === "string" && v.includes(value),
		)
	);
}

describe("G3: the llm_fallback_entered log line never carries a reason outside the set", () => {
	test.each(OUTSIDE_REASONS)(
		"reason $label: the log line has no unusable_reason field and none of that value in any field",
		async ({ value }) => {
			const { events, lines, fields } = await fallbackLog(twice(value));
			expect(said(events)).toContain(LINES.llm_fallback_apology);
			expect(lines).toHaveLength(1);
			expect(Object.hasOwn(fields, "unusable_reason")).toBe(false);
			expect(logHolds(fields, value)).toBe(false);
			expect(JSON.stringify(fields)).not.toContain(CARRIED);
		},
	);

	test.each(OUTSIDE_CATEGORIES)(
		"refusal with category $label: the log line has unusable_reason stop_refusal and refusal_category null",
		async ({ value }) => {
			const { lines, fields } = await fallbackLog(refusal(value));
			expect(lines).toHaveLength(1);
			expect(fields).toMatchObject({
				error_kind: "invalid_response",
				error_class: "LlmUnusableResponse",
				unusable_reason: "stop_refusal",
				refusal_category: null,
			});
			expect(JSON.stringify(fields)).not.toContain(CARRIED);
		},
	);
});

describe("G3 controls: words inside the sets reach the log line as today", () => {
	test.each(["stream_incomplete", "tool_name_not_string", "stop_max_tokens"])(
		"PIN control reason %s: the log line carries that unusable_reason and no refusal_category",
		async (reason) => {
			const { fields } = await fallbackLog(twice(reason));
			expect(fields).toMatchObject({
				error_kind: "invalid_response",
				error_class: "LlmUnusableResponse",
				unusable_reason: reason,
			});
			expect(Object.hasOwn(fields, "refusal_category")).toBe(false);
		},
	);

	test.each([...CATEGORY_WORDS, null])(
		"PIN control refusal with category %s: the log line carries unusable_reason stop_refusal and that category",
		async (category) => {
			const { fields } = await fallbackLog(refusal(category));
			expect(fields).toMatchObject({
				unusable_reason: "stop_refusal",
				refusal_category: category,
			});
		},
	);
});

describe("G3 pins: an outside value changes neither the retries nor the fallback decision", () => {
	test("PIN a reason outside the set makes as many model requests as one inside it (retried once), then the fallback", async () => {
		const inside = await fallbackLog(twice("stream_incomplete"));
		await h?.close();
		h = undefined;
		const outside = await fallbackLog(twice(CARRIED));
		expect(inside.requests).toBe(2);
		expect(outside.requests).toBe(inside.requests);
		expect(said(outside.events)).toContain(LINES.llm_fallback_apology);
		expect(outside.lines).toHaveLength(1);
	});

	test("PIN a refusal with a category outside the set makes as many model requests as one inside it (not retried), then the fallback", async () => {
		const inside = await fallbackLog(refusal("cyber"));
		await h?.close();
		h = undefined;
		const outside = await fallbackLog(refusal(CARRIED));
		expect(inside.requests).toBe(1);
		expect(outside.requests).toBe(inside.requests);
		expect(said(outside.events)).toContain(LINES.llm_fallback_apology);
		expect(outside.lines).toHaveLength(1);
	});
});
