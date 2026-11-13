// Wave 2 task 8, fix round 1 (ruling L): the audit of a dropped embedded report goes through
// the session's own audit path, so it never touches the database while the session is in spool
// mode or has an outage pending (pendingSpool). The input is answered without waiting on it.
//
// Injection: the test database is wrapped (as src/simulator/failing_db.ts does) so the test can
// take it down. While down, every query entry point throws a connection error, except an
// insert into audit_events, which is COUNTED and returns a builder that never settles: a
// database that hangs on exactly the write this ruling forbids.
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import type { Database } from "../../../src/db/client.js";
import { auditEvents } from "../../../src/db/schema.js";
import { DependencyUnavailableError } from "../../../src/receptionist/dependency_error.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { SpokenCalls, turnOf, within } from "./brain_spoken_support.js";
import { startCall } from "./brain_support.js";

const QUERY_METHODS = new Set([
	"select",
	"selectDistinct",
	"selectDistinctOn",
	"insert",
	"update",
	"delete",
	"execute",
	"transaction",
	"with",
	"$with",
	"$count",
	"query",
]);

function outageDatabase(real: Database) {
	const state = { down: false, auditInsertsWhileDown: 0 };
	const outage = () =>
		new DependencyUnavailableError("simulated database outage");
	const db = new Proxy(real, {
		get(target, property, receiver) {
			if (state.down && property === "insert")
				return (table: unknown) => {
					if (table !== auditEvents) throw outage();
					state.auditInsertsWhileDown += 1;
					return { values: () => new Promise(() => {}) }; // hangs
				};
			if (
				state.down &&
				typeof property === "string" &&
				QUERY_METHODS.has(property)
			)
				return () => {
					throw outage();
				};
			const value = Reflect.get(target, property, receiver);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return { db, state };
}

const calls = new SpokenCalls();
let base: TestDeps | undefined;
let outage: ReturnType<typeof outageDatabase> | undefined;
afterEach(async () => {
	if (outage !== undefined) outage.state.down = false;
	await calls.close();
	await base?.close();
	base = undefined;
	outage = undefined;
});

const DECKS = "We do decks and fences. We also do roofing.";

/** A call on the outage-capable database whose first caller turn emitted `first`. */
async function callWithOneTurn(first: string, ...later: string[]) {
	base = await createTestDeps();
	outage = outageDatabase(base.db);
	await calls.open({
		llm: new ScriptedLlmClient(
			[first, ...later].map((text) => ({ events: say(text) })),
		),
		services: { ...base, db: outage.db },
	});
	const { callId } = await startCall(calls.fx.app);
	const first_turn = await calls.input(callId, {
		kind: "speech",
		text: "What do you do?",
	});
	expect(first_turn.res.statusCode).toBe(200);
	return { callId, t1: turnOf(first_turn.lines), state: outage.state };
}

const refusedFor = (turn_id: string) => ({
	turn_id,
	text: "We do patios",
	was_interrupted: false,
});

describe("a dropped embedded report during an outage", () => {
	test("in spool mode, an input carrying a refused report is answered and no audit write is attempted", async () => {
		const { callId, t1, state } = await callWithOneTurn(DECKS);
		state.down = true;
		// The outage reaches the session: this input switches it to spool mode (the call row exists).
		const spooled = await within(
			calls.input(callId, { kind: "speech", text: "Hello?" }),
			5_000,
			"input that enters spool mode",
		);
		expect(spooled.res.statusCode).toBe(200);
		expect(spooled.lines.some((l) => l.type === "say")).toBe(true);
		const { res, lines } = await within(
			calls.input(callId, {
				kind: "speech",
				text: "Are you there?",
				spoken: refusedFor(t1.id),
			}),
			5_000,
			"input carrying a refused report",
		);
		expect(res.statusCode).toBe(200);
		expect(lines[0]).toEqual({
			type: "spoken_report_refused",
			code: "not_a_prefix",
		});
		expect(lines.some((l) => l.type === "say")).toBe(true); // the spool answer
		expect(state.auditInsertsWhileDown).toBe(0);
	});

	test("with an outage pending from a /spoken report, an input carrying a refused report is answered and no audit write is attempted", async () => {
		const { callId, t1, state } = await callWithOneTurn(DECKS);
		state.down = true;
		// The report's write meets the outage: the session sets pendingSpool and answers 204.
		const reported = await within(
			calls.spoken(callId, t1.id, "We do decks and fences.", true),
			5_000,
			"report during the outage",
		);
		expect(reported.statusCode).toBe(204);
		const { res, lines } = await within(
			calls.input(callId, {
				kind: "speech",
				text: "Hello?",
				spoken: refusedFor(t1.id),
			}),
			5_000,
			"input carrying a refused report",
		);
		expect(res.statusCode).toBe(200);
		expect(lines[0]).toEqual({
			type: "spoken_report_refused",
			code: "not_a_prefix",
		});
		expect(lines.some((l) => l.type === "say")).toBe(true); // the spool answer
		expect(state.auditInsertsWhileDown).toBe(0);
	});

	test("control: in normal mode the refusal is still audited, with its code only", async () => {
		const { callId, t1, state } = await callWithOneTurn(DECKS, "I am here.");
		const { res, lines } = await calls.input(callId, {
			kind: "speech",
			text: "Hello?",
			spoken: refusedFor(t1.id),
		});
		expect(res.statusCode).toBe(200);
		expect(lines[0]).toEqual({
			type: "spoken_report_refused",
			code: "not_a_prefix",
		});
		const rows = (await calls.audits(callId)).filter(
			(a) => a.action === "spoken_report_refused",
		);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.data).toEqual({ code: "not_a_prefix" });
		expect(state.auditInsertsWhileDown).toBe(0);
	});
});
