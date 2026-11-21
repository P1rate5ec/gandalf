// The order of one streamed turn (review VLR-1). The brain sends exactly one turn per stream and
// ends it with `turn_end` or its `error` line (src/receptionist/call_session.ts runTurn,
// src/http/brain/ndjson.ts), so anything else is a contract error: a stream cut at a line
// boundary, a second turn, a line after the end, a refusal line nobody asked for.
import { describe, expect, test } from "vitest";
import type { TurnStream } from "../../../src/voice_loop/brain_client.js";
import { BrainContractError } from "../../../src/voice_loop/errors.js";
import {
	BrainStreamFailed,
	type HeardTurn,
	listen,
	newHeard,
} from "../../../src/voice_loop/turn_listener.js";
import type { WireEvent } from "../../../src/voice_loop/wire.js";
import { end, say, turn } from "./robot_stub.js";

const VOICEMAIL: WireEvent = { type: "action", action: { kind: "voicemail" } };
const REFUSED: WireEvent = {
	type: "spoken_report_refused",
	code: "not_a_prefix",
};

function streamOf(events: readonly WireEvent[]): {
	stream: TurnStream;
	read: () => number;
} {
	let read = 0;
	async function* run(): AsyncGenerator<WireEvent> {
		for (const event of events) {
			read += 1;
			yield event;
		}
	}
	return { stream: run(), read: () => read };
}

async function hear(
	events: readonly WireEvent[],
	options: {
		carried_report?: boolean;
		interrupt?: { after_says: number; run: (turn: HeardTurn) => void };
	} = {},
) {
	const heard = newHeard();
	const seen: WireEvent[] = [];
	let now = 0;
	const { stream, read } = streamOf(events);
	let error: unknown;
	try {
		await listen(stream, heard, {
			now: () => (now += 10),
			sent: 0,
			carried_report: options.carried_report === true,
			...(options.interrupt === undefined
				? {}
				: { interrupt: options.interrupt }),
			onEvent: (event) => seen.push(event),
		});
	} catch (caught) {
		error = caught;
	}
	return { heard, seen, error, read: read() };
}

const contract = (reason: string) =>
	expect.objectContaining({ name: "BrainContractError", reason });

describe("a turn as the brain sends it", () => {
	test("sentences, an action, then turn_end: one turn heard, timed at its first sentence and at its end", async () => {
		const { heard, error, seen } = await hear([
			say(2, "One."),
			say(2, "Two."),
			VOICEMAIL,
			end(2),
		]);
		expect(error).toBeUndefined();
		expect(heard.turn).toEqual({ turn_id: "turn-2", says: ["One.", "Two."] });
		expect(heard.actions).toEqual([{ kind: "voicemail" }]);
		expect(heard.first_say_ms).toBe(10);
		expect(heard.turn_ms).toBe(20);
		expect(heard.metrics).toMatchObject({ total_ms: 3 });
		expect(seen).toHaveLength(4);
	});

	test("a turn that says nothing is a turn: turn_end alone is in order", async () => {
		const { heard, error } = await hear([end(4)]);
		expect(error).toBeUndefined();
		expect(heard.turn).toBeNull();
		expect(heard.turn_ms).toBe(10);
	});

	test("the brain's error line ends the turn as failed, and is not a contract error", async () => {
		const { error, heard } = await hear([
			say(2, "One."),
			{ type: "error", code: "internal_error" },
		]);
		expect(error).toBeInstanceOf(BrainStreamFailed);
		expect(error).not.toBeInstanceOf(BrainContractError);
		expect(heard.turn_ms).toBeNull();
	});
});

describe("a stream that is cut", () => {
	test("one sentence and a clean end, no turn_end: missing_turn_end", async () => {
		const { error, heard } = await hear([say(2, "One.")]);
		expect(error).toEqual(contract("missing_turn_end"));
		// What was heard before the cut is kept.
		expect(heard.turn).toEqual({ turn_id: "turn-2", says: ["One."] });
		expect(heard.turn_ms).toBeNull();
	});

	test("no line at all: missing_turn_end", async () => {
		expect((await hear([])).error).toEqual(contract("missing_turn_end"));
	});

	test("an action and then the end of the stream: missing_turn_end", async () => {
		expect((await hear([say(2, "One."), VOICEMAIL])).error).toEqual(
			contract("missing_turn_end"),
		);
	});
});

describe("a stream out of order", () => {
	test.each([
		["a sentence", say(2, "Late.")],
		["an action", VOICEMAIL],
		["a second turn_end", end(2)],
		["an error line", { type: "error", code: "internal_error" } as WireEvent],
	])(
		"%s after turn_end: unexpected_event, and nothing further is read",
		async (_name, late) => {
			const { error, read } = await hear([
				...turn(2, "One."),
				late,
				say(2, "Never read."),
			]);
			expect(error).toEqual(contract("unexpected_event"));
			expect(read).toBe(3);
		},
	);

	test("turn_end for another turn than the one that spoke: unexpected_event", async () => {
		const { error, heard } = await hear([say(2, "One."), end(3)]);
		expect(error).toEqual(contract("unexpected_event"));
		expect(heard.turn_ms).toBeNull();
		expect(heard.metrics).toBeNull();
	});

	test("a sentence under a second turn id: unexpected_event (one stream holds one turn)", async () => {
		const { error, heard } = await hear([
			say(2, "One."),
			say(3, "Two."),
			end(3),
		]);
		expect(error).toEqual(contract("unexpected_event"));
		expect(heard.turn).toEqual({ turn_id: "turn-2", says: ["One."] });
	});

	test("a call line inside a turn: unexpected_event", async () => {
		const { error } = await hear([
			{ type: "call", call_id: "00000000-0000-4000-8000-000000000001" },
			...turn(2, "One."),
		]);
		expect(error).toEqual(contract("unexpected_event"));
	});
});

describe("the line that says a carried report was dropped", () => {
	test("first, on an input that carried a report: the report is settled as refused and the turn goes on", async () => {
		const { error, heard } = await hear([REFUSED, ...turn(2, "One.")], {
			carried_report: true,
		});
		expect(error).toBeUndefined();
		expect(heard.carried).toBe("spoken_not_a_prefix");
		expect(heard.turn_ms).not.toBeNull();
	});

	test("on a turn that carried no report: unexpected_event", async () => {
		const { error, heard } = await hear([REFUSED, ...turn(2, "One.")]);
		expect(error).toEqual(contract("unexpected_event"));
		expect(heard.carried).toBe("accepted");
	});

	test("anywhere but first, even when a report was carried: unexpected_event", async () => {
		const { error } = await hear([say(2, "One."), REFUSED, end(2)], {
			carried_report: true,
		});
		expect(error).toEqual(contract("unexpected_event"));
	});
});

describe("an interruption while the turn is still coming", () => {
	test("the hook runs once, when that many sentences have arrived, with what was heard so far; the stream is read on to turn_end", async () => {
		const at: { says: string[]; read: number }[] = [];
		let read = () => 0;
		const events = turn(2, "One.", "Two.", "Three.");
		const heard = newHeard();
		let now = 0;
		const source = streamOf(events);
		read = source.read;
		await listen(source.stream, heard, {
			now: () => (now += 10),
			sent: 0,
			carried_report: false,
			interrupt: {
				after_says: 2,
				run: (t) => at.push({ says: [...t.says], read: read() }),
			},
			onEvent: () => {},
		});
		expect(at).toEqual([{ says: ["One.", "Two."], read: 2 }]);
		expect(heard.turn?.says).toEqual(["One.", "Two.", "Three."]);
		expect(heard.turn_ms).not.toBeNull();
	});

	test("a turn with fewer sentences than that never runs the hook", async () => {
		let ran = 0;
		const { error } = await hear(turn(2, "One."), {
			interrupt: { after_says: 2, run: () => ran++ },
		});
		expect(error).toBeUndefined();
		expect(ran).toBe(0);
	});
});
