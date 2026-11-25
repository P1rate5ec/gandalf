// The client's copy of the wire contract: every documented line is accepted, anything else is a
// typed contract error, and the copy is held to the brain's own types and lists.
import { describe, expect, test } from "vitest";
import { CALL_END_REASONS as DOMAIN_END_REASONS } from "../../../src/domain/shared/enums.js";
import type {
	CallerInput as BrainInput,
	CallSummary as BrainSummary,
	DroppedReportCode,
	OutputEvent,
} from "../../../src/receptionist/types.js";
import { BrainContractError } from "../../../src/voice_loop/errors.js";
import type { CallerInput } from "../../../src/voice_loop/transport.js";
import {
	CALL_END_REASONS,
	type CallSummary,
	callSummary,
	namedCode,
	parseBody,
	parseEvent,
	REPORT_REFUSAL_CODES,
	refusalKind,
	type TurnMetrics,
	type WireEvent,
} from "../../../src/voice_loop/wire.js";

const METRICS = {
	llm_ttft_ms: 0.25,
	first_sentence_ms: null,
	tool_ms: 0,
	llm_calls: 1,
	total_ms: 11.5,
};
const ID = "00000000-0000-4000-8000-000000000001";

const reasonOf = (value: unknown): string => {
	try {
		parseEvent(value);
	} catch (error) {
		expect(error).toBeInstanceOf(BrainContractError);
		return (error as BrainContractError).reason;
	}
	throw new Error("the line was accepted");
};

describe("parseEvent", () => {
	test("every documented line is accepted unchanged", () => {
		const lines: WireEvent[] = [
			{ type: "call", call_id: ID },
			{ type: "call", call_id: ID, resumed: true },
			{ type: "say", turn_id: "turn-1", text: "Thanks for calling." },
			{ type: "say", turn_id: "turn-1", text: "" },
			{ type: "action", action: { kind: "hangup" } },
			{ type: "action", action: { kind: "voicemail" } },
			{
				type: "action",
				action: { kind: "transfer", target_e164: "+14165550100" },
			},
			{
				type: "action",
				action: { kind: "collect_dtmf", terminator: "#", max_digits: 19 },
			},
			{
				type: "turn_end",
				turn_id: "turn-1",
				expect: "digits",
				metrics: METRICS,
			},
			{ type: "spoken_report_refused", code: "not_a_prefix" },
			{ type: "error", code: "internal_error" },
		];
		for (const line of lines) expect(parseEvent(line)).toEqual(line);
	});

	test("an error line's code is kept only when the contract lists it; anything else becomes unknown_code", () => {
		expect(parseEvent({ type: "error", code: "internal_error" })).toEqual({
			type: "error",
			code: "internal_error",
		});
		for (const code of ["s3ntineltokenabcdef0123456789", "boom", "a b"])
			expect(parseEvent({ type: "error", code })).toEqual({
				type: "error",
				code: "unknown_code",
			});
		expect(reasonOf({ type: "error", code: "" })).toBe("invalid_event");
		expect(reasonOf({ type: "error", code: 5 })).toBe("invalid_event");
	});

	test("an unknown type is unknown_event", () => {
		expect(reasonOf({ type: "whisper", text: "x" })).toBe("unknown_event");
		expect(reasonOf({ text: "no type" })).toBe("unknown_event");
		expect(reasonOf({ type: 7 })).toBe("unknown_event");
		for (const value of [null, "say", 3, [], true])
			expect(reasonOf(value)).toBe("unknown_event");
	});

	test("a known type with a wrong, missing or extra field is invalid_event", () => {
		for (const value of [
			{ type: "say", turn_id: "turn-1" },
			{ type: "say", turn_id: "turn-1", text: 5 },
			{ type: "say", turn_id: "", text: "x" },
			{ type: "say", turn_id: "turn-1", text: "x", voice: "loud" },
			{ type: "call", call_id: "not-a-uuid" },
			{ type: "call", call_id: ID, resumed: false },
			{ type: "action", action: { kind: "explode" } },
			{
				type: "action",
				action: { kind: "collect_dtmf", terminator: "*", max_digits: 4 },
			},
			{
				type: "turn_end",
				turn_id: "turn-1",
				metrics: { ...METRICS, total_ms: -1 },
			},
			{
				type: "turn_end",
				turn_id: "turn-1",
				metrics: { ...METRICS, llm_calls: 1.5 },
			},
			{ type: "turn_end", turn_id: "turn-1" },
			{ type: "spoken_report_refused", code: "because" },
			{ type: "error" },
		])
			expect(reasonOf(value), JSON.stringify(value)).toBe("invalid_event");
	});

	test("the error names the type and field paths, never a value", () => {
		try {
			parseEvent({
				type: "say",
				turn_id: "turn-1",
				text: { secret: "caller words" },
			});
			throw new Error("not reached");
		} catch (error) {
			expect((error as Error).message).toContain("say: text:");
			expect((error as Error).message).not.toContain("caller words");
		}
	});
});

describe("the copy matches the brain", () => {
	test("the end reasons are the domain's list", () => {
		expect([...CALL_END_REASONS]).toEqual([...DOMAIN_END_REASONS]);
	});

	test("the refused-report codes are the brain's", () => {
		const all: Record<DroppedReportCode, true> = {
			unknown_turn: true,
			not_a_prefix: true,
			not_shorter: true,
			error: true,
		};
		expect([...REPORT_REFUSAL_CODES].sort()).toEqual(Object.keys(all).sort());
	});

	test("every wire shape has exactly the brain's keys: a field added on either side, optional ones included, fails the typecheck", () => {
		// Compile-time (`pnpm typecheck`). Assignability alone lets an optional field through in
		// both directions (review VLR-5), so each shape's KEYS are compared exactly, and then the
		// values by assignability both ways.
		type Keys<T> = T extends unknown ? keyof T : never;
		type Same<A, B> = [A] extends [B]
			? [B] extends [A]
				? true
				: false
			: false;
		type SameKeys<A, B> = Same<Keys<A>, Keys<B>>;
		type Kind<T, K> = Extract<T, { type: K }>;
		type Act<T, K> = Extract<T, { kind: K }>;
		type BrainAction = Kind<OutputEvent, "action">["action"];
		type WireAction = Kind<WireEvent, "action">["action"];
		type BrainMetrics = Kind<OutputEvent, "turn_end">["metrics"];
		const exact: [
			SameKeys<Kind<OutputEvent, "say">, Kind<WireEvent, "say">>,
			SameKeys<Kind<OutputEvent, "action">, Kind<WireEvent, "action">>,
			SameKeys<Kind<OutputEvent, "turn_end">, Kind<WireEvent, "turn_end">>,
			SameKeys<BrainMetrics, TurnMetrics>,
			SameKeys<Act<BrainAction, "transfer">, Act<WireAction, "transfer">>,
			SameKeys<Act<BrainAction, "hangup">, Act<WireAction, "hangup">>,
			SameKeys<Act<BrainAction, "voicemail">, Act<WireAction, "voicemail">>,
			SameKeys<
				Act<BrainAction, "collect_dtmf">,
				Act<WireAction, "collect_dtmf">
			>,
			SameKeys<BrainSummary, Omit<CallSummary, "session_lost">>,
			// The kinds themselves: a new event type or action kind on either side.
			Same<
				OutputEvent["type"],
				Exclude<WireEvent["type"], "call" | "spoken_report_refused" | "error">
			>,
			Same<BrainAction["kind"], WireAction["kind"]>,
			Same<BrainInput["kind"], CallerInput["kind"]>,
			SameKeys<
				Extract<BrainInput, { kind: "speech" }>,
				Extract<CallerInput, { kind: "speech" }>
			>,
			SameKeys<
				Extract<BrainInput, { kind: "dtmf" }>,
				Extract<CallerInput, { kind: "dtmf" }>
			>,
		] = [
			true,
			true,
			true,
			true,
			true,
			true,
			true,
			true,
			true,
			true,
			true,
			true,
			true,
			true,
		];
		// The check itself can fail: an optional field more on one side is seen.
		const sees: [
			SameKeys<{ a: 1 }, { a: 1; b?: 2 }>,
			SameKeys<{ a: 1; b?: 2 }, { a: 1 }>,
			SameKeys<{ a: 1 }, { a: 1 }>,
		] = [false, false, true];
		const fromBrain = (event: OutputEvent): WireEvent => event;
		const toBrain = (
			event: Exclude<
				WireEvent,
				{ type: "call" | "spoken_report_refused" | "error" }
			>,
		): OutputEvent => event;
		const summaryFromBrain = (summary: BrainSummary): CallSummary => summary;
		const summaryToBrain = (summary: CallSummary): BrainSummary => summary;
		expect(exact.every(Boolean)).toBe(true);
		expect(sees).toEqual([false, false, true]);
		expect([fromBrain, toBrain, summaryFromBrain, summaryToBrain]).toHaveLength(
			4,
		);
	});
});

describe("the summary and the refusal table", () => {
	const SUMMARY = {
		call_id: ID,
		end_reason: "caller_hangup",
		contact_id: null,
		lead_ids: [],
		appointment_ids: [],
		task_ids: ["t"],
		product_request_ids: [],
		is_urgent: false,
		turn_count: 3,
		metrics: [METRICS],
	};
	test("a summary, with or without session_lost, is accepted; an unknown field or reason is not", () => {
		expect(parseBody(callSummary, SUMMARY)).toEqual(SUMMARY);
		expect(parseBody(callSummary, { ...SUMMARY, session_lost: true })).toEqual({
			...SUMMARY,
			session_lost: true,
		});
		expect(() => parseBody(callSummary, { ...SUMMARY, extra: 1 })).toThrow(
			BrainContractError,
		);
		expect(() =>
			parseBody(callSummary, { ...SUMMARY, end_reason: "bored" }),
		).toThrow(/invalid_body \(end_reason:/);
	});

	test("every documented status and code has a kind; anything else has none", () => {
		expect(refusalKind(401, "unauthorized")).toBe("unauthorized");
		expect(refusalKind(429, "rate_limited")).toBe("rate_limited");
		expect(refusalKind(429, "too_many_calls")).toBe("too_many_calls");
		expect(refusalKind(404, "call_not_found")).toBe("call_not_found");
		expect(refusalKind(404, "turn_not_found")).toBe("turn_not_found");
		expect(refusalKind(409, "turn_in_progress")).toBe("turn_in_progress");
		expect(refusalKind(422, "spoken_not_a_prefix")).toBe("spoken_not_a_prefix");
		expect(refusalKind(422, "spoken_not_shorter")).toBe("spoken_not_shorter");
		expect(refusalKind(202, "call_ended")).toBe("late_input_kept");
		expect(refusalKind(410, "call_ended")).toBe("call_ended");
		expect(refusalKind(400, "invalid_request")).toBe("invalid_request");
		expect(refusalKind(500, "internal_error")).toBe("server_error");
		expect(refusalKind(503, "database_unavailable")).toBe("server_error");
		expect(refusalKind(503, "llm_not_configured")).toBe("not_ready");
		// VLR-18: a path the brain has no route for (a transport built against another version).
		expect(refusalKind(404, "not_found")).toBe("route_not_found");
		expect(namedCode("not_found")).toBe("not_found");
		expect(refusalKind(400, "not_found")).toBeUndefined();
		expect(refusalKind(404, "call_ended")).toBeUndefined();
		expect(refusalKind(418, "teapot")).toBeUndefined();
		expect(refusalKind(200, "constructor")).toBeUndefined();
	});
});
