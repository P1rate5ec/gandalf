// Sweep A, fix round 1: pins for two mutations the security review found surviving
// (stages/07_review/output/2026-11-17-sweep-a-review.md, M10 and M11). Each passes today and is
// shown red under its mutation (the record has the red lines).
//
// M10: the `tool_call_refused` row that `refuseCall` (src/receptionist/model_tool_call.ts)
// writes for a call whose name was not a string (one proposal per turn) is asserted whole:
// `{ attempted_name_length: 0, name_type, code }`, no `tool_name`.
//
// M11 (the implementer's decision (c)): a timeout whose underlying error is an
// `LlmUnusableResponse` writes exactly `{ error_kind: "timeout", error_class }` in the
// `llm_fallback_entered` row, with no reason. The loop has no separate abort path for it:
// `classify` (src/receptionist/dialogue_loop.ts) maps only an `LlmError` of kind `aborted` to a
// timeout, and an `LlmUnusableResponse` is always kind `invalid_response`; the only abort is the
// loop's own timer, which is this timeout.
import { afterEach, describe, expect, test } from "vitest";
import {
	type LlmClient,
	type LlmEvent,
	LlmUnusableResponse,
	type RefusalCategory,
	type UnusableReason,
} from "../../../src/adapters/llm/port.js";
import type { ScriptedStep } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { createCallSession } from "../../../src/receptionist/call_session.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import { hostileCases } from "../../support/sweep_a_hostile_names.js";
import { audits, CA, DETAILS } from "./one_pending_support.js";
import {
	auditOf,
	collect,
	type Harness,
	loadLexicon,
	MemorySpool,
	openSession,
	said,
} from "./support.js";
import { speak } from "./sweep_a_r1_support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

describe("M10: the refuseCall row of a call whose name was not a string, asserted whole", () => {
	const CASES = hostileCases([
		"an object whose conversions all throw",
		"a Proxy whose every trap throws",
		"a Proxy of a function whose every trap throws",
		"a symbol carrying caller text",
		"a number",
	]);

	const steps = (name: unknown): ScriptedStep[] => [
		{
			events: [
				{
					type: "tool_call",
					id: "toolu_save",
					name: "save_caller_details",
					arguments: DETAILS,
				},
				{
					type: "tool_call",
					id: "toolu_hostile",
					name: name as string,
					arguments: {},
				},
			],
		},
	];

	test.each(CASES)(
		"PIN $label: one tool_call_refused row, exactly { attempted_name_length: 0, name_type, code: one_proposal_per_turn }",
		async ({ make, name_type }) => {
			h = await openSession({ config: CA, steps: steps(make()) });
			await collect(h.session.greet());
			expect(await speak(h, "I'm Ana Lima, 416 555 0101.")).toMatchObject({
				threw: false,
			});
			expect((await audits(h, "tool_call_refused")).map((r) => r.data)).toEqual(
				[
					{
						attempted_name_length: 0,
						name_type,
						code: "one_proposal_per_turn",
					},
				],
			);
		},
	);
});

/** Resolves when the loop's own timer aborts the request (never on a clock of the test's). */
function aborted(signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) resolve();
		else signal.addEventListener("abort", () => resolve(), { once: true });
	});
}

/**
 * A port whose every stream waits for the loop's timeout to abort it, then fails with `error`
 * (the timeout's underlying error is an unusable response).
 */
function unusableAfterTimeout(error: () => LlmUnusableResponse): LlmClient {
	return {
		stream: (_request, signal): AsyncIterable<LlmEvent> => ({
			[Symbol.asyncIterator]: () => ({
				next: async () => {
					await aborted(signal);
					throw error();
				},
			}),
		}),
	};
}

describe("M11: a timeout whose error is an unusable response keeps the kind and class only", () => {
	const CASES: {
		reason: UnusableReason;
		category?: RefusalCategory;
	}[] = [
		{ reason: "stream_incomplete" },
		{ reason: "stop_max_tokens" },
		{ reason: "stop_refusal", category: "cyber" },
	];

	test.each(CASES)(
		"PIN timeout with an LlmUnusableResponse ($reason): the row is exactly error_kind timeout and error_class LlmUnusableResponse",
		async ({ reason, category }) => {
			h = await openSession({});
			const session = createCallSession(
				{
					services: h.services,
					llm: unusableAfterTimeout(
						() => new LlmUnusableResponse(reason, category),
					),
					registry: createPublicToolRegistry(),
					lexicon: loadLexicon(),
					spool: new MemorySpool(),
					monotonic_ms: () => 0,
					// The loop's timer fires at once; the port waits for its abort (no test clock).
					llm_timeout_ms: 1,
					reply_judge: new ScriptedReplyJudge([]),
					reply_judge_timeout_ms: 1_500,
				},
				{
					provider: "sim",
					provider_call_id: "m11-timeout",
					from_e164: null,
					to_e164: null,
					is_simulated: true,
				},
			);
			await collect(session.greet());
			const events = await collect(
				session.handleInput({ kind: "speech", text: "I need a deck built." }),
			);
			// The path ran: the controlled fallback was entered once, on a timeout.
			expect(said(events)).toContain(LINES.llm_fallback_apology);
			const rows = (await auditOf(h.db)).filter(
				(row) => row.action === "llm_fallback_entered",
			);
			expect(rows.map((r) => r.data)).toEqual([
				{ error_kind: "timeout", error_class: "LlmUnusableResponse" },
			]);
		},
	);
});
