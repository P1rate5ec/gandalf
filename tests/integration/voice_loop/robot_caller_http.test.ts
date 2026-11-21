// The robot caller playing each harness script against a REAL brain app (scripted model,
// embedded database) over a loopback socket: what it reports to /spoken and in which order,
// what the brain stored as a result, and what the recorder counted. Latency comes from an
// injected clock that steps by a fixed amount, so every figure asserted is exact.
import { asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { auditEvents, callTurns, contacts } from "../../../src/db/schema.js";
import type { BrainTransport } from "../../../src/voice_loop/brain_client.js";
import { LatencyRecorder } from "../../../src/voice_loop/latency_recorder.js";
import { buildReport } from "../../../src/voice_loop/latency_report.js";
import {
	playScript,
	type TranscriptEntry,
} from "../../../src/voice_loop/robot_caller.js";
import type { CallerScript } from "../../../src/voice_loop/script.js";
import {
	HARNESS_SCRIPTS,
	scriptNamed,
} from "../../../src/voice_loop/scripts/index.js";
import { until } from "../../support/until.js";
import {
	gate,
	HELD_MODEL_TIMEOUT_MS,
	slowModel,
} from "../http/brain_spoken_support.js";
import {
	type BrainFixture,
	createBrainFixture,
} from "../http/brain_support.js";
import { createTestDeps } from "../services/support.js";
import { JUDGE_STEPS, LONG_ANSWER, modelFor } from "./scripted_brain.js";
import { CA, clientAt, listenOn, toolCall } from "./support.js";

let fx: BrainFixture | undefined;
afterEach(async () => {
	await fx?.close();
	fx = undefined;
});

/** A clock that moves 10 ms every time it is read: latency without a wall clock. */
function stepClock(step = 10): () => number {
	let now = 0;
	return () => {
		now += step;
		return now;
	};
}

/** Records the order of the transport calls the robot makes. */
function watched(inner: BrainTransport): {
	transport: BrainTransport;
	calls: string[];
} {
	const calls: string[] = [];
	const note =
		<A extends unknown[], R>(name: string, run: (...args: A) => R) =>
		(...args: A): R => {
			calls.push(name);
			return run(...args);
		};
	return {
		calls,
		transport: {
			startCall: note("startCall", (p, o) => inner.startCall(p, o)),
			input: note("input", (id, i, o) => inner.input(id, i, o)),
			spoken: note("spoken", (id, r, o) => inner.spoken(id, r, o)),
			transferResult: note("transferResult", (id, r, o) =>
				inner.transferResult(id, r, o),
			),
			end: note("end", (id, r, o) => inner.end(id, r, o)),
			healthz: (o) => inner.healthz(o),
			readyz: (o) => inner.readyz(o),
		},
	};
}

async function play(
	script: CallerScript,
	options: {
		llm?: Parameters<typeof createBrainFixture>[0] extends infer O
			? O extends { llm?: infer L }
				? L
				: never
			: never;
		config?: object;
		judge?: boolean;
		report_via?: "spoken" | "input";
		llm_timeout_ms?: number;
		seed?: number;
		/** Runs beside the call, with the transport calls made so far (to open a gate at a known point). */
		during?: (calls: readonly string[]) => Promise<void>;
	} = {},
) {
	const llm = options.llm ?? modelFor(script.name);
	fx = await createBrainFixture({
		llm,
		services: await createTestDeps(options.config ?? CA),
		...(options.llm_timeout_ms === undefined
			? {}
			: { llm_timeout_ms: options.llm_timeout_ms }),
	});
	const app =
		options.judge === true
			? fx.build({ reply_judge: new ScriptedReplyJudge(JUDGE_STEPS) })
			: fx.app;
	const { transport, calls } = watched(clientAt(await listenOn(app)));
	const recorder = new LatencyRecorder();
	const [result] = await Promise.all([
		playScript({ transport, recorder, now: stepClock() }, script, {
			seed: options.seed ?? 1,
			provider: "robot",
			provider_call_id: `${script.name}:test`,
			...(options.report_via === undefined
				? {}
				: { report_via: options.report_via }),
		}),
		options.during?.(calls),
	]);
	const report = buildReport(recorder.snapshot(), {
		model_kind: "scripted",
		generated_at: new Date(0),
		min_samples: 1,
	});
	return { fx, llm, result, calls, recorder, report };
}

const turnsOf = (
	f: BrainFixture,
	callId: string,
	role: "assistant" | "caller",
) =>
	f.deps.db
		.select()
		.from(callTurns)
		.where(eq(callTurns.callId, callId))
		.orderBy(asc(callTurns.seq))
		.then((rows) => rows.filter((r) => r.role === role));
const reports = (transcript: readonly TranscriptEntry[]) =>
	transcript.flatMap((e) => (e.kind === "report" ? [e] : []));
const kinds = (transcript: readonly TranscriptEntry[]) =>
	transcript.map((e) => (e.kind === "brain" ? e.event.type : e.kind));

describe("the harness scripts", () => {
	test("there are seven, each named and described, covering the cases the bake-off needs", () => {
		expect(HARNESS_SCRIPTS.map((s) => s.name)).toEqual([
			"plain_enquiry",
			"barge_in_long_answer",
			"barge_in_mid_stream",
			"phone_number_corrected",
			"silence",
			"dtmf_answer",
			"hangup_mid_turn",
		]);
		for (const script of HARNESS_SCRIPTS)
			expect(script.description.length).toBeGreaterThan(20);
		expect(() => scriptNamed("nope")).toThrow(/unknown script/);
	});
});

describe("a plain enquiry", () => {
	test("every turn is reported as spoken in full BEFORE the next input, then the call is ended", async () => {
		const { result, calls, fx: f } = await play(scriptNamed("plain_enquiry"));
		expect(result.outcome).toBe("completed");
		expect(calls).toEqual([
			"startCall",
			"spoken",
			"input",
			"spoken",
			"input",
			"spoken",
			"end",
		]);
		expect(kinds(result.transcript)).toEqual([
			"call",
			"say",
			"say",
			"say",
			"turn_end",
			"report",
			"caller",
			"say",
			"say",
			"turn_end",
			"report",
			"caller",
			"say",
			"say",
			"turn_end",
			"report",
			"end",
		]);
		expect(reports(result.transcript)).toEqual([
			{
				kind: "report",
				via: "spoken",
				turn_id: "turn-1",
				text: expect.stringMatching(
					/^You're speaking with an automated AI assistant\. .*today\?$/,
				),
				was_interrupted: false,
				result: "accepted",
			},
			{
				kind: "report",
				via: "spoken",
				turn_id: "turn-2",
				text: "We do decks and fences. We also do roofing.",
				was_interrupted: false,
				result: "accepted",
			},
			{
				kind: "report",
				via: "spoken",
				turn_id: "turn-3",
				text: "You're welcome. Goodbye.",
				was_interrupted: false,
				result: "accepted",
			},
		]);
		expect(result.summary).toMatchObject({
			call_id: result.call_id,
			end_reason: "caller_hangup",
		});
		const stored = await turnsOf(f, result.call_id ?? "", "assistant");
		expect(stored.map((t) => t.wasInterrupted)).toEqual([false, false, false]);
	});

	test("latency is taken from the injected clock, beside the brain's own figures", async () => {
		const { recorder, report } = await play(scriptNamed("plain_enquiry"));
		const turns = recorder.snapshot().turns;
		expect(turns.map((t) => t.kind)).toEqual(["greeting", "input", "input"]);
		// The clock is read at send, at the first say and at turn_end: 10 ms apart each.
		for (const turn of turns) {
			expect(turn.client_first_say_ms).toBe(10);
			expect(turn.client_turn_ms).toBe(20);
			expect(turn.brain?.total_ms).toBeGreaterThanOrEqual(0);
		}
		expect(turns[0]?.brain).toMatchObject({ llm_calls: 0, llm_ttft_ms: null });
		expect(turns[1]?.brain).toMatchObject({ llm_calls: 1 });
		expect(report.metrics.client_first_say_ms).toEqual({
			count: 2,
			p50: 10,
			p95: 10,
			max: 10,
		});
		expect(report.metrics.brain_first_sentence_ms.count).toBe(2);
		expect(report.calls).toEqual({
			total: 1,
			completed: 1,
			failed: 0,
			call_limited: 0,
			cut_short: 0,
		});
		expect(report.contract_errors.total).toBe(0);
	});
});

describe("a barge-in during a long answer", () => {
	const script = scriptNamed("barge_in_long_answer");

	test("only the words heard are reported, as interrupted; the brain stores that prefix and the model never sees the rest", async () => {
		const { result, fx: f, llm, report, recorder } = await play(script);
		expect(result.outcome).toBe("completed");
		expect(reports(result.transcript)[1]).toEqual({
			kind: "report",
			via: "spoken",
			turn_id: "turn-2",
			text: "We build decks and fences",
			was_interrupted: true,
			result: "accepted",
		});
		const stored = await turnsOf(f, result.call_id ?? "", "assistant");
		expect(stored[1]).toMatchObject({
			text: "We build decks and fences",
			wasInterrupted: true,
		});
		const requests = (llm as ScriptedLlmClient).requests;
		expect(JSON.stringify(requests[0])).not.toContain("zebra");
		expect(JSON.stringify(requests[1])).toContain("We build decks and fences");
		expect(JSON.stringify(requests[1])).not.toContain("zebra striped quartz");
		expect(LONG_ANSWER).toContain("zebra striped quartz");
		// The second cut-in, on the next answer, after three words.
		expect(reports(result.transcript)[2]).toEqual({
			kind: "report",
			via: "spoken",
			turn_id: "turn-3",
			text: "Of course, I",
			was_interrupted: true,
			result: "accepted",
		});
		expect(stored[2]).toMatchObject({
			text: "Of course, I",
			wasInterrupted: true,
		});
		expect(report.barge_ins).toEqual({ total: 2, outcomes: { accepted: 2 } });
		// Each sent with nothing streaming, and answered one clock step later: idle reports.
		expect(recorder.snapshot().barge_ins).toEqual([
			{ outcome: "accepted", report_ms: 10, when: "idle" },
			{ outcome: "accepted", report_ms: 10, when: "idle" },
		]);
		expect(report.metrics.barge_in_report_idle_ms.count).toBe(2);
		expect(report.metrics.barge_in_mid_stream_wait_ms.count).toBe(0);
		expect(report.false_interruptions).toBe(0);
	});

	test("with the report carried inside the next input the brain stores the same thing, in one request", async () => {
		const {
			result,
			fx: f,
			calls,
			report,
		} = await play(script, { report_via: "input" });
		expect(result.outcome).toBe("completed");
		expect(calls).toEqual([
			"startCall",
			"input",
			"input",
			"input",
			"spoken",
			"end",
		]);
		expect(
			reports(result.transcript).map((r) => [
				r.via,
				r.turn_id,
				r.was_interrupted,
				r.result,
			]),
		).toEqual([
			["input", "turn-1", false, "accepted"],
			["input", "turn-2", true, "accepted"],
			["input", "turn-3", true, "accepted"],
			["spoken", "turn-4", false, "accepted"],
		]);
		const stored = await turnsOf(f, result.call_id ?? "", "assistant");
		expect(stored[1]).toMatchObject({
			text: "We build decks and fences",
			wasInterrupted: true,
		});
		expect(report.barge_ins).toEqual({ total: 2, outcomes: { accepted: 2 } });
		// A carried report makes no round trip of its own: neither measure has a sample.
		expect(report.metrics.barge_in_report_idle_ms.count).toBe(0);
		expect(report.metrics.barge_in_mid_stream_wait_ms.count).toBe(0);
	});
});

describe("a phone number dictated with a distortion", () => {
	const script = scriptNamed("phone_number_corrected");

	test("the brain hears the wrong number, reads it back, the caller corrects it, and only the right number is saved", async () => {
		const { result, fx: f, llm, report } = await play(script, { judge: true });
		expect(result.outcome).toBe("completed");
		const said = result.transcript.flatMap((e) =>
			e.kind === "caller" ? [e] : [],
		);
		expect(said[0]).toMatchObject({
			input: {
				kind: "speech",
				text: "I'm Ana Lima, my number is 416 555 01 15.",
			},
			channel: {
				original: "I'm Ana Lima, my number is 416 555 01 50.",
				seed: expect.any(Number),
				applied: [
					{ kind: "teen_ty", from: "50", to: "15", index: expect.any(Number) },
				],
				skipped: [],
			},
		});
		expect(
			JSON.stringify((llm as ScriptedLlmClient).requests[0]?.messages),
		).toContain("416 555 01 15");
		expect(
			result.transcript.flatMap((e) =>
				e.kind === "read_back_check" ? [e] : [],
			),
		).toEqual([
			{
				kind: "read_back_check",
				step: 1,
				expected_digits: "4165550150",
				heard_digits: "4165550115",
				matched: false,
			},
			{
				kind: "read_back_check",
				step: 1,
				expected_digits: "4165550150",
				heard_digits: "4165550150",
				matched: true,
			},
		]);
		expect(said.slice(1).map((e) => e.input)).toEqual([
			{ kind: "speech", text: "No, it's 416 555 01 50." },
			{ kind: "speech", text: "Yes, that's right." },
		]);
		const saved = await f.deps.db.select().from(contacts);
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({
			fullName: "Ana Lima",
			phoneE164: "+14165550150",
		});
		expect(saved[0]?.phoneVerifiedAt).not.toBeNull();
		expect(report.read_backs).toEqual({
			checked: 1,
			digit_errors: 1,
			right_first_time: 0,
			recovered: 1,
			unrecovered: 0,
		});
		expect(report.distortions).toMatchObject({
			total: 1,
			by_kind: { teen_ty: 1 },
			skipped: 0,
		});
	});

	test("the same seed plays the same call", async () => {
		const first = await play(script, { judge: true, seed: 7 });
		const callers = (t: readonly TranscriptEntry[]) =>
			t.filter((e) => e.kind === "caller");
		const a = callers(first.result.transcript);
		await fx?.close();
		const second = await play(script, { judge: true, seed: 7 });
		expect(callers(second.result.transcript)).toEqual(a);
		expect(second.result.seed).toBe(7);
	});
});

describe("silence", () => {
	test("the brain re-prompts, then hangs up; the robot stops playing and ends the call as the assistant's hang-up", async () => {
		const { result, calls } = await play(scriptNamed("silence"));
		expect(result.outcome).toBe("completed");
		const actions = result.transcript.flatMap((e) =>
			e.kind === "brain" && e.event.type === "action" ? [e.event.action] : [],
		);
		expect(actions).toEqual([{ kind: "hangup" }]);
		expect(
			result.transcript
				.filter((e) => e.kind === "caller")
				.map((e) => (e.kind === "caller" ? e.input.kind : "")),
		).toEqual(["speech", "silence", "silence", "silence"]);
		expect(result.summary?.end_reason).toBe("assistant_hangup");
		expect(calls.at(-1)).toBe("end");
		expect(result.transcript.at(-1)).toEqual({
			kind: "end",
			reason: "assistant_hangup",
		});
	});
});

describe("a keypad answer", () => {
	test("a low-confidence yes commits nothing; keypad 1 does", async () => {
		const { result, fx: f } = await play(scriptNamed("dtmf_answer"));
		expect(result.outcome).toBe("completed");
		expect(
			result.transcript.flatMap((e) => (e.kind === "caller" ? [e.input] : [])),
		).toEqual([
			{
				kind: "speech",
				text: "My name is Dee Example and my number is 416 555 0142.",
			},
			{ kind: "speech", text: "Yes that is right.", confidence: 0.3 },
			{ kind: "dtmf", digits: "1" },
		]);
		const saved = await f.deps.db.select().from(contacts);
		expect(saved[0]).toMatchObject({
			fullName: "Dee Example",
			phoneE164: "+14165550142",
		});
		expect(saved[0]?.phoneVerifiedAt).not.toBeNull();
		const committed = (await f.deps.db.select().from(auditEvents)).filter(
			(a) => a.action === "action_committed",
		);
		expect(JSON.stringify(committed.map((a) => a.data))).toContain("dtmf");
	});
});

const spokenSoFar = (calls: readonly string[]): number =>
	calls.filter((c) => c === "spoken").length;

describe("a cut-in while the brain is still producing the turn", () => {
	test("the harness script: the words heard are reported as interrupted mid-stream, the brain stores that prefix, and the caller's next words are answered", async () => {
		const {
			result,
			fx: f,
			calls,
			report,
			recorder,
		} = await play(scriptNamed("barge_in_mid_stream"));
		expect(result.outcome).toBe("completed");
		// Each cut turn is reported once, mid-stream: no second report before the next input.
		expect(calls).toEqual([
			"startCall",
			"spoken",
			"input",
			"spoken",
			"input",
			"spoken",
			"input",
			"spoken",
			"end",
		]);
		expect(reports(result.transcript)[1]).toEqual({
			kind: "report",
			via: "spoken",
			turn_id: "turn-2",
			text: "We build decks and",
			was_interrupted: true,
			result: "accepted",
		});
		// In the transcript the report stands where it was sent: after the first sentence.
		const order = kinds(result.transcript);
		const at = order.indexOf("caller");
		expect(order.slice(at, at + 6)).toEqual([
			"caller",
			"say",
			"report",
			"say",
			"say",
			"turn_end",
		]);
		const stored = await turnsOf(f, result.call_id ?? "", "assistant");
		expect(stored[1]).toMatchObject({
			text: "We build decks and",
			wasInterrupted: true,
		});
		// The second cut-in, on the next answer: again its first sentence, three words heard.
		expect(reports(result.transcript)[2]).toMatchObject({
			turn_id: "turn-3",
			text: "We cover the",
			was_interrupted: true,
			result: "accepted",
		});
		expect(stored[2]).toMatchObject({
			text: "We cover the",
			wasInterrupted: true,
		});
		expect(stored[3]).toMatchObject({ wasInterrupted: false });
		// Report sent, turn_end read, both settled: two clock steps, and the mid-stream measure.
		expect(recorder.snapshot().barge_ins).toEqual([
			{ outcome: "accepted", report_ms: 20, when: "mid_stream" },
			{ outcome: "accepted", report_ms: 20, when: "mid_stream" },
		]);
		expect(recorder.snapshot().turns[1]).toMatchObject({ client_turn_ms: 30 });
		expect(report.barge_ins).toEqual({ total: 2, outcomes: { accepted: 2 } });
		expect(report.metrics.barge_in_report_idle_ms.count).toBe(0);
		expect(report.metrics.barge_in_mid_stream_wait_ms.count).toBe(2);
		expect(report.contract_errors.total).toBe(0);
	});

	test("with the model held after its first sentence: the report is on its way while the turn is still open, the stream is read on, and nothing else is sent until the turn ends", async () => {
		const held = gate();
		let atRelease: string[] = [];
		const script: CallerScript = {
			name: "cut_in_held",
			description: "test only",
			steps: [
				{
					kind: "barge_in_mid_stream",
					text: "I need a quote.",
					after_says: 1,
					heard_words: 1,
				},
				{ kind: "speech", text: "Hello again?" },
			],
		};
		try {
			const {
				result,
				fx: f,
				calls,
				recorder,
			} = await play(script, {
				// "Sure thing." at once, the rest of the turn only when the gate opens.
				llm: slowModel(held.wait, "Okay then."),
				llm_timeout_ms: HELD_MODEL_TIMEOUT_MS,
				during: async (seen) => {
					// The greeting's report, then the cut-in's: the second is sent mid-stream.
					await until(() => spokenSoFar(seen) === 2);
					atRelease = [...seen];
					held.open();
				},
			});
			expect(atRelease).toEqual(["startCall", "spoken", "input", "spoken"]);
			expect(result.outcome).toBe("completed");
			expect(calls).toEqual([
				"startCall",
				"spoken",
				"input",
				"spoken",
				"input",
				"spoken",
				"end",
			]);
			expect(reports(result.transcript)[1]).toMatchObject({
				turn_id: "turn-2",
				text: "Sure",
				was_interrupted: true,
				result: "accepted",
			});
			const stored = await turnsOf(f, result.call_id ?? "", "assistant");
			expect(stored.map((t) => [t.text, t.wasInterrupted])).toEqual([
				[expect.any(String), false],
				["Sure", true],
				["Okay then.", false],
			]);
			// The caller's words after the cut-in were taken (no 409) and answered.
			const caller = await turnsOf(f, result.call_id ?? "", "caller");
			expect(caller.map((t) => t.text)).toEqual([
				"I need a quote.",
				"Hello again?",
			]);
			expect(recorder.snapshot().barge_ins).toEqual([
				{ outcome: "accepted", report_ms: 20, when: "mid_stream" },
			]);
			expect(recorder.snapshot().contract_errors).toEqual([]);
		} finally {
			held.open();
		}
	});
});

describe("a hang-up mid-turn: report, then end", () => {
	test("the harness script: the sentence heard is reported as interrupted, the brain stores that and not the whole turn, and the call is ended", async () => {
		const {
			result,
			fx: f,
			calls,
			recorder,
		} = await play(scriptNamed("hangup_mid_turn"));
		expect(result.outcome).toBe("completed");
		expect(calls).toEqual([
			"startCall",
			"spoken",
			"input",
			"spoken",
			"input",
			"spoken",
			"end",
		]);
		expect(reports(result.transcript).at(-1)).toEqual({
			kind: "report",
			via: "spoken",
			turn_id: "turn-3",
			text: "It depends on the length.",
			was_interrupted: true,
			result: "accepted",
		});
		expect(kinds(result.transcript).slice(-6)).toEqual([
			"report",
			"say",
			"say",
			"turn_end",
			"hangup",
			"end",
		]);
		expect(result.transcript.at(-2)).toEqual({
			kind: "hangup",
			mid_turn: true,
			after_says: 1,
		});
		const stored = await turnsOf(f, result.call_id ?? "", "assistant");
		// The brain's record of the turn the caller left is what the caller heard of it.
		expect(stored.at(-1)).toMatchObject({
			text: "It depends on the length.",
			wasInterrupted: true,
		});
		expect(recorder.snapshot().hangups).toEqual([{ mid_turn: true }]);
		expect(recorder.snapshot().barge_ins).toEqual([]);
		expect(result.summary).toMatchObject({ end_reason: "caller_hangup" });
	});

	test("with the model held after its first sentence: the report goes out while the turn is open, the turn is read to its end, and only then is the call ended", async () => {
		const held = gate();
		let answered = 0;
		let atRelease: string[] = [];
		const first = slowModel(held.wait);
		try {
			const {
				result,
				fx: f,
				calls,
				recorder,
			} = await play(scriptNamed("hangup_mid_turn"), {
				// The first caller turn is answered at once; the second is held after "Sure thing."
				llm: {
					stream(request, signal) {
						answered += 1;
						return answered === 1
							? new ScriptedLlmClient([
									{
										events: say(
											"Happy to help with a fence. Where is the job?",
										),
									},
								]).stream(request, signal)
							: first.stream(request, signal);
					},
				},
				llm_timeout_ms: HELD_MODEL_TIMEOUT_MS,
				during: async (seen) => {
					await until(() => spokenSoFar(seen) === 3);
					atRelease = [...seen];
					held.open();
				},
			});
			// The third report (the hang-up's) was sent with the turn still open, and no /end yet.
			expect(atRelease).toEqual([
				"startCall",
				"spoken",
				"input",
				"spoken",
				"input",
				"spoken",
			]);
			expect(result.outcome).toBe("completed");
			expect(calls).toEqual([...atRelease, "end"]);
			expect(reports(result.transcript).at(-1)).toMatchObject({
				turn_id: "turn-3",
				text: "Sure thing.",
				was_interrupted: true,
				result: "accepted",
			});
			expect(result.transcript.at(-2)).toEqual({
				kind: "hangup",
				mid_turn: true,
				after_says: 1,
			});
			const stored = await turnsOf(f, result.call_id ?? "", "assistant");
			expect(stored.at(-1)).toMatchObject({
				text: "Sure thing.",
				wasInterrupted: true,
			});
			expect(result.summary).toMatchObject({ end_reason: "caller_hangup" });
			// The turn was read to its end, so it has an end time and the brain's figures.
			expect(recorder.snapshot().turns.at(-1)).toMatchObject({
				kind: "input",
				client_first_say_ms: 10,
				client_turn_ms: 30,
			});
			expect(recorder.snapshot().turns.at(-1)?.brain).not.toBeNull();
		} finally {
			held.open();
		}
	});
});

describe("a transfer", () => {
	const HANDOFF = { ...CA, handoff: { transfer_target_e164: "+12025550123" } };
	const ask: CallerScript["steps"] = [
		{ kind: "speech", text: "I want to speak to a person." },
	];

	test("failed: the result is posted after the turn was reported, the fallback turn is heard and the script goes on", async () => {
		const script: CallerScript = {
			name: "transfer_failed",
			description: "test only",
			transfer_result: "failed",
			steps: [...ask, { kind: "speech", text: "Thanks." }],
		};
		const { result, calls, recorder } = await play(script, {
			config: HANDOFF,
			llm: new ScriptedLlmClient([
				toolCall("transfer_to_human", { reason: "caller_request" }),
				toolCall("request_callback", {
					reason: "Transfer failed; caller wants a person",
				}),
				{ events: say("") },
				{ events: say("You're welcome.") },
			]),
		});
		expect(result.outcome).toBe("completed");
		expect(calls).toEqual([
			"startCall",
			"spoken",
			"input",
			"spoken",
			"transferResult",
			"spoken",
			"input",
			"spoken",
			"end",
		]);
		expect(result.transcript).toContainEqual({
			kind: "transfer_result",
			result: "failed",
		});
		expect(recorder.snapshot().turns.map((t) => t.kind)).toEqual([
			"greeting",
			"input",
			"transfer_result",
			"input",
		]);
		expect(result.summary?.end_reason).toBe("caller_hangup");
	});

	test("connected: the call is ended as transferred and no further step is played", async () => {
		const script: CallerScript = {
			name: "transfer_connected",
			description: "test only",
			transfer_result: "connected",
			steps: [...ask, { kind: "speech", text: "never said" }],
		};
		const { result, calls } = await play(script, {
			config: HANDOFF,
			llm: new ScriptedLlmClient([
				toolCall("transfer_to_human", { reason: "caller_request" }),
			]),
		});
		// "never said" was not played: the script did not reach its point (VLR-21).
		expect(result.outcome).toBe("cut_short");
		expect(result.cut_short).toEqual({
			steps_played: 1,
			steps: 2,
			end_reason: "transferred",
		});
		expect(calls.slice(-3)).toEqual(["spoken", "transferResult", "end"]);
		expect(result.summary?.end_reason).toBe("transferred");
		expect(result.steps_played).toBe(1);
	});
});
