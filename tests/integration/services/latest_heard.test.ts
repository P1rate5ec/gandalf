// Wave 2 task 9: the call's one pending action, and whether its read-back was heard.
// latestHeard / pendingActionOf select a proposed, unexpired action; ordering ends with
// desc(id), so two rows with the same createdAt never fall back to an arbitrary order (no
// wall-clock decision). Addition D: after any propose, at most one proposed row per call,
// whatever the tools; rows in other statuses and other calls are never touched.
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { calls, contacts, pendingActions } from "../../../src/db/schema.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import {
	latestHeard,
	noteReadBackSpoken,
	pendingActionOf,
	propose,
} from "../../../src/services/pending_actions.js";
import { expectPresent } from "../../support/narrow.js";
import { auditRows, createTestDeps, type TestDeps } from "./support.js";

let deps: TestDeps;
let callId: string;

async function newCall(provider_call_id: string, from = "+14165550101") {
	const { call } = await startCall(deps, {
		provider: "sim",
		provider_call_id,
		from_e164: from,
		to_e164: null,
		is_simulated: true,
	});
	await appendTurn(deps, call.id, {
		role: "caller",
		kind: "speech",
		text: "hello",
	});
	return call.id;
}

beforeEach(async () => {
	deps = await createTestDeps({ limits: { pending_action_ttl_seconds: 60 } });
	callId = await newCall("c1");
});
afterEach(async () => {
	await deps.close();
});

const READ_BACK: Record<string, string> = {
	save_caller_details: "I have your name as Ana Lima.",
	book_appointment: "Monday at eleven for an estimate visit.",
	cancel_appointment: "Cancel your Tuesday visit.",
	request_product_hold: "Five deck boards held until Friday.",
};

async function proposeTool(tool_name: string, call_id = callId) {
	const { action_id } = await propose(deps, {
		call_id,
		tool_name,
		payload: { tool: tool_name },
		read_back: READ_BACK[tool_name] ?? "Read back.",
	});
	return action_id;
}

async function hear(
	call_id = callId,
	text = Object.values(READ_BACK).join(" "),
) {
	return noteReadBackSpoken(deps, {
		call_id,
		turn_row_id: null,
		spoken_text: text,
	});
}

async function row(id: string) {
	const [found] = await deps.db
		.select()
		.from(pendingActions)
		.where(eq(pendingActions.id, id));
	if (found === undefined) throw new Error(`no pending action ${id}`);
	return found;
}

async function proposedCount(call_id = callId): Promise<number> {
	return (
		await deps.db
			.select()
			.from(pendingActions)
			.where(
				and(
					eq(pendingActions.callId, call_id),
					eq(pendingActions.status, "proposed"),
				),
			)
	).length;
}

describe("latestHeard and pendingActionOf", () => {
	test("an unheard pending action: latestHeard is undefined, pendingActionOf returns it", async () => {
		const id = await proposeTool("save_caller_details");
		expect(await latestHeard(deps, callId)).toBeUndefined();
		expect((await pendingActionOf(deps, callId))?.id).toBe(id);
	});

	test("a heard pending action is returned by both, as the full row", async () => {
		const id = await proposeTool("save_caller_details");
		expect(await hear()).toEqual([id]);
		const heard = await latestHeard(deps, callId);
		expect(heard?.id).toBe(id);
		expect(heard?.toolName).toBe("save_caller_details");
		expect(heard?.readBack).toBe(READ_BACK.save_caller_details);
		expect(expectPresent(heard).readBackSpokenAt).not.toBeNull();
		expect((await pendingActionOf(deps, callId))?.id).toBe(id);
	});

	test("an expired action is neither heard nor pending (expiresAt > now is the only clock test)", async () => {
		await proposeTool("save_caller_details");
		await hear();
		deps.clock.advance(59_999);
		expect(await latestHeard(deps, callId)).toBeDefined();
		deps.clock.advance(1);
		expect(await latestHeard(deps, callId)).toBeUndefined();
		expect(await pendingActionOf(deps, callId)).toBeUndefined();
	});

	test.each([
		"confirmed",
		"declined",
		"superseded",
		"failed",
		"expired",
	] as const)("a %s action is neither heard nor pending", async (status) => {
		const id = await proposeTool("save_caller_details");
		await hear();
		await deps.db
			.update(pendingActions)
			.set({ status, resolvedAt: deps.clock.now() })
			.where(eq(pendingActions.id, id));
		expect(await latestHeard(deps, callId)).toBeUndefined();
		expect(await pendingActionOf(deps, callId)).toBeUndefined();
	});

	test("another call's heard action is never returned", async () => {
		const other = await newCall("c2", "+14165550199");
		const id = await proposeTool("save_caller_details", other);
		await hear(other);
		expect((await latestHeard(deps, other))?.id).toBe(id);
		expect(await latestHeard(deps, callId)).toBeUndefined();
		expect(await pendingActionOf(deps, callId)).toBeUndefined();
	});

	test("two rows with the same createdAt are ordered by id desc, whatever the insert order", async () => {
		const low = "00000000-0000-4000-8000-000000000001";
		const high = "00000000-0000-4000-8000-000000000002";
		const at = deps.clock.now();
		const insert = (id: string, heardAt: Date | null) =>
			deps.db.insert(pendingActions).values({
				id,
				callId,
				toolName: "save_caller_details",
				payload: { id },
				payloadHash: "0000000000000000",
				readBack: READ_BACK.save_caller_details as string,
				status: "proposed",
				issuedAfterCallerSeq: 1,
				requiresDtmf: false,
				expiresAt: new Date(at.getTime() + 60_000),
				readBackSpokenAt: heardAt,
				createdAt: at,
			});
		for (const order of [
			[low, high],
			[high, low],
		]) {
			await deps.db.delete(pendingActions);
			for (const id of order) await insert(id, at);
			expect((await latestHeard(deps, callId))?.id, order.join(",")).toBe(high);
			expect((await pendingActionOf(deps, callId))?.id, order.join(",")).toBe(
				high,
			);
		}
	});

	test("pendingActionOf ignores the heard condition: the newest pending action, heard or not", async () => {
		const first = await proposeTool("save_caller_details");
		await hear();
		expect((await pendingActionOf(deps, callId))?.id).toBe(first);
		deps.clock.advance(1_000);
		const second = await proposeTool("book_appointment");
		// The new proposal superseded the heard one; the new one is not heard yet.
		expect(await latestHeard(deps, callId)).toBeUndefined();
		expect((await pendingActionOf(deps, callId))?.id).toBe(second);
	});
});

// Addition D: a carried risk from Task 6's review.
describe("at most one proposed row per call (addition D)", () => {
	test("a proposal of another tool supersedes the call's pending action: one proposed row", async () => {
		const ids: string[] = [];
		for (const tool of Object.keys(READ_BACK)) {
			ids.push(await proposeTool(tool));
			expect(await proposedCount(), tool).toBe(1);
		}
		for (const id of ids.slice(0, -1))
			expect((await row(id)).status).toBe("superseded");
		expect((await row(ids.at(-1) as string)).status).toBe("proposed");
		const audit = await auditRows(deps.db, "action_proposed");
		expect(audit.at(-1)?.data).toMatchObject({
			tool_name: "request_product_hold",
			superseded: [ids.at(-2)],
		});
	});

	test("a pending action past its expiry is superseded too: still one proposed row", async () => {
		const stale = await proposeTool("save_caller_details");
		deps.clock.advance(61_000);
		await proposeTool("book_appointment");
		expect(await proposedCount()).toBe(1);
		expect((await row(stale)).status).toBe("superseded");
	});

	test.each(["failed", "declined", "expired", "confirmed"] as const)(
		"an earlier %s action of the call is not touched by a new proposal",
		async (status) => {
			const earlier = await proposeTool("save_caller_details");
			const resolvedAt = deps.clock.now();
			await deps.db
				.update(pendingActions)
				.set({ status, resolvedAt })
				.where(eq(pendingActions.id, earlier));
			const before = await row(earlier);
			deps.clock.advance(1_000);
			const fresh = await proposeTool("book_appointment");
			expect(await row(earlier)).toEqual(before);
			expect((await row(fresh)).status).toBe("proposed");
			expect(await proposedCount()).toBe(1);
			const audit = await auditRows(deps.db, "action_proposed");
			expect(audit.at(-1)?.data).toMatchObject({ superseded: [] });
		},
	);

	test("a proposal on another call of the same contact does not supersede that call's pending action", async () => {
		const other = await newCall("c2");
		const [contact] = await deps.db
			.insert(contacts)
			.values({ fullName: "Ana Lima", phoneE164: "+14165550101" })
			.returning();
		for (const id of [callId, other])
			await deps.db
				.update(calls)
				.set({ contactId: contact?.id })
				.where(eq(calls.id, id));
		const theirs = await proposeTool("save_caller_details", other);
		await hear(other);
		const before = await row(theirs);
		const mine = await proposeTool("book_appointment");
		await proposeTool("save_caller_details");
		expect(await row(theirs)).toEqual(before);
		expect(await proposedCount(other)).toBe(1);
		expect(await proposedCount()).toBe(1);
		expect((await row(mine)).status).toBe("superseded");
		expect((await latestHeard(deps, other))?.id).toBe(theirs);
	});

	test("across tools, statuses and calls, every call holds at most one proposed row after every propose", async () => {
		const other = await newCall("c2", "+14165550199");
		const sequence: [string, string][] = [
			[callId, "save_caller_details"],
			[other, "save_caller_details"],
			[callId, "book_appointment"],
			[callId, "book_appointment"],
			[other, "cancel_appointment"],
			[callId, "request_product_hold"],
			[other, "request_product_hold"],
			[callId, "save_caller_details"],
		];
		for (const [call, tool] of sequence) {
			const id = await proposeTool(tool, call);
			if (tool === "book_appointment")
				await deps.db
					.update(pendingActions)
					.set({ status: "declined", resolvedAt: deps.clock.now() })
					.where(eq(pendingActions.id, id));
			for (const c of [callId, other])
				expect(await proposedCount(c)).toBeLessThanOrEqual(1);
		}
		const all = await deps.db.select().from(pendingActions);
		expect(all.filter((r) => r.status === "proposed")).toHaveLength(2);
		expect(all.filter((r) => r.status === "declined")).toHaveLength(2);
	});
});
