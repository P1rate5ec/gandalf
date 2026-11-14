// Task 13b Part I: an emergency is not downgraded by an outage. buildSpoolRecord marks the
// record `urgent: true` when the call's emergency path ran (the first input on a greeting
// failure included), and replay raises the same high-priority urgent task as the live path.
import { afterEach, describe, expect, test, vi } from "vitest";
import { tasks } from "../../../src/db/schema.js";
import { SentenceSplitter } from "../../../src/domain/safety/index.js";
import { LINES } from "../../../src/receptionist/lines.js";
import type * as CallsModule from "../../../src/services/calls.js";
import { startCall } from "../../../src/services/calls.js";
import { PRIORITY_HIGH } from "../../../src/services/intake.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { collect, type Harness, openSession, said } from "./support.js";

vi.mock("../../../src/services/calls.js", async (importActual) => {
	const actual = await importActual<typeof CallsModule>();
	return { ...actual, startCall: vi.fn(actual.startCall) };
});

const EMERGENCY = "there's a fire in the kitchen";
const NAME = "Zorbo Testcaller";

let h: Harness | undefined;
afterEach(async () => {
	vi.mocked(startCall).mockReset();
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

function scriptFirst(harness: Harness): string {
	const splitter = new SentenceSplitter();
	return (
		[
			...splitter.push(harness.config.emergency.script_text),
			...splitter.flush(),
		][0] ?? ""
	);
}

/** The spool record's `urgent` field, whatever today's type says. */
function urgentOf(harness: Harness): unknown {
	return (harness.spool.records[0] as { urgent?: unknown } | undefined)?.urgent;
}

describe("the spool record carries an emergency (Task 13b Part I)", () => {
	test("an emergency in spool mode: the record is urgent, and replay raises the urgent task and flag", async () => {
		h = await openSession();
		await collect(h.session.greet());
		h.outage.goDown();
		expect(
			said(
				await collect(h.session.handleInput({ kind: "speech", text: "hello" })),
			).at(-1),
		).toBe(LINES.fallback_ask_name);
		const spoken = said(
			await collect(h.session.handleInput({ kind: "speech", text: EMERGENCY })),
		);
		expect(spoken[0]).toBe(scriptFirst(h));
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(true);
		expect(h.spool.records).toHaveLength(1);
		expect(urgentOf(h)).toBe(true);
		h.outage.goUp();
		expect((await replaySpool(h.spool, h.services)).imported).toBe(1);
		const callId = h.session.callId;
		const urgent = (await h.db.select().from(tasks)).filter(
			(t) => t.callId === callId && t.kind === "urgent",
		);
		expect(urgent).toHaveLength(1);
		expect(urgent[0]?.priority).toBe(PRIORITY_HIGH);
	});

	test("an emergency as the first input on a greeting failure: the record is urgent", async () => {
		h = await openSession();
		vi.mocked(startCall).mockRejectedValueOnce(new Error("relation exploded"));
		await collect(h.session.handleInput({ kind: "speech", text: EMERGENCY }));
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("greeting_failed");
		expect(urgentOf(h)).toBe(true);
	});

	test("control: a spooled call with no emergency is not marked urgent", async () => {
		h = await openSession();
		await collect(h.session.greet());
		h.outage.goDown();
		await collect(h.session.handleInput({ kind: "speech", text: "hello" }));
		await collect(h.session.handleInput({ kind: "speech", text: NAME }));
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.captured.name).toBe(NAME);
		expect(urgentOf(h)).not.toBe(true);
	});
});
