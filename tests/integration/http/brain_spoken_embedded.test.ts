// Wave 2 task 8 (R2-W2-C1 part 2, R3-W2-C2): a transport may send the previous turn's
// /spoken report inside the next input. It is applied first, under the turn lock; a refused
// one is dropped (audited by code, a prefix line) and the input runs as if none had come.
//
// "spoken_at" (ruling F): proved by pending_actions.read_back_spoken_at / read_back_turn_id,
// the read_back_spoken audit row, and the stored turn's text and was_interrupted.
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import { expectPresent } from "../../support/narrow.js";
import {
	CA,
	confirmLatest,
	SpokenCalls,
	saveDetails,
} from "./brain_spoken_support.js";
import type { Line } from "./brain_support.js";

const calls = new SpokenCalls();
afterEach(() => calls.close());

const DETAILS_SPEECH = "I'm Ana Lima, 416 555 0123";
const scripted = (...says: string[]) =>
	new ScriptedLlmClient(says.map((text) => ({ events: say(text) })));

describe("a report carried inside the next input", () => {
	const proposeThenAnswer = () =>
		new ScriptedLlmClient([
			{ events: [saveDetails] },
			{ events: say("I am here.") },
		]);

	test("an input carrying the previous turn's report applies the report first", async () => {
		const { callId, t1 } = await calls.oneTurn(
			proposeThenAnswer(),
			DETAILS_SPEECH,
			CA,
		);
		const { res, lines } = await calls.input(callId, {
			kind: "speech",
			text: "Hello?",
			spoken: { turn_id: t1.id, text: t1.text, was_interrupted: false },
		});
		expect(res.statusCode).toBe(200);
		expect(lines.some((l) => l.type === "spoken_report_refused")).toBe(false);
		const t1Row = (await calls.assistantRows(callId)).find(
			(r) => r.text === t1.text,
		);
		const hello = (await calls.callerRows(callId)).find(
			(r) => r.text === "Hello?",
		);
		const [proposal] = await calls.pending(callId);
		expect(expectPresent(proposal).readBackSpokenAt).not.toBeNull();
		expect(proposal?.readBackTurnId).toBe(t1Row?.id);
		expect(await calls.actions(callId)).toContain("read_back_spoken");
		// Applied before the caller turn was stored: marked heard while "Hello?" was not yet
		// the latest caller turn (noteReadBackSpoken raises issued_after_caller_seq to it).
		expect(hello).toBeDefined();
		expect(proposal?.issuedAfterCallerSeq).toBeLessThan(hello?.seq ?? 0);
	});

	test("an input carrying a refused report still runs; the report is dropped", async () => {
		const { callId, t1 } = await calls.oneTurn(
			proposeThenAnswer(),
			DETAILS_SPEECH,
			CA,
		);
		const { res, lines } = await calls.input(callId, {
			kind: "speech",
			text: "Hello?",
			spoken: { turn_id: t1.id, text: "We do patios", was_interrupted: false },
		});
		expect(res.statusCode).toBe(200);
		expect(lines[0]).toEqual({
			type: "spoken_report_refused",
			code: "not_a_prefix",
		});
		expect(lines.some((l) => l.type === "say")).toBe(true);
		expect((await calls.callerRows(callId)).map((r) => r.text)).toContain(
			"Hello?",
		);
		expect((await calls.assistantRows(callId)).map((r) => r.text)).toContain(
			t1.text,
		);
		const [proposal] = await calls.pending(callId);
		expect(proposal?.readBackSpokenAt).toBeNull();
		const audits = await calls.actions(callId);
		expect(audits).toContain("spoken_report_refused");
		expect(audits).not.toContain("reply_awaited");
		expect(audits).not.toContain("read_back_spoken");
		expect(await calls.auditData(callId, "spoken_report_refused")).toEqual({
			code: "not_a_prefix",
		});
	});

	test("an embedded report for an unknown turn still runs the input", async () => {
		const { callId } = await calls.oneTurn(
			scripted("Sure thing.", "I am here."),
		);
		const { res, lines } = await calls.input(callId, {
			kind: "speech",
			text: "Hello?",
			spoken: {
				turn_id: "turn-99",
				text: "Sure thing.",
				was_interrupted: false,
			},
		});
		expect(res.statusCode).toBe(200);
		expect(lines[0]).toEqual({
			type: "spoken_report_refused",
			code: "unknown_turn",
		});
		expect(lines.some((l) => l.type === "say")).toBe(true);
		expect((await calls.callerRows(callId)).map((r) => r.text)).toContain(
			"Hello?",
		);
		expect(await calls.auditData(callId, "spoken_report_refused")).toEqual({
			code: "unknown_turn",
		});
	});

	test("repeated refused embedded reports never silence the caller and never commit anything", async () => {
		// Each "Yes." makes the model try to confirm. The refused report is the emitted text plus
		// a word: applied as text, it WOULD mark the read-back heard and let the confirm commit.
		const sorry = { events: say("Sorry, one moment.") };
		const llm = new ScriptedLlmClient([
			{ events: [saveDetails] },
			...[1, 2, 3].flatMap(() => [confirmLatest, sorry]),
		]);
		const { callId, t1 } = await calls.oneTurn(llm, DETAILS_SPEECH, CA);
		const responses: { lines: Line[] }[] = [];
		for (let i = 0; i < 3; i++) {
			const r = await calls.input(callId, {
				kind: "speech",
				text: "Yes.",
				spoken: {
					turn_id: t1.id,
					text: `${t1.text} Thanks.`,
					was_interrupted: false,
				},
			});
			expect(r.res.statusCode).toBe(200);
			responses.push(r);
		}
		for (const r of responses) {
			expect(r.lines[0]).toEqual({
				type: "spoken_report_refused",
				code: "not_a_prefix",
			});
			expect(r.lines.some((l) => l.type === "say")).toBe(true);
		}
		const audits = await calls.actions(callId);
		expect(audits.filter((a) => a === "spoken_report_refused")).toHaveLength(3);
		expect(audits).not.toContain("action_committed");
		expect(await calls.verifiedContacts()).toHaveLength(0);
		const rows = await calls.pending(callId);
		expect(rows.length).toBeGreaterThan(0);
		expect(rows.filter((p) => p.status === "confirmed")).toHaveLength(0);
		expect(rows.filter((p) => p.readBackSpokenAt !== null)).toHaveLength(0);
	});

	test("an accepted embedded report adds no prefix line", async () => {
		const { callId, t1 } = await calls.oneTurn(
			scripted("Sure thing.", "Okay."),
		);
		const { res, lines } = await calls.input(callId, {
			kind: "speech",
			text: "Hello?",
			spoken: { turn_id: t1.id, text: "Sure", was_interrupted: true },
		});
		expect(res.statusCode).toBe(200);
		expect(expectPresent(lines[0]).type).not.toBe("spoken_report_refused");
		expect(lines.some((l) => l.type === "spoken_report_refused")).toBe(false);
		// The report was applied: the stored turn is what the caller heard.
		const rows = await calls.assistantRows(callId);
		expect(rows.at(-1)?.text).toBe("Okay.");
		expect(rows.at(-2)?.text).toBe("Sure");
		expect(rows.at(-2)?.wasInterrupted).toBe(true);
	});
});
