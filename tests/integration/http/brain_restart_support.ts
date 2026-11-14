// Helpers for the wave 2 task 13 brain proofs (brain_restart_pending.test.ts,
// brain_sweep_races.test.ts): a brain on a scheduling-enabled database, a call driven over HTTP
// whose read-backs the transport reports heard, and the rows a restart or a sweep may change.
// Synthetic personal values only.
import { asc, eq } from "drizzle-orm";
import type { LlmClient, LlmEvent } from "../../../src/adapters/llm/port.js";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import {
	auditEvents,
	calls,
	contacts,
	pendingActions,
	tasks,
} from "../../../src/db/schema.js";
import type { BrainApp } from "../../../src/http/brain/app.js";
import { startCall as startCallRow } from "../../../src/services/calls.js";
import { propose } from "../../../src/services/pending_actions.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";
import { turnOf } from "./brain_spoken_support.js";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
	type Line,
	parseNdjson,
	startCall,
} from "./brain_support.js";

export const FOLLOW_UP_TITLE = "Caller did not finish confirming a request";
export const REVIEW_TITLE = "Review unconfirmed caller details";
/** The review body once the details are stored at an end path (today's wording). */
export const PROPOSED_BODY =
	"The call ended before the caller confirmed the details read back. They are stored flagged unverified; confirm them with the caller.";
/** Ruling K: the review body when details were closed mid-call and nothing is stored yet. */
export const UNCONFIRMED_BODY =
	"The caller's details were read back but not confirmed during the call. They have not been stored; the call record has them.";
/** 11:00 Toronto on the test day: a bookable slot under SCHEDULING_CONFIG. */
export const SLOT = "2030-01-07T16:00:00.000Z";

const tool = (id: string, name: string, args: unknown) => ({
	events: [
		{ type: "tool_call", id, name, arguments: args } as LlmEvent,
		{ type: "done" } as LlmEvent,
	],
});
/** The details proposal (the caller's own line, a synthetic name). */
export const SAVE = tool("s1", "save_caller_details", {
	full_name: "Ana Testfake",
	phone: "416 555 0123",
});
export const BOOK = tool("b1", "book_appointment", {
	starts_at: SLOT,
	purpose: "porch estimate",
});

/**
 * Fix round 1 (ruling S): the periodic orphan pass skips an open call whose latest turn or audit
 * is younger than idle_session_ms. The brain proofs run with this idle time and age an orphan by
 * moving the services' ManualClock past it. The live-session idle check reads the same clock,
 * so a live call meant to stay active is touched (a resumed start) after the clock moves.
 */
export const IDLE_MS = 60_000;
export const AGED_MS = IDLE_MS + 1_000;

export async function brainOn(
	steps: ConstructorParameters<typeof ScriptedLlmClient>[0],
	options: { llm?: LlmClient } = {},
): Promise<BrainFixture> {
	return createBrainFixture({
		llm: options.llm ?? new ScriptedLlmClient(steps),
		services: await createTestDeps(SCHEDULING_CONFIG),
		limits: { idle_session_ms: IDLE_MS },
	});
}

export function post(app: BrainApp, url: string, payload: object) {
	return app.inject({ method: "POST", url, headers: AUTH, payload });
}

/** One speech input; the transport then reports the whole turn as played (heard). */
export async function sayHeard(
	app: BrainApp,
	callId: string,
	text: string,
): Promise<Line[]> {
	const res = await post(app, `/v1/calls/${callId}/input`, {
		kind: "speech",
		text,
	});
	if (res.statusCode !== 200)
		throw new Error(`input answered ${res.statusCode}`);
	const lines = parseNdjson(res.body);
	const turn = turnOf(lines);
	const spoken = await post(app, `/v1/calls/${callId}/spoken`, {
		turn_id: turn.id,
		text: turn.text,
		was_interrupted: false,
	});
	if (spoken.statusCode !== 204)
		throw new Error(`spoken answered ${spoken.statusCode}`);
	return lines;
}

/** A call on `app` whose first input proposes the details, reported heard. */
export async function callWithDetailsHeard(app: BrainApp, id = "pc-1") {
	const { callId } = await startCall(app, id);
	await sayHeard(app, callId, "I'm Ana Testfake, 416 555 0123.");
	return callId;
}

/** Then "Yes." commits the details and the model proposes a booking, reported heard. */
export async function bookingHeard(app: BrainApp, callId: string) {
	await sayHeard(app, callId, "Yes.");
}

export function actionsOf(deps: TestDeps, callId: string) {
	return deps.db
		.select()
		.from(pendingActions)
		.where(eq(pendingActions.callId, callId))
		.orderBy(asc(pendingActions.createdAt), asc(pendingActions.id));
}

export async function actionOf(deps: TestDeps, callId: string, tool: string) {
	const row = (await actionsOf(deps, callId)).find((a) => a.toolName === tool);
	if (row === undefined) throw new Error(`no ${tool} action`);
	return row;
}

export function tasksOf(deps: TestDeps, callId: string) {
	return deps.db
		.select()
		.from(tasks)
		.where(eq(tasks.callId, callId))
		.orderBy(asc(tasks.createdAt), asc(tasks.id));
}

export async function auditNames(deps: TestDeps, callId: string) {
	return (
		await deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.callId, callId))
			.orderBy(asc(auditEvents.id))
	).map((a) => a.action);
}

export async function callRow(deps: TestDeps, callId: string) {
	const [row] = await deps.db.select().from(calls).where(eq(calls.id, callId));
	return row;
}

export async function contactRows(deps: TestDeps) {
	return deps.db.select().from(contacts);
}

/** A call row with a proposed booking, written through the services (no session anywhere). */
export async function orphanCall(deps: TestDeps, provider_call_id: string) {
	const { call } = await startCallRow(deps, {
		provider: "testvoice",
		provider_call_id,
		from_e164: null,
		to_e164: null,
		is_simulated: false,
	});
	const { action_id } = await propose(deps, {
		call_id: call.id,
		tool_name: "book_appointment",
		payload: { starts_at: SLOT, purpose: "porch estimate" },
		read_back: "I can book an appointment.",
	});
	return { callId: call.id, actionId: action_id };
}

/** A call row with proposed details, written through the services (no session anywhere). */
export async function orphanDetailsCall(
	deps: TestDeps,
	provider_call_id: string,
) {
	const { call } = await startCallRow(deps, {
		provider: "testvoice",
		provider_call_id,
		from_e164: null,
		to_e164: null,
		is_simulated: false,
	});
	const { action_id } = await propose(deps, {
		call_id: call.id,
		tool_name: "save_caller_details",
		payload: { full_name: "Ana Testfake", phone_e164: "+14165550123" },
		read_back: "I have your name as Ana Testfake.",
	});
	return { callId: call.id, actionId: action_id };
}

/** Everything a start-up or sweep could add for a call, as counts. */
export async function footprint(deps: TestDeps, callId: string) {
	const audits = await auditNames(deps, callId);
	return {
		tasks: (await tasksOf(deps, callId)).length,
		contacts: (await contactRows(deps)).length,
		stores: audits.filter((a) => a === "contact_details_saved_unverified")
			.length,
		audits: audits.length,
	};
}
