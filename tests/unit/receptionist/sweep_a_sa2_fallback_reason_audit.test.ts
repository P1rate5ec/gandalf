// Sweep A, item SA-2 (coordinator ruling 2026-11-17). When the dialogue loop gives up on the
// model and enters the controlled fallback, the `llm_fallback_entered` AUDIT row carries the
// reason the loop holds: `unusable_reason` and, for a refusal, `refusal_category` exactly as
// the loop's outcome has it (`null` when the provider gave none), and nothing from the model's
// text. What is true on 2026-11-17: the structured log line already carries both fields
// (model_edge_loop.test.ts proves it); the audit row carries only `error_kind` and
// `error_class`. Every reason the loop knows is covered by a table. An error that is not the
// adapter's (anything not an LlmError) keeps the loop's existing fail-closed classification
// (`invalid_response`, the error's class, no reason): those rows are pins, labelled so.
import { afterEach, describe, expect, test } from "vitest";
import {
	type LlmClient,
	LlmError,
	type LlmErrorKind,
	type LlmEvent,
	LlmUnusableResponse,
	type RefusalCategory,
	type UnusableReason,
} from "../../../src/adapters/llm/port.js";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { createCallSession } from "../../../src/receptionist/call_session.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import {
	auditOf,
	collect,
	type Harness,
	loadLexicon,
	MemorySpool,
	openSession,
	said,
} from "./support.js";

/** Every reason the adapter port names; the type check below fails if one is added or missed. */
const REASONS = [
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
type Missed = Exclude<UnusableReason, (typeof REASONS)[number]>;
const everyReasonListed: [Missed] extends [never] ? true : false = true;

/** Text the model "said" or put in an error; it must reach no audit row. */
const MODEL_TEXT = "Ana Lima wants the deck";
/** A sentence the model speaks before its response turns out unusable. */
const SPOKEN = "Sure, Ana Lima, a deck it is.";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** A model step that throws `error` from inside the stream, as an adapter does. */
const throws = (error: unknown): ScriptedStep => ({
	respond: () => {
		throw error;
	},
});

/** The step(s) that make the loop give up with `reason` on a caller's own words. */
function stepsFor(reason: UnusableReason): ScriptedStep[] {
	// MR-3: an empty clean reply is decided by the loop itself, not thrown by the adapter.
	if (reason === "empty_reply") return [{ events: [] }, { events: [] }];
	return [
		throws(new LlmUnusableResponse(reason)),
		throws(new LlmUnusableResponse(reason)),
	];
}

async function fallbackRows(steps: ScriptedStep[]) {
	h = await openSession({ steps });
	await collect(h.session.greet());
	const events = await collect(
		h.session.handleInput({ kind: "speech", text: "I need a deck built." }),
	);
	const rows = (await auditOf(h.db)).filter(
		(row) => row.action === "llm_fallback_entered",
	);
	return { events, rows, all: await auditOf(h.db) };
}

describe("SA-2: the reason table is complete", () => {
	test("every UnusableReason is listed once", () => {
		expect(everyReasonListed).toBe(true);
		expect(new Set(REASONS).size).toBe(REASONS.length);
	});
});

describe("SA-2: llm_fallback_entered's audit row carries the unusable reason", () => {
	test.each(REASONS.filter((r) => r !== "stop_refusal"))(
		"%s: the row is exactly error_kind, error_class and unusable_reason",
		async (reason) => {
			const { events, rows } = await fallbackRows(stepsFor(reason));
			// The path ran: the controlled fallback was entered once.
			expect(said(events)).toContain(LINES.llm_fallback_apology);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.data).toEqual({
				error_kind: "invalid_response",
				error_class: "LlmUnusableResponse",
				unusable_reason: reason,
			});
		},
	);
});

const CATEGORIES: {
	given: RefusalCategory | undefined;
	held: RefusalCategory;
}[] = [
	{ given: "cyber", held: "cyber" },
	{ given: "bio", held: "bio" },
	{ given: "frontier_llm", held: "frontier_llm" },
	{ given: "reasoning_extraction", held: "reasoning_extraction" },
	{ given: "general_harms", held: "general_harms" },
	{ given: "other", held: "other" },
	{ given: null, held: null },
	// The loop holds a missing category as null (dialogue_loop.ts unusableOf).
	{ given: undefined, held: null },
];

describe("SA-2: a refusal's row carries its category as the loop holds it", () => {
	test.each(CATEGORIES)(
		"refusal with category $given: the row has unusable_reason stop_refusal and refusal_category $held",
		async ({ given, held }) => {
			const { rows } = await fallbackRows([
				throws(new LlmUnusableResponse("stop_refusal", given)),
				{ events: say("Never asked again.") },
			]);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.data).toEqual({
				error_kind: "invalid_response",
				error_class: "LlmUnusableResponse",
				unusable_reason: "stop_refusal",
				refusal_category: held,
			});
		},
	);
});

describe("SA-2: nothing from the model's text reaches the audit", () => {
	test("an unusable response after a spoken sentence: the row is the reason only, never the words", async () => {
		h = await openSession({});
		const llm: LlmClient = {
			stream: async function* (): AsyncGenerator<LlmEvent> {
				yield { type: "text_delta", text: `${SPOKEN} More ` };
				throw new LlmUnusableResponse("stream_incomplete");
			},
		};
		const session = createCallSession(
			{
				services: h.services,
				llm,
				registry: createPublicToolRegistry(),
				lexicon: loadLexicon(),
				spool: new MemorySpool(),
				monotonic_ms: () => 0,
				llm_timeout_ms: 5_000,
				reply_judge: new ScriptedReplyJudge([]),
				reply_judge_timeout_ms: 1_500,
			},
			{
				provider: "sim",
				provider_call_id: "sa2-spoken",
				from_e164: null,
				to_e164: null,
				is_simulated: true,
			},
		);
		await collect(session.greet());
		const events = await collect(
			session.handleInput({ kind: "speech", text: "I need a deck built." }),
		);
		// The path ran: the sentence was released, then the fallback (no retry after speech).
		expect(said(events)[0]).toBe(SPOKEN);
		expect(said(events)).toContain(LINES.llm_fallback_apology);
		const all = await auditOf(h.db);
		const rows = all.filter((row) => row.action === "llm_fallback_entered");
		expect(rows).toHaveLength(1);
		expect(rows[0]?.data).toEqual({
			error_kind: "invalid_response",
			error_class: "LlmUnusableResponse",
			unusable_reason: "stream_incomplete",
		});
		expect(JSON.stringify(all)).not.toContain("Ana Lima");
		expect(JSON.stringify(all)).not.toContain("deck built");
	});
});

describe("SA-2 pins: errors that are not an unusable response keep their rows", () => {
	const KINDS: LlmErrorKind[] = ["timeout", "rate_limit", "unavailable"];

	test.each(KINDS)(
		"PIN %s: the row is exactly error_kind and error_class (no reason field)",
		async (kind) => {
			const { rows } = await fallbackRows([
				throws(new LlmError(kind, `${kind} failure`)),
				throws(new LlmError(kind, `${kind} failure`)),
			]);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.data).toEqual({
				error_kind: kind,
				error_class: "LlmError",
			});
		},
	);

	test("PIN an unexpected adapter error keeps the fail-closed invalid_response, its class only, never its message", async () => {
		const { rows, all } = await fallbackRows([
			throws(new TypeError(MODEL_TEXT)),
			throws(new TypeError(MODEL_TEXT)),
		]);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.data).toEqual({
			error_kind: "invalid_response",
			error_class: "TypeError",
		});
		expect(JSON.stringify(all)).not.toContain("Ana Lima");
	});
});
