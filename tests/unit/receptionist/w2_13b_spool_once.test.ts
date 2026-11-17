// Task 13b Part C (carried in from wave 1), as restated by the coordinator: every spool
// attempt for one call carries the SAME spool_id, a retry happens when nothing landed, and
// replay imports a spool_id once. Sequences: a greeting failure followed by end; an outage in
// a turn followed by an end whose database write fails too; end() called twice; end() while a
// turn's spool write is still in flight; a write that lands on disk but reports failure (a
// crash between the write and the marker); and a write that fails without landing (the lead
// is not lost: the retry writes it once).
import { afterEach, describe, expect, test, vi } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { calls, tasks } from "../../../src/db/schema.js";
import { LINES } from "../../../src/receptionist/lines.js";
import type * as CallsModule from "../../../src/services/calls.js";
import { startCall } from "../../../src/services/calls.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { until } from "../../support/until.js";
import {
	CALLER,
	collect,
	type Harness,
	openSession,
	said,
	turnIdOf,
} from "./support.js";

vi.mock("../../../src/services/calls.js", async (importActual) => {
	const actual = await importActual<typeof CallsModule>();
	return { ...actual, startCall: vi.fn(actual.startCall) };
});

/** Synthetic, obviously fake caller value. */
const NAME = "Zorbo Testcaller";

let h: Harness | undefined;
afterEach(async () => {
	vi.mocked(startCall).mockReset();
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

/** A normal greeting, then an outage in the next turn: the call is in spool mode, asking for a name. */
async function intoSpoolModeMidCall(harness: Harness): Promise<void> {
	await collect(harness.session.greet());
	harness.outage.goDown();
	const events = await collect(
		harness.session.handleInput({ kind: "speech", text: "hello" }),
	);
	expect(said(events).at(-1)).toBe(LINES.fallback_ask_name);
}

async function giveName(harness: Harness): Promise<void> {
	expect(
		said(
			await collect(
				harness.session.handleInput({ kind: "speech", text: NAME }),
			),
		),
	).toEqual([LINES.fallback_ask_use_caller_id]);
}

/** The keypad 1 that finishes the fallback script; the turn writes the spool record. */
function finishScript(harness: Harness) {
	return collect(harness.session.handleInput({ kind: "dtmf", digits: "1" }));
}

/** With the database back, replay imports the call's spool_id once: one call, one callback task. */
async function expectReplayedOnce(harness: Harness): Promise<void> {
	harness.outage.goUp();
	const report = await replaySpool(harness.spool, harness.services);
	expect(report.failed).toEqual([]);
	expect(report.imported).toBe(1);
	const rows = (await harness.db.select().from(calls)).filter(
		(c) => c.providerCallId === "call-1",
	);
	expect(rows).toHaveLength(1);
	const callbacks = (await harness.db.select().from(tasks)).filter(
		(t) => t.callId === rows[0]?.id && t.kind === "callback",
	);
	expect(callbacks).toHaveLength(1);
}

describe("exactly one spool record per call (Task 13b Part C)", () => {
	test("a greeting failure, the script finished, then end twice: one record", async () => {
		h = await openSession();
		vi.mocked(startCall).mockRejectedValueOnce(new Error("relation exploded"));
		await collect(h.session.greet());
		await giveName(h);
		expect(said(await finishScript(h))).toContain(LINES.fallback_done);
		expect(h.spool.records).toHaveLength(1);
		await h.session.end("caller_hangup");
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("greeting_failed");
		expect(h.spool.records[0]?.captured.name).toBe(NAME);
	});

	test("an outage in a turn, then end with the database still down: one record", async () => {
		h = await openSession();
		await intoSpoolModeMidCall(h);
		await giveName(h);
		const summary = await h.session.end("caller_hangup");
		expect(summary.end_reason).toBe("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("database_unavailable");
		expect(h.spool.records[0]?.captured.name).toBe(NAME);
	});

	test("an outage in a spoken report, then end whose database write fails: one record", async () => {
		h = await openSession({ steps: [{ events: say("Okay.") }] });
		await collect(h.session.greet());
		const reply = await collect(
			h.session.handleInput({ kind: "speech", text: "I need a new deck" }),
		);
		h.outage.goDown();
		// The report is accepted; its database write fails and is left for the next turn.
		await expect(
			h.session.noteSpoken(turnIdOf(reply), {
				text: "Okay.",
				was_interrupted: false,
			}),
		).resolves.toEqual({ ok: true });
		const summary = await h.session.end("caller_hangup");
		expect(summary.call_id).toBe(h.session.callId);
		expect(h.spool.records).toHaveLength(1);
		// Round 4 ruling: the turn exactly, with its id (equal to the transcript entry's id).
		const entryId = (
			h.session as unknown as {
				core: { transcript: { role: string; text: string; row_id?: string }[] };
			}
		).core.transcript.find(
			(e) => e.role === "caller" && e.text === "I need a new deck",
		)?.row_id;
		expect(
			typeof entryId === "string" && entryId !== "",
			"the entry has an id",
		).toBe(true);
		expect(h.spool.records[0]?.turns).toContainEqual({
			role: "caller",
			text: "I need a new deck",
			row_id: entryId,
		});
	});

	test("end() called twice at once: one record", async () => {
		h = await openSession();
		await intoSpoolModeMidCall(h);
		await giveName(h);
		const [a, b] = await Promise.all([
			h.session.end("caller_hangup"),
			h.session.end("caller_hangup"),
		]);
		expect(a).toEqual(b);
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.captured.name).toBe(NAME);
	});

	test("end() while the turn's spool write is still in flight: one spool_id, replayed to one call", async () => {
		h = await openSession();
		await intoSpoolModeMidCall(h);
		await giveName(h);
		const spool = h.spool;
		const realAppend = spool.append.bind(spool);
		let entered = 0;
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		spool.append = async (record: SpoolRecord) => {
			entered++;
			await gate;
			await realAppend(record);
		};
		const turn = finishScript(h);
		await until(() => entered === 1);
		const ending = h.session.end("caller_hangup");
		// end() reaches the writer too while the turn's write is still held: two writes in
		// flight at once is the race this test is about, so it waits for it, not for a time.
		await until(() => entered === 2);
		release();
		expect(said(await turn)).toContain(LINES.fallback_done);
		await ending;
		expect(h.spool.records.length).toBeGreaterThanOrEqual(1);
		expect(h.spool.records[0]?.captured.name).toBe(NAME);
		expect(new Set(h.spool.records.map((r) => r.spool_id)).size).toBe(1);
		await expectReplayedOnce(h);
	});

	test("a write that lands but reports failure, then end: one record id, replayed once", async () => {
		h = await openSession();
		await intoSpoolModeMidCall(h);
		await giveName(h);
		const spool = h.spool;
		const realAppend = spool.append.bind(spool);
		let failed = false;
		spool.append = async (record: SpoolRecord) => {
			await realAppend(record);
			if (!failed) {
				failed = true;
				throw new Error("fsync failed after the line was written");
			}
		};
		await finishScript(h).catch(() => undefined);
		expect(failed).toBe(true);
		await h.session.end("caller_hangup").catch(() => undefined);
		expect(h.spool.records.length).toBeGreaterThanOrEqual(1);
		expect(h.spool.records[0]?.captured.name).toBe(NAME);
		expect(new Set(h.spool.records.map((r) => r.spool_id)).size).toBe(1);
		await expectReplayedOnce(h);
	});

	test("a write that fails without landing, then end: the lead is written once, not lost", async () => {
		h = await openSession();
		await intoSpoolModeMidCall(h);
		await giveName(h);
		const spool = h.spool;
		const realAppend = spool.append.bind(spool);
		let failed = false;
		spool.append = async (record: SpoolRecord) => {
			if (!failed) {
				failed = true;
				throw new Error("disk full");
			}
			await realAppend(record);
		};
		await finishScript(h).catch(() => undefined);
		expect(failed).toBe(true);
		expect(h.spool.records).toHaveLength(0);
		await h.session.end("caller_hangup").catch(() => undefined);
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.captured.name).toBe(NAME);
		expect(h.spool.records[0]?.call.from_e164).toBe(CALLER);
	});
});
