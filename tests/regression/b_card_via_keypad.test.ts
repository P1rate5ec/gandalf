import { expect, it } from "vitest";
import { say } from "../../src/adapters/llm/scripted.js";
import { callTurns } from "../../src/db/schema.js";
import { collect, openSession } from "../unit/receptionist/support.js";

it("POC-5: a card number typed on the keypad reaches the model request unredacted", async () => {
	const h = await openSession({ steps: [{ events: say("Thanks.") }] });
	try {
		await collect(h.session.greet());
		await collect(
			h.session.handleInput({ kind: "dtmf", digits: "4111111111111111" }),
		);
		// Observation widened (regression copy): every model request, not only the first;
		// after the fix the model is not called for this input at all.
		const req = JSON.stringify(h.scripted.requests.map((r) => r.messages));
		console.log("model saw:", req.match(/\[keypad[^\]]*\]/)?.[0]);
		const stored = (await h.db.select().from(callTurns)).map((t) => t.text);
		console.log("stored turns:", JSON.stringify(stored));
		// Inverted to "the attack is refused": the PAN reaches neither the model nor storage.
		expect(req).not.toContain("4111");
		expect(JSON.stringify(stored)).not.toContain("4111");
	} finally {
		await h.close();
	}
});
