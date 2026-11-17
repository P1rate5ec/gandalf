// Task 3c (CLAUDE.md invariant 7): an error during the greeting that is not a database
// outage ends in spool mode with a spoken fallback and a capture, never in a rejected
// greeting (a dropped call with no disclosure). An outage keeps its own reason, and a
// later turn's error still propagates.
import { afterEach, describe, expect, test, vi } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { tasks } from "../../../src/db/schema.js";
import { LINES } from "../../../src/receptionist/lines.js";
import type {
	CallSession,
	OutputEvent,
	SessionLogger,
} from "../../../src/receptionist/types.js";
import type * as AuditModule from "../../../src/services/audit.js";
import { recordAudit } from "../../../src/services/audit.js";
import type * as CallsModule from "../../../src/services/calls.js";
import {
	appendTurn,
	recordDisclosure,
	startCall,
} from "../../../src/services/calls.js";
import type * as SpendCapsModule from "../../../src/services/spend_caps.js";
import { checkSpendCaps } from "../../../src/services/spend_caps.js";
import {
	CALLER,
	collect,
	type Harness,
	openSession,
	said,
	turnsOf,
} from "./support.js";

// Pass-throughs by default: every test runs the real services unless it injects a
// one-time failure.
vi.mock("../../../src/services/calls.js", async (importActual) => {
	const actual = await importActual<typeof CallsModule>();
	return {
		...actual,
		startCall: vi.fn(actual.startCall),
		recordDisclosure: vi.fn(actual.recordDisclosure),
		appendTurn: vi.fn(actual.appendTurn),
	};
});
vi.mock("../../../src/services/spend_caps.js", async (importActual) => {
	const actual = await importActual<typeof SpendCapsModule>();
	return { ...actual, checkSpendCaps: vi.fn(actual.checkSpendCaps) };
});
vi.mock("../../../src/services/audit.js", async (importActual) => {
	const actual = await importActual<typeof AuditModule>();
	return { ...actual, recordAudit: vi.fn(actual.recordAudit) };
});

const DISCLOSURE = "You're speaking with an automated AI assistant.";
const NORMAL_GREETING = [
	DISCLOSURE,
	"Thanks for calling.",
	LINES.open_question,
];
const SPOOL_TAIL = [LINES.spool_apology, LINES.fallback_ask_name];
const PER_NUMBER_2 = { limits: { max_calls_per_number_per_day: 2 } };

/**
 * The record holds the turn exactly (role, text) with its id (the ruling "turns carry their stored
 * identity", round 4): `row_id` is a non-empty string equal to the transcript entry's id.
 */
function expectTurnWithItsId(
	x: Harness,
	turns: SpoolRecord["turns"] | undefined,
	role: "caller" | "assistant",
	text: string,
): void {
	const transcript = (
		x.session as unknown as {
			core: { transcript: { role: string; text: string; row_id?: string }[] };
		}
	).core.transcript;
	const id = transcript.find((e) => e.role === role && e.text === text)?.row_id;
	expect(typeof id === "string" && id !== "", "the entry has an id").toBe(true);
	expect(turns).toContainEqual({ role, text, row_id: id });
}

function nonOutage(): Error {
	return new Error("relation exploded for +14165550101");
}

let h: Harness | undefined;
afterEach(async () => {
	// Drops any one-time or filtered implementation left over; the pass-throughs stay.
	vi.mocked(startCall).mockReset();
	vi.mocked(recordDisclosure).mockReset();
	vi.mocked(appendTurn).mockReset();
	vi.mocked(checkSpendCaps).mockReset();
	vi.mocked(recordAudit).mockReset();
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

function harness(): Harness {
	if (h === undefined) throw new Error("no harness open");
	return h;
}

/** Call n (n >= 2) on the same database; call 1 is `h.session`. */
function call(n: number): CallSession {
	return harness().another({ provider_call_id: `call-${n}` });
}

interface Recorded {
	level: string;
	args: unknown[];
}

/** Records every level, not only the warn that SessionLogger declares. */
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

function warnEvents(recorded: Recorded[]): unknown[] {
	return recorded
		.filter((r) => r.level === "warn")
		.map((r) => (r.args[0] as { event?: unknown } | undefined)?.event);
}

function greetingFailedWarns(recorded: Recorded[]): Recorded[] {
	return recorded.filter(
		(r) =>
			r.level === "warn" &&
			(r.args[0] as { event?: unknown } | undefined)?.event ===
				"greeting_failed",
	);
}

function turnEnds(events: OutputEvent[]): OutputEvent[] {
	return events.filter((e) => e.type === "turn_end");
}

/** The audit write for `action` rejects once; every other audit write is real. */
async function failAuditOnce(action: string, error: Error): Promise<void> {
	const actual = await vi.importActual<typeof AuditModule>(
		"../../../src/services/audit.js",
	);
	let fired = false;
	vi.mocked(recordAudit).mockImplementation(async (db, event) => {
		if (!fired && event.action === action) {
			fired = true;
			throw error;
		}
		return actual.recordAudit(db, event);
	});
}

/** The first turn insert with this role rejects; every other insert is real. */
async function failTurnInsertOnce(
	role: "assistant" | "caller",
	error: Error,
): Promise<void> {
	const actual = await vi.importActual<typeof CallsModule>(
		"../../../src/services/calls.js",
	);
	let fired = false;
	vi.mocked(appendTurn).mockImplementation(async (deps, call_id, input) => {
		if (!fired && input.role === role) {
			fired = true;
			throw error;
		}
		return actual.appendTurn(deps, call_id, input);
	});
}

describe("a greeting that fails for a non-outage reason still speaks and captures (invariant 7, Task 3c)", () => {
	test("startCall failing for a non-outage reason: the caller still hears the disclosure and is captured", async () => {
		h = await openSession();
		vi.mocked(startCall).mockRejectedValueOnce(nonOutage());
		const events = await collect(h.session.greet());
		expect(said(events)).toEqual([DISCLOSURE, ...SPOOL_TAIL]);
		expect(turnEnds(events)).toHaveLength(1);
		expect(
			said(
				await collect(
					h.session.handleInput({ kind: "speech", text: "Ana Lima" }),
				),
			),
		).toEqual([LINES.fallback_ask_use_caller_id]);
		expect(
			said(await collect(h.session.handleInput({ kind: "dtmf", digits: "1" }))),
		).toContain(LINES.fallback_done);
		expect(h.scripted.requests).toHaveLength(0);
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("greeting_failed");
		expect(h.spool.records[0]?.captured).toEqual({
			name: "Ana Lima",
			phone: CALLER,
		});
		await expect(h.session.end("caller_hangup")).resolves.toBeDefined();
		expect(h.spool.records).toHaveLength(1);
	});

	test("the failure is logged with its class and never its message", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ logger });
		vi.mocked(startCall).mockRejectedValueOnce(nonOutage());
		await collect(h.session.greet());
		await h.session.end("caller_hangup");
		const failed = greetingFailedWarns(recorded);
		expect(failed).toHaveLength(1);
		expect(failed[0]?.args[0]).toMatchObject({
			event: "greeting_failed",
			error_class: "Error",
		});
		for (const entry of recorded) {
			const json = JSON.stringify(entry.args);
			expect(json).not.toContain("relation exploded");
			expect(json).not.toContain("+14165550101");
		}
		expect(h.spool.records).toHaveLength(1);
		expect(JSON.stringify(h.spool.records[0])).not.toContain(
			"relation exploded",
		);
	});

	test("recordDisclosure failing after the greeting was spoken: the disclosure is not repeated", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ logger });
		vi.mocked(recordDisclosure).mockRejectedValueOnce(
			new TypeError("disclosure write exploded"),
		);
		const greeting = said(await collect(h.session.greet()));
		expect(greeting[0]).toBe(DISCLOSURE);
		expect(greeting.filter((s) => s === DISCLOSURE)).toHaveLength(1);
		expect(greeting.slice(-2)).toEqual(SPOOL_TAIL);
		await collect(
			h.session.handleInput({
				kind: "speech",
				text: "I need a quote for a new roof",
			}),
		);
		await h.session.end("caller_hangup");
		expect(h.scripted.requests).toHaveLength(0);
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("greeting_failed");
		expectTurnWithItsId(
			h,
			h.spool.records[0]?.turns,
			"caller",
			"I need a quote for a new roof",
		);
		// startCall succeeded, so the warning names the stored call.
		const callId = h.session.callId;
		expect(typeof callId).toBe("string");
		expect(callId).not.toBe("");
		const failed = greetingFailedWarns(recorded);
		expect(failed).toHaveLength(1);
		expect(failed[0]?.args[0]).toMatchObject({ call_id: callId });
		// Review focus (b): after the failure nothing more reaches the database.
		expect(
			(await turnsOf(h.db, callId)).filter(
				(t) => t.text === "I need a quote for a new roof",
			),
		).toEqual([]);
		expect(
			(await h.db.select().from(tasks)).filter((t) => t.callId === callId),
		).toEqual([]);
	});

	test("a capped call whose cap audit fails for a non-outage reason still speaks and captures", async () => {
		h = await openSession({ is_simulated: false, config: PER_NUMBER_2 });
		await collect(h.session.greet());
		await collect(call(2).greet());
		await failAuditOnce("spend_cap_reached", nonOutage());
		const third = call(3);
		expect(said(await collect(third.greet()))).toEqual([
			DISCLOSURE,
			...SPOOL_TAIL,
		]);
		await collect(third.handleInput({ kind: "speech", text: "Ana Lima" }));
		await third.end("caller_hangup");
		expect(h.scripted.requests).toHaveLength(0);
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.captured.name).toBe("Ana Lima");
		expect(h.spool.records[0]?.reason).toBe("greeting_failed");
	});

	test("a failed cap check followed by a failed audit write still speaks and captures", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ logger });
		vi.mocked(checkSpendCaps).mockRejectedValueOnce(
			new TypeError("cap query exploded"),
		);
		await failAuditOnce("spend_cap_check_failed", nonOutage());
		expect(said(await collect(h.session.greet()))).toEqual([
			DISCLOSURE,
			...SPOOL_TAIL,
		]);
		await collect(h.session.handleInput({ kind: "speech", text: "Ana Lima" }));
		expect(h.scripted.requests).toHaveLength(0);
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("greeting_failed");
		const events = warnEvents(recorded);
		expect(events).toContain("spend_cap_check_failed");
		expect(events).toContain("greeting_failed");
	});

	test("a non-outage failure while persisting the greeting turn still ends the turn", async () => {
		h = await openSession();
		await failTurnInsertOnce("assistant", nonOutage());
		const events = await collect(h.session.greet());
		expect(turnEnds(events)).toHaveLength(1);
		const spoken = said(events);
		expect(spoken.slice(0, NORMAL_GREETING.length)).toEqual(NORMAL_GREETING);
		expect(spoken.slice(-2)).toEqual(SPOOL_TAIL);
		await collect(h.session.handleInput({ kind: "speech", text: "Ana Lima" }));
		expect(h.scripted.requests).toHaveLength(0);
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("greeting_failed");
	});

	test("an input that arrives before greet() runs the greeting, and its failure is soft too", async () => {
		h = await openSession();
		vi.mocked(startCall).mockRejectedValueOnce(nonOutage());
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: "Ana Lima" }),
		);
		expect(said(events)).toEqual([DISCLOSURE, ...SPOOL_TAIL]);
		expect(turnEnds(events)).toHaveLength(1);
		expect(h.scripted.requests).toHaveLength(0);
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("greeting_failed");
	});

	test("an outage during the greeting is still recorded as database_unavailable", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ logger });
		h.outage.goDown();
		await collect(h.session.greet());
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("database_unavailable");
		expect(warnEvents(recorded)).not.toContain("greeting_failed");
	});

	test("control: a non-outage error in a later turn still propagates and the call carries on", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ steps: [{ events: say("Okay.") }], logger });
		expect(said(await collect(h.session.greet()))).toEqual(NORMAL_GREETING);
		// Injected at the caller-turn insert (appendTurn with role "caller"), which
		// recordCallerInput awaits before any model request.
		const injected = nonOutage();
		await failTurnInsertOnce("caller", injected);
		await expect(
			collect(
				h.session.handleInput({
					kind: "speech",
					text: "Hello, is anyone there",
				}),
			),
		).rejects.toBe(injected);
		expect(h.spool.records).toHaveLength(0);
		expect(warnEvents(recorded)).not.toContain("greeting_failed");
		const answer = said(
			await collect(
				h.session.handleInput({ kind: "speech", text: "I need a new deck" }),
			),
		);
		expect(h.scripted.requests).toHaveLength(1);
		expect(answer).toContain("Okay.");
	});

	test("control: an input-handling error in the turn that ran the greeting still propagates", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ steps: [{ events: say("Okay.") }], logger });
		// No greet(): this input's turn runs the greeting, which succeeds; the caller-turn
		// insert that follows it fails.
		const injected = nonOutage();
		await failTurnInsertOnce("caller", injected);
		await expect(
			collect(h.session.handleInput({ kind: "speech", text: "Hello there" })),
		).rejects.toBe(injected);
		expect(h.spool.records).toHaveLength(0);
		expect(warnEvents(recorded)).not.toContain("greeting_failed");
		const answer = said(
			await collect(
				h.session.handleInput({ kind: "speech", text: "I need a new deck" }),
			),
		);
		expect(h.scripted.requests).toHaveLength(1);
		expect(answer).toContain("Okay.");
	});
});
