/**
 * Model edge, fix round 3: the regression the full gate found after the merge (four end-to-end
 * fixtures: declined_then_hangup, heard_read_back_keypad, model_spoke_after_read_back,
 * voice_yes_then_keypad_one). MR-3 treated every clean model round with nothing to say, in a
 * turn where nothing had been said yet, as `empty_reply`; but a model round that follows code's
 * own handling of the caller's input (code decided the reply to a read-back, a key was pressed,
 * nothing was saved and code will repeat the read-back) may legitimately add nothing. The rule:
 * an empty round is unusable only when the model is the sole responder to the caller's own
 * words (the turn's model work began with the caller's words as the newest message) and
 * nothing has been said in the turn. The reviewer's MR-3 case still retries once and then takes
 * the controlled fallback.
 */
import { afterEach, describe, expect, it } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { reply } from "./confirmation_flow_support.js";
import {
	actionRow,
	audits,
	NAME_SENTENCE,
	proposingCall,
	saveDetails,
	WRAPPER,
} from "./one_pending_support.js";
import {
	collect,
	type Harness,
	openSession,
	played,
	said,
	tools,
} from "./support.js";

const APOLOGY =
	"I'm sorry, I'm having some trouble on my end, but I can still take a message.";
const nothing = { events: say("") };

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

describe("an empty model round after code handled the caller's input is a normal end", () => {
	it("a heard read-back declined by voice: one model round that adds nothing, no retry, no fallback (declined_then_hangup)", async () => {
		const call = await proposingCall([saveDetails(), nothing]);
		h = call.h;
		await played(h, call.events);
		const events = await reply(h, "No.");
		expect(h.scripted.requests).toHaveLength(2);
		expect((await actionRow(h, call.actionId)).status).toBe("declined");
		expect(said(events)).not.toContain(APOLOGY);
		expect(await audits(h, "llm_fallback_entered")).toEqual([]);
	});

	it("a yes over a cut-off read-back: the model adds nothing and code repeats the read-back, no retry (model_spoke_after_read_back, heard_read_back_keypad)", async () => {
		const call = await proposingCall([saveDetails(), nothing]);
		h = call.h;
		await played(h, call.events, NAME_SENTENCE);
		const events = await reply(h, "Yes.");
		expect(h.scripted.requests).toHaveLength(2);
		expect(said(events)).not.toContain(APOLOGY);
		expect(said(events)).toContain(NAME_SENTENCE);
		expect(said(events).at(-1)).toBe(WRAPPER);
	});

	it("a key pressed with nothing awaited: one model round that adds nothing, no retry, no fallback (voice_yes_then_keypad_one)", async () => {
		h = await openSession({ steps: [nothing] });
		await collect(h.session.greet());
		const events = await collect(
			h.session.handleInput({ kind: "dtmf", digits: "1" }),
		);
		expect(h.scripted.requests).toHaveLength(1);
		expect(said(events)).not.toContain(APOLOGY);
	});
});

describe("MR-3 still holds when the model is the only responder to the caller's words", () => {
	it("nothing to say twice to a question: retried once, then the controlled fallback", async () => {
		h = await openSession({ steps: [nothing, nothing] });
		await collect(h.session.greet());
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: "What are your hours?" }),
		);
		expect(h.scripted.requests).toHaveLength(2);
		expect(said(events)[0]).toBe(APOLOGY);
	});

	it("nothing to say once to a question: the retry's words are spoken", async () => {
		h = await openSession({
			steps: [nothing, { events: say("We open at nine.") }],
		});
		await collect(h.session.greet());
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: "What are your hours?" }),
		);
		expect(h.scripted.requests).toHaveLength(2);
		expect(said(events)).toEqual(["We open at nine."]);
	});

	it("a silent tool round, then nothing to say: still unusable (the rule looks at how the turn began, not at the newest message)", async () => {
		h = await openSession({
			steps: [
				tools({
					id: "t1",
					name: "get_business_info",
					args: { topic: "hours" },
				}),
				nothing,
				nothing,
			],
		});
		await collect(h.session.greet());
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: "What are your hours?" }),
		);
		expect(h.scripted.requests).toHaveLength(3);
		expect(said(events)[0]).toBe(APOLOGY);
	});
});
