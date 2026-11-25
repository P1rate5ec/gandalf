// A listening sound over a read-back decides nothing; a yes to one not fully heard never commits.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { reply } from "./confirmation_flow_support.js";
import {
	actionRow,
	audits,
	type ProposingCall,
	proposingCall,
	report,
	saveDetails,
} from "./one_pending_support.js";
import { actions, played, said, turnIdOf } from "./support.js";

let call: ProposingCall;
afterEach(async () => {
	await call.h.close();
});
async function open(later: Parameters<typeof proposingCall>[0] = []) {
	call = await proposingCall([saveDetails(), ...later]);
}
const status = async () => (await actionRow(call.h, call.actionId)).status;
const FIRST = "I have your name as Ana Lima.";

describe("a listening sound while a read-back is still being said", () => {
	test.each(["Mm-hm.", "okay", "Right."])(
		"%s: neither confirmed nor closed, no model asked, the read-back said again",
		async (text) => {
			await open();
			await report(call.h, call.turnId, FIRST, true);
			const asked = call.h.scripted.requests.length;
			const events = await reply(call.h, text);
			expect(said(events).join(" ")).toBe(call.emitted);
			expect(await status()).toBe("proposed");
			expect(call.h.scripted.requests).toHaveLength(asked);
			expect(await audits(call.h, "read_back_backchannel")).toHaveLength(1);
			expect(await audits(call.h, "reply_checked")).toEqual([]);
		},
	);

	test("over the closing question too: the same", async () => {
		await open();
		await report(call.h, call.turnId, `${call.content} Is`, true);
		await reply(call.h, "okay");
		expect(await status()).toBe("proposed");
	});

	test("then the whole of it is heard and the yes commits", async () => {
		await open([{ events: say("Anything else?") }]);
		await report(call.h, call.turnId, FIRST, true);
		const again = await reply(call.h, "mm-hm");
		await played(call.h, again);
		await reply(call.h, "Yes.");
		expect(await status()).toBe("confirmed");
	});

	test("again and again: the keypad is asked for, and it is never closed as unheard", async () => {
		await open();
		let turn = call.turnId;
		let last: Awaited<ReturnType<typeof reply>> = [];
		for (let i = 0; i < 3; i++) {
			await report(call.h, turn, FIRST, true);
			last = await reply(call.h, "okay");
			turn = turnIdOf(last);
		}
		expect(actions(last)).toEqual(["collect_dtmf"]);
		expect(await status()).toBe("proposed");
		expect(await audits(call.h, "read_back_never_heard")).toEqual([]);
	});
});

describe("a yes to a read-back not yet fully heard", () => {
	test.each(["Yes.", "yeah", "Yes, that's right."])(
		"%s never commits; the read-back is said again",
		async (text) => {
			await open([{ events: say("") }]);
			await report(call.h, call.turnId, FIRST, true);
			const events = await reply(call.h, text);
			expect(await status()).toBe("proposed");
			expect(said(events).join(" ")).toContain(call.emitted);
		},
	);

	test("a yes after hearing all of the content still commits", async () => {
		await open([{ events: say("Anything else?") }]);
		await report(call.h, call.turnId, `${call.content} Is`, true);
		await reply(call.h, "Yes.");
		expect(await status()).toBe("confirmed");
	});

	test("an okay to a read-back heard to its end is an answer, as before", async () => {
		await open([{ events: say("Anything else?") }]);
		await report(call.h, call.turnId, call.emitted, false);
		await reply(call.h, "okay");
		expect(await audits(call.h, "reply_checked")).toHaveLength(1);
	});
});
