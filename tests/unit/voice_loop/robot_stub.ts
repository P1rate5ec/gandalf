// A stub BrainTransport and a stepping clock for the robot caller's unit tests: streams of wire
// events the test chooses, every call recorded, no network.
import type {
	BrainTransport,
	CallerInput,
	SpokenReport,
	StartCallParams,
	TurnStream,
} from "../../../src/voice_loop/brain_client.js";
import { LatencyRecorder } from "../../../src/voice_loop/latency_recorder.js";
import {
	type PlayOptions,
	playScript,
} from "../../../src/voice_loop/robot_caller.js";
import type {
	CallerScript,
	CallerStep,
} from "../../../src/voice_loop/script.js";
import type { CallSummary, WireEvent } from "../../../src/voice_loop/wire.js";

export const ID = "00000000-0000-4000-8000-000000000001";
export const METRICS = {
	llm_ttft_ms: 1,
	first_sentence_ms: 2,
	tool_ms: 0,
	llm_calls: 1,
	total_ms: 3,
};
export const say = (turn: number, text: string): WireEvent => ({
	type: "say",
	turn_id: `turn-${turn}`,
	text,
});
export const end = (turn: number): WireEvent => ({
	type: "turn_end",
	turn_id: `turn-${turn}`,
	expect: "open",
	metrics: METRICS,
});
export const turn = (n: number, ...texts: string[]): WireEvent[] => [
	...texts.map((t) => say(n, t)),
	end(n),
];

/**
 * A stream of the given events; a thrown value in the list fails the stream at that point.
 * `onYield` is told of each event as it is handed over.
 */
export function streamOf(
	items: readonly (WireEvent | Error)[],
	onYield: (event: WireEvent) => void = () => {},
): TurnStream {
	async function* run(): AsyncGenerator<WireEvent> {
		for (const item of items) {
			if (item instanceof Error) throw item;
			onYield(item);
			yield item;
		}
	}
	return run();
}

export interface Stub {
	transport: BrainTransport;
	calls: string[];
	/** What each call was started with. */
	starts: StartCallParams[];
	inputs: { input: CallerInput; spoken?: SpokenReport }[];
	reports: SpokenReport[];
	ends: string[];
}

export function stub(options: {
	resumed?: boolean;
	turns: readonly (readonly (WireEvent | Error)[] | Error)[];
	/** May throw (a refusal) or return a promise the answer waits for. */
	spoken?: (report: SpokenReport) => void | Promise<void>;
	end?: () => CallSummary;
	/** Also records each event's type in `calls` as it is read, so order can be asserted. */
	trace?: boolean;
	onTrace?: (type: WireEvent["type"], turn_id: string | undefined) => void;
}): Stub {
	const queue = [...options.turns];
	const out: Stub = {
		calls: [],
		starts: [],
		inputs: [],
		reports: [],
		ends: [],
		transport: undefined as never,
	};
	const next = (): TurnStream => {
		const item = queue.shift();
		if (item === undefined) throw new Error("the stub has no more turns");
		if (item instanceof Error) throw item;
		return streamOf(item, (event) => {
			if (options.trace === true) out.calls.push(event.type);
			options.onTrace?.(
				event.type,
				"turn_id" in event ? event.turn_id : undefined,
			);
		});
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
		async startCall(params) {
			out.calls.push("startCall");
			out.starts.push({ ...params });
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
			await options.spoken?.(report);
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

export const script = (...steps: CallerStep[]): CallerScript => ({
	name: "unit",
	description: "unit",
	steps,
});
export const HELLO: CallerStep = { kind: "speech", text: "Hello." };

export async function play(
	s: Stub,
	sc: CallerScript,
	report_via?: "spoken" | "input",
	extra: Partial<PlayOptions> = {},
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
			...extra,
		},
	);
	return { result, data: recorder.snapshot() };
}
