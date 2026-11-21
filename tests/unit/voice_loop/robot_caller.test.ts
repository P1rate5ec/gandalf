// The robot caller against a stub transport: the paths a healthy brain never takes. A contract
// error, a refused report, an error line, a transport failure: what the robot records, that it
// still tells the brain the call is over, and that it never throws or echoes unknown errors.
import { describe, expect, test } from "vitest";
import type {
	BrainTransport,
	CallerInput,
	SpokenReport,
	TurnStream,
} from "../../../src/voice_loop/brain_client.js";
import {
	BrainContractError,
	BrainRefusedError,
	BrainTransportError,
} from "../../../src/voice_loop/errors.js";
import { LatencyRecorder } from "../../../src/voice_loop/latency_recorder.js";
import { playScript } from "../../../src/voice_loop/robot_caller.js";
import type {
	CallerScript,
	CallerStep,
} from "../../../src/voice_loop/script.js";
import type { CallSummary, WireEvent } from "../../../src/voice_loop/wire.js";

const ID = "00000000-0000-4000-8000-000000000001";
const METRICS = {
	llm_ttft_ms: 1,
	first_sentence_ms: 2,
	tool_ms: 0,
	llm_calls: 1,
	total_ms: 3,
};
const say = (turn: number, text: string): WireEvent => ({
	type: "say",
	turn_id: `turn-${turn}`,
	text,
});
const end = (turn: number): WireEvent => ({
	type: "turn_end",
	turn_id: `turn-${turn}`,
	metrics: METRICS,
});
const turn = (n: number, ...texts: string[]): WireEvent[] => [
	...texts.map((t) => say(n, t)),
	end(n),
];

/** A stream of the given events; a thrown value in the list fails the stream at that point. */
function streamOf(items: readonly (WireEvent | Error)[]): TurnStream {
	async function* run(): AsyncGenerator<WireEvent> {
		for (const item of items) {
			if (item instanceof Error) throw item;
			yield item;
		}
	}
	return run();
}

interface Stub {
	transport: BrainTransport;
	calls: string[];
	inputs: { input: CallerInput; spoken?: SpokenReport }[];
	reports: SpokenReport[];
	ends: string[];
}

function stub(options: {
	resumed?: boolean;
	turns: readonly (readonly (WireEvent | Error)[] | Error)[];
	spoken?: (report: SpokenReport) => void;
	end?: () => CallSummary;
}): Stub {
	const queue = [...options.turns];
	const out: Stub = {
		calls: [],
		inputs: [],
		reports: [],
		ends: [],
		transport: undefined as never,
	};
	const next = (): TurnStream => {
		const item = queue.shift();
		if (item === undefined) throw new Error("the stub has no more turns");
		if (item instanceof Error) throw item;
		return streamOf(item);
	};
	const summary = (reason: string): CallSummary => ({
		call_id: ID,
		end_reason: reason as CallSummary["end_reason"],
		contact_id: null,
		lead_ids: [],
		appointment_ids: [],
		task_ids: [],
		product_request_ids: [],
		is_urgent: false,
		turn_count: 0,
		metrics: [],
	});
	out.transport = {
		async startCall() {
			out.calls.push("startCall");
			return {
				call_id: ID,
				resumed: options.resumed === true,
				events: options.resumed === true ? streamOf([]) : next(),
			};
		},
		async input(_id, input, opts) {
			out.calls.push("input");
			out.inputs.push({
				input,
				...(opts?.spoken === undefined ? {} : { spoken: opts.spoken }),
			});
			return next();
		},
		async spoken(_id, report) {
			out.calls.push("spoken");
			out.reports.push(report);
			options.spoken?.(report);
		},
		async transferResult() {
			out.calls.push("transferResult");
			return next();
		},
		async end(_id, reason) {
			out.calls.push("end");
			out.ends.push(reason);
			return options.end?.() ?? summary(reason);
		},
		async healthz() {},
		async readyz() {
			return { status: "ready", database: "ok", llm_configured: true };
		},
	};
	return out;
}

const script = (...steps: CallerStep[]): CallerScript => ({
	name: "unit",
	description: "unit",
	steps,
});
const HELLO: CallerStep = { kind: "speech", text: "Hello." };

async function play(
	s: Stub,
	sc: CallerScript,
	report_via?: "spoken" | "input",
) {
	const recorder = new LatencyRecorder();
	let now = 0;
	const result = await playScript(
		{ transport: s.transport, recorder, now: () => (now += 10) },
		sc,
		{
			seed: 3,
			provider: "p",
			provider_call_id: "c",
			...(report_via === undefined ? {} : { report_via }),
		},
	);
	return { result, data: recorder.snapshot() };
}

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
			{ outcome: "spoken_not_a_prefix", report_ms: 10 },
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
		expect(data.barge_ins).toEqual([{ outcome: "failed", report_ms: null }]);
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
			{ outcome: "spoken_not_a_prefix", report_ms: null },
		]);
		expect(data.contract_errors).toEqual(["report_refused"]);
		// The last turn has no input to ride in: it goes to /spoken before the end.
		expect(s.calls).toEqual(["startCall", "input", "spoken", "end"]);
	});

	test("a stream holding two turns: each is reported, the earlier in full, the barge-in on the last", async () => {
		const s = stub({
			turns: [
				[...turn(1, "First turn."), ...turn(2, "Second turn here.")],
				turn(3, "Yes?"),
			],
		});
		await play(s, script(BARGE));
		expect(s.reports.slice(0, 2)).toEqual([
			{ turn_id: "turn-1", text: "First turn.", was_interrupted: false },
			{ turn_id: "turn-2", text: "Second turn", was_interrupted: true },
		]);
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
					...turn(2, "Leave a message."),
					{ type: "action", action: { kind: "voicemail" } },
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

describe("hanging up", () => {
	const LEAVE: CallerStep = {
		kind: "hangup_mid_turn",
		text: "Tell me everything.",
		after_says: 2,
	};

	test("mid-turn: the caller leaves after the given sentences, reports nothing for that turn, and ends the call", async () => {
		const s = stub({
			turns: [turn(1, "Hi."), turn(2, "One.", "Two.", "Three.")],
		});
		const { result } = await play(s, script(LEAVE));
		expect(result.outcome).toBe("completed");
		expect(result.transcript.find((e) => e.kind === "hangup")).toEqual({
			kind: "hangup",
			mid_turn: true,
			after_says: 2,
		});
		expect(s.reports.map((r) => r.turn_id)).toEqual(["turn-1"]);
		expect(s.ends).toEqual(["caller_hangup"]);
	});

	test("a turn shorter than the script expected was heard to its end: it says so and reports the turn in full", async () => {
		const s = stub({ turns: [turn(1, "Hi."), turn(2, "One.")] });
		const { result } = await play(s, script(LEAVE));
		expect(result.outcome).toBe("completed");
		expect(result.transcript.find((e) => e.kind === "hangup")).toEqual({
			kind: "hangup",
			mid_turn: false,
			after_says: 2,
		});
		expect(s.reports).toEqual([
			{ turn_id: "turn-1", text: "Hi.", was_interrupted: false },
			{ turn_id: "turn-2", text: "One.", was_interrupted: false },
		]);
		expect(s.ends).toEqual(["caller_hangup"]);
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
	});
});
