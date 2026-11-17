// KL-4 KNOWN LIMIT (registered by the coordinator after round 5, not fixed): the greeting's row
// write commits but its reply is lost; the session spools and stores the turn again under the
// same id with the fallback's first words after the greeting. Replay finds the row by that id and
// leaves it, because the longer text is not a card redaction of the stored one (the id rule's
// only rewrite). So those assistant words reach the spool record but not the stored transcript.
// No caller word is lost. This pin records today's behaviour so a change to it shows up.
import { afterEach, describe, expect, test } from "vitest";
import {
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import { LostCommitReply } from "./w2_13r2_support.js";
import { replayUp, rowIdOf, rowsOf, speakIn } from "./w2_13r4_support.js";

let h: Harness | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

describe("KL-4: an assistant turn stored again after a lost reply keeps its first text", () => {
	test("KL-4 KNOWN LIMIT (registered): the greeting's later words reach the spool record but not the stored row", async () => {
		const x = await openSession({ is_simulated: false });
		h = x;
		const lost = new LostCommitReply(x);
		lost.arm("call_turns");
		await collect(x.session.greet());
		expect(lost.fired, "the greeting's write committed").toContain(
			"call_turns",
		);
		await speakIn(x.session, "my name is Zorbo Testcaller");
		await x.session.end("caller_hangup");
		x.outage.goUp();
		const [committed] = await rowsOf(x.db, x.session.callId);
		const turn = x.spool.records
			.at(-1)
			?.turns.find(
				(t) => t.role === "assistant" && rowIdOf(t) === committed?.id,
			);
		expect(committed?.role, "the committed greeting row").toBe("assistant");
		expect(
			turn !== undefined &&
				committed !== undefined &&
				turn.text.length > committed.text.length &&
				turn.text.startsWith(committed.text),
			"the record's turn (same id) holds the greeting and more",
		).toBe(true);
		await replayUp(x);
		const after = (await rowsOf(x.db, x.session.callId)).filter(
			(r) => r.id === committed?.id,
		);
		expect(
			after.map((r) => r.text),
			"the stored row keeps its first text",
		).toEqual([committed?.text]);
		expect(
			(await rowsOf(x.db, x.session.callId)).some((r) => r.text === turn?.text),
			"the longer text is stored nowhere",
		).toBe(false);
	});
});
