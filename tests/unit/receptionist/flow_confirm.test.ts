// R-05 confirm-before-commit cases, moved unchanged from flow.test.ts (wave 2 task 10,
// ruling J: flow.test.ts was over 400 lines).
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { contacts, pendingActions, tasks } from "../../../src/db/schema.js";
import { EVENTS } from "../../../src/receptionist/lines.js";
import { expectKeyThenNothingSaved } from "./keypad_flow_support.js";
import {
	auditOf,
	collect,
	type Harness,
	openSession,
	played,
	said,
	toolMessageOf,
	tools,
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
				// Task 10: the caller's plain "yes" is decided by code; the model only answers.
				{ events: say("Anything else I can help with?") },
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
		const reply = await collect(
			h.session.handleInput({ kind: "speech", text: "yes, that's right" }),
		);
		expect(said(reply)).toEqual([
			"Thank you, I've saved your details.",
			"Anything else I can help with?",
		]);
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
		expect(h.judge.requests).toHaveLength(0);
		const committed = (await auditOf(h.db)).find(
			(a) => a.action === "action_committed",
		);
		expect(committed?.data).toMatchObject({ confirmed_by: "voice" });
	});

	/**
	 * A heard read-back, then a low-confidence "Yes." kept as unclear (the model answers, code
	 * re-asks). Task 12: `report` says whether the re-ask turn is reported played to the end.
	 */
	async function lowConfidenceYes(report: boolean, after: string) {
		h = await openSession({
			config: CA,
			steps: [
				tools({ id: "s1", name: "save_caller_details", args: DETAILS }),
				{ events: say("Sorry, I didn't catch that.") },
				{ events: say(after) },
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
		// Task 10: the read-back always asks by voice; confidence is judged on the reply.
		expect(said(readBack).join(" ")).toContain("Is that right?");
		expect(said(readBack).join(" ")).not.toContain("press 1");
		const reasked = await collect(
			h.session.handleInput({ kind: "speech", text: "Yes.", confidence: 0.3 }),
		);
		expect(await verifiedContacts(h)).toHaveLength(0);
		expect(
			(await h.db.select().from(pendingActions)).map((r) => r.status),
		).toEqual(["proposed"]);
		expect(
			(await auditOf(h.db)).filter((a) => a.action === "reply_checked"),
		).toEqual([
			{
				action: "reply_checked",
				data: {
					tool_name: "save_caller_details",
					verdict: "unclear",
					failed: false,
					via: "low_confidence",
				},
			},
		]);
		expect(h.judge.requests).toHaveLength(0);
		// Task 12: the key decides only a read-back heard to the end and awaited.
		if (report) await played(h, reasked);
		const events = await collect(
			h.session.handleInput({ kind: "dtmf", digits: "1" }),
		);
		return { harness: h, events };
	}

	it("a low-confidence yes keeps the read-back, and digit 1 commits without the model deciding", async () => {
		const { harness, events } = await lowConfidenceYes(
			true,
			"Thank you, that's confirmed.",
		);
		// The outcome is spoken by code, then the model answers.
		expect(said(events)).toEqual([
			"Thank you, I've saved your details.",
			"Thank you, that's confirmed.",
		]);
		expect(await verifiedContacts(harness)).toHaveLength(1);
		expect(
			JSON.parse(
				toolMessageOf(harness.scripted.requests[2], "save_caller_details"),
			).data,
		).not.toHaveProperty("confirmation_mode");
		const lastUser = harness.scripted.requests[2]?.messages
			.filter((m) => m.role === "user")
			.at(-1);
		expect(lastUser?.role === "user" && lastUser.text).toMatch(
			/^\[system: the caller agreed; save_caller_details was carried out/,
		);
		const committed = (await auditOf(harness.db)).find(
			(a) => a.action === "action_committed",
		);
		expect(committed?.data).toMatchObject({ confirmed_by: "dtmf" });
	});

	// Task 12 (ruling E): the mirror. The re-ask is never reported played, so nothing is awaited.
	it("a low-confidence yes keeps the read-back, and digit 1 on a re-ask not reported played commits nothing", async () => {
		const { harness } = await lowConfidenceYes(false, "Okay.");
		expect(await verifiedContacts(harness)).toHaveLength(0);
		expect(
			(await harness.db.select().from(pendingActions)).map((r) => r.status),
		).toEqual(["proposed"]);
		const recorded = (await auditOf(harness.db)).map((a) => a.action);
		for (const absent of [
			"action_confirmed",
			"action_committed",
			"action_refused",
		])
			expect(recorded, absent).not.toContain(absent);
		// The key reached the model, followed by the nothing-saved event.
		expectKeyThenNothingSaved(harness.scripted.requests[2], "1");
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
		// Task 12: keypad 2 closes the awaited, heard read-back declined by dtmf.
		const users = (h.scripted.requests[1]?.messages ?? []).flatMap((m) =>
			m.role === "user" ? [m.text] : [],
		);
		expect(users.at(-1)).toBe(EVENTS.declined_by_caller("save_caller_details"));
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
