// Task 15 rebuild (D-027), at the HTTP brain.
// EC-1: `/end` stays lock-free: it answers while a turn is still streaming (a held model call).
// EC-2: after `/end` the in-flight turn's stream carries nothing more to the transport.
// EC-6 (W2-3): a shorter report carried inside the next input that throws a non-outage error is
//   dropped (D-034) but still clears the wait, so the input's "Yes." is not agreement.
// EC-8 (carried from task 13c): caller input that arrives after `/end` for a call this brain knows
//   is screened and kept exactly as the session's keepInputAfterEnd does (never spoken, no tool,
//   no model call) instead of a 404. Coordinator's ruling on the shape, with the test author's
//   choices (FOR THE COORDINATOR TO CHECK):
//   - the grace is `limits.late_input_grace_ms` (BrainLimits, beside idle_session_ms), default
//     60 000 ms, measured by the services' clock from the moment the call ended, not from the last
//     late input;
//   - within it: 202 Accepted, body {"code":"call_ended"} (taken, no turn: no NDJSON, nothing said);
//   - after it: 410 Gone, body {"code":"call_ended"}, nothing stored, and one logged event
//     `late_input_refused` per refused input (with the call id, never caller data);
//   - an id this brain never knew stays 404 call_not_found.

import { sql } from "drizzle-orm";
import type { Logger } from "pino";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	onTestFinished,
	test,
} from "vitest";
import type { LlmEvent } from "../../../src/adapters/llm/port.js";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import type { BrainApp } from "../../../src/http/brain/app.js";
import type { BrainLimits } from "../../../src/http/brain/live_calls.js";
import { EMERGENCY } from "../../unit/receptionist/w2_13b_never_unscreened_support.js";
import { createTestDeps } from "../services/support.js";
import { expectUrgentOnce } from "../services/w2_13r_support.js";
import {
	gatedTurn,
	SpokenCalls,
	saveDetails,
	turnOf,
} from "./brain_spoken_support.js";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
	parseNdjson,
	startCall,
} from "./brain_support.js";

const CA = { locale: { default_country: "CA" } };
const GREETING_ONLY_MODEL = () =>
	new ScriptedLlmClient([{ events: say("We build decks and fences.") }]);

describe("EC-1 and EC-2: /end while a turn is still streaming", () => {
	const calls = new SpokenCalls();
	afterEach(async () => {
		await calls.close();
	});

	test("EC-1 (regression pin): /end answers 200 while the turn's model call is held", async () => {
		const turn = await gatedTurn(calls);
		onTestFinished(turn.open); // a /end that waits behind the turn fails by the test timeout, never hangs the run
		let ended: Response | undefined;
		let streamingWhenEnded = false;
		try {
			ended = await turn.post(`/v1/calls/${turn.callId}/end`, {
				reason: "caller_hangup",
			});
			streamingWhenEnded = turn.lines.at(-1)?.type !== "turn_end";
		} finally {
			turn.open();
		}
		await turn.reading;
		expect(ended?.status).toBe(200);
		expect(streamingWhenEnded).toBe(true);
	});

	test("EC-2: once /end answered, the in-flight turn's stream carries nothing more", async () => {
		const turn = await gatedTurn(calls);
		onTestFinished(turn.open); // a /end that waits behind the turn fails by the test timeout, never hangs the run
		let before = 0;
		try {
			const ended = await turn.post(`/v1/calls/${turn.callId}/end`, {
				reason: "caller_hangup",
			});
			expect(ended.status).toBe(200);
			before = turn.lines.length;
		} finally {
			turn.open();
		}
		await turn.reading;
		expect(turn.lines.slice(before)).toEqual([]);
	});
});

describe("EC-6 (W2-3): a shorter embedded report that throws still clears the wait", () => {
	let fx: BrainFixture | undefined;
	afterEach(async () => {
		await fx?.close();
		fx = undefined;
	});

	test("EC-6c: the Yes. carried with a failing not-heard report is not agreement", async () => {
		fx = await createBrainFixture({
			llm: new ScriptedLlmClient([
				{ events: [saveDetails, { type: "done" } as LlmEvent] },
				{ events: say("Okay.") },
				{ events: say("Okay.") },
			]),
			services: await createTestDeps(CA),
		});
		const app = fx.app;
		const post = (url: string, payload: object) =>
			app.inject({ method: "POST", url, headers: AUTH, payload });
		const { callId } = await startCall(app);
		const first = await post(`/v1/calls/${callId}/input`, {
			kind: "speech",
			text: "I'm Ana Lima, 416 555 0123",
		});
		const t1 = turnOf(parseNdjson(first.body));
		expect(
			(
				await post(`/v1/calls/${callId}/spoken`, {
					turn_id: t1.id,
					text: t1.text,
					was_interrupted: false,
				})
			).statusCode,
		).toBe(204);
		const [proposal] = await fx.deps.db
			.execute(
				sql.raw(
					`select id, read_back from pending_actions where call_id = '${callId}'`,
				),
			)
			.then((r) => r.rows as { id: string; read_back: string }[]);
		expect(proposal).toBeDefined();
		await blockHearingWrites(fx);
		const cut = String(proposal?.read_back).split(" ").slice(0, -1).join(" ");
		const res = await post(`/v1/calls/${callId}/input`, {
			kind: "speech",
			text: "Yes.",
			spoken: { turn_id: t1.id, text: cut, was_interrupted: true },
		});
		expect(res.statusCode).toBe(200);
		// Precondition (D-034): the report was dropped because its writes threw.
		expect(parseNdjson(res.body)[0]).toEqual({
			type: "spoken_report_refused",
			code: "error",
		});
		const status = await fx.deps.db
			.execute(
				sql.raw(
					`select status from pending_actions where id = '${proposal?.id}'`,
				),
			)
			.then((r) => (r.rows[0] as { status: string }).status);
		expect(status).not.toBe("confirmed");
		const verified = await fx.deps.db
			.execute(
				sql.raw(
					"select count(*)::int as n from contacts where name_verified_at is not null or phone_verified_at is not null",
				),
			)
			.then((r) => Number((r.rows[0] as { n: number }).n));
		expect(verified).toBe(0);
	});
});

/** Any change to a pending action's read_back_spoken_at raises (SQLSTATE P0001, not an outage). */
async function blockHearingWrites(fx: BrainFixture): Promise<void> {
	await fx.deps.db.execute(
		sql.raw(`CREATE OR REPLACE FUNCTION w2_15r_block_hearing() RETURNS trigger AS $$
BEGIN
  IF OLD.read_back_spoken_at IS DISTINCT FROM NEW.read_back_spoken_at THEN
    RAISE EXCEPTION 'w2_15r: injected hearing write failure';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql`),
	);
	await fx.deps.db.execute(
		sql.raw(
			"CREATE TRIGGER w2_15r_block_hearing BEFORE UPDATE ON pending_actions FOR EACH ROW EXECUTE FUNCTION w2_15r_block_hearing()",
		),
	);
}

describe("EC-8: caller input after /end", () => {
	let fx: BrainFixture | undefined;
	let app: BrainApp;
	let llm: ScriptedLlmClient;
	const logged: Record<string, unknown>[] = [];
	beforeEach(() => {
		logged.length = 0;
	});
	afterEach(async () => {
		await fx?.close();
		fx = undefined;
	});

	/** A brain whose log lines are kept; `limits` may carry late_input_grace_ms (not yet a field). */
	async function open(limits?: Record<string, number>) {
		llm = GREETING_ONLY_MODEL();
		fx = await createBrainFixture({ llm });
		const sink = (entry: unknown) => {
			if (entry !== null && typeof entry === "object")
				logged.push(entry as Record<string, unknown>);
		};
		const logger = {
			info: sink,
			warn: sink,
			error: sink,
			debug: sink,
			trace: sink,
			fatal: sink,
		};
		(logger as Record<string, unknown>).child = () => logger;
		app = fx.build({
			logger: logger as unknown as Logger,
			...(limits === undefined ? {} : { limits: limits as BrainLimits }),
		});
		await app.ready();
		const { callId } = await startCall(app, "late-1");
		const first = await post(`/v1/calls/${callId}/input`, {
			kind: "speech",
			text: "What do you do?",
		});
		expect(first.statusCode).toBe(200);
		const ended = await post(`/v1/calls/${callId}/end`, {
			reason: "caller_hangup",
		});
		expect(ended.statusCode).toBe(200);
		return callId;
	}

	function post(url: string, payload: object) {
		return app.inject({ method: "POST", url, headers: AUTH, payload });
	}

	async function rows(callId: string) {
		const result = await (fx as BrainFixture).deps.db.execute(
			sql.raw(
				`select role, text from call_turns where call_id = '${callId}' order by seq`,
			),
		);
		return result.rows as { role: string; text: string }[];
	}

	const refusedEvents = () =>
		logged.filter((e) => e.event === "late_input_refused");

	test("EC-8a: speech after /end is taken (202 call_ended) and stored as the caller's words; nothing is said and the model is not called", async () => {
		const callId = await open();
		const requests = llm.requests.length;
		const assistantBefore = (await rows(callId)).filter(
			(r) => r.role === "assistant",
		);
		const res = await post(`/v1/calls/${callId}/input`, {
			kind: "speech",
			text: "Also, the side gate sticks.",
		});
		expect(res.statusCode).toBe(202);
		expect(res.json()).toEqual({ code: "call_ended" });
		const after = await rows(callId);
		expect(
			after.filter((r) => r.role === "caller").map((r) => r.text),
		).toContain("Also, the side gate sticks.");
		expect(after.filter((r) => r.role === "assistant")).toEqual(
			assistantBefore,
		);
		expect(llm.requests).toHaveLength(requests);
	});

	test("EC-8b: an emergency said after /end is screened: the urgent task and flag, once", async () => {
		const callId = await open();
		const res = await post(`/v1/calls/${callId}/input`, {
			kind: "speech",
			text: EMERGENCY,
		});
		expect(res.statusCode).toBe(202);
		await expectUrgentOnce((fx as BrainFixture).deps.db, callId);
	});

	test("EC-8c: the grace is bounded and measured from the end: kept at 29 s, refused with 410 at 31 s, each refusal logged and nothing stored", async () => {
		const callId = await open({ late_input_grace_ms: 30_000 });
		const clock = (fx as BrainFixture).deps.clock;
		clock.advance(29_000);
		const kept = await post(`/v1/calls/${callId}/input`, {
			kind: "speech",
			text: "One more thing.",
		});
		expect(kept.statusCode).toBe(202);
		clock.advance(2_000); // 31 s after the end, 2 s after the last late input
		const refused = await post(`/v1/calls/${callId}/input`, {
			kind: "speech",
			text: "Hello? Are you there?",
		});
		expect(refused.statusCode).toBe(410);
		expect(refused.json()).toEqual({ code: "call_ended" });
		expect((await rows(callId)).map((r) => r.text)).not.toContain(
			"Hello? Are you there?",
		);
		expect(refusedEvents()).toHaveLength(1);
		expect(refusedEvents()[0]?.call_id).toBe(callId);
		expect(JSON.stringify(refusedEvents())).not.toContain("Are you there");
		await post(`/v1/calls/${callId}/input`, { kind: "silence" });
		expect(refusedEvents()).toHaveLength(2);
	});

	test("EC-8d: the default grace is 60 s: kept at 59 s, refused at 61 s", async () => {
		const callId = await open();
		const clock = (fx as BrainFixture).deps.clock;
		clock.advance(59_000);
		expect(
			(
				await post(`/v1/calls/${callId}/input`, {
					kind: "speech",
					text: "Thanks.",
				})
			).statusCode,
		).toBe(202);
		clock.advance(2_000);
		expect(
			(
				await post(`/v1/calls/${callId}/input`, {
					kind: "speech",
					text: "Bye.",
				})
			).statusCode,
		).toBe(410);
	});

	test("EC-8e (regression pin): an id this brain never knew is still 404 call_not_found", async () => {
		await open();
		const res = await post(
			"/v1/calls/00000000-0000-4000-8000-00000000dead/input",
			{ kind: "speech", text: "Hello?" },
		);
		expect(res.statusCode).toBe(404);
		expect(res.json()).toEqual({ code: "call_not_found" });
	});
});
