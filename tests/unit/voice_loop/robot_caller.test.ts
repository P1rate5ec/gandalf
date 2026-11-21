// The robot caller against a stub transport: the paths a healthy brain never takes. A contract
// error, a refused report, an error line, a transport failure: what the robot records, that it
// still tells the brain the call is over, and that it never throws or echoes unknown errors.
import { describe, expect, test } from "vitest";
import type { SpokenReport } from "../../../src/voice_loop/brain_client.js";
import {
	BrainContractError,
	BrainRefusedError,
	BrainTransportError,
} from "../../../src/voice_loop/errors.js";
import type { CallerStep } from "../../../src/voice_loop/script.js";
import { end, HELLO, ID, play, say, script, stub, turn } from "./robot_stub.js";

describe("failures the robot survives and records", () => {
	test("a contract error in a turn: the call fails at that step, the error is counted, and the brain is told the call is over", async () => {
		const s = stub({
			turns: [
				turn(1, "Hi."),
				[say(2, "One"), new BrainContractError("unknown_event")],
			],
		});
		const { result, data } = await play(s, script(HELLO, HELLO));
		expect(result.outcome).toBe("failed");
		expect(result.failure).toEqual({
			step: 0,
			error: "BrainContractError",
			message: "brain contract: unknown_event",
		});
		expect(data.contract_errors).toEqual(["unknown_event"]);
		expect(data.calls).toEqual([{ script: "unit", completed: false }]);
		expect(s.ends).toEqual(["provider_failure"]);
		expect(result.summary?.end_reason).toBe("provider_failure");
		expect(result.steps_played).toBe(0);
		// The turn that failed is still a turn: its first sentence was heard.
		expect(data.turns.at(-1)).toMatchObject({
			client_first_say_ms: 10,
			client_turn_ms: null,
			brain: null,
		});
	});

	test("the brain's error line fails the call and is not a contract error (the line is documented)", async () => {
		const s = stub({
			turns: [
				turn(1, "Hi."),
				[say(2, "One"), { type: "error", code: "internal_error" }],
			],
		});
		const { result, data } = await play(s, script(HELLO));
		expect(result.failure).toEqual({
			step: 0,
			error: "BrainStreamFailed",
			message: "the brain ended the turn with an error line (internal_error)",
		});
		expect(data.contract_errors).toEqual([]);
		expect(s.ends).toEqual(["provider_failure"]);
	});

	test("a documented refusal mid-script fails the call without counting a contract error", async () => {
		const s = stub({
			turns: [
				turn(1, "Hi."),
				new BrainRefusedError("call_not_found", 404, "call_not_found"),
			],
		});
		const { result, data } = await play(s, script(HELLO));
		expect(result.failure).toMatchObject({
			step: 0,
			error: "BrainRefusedError",
			message: "brain refused: call_not_found (404 call_not_found)",
		});
		expect(data.contract_errors).toEqual([]);
	});

	test("an unknown error's message is never echoed, and a failing /end does not make the robot throw", async () => {
		const s = stub({
			turns: [turn(1, "Hi."), new Error("secret: caller said 416 555 0123")],
			end: () => {
				throw new BrainTransportError("network", "TypeError");
			},
		});
		const { result } = await play(s, script(HELLO));
		expect(result.outcome).toBe("failed");
		expect(result.failure).toEqual({
			step: 0,
			error: "Error",
			message: "an unexpected error (see its name)",
		});
		expect(result.summary).toBeNull();
		expect(JSON.stringify(result)).not.toContain("416 555 0123");
	});

	test("an end that throws where it stands (not a rejected promise) still does not make the robot throw", async () => {
		const s = stub({
			turns: [turn(1, "Hi."), new BrainTransportError("network")],
		});
		s.transport.end = () => {
			throw new Error("sync end");
		};
		const { result } = await play(s, script(HELLO));
		expect(result.outcome).toBe("failed");
		expect(result.failure).toMatchObject({ error: "BrainTransportError" });
		expect(result.summary).toBeNull();
	});

	test.each([
		["cut before turn_end", [say(2, "One.")], "missing_turn_end"],
		[
			"carrying on after turn_end",
			[...turn(2, "One."), say(2, "More.")],
			"unexpected_event",
		],
		["ending another turn", [say(2, "One."), end(7)], "unexpected_event"],
		[
			"refusing a report that was never carried",
			[
				{ type: "spoken_report_refused", code: "unknown_turn" } as const,
				...turn(2, "One."),
			],
			"unexpected_event",
		],
	])(
		"a turn stream %s fails the call and is counted as a contract error",
		async (_name, events, reason) => {
			const s = stub({ turns: [turn(1, "Hi."), events] });
			const { result, data } = await play(s, script(HELLO, HELLO));
			expect(result.outcome).toBe("failed");
			expect(result.failure).toMatchObject({
				step: 0,
				error: "BrainContractError",
			});
			expect(data.contract_errors).toEqual([reason]);
			expect(data.calls).toEqual([{ script: "unit", completed: false }]);
			expect(s.ends).toEqual(["provider_failure"]);
		},
	);

	test("a failure before the call exists ends nothing", async () => {
		const s = stub({ turns: [] });
		s.transport.startCall = async () => {
			throw new BrainRefusedError("unauthorized", 401, "unauthorized");
		};
		const { result, data } = await play(s, script(HELLO));
		expect(result).toMatchObject({
			outcome: "failed",
			call_id: null,
			failure: { step: null, error: "BrainRefusedError" },
		});
		expect(s.ends).toEqual([]);
		expect(data.calls).toEqual([{ script: "unit", completed: false }]);
	});

	test("a resumed call is not this robot's call: it fails, plays nothing and ends nothing", async () => {
		const s = stub({ resumed: true, turns: [] });
		const { result, data } = await play(s, script(HELLO));
		expect(result).toMatchObject({
			outcome: "failed",
			call_id: null,
			failure: { step: null, error: "CallResumed" },
		});
		expect(result.transcript[0]).toEqual({
			kind: "brain",
			event: { type: "call", call_id: ID, resumed: true },
		});
		expect(s.inputs).toEqual([]);
		expect(s.ends).toEqual([]);
		// Resuming is documented behaviour, so it is a failed call and not a contract error.
		expect(data.contract_errors).toEqual([]);
	});
});

describe("reports", () => {
	const refuse =
		(kind: "spoken_not_a_prefix" | "turn_not_found") =>
		(report: SpokenReport) => {
			if (report.was_interrupted)
				throw new BrainRefusedError(
					kind,
					kind === "turn_not_found" ? 404 : 422,
					kind,
				);
		};
	const BARGE: CallerStep = { kind: "barge_in", heard_words: 2, text: "Wait." };

	test("a refused barge-in report is recorded with its code, counted as a contract error, and the script goes on", async () => {
		const s = stub({
			turns: [turn(1, "One two three four."), turn(2, "Yes?")],
			spoken: refuse("spoken_not_a_prefix"),
		});
		const { result, data } = await play(s, script(BARGE));
		expect(result.outcome).toBe("completed");
		expect(s.reports[0]).toEqual({
			turn_id: "turn-1",
			text: "One two",
			was_interrupted: true,
		});
		expect(result.transcript.find((e) => e.kind === "report")).toMatchObject({
			result: "spoken_not_a_prefix",
			via: "spoken",
		});
		expect(data.barge_ins).toEqual([
			{ outcome: "spoken_not_a_prefix", report_ms: 10, when: "idle" },
		]);
		expect(data.contract_errors).toEqual(["report_refused"]);
		expect(s.inputs).toEqual([{ input: { kind: "speech", text: "Wait." } }]);
		expect(s.ends).toEqual(["caller_hangup"]);
	});

	test("a barge-in report that gets no answer is a failed barge-in and a failed call", async () => {
		const s = stub({
			turns: [turn(1, "One two three four.")],
			spoken: () => {
				throw new BrainTransportError("timeout");
			},
		});
		const { result, data } = await play(s, script(BARGE));
		expect(result.failure).toMatchObject({
			step: 0,
			error: "BrainTransportError",
		});
		expect(data.barge_ins).toEqual([
			{ outcome: "failed", report_ms: null, when: "idle" },
		]);
	});

	test("carried inside the input: the report rides with it, and a refusal line settles it", async () => {
		const s = stub({
			turns: [
				turn(1, "One two three four."),
				[
					{ type: "spoken_report_refused", code: "not_a_prefix" },
					...turn(2, "Yes?"),
				],
			],
		});
		const { result, data } = await play(s, script(BARGE), "input");
		expect(result.outcome).toBe("completed");
		expect(s.inputs[0]).toEqual({
			input: { kind: "speech", text: "Wait." },
			spoken: { turn_id: "turn-1", text: "One two", was_interrupted: true },
		});
		expect(result.transcript.find((e) => e.kind === "report")).toMatchObject({
			via: "input",
			result: "spoken_not_a_prefix",
		});
		expect(data.barge_ins).toEqual([
			{ outcome: "spoken_not_a_prefix", report_ms: null, when: "idle" },
		]);
		expect(data.contract_errors).toEqual(["report_refused"]);
		// The last turn has no input to ride in: it goes to /spoken before the end.
		expect(s.calls).toEqual(["startCall", "input", "spoken", "end"]);
	});

	test("a turn that said nothing is not reported", async () => {
		const s = stub({ turns: [[end(1)], turn(2, "Yes?")] });
		await play(s, script(HELLO));
		expect(s.calls).toEqual(["startCall", "input", "spoken", "end"]);
		expect(s.reports).toEqual([
			{ turn_id: "turn-2", text: "Yes?", was_interrupted: false },
		]);
	});
});

describe("what the brain asks for", () => {
	test("a voicemail action ends the call as voicemail and no further step is played", async () => {
		const s = stub({
			turns: [
				turn(1, "Hi."),
				[
					say(2, "Leave a message."),
					{ type: "action", action: { kind: "voicemail" } },
					end(2),
				],
			],
		});
		const { result } = await play(s, script(HELLO, HELLO));
		expect(s.ends).toEqual(["voicemail"]);
		expect(result.steps_played).toBe(1);
		expect(s.inputs).toHaveLength(1);
	});

	test("a collect_dtmf action changes nothing by itself: the next step is the caller's", async () => {
		const s = stub({
			turns: [
				turn(1, "Hi."),
				[
					say(2, "Press 1."),
					{
						type: "action",
						action: { kind: "collect_dtmf", terminator: "#", max_digits: 1 },
					},
					end(2),
				],
				turn(3, "Thanks."),
			],
		});
		const { result } = await play(
			s,
			script(HELLO, { kind: "dtmf", digits: "1" }),
		);
		expect(result.outcome).toBe("completed");
		expect(s.inputs.map((i) => i.input)).toEqual([
			{ kind: "speech", text: "Hello." },
			{ kind: "dtmf", digits: "1" },
		]);
	});
});

describe("answering a read-back", () => {
	const CONFIRM: CallerStep = {
		kind: "confirm_read_back",
		expect_digits: "5550150",
		yes: "Yes.",
		correction: "No, 555 0150.",
	};

	test("right first time: the caller says yes", async () => {
		const s = stub({
			turns: [
				turn(1, "Your number is 5 5 5, 0 1 5 0.", "Is that right?"),
				turn(2, "Saved."),
			],
		});
		const { data } = await play(s, script(CONFIRM));
		expect(s.inputs.map((i) => i.input)).toEqual([
			{ kind: "speech", text: "Yes." },
		]);
		expect(data.read_backs).toEqual([{ mismatches: 0, confirmed: true }]);
	});

	test("wrong every time: the caller corrects twice, then gives up without saying yes", async () => {
		const wrong = (n: number) => turn(n, "Your number is 5 5 5, 0 1 1 5.");
		const s = stub({ turns: [wrong(1), wrong(2), wrong(3)] });
		const { result, data } = await play(s, script(CONFIRM));
		expect(s.inputs.map((i) => i.input)).toEqual([
			{ kind: "speech", text: "No, 555 0150." },
			{ kind: "speech", text: "No, 555 0150." },
		]);
		expect(data.read_backs).toEqual([{ mismatches: 3, confirmed: false }]);
		expect(result.outcome).toBe("completed");
	});

	test("after a correction it is the new read-back that is checked, not the one before", async () => {
		const s = stub({
			turns: [
				turn(1, "Your number is 5 5 5, 0 1 1 5."),
				turn(2, "Your number is 5 5 5, 0 1 5 0."),
				turn(3, "Saved."),
			],
		});
		const { result, data } = await play(s, script(CONFIRM));
		expect(s.inputs.map((i) => i.input)).toEqual([
			{ kind: "speech", text: "No, 555 0150." },
			{ kind: "speech", text: "Yes." },
		]);
		expect(data.read_backs).toEqual([{ mismatches: 1, confirmed: true }]);
		expect(
			result.transcript.flatMap((e) =>
				e.kind === "read_back_check" ? [e.heard_digits] : [],
			),
		).toEqual(["5550115", "5550150"]);
	});

	test("no digits heard: there is no read-back to answer, so nothing is said and nothing is confirmed", async () => {
		const s = stub({ turns: [turn(1, "How can I help?")] });
		const { data } = await play(s, script(CONFIRM));
		expect(s.inputs).toEqual([]);
		expect(data.read_backs).toEqual([{ mismatches: 0, confirmed: false }]);
	});
});

describe("the speech channel in a script", () => {
	test("a kind with nowhere to apply is recorded in the transcript as skipped, and the words go unchanged", async () => {
		const s = stub({ turns: [turn(1, "Hi."), turn(2, "Yes?")] });
		const { result, data } = await play(
			s,
			script({ kind: "speech", text: "Hello there.", distort: ["drop_digit"] }),
		);
		expect(result.transcript.find((e) => e.kind === "caller")).toMatchObject({
			input: { kind: "speech", text: "Hello there." },
			channel: {
				original: "Hello there.",
				applied: [],
				skipped: ["drop_digit"],
			},
		});
		expect(data.distortions).toEqual([]);
		expect(data.distortions_skipped).toEqual(["drop_digit"]);
	});

	test("a distortion that applied is counted as applied and not as skipped", async () => {
		const s = stub({ turns: [turn(1, "Hi."), turn(2, "Yes?")] });
		const { data } = await play(
			s,
			script({ kind: "speech", text: "It is 555.", distort: ["drop_digit"] }),
		);
		expect(data.distortions).toEqual(["drop_digit"]);
		expect(data.distortions_skipped).toEqual([]);
	});

	test("the letter Z follows the run's option: as 'zed' it is never confused with B, C or D", async () => {
		const run = async (letter_z: "zee" | "zed") => {
			const s = stub({ turns: [turn(1, "Hi."), turn(2, "Yes?")] });
			const { data } = await play(
				s,
				script({ kind: "speech", text: "Z", distort: ["homophone_letter"] }),
				undefined,
				{ letter_z },
			);
			return { said: s.inputs[0]?.input, skipped: data.distortions_skipped };
		};
		expect((await run("zed")).said).toEqual({ kind: "speech", text: "Z" });
		expect((await run("zed")).skipped).toEqual(["homophone_letter"]);
		expect((await run("zee")).said).not.toEqual({ kind: "speech", text: "Z" });
	});
});
