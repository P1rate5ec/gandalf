// Wave 2 task 9 (amendment "a yes answers one question only", first part): a call holds at
// most one pending action; a proposal ends the turn, its read-back is the last thing said; the
// action becomes awaited only when the transport reports at least its whole read-back content
// as played (the trailing "Is that right?" may be cut). A shorter later report clears the wait
// and withdraws the hearing that turn made.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { calls, contacts } from "../../../src/db/schema.js";
import { SentenceSplitter } from "../../../src/domain/safety/index.js";
import {
	actionRow,
	audits,
	lastAssistant,
	leadCount,
	NAME_SENTENCE,
	type ProposingCall,
	proposedRows,
	proposingCall,
	repeatReadBack,
	report,
	saveDetails,
} from "./one_pending_support.js";
import {
	auditActions,
	CALLER,
	collect,
	said,
	toolMessageOf,
	tools,
	turnIdOf,
} from "./support.js";

let pc: ProposingCall | undefined;
afterEach(async () => {
	await pc?.h.close();
	pc = undefined;
});

function sentences(text: string): string[] {
	const splitter = new SentenceSplitter();
	return [...splitter.push(text), ...splitter.flush()];
}

const SCHEDULING = {
	locale: { default_country: "CA", timezone: "America/Toronto" },
	scheduling: {
		enabled: true,
		resource_id: "estimator",
		weekly: [{ day: 1, open: "09:00", close: "17:00" }],
		slot_minutes: 60,
		min_lead_minutes: 60,
		max_days_ahead: 14,
	},
};

describe("one pending action per call; a proposal ends the turn", () => {
	test("a new proposal supersedes the pending one of another tool", async () => {
		pc = await proposingCall(
			[
				tools({
					id: "s1",
					name: "save_caller_details",
					args: { full_name: "Ana Lima", email: "ana@example.com" },
				}),
				tools({
					id: "b1",
					name: "book_appointment",
					args: {
						starts_at: "2030-01-07T16:00:00Z",
						purpose: "estimate visit",
					},
				}),
			],
			{ config: SCHEDULING },
			// A confirmed contact for the call, so book_appointment can propose.
			async (h) => {
				const now = h.services.clock.now();
				const [contact] = await h.db
					.insert(contacts)
					.values({
						fullName: "Ana Lima",
						phoneE164: CALLER,
						nameVerifiedAt: now,
						phoneVerifiedAt: now,
					})
					.returning();
				await h.db
					.update(calls)
					.set({ contactId: contact?.id })
					.where(eq(calls.id, h.session.callId));
			},
		);
		const { h, actionId: details } = pc;
		expect((await actionRow(h, details)).toolName).toBe("save_caller_details");
		await collect(
			h.session.handleInput({
				kind: "speech",
				text: "Book me for eleven this morning.",
			}),
		);
		const pending = await proposedRows(h);
		expect(pending.map((r) => r.toolName)).toEqual(["book_appointment"]);
		expect((await actionRow(h, details)).status).toBe("superseded");
	});

	test("a proposal ends the turn: no further model round", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, events } = pc;
		expect(h.scripted.requests).toHaveLength(1);
		const speak = `${pc.content} Is that right?`;
		const k = sentences(speak).length;
		expect(said(events).slice(-k).join(" ")).toBe(speak);
		expect(await auditActions(h)).not.toContain("llm_fallback_entered");
	});

	test("a later tool call in the same response is refused one_proposal_per_turn", async () => {
		pc = await proposingCall([
			tools(
				{
					id: "s1",
					name: "save_caller_details",
					args: { full_name: "Ana Lima", phone: "416 555 0101" },
				},
				{
					id: "l1",
					name: "create_lead",
					args: { kind: "construction", job_type: "deck" },
				},
			),
			{ events: say("Okay.") },
		]);
		const { h } = pc;
		expect(h.scripted.requests).toHaveLength(1);
		await collect(h.session.handleInput({ kind: "speech", text: "Okay." }));
		const nextRequest = h.scripted.requests[1];
		expect(JSON.parse(toolMessageOf(nextRequest, "create_lead"))).toEqual({
			status: "refused",
			code: "one_proposal_per_turn",
		});
		expect(await leadCount(h)).toBe(0);
		expect((await audits(h, "tool_call_refused")).map((a) => a.data)).toEqual([
			{ tool_name: "create_lead", code: "one_proposal_per_turn" },
		]);
		// The refused call never reached the registry: one execution, the proposal's.
		expect(
			(await audits(h, "tool_executed")).map(
				(a) => (a.data as { tool_name: string }).tool_name,
			),
		).toEqual(["save_caller_details"]);
	});

	test("the read-back reported played to its end makes the action awaited", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, turnId, emitted } = pc;
		// Not at turn end: only a report sets the wait.
		expect(await auditActions(h)).not.toContain("reply_awaited");
		expect(await report(h, turnId, emitted, false)).toEqual({ ok: true });
		expect((await audits(h, "reply_awaited")).map((a) => a.data)).toEqual([
			{ tool_name: "save_caller_details" },
		]);
	});

	test("a read-back said sentence by sentence ends the turn's speech", async () => {
		pc = await proposingCall([saveDetails(), { events: say("Okay.") }]);
		const { h, events, content } = pc;
		await collect(h.session.handleInput({ kind: "speech", text: "Hm." }));
		const tool = JSON.parse(
			toolMessageOf(h.scripted.requests[1], "save_caller_details"),
		);
		const speak = String(tool.spoken_to_caller_by_system);
		expect(speak.startsWith(content)).toBe(true);
		const parts = sentences(speak);
		const k = parts.length;
		expect(k).toBeGreaterThan(1);
		// Each sentence is its own say event, and they are the last ones of the turn.
		expect(said(events).slice(-k)).toEqual(parts);
		expect(said(events).slice(-k).join(" ")).toBe(speak);
		const lastSay = events.findLastIndex((e) => e.type === "say");
		expect(events.slice(lastSay + 1).map((e) => e.type)).toEqual(["turn_end"]);
		// The read-back reaches the model's history only as the tool's spoken segment.
		const messages = h.scripted.requests[1]?.messages ?? [];
		const carrying = messages.filter((m) =>
			JSON.stringify(m).includes(NAME_SENTENCE),
		);
		expect(carrying).toHaveLength(1);
		expect(carrying[0]?.role).toBe("tool");
	});
});

describe("the wait is set only by a report that covers the read-back content", () => {
	test("a report cut inside the read-back content does not make it awaited", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, turnId, actionId } = pc;
		expect(await report(h, turnId, NAME_SENTENCE, true)).toEqual({ ok: true });
		// The report was accepted and applied: stored text cut, flag set.
		expect(await lastAssistant(h)).toEqual({
			text: NAME_SENTENCE,
			was_interrupted: true,
		});
		expect(await auditActions(h)).not.toContain("reply_awaited");
		expect((await actionRow(h, actionId)).readBackSpokenAt).toBeNull();
	});

	test("a report cut only in the trailing question still makes it awaited", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, turnId, content, actionId } = pc;
		expect(await report(h, turnId, `${content} Is`, true)).toEqual({
			ok: true,
		});
		expect(await lastAssistant(h)).toEqual({
			text: `${content} Is`,
			was_interrupted: true,
		});
		expect((await audits(h, "reply_awaited")).map((a) => a.data)).toEqual([
			{ tool_name: "save_caller_details" },
		]);
		expect((await actionRow(h, actionId)).readBackSpokenAt).not.toBeNull();
	});

	test("a shorter later report clears the wait", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, turnId, emitted } = pc;
		await report(h, turnId, emitted, false);
		expect(await auditActions(h)).toContain("reply_awaited");
		expect(await report(h, turnId, NAME_SENTENCE, true)).toEqual({ ok: true });
		expect((await audits(h, "reply_wait_cleared")).map((a) => a.data)).toEqual([
			{ tool_name: "save_caller_details" },
		]);
		const order = await auditActions(h);
		expect(order.lastIndexOf("reply_wait_cleared")).toBeGreaterThan(
			order.lastIndexOf("reply_awaited"),
		);
	});

	test("a shorter later report withdraws the hearing it made", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, turnId, emitted, actionId: id } = pc;
		await report(h, turnId, emitted, false);
		expect((await actionRow(h, id)).readBackSpokenAt).not.toBeNull(); // precondition
		await report(h, turnId, NAME_SENTENCE, true);
		expect((await actionRow(h, id)).readBackSpokenAt).toBeNull();
		expect((await actionRow(h, id)).status).toBe("proposed");
		expect(await auditActions(h)).toContain("read_back_spoken_withdrawn");
		expect(
			(await audits(h, "read_back_spoken_withdrawn")).map((a) => a.data),
		).toEqual([{ tool_name: "save_caller_details" }]);
	});

	test("a shorter report does not withdraw a hearing from an earlier turn", async () => {
		// Turn 2: the model says the same read-back again as its own words (no new proposal).
		// Task 11 (ruling I): turn 2's question is an awaited reply; the judge keeps it, so the
		// model's round runs (a failed judge would go to the keypad without one).
		pc = await proposingCall([saveDetails(), repeatReadBack], {
			judge: ["unclear"],
		});
		const { h, turnId, emitted, actionId: id } = pc;
		await report(h, turnId, emitted, false);
		const heard = await actionRow(h, id);
		expect(heard.readBackSpokenAt).not.toBeNull(); // heard in turn 1
		h.services.clock.advance(1_000);
		const t2events = await collect(
			h.session.handleInput({ kind: "speech", text: "Sorry, say that again?" }),
		);
		expect(said(t2events).join(" ")).toContain(NAME_SENTENCE); // precondition
		const t2 = turnIdOf(t2events);
		expect(await report(h, t2, said(t2events).join(" "), false)).toEqual({
			ok: true,
		});
		expect(await report(h, t2, NAME_SENTENCE, true)).toEqual({ ok: true });
		const after = await actionRow(h, id);
		expect(after.readBackSpokenAt).toEqual(heard.readBackSpokenAt);
		expect(after.readBackTurnId).toEqual(heard.readBackTurnId);
		expect(await auditActions(h)).not.toContain("read_back_spoken_withdrawn");
	});
});
