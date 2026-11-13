// Wave 2 task 12, coordinator's additions B and C (split from keypad_flow.test.ts for size).
// B: the card path comes first: a keypad entry that held a card number is never read as 1 or 2
// for a read-back. C (review focus 3): a spoken "yes" and keypad 1 back to back give exactly one
// commit, in either order and when both start at once. PGlite runs one connection, so the "same
// instant" case here interleaves two turns of one session over serialized transactions; the true
// race of two connections is the PostgreSQL proof (tests/postgres/action_commit_race.pgtest.ts,
// task 6, BLOCKED until a PostgreSQL server is available).
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { LINES } from "../../../src/receptionist/lines.js";
import type { CallerInput } from "../../../src/receptionist/types.js";
import {
	awaitedCall,
	contactRows,
	coreOf,
	lastUserText,
	reply,
	SAVED_LINE,
} from "./confirmation_flow_support.js";
import {
	DECISIONS,
	expectAwaited,
	expectKeyThenNothingSaved,
	NOTHING_SAVED,
	outcomeOf,
	PAN,
	press,
	spiedRegistry,
} from "./keypad_flow_support.js";
import {
	actionRow,
	audits,
	CA,
	NAME_SENTENCE,
	proposingCall,
	report,
	saveDetails,
} from "./one_pending_support.js";
import { auditCount, userTexts } from "./reask_support.js";
import {
	actions,
	auditActions,
	collect,
	type Harness,
	played,
	said,
	turnIdOf,
} from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

async function expectNoDecision(harness: Harness): Promise<void> {
	const recorded = await auditActions(harness);
	for (const absent of DECISIONS)
		expect(recorded, absent).not.toContain(absent);
}

describe("the card path comes first (addition B)", () => {
	test.each(["#1", "#2", "#1#"])(
		"a card entry ending in %s on the awaited read-back commits and declines nothing",
		async (ending) => {
			const { registry, commits } = spiedRegistry();
			const call = await awaitedCall([], { registry });
			h = call.h;
			// Positive precondition: a plain 1 or 2 here would be decided.
			await expectAwaited(h, call.actionId);
			const events = await press(h, `${PAN}${ending}`);
			// The card path ran: the fixed line, the count-only audit, no model request.
			expect(said(events)).toEqual([LINES.no_payment_details]);
			expect((await audits(h, "card_redacted")).map((a) => a.data)).toEqual([
				{ count: 1 },
			]);
			expect(h.scripted.requests).toHaveLength(1);
			// No commit, no decline: the read-back is untouched.
			expect(commits).not.toHaveBeenCalled();
			await expectNoDecision(h);
			const row = await actionRow(h, call.actionId);
			expect(row.status).toBe("proposed");
			expect(row.result).toBeNull();
			expect(await contactRows(h)).toEqual([]);
		},
	);
});

describe("keypad 2 with nothing awaited (task 12)", () => {
	test("keypad 2 with nothing awaited declines nothing and tells the model", async () => {
		const { registry, commits } = spiedRegistry();
		const call = await proposingCall(
			[saveDetails(), { events: say("Let me read that again.") }],
			{ registry },
		);
		h = call.h;
		expect((await actionRow(h, call.actionId)).readBackSpokenAt).toBeNull();
		expect(coreOf(h).awaitingReplyFor).toBeUndefined();
		const events = await press(h, "2");
		expect(commits).not.toHaveBeenCalled();
		await expectNoDecision(h);
		const row = await actionRow(h, call.actionId);
		expect(row.status).toBe("proposed");
		expect(row.result).toBeNull();
		expectKeyThenNothingSaved(h.scripted.requests[1], "2");
		expect(said(events).join(" ")).toContain(call.content); // repeated by code
	});
});

describe("spoken yes and keypad 1 back to back (addition C, review focus 3)", () => {
	test("keypad 1 then a voice yes: one commit; the yes is a no-op", async () => {
		const { registry, commits } = spiedRegistry();
		const call = await awaitedCall(
			[{ events: say("Anything else?") }, { events: say("Okay.") }],
			{ registry },
		);
		h = call.h;
		await expectAwaited(h, call.actionId);
		const key = await press(h, "1");
		expect(said(key)).toEqual([SAVED_LINE, "Anything else?"]);
		expect(outcomeOf(lastUserText(h.scripted.requests[1])).status).toBe("ok");
		await played(h, key);
		expect(coreOf(h).awaitingReplyFor).toBeUndefined();
		await reply(h, "Yes.");
		expect(commits).toHaveBeenCalledTimes(1);
		const committed = await audits(h, "action_committed");
		expect(committed).toHaveLength(1);
		expect(committed[0]?.data).toMatchObject({ confirmed_by: "dtmf" });
		expect(await audits(h, "action_confirmed")).toHaveLength(1);
		expect(await audits(h, "action_refused")).toEqual([]);
		// The yes was not checked: it went to the model, told that nothing was saved.
		expect(await audits(h, "reply_checked")).toEqual([]);
		const users = userTexts(h.scripted.requests[2]);
		expect(users.slice(-2)).toEqual(["Yes.", NOTHING_SAVED]);
		expect(await contactRows(h)).toHaveLength(1);
	});

	const YES: CallerInput = { kind: "speech", text: "Yes." };
	const KEY: CallerInput = { kind: "dtmf", digits: "1" };
	test.each([
		{ first: "voice", inputs: [YES, KEY] },
		{ first: "keypad", inputs: [KEY, YES] },
	])(
		"a voice yes and keypad 1 started at once ($first first): exactly one commit",
		async ({ inputs }) => {
			const { registry, commits } = spiedRegistry();
			const call = await awaitedCall(
				[{ events: say("Anything else?") }, { events: say("Okay.") }],
				{ registry },
			);
			const harness = call.h;
			h = harness;
			await expectAwaited(harness, call.actionId);
			await Promise.all(
				inputs.map((input) => collect(harness.session.handleInput(input))),
			);
			expect((await actionRow(harness, call.actionId)).status).toBe(
				"confirmed",
			);
			expect(await audits(harness, "action_committed")).toHaveLength(1);
			expect(await audits(harness, "action_confirmed")).toHaveLength(1);
			// The other input was a no-op: no second attempt, no refusal left behind.
			expect(commits).toHaveBeenCalledTimes(1);
			expect(await audits(harness, "action_refused")).toEqual([]);
			expect(
				harness.scripted.requests.some((r) =>
					userTexts(r).includes(NOTHING_SAVED),
				),
			).toBe(true);
			expect(await contactRows(harness)).toHaveLength(1);
		},
	);
});

describe("keypad at the model-call cap (ruling H, task 12)", () => {
	test("at the cap, keypad 1 when the keypad prompt was cut inside the read-back commits nothing; the call closes politely", async () => {
		const { registry, commits } = spiedRegistry();
		const call = await awaitedCall([], {
			config: { ...CA, limits: { max_model_calls_per_call: 1 } },
			registry,
		});
		h = call.h;
		const prompt = await reply(h, "Sounds good.");
		// Cut after "Sorry, I didn't catch that." and the first read-back sentence.
		const cut = said(prompt).slice(0, 2).join(" ");
		expect(cut).toContain(NAME_SENTENCE);
		expect(await report(h, turnIdOf(prompt), cut, true)).toEqual({ ok: true });
		// Heard by the first turn and still the latest heard, but the prompt is not awaited.
		expect((await actionRow(h, call.actionId)).readBackSpokenAt).not.toBeNull();
		expect(await auditCount(h, "reply_awaited")).toBe(1);
		expect(coreOf(h).awaitingReplyFor).toBeUndefined();
		const events = await press(h, "1");
		expect(commits).not.toHaveBeenCalled();
		await expectNoDecision(h);
		expect((await actionRow(h, call.actionId)).status).toBe("proposed");
		expect(said(events).at(-1)).toBe(LINES.limit_close);
		expect(actions(events)).toContain("hangup");
		expect((await audits(h, "limit_reached"))[0]?.data).toMatchObject({
			limit: "model_calls",
		});
		expect(h.scripted.requests).toHaveLength(1);
	});
});
