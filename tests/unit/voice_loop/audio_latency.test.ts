// Time to first audio (TTFA) without a paid text-to-speech service, and barge-in kept honest.
// A fake voice adapter with a configurable synthesis delay (DelayedVoice) stands in for TTS;
// TTFA is the time from the caller's request being sent to the first synthesized audio of the
// receptionist's first line of a turn: client_first_say_ms + the synthesis time of that line.
// Out of scope (they need keys): paid TTS, real audio quality, accents and noise on real audio.
//
// Time is a virtual clock: `now()` reads it and `sleep(ms)` waits on it. Nothing waits on the
// wall clock. In a robot run the clock moves only when every promise has settled (setImmediate
// is used to find that point, never to wait for time), so a stream that arrives at once takes no
// virtual time and a synthesis of 5 seconds takes exactly 5 virtual seconds.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { checkImportBoundaries } from "../../../scripts/check_import_boundaries.js";
import { CHECKER_ROOT } from "../../../scripts/import_boundaries/check.js";
import type { VoiceAdapter } from "../../../src/adapters/voice/port.js";
import {
	DelayedVoice,
	recordFirstAudio,
} from "../../../src/voice_loop/audio_latency.js";
import {
	LatencyRecorder,
	summarize,
} from "../../../src/voice_loop/latency_recorder.js";
import {
	buildReport,
	DEFAULT_BARS,
} from "../../../src/voice_loop/latency_report.js";
import { playScript } from "../../../src/voice_loop/robot_caller.js";
import type { CallerStep } from "../../../src/voice_loop/script.js";
import type {
	BrainTransport,
	TurnStream,
} from "../../../src/voice_loop/transport.js";
import type { WireEvent } from "../../../src/voice_loop/wire.js";
import { HELLO, type Stub, script, stub, turn } from "./robot_stub.js";

const AT = new Date("2026-11-29T10:00:00.000Z");
const SIGNAL = new AbortController().signal;
const AUDIO_FILE = "src/voice_loop/audio_latency.ts";

/** Resolves once every promise that can settle now has settled. Waits for no time. */
const idle = (): Promise<void> =>
	new Promise<void>((resolve) => setImmediate(resolve));

/** A virtual clock in milliseconds: `sleep` resolves only when the clock is moved past it. */
class VirtualClock {
	private t = 0;
	private seq = 0;
	private readonly sleepers: { due: number; seq: number; wake: () => void }[] =
		[];

	readonly now = (): number => this.t;

	readonly sleep = (ms: number, _signal?: AbortSignal): Promise<void> =>
		new Promise<void>((wake) => {
			this.sleepers.push({ due: this.t + ms, seq: this.seq++, wake });
		});

	private earliest() {
		return [...this.sleepers].sort((a, b) => a.due - b.due || a.seq - b.seq)[0];
	}

	private wake(sleeper: { due: number; seq: number; wake: () => void }): void {
		this.sleepers.splice(this.sleepers.indexOf(sleeper), 1);
		this.t = Math.max(this.t, sleeper.due);
		sleeper.wake();
	}

	/** Moves the clock forward by `ms`, waking every sleeper due by then, in order. */
	async advance(ms: number): Promise<void> {
		const until = this.t + ms;
		for (;;) {
			await idle();
			const next = this.earliest();
			if (next === undefined || next.due > until) break;
			this.wake(next);
		}
		this.t = until;
		await idle();
	}

	/** Moves the clock to the earliest sleeper and wakes it; false when nothing sleeps. */
	fire(): boolean {
		const next = this.earliest();
		if (next === undefined) return false;
		this.wake(next);
		return true;
	}
}

/** Runs `run` to its end on the virtual clock: time moves only when nothing else can happen. */
async function drive<T>(clock: VirtualClock, run: Promise<T>): Promise<T> {
	let done = false;
	const settled = run.finally(() => {
		done = true;
	});
	for (let i = 0; i < 1000; i += 1) {
		await idle();
		if (done) return settled;
		if (!clock.fire()) {
			await idle();
			if (done) return settled;
			throw new Error("the run is stuck: nothing sleeps and it has not ended");
		}
	}
	throw new Error("the run did not end within 1000 wake-ups");
}

describe("DelayedVoice: a voice adapter whose only cost is a delay on the injected clock", () => {
	test("it is a VoiceAdapter: synthesize resolves only after synthesizeMs, with non-empty bytes", async () => {
		const clock = new VirtualClock();
		const voice: VoiceAdapter = new DelayedVoice({ synthesizeMs: 250, clock });
		let bytes: Uint8Array | undefined;
		const done = voice
			.synthesize({ text: "Hello, this is the office.", signal: SIGNAL })
			.then((b) => {
				bytes = b;
			});
		await clock.advance(249);
		expect(bytes).toBeUndefined();
		await clock.advance(1);
		await done;
		expect(bytes).toBeInstanceOf(Uint8Array);
		expect(bytes?.length).toBeGreaterThan(0);
		expect(clock.now()).toBe(250);
	});

	test("a delay function is called with the text, so a long line can be slower than a short one", async () => {
		const clock = new VirtualClock();
		const asked: string[] = [];
		const voice = new DelayedVoice({
			synthesizeMs: (text) => {
				asked.push(text);
				return text.length * 100;
			},
			clock,
		});
		const doneAt: Record<string, number> = {};
		const short = "Hi.";
		const long = "A much longer line.";
		const both = Promise.all(
			[short, long].map((text) =>
				voice.synthesize({ text, signal: SIGNAL }).then(() => {
					doneAt[text] = clock.now();
				}),
			),
		);
		await clock.advance(299);
		expect(doneAt).toEqual({});
		await clock.advance(1);
		expect(doneAt).toEqual({ [short]: 300 });
		await clock.advance(long.length * 100 - 300 - 1);
		expect(doneAt[long]).toBeUndefined();
		await clock.advance(1);
		await both;
		expect(doneAt).toEqual({ [short]: 300, [long]: long.length * 100 });
		expect(asked).toEqual([short, long]);
	});

	test("transcribe resolves only after transcribeMs, with a string", async () => {
		const clock = new VirtualClock();
		const voice = new DelayedVoice({
			synthesizeMs: 0,
			transcribeMs: 80,
			clock,
		});
		const made = voice.synthesize({ text: "Yes.", signal: SIGNAL });
		await clock.advance(0);
		const audio = await made;
		let heard: string | undefined;
		const done = voice.transcribe({ audio, signal: SIGNAL }).then((text) => {
			heard = text;
		});
		await clock.advance(79);
		expect(heard).toBeUndefined();
		await clock.advance(1);
		await done;
		expect(typeof heard).toBe("string");
	});

	test("the bytes are deterministic: the same text gives the same bytes, from one adapter or another", async () => {
		const clock = new VirtualClock();
		const a = new DelayedVoice({ synthesizeMs: 0, clock });
		const b = new DelayedVoice({ synthesizeMs: 0, clock });
		const runs = [
			a.synthesize({ text: "Same words.", signal: SIGNAL }),
			a.synthesize({ text: "Same words.", signal: SIGNAL }),
			b.synthesize({ text: "Same words.", signal: SIGNAL }),
		];
		await clock.advance(0);
		const [first, again, other] = await Promise.all(runs);
		expect(first?.length).toBeGreaterThan(0);
		expect(again).toEqual(first);
		expect(other).toEqual(first);
	});
});

/** A recorder whose other bars all pass, so the verdict turns on first_audio alone. */
function passingRecorder(): LatencyRecorder {
	const r = new LatencyRecorder();
	r.recordCall({ script: "a", completed: true });
	r.recordTurn({
		script: "a",
		kind: "input",
		client_first_say_ms: 100,
		client_turn_ms: 150,
		brain: null,
	});
	r.recordBargeIn({ outcome: "accepted", report_ms: 12, when: "idle" });
	return r;
}

const SAMPLES = [
	{ first_say_ms: 400, synth_ms: 300 },
	{ first_say_ms: 500, synth_ms: 300 },
	{ first_say_ms: 600, synth_ms: 900 },
	{ first_say_ms: 700, synth_ms: 300 },
	{ first_say_ms: 800, synth_ms: 300 },
];
// first_audio_ms = first_say_ms + synth_ms: 700, 800, 1500, 1000, 1100.
const FIRST_AUDIO = [700, 800, 1500, 1000, 1100];

describe("recordFirstAudio and the report's first_audio figures and bar", () => {
	const recorded = (): LatencyRecorder => {
		const r = passingRecorder();
		for (const sample of SAMPLES) recordFirstAudio(r, sample);
		return r;
	};
	const report = (bars?: typeof DEFAULT_BARS) =>
		buildReport(recorded().snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
			...(bars === undefined ? {} : { bars }),
		});
	const firstAudioCheck = (r: ReturnType<typeof report>) =>
		r.verdict.checks.find((c) => c.name === "first_audio_p95_ms");

	test("first_audio_ms is summarised with the same nearest-rank percentiles as first_say: p50 1000, p95 1500", () => {
		const metrics = report().metrics as Record<string, unknown>;
		expect(metrics.first_audio_ms).toEqual(summarize(FIRST_AUDIO));
		expect(metrics.first_audio_ms).toEqual({
			count: 5,
			p50: 1000,
			p95: 1500,
			max: 1500,
		});
		// first_say is untouched by the audio samples.
		expect(report().metrics.client_first_say_ms).toEqual(summarize([100]));
	});

	test("the default bar first_audio_p95_ms is 2000, and the run passes under it", () => {
		expect(
			(DEFAULT_BARS as unknown as Record<string, unknown>).first_audio_p95_ms,
		).toBe(2000);
		const r = report();
		expect(firstAudioCheck(r)).toMatchObject({
			name: "first_audio_p95_ms",
			limit: 2000,
			observed: 1500,
			count: 5,
			result: "pass",
		});
		expect(r.verdict.pass).toBe(true);
	});

	test("the bar is 'under', like every latency bar: a p95 equal to the limit fails, one below it passes", () => {
		const at = (limit: number) =>
			report({
				...DEFAULT_BARS,
				first_audio_p95_ms: limit,
			} as typeof DEFAULT_BARS);
		const exactly = at(1500);
		expect(firstAudioCheck(exactly)).toEqual({
			name: "first_audio_p95_ms",
			limit: 1500,
			limit_is: "under",
			observed: 1500,
			count: 5,
			result: "fail",
		});
		expect(exactly.verdict.pass).toBe(false);
		expect(
			exactly.verdict.checks
				.filter((c) => c.result === "fail")
				.map((c) => c.name),
		).toEqual(["first_audio_p95_ms"]);
		const above = at(1501);
		expect(firstAudioCheck(above)).toMatchObject({
			limit: 1501,
			limit_is: "under",
			observed: 1500,
			result: "pass",
		});
		expect(above.verdict.pass).toBe(true);
	});

	test("a text-only run with no audio samples is not failed by the audio bar (no failure, no no_data)", () => {
		const r = buildReport(passingRecorder().snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		});
		const audio = r.verdict.checks.filter(
			(c) => c.name === "first_audio_p95_ms",
		);
		expect(audio.length).toBeLessThanOrEqual(1);
		expect(audio.every((c) => c.result === "not_judged")).toBe(true);
		expect(r.verdict.pass).toBe(true);
	});

	test("a broken clock is refused where it is recorded: a negative or non-finite duration is a RangeError and records nothing", () => {
		const r = new LatencyRecorder();
		expect(() =>
			recordFirstAudio(r, { first_say_ms: -1, synth_ms: 300 }),
		).toThrow(RangeError);
		expect(() =>
			recordFirstAudio(r, { first_say_ms: 400, synth_ms: Number.NaN }),
		).toThrow(RangeError);
		expect(() =>
			recordFirstAudio(r, {
				first_say_ms: 400,
				synth_ms: Number.POSITIVE_INFINITY,
			}),
		).toThrow(RangeError);
		const metrics = buildReport(r.snapshot(), {
			model_kind: "live",
			generated_at: AT,
			min_samples: 1,
		}).metrics as Record<string, { count: number } | undefined>;
		expect(metrics.first_audio_ms?.count ?? 0).toBe(0);
	});
});

/** How long the stub's `/spoken` answer takes, on the virtual clock. */
const SPOKEN_MS = 40;

/** The stub's transport, with each turn's stream starting `delays[n]` ms after it is opened. */
function withDelays(
	s: Stub,
	clock: VirtualClock,
	delays: readonly number[],
): BrainTransport {
	let n = 0;
	const later = (stream: TurnStream): TurnStream => {
		const ms = delays[n] ?? 0;
		n += 1;
		return (async function* (): AsyncGenerator<WireEvent> {
			await clock.sleep(ms);
			yield* stream;
		})();
	};
	return {
		...s.transport,
		async startCall(params, options) {
			const started = await s.transport.startCall(params, options);
			return { ...started, events: later(started.events) };
		},
		async input(id, input, options) {
			return later(await s.transport.input(id, input, options));
		},
	};
}

/**
 * Plays `steps` against `turns` on a virtual clock. With `voice`, a DelayedVoice on the same
 * clock is given to the robot caller as `deps.voice` (the option the implementer adds).
 */
async function run(options: {
	readonly turns: readonly (readonly WireEvent[])[];
	readonly steps: readonly CallerStep[];
	readonly delays: readonly number[];
	readonly voice?: (clock: VirtualClock) => DelayedVoice;
}) {
	const clock = new VirtualClock();
	const s = stub({
		turns: options.turns,
		spoken: () => clock.sleep(SPOKEN_MS),
	});
	const recorder = new LatencyRecorder();
	const voice = options.voice?.(clock);
	const result = await drive(
		clock,
		playScript(
			{
				transport: withDelays(s, clock, options.delays),
				recorder,
				now: clock.now,
				...(voice === undefined ? {} : { voice }),
			},
			script(...options.steps),
			{ seed: 3, provider: "p", provider_call_id: "c" },
		),
	);
	const data = recorder.snapshot();
	const report = buildReport(data, {
		model_kind: "live",
		generated_at: AT,
		min_samples: 1,
	});
	return { s, result, data, report };
}

describe("a robot-caller run with DelayedVoice given as deps.voice", () => {
	const TURNS = [
		turn(1, "Hi."),
		turn(
			2,
			"Sure thing.",
			"A much longer second sentence that takes a good while to say.",
		),
		turn(3, "Okay."),
	];
	const STEPS: CallerStep[] = [HELLO, { kind: "speech", text: "Thanks." }];
	const DELAYS = [100, 200, 300];
	const byLength = (asked: string[]) => (clock: VirtualClock) =>
		new DelayedVoice({
			synthesizeMs: (text) => {
				asked.push(text);
				return text.length * 10;
			},
			clock,
		});

	test("one first_audio_ms sample per turn, from that turn's first line: first_say_ms + the synthesis of the first line", async () => {
		const asked: string[] = [];
		const { result, data, report } = await run({
			turns: TURNS,
			steps: STEPS,
			delays: DELAYS,
			voice: byLength(asked),
		});
		expect(result.outcome).toBe("completed");
		// Each turn's first line was synthesized.
		expect(asked).toEqual(
			expect.arrayContaining(["Hi.", "Sure thing.", "Okay."]),
		);
		// first_say: 100 (greeting), 200, 300. Synthesis of the first line at 10 ms a character:
		// "Hi." 30, "Sure thing." 110, "Okay." 50. So first audio: 130, 310, 350; nearest-rank
		// p50 of three is the second smallest. The long second sentence (630 ms) is in no sample.
		// The last turn's synthesis (50 ms) outlasts its report (40 ms): the run still waits for it.
		const metrics = report.metrics as Record<string, unknown>;
		expect(metrics.first_audio_ms).toEqual(summarize([130, 310, 350]));
		expect(metrics.first_audio_ms).toEqual({
			count: 3,
			p50: 310,
			p95: 350,
			max: 350,
		});
		// Synthesis is measured on its own: the brain's first-say figures are unchanged.
		expect(data.turns.map((t) => [t.kind, t.client_first_say_ms])).toEqual([
			["greeting", 100],
			["input", 200],
			["input", 300],
		]);
	});

	test("without a voice the run is the text run it is today: the same turns and no audio samples", async () => {
		const asked: string[] = [];
		const withVoice = await run({
			turns: TURNS,
			steps: STEPS,
			delays: DELAYS,
			voice: byLength(asked),
		});
		const without = await run({ turns: TURNS, steps: STEPS, delays: DELAYS });
		expect(without.result.outcome).toBe("completed");
		expect(withVoice.data.turns).toEqual(without.data.turns);
		expect(withVoice.s.reports).toEqual(without.s.reports);
		const metrics = without.report.metrics as Record<
			string,
			{ count: number } | undefined
		>;
		expect(metrics.first_audio_ms?.count ?? 0).toBe(0);
	});

	test("barge-in samples are the same when synthesis is slow: a barge-in never waits for synthesis", async () => {
		// Step 0 hears turn 2; step 1 cuts in on turn 2 after two of its four words (idle report);
		// step 2 cuts in on turn 4 while it streams, after its second line, having heard three
		// words (mid-stream report); step 3 hears turn 5. Each report's answer takes 40 ms.
		const turns = [
			turn(1, "Hi."),
			turn(2, "One two three four."),
			turn(3, "Okay."),
			turn(4, "Alpha beta gamma.", "Delta epsilon.", "Zeta."),
			turn(5, "Yes?"),
		];
		const steps: CallerStep[] = [
			HELLO,
			{ kind: "barge_in", heard_words: 2, text: "Wait." },
			{
				kind: "barge_in_mid_stream",
				text: "Tell me more.",
				after_says: 2,
				heard_words: 3,
			},
			{ kind: "speech", text: "Bye." },
		];
		const delays = [50, 50, 50, 50, 50];
		const without = await run({ turns, steps, delays });
		const fast = await run({
			turns,
			steps,
			delays,
			voice: (clock) => new DelayedVoice({ synthesizeMs: 0, clock }),
		});
		const slow = await run({
			turns,
			steps,
			delays,
			voice: (clock) => new DelayedVoice({ synthesizeMs: 5000, clock }),
		});
		const expected = [
			{ outcome: "accepted", report_ms: SPOKEN_MS, when: "idle" },
			{ outcome: "accepted", report_ms: SPOKEN_MS, when: "mid_stream" },
		];
		for (const r of [without, fast, slow]) {
			expect(r.result.outcome).toBe("completed");
			expect(r.data.barge_ins).toEqual(expected);
			expect(r.s.reports).toEqual(without.s.reports);
		}
		expect(slow.report.metrics.barge_in_report_idle_ms).toEqual(
			without.report.metrics.barge_in_report_idle_ms,
		);
		expect(slow.report.metrics.barge_in_mid_stream_wait_ms).toEqual(
			without.report.metrics.barge_in_mid_stream_wait_ms,
		);
		// The slow voice did run: its first audio is 5 s after each first line.
		const metrics = slow.report.metrics as Record<
			string,
			{ count: number; max: number | null } | undefined
		>;
		expect(metrics.first_audio_ms?.count).toBeGreaterThan(0);
		expect(metrics.first_audio_ms?.max).toBe(5050);
	});
});

describe("the module stays inside the voice harness's boundary", () => {
	test("src/voice_loop/audio_latency.ts exists and the repo's boundary check finds nothing in or about it", () => {
		expect(existsSync(join(CHECKER_ROOT, AUDIO_FILE))).toBe(true);
		const found = checkImportBoundaries(CHECKER_ROOT).filter(
			(v) => v.file === AUDIO_FILE || v.imported === AUDIO_FILE,
		);
		expect(found).toEqual([]);
	});

	test("it imports only its own folder, Node built-ins and zod: no adapter, no vendor SDK, not ElevenLabs or Voicebox", () => {
		const source = readFileSync(join(CHECKER_ROOT, AUDIO_FILE), "utf8");
		const specifiers = [
			...source.matchAll(
				/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g,
			),
		].map((m) => m[1] as string);
		for (const spec of specifiers) {
			expect(
				spec.startsWith("./") || spec.startsWith("node:") || spec === "zod",
				spec,
			).toBe(true);
			expect(spec).not.toMatch(/adapters|elevenlabs|voicebox/);
		}
	});
});
