// Task 13b Part D (carried in from wave 1): when a driver sends caller input before the
// greeting and the greeting fails (a non-outage error, or the database is down), that first
// input is screened for an emergency exactly as any input is (the emergency script comes
// before the apology line) and kept, card-redacted, in the spooled record's transcript.
// Nothing else about the greeting-failure path changes.
// Part B (log half): the spool-mode warning names the reason code, not an outage.
// Part G: the greeting_failed and finalize_failed warnings record the error's class name
// (a wrapped driver error is not "Error"), never its message.
import { DrizzleQueryError } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { SentenceSplitter } from "../../../src/domain/safety/index.js";
import { LINES } from "../../../src/receptionist/lines.js";
import type { SessionLogger } from "../../../src/receptionist/types.js";
import type * as CallsModule from "../../../src/services/calls.js";
import { endCall, startCall } from "../../../src/services/calls.js";
import { CALLER, collect, type Harness, openSession, said } from "./support.js";

vi.mock("../../../src/services/calls.js", async (importActual) => {
	const actual = await importActual<typeof CallsModule>();
	return {
		...actual,
		startCall: vi.fn(actual.startCall),
		endCall: vi.fn(actual.endCall),
	};
});

const DISCLOSURE = "You're speaking with an automated AI assistant.";
const SPOOL_TAIL = [LINES.spool_apology, LINES.fallback_ask_name];
const ORDINARY = "I need a quote for a new roof";
const EMERGENCY = "there's a fire in the kitchen";
/** A Luhn-valid test card number (Visa test range); never a real card. */
const CARD = "4111 1111 1111 1111";
const CARD_INPUT = `my card is ${CARD} for the deposit`;

let h: Harness | undefined;
afterEach(async () => {
	vi.mocked(startCall).mockReset();
	vi.mocked(endCall).mockReset();
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

interface Recorded {
	level: string;
	args: unknown[];
}

function recordingLogger(): { logger: SessionLogger; recorded: Recorded[] } {
	const recorded: Recorded[] = [];
	const record =
		(level: string) =>
		(...args: unknown[]) => {
			recorded.push({ level, args });
		};
	const sink = {
		warn: record("warn"),
		info: record("info"),
		error: record("error"),
		debug: record("debug"),
	};
	return { logger: sink, recorded };
}

function warnsOf(recorded: Recorded[], event: string): Recorded[] {
	return recorded.filter(
		(r) =>
			r.level === "warn" &&
			(r.args[0] as { event?: unknown } | undefined)?.event === event,
	);
}

function emergencyScript(harness: Harness): string[] {
	const splitter = new SentenceSplitter();
	return [
		...splitter.push(harness.config.emergency.script_text),
		...splitter.flush(),
	];
}

function nonOutage(): Error {
	return new Error("relation exploded");
}

/** A wrapped driver error: its `name` is "Error"; its message carries the query and a caller value. */
function wrappedDriverError(): Error {
	return new DrizzleQueryError(
		"insert into calls values ($1)",
		[CALLER],
		new Error("driver said no"),
	);
}

function callerTurns(harness: Harness): string[] {
	return (harness.spool.records[0]?.turns ?? [])
		.filter((t) => t.role === "caller")
		.map((t) => t.text);
}

/** The emergency script is spoken whole, after the disclosure and before the apology line. */
function expectEmergencyBeforeApology(harness: Harness, spoken: string[]) {
	const script = emergencyScript(harness);
	expect(spoken[0]).toBe(DISCLOSURE);
	const start = spoken.indexOf(script[0] ?? "");
	expect(start).toBeGreaterThan(0);
	expect(spoken.slice(start, start + script.length)).toEqual(script);
	const apology = spoken.indexOf(LINES.spool_apology);
	expect(apology).toBeGreaterThan(start + script.length - 1);
	expect(spoken.slice(-2)).toEqual(SPOOL_TAIL);
}

describe("the first input is kept and screened when the greeting fails inside handleInput (Task 13b Part D)", () => {
	test("an ordinary first input appears in the spool record; the spoken path is unchanged", async () => {
		h = await openSession();
		vi.mocked(startCall).mockRejectedValueOnce(nonOutage());
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: ORDINARY }),
		);
		expect(said(events)).toEqual([DISCLOSURE, ...SPOOL_TAIL]);
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("greeting_failed");
		expect(callerTurns(h)).toEqual([ORDINARY]);
		expect(h.scripted.requests).toHaveLength(0);
	});

	test("an emergency phrase as the first input gets the emergency script before the apology", async () => {
		h = await openSession();
		vi.mocked(startCall).mockRejectedValueOnce(nonOutage());
		const spoken = said(
			await collect(h.session.handleInput({ kind: "speech", text: EMERGENCY })),
		);
		expectEmergencyBeforeApology(h, spoken);
		expect(h.scripted.requests).toHaveLength(0);
		// First hit only, exactly as on any call: a later emergency phrase gets no second script.
		const later = said(
			await collect(
				h.session.handleInput({
					kind: "speech",
					text: "the fire is spreading",
				}),
			),
		);
		expect(later).not.toContain(emergencyScript(h)[0]);
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(true);
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("greeting_failed");
		expect(callerTurns(h)[0]).toBe(EMERGENCY);
	});

	test("with the database down, an emergency first input still gets the emergency script at once", async () => {
		h = await openSession();
		h.outage.goDown();
		const spoken = said(
			await collect(h.session.handleInput({ kind: "speech", text: EMERGENCY })),
		);
		expectEmergencyBeforeApology(h, spoken);
		expect(h.scripted.requests).toHaveLength(0);
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(true);
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("database_unavailable");
		expect(callerTurns(h)).toEqual([EMERGENCY]);
	});

	test("a card number in the first input is redacted in the spool record", async () => {
		h = await openSession();
		vi.mocked(startCall).mockRejectedValueOnce(nonOutage());
		expect(
			said(
				await collect(
					h.session.handleInput({ kind: "speech", text: CARD_INPUT }),
				),
			),
		).toEqual([DISCLOSURE, ...SPOOL_TAIL]);
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		const kept = callerTurns(h);
		expect(kept).toHaveLength(1);
		expect(kept[0]).toContain("for the deposit");
		const json = JSON.stringify(h.spool.records[0]);
		expect(json).not.toContain(CARD);
		expect(json).not.toContain(CARD.replace(/ /g, ""));
		expect(json).not.toContain("1111 1111");
	});
});

describe("the spool-mode warning names the reason code (Task 13b Part B, log line)", () => {
	test("a greeting failure that is not an outage: the warning names greeting_failed and asserts no outage", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ logger });
		vi.mocked(startCall).mockRejectedValueOnce(nonOutage());
		await collect(h.session.greet());
		const entered = warnsOf(recorded, "spool_mode_entered");
		expect(entered).toHaveLength(1);
		expect(JSON.stringify(entered[0]?.args)).toContain("greeting_failed");
		expect(String(entered[0]?.args[1])).not.toMatch(
			/database unavailable|outage/i,
		);
		expect(JSON.stringify(entered[0]?.args)).not.toContain("relation exploded");
	});

	test("an outage: the warning names database_unavailable", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ logger });
		h.outage.goDown();
		await collect(h.session.greet());
		const entered = warnsOf(recorded, "spool_mode_entered");
		expect(entered).toHaveLength(1);
		expect(JSON.stringify(entered[0]?.args)).toContain("database_unavailable");
	});
});

describe("greeting_failed and finalize_failed record the error's class name (Task 13b Part G)", () => {
	test("a wrapped driver error at the greeting logs its class name, never its message", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ logger });
		const error = wrappedDriverError();
		expect(error.name).toBe("Error");
		vi.mocked(startCall).mockRejectedValueOnce(error);
		await collect(h.session.greet());
		await h.session.end("caller_hangup");
		const failed = warnsOf(recorded, "greeting_failed");
		expect(failed).toHaveLength(1);
		expect(failed[0]?.args[0]).toMatchObject({
			event: "greeting_failed",
			error_class: "DrizzleQueryError",
		});
		for (const entry of recorded) {
			const json = JSON.stringify(entry.args);
			expect(json).not.toContain("insert into calls");
			expect(json).not.toContain("driver said no");
			expect(json).not.toContain(CALLER);
		}
	});

	test("a wrapped driver error at the end-of-call write logs its class name, never its message", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ steps: [{ events: say("Okay.") }], logger });
		await collect(h.session.greet());
		await collect(h.session.handleInput({ kind: "speech", text: ORDINARY }));
		vi.mocked(endCall).mockRejectedValueOnce(wrappedDriverError());
		await h.session.end("caller_hangup");
		expect(h.spool.records[0]?.reason).toBe("finalize_failed");
		const failed = warnsOf(recorded, "finalize_failed");
		expect(failed).toHaveLength(1);
		expect(failed[0]?.args[0]).toMatchObject({
			event: "finalize_failed",
			error_class: "DrizzleQueryError",
		});
		for (const entry of recorded) {
			const json = JSON.stringify(entry.args);
			expect(json).not.toContain("insert into calls");
			expect(json).not.toContain("driver said no");
			expect(json).not.toContain(CALLER);
		}
	});
});
