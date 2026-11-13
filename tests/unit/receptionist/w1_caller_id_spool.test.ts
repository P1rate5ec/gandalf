// N06 (wave 1, Task 4): the raw transport caller ID is normalised once, at session start.
// With the database down from the start, the greeting never replaces it with the stored
// call row, so the spool record and the fallback's "number you're calling from" question
// are where a raw placeholder or a non-E.164 value would leak. Neither may use it.
import { expect, test } from "vitest";
import { LINES } from "../../../src/receptionist/lines.js";
import { collect, openSession, said } from "./support.js";

test.each(["anonymous", "+1 416 555 0101"])(
	"database down from the start: raw caller ID %s is never used",
	async (from) => {
		const h = await openSession({ from });
		h.outage.goDown();
		await collect(h.session.greet());
		expect(
			said(
				await collect(
					h.session.handleInput({ kind: "speech", text: "Ana Lima" }),
				),
			),
		).toEqual([LINES.fallback_ask_number]);
		await h.session.end("caller_hangup");
		expect(h.spool.records[0]?.call.from_e164).toBeNull();
		expect(h.spool.records[0]?.captured).toEqual({ name: "Ana Lima" });
		await h.close();
	},
);

test("control: a valid caller ID is offered and spooled", async () => {
	const h = await openSession({ from: "+14165550101" });
	h.outage.goDown();
	await collect(h.session.greet());
	expect(
		said(
			await collect(
				h.session.handleInput({ kind: "speech", text: "Ana Lima" }),
			),
		),
	).toEqual([LINES.fallback_ask_use_caller_id]);
	await h.session.end("caller_hangup");
	expect(h.spool.records[0]?.call.from_e164).toBe("+14165550101");
	await h.close();
});
