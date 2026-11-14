// O-6 part 2 (T-10): spend caps per caller number and per day, on top of the per-call caps.
// A capped call hears code-spoken lines only, makes no model request, raises no task at
// entry, and still gets the emergency script; a callback task comes only from the capture.
import { afterEach, describe, expect, test } from "vitest";
import { tasks } from "../../../src/db/schema.js";
import { SentenceSplitter } from "../../../src/domain/safety/index.js";
import { LINES } from "../../../src/receptionist/lines.js";
import type { CallSession } from "../../../src/receptionist/types.js";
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
const OPEN = "How can I help you today?";
const PER_NUMBER_2 = { limits: { max_calls_per_number_per_day: 2 } };

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

function harness(): Harness {
	if (h === undefined) throw new Error("no harness open");
	return h;
}

/** Call n (n >= 2) on the same database; call 1 is `h.session`. */
function call(n: number, from?: string | null): CallSession {
	return harness().another({
		provider_call_id: `call-${n}`,
		...(from !== undefined ? { from_e164: from } : {}),
	});
}

async function capAudits(): Promise<{ action: string; data: unknown }[]> {
	return (await auditOf(harness().db)).filter(
		(a) => a.action === "spend_cap_reached",
	);
}

async function callbacks(id: string) {
	return (await harness().db.select().from(tasks)).filter(
		(t) => t.kind === "callback" && t.callId === id,
	);
}

describe("spend caps per caller number and per day (O-6, T-10)", () => {
	test("the third call from one number in a day is capped: code lines, no model, task from the capture", async () => {
		h = await openSession({ is_simulated: false, config: PER_NUMBER_2 });
		await collect(h.session.greet());
		await collect(call(2).greet());
		const third = call(3);
		expect(said(await collect(third.greet()))).toEqual(GREETING_CAPPED);
		expect(
			said(
				await collect(third.handleInput({ kind: "speech", text: "Ana Lima" })),
			),
		).toEqual([LINES.fallback_ask_use_caller_id]);
		expect(
			said(await collect(third.handleInput({ kind: "dtmf", digits: "1" }))),
		).toContain(LINES.fallback_done);
		expect(h.scripted.requests).toHaveLength(0);
		expect(await capAudits()).toEqual([
			{
				action: "spend_cap_reached",
				data: { cap: "per_number", calls_from_number: 2, calls_total: 2 },
			},
		]);
		const tasksFor = await callbacks(third.callId);
		expect(tasksFor).toHaveLength(1);
		expect(tasksFor[0]?.title).toBe("Callback requested (assistant fallback)");
		expect(tasksFor[0]?.body).toContain("(call limit reached)");
	});

	test("the first two calls greet normally", async () => {
		h = await openSession({ is_simulated: false, config: PER_NUMBER_2 });
		expect(said(await collect(h.session.greet())).at(-1)).toBe(OPEN);
		expect(said(await collect(call(2).greet())).at(-1)).toBe(OPEN);
		expect(await capAudits()).toEqual([]);
	});

	test("a call exactly 24 hours later is not capped", async () => {
		h = await openSession({ is_simulated: false, config: PER_NUMBER_2 });
		await collect(h.session.greet());
		await collect(call(2).greet());
		h.services.clock.advance(86_400_000);
		expect(said(await collect(call(3).greet())).at(-1)).toBe(OPEN);
		expect(await capAudits()).toEqual([]);
	});

	test("the per-day cap applies to every number", async () => {
		h = await openSession({
			is_simulated: false,
			config: { limits: { max_calls_per_day: 2 } },
		});
		await collect(h.session.greet());
		await collect(call(2).greet());
		expect(said(await collect(call(3, "+14165550199").greet()))).toEqual(
			GREETING_CAPPED,
		);
		expect(await capAudits()).toEqual([
			{
				action: "spend_cap_reached",
				data: { cap: "per_day", calls_from_number: 0, calls_total: 2 },
			},
		]);
	});

	test("withheld caller IDs are not grouped by the per-number cap", async () => {
		h = await openSession({
			is_simulated: false,
			config: PER_NUMBER_2,
			from: null,
		});
		await collect(h.session.greet());
		await collect(call(2).greet());
		expect(said(await collect(call(3).greet())).at(-1)).toBe(OPEN);
		expect(await capAudits()).toEqual([]);
	});

	test("capped calls where nothing is said raise no callback task", async () => {
		h = await openSession({ is_simulated: false, config: PER_NUMBER_2 });
		await collect(h.session.greet());
		await collect(call(2).greet());
		const third = call(3);
		const fourth = call(4);
		await collect(third.greet());
		await third.end("caller_hangup");
		await collect(fourth.greet());
		await fourth.end("caller_hangup");
		expect(await callbacks(third.callId)).toEqual([]);
		expect(await callbacks(fourth.callId)).toEqual([]);
		expect((await capAudits()).map((a) => a.data)).toEqual([
			{ cap: "per_number", calls_from_number: 2, calls_total: 2 },
			{ cap: "per_number", calls_from_number: 3, calls_total: 3 },
		]);
		expect(h.scripted.requests).toHaveLength(0);
	});

	test("a capped caller who gives only a name and hangs up gets one callback task", async () => {
		h = await openSession({ is_simulated: false, config: PER_NUMBER_2 });
		await collect(h.session.greet());
		await collect(call(2).greet());
		const third = call(3);
		await collect(third.greet());
		await collect(third.handleInput({ kind: "speech", text: "Ana Lima" }));
		await third.end("caller_hangup");
		const tasksFor = await callbacks(third.callId);
		expect(tasksFor).toHaveLength(1);
		expect(tasksFor[0]?.body).toContain("(call limit reached)");
	});

	test("an emergency on a capped call still gets the script and an urgent task", async () => {
		h = await openSession({ is_simulated: false, config: PER_NUMBER_2 });
		await collect(h.session.greet());
		await collect(call(2).greet());
		const third = call(3);
		expect(said(await collect(third.greet()))).toEqual(GREETING_CAPPED);
		const spoken = said(
			await collect(
				third.handleInput({
					kind: "speech",
					text: "there's a fire in the kitchen",
				}),
			),
		);
		const splitter = new SentenceSplitter();
		const script = [
			...splitter.push(h.config.emergency.script_text),
			...splitter.flush(),
		];
		expect(spoken.slice(0, script.length)).toEqual(script);
		const urgent = (await h.db.select().from(tasks)).filter(
			(t) => t.kind === "urgent" && t.callId === third.callId,
		);
		expect(urgent).toHaveLength(1);
		expect(h.scripted.requests).toHaveLength(0);
	});
});
