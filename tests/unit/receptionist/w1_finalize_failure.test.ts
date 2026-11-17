// Task 8 Part D (review I-3, CLAUDE.md invariant 7): the end of a call never loses the
// lead to a database error. Any error at end() is handled like an outage: one spool
// record (reason finalize_failed for a non-outage error; an outage keeps
// database_unavailable), a warning with the error class only, and end() resolves.
import { afterEach, describe, expect, test, vi } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { FINALIZE_FAILED_REASON } from "../../../src/receptionist/fallback_flow.js";
import type { SessionLogger } from "../../../src/receptionist/types.js";
import type * as CallsModule from "../../../src/services/calls.js";
import { endCall } from "../../../src/services/calls.js";
import type * as ContactsModule from "../../../src/services/contacts.js";
import { saveUnverifiedCallerDetails } from "../../../src/services/contacts.js";
import { CALLER, collect, type Harness, openSession } from "./support.js";

// Pass-throughs by default: every test runs the real services unless it injects a
// one-time failure.
vi.mock("../../../src/services/calls.js", async (importActual) => {
	const actual = await importActual<typeof CallsModule>();
	return { ...actual, endCall: vi.fn(actual.endCall) };
});
vi.mock("../../../src/services/contacts.js", async (importActual) => {
	const actual = await importActual<typeof ContactsModule>();
	return {
		...actual,
		saveUnverifiedCallerDetails: vi.fn(actual.saveUnverifiedCallerDetails),
	};
});

const PER_NUMBER_2 = { limits: { max_calls_per_number_per_day: 2 } };
const SENTENCE = "I need a quote for a new roof";

function nonOutage(): Error {
	return new Error("relation exploded for +14165550101");
}

let h: Harness | undefined;
afterEach(async () => {
	// Drops any one-time implementation left over; the pass-throughs stay.
	vi.mocked(endCall).mockReset();
	vi.mocked(saveUnverifiedCallerDetails).mockReset();
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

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

function finalizeFailedWarns(recorded: Recorded[]): Recorded[] {
	return recorded.filter(
		(r) =>
			r.level === "warn" &&
			(r.args[0] as { event?: unknown } | undefined)?.event ===
				"finalize_failed",
	);
}

describe("end() never loses the lead to a database error (Task 8 Part D)", () => {
	test("the end-of-call write failing for a non-outage reason: end() resolves and the call is spooled with its transcript", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ steps: [{ events: say("Okay.") }], logger });
		await collect(h.session.greet());
		await collect(h.session.handleInput({ kind: "speech", text: SENTENCE }));
		vi.mocked(endCall).mockRejectedValueOnce(nonOutage());

		const summary = await h.session.end("caller_hangup");
		expect(summary.call_id).toBe(h.session.callId);
		expect(summary.end_reason).toBe("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		const record = h.spool.records[0];
		expect(record?.reason).toBe("finalize_failed");
		expect(FINALIZE_FAILED_REASON).toBe("finalize_failed");
		expect(record?.call.from_e164).toBe(CALLER);
		expectTurnWithItsId(h, record?.turns, "caller", SENTENCE);
		expect(JSON.stringify(record)).not.toContain("relation exploded");

		const failed = finalizeFailedWarns(recorded);
		expect(failed).toHaveLength(1);
		expect(failed[0]?.args[0]).toMatchObject({
			event: "finalize_failed",
			error_class: "Error",
		});
		for (const entry of recorded) {
			const json = JSON.stringify(entry.args);
			expect(json).not.toContain("relation exploded");
			expect(json).not.toContain(CALLER);
		}
		// A second end() is the same end: no second record.
		await expect(h.session.end("caller_hangup")).resolves.toEqual(summary);
		expect(h.spool.records).toHaveLength(1);
	});

	test("a capped call whose capture write fails for a non-outage reason at end(): the spool record carries the name", async () => {
		h = await openSession({ is_simulated: false, config: PER_NUMBER_2 });
		await collect(h.session.greet());
		await collect(h.another({ provider_call_id: "call-2" }).greet());
		const third = h.another({ provider_call_id: "call-3" });
		await collect(third.greet());
		await collect(third.handleInput({ kind: "speech", text: "Ana Lima" }));
		expect(h.scripted.requests).toHaveLength(0);
		vi.mocked(saveUnverifiedCallerDetails).mockRejectedValueOnce(nonOutage());

		await expect(third.end("caller_hangup")).resolves.toBeDefined();
		expect(vi.mocked(saveUnverifiedCallerDetails)).toHaveBeenCalled();
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.captured.name).toBe("Ana Lima");
		expect(h.spool.records[0]?.reason).toBe("finalize_failed");
	});

	test("control: an outage at end() still gives database_unavailable", async () => {
		h = await openSession({ steps: [{ events: say("Okay.") }] });
		await collect(h.session.greet());
		await collect(h.session.handleInput({ kind: "speech", text: SENTENCE }));
		h.outage.goDown();

		await expect(h.session.end("caller_hangup")).resolves.toBeDefined();
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("database_unavailable");
		expectTurnWithItsId(h, h.spool.records[0]?.turns, "caller", SENTENCE);
	});

	test("control: end() called twice still writes one record", async () => {
		h = await openSession({ steps: [{ events: say("Okay.") }] });
		await collect(h.session.greet());
		await collect(h.session.handleInput({ kind: "speech", text: SENTENCE }));
		h.outage.goDown();

		const [first, second] = await Promise.all([
			h.session.end("caller_hangup"),
			h.session.end("caller_hangup"),
		]);
		expect(second).toEqual(first);
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
	});
});
