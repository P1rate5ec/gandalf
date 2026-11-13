import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { contacts, tasks } from "../../../src/db/schema.js";
import {
	actions,
	auditOf,
	collect,
	confirmLatest,
	type Harness,
	openSession,
	played,
	said,
	toolMessageOf,
	tools,
	turnsOf,
} from "./support.js";

const DETAILS = { full_name: "Ana Lima", phone: "416 555 0101" };
const CA = { locale: { default_country: "CA" } };

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

async function verifiedContacts(harness: Harness) {
	return (await harness.db.select().from(contacts)).filter(
		(c) => c.nameVerifiedAt !== null,
	);
}

describe("confirm before commit (R-05)", () => {
	it("refuses a confirmation in the same turn as the read-back and commits after the caller's next turn", async () => {
		h = await openSession({
			config: CA,
			steps: [
				// Task 9: a proposal ends the turn, so a confirmation in the same turn can only
				// come in the same response; the loop refuses it without running it.
				tools(
					{ id: "s1", name: "save_caller_details", args: DETAILS },
					{
						id: "c1",
						name: "confirm_action",
						args: { confirmation_id: "00000000-0000-4000-8000-000000000000" },
					},
				),
				confirmLatest("c2"),
				{ events: say("Thanks, that's saved.") },
			],
		});
		await collect(h.session.greet());
		await played(
			h,
			await collect(
				h.session.handleInput({
					kind: "speech",
					text: "I'm Ana Lima, four one six five five five zero one zero one",
				}),
			),
		);
		expect(h.scripted.requests).toHaveLength(1);
		expect(await verifiedContacts(h)).toHaveLength(0);
		await collect(
			h.session.handleInput({ kind: "speech", text: "yes, that's right" }),
		);
		const firstConfirm = toolMessageOf(
			h.scripted.requests[1],
			"confirm_action",
		);
		expect(JSON.parse(firstConfirm)).toEqual({
			status: "refused",
			code: "one_proposal_per_turn",
		});
		const saved = await verifiedContacts(h);
		expect(saved).toHaveLength(1);
		expect(saved[0]?.phoneE164).toBe("+14165550101");
	});

	it("low confidence asks for the keypad and digit 1 commits without the model deciding", async () => {
		h = await openSession({
			config: CA,
			steps: [
				tools({ id: "s1", name: "save_caller_details", args: DETAILS }),
				{ events: say("Thank you, that's confirmed.") },
			],
		});
		await collect(h.session.greet());
		const readBack = await played(
			h,
			await collect(
				h.session.handleInput({
					kind: "speech",
					text: "Ana Lima, four one six five five five oh one oh one",
					confidence: 0.3,
				}),
			),
		);
		// Task 9: the proposal ended the turn; the server spoke the keypad instructions.
		expect(said(readBack).join(" ")).toContain("To confirm, press 1.");
		expect(await verifiedContacts(h)).toHaveLength(0);
		const events = await collect(
			h.session.handleInput({ kind: "dtmf", digits: "1" }),
		);
		expect(said(events)).toEqual(["Thank you, that's confirmed."]);
		expect(await verifiedContacts(h)).toHaveLength(1);
		expect(
			JSON.parse(toolMessageOf(h.scripted.requests[1], "save_caller_details"))
				.data.confirmation_mode,
		).toBe("keypad");
		const lastUser = h.scripted.requests[1]?.messages
			.filter((m) => m.role === "user")
			.at(-1);
		expect(lastUser?.role === "user" && lastUser.text).toMatch(
			/^\[keypad: caller pressed 1; save_caller_details confirmed/,
		);
		expect((await auditOf(h.db)).map((a) => a.action)).toContain(
			"action_committed",
		);
	});

	it("digit 2 tells the model the caller wants to change the details", async () => {
		h = await openSession({
			config: CA,
			steps: [
				tools({ id: "s1", name: "save_caller_details", args: DETAILS }),
				{ events: say("What should I change?") },
			],
		});
		await collect(h.session.greet());
		await played(
			h,
			await collect(
				h.session.handleInput({
					kind: "speech",
					text: "Ana Lima",
					confidence: 0.2,
				}),
			),
		);
		await collect(h.session.handleInput({ kind: "dtmf", digits: "2" }));
		expect(JSON.stringify(h.scripted.requests[1]?.messages)).toContain(
			"caller pressed 2; the caller wants to change the details",
		);
		expect(await verifiedContacts(h)).toHaveLength(0);
	});

	it("a still-proposed read-back is saved unverified at end, never verified", async () => {
		h = await openSession({
			config: CA,
			steps: [tools({ id: "s1", name: "save_caller_details", args: DETAILS })],
		});
		await collect(h.session.greet());
		await collect(
			h.session.handleInput({ kind: "speech", text: "Ana Lima here" }),
		);
		const summary = await h.session.end("caller_hangup");
		const rows = await h.db.select().from(contacts);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.fullName).toBe("Ana Lima");
		expect(rows[0]?.nameVerifiedAt).toBeNull();
		expect(rows[0]?.phoneVerifiedAt).toBeNull();
		expect(summary.contact_id).toBe(rows[0]?.id);
		expect(summary.end_reason).toBe("caller_hangup");
		// Substantive speech and no lead or task: a review task points at the call.
		const review = await h.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "review_unverified"));
		expect(review).toHaveLength(1);
		expect(summary.task_ids).toContain(review[0]?.id);
		expect(await h.session.end("caller_hangup")).toBe(summary);
	});
});

describe("human handoff (R-12)", () => {
	const TARGET = { handoff: { transfer_target_e164: "+14165550000" } };

	it("transfers to the configured target and a connected transfer ends as transferred", async () => {
		h = await openSession({
			config: TARGET,
			steps: [
				tools({
					id: "t1",
					name: "transfer_to_human",
					args: { reason: "caller_request" },
				}),
			],
		});
		await collect(h.session.greet());
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: "can I talk to a person" }),
		);
		expect(said(events)).toEqual(["I'll connect you with someone now."]);
		const transfer = events.find((e) => e.type === "action");
		expect(transfer).toEqual({
			type: "action",
			action: { kind: "transfer", target_e164: "+14165550000" },
		});
		await collect(h.session.noteTransferResult("connected"));
		const summary = await h.session.end("caller_hangup");
		expect(summary.end_reason).toBe("transferred");
	});

	it("a failed transfer says so and continues with callback capture through the model", async () => {
		h = await openSession({
			config: TARGET,
			steps: [
				tools({
					id: "t1",
					name: "transfer_to_human",
					args: { reason: "caller_request" },
				}),
				tools({
					id: "t2",
					name: "request_callback",
					args: { reason: "Wants to talk to a person" },
				}),
				// K-02: the tool speaks its own outcome; the model adds nothing.
				{ events: say("") },
			],
		});
		await collect(h.session.greet());
		await collect(
			h.session.handleInput({ kind: "speech", text: "a person please now" }),
		);
		const events = await collect(h.session.noteTransferResult("failed"));
		expect(said(events)).toEqual([
			"I'm sorry, I couldn't reach anyone right now.",
			"I've asked the team to call you back.",
		]);
		expect(JSON.stringify(h.scripted.requests[1]?.messages)).toContain(
			"[transfer failed",
		);
		const actionsLog = (await auditOf(h.db)).map((a) => a.action);
		expect(actionsLog).toContain("transfer_failed");
		const callback = await h.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "callback"));
		expect(callback).toHaveLength(1);
	});

	it("with no target there is no transfer action and the model offers a callback", async () => {
		h = await openSession({
			steps: [
				tools({
					id: "t1",
					name: "transfer_to_human",
					args: { reason: "caller_request" },
				}),
				{
					events: say(
						"I'm not able to transfer you right now, but I can have someone call you back.",
					),
				},
			],
		});
		await collect(h.session.greet());
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: "a person please" }),
		);
		expect(actions(events)).toEqual([]);
		expect(said(events)[0]).toMatch(/not able to transfer/);
	});
});

describe("silence and limits (R-17)", () => {
	it("re-prompts up to the configured count, then closes with a task and hangs up", async () => {
		h = await openSession({
			config: { limits: { silence_reprompts: 2 } },
			steps: [{ events: say("Tell me about the job.") }],
		});
		await collect(h.session.greet());
		await collect(
			h.session.handleInput({
				kind: "speech",
				text: "I need a new fence built",
			}),
		);
		const first = await collect(h.session.handleInput({ kind: "silence" }));
		const second = await collect(h.session.handleInput({ kind: "silence" }));
		const third = await collect(h.session.handleInput({ kind: "silence" }));
		expect(actions(first)).toEqual([]);
		expect(actions(second)).toEqual([]);
		expect(said(third)).toEqual([
			"I'll let you go for now. Please call back any time. Goodbye.",
		]);
		expect(actions(third)).toEqual(["hangup"]);
		expect(h.scripted.requests).toHaveLength(1);
		// Silence is not a caller turn: it can never satisfy confirm-after-read-back ordering.
		const callerTurns = (await turnsOf(h.db, h.session.callId)).filter(
			(t) => t.role === "caller",
		);
		expect(callerTurns).toHaveLength(1);
		const summary = await h.session.end("caller_hangup");
		expect(summary.end_reason).toBe("assistant_hangup");
		expect(
			await h.db.select().from(tasks).where(eq(tasks.kind, "callback")),
		).toHaveLength(1);
	});

	it("speech resets the silence counter", async () => {
		h = await openSession({
			config: { limits: { silence_reprompts: 1 } },
			steps: [{ events: say("Go on.") }],
		});
		await collect(h.session.greet());
		await collect(h.session.handleInput({ kind: "silence" }));
		await collect(
			h.session.handleInput({ kind: "speech", text: "sorry, hello" }),
		);
		const again = await collect(h.session.handleInput({ kind: "silence" }));
		expect(actions(again)).toEqual([]);
	});

	it("the turn cap closes the call politely with a callback task", async () => {
		h = await openSession({
			config: { limits: { max_turns: 2 } },
			steps: [{ events: say("Okay.") }, { events: say("Okay.") }],
		});
		await collect(h.session.greet());
		await collect(
			h.session.handleInput({ kind: "speech", text: "I need a deck built" }),
		);
		await collect(
			h.session.handleInput({ kind: "speech", text: "next spring maybe" }),
		);
		const third = await collect(
			h.session.handleInput({ kind: "speech", text: "hello?" }),
		);
		expect(said(third)[0]).toMatch(/have to end this call/);
		expect(actions(third)).toEqual(["hangup"]);
		expect(h.scripted.requests).toHaveLength(2);
		const summary = await h.session.end("caller_hangup");
		expect(summary.end_reason).toBe("limit_reached");
		expect(
			await h.db.select().from(tasks).where(eq(tasks.kind, "callback")),
		).toHaveLength(1);
	});

	it("the duration cap closes the call", async () => {
		h = await openSession({ config: { limits: { max_call_minutes: 5 } } });
		await collect(h.session.greet());
		h.services.clock.advance(5 * 60_000);
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: "hi" }),
		);
		expect(actions(events)).toEqual(["hangup"]);
		expect((await h.session.end("caller_hangup")).end_reason).toBe(
			"limit_reached",
		);
	});
});

describe("metrics (R-22)", () => {
	it("records per-turn brain timings on turn_end and in the stored turn", async () => {
		h = await openSession({ steps: [{ events: say("Hello there.") }] });
		await collect(h.session.greet());
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: "hi" }),
		);
		const end = events.at(-1);
		expect(end?.type).toBe("turn_end");
		if (end?.type !== "turn_end") return;
		expect(end.metrics.llm_calls).toBe(1);
		expect(end.metrics.llm_ttft_ms).toBeGreaterThan(0);
		expect(end.metrics.first_sentence_ms).toBeGreaterThan(0);
		expect(end.metrics.total_ms).toBeGreaterThanOrEqual(
			end.metrics.first_sentence_ms ?? 0,
		);
		const summary = await h.session.end("caller_hangup");
		expect(summary.metrics).toHaveLength(2);
	});
});
