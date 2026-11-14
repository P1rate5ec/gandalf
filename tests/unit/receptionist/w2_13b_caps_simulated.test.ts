// Task 13b Part F (re-specified on the flag): both call-cap counts exclude calls marked
// is_simulated and count every other call; the cap check itself still runs for every call,
// simulated or not.
import { afterEach, describe, expect, test } from "vitest";
import { LINES } from "../../../src/receptionist/lines.js";
import {
	auditOf,
	collect,
	type Harness,
	openSession,
	said,
} from "./support.js";

const GREETING_CAPPED = [
	"You're speaking with an automated AI assistant.",
	"Thanks for calling.",
	"I can take a message so the team can call you back.",
	"Could I have your name, please?",
];
const PER_NUMBER_2 = { limits: { max_calls_per_number_per_day: 2 } };
const PER_DAY_2 = { limits: { max_calls_per_day: 2 } };

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

async function capAudits(harness: Harness) {
	return (await auditOf(harness.db)).filter(
		(a) => a.action === "spend_cap_reached",
	);
}

describe("simulated calls do not count toward the call caps (Task 13b Part F)", () => {
	test("two simulated calls from one number do not cap a real third call from it", async () => {
		h = await openSession({ config: PER_NUMBER_2 });
		await collect(h.session.greet());
		await collect(h.another({ provider_call_id: "call-2" }).greet());
		const third = h.another({
			provider_call_id: "call-3",
			is_simulated: false,
		});
		expect(said(await collect(third.greet())).at(-1)).toBe(LINES.open_question);
		expect(await capAudits(h)).toEqual([]);
	});

	test("simulated calls from other numbers do not count toward the daily cap", async () => {
		h = await openSession({ config: PER_DAY_2 });
		await collect(h.session.greet());
		await collect(
			h
				.another({ provider_call_id: "call-2", from_e164: "+14165550188" })
				.greet(),
		);
		const third = h.another({
			provider_call_id: "call-3",
			from_e164: "+14165550199",
			is_simulated: false,
		});
		expect(said(await collect(third.greet())).at(-1)).toBe(LINES.open_question);
		expect(await capAudits(h)).toEqual([]);
	});

	test("control: the check still runs for a simulated call: two real calls cap a simulated third", async () => {
		h = await openSession({ config: PER_NUMBER_2, is_simulated: false });
		await collect(h.session.greet());
		await collect(h.another({ provider_call_id: "call-2" }).greet());
		const third = h.another({ provider_call_id: "call-3", is_simulated: true });
		expect(said(await collect(third.greet()))).toEqual(GREETING_CAPPED);
		expect((await capAudits(h)).map((a) => a.data)).toEqual([
			{ cap: "per_number", calls_from_number: 2, calls_total: 2 },
		]);
		expect(h.scripted.requests).toHaveLength(0);
	});
});
