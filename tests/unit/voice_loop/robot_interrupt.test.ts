// The robot caller's interruptions against a stub transport: a cut-in after the turn, a cut-in
// while the turn is still streaming, and a hang-up mid-turn. What a transport can do today
// (review BR-1): stop its audio, report the prefix heard with `was_interrupted: true` at once,
// and keep reading the stream to `turn_end`; it never walks away from a stream. And what the
// run says when the interruption the script asked for did not happen (review VLR-3).
import { describe, expect, test } from "vitest";
import type { SpokenReport } from "../../../src/voice_loop/brain_client.js";
import {
	BrainContractError,
	BrainRefusedError,
	BrainTransportError,
} from "../../../src/voice_loop/errors.js";
import type { CallerStep } from "../../../src/voice_loop/script.js";
import { HELLO, play, say, script, stub, turn } from "./robot_stub.js";

const WAIT: CallerStep = { kind: "speech", text: "Wait." };
const CUT: CallerStep = {
	kind: "barge_in_mid_stream",
	text: "Tell me everything.",
	after_says: 1,
	heard_words: 2,
};
const LONG = turn(2, "One two three.", "Four five.", "Six.");

describe("a cut-in after the turn (barge_in)", () => {
	const BARGE = (heard_words: number): CallerStep => ({
		kind: "barge_in",
		heard_words,
		text: "Wait.",
	});

	test.each([4, 50])(
		"heard %i of 4 words: the whole turn was heard, so it is reported in full, not interrupted, and is no barge-in sample",
		async (heard) => {
			const s = stub({
				turns: [turn(1, "One two three four."), turn(2, "Yes?")],
			});
			const { result, data } = await play(s, script(BARGE(heard)));
			expect(result.outcome).toBe("completed");
			expect(s.reports[0]).toEqual({
				turn_id: "turn-1",
				text: "One two three four.",
				was_interrupted: false,
			});
			expect(data.barge_ins).toEqual([
				{ outcome: "not_interrupted", report_ms: null, when: "idle" },
			]);
			expect(data.contract_errors).toEqual([]);
		},
	);

	test("the same when the report rides inside the input", async () => {
		const s = stub({
			turns: [turn(1, "One two three four."), turn(2, "Yes?")],
		});
		const { data } = await play(s, script(BARGE(4)), "input");
		expect(s.inputs[0]?.spoken).toEqual({
			turn_id: "turn-1",
			text: "One two three four.",
			was_interrupted: false,
		});
		expect(data.barge_ins).toEqual([
			{ outcome: "not_interrupted", report_ms: null, when: "idle" },
		]);
	});

	test("3 of 4 words is a barge-in", async () => {
		const s = stub({
			turns: [turn(1, "One two three four."), turn(2, "Yes?")],
		});
		const { data } = await play(s, script(BARGE(3)));
		expect(s.reports[0]).toMatchObject({
			text: "One two three",
			was_interrupted: true,
		});
		expect(data.barge_ins).toEqual([
			{ outcome: "accepted", report_ms: 10, when: "idle" },
		]);
	});

	test("a turn that said nothing cannot be cut in on: not interrupted", async () => {
		const s = stub({
			turns: [turn(1), turn(2, "Yes?")],
		});
		const { data } = await play(s, script(BARGE(2)));
		expect(s.reports.map((r) => r.turn_id)).toEqual(["turn-2"]);
		expect(data.barge_ins).toEqual([
			{ outcome: "not_interrupted", report_ms: null, when: "idle" },
		]);
	});

	test("a carried report whose input fails is a failed barge-in and no contract error (the transport failed, the contract did not)", async () => {
		const s = stub({
			turns: [
				turn(1, "One two three four."),
				new BrainTransportError("network", "TypeError"),
			],
		});
		const { result, data } = await play(s, script(BARGE(2)), "input");
		expect(result.failure).toMatchObject({ error: "BrainTransportError" });
		expect(data.barge_ins).toEqual([
			{ outcome: "failed", report_ms: null, when: "idle" },
		]);
		expect(data.contract_errors).toEqual([]);
	});
});

describe("a cut-in while the turn is still streaming (barge_in_mid_stream)", () => {
	test("the prefix is reported as interrupted the moment the sentence arrives, the stream is read on to turn_end, and only then are the caller's words sent", async () => {
		const s = stub({
			trace: true,
			turns: [turn(1, "Hi."), LONG, turn(3, "Yes?")],
		});
		const { result, data } = await play(s, script(CUT, WAIT));
		expect(result.outcome).toBe("completed");
		expect(s.calls).toEqual([
			"startCall",
			"say",
			"turn_end",
			"spoken", // the greeting, in full
			"input",
			"say",
			"spoken", // the cut-in: sent with two sentences still to come
			"say",
			"say",
			"turn_end",
			"input", // nothing more to report for the turn that was cut
			"say",
			"turn_end",
			"spoken",
			"end",
		]);
		expect(s.reports[1]).toEqual({
			turn_id: "turn-2",
			text: "One two",
			was_interrupted: true,
		});
		expect(s.inputs.map((i) => i.input)).toEqual([
			{ kind: "speech", text: "Tell me everything." },
			{ kind: "speech", text: "Wait." },
		]);
		// From sending the report to both its answer and the end of the turn it cut.
		expect(data.barge_ins).toEqual([
			{ outcome: "accepted", report_ms: 20, when: "mid_stream" },
		]);
		// The interrupted turn was still read to its end, so it has a turn time.
		expect(data.turns[1]).toMatchObject({ kind: "input", client_turn_ms: 30 });
		// The transcript keeps the order in which things happened.
		const kinds = result.transcript.map((e) =>
			e.kind === "brain" ? e.event.type : e.kind,
		);
		expect(kinds.slice(5, 10)).toEqual([
			"say",
			"report",
			"say",
			"say",
			"turn_end",
		]);
	});

	test("the report's answer may wait for the turn (the brain queues it behind the turn): it is awaited after turn_end", async () => {
		let answer = (): void => {};
		const waiting = new Promise<void>((resolve) => {
			answer = resolve;
		});
		const s = stub({
			trace: true,
			turns: [turn(1, "Hi."), LONG, turn(3, "Yes?")],
			spoken: (report) => (report.was_interrupted ? waiting : undefined),
			onTrace: (type, turnId) => {
				if (type === "turn_end" && turnId === "turn-2") answer();
			},
		});
		const { result, data } = await play(s, script(CUT, WAIT));
		expect(result.outcome).toBe("completed");
		expect(data.barge_ins).toEqual([
			{ outcome: "accepted", report_ms: 20, when: "mid_stream" },
		]);
	});

	test("a refused report is recorded with its code and counted as a contract error; the script goes on", async () => {
		const s = stub({
			turns: [turn(1, "Hi."), LONG, turn(3, "Yes?")],
			spoken: (report: SpokenReport) => {
				if (report.was_interrupted)
					throw new BrainRefusedError("turn_not_found", 404, "turn_not_found");
			},
		});
		const { result, data } = await play(s, script(CUT, WAIT));
		expect(result.outcome).toBe("completed");
		expect(data.barge_ins).toEqual([
			{ outcome: "turn_not_found", report_ms: 20, when: "mid_stream" },
		]);
		expect(data.contract_errors).toEqual(["report_refused"]);
		expect(
			result.transcript.filter((e) => e.kind === "report")[1],
		).toMatchObject({ result: "turn_not_found", was_interrupted: true });
	});

	test("a report that gets no answer: a failed barge-in and a failed call, after the turn was read to its end", async () => {
		const s = stub({
			trace: true,
			turns: [turn(1, "Hi."), LONG],
			spoken: (report) => {
				if (report.was_interrupted) throw new BrainTransportError("timeout");
			},
		});
		const { result, data } = await play(s, script(CUT, WAIT));
		expect(result.failure).toMatchObject({
			step: 0,
			error: "BrainTransportError",
		});
		expect(s.calls.slice(-3)).toEqual(["say", "turn_end", "end"]);
		expect(data.barge_ins).toEqual([
			{ outcome: "failed", report_ms: null, when: "mid_stream" },
		]);
		expect(data.contract_errors).toEqual([]);
		expect(s.ends).toEqual(["provider_failure"]);
	});

	test("the stream breaks after the report was sent: the contract error is the failure, the barge-in failed, and the report's own rejection is not left unhandled", async () => {
		const s = stub({
			turns: [
				turn(1, "Hi."),
				[say(2, "One two three."), new BrainContractError("truncated_line")],
			],
			spoken: (report) => {
				if (report.was_interrupted) throw new BrainTransportError("network");
			},
		});
		const { result, data } = await play(s, script(CUT, WAIT));
		expect(result.failure).toMatchObject({ error: "BrainContractError" });
		expect(data.barge_ins).toEqual([
			{ outcome: "failed", report_ms: null, when: "mid_stream" },
		]);
		expect(data.contract_errors).toEqual(["truncated_line"]);
	});

	test("the answer was shorter than the script expected: nothing was cut, the turn is reported in full later, and the barge-in is not_interrupted", async () => {
		const s = stub({
			turns: [turn(1, "Hi."), turn(2, "Short."), turn(3, "Yes?")],
		});
		const late: CallerStep = { ...CUT, after_says: 2 };
		const { result, data } = await play(s, script(late, WAIT));
		expect(result.outcome).toBe("completed");
		expect(s.reports[1]).toEqual({
			turn_id: "turn-2",
			text: "Short.",
			was_interrupted: false,
		});
		expect(data.barge_ins).toEqual([
			{ outcome: "not_interrupted", report_ms: null, when: "mid_stream" },
		]);
	});

	test("every word of the whole turn was heard before the cut: not_interrupted", async () => {
		const s = stub({
			turns: [turn(1, "Hi."), turn(2, "One two."), turn(3, "Yes?")],
		});
		const all: CallerStep = {
			kind: "barge_in_mid_stream",
			text: "Tell me.",
			after_says: 1,
		};
		const { data } = await play(s, script(all, WAIT));
		expect(data.barge_ins).toEqual([
			{ outcome: "not_interrupted", report_ms: null, when: "mid_stream" },
		]);
	});

	test("it goes by /spoken even when reports otherwise ride inside the input (there is no input to carry it yet)", async () => {
		const s = stub({ turns: [turn(1, "Hi."), LONG, turn(3, "Yes?")] });
		await play(s, script(CUT, WAIT), "input");
		expect(s.reports[0]).toMatchObject({
			turn_id: "turn-2",
			was_interrupted: true,
		});
		expect(s.inputs[1]).toEqual({ input: { kind: "speech", text: "Wait." } });
	});
});

describe("hanging up mid-turn: report, then end", () => {
	const LEAVE: CallerStep = {
		kind: "hangup_mid_turn",
		text: "Tell me everything.",
		after_says: 2,
	};

	test("the sentences heard are reported as interrupted while the turn is still coming, the stream is read to turn_end, and then the call is ended", async () => {
		const s = stub({
			trace: true,
			turns: [turn(1, "Hi."), turn(2, "One.", "Two.", "Three.")],
		});
		const { result, data } = await play(s, script(LEAVE, HELLO));
		// The step after the hang-up is never played: the script is cut short (VLR-21).
		expect(result.outcome).toBe("cut_short");
		expect(s.calls.slice(4)).toEqual([
			"input",
			"say",
			"say",
			"spoken",
			"say",
			"turn_end",
			"end",
		]);
		expect(s.reports[1]).toEqual({
			turn_id: "turn-2",
			text: "One. Two.",
			was_interrupted: true,
		});
		expect(result.transcript.find((e) => e.kind === "hangup")).toEqual({
			kind: "hangup",
			mid_turn: true,
			after_says: 2,
		});
		expect(data.hangups).toEqual([{ mid_turn: true }]);
		// A hang-up is not a barge-in, and the step after it is never played.
		expect(data.barge_ins).toEqual([]);
		expect(s.inputs).toHaveLength(1);
		expect(s.ends).toEqual(["caller_hangup"]);
	});

	test("a turn shorter than the script expected was heard to its end: it says so, counts it, and reports the turn in full", async () => {
		const s = stub({ turns: [turn(1, "Hi."), turn(2, "One.")] });
		const { result, data } = await play(s, script(LEAVE));
		expect(result.outcome).toBe("completed");
		expect(result.transcript.find((e) => e.kind === "hangup")).toEqual({
			kind: "hangup",
			mid_turn: false,
			after_says: 2,
		});
		expect(data.hangups).toEqual([{ mid_turn: false }]);
		expect(s.reports).toEqual([
			{ turn_id: "turn-1", text: "Hi.", was_interrupted: false },
			{ turn_id: "turn-2", text: "One.", was_interrupted: false },
		]);
		expect(s.ends).toEqual(["caller_hangup"]);
	});

	test("the turn ended exactly where the caller left: everything was heard, so it was not mid-turn", async () => {
		const s = stub({ turns: [turn(1, "Hi."), turn(2, "One.", "Two.")] });
		const { data } = await play(s, script(LEAVE));
		expect(data.hangups).toEqual([{ mid_turn: false }]);
	});
});
