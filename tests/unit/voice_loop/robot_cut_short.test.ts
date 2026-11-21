// A call that ends before every step of its script was played is `cut_short` (VLR-21): its own
// outcome, with the steps played, the steps in the script and the reason the robot ended it with
// (a closed code, never server text). Not `completed`, and not `failed` either.
import { describe, expect, test } from "vitest";
import { CALL_LIMIT_INTRO } from "../../../src/voice_loop/call_limit.js";
import { BrainContractError } from "../../../src/voice_loop/errors.js";
import type { CallerStep } from "../../../src/voice_loop/script.js";
import { pointOf } from "../../../src/voice_loop/script.js";
import { HARNESS_SCRIPTS } from "../../../src/voice_loop/scripts/index.js";
import type { WireEvent } from "../../../src/voice_loop/wire.js";
import { end, HELLO, play, say, script, stub, turn } from "./robot_stub.js";

const HANGUP: WireEvent = { type: "action", action: { kind: "hangup" } };
const TRANSFER: WireEvent = {
	type: "action",
	action: { kind: "transfer", target_e164: "+12025550100" },
};
const BYE: CallerStep = { kind: "speech", text: "Bye." };

describe("a call the brain ends before the script's last step", () => {
	test("a hang-up in the greeting: cut_short after 0 of 2 steps, nothing sent, the call ended as the assistant's hang-up", async () => {
		const s = stub({ turns: [[say(1, "Hello."), HANGUP, end(1)]] });
		const { result, data } = await play(s, script(HELLO, BYE));
		expect(result.outcome).toBe("cut_short");
		expect(result.failure).toBeUndefined();
		expect(result.steps_played).toBe(0);
		expect(result.cut_short).toEqual({
			steps_played: 0,
			steps: 2,
			end_reason: "assistant_hangup",
		});
		expect(s.inputs).toEqual([]);
		expect(s.ends).toEqual(["assistant_hangup"]);
		expect(data.calls).toEqual([
			{ script: "unit", completed: false, cut_short: true },
		]);
	});

	test("a hang-up after the first of three steps: cut_short after 1 of 3", async () => {
		const s = stub({
			turns: [turn(1, "Hello."), [say(2, "Goodbye."), HANGUP, end(2)]],
		});
		const { result } = await play(s, script(HELLO, BYE, BYE));
		expect(result.outcome).toBe("cut_short");
		expect(result.cut_short).toEqual({
			steps_played: 1,
			steps: 3,
			end_reason: "assistant_hangup",
		});
	});

	test("a connected transfer before the last step: cut_short, ended as transferred", async () => {
		const s = stub({
			turns: [
				turn(1, "Hello."),
				[say(2, "Putting you through."), TRANSFER, end(2)],
				turn(3),
			],
		});
		const sc = { ...script(HELLO, BYE), transfer_result: "connected" as const };
		const { result } = await play(s, sc);
		expect(result.outcome).toBe("cut_short");
		expect(result.cut_short?.end_reason).toBe("transferred");
	});

	test("the script's own mid-turn hang-up before its last step cuts it short too", async () => {
		const s = stub({
			turns: [turn(1, "Hello."), turn(2, "One.", "Two.")],
		});
		const { result } = await play(
			s,
			script({ kind: "hangup_mid_turn", text: "Hm.", after_says: 1 }, BYE),
		);
		expect(result.outcome).toBe("cut_short");
		expect(result.cut_short).toEqual({
			steps_played: 1,
			steps: 2,
			end_reason: "caller_hangup",
		});
	});
});

describe("what is not cut short", () => {
	test("a hang-up by the brain on the last step: every step was played, so the call is completed", async () => {
		const s = stub({
			turns: [
				turn(1, "Hello."),
				turn(2, "Yes."),
				[say(3, "Bye."), HANGUP, end(3)],
			],
		});
		const { result, data } = await play(s, script(HELLO, BYE));
		expect(result.outcome).toBe("completed");
		expect(result.cut_short).toBeUndefined();
		expect(data.calls).toEqual([{ script: "unit", completed: true }]);
	});

	test("a capped call stays call_limited (its own check), never cut_short", async () => {
		const s = stub({ turns: [turn(1, "Hello.", CALL_LIMIT_INTRO)] });
		const { result, data } = await play(s, script(HELLO, BYE));
		expect(result.outcome).toBe("call_limited");
		expect(data.calls).toEqual([
			{ script: "unit", completed: false, call_limited: true },
		]);
	});

	test("a failure wins: a call that broke the contract is failed, not cut_short", async () => {
		const s = stub({
			turns: [turn(1, "Hello."), new BrainContractError("unexpected_status")],
		});
		const { result, data } = await play(s, script(HELLO, BYE));
		expect(result.outcome).toBe("failed");
		expect(result.cut_short).toBeUndefined();
		expect(data.calls).toEqual([{ script: "unit", completed: false }]);
	});
});

describe("what a script exists to exercise (pointOf)", () => {
	test("every step, and per kind: the caller turns, read-backs, barge-ins and hang-ups it asks for", () => {
		expect(
			pointOf(
				script(
					HELLO,
					{ kind: "barge_in", heard_words: 2, text: "x" },
					{ kind: "barge_in_mid_stream", text: "y", after_says: 1 },
					{
						kind: "confirm_read_back",
						expect_digits: "1",
						yes: "y",
						correction: "n",
					},
					{ kind: "dtmf", digits: "1" },
					{ kind: "silence" },
					{ kind: "hangup_mid_turn", text: "z", after_says: 1 },
				),
			),
		).toEqual({
			steps: 7,
			caller_turns: 7,
			read_backs: 1,
			barge_ins: 2,
			hangups: 1,
		});
	});

	test("the harness scripts: one pass asks for 19 caller turns, 1 read-back, 4 barge-ins and 1 hang-up", () => {
		expect(
			Object.fromEntries(HARNESS_SCRIPTS.map((s) => [s.name, pointOf(s)])),
		).toEqual({
			plain_enquiry: {
				steps: 2,
				caller_turns: 2,
				read_backs: 0,
				barge_ins: 0,
				hangups: 0,
			},
			barge_in_long_answer: {
				steps: 3,
				caller_turns: 3,
				read_backs: 0,
				barge_ins: 2,
				hangups: 0,
			},
			barge_in_mid_stream: {
				steps: 3,
				caller_turns: 3,
				read_backs: 0,
				barge_ins: 2,
				hangups: 0,
			},
			phone_number_corrected: {
				steps: 2,
				caller_turns: 2,
				read_backs: 1,
				barge_ins: 0,
				hangups: 0,
			},
			silence: {
				steps: 4,
				caller_turns: 4,
				read_backs: 0,
				barge_ins: 0,
				hangups: 0,
			},
			dtmf_answer: {
				steps: 3,
				caller_turns: 3,
				read_backs: 0,
				barge_ins: 0,
				hangups: 0,
			},
			hangup_mid_turn: {
				steps: 2,
				caller_turns: 2,
				read_backs: 0,
				barge_ins: 0,
				hangups: 1,
			},
		});
	});
});
