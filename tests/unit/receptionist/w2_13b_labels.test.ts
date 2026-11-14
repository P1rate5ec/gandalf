// Task 13b Part A (carried in from wave 1): a capped call is not a "model failure". The
// owner-facing call summary and the callback task body say "call limit reached" (a cap is
// over) or "call limit could not be checked" (the cap check failed); a real model failure
// keeps its label. Neither text carries caller data.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { calls, tasks } from "../../../src/db/schema.js";
import { LINES } from "../../../src/receptionist/lines.js";
import type { CallSession } from "../../../src/receptionist/types.js";
import type * as SpendCapsModule from "../../../src/services/spend_caps.js";
import { checkSpendCaps } from "../../../src/services/spend_caps.js";
import { CALLER, collect, type Harness, openSession, said } from "./support.js";

// A pass-through by default; one test injects a one-time failure.
vi.mock("../../../src/services/spend_caps.js", async (importActual) => {
	const actual = await importActual<typeof SpendCapsModule>();
	return { ...actual, checkSpendCaps: vi.fn(actual.checkSpendCaps) };
});

/** Synthetic, obviously fake caller values; none may appear in a label. */
const NAME = "Zorbo Testcaller";
const OTHER_NUMBER = "+14165550199";
const SECRET_MESSAGE = "cap query exploded for +14165550101";
const PER_NUMBER_2 = { limits: { max_calls_per_number_per_day: 2 } };
const PER_DAY_2 = { limits: { max_calls_per_day: 2 } };

const BODY_TAIL =
	"Details were taken by the fallback script; the number is confirmed by the caller.";

let h: Harness | undefined;
afterEach(async () => {
	vi.mocked(checkSpendCaps).mockReset();
	await h?.close();
	h = undefined;
});

function harness(): Harness {
	if (h === undefined) throw new Error("no harness open");
	return h;
}

function call(n: number, from?: string): CallSession {
	return harness().another({
		provider_call_id: `call-${n}`,
		...(from !== undefined ? { from_e164: from } : {}),
	});
}

/** Name, then "use the number you are calling from": the fallback script finishes. */
async function giveNameAndConfirmNumber(session: CallSession): Promise<void> {
	expect(
		said(await collect(session.handleInput({ kind: "speech", text: NAME }))),
	).toEqual([LINES.fallback_ask_use_caller_id]);
	expect(
		said(await collect(session.handleInput({ kind: "dtmf", digits: "1" }))),
	).toContain(LINES.fallback_done);
}

async function summaryOf(callId: string): Promise<string | null | undefined> {
	const [row] = await harness()
		.db.select()
		.from(calls)
		.where(eq(calls.id, callId));
	return row?.summary;
}

async function callbackBodies(callId: string): Promise<string[]> {
	return (await harness().db.select().from(tasks))
		.filter((t) => t.kind === "callback" && t.callId === callId)
		.map((t) => t.body ?? "");
}

function expectNoCallerData(text: string): void {
	for (const value of [
		NAME,
		"Zorbo",
		CALLER,
		"4165550101",
		OTHER_NUMBER,
		"4165550199",
		SECRET_MESSAGE,
	])
		expect(text).not.toContain(value);
}

const summary = (callerTurns: number, label: string): string =>
	`Caller turns: ${callerTurns}. Leads: 0. Appointments: 0. Tasks: 1. Product requests: 0. Urgent: no. Mode at end: fallback (${label}).`;

describe("a capped call is labelled as a call limit, not a model failure (Task 13b Part A)", () => {
	test("over the per-number cap: summary and callback body say call limit reached", async () => {
		h = await openSession({ is_simulated: false, config: PER_NUMBER_2 });
		await collect(h.session.greet());
		await collect(call(2).greet());
		const third = call(3);
		await collect(third.greet());
		await giveNameAndConfirmNumber(third);
		await third.end("caller_hangup");
		expect(h.scripted.requests).toHaveLength(0);
		const text = await summaryOf(third.callId);
		expect(text).toBe(summary(2, "call limit reached"));
		const bodies = await callbackBodies(third.callId);
		expect(bodies).toEqual([
			`The assistant could not continue (call limit reached). ${BODY_TAIL}`,
		]);
		for (const t of [text ?? "", ...bodies]) {
			expect(t).not.toContain("model failure");
			expect(t).not.toContain("spend_cap");
			expectNoCallerData(t);
		}
	});

	test("over the daily cap: summary and callback body say call limit reached", async () => {
		h = await openSession({ is_simulated: false, config: PER_DAY_2 });
		await collect(h.session.greet());
		await collect(call(2).greet());
		const third = call(3, OTHER_NUMBER);
		await collect(third.greet());
		await giveNameAndConfirmNumber(third);
		await third.end("caller_hangup");
		expect(h.scripted.requests).toHaveLength(0);
		const text = await summaryOf(third.callId);
		expect(text).toBe(summary(2, "call limit reached"));
		const bodies = await callbackBodies(third.callId);
		expect(bodies).toEqual([
			`The assistant could not continue (call limit reached). ${BODY_TAIL}`,
		]);
		for (const t of [text ?? "", ...bodies]) {
			expect(t).not.toContain("model failure");
			expect(t).not.toContain("spend_cap");
			expectNoCallerData(t);
		}
	});

	test("a cap check that throws: summary and callback body say call limit could not be checked", async () => {
		h = await openSession({ is_simulated: false });
		vi.mocked(checkSpendCaps).mockRejectedValueOnce(
			new TypeError(SECRET_MESSAGE),
		);
		await collect(h.session.greet());
		await giveNameAndConfirmNumber(h.session);
		await h.session.end("caller_hangup");
		expect(h.scripted.requests).toHaveLength(0);
		const text = await summaryOf(h.session.callId);
		expect(text).toBe(summary(2, "call limit could not be checked"));
		const bodies = await callbackBodies(h.session.callId);
		expect(bodies).toEqual([
			`The assistant could not continue (call limit could not be checked). ${BODY_TAIL}`,
		]);
		for (const t of [text ?? "", ...bodies]) {
			expect(t).not.toContain("model failure");
			expect(t).not.toContain("spend_cap");
			expectNoCallerData(t);
		}
	});

	test("control: a real model failure keeps its model-failure label", async () => {
		h = await openSession({
			steps: [{ error: "timeout" }, { error: "timeout" }],
		});
		await collect(h.session.greet());
		expect(
			said(
				await collect(
					h.session.handleInput({
						kind: "speech",
						text: "I need a roof repair",
					}),
				),
			).at(-1),
		).toBe(LINES.fallback_ask_name);
		await giveNameAndConfirmNumber(h.session);
		await h.session.end("caller_hangup");
		expect(h.scripted.requests).toHaveLength(2);
		const text = await summaryOf(h.session.callId);
		expect(text).toBe(summary(3, "model failure: timeout"));
		const bodies = await callbackBodies(h.session.callId);
		expect(bodies).toEqual([
			`The assistant could not continue (timeout). ${BODY_TAIL}`,
		]);
		for (const t of [text ?? "", ...bodies]) {
			expect(t).not.toContain("call limit");
			expectNoCallerData(t);
		}
	});
});
