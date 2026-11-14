// Task 13b Part J (from Task 13's review): replay never leaves a pending action behind. When
// pnpm spool:replay ends a call whose row still has a `proposed` action (the brain went down
// with a read-back pending, before any sweep saw the call), it closes and settles the call's
// unfinished actions first, exactly as every other end path does (closeUnfinishedActions).
// Settle (src/services/action_settle.ts, Task 13 as committed): one follow-up task names the
// unfinished booking; the superseded details are stored unverified once (the call has no
// contact, so no phone is on record) with the review task and its full body. Titles and the
// review body come from Task 13's support file (imported, not edited); helpers are local.
import { and, asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import {
	auditEvents,
	calls,
	pendingActions,
	tasks,
} from "../../../src/db/schema.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import {
	noteReadBackSpoken,
	propose,
} from "../../../src/services/pending_actions.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { expectPresent } from "../../support/narrow.js";
import { MemorySpool } from "../cli/spool_memory.js";
import {
	FOLLOW_UP_TITLE,
	PROPOSED_BODY,
	REVIEW_TITLE,
} from "./close_unfinished_support.js";
import { createTestDeps, START, type TestDeps } from "./support.js";

const CA = { locale: { default_country: "CA", timezone: "America/Toronto" } };
/** Synthetic, obviously fake details; no real person. */
const DETAILS = { full_name: "Quill Testfake", phone_e164: "+14165550166" };
const DETAIL_VALUES = ["Quill", "Testfake", "4165550166", "0166"];
const BOOKING = {
	starts_at: "2030-01-08T15:00:00.000Z",
	purpose: "porch estimate visit",
};

let deps: TestDeps;
let callId: string;
beforeEach(async () => {
	deps = await createTestDeps(CA);
	const { call } = await startCall(deps, {
		provider: "testvoice",
		provider_call_id: "pc-j",
		from_e164: null,
		to_e164: null,
		is_simulated: false,
	});
	callId = call.id;
	await appendTurn(deps, callId, {
		role: "caller",
		kind: "speech",
		text: "hello",
	});
});
afterEach(async () => {
	await deps.close();
});

/** Proposed through the services, and its read-back reported as played (heard). */
async function proposeHeard(
	tool_name: string,
	payload: Record<string, unknown>,
): Promise<string> {
	const read_back = `I have the ${tool_name} request.`;
	const { action_id } = await propose(deps, {
		call_id: callId,
		tool_name,
		payload,
		read_back,
	});
	await noteReadBackSpoken(deps, {
		call_id: callId,
		turn_row_id: null,
		spoken_text: `${read_back} Is that right?`,
	});
	return action_id;
}

const spooled: SpoolRecord = {
	spool_id: "00000000-0000-4000-8000-000000000601",
	recorded_at: START.toISOString(),
	call: {
		provider: "testvoice",
		provider_call_id: "pc-j",
		from_e164: null,
		to_e164: null,
	},
	captured: {},
	turns: [{ role: "caller", text: "hello" }],
	reason: "database_unavailable",
};

async function statuses() {
	return (
		await deps.db
			.select()
			.from(pendingActions)
			.where(eq(pendingActions.callId, callId))
			.orderBy(asc(pendingActions.createdAt), asc(pendingActions.id))
	).map((r) => ({ id: r.id, tool: r.toolName, status: r.status }));
}

async function callTasks() {
	return (await deps.db.select().from(tasks))
		.filter((t) => t.callId === callId)
		.map((t) => ({ kind: t.kind, title: t.title, body: t.body ?? "" }));
}

async function storesUnverified(): Promise<number> {
	return (
		await deps.db
			.select()
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.callId, callId),
					eq(auditEvents.action, "contact_details_saved_unverified"),
				),
			)
	).length;
}

describe("replay closes a spooled call's unfinished actions before ending it (Task 13b Part J)", () => {
	test("a heard, pending booking and pending details: expired, follow-up and review once, twice-run unchanged", async () => {
		const details = await proposeHeard("save_caller_details", DETAILS);
		const booking = await proposeHeard("book_appointment", BOOKING);
		expect((await statuses()).map((r) => r.status)).toEqual([
			"superseded",
			"proposed",
		]);
		const spool = new MemorySpool();
		await spool.append(spooled);
		const report = await replaySpool(spool, deps);
		expect(report.failed).toEqual([]);
		expect(report.imported).toBe(1);
		const [call] = await deps.db
			.select()
			.from(calls)
			.where(eq(calls.id, callId));
		expect(expectPresent(call).endedAt).not.toBeNull();

		const after = await statuses();
		expect(after.filter((r) => r.status === "proposed")).toEqual([]);
		expect(after.find((r) => r.id === booking)?.status).toBe("expired");
		expect(after.find((r) => r.id === details)?.status).toBe("superseded");
		const all = await callTasks();
		const followUps = all.filter((t) => t.title === FOLLOW_UP_TITLE);
		expect(followUps).toHaveLength(1);
		expect(followUps[0]?.kind).toBe("follow_up");
		expect(followUps[0]?.body).toContain("book_appointment");
		expect(followUps[0]?.body).not.toContain("save_caller_details");
		const reviews = all.filter((t) => t.title === REVIEW_TITLE);
		expect(reviews).toHaveLength(1);
		expect(reviews[0]?.body).toBe(PROPOSED_BODY);
		expect(all.filter((t) => t.kind === "callback")).toHaveLength(1);
		expect(await storesUnverified()).toBe(1);
		const text = JSON.stringify(all);
		for (const value of DETAIL_VALUES) expect(text).not.toContain(value);

		await replaySpool(spool, deps);
		expect(await statuses()).toEqual(after);
		expect(await callTasks()).toEqual(all);
		expect(await storesUnverified()).toBe(1);
	});
});
