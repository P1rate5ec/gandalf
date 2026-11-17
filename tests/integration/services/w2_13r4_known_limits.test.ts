// Known limits of the ruling "turns carry their stored identity", pinned so that a later change
// shows up here. Each passes today by design; when the limit is closed, its pin is replaced.
// - KL-1 (REGISTERED, ruling item 5): a card split between two sessions of one call, the second
//   session started with the database down. Neither session holds both halves: each half stays
//   as said in the stored transcript.
// - KL-2 (FOUND IN ROUND 4, the same limit is wider): no session loads a call's stored turns
//   when it resumes (call_session.ts greeting(): startCall only; the transcript, the model's
//   history and the cross-turn card check start empty). So the split is not recognised either
//   when the second session started with the database UP, live or across a later outage; and the
//   second session's first model request holds none of the first session's words.
// (KL-3 of the first round 4 report, the lost commit reply, is closed by the revised ruling and
// is now the proof OP-25f in w2_13r4_identity_rule.test.ts.)
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import {
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import { CARD_FIRST_HALF, CARD_SECOND_HALF } from "./w2_13r_support.js";
import { replayUp, rowsOf, speakIn } from "./w2_13r4_support.js";

let h: Harness | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

describe("Known limits of the identity rule (pins)", () => {
	for (const start of ["database down", "database up"] as const)
		test(`${start === "database down" ? "KL-1 KNOWN LIMIT (registered)" : "KL-2 KNOWN LIMIT (found in round 4)"}: a card split between two sessions, the second started with the ${start}: each half stays as said`, async () => {
			const x = await openSession({
				is_simulated: false,
				steps: [{ events: say("Okay.") }, { events: say("Go on.") }],
			});
			h = x;
			await collect(x.session.greet());
			await speakIn(x.session, CARD_FIRST_HALF);
			await x.session.end("caller_hangup");
			const s2 = x.another();
			if (start === "database down") x.outage.goDown();
			await collect(s2.greet());
			await speakIn(s2, CARD_SECOND_HALF);
			await s2.end("caller_hangup");
			if (start === "database down") await replayUp(x);
			const callerTexts = (await rowsOf(x.db, x.session.callId))
				.filter((r) => r.role === "caller")
				.map((r) => r.text);
			expect(callerTexts).toEqual([CARD_FIRST_HALF, CARD_SECOND_HALF]);
		});

	test("KL-2 KNOWN LIMIT (found in round 4): a resumed session loads no stored turns: its first model request holds none of the first session's words", async () => {
		const x = await openSession({
			is_simulated: false,
			steps: [{ events: say("Okay.") }, { events: say("Okay.") }],
		});
		h = x;
		await collect(x.session.greet());
		await speakIn(x.session, "the first session's words about the porch");
		await x.session.end("caller_hangup");
		const s2 = x.another();
		await collect(s2.greet());
		await speakIn(s2, "the second session's words");
		expect(
			x.scripted.requests,
			"two model requests (precondition)",
		).toHaveLength(2);
		const second = JSON.stringify(x.scripted.requests[1]);
		expect(second).toContain("the second session's words");
		expect(second).not.toContain("about the porch");
		await s2.end("caller_hangup");
	});
});
