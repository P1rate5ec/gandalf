// The robot caller and the brain's call limits (VLR-14): the caller id each call is started
// with, and what the robot does when the greeting is the brain's call-limit path: it reports the
// greeting, ends the call, plays no step, and records the call under its own name, so the cause
// is never reported as read-backs that did not recover or hang-ups that were not mid-turn.
import { describe, expect, test } from "vitest";
import {
	CALL_LIMIT_INTRO,
	isCallLimitGreeting,
} from "../../../src/voice_loop/call_limit.js";
import { BrainContractError } from "../../../src/voice_loop/errors.js";
import { buildReport } from "../../../src/voice_loop/latency_report.js";
import type { CallerStep } from "../../../src/voice_loop/script.js";
import { HELLO, play, script, stub, turn } from "./robot_stub.js";

const CAPPED = turn(
	1,
	"Hello, this is the assistant.",
	CALL_LIMIT_INTRO,
	"Could I have your name, please?",
);

describe("the caller id a call is started with", () => {
	test("a number given is sent as from_e164", async () => {
		const s = stub({ turns: [turn(1, "Hi."), turn(2, "Yes.")] });
		await play(s, script(HELLO), undefined, { from_e164: "+12025550100" });
		expect(s.starts).toEqual([
			{ provider: "p", provider_call_id: "c", from_e164: "+12025550100" },
		]);
	});

	test.each([[undefined], [null]])(
		"withheld (%s): the field is not sent at all",
		async (from_e164) => {
			const s = stub({ turns: [turn(1, "Hi."), turn(2, "Yes.")] });
			await play(
				s,
				script(HELLO),
				undefined,
				from_e164 === undefined ? {} : { from_e164 },
			);
			expect(s.starts).toEqual([{ provider: "p", provider_call_id: "c" }]);
		},
	);
});

describe("the call-limit sentence", () => {
	test("is the brain's fixed line, matched whole", () => {
		expect(CALL_LIMIT_INTRO).toBe(
			"I can take a message so the team can call you back.",
		);
		expect(isCallLimitGreeting(["Hello.", CALL_LIMIT_INTRO])).toBe(true);
		expect(isCallLimitGreeting([])).toBe(false);
		expect(isCallLimitGreeting(["Hello.", "How can I help?"])).toBe(false);
		// A sentence that only contains it is not it.
		expect(
			isCallLimitGreeting([`${CALL_LIMIT_INTRO} Could I have your name?`]),
		).toBe(false);
	});
});

describe("a greeting on the brain's call-limit path", () => {
	const DICTATE: CallerStep[] = [
		{ kind: "speech", text: "My number is 416 555 01 50." },
		{
			kind: "confirm_read_back",
			expect_digits: "4165550150",
			yes: "Yes.",
			correction: "No, 416 555 01 50.",
		},
		{ kind: "hangup_mid_turn", text: "Bye.", after_says: 1 },
	];

	test("no step is played: the greeting is reported in full, the call is ended as the caller's hang-up, and the outcome is call_limited", async () => {
		const s = stub({ turns: [CAPPED] });
		const { result, data } = await play(s, script(...DICTATE));
		expect(result.outcome).toBe("call_limited");
		expect(result.failure).toBeUndefined();
		expect(result.steps_played).toBe(0);
		expect(s.calls).toEqual(["startCall", "spoken", "end"]);
		expect(s.inputs).toEqual([]);
		expect(s.reports).toEqual([
			{
				turn_id: "turn-1",
				text: `Hello, this is the assistant. ${CALL_LIMIT_INTRO} Could I have your name, please?`,
				was_interrupted: false,
			},
		]);
		expect(s.ends).toEqual(["caller_hangup"]);
		expect(result.transcript.map((entry) => entry.kind)).toEqual([
			"brain",
			"brain",
			"brain",
			"brain",
			"brain",
			"call_limited",
			"report",
			"end",
		]);
		expect(data.calls).toEqual([
			{ script: "unit", completed: false, call_limited: true },
		]);
	});

	test("nothing of the script is recorded: no read-back, no hang-up, no barge-in, no contract error", async () => {
		const s = stub({ turns: [CAPPED] });
		const { data } = await play(s, script(...DICTATE));
		expect(data.read_backs).toEqual([]);
		expect(data.hangups).toEqual([]);
		expect(data.barge_ins).toEqual([]);
		expect(data.contract_errors).toEqual([]);
		const report = buildReport(data, {
			model_kind: "live",
			generated_at: new Date("2026-11-21T10:00:00.000Z"),
			min_samples: 1,
		});
		expect(
			report.verdict.checks
				.filter((c) => c.result === "fail")
				.map((c) => c.name),
		).toEqual(["brain_call_limit_reached"]);
		expect(report.read_backs.unrecovered).toBe(0);
		expect(report.hangups.not_mid_turn).toBe(0);
	});

	test("an ordinary greeting is played as before", async () => {
		const s = stub({
			turns: [turn(1, "Hello. How can I help?"), turn(2, "Yes.")],
		});
		const { result, data } = await play(s, script(HELLO));
		expect(result.outcome).toBe("completed");
		expect(data.calls).toEqual([{ script: "unit", completed: true }]);
	});

	test("a capped call that then breaks the contract is a failed call, not a call-limited one", async () => {
		const s = stub({
			turns: [CAPPED],
			spoken: () => {
				throw new BrainContractError("unexpected_status");
			},
		});
		const { result, data } = await play(s, script(HELLO));
		expect(result.outcome).toBe("failed");
		expect(data.calls).toEqual([{ script: "unit", completed: false }]);
		expect(data.contract_errors).toEqual(["unexpected_status"]);
	});
});
