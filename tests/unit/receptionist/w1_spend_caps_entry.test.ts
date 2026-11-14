// O-6 part 2 follow-up (Task 3b): the capped mode and its audit are in place before the
// first greeting sentence; a cap check that fails for a reason other than a database
// outage is treated as a capped call (never a dropped one, CLAUDE.md invariant 7); an
// outage during the check still enters spool mode. Also pins Task 3 behaviour that had
// no proof: the window edge, per-number winning over per-day, and the per-day flood.
import { afterEach, describe, expect, test, vi } from "vitest";
import { tasks } from "../../../src/db/schema.js";
import { SentenceSplitter } from "../../../src/domain/safety/index.js";
import { DependencyUnavailableError } from "../../../src/receptionist/dependency_error.js";
import { LINES } from "../../../src/receptionist/lines.js";
import type {
	CallSession,
	SessionLogger,
} from "../../../src/receptionist/types.js";
import type * as SpendCapsModule from "../../../src/services/spend_caps.js";
import {
	checkSpendCaps,
	SPEND_CAP_WINDOW_MS,
} from "../../../src/services/spend_caps.js";
import {
	auditOf,
	CALLER,
	collect,
	type Harness,
	openSession,
	said,
} from "./support.js";

// A pass-through by default, so every test here runs the real check unless it injects
// a one-time failure.
vi.mock("../../../src/services/spend_caps.js", async (importActual) => {
	const actual = await importActual<typeof SpendCapsModule>();
	return { ...actual, checkSpendCaps: vi.fn(actual.checkSpendCaps) };
});

const GREETING_CAPPED = [
	"You're speaking with an automated AI assistant.",
	"Thanks for calling.",
	"I can take a message so the team can call you back.",
	"Could I have your name, please?",
];
const PER_NUMBER_2 = { limits: { max_calls_per_number_per_day: 2 } };

let h: Harness | undefined;
afterEach(async () => {
	// Drops any one-time implementation left unused; the pass-through stays.
	vi.mocked(checkSpendCaps).mockReset();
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

async function auditsOf(
	action: string,
): Promise<{ action: string; data: unknown }[]> {
	return (await auditOf(harness().db)).filter((a) => a.action === action);
}

async function callbacks(id: string) {
	return (await harness().db.select().from(tasks)).filter(
		(t) => t.kind === "callback" && t.callId === id,
	);
}

function failCheckOnce(): void {
	vi.mocked(checkSpendCaps).mockRejectedValueOnce(
		new TypeError("cap query exploded"),
	);
}

describe("spend cap entry: marked before speaking, a failed check is a capped call (O-6, Task 3b)", () => {
	test("the capped mode and its audit are in place before the first greeting sentence", async () => {
		h = await openSession({ is_simulated: false, config: PER_NUMBER_2 });
		await collect(h.session.greet());
		await collect(call(2).greet());
		const third = call(3);
		const iterator = third.greet()[Symbol.asyncIterator]();
		const first = await iterator.next();
		expect(first.value).toMatchObject({
			type: "say",
			text: "You're speaking with an automated AI assistant.",
		});
		expect(await capAudits()).toEqual([
			{
				action: "spend_cap_reached",
				data: { cap: "per_number", calls_from_number: 2, calls_total: 2 },
			},
		]);
		await iterator.return?.();
		expect(
			said(
				await collect(third.handleInput({ kind: "speech", text: "Ana Lima" })),
			),
		).toEqual([LINES.fallback_ask_use_caller_id]);
		expect(h.scripted.requests).toHaveLength(0);
		await third.end("caller_hangup");
		const tasksFor = await callbacks(third.callId);
		expect(tasksFor).toHaveLength(1);
		expect(tasksFor[0]?.body).toContain("(call limit reached)");
		expect(await capAudits()).toHaveLength(1);
	});

	test("a capped call still hears the same lines in the same order", async () => {
		h = await openSession({ is_simulated: false, config: PER_NUMBER_2 });
		await collect(h.session.greet());
		await collect(call(2).greet());
		const events = await collect(call(3).greet());
		expect(said(events)).toEqual(GREETING_CAPPED);
		expect(events.filter((e) => e.type === "turn_end")).toHaveLength(1);
	});

	test("a cap check that fails for a reason other than an outage is treated as capped", async () => {
		h = await openSession({ is_simulated: false });
		failCheckOnce();
		expect(said(await collect(h.session.greet()))).toEqual(GREETING_CAPPED);
		expect(await auditsOf("spend_cap_check_failed")).toEqual([
			{ action: "spend_cap_check_failed", data: { error_class: "TypeError" } },
		]);
		expect(await capAudits()).toEqual([]);
		for (const row of await auditOf(h.db))
			expect(JSON.stringify(row)).not.toContain("cap query exploded");
		expect(
			said(
				await collect(
					h.session.handleInput({ kind: "speech", text: "Ana Lima" }),
				),
			),
		).toEqual([LINES.fallback_ask_use_caller_id]);
		expect(
			said(await collect(h.session.handleInput({ kind: "dtmf", digits: "1" }))),
		).toContain(LINES.fallback_done);
		expect(h.scripted.requests).toHaveLength(0);
		expect(h.spool.records).toHaveLength(0);
		const tasksFor = await callbacks(h.session.callId);
		expect(tasksFor).toHaveLength(1);
		expect(tasksFor[0]?.title).toBe("Callback requested (assistant fallback)");
		expect(tasksFor[0]?.body).toContain("(call limit could not be checked)");
	});

	test("a failed cap check with a silent caller raises no task", async () => {
		h = await openSession({ is_simulated: false });
		failCheckOnce();
		await collect(h.session.greet());
		await h.session.end("caller_hangup");
		expect(await callbacks(h.session.callId)).toEqual([]);
		expect(h.scripted.requests).toHaveLength(0);
		expect(await auditsOf("spend_cap_check_failed")).toHaveLength(1);
	});

	test("an emergency after a failed cap check still gets the script and an urgent task", async () => {
		h = await openSession({ is_simulated: false });
		failCheckOnce();
		await collect(h.session.greet());
		const spoken = said(
			await collect(
				h.session.handleInput({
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
			(t) => t.kind === "urgent" && t.callId === h?.session.callId,
		);
		expect(urgent).toHaveLength(1);
		expect(h.scripted.requests).toHaveLength(0);
	});

	test("a database outage during the cap check enters spool mode and keeps the lead", async () => {
		h = await openSession({ is_simulated: false });
		const actual = await vi.importActual<typeof SpendCapsModule>(
			"../../../src/services/spend_caps.js",
		);
		vi.mocked(checkSpendCaps).mockImplementationOnce((deps, checked) => {
			harness().outage.goDown();
			return actual.checkSpendCaps(deps, checked);
		});
		const greeting = said(await collect(h.session.greet()));
		expect(greeting[0]).toBe("You're speaking with an automated AI assistant.");
		expect(greeting.some((s) => /trouble with our system/.test(s))).toBe(true);
		expect(greeting.at(-1)).toBe(LINES.fallback_ask_name);
		expect(greeting).not.toContain(LINES.open_question);
		expect(greeting).not.toContain(LINES.spend_cap_intro);
		await collect(h.session.handleInput({ kind: "speech", text: "Ana Lima" }));
		const summary = await h.session.end("caller_hangup");
		expect(summary.end_reason).toBe("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.captured.name).toBe("Ana Lima");
		expect(h.spool.records[0]?.reason).toBe("database_unavailable");
		expect(h.scripted.requests).toHaveLength(0);
		h.outage.goUp();
		expect(await capAudits()).toEqual([]);
		expect(await auditsOf("spend_cap_check_failed")).toEqual([]);
	});

	test("a call 1 ms inside the 24-hour window still counts", async () => {
		expect(SPEND_CAP_WINDOW_MS).toBe(86_400_000);
		h = await openSession({ is_simulated: false, config: PER_NUMBER_2 });
		await collect(h.session.greet());
		await collect(call(2).greet());
		h.services.clock.advance(86_399_999);
		expect(said(await collect(call(3).greet()))).toEqual(GREETING_CAPPED);
		expect(await capAudits()).toEqual([
			{
				action: "spend_cap_reached",
				data: { cap: "per_number", calls_from_number: 2, calls_total: 2 },
			},
		]);
	});

	test("per-number wins when both caps are over, and per-day applies to a different number", async () => {
		h = await openSession({
			is_simulated: false,
			config: {
				limits: { max_calls_per_number_per_day: 2, max_calls_per_day: 2 },
			},
		});
		await collect(h.session.greet());
		await collect(call(2, CALLER).greet());
		await collect(call(3, CALLER).greet());
		expect((await capAudits()).map((a) => a.data)).toEqual([
			{ cap: "per_number", calls_from_number: 2, calls_total: 2 },
		]);
		await collect(call(4, "+14165550199").greet());
		expect((await capAudits()).map((a) => a.data)).toEqual([
			{ cap: "per_number", calls_from_number: 2, calls_total: 2 },
			{ cap: "per_day", calls_from_number: 0, calls_total: 3 },
		]);
	});

	test("a per-day flood from many numbers raises no task and makes no model request", async () => {
		h = await openSession({
			is_simulated: false,
			config: { limits: { max_calls_per_day: 2 } },
		});
		await collect(h.session.greet());
		await collect(call(2).greet());
		const flood: string[] = [];
		for (let n = 3; n <= 8; n++) {
			const session = call(n, `+1416555020${n}`);
			expect(said(await collect(session.greet()))).toEqual(GREETING_CAPPED);
			await session.end("caller_hangup");
			flood.push(session.callId);
		}
		for (const id of flood) expect(await callbacks(id)).toEqual([]);
		const floodTasks = (await h.db.select().from(tasks)).filter(
			(t) => t.callId !== null && flood.includes(t.callId),
		);
		expect(floodTasks).toEqual([]);
		expect(h.scripted.requests).toHaveLength(0);
		expect((await capAudits()).map((a) => a.data)).toEqual(
			[2, 3, 4, 5, 6, 7].map((calls_total) => ({
				cap: "per_day",
				calls_from_number: 0,
				calls_total,
			})),
		);
	});

	test("an outage error from the cap check is rethrown to spool mode, never turned into a capped call", async () => {
		h = await openSession({ is_simulated: false });
		vi.mocked(checkSpendCaps).mockRejectedValueOnce(
			new DependencyUnavailableError("simulated outage at the cap check"),
		);
		const greeting = said(await collect(h.session.greet()));
		expect(greeting[0]).toBe("You're speaking with an automated AI assistant.");
		expect(greeting.some((s) => /trouble with our system/.test(s))).toBe(true);
		expect(greeting.at(-1)).toBe(LINES.fallback_ask_name);
		expect(greeting).not.toContain(LINES.spend_cap_intro);
		expect(greeting).not.toContain(LINES.open_question);
		expect(await capAudits()).toEqual([]);
		expect(await auditsOf("spend_cap_check_failed")).toEqual([]);
		await collect(h.session.handleInput({ kind: "speech", text: "Ana Lima" }));
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(h.spool.records[0]?.reason).toBe("database_unavailable");
		expect(h.scripted.requests).toHaveLength(0);
		expect(await callbacks(h.session.callId)).toEqual([]);
	});

	test("a per-day capped caller who speaks gets the capture and no model request", async () => {
		h = await openSession({
			is_simulated: false,
			config: { limits: { max_calls_per_day: 2 } },
		});
		await collect(h.session.greet());
		await collect(call(2).greet());
		const third = call(3, "+14165550199");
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
		const tasksFor = await callbacks(third.callId);
		expect(tasksFor).toHaveLength(1);
		expect(tasksFor[0]?.body).toContain("(call limit reached)");
	});

	test("a failed cap check logs a warning with the error class and never the message", async () => {
		const recorded: { level: string; args: unknown[] }[] = [];
		const record =
			(level: string) =>
			(...args: unknown[]) => {
				recorded.push({ level, args });
			};
		// Records every level, not only the warn that SessionLogger declares.
		const sink = {
			warn: record("warn"),
			info: record("info"),
			error: record("error"),
			debug: record("debug"),
		};
		const logger: SessionLogger = sink;
		h = await openSession({ is_simulated: false, logger });
		vi.mocked(checkSpendCaps).mockRejectedValueOnce(
			new TypeError("cap query exploded for +14165550101"),
		);
		await collect(h.session.greet());
		const warns = recorded.filter((r) => r.level === "warn");
		expect(warns).toHaveLength(1);
		expect(warns[0]?.args[0]).toMatchObject({
			event: "spend_cap_check_failed",
			error_class: "TypeError",
			call_id: h.session.callId,
		});
		for (const entry of recorded) {
			const json = JSON.stringify(entry.args);
			expect(json).not.toContain("cap query exploded");
			expect(json).not.toContain("+14165550101");
		}
		for (const row of await auditOf(h.db))
			expect(JSON.stringify(row)).not.toContain("+14165550101");
	});
});
