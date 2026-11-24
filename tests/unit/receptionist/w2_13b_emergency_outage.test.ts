// Task 13b Part K: an emergency is screened before the database is touched. In the speech
// path the first-hit check runs on the caller's words before any database access in that
// turn; a hit is spoken whatever the database then does, and a turn that ends in spool mode
// leaves the spooled record urgent (Part I). With the database up, the emergency behaviour and
// the order of its audits are unchanged (pinned as observed before the change).
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { tasks } from "../../../src/db/schema.js";
import { SentenceSplitter } from "../../../src/domain/safety/index.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { PRIORITY_HIGH } from "../../../src/services/intake.js";
import {
	auditOf,
	collect,
	type Harness,
	openSession,
	said,
	turnsOf,
} from "./support.js";

const EMERGENCY = "there's a fire in the kitchen";
const ORDINARY = "I also need a new fence";
/** A Luhn-valid test card number (Visa test range); never a real card. */
const CARD = "4111 1111 1111 1111";
const SPOOL_TAIL = [LINES.spool_apology, LINES.fallback_ask_name];

let h: Harness | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

function script(harness: Harness): string[] {
	const splitter = new SentenceSplitter();
	return [
		...splitter.push(harness.config.emergency.script_text),
		...splitter.flush(),
	];
}

/** A normal greeting and one normal model turn, with the database up. */
async function normalStart(): Promise<Harness> {
	const harness = await openSession({
		steps: [{ events: say("Okay.") }, { events: say("I understand.") }],
	});
	await collect(harness.session.greet());
	expect(
		said(
			await collect(
				harness.session.handleInput({
					kind: "speech",
					text: "I need a new deck",
				}),
			),
		),
	).toContain("Okay.");
	expect(harness.scripted.requests).toHaveLength(1);
	return harness;
}

function urgentOf(harness: Harness): unknown {
	return (harness.spool.records[0] as { urgent?: unknown } | undefined)?.urgent;
}

describe("an emergency is screened before the database is touched (Task 13b Part K)", () => {
	test("the database goes down on the turn of an emergency phrase: the script comes first and the record is urgent", async () => {
		h = await normalStart();
		h.outage.goDown();
		const spoken = said(
			await collect(h.session.handleInput({ kind: "speech", text: EMERGENCY })),
		);
		const lines = script(h);
		expect(spoken.slice(0, lines.length)).toEqual(lines);
		expect(spoken.slice(-2)).toEqual(SPOOL_TAIL);
		expect(spoken.filter((s) => s === lines[0])).toHaveLength(1);
		expect(h.scripted.requests).toHaveLength(1);
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(true);
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("database_unavailable");
		expect(urgentOf(h)).toBe(true);
		expect(
			h.spool.records[0]?.turns.filter(
				(t) => t.role === "caller" && t.text === EMERGENCY,
			),
		).toHaveLength(1);
	});

	test("control: the same turn with ordinary words gets today's apology and capture", async () => {
		h = await normalStart();
		h.outage.goDown();
		const spoken = said(
			await collect(h.session.handleInput({ kind: "speech", text: ORDINARY })),
		);
		expect(spoken).toEqual(SPOOL_TAIL);
		await collect(
			h.session.handleInput({ kind: "speech", text: "Zorbo Testcaller" }),
		);
		const summary = await h.session.end("caller_hangup");
		expect(summary.is_urgent).toBe(false);
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.captured.name).toBe("Zorbo Testcaller");
		expect(urgentOf(h)).not.toBe(true);
	});

	test("pin: with the database up, the emergency turn speaks, stores and audits as before, in the same order", async () => {
		h = await normalStart();
		const before = (await auditOf(h.db)).length;
		const spoken = said(
			await collect(
				h.session.handleInput({
					kind: "speech",
					text: `${EMERGENCY} and my card is ${CARD}`,
				}),
			),
		);
		expect(spoken).toEqual([...script(h), LINES.emergency_follow_up]);
		expect(h.scripted.requests).toHaveLength(1);
		const added = (await auditOf(h.db)).slice(before);
		expect(added.map((a) => a.action)).toEqual([
			"card_redacted",
			"task_created",
			"owner_alert_queued",
			"emergency_triggered",
		]);
		const callId = h.session.callId;
		const urgent = (await h.db.select().from(tasks)).filter(
			(t) => t.callId === callId && t.kind === "urgent",
		);
		expect(urgent).toHaveLength(1);
		expect(urgent[0]?.priority).toBe(PRIORITY_HIGH);
		const stored = (await turnsOf(h.db, callId)).filter(
			(t) => t.role === "caller",
		);
		expect(stored).toHaveLength(2);
		expect(stored[1]?.text).toContain(EMERGENCY);
		expect(JSON.stringify(stored)).not.toContain(CARD);
		expect(JSON.stringify(stored)).not.toContain(CARD.replace(/ /g, ""));
		// A second emergency phrase is not scripted again (first hit only).
		const later = said(
			await collect(
				h.session.handleInput({
					kind: "speech",
					text: "the fire is spreading",
				}),
			),
		);
		expect(later).not.toContain(script(h)[0]);
		expect(
			(await auditOf(h.db)).filter((a) => a.action === "emergency_triggered"),
		).toHaveLength(1);
	});
});
