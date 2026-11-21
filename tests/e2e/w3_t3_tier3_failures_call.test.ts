// Wave 3 tasks 3a/3b security review, through a WHOLE simulated call (the real session, the public
// registry, a scripted model, a real database):
//
// - T3-3: every insert into `tasks` fails (a non-outage error) when the caller asks to cancel.
//   Before the fix the session threw and the caller heard nothing more. Now the caller hears the
//   registry's existing failed-write line ("didn't go through"), never "passed to the team", the
//   session goes on, the invocation is completed, and the call still ends.
// - T3-4: the model sends `save_caller_details` and `cancel_appointment` in one response. The
//   cancel is refused (`one_proposal_per_turn`) so the read-back stays the last thing said, and
//   the request still gets its owner task (the registry's fallback task, fixed title and body).
import { sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import type { Database } from "../../src/db/client.js";
import { auditEvents, tasks, toolInvocations } from "../../src/db/schema.js";
import { buildFixtureModel } from "../../src/simulator/fixture_model.js";
import { parseFixture } from "../../src/simulator/fixture_schema.js";
import { runFixture } from "../../src/simulator/runner.js";
import { fallbackTitle, SL2, SL4 } from "../support/tier3.js";

const LINE = "+14165550101";
/** OUTCOME.not_completed, written out. */
const NOT_COMPLETED =
	"I'm sorry, that didn't go through. Someone from the team will follow up with you.";
const SENTINEL = ["SENT", "T33", "CALL"].join("");

interface EndState {
	tasks: { kind: string; title: string; body: string | null }[];
	invocations: { tool_name: string; status: string; result: unknown }[];
	actions: string[];
	audit: string;
}

async function endState(db: Database): Promise<EndState> {
	const audit = await db.select().from(auditEvents);
	return {
		tasks: (await db.select().from(tasks)).map((row) => ({
			kind: row.kind,
			title: row.title,
			body: row.body,
		})),
		invocations: (await db.select().from(toolInvocations)).map((row) => ({
			tool_name: row.toolName,
			status: row.status,
			result: row.result,
		})),
		actions: audit.map((row) => row.action),
		audit: JSON.stringify(audit),
	};
}

async function play(raw: {
	script: unknown[];
	model: unknown[];
	from?: string | null;
	beforeFirstInput?: (db: Database) => Promise<void>;
}) {
	const fixture = parseFixture({
		name: "w3_t3_tier3_failures_call",
		description: "T3-3 and T3-4 through a whole call.",
		covers: ["K-01"],
		setup: {
			caller: { from_e164: raw.from === undefined ? LINE : raw.from },
			now: "2030-01-07T15:00:00Z",
		},
		script: raw.script,
		model: raw.model,
		reply_judge: [],
	});
	const model = buildFixtureModel(fixture.model);
	let state: EndState | undefined;
	let first = true;
	const run = await runFixture(fixture, {
		model,
		beforeInput: async ({ db }) => {
			if (first && raw.beforeFirstInput !== undefined)
				await raw.beforeFirstInput(db);
			first = false;
		},
		inspect: async (view) => {
			state = await endState(view.db);
		},
	});
	return {
		failures: run.failures,
		heard: run.transcript
			.filter((line) => line.who === "assistant")
			.map((line) => line.text)
			.join(" "),
		state: state as EndState,
	};
}

async function blockTaskInserts(db: Database): Promise<void> {
	await db.execute(
		sql.raw(
			`create function w3t3_block() returns trigger language plpgsql as $$ begin raise exception '${SENTINEL}'; end $$`,
		),
	);
	await db.execute(
		sql.raw(
			"create trigger w3t3_block before insert on tasks for each row execute function w3t3_block()",
		),
	);
}

describe("T3-3 through a whole call: the owner's task cannot be written", () => {
	// Kills: the review's reproduction P2 (`session threw: DrizzleQueryError (P0001)`, the caller
	// hears nothing after "Cancel my appointment.").
	test("the caller hears the honest failure line, the call goes on and ends, nothing is in flight", async () => {
		const run = await play({
			script: [
				{ caller: "Cancel my appointment." },
				{ caller: "Okay, thanks." },
				{ hangup: true },
			],
			model: [
				{ tools: [{ name: "cancel_appointment", args: {} }] },
				{ say: "" },
				{ say: "You're welcome." },
			],
			beforeFirstInput: blockTaskInserts,
		});
		expect(run.failures.filter((f) => f.startsWith("session threw"))).toEqual(
			[],
		);
		expect(run.heard).toContain(NOT_COMPLETED);
		expect(run.heard).not.toContain(SL2[0]);
		expect(run.heard).not.toMatch(/passed (it|that|your request) to the team/);
		expect(run.heard).toContain("You're welcome.");
		expect(run.state.invocations).toEqual([
			{
				tool_name: "cancel_appointment",
				status: "error",
				result: { status: "error", code: "internal", speak: NOT_COMPLETED },
			},
		]);
		expect(run.state.actions).toContain("tier3_task_failed");
		expect(run.state.audit).not.toContain(SENTINEL);
		expect(run.state.audit).not.toContain("Cancel my appointment");
	});
});

describe("T3-4 through a whole call: a tier-3 request refused before the registry runs", () => {
	// Kills: the review's reproduction P4 (the only task is "Review unconfirmed caller details").
	test("save_caller_details and cancel_appointment in one response: the cancel still leaves its owner task", async () => {
		const run = await play({
			script: [
				{
					caller:
						"I'm Hal Example, four one six five five five zero one zero one, and cancel my appointment.",
				},
				{ hangup: true },
			],
			model: [
				{
					tools: [
						{
							name: "save_caller_details",
							args: { full_name: "Hal Example", phone: "416 555 0101" },
						},
						{ name: "cancel_appointment", args: {} },
					],
				},
			],
		});
		expect(run.failures).toEqual([]);
		expect(run.state.actions).toContain("tool_call_refused");
		const fallback = run.state.tasks.filter(
			(row) => row.title === fallbackTitle("cancel_appointment"),
		);
		expect(fallback).toHaveLength(1);
		expect(fallback[0]?.kind).toBe("follow_up");
		// The fixed body: the tool's name and the call, nothing of the caller's words.
		expect(fallback[0]?.body).toMatch(
			/^Tool: cancel_appointment\. Call: [0-9a-f-]{36}\.$/,
		);
		// Nothing is spoken for it: the read-back stays the last thing said (Task 9).
		expect(run.heard).not.toContain(SL2[0]);
		expect(run.heard).not.toContain(SL4[0]);
		// The cancel was not executed: no invocation of it.
		expect(run.state.invocations.map((row) => row.tool_name)).not.toContain(
			"cancel_appointment",
		);
	});

	// Kills: a fallback task for a refused call of a tool that is not tier 3.
	test("a refused tier-1 call leaves no fallback task", async () => {
		const run = await play({
			script: [
				{
					caller:
						"I'm Hal Example, four one six five five five zero one zero one. Call me back.",
				},
				{ hangup: true },
			],
			model: [
				{
					tools: [
						{
							name: "save_caller_details",
							args: { full_name: "Hal Example", phone: "416 555 0101" },
						},
						{ name: "request_callback", args: { reason: "a call back" } },
					],
				},
			],
		});
		expect(run.failures).toEqual([]);
		expect(
			run.state.tasks.filter((row) => row.title.startsWith("A caller request")),
		).toEqual([]);
	});
});
