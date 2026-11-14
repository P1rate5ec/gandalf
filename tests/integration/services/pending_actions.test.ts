import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { pendingActions } from "../../../src/db/schema.js";
import { closeAction } from "../../../src/services/action_close.js";
import { confirmAndRun } from "../../../src/services/action_commit.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import {
	latestHeard,
	noteReadBackSpoken,
	pendingActionOf,
	propose,
	readBackWasSpoken,
} from "../../../src/services/pending_actions.js";
import { expectPresent } from "../../support/narrow.js";
import { auditRows, createTestDeps, type TestDeps } from "./support.js";

let deps: TestDeps;
let callId: string;
beforeEach(async () => {
	deps = await createTestDeps({ limits: { pending_action_ttl_seconds: 60 } });
	const { call } = await startCall(deps, {
		provider: "sim",
		provider_call_id: "c1",
		from_e164: null,
		to_e164: null,
		is_simulated: true,
	});
	callId = call.id;
	await appendTurn(deps, callId, {
		role: "caller",
		kind: "speech",
		text: "book me in",
	});
});
afterEach(async () => {
	await deps.close();
});

const callerSays = (text = "yes") =>
	appendTurn(deps, callId, { role: "caller", kind: "speech", text });

const READ_BACK = "Tuesday at ten. Is that right?";

/** Task 6: confirmation goes through confirmAndRun with a run that commits nothing. */
const confirmOk = (input: Parameters<typeof confirmAndRun>[1]) =>
	confirmAndRun(
		deps,
		input,
		async () => ({ status: "ok" }),
		() => ({ status: "error", code: "internal" }),
	);

/**
 * Proposes and, as the transport would after playing the turn, reports the read-back
 * as spoken (R-05 extended, T-04). `spoken: false` models a read-back never heard.
 */
async function proposeBooking(
	payload: Record<string, unknown> = { starts_at: "2030-01-08T15:00:00.000Z" },
	spoken = true,
) {
	const action = await propose(deps, {
		call_id: callId,
		tool_name: "book_appointment",
		payload,
		read_back: READ_BACK,
	});
	if (spoken)
		await noteReadBackSpoken(deps, {
			call_id: callId,
			turn_row_id: null,
			spoken_text: `Sure. ${READ_BACK}`,
		});
	return action;
}

describe("pending actions (R-05)", () => {
	test("propose stores the caller seq, expiry and payload hash", async () => {
		const action = await proposeBooking();
		const [row] = await deps.db.select().from(pendingActions);
		expect(row?.issuedAfterCallerSeq).toBe(1);
		expect(row?.expiresAt.toISOString()).toBe(
			new Date(deps.clock.now().getTime() + 60_000).toISOString(),
		);
		expect(row?.payloadHash).toMatch(/^[0-9a-f]{16}$/);
		expect(action.action_id).toBe(row?.id);
		expect(await auditRows(deps.db, "action_proposed")).toHaveLength(1);
	});

	test("confirm without a caller turn after the read-back is refused", async () => {
		const action = await proposeBooking();
		const result = await confirmOk({
			call_id: callId,
			action_id: action.action_id,
			source: "reply_check",
		});
		expect(result).toMatchObject({
			ok: false,
			error: { code: "no_caller_turn_since_read_back" },
		});
		expect((await auditRows(deps.db, "action_refused"))[0]?.data).toMatchObject(
			{ code: "no_caller_turn_since_read_back" },
		);
	});

	test("confirm after a caller turn returns the payload and is single use", async () => {
		const action = await proposeBooking();
		await callerSays();
		const first = await confirmOk({
			call_id: callId,
			action_id: action.action_id,
			source: "reply_check",
		});
		expect(first).toMatchObject({
			ok: true,
			value: {
				action: {
					tool_name: "book_appointment",
					payload: { starts_at: "2030-01-08T15:00:00.000Z" },
					confirmed_by: "voice",
				},
			},
		});
		const second = await confirmOk({
			call_id: callId,
			action_id: action.action_id,
			source: "reply_check",
		});
		expect(second).toMatchObject({
			ok: false,
			error: { code: "already_resolved" },
		});
	});

	test("two concurrent confirms: exactly one wins", async () => {
		const action = await proposeBooking();
		await callerSays();
		const results = await Promise.all(
			Array.from({ length: 4 }, () =>
				confirmOk({
					call_id: callId,
					action_id: action.action_id,
					source: "reply_check",
				}),
			),
		);
		expect(results.filter((r) => r.ok)).toHaveLength(1);
		expect((await auditRows(deps.db, "action_confirmed")).length).toBe(1);
	});

	test("expiry is enforced with the clock", async () => {
		const action = await proposeBooking();
		await callerSays();
		deps.clock.advance(60_000);
		const result = await confirmOk({
			call_id: callId,
			action_id: action.action_id,
			source: "reply_check",
		});
		expect(result).toMatchObject({ ok: false, error: { code: "expired" } });
		const [row] = await deps.db.select().from(pendingActions);
		expect(row?.status).toBe("expired");
	});

	test("a corrected proposal supersedes the earlier one", async () => {
		const old = await proposeBooking();
		const fresh = await proposeBooking({
			starts_at: "2030-01-08T16:00:00.000Z",
		});
		await callerSays();
		expect(
			await confirmOk({
				call_id: callId,
				action_id: old.action_id,
				source: "reply_check",
			}),
		).toMatchObject({ ok: false, error: { code: "already_resolved" } });
		expect(
			await confirmOk({
				call_id: callId,
				action_id: fresh.action_id,
				source: "reply_check",
			}),
		).toMatchObject({ ok: true });
		const [oldRow] = await deps.db
			.select()
			.from(pendingActions)
			.where(eq(pendingActions.id, old.action_id));
		expect(oldRow?.status).toBe("superseded");
	});

	// Task 9: one pending action per call, whatever the tool.
	test("a proposal of another tool also supersedes", async () => {
		const booking = await proposeBooking();
		const details = await propose(deps, {
			call_id: callId,
			tool_name: "save_caller_details",
			payload: { full_name: "Ana Lima" },
			read_back: "I have your name as Ana Lima.",
		});
		await callerSays();
		expect(
			await confirmOk({
				call_id: callId,
				action_id: booking.action_id,
				source: "reply_check",
			}),
		).toMatchObject({ ok: false, error: { code: "already_resolved" } });
		const rows = await deps.db.select().from(pendingActions);
		expect(rows.find((r) => r.id === booking.action_id)?.status).toBe(
			"superseded",
		);
		expect(
			rows.filter((r) => r.status === "proposed").map((r) => r.id),
		).toEqual([details.action_id]);
		// Task 12: latestProposed is deleted; the call's pending action is pendingActionOf.
		expect((await pendingActionOf(deps, callId))?.id).toBe(details.action_id);
	});

	test("a tampered payload is refused", async () => {
		const action = await proposeBooking();
		await callerSays();
		await deps.db
			.update(pendingActions)
			.set({ payload: { starts_at: "2030-01-09T15:00:00.000Z" } })
			.where(eq(pendingActions.id, action.action_id));
		expect(
			await confirmOk({
				call_id: callId,
				action_id: action.action_id,
				source: "reply_check",
			}),
		).toMatchObject({ ok: false, error: { code: "payload_changed" } });
	});

	test("an action from another call, or a non-uuid id, is not_found", async () => {
		const action = await proposeBooking();
		const { call: other } = await startCall(deps, {
			provider: "sim",
			provider_call_id: "c2",
			from_e164: null,
			to_e164: null,
			is_simulated: true,
		});
		await appendTurn(deps, other.id, {
			role: "caller",
			kind: "speech",
			text: "yes",
		});
		expect(
			await confirmOk({
				call_id: other.id,
				action_id: action.action_id,
				source: "reply_check",
			}),
		).toMatchObject({ ok: false, error: { code: "not_found" } });
		expect(
			await confirmOk({
				call_id: callId,
				action_id: "x'; drop table",
				source: "reply_check",
			}),
		).toMatchObject({ ok: false, error: { code: "not_found" } });
	});

	// Task 10: no action requires the keypad any more (requires_dtmf is gone) and the model has
	// no confirm source, so the "model confirmation is refused dtmf_required" step has no
	// subject; the keypad steps stay. Task 12 (keypad_flow.ts): the key applies to the heard
	// read-back (latestHeard); digit 1 confirms through confirmAndRun (source dtmf), digit 2
	// closes the action declined by dtmf (closeAction).
	test("keypad: digit 1 confirms; digit 2 declines", async () => {
		const action = await proposeBooking();
		await callerSays();
		expect((await latestHeard(deps, callId))?.id).toBe(action.action_id);
		expect(
			await confirmOk({
				call_id: callId,
				action_id: action.action_id,
				source: "dtmf",
				dtmf_digits: "1",
			}),
		).toMatchObject({ ok: true, value: { action: { confirmed_by: "dtmf" } } });
		const second = await proposeBooking();
		await appendTurn(deps, callId, { role: "caller", kind: "dtmf", text: "2" });
		expect((await latestHeard(deps, callId))?.id).toBe(second.action_id);
		expect(
			await closeAction(deps, {
				call_id: callId,
				action_id: second.action_id,
				status: "declined",
				by: "dtmf",
			}),
		).toBe(true);
		const [row] = await deps.db
			.select()
			.from(pendingActions)
			.where(eq(pendingActions.id, second.action_id));
		expect(row?.status).toBe("declined");
		expect(row?.result).toEqual({ closed_by: "caller", verdict: "declined" });
		const declined = await auditRows(deps.db, "action_declined");
		expect(declined.map((a) => [a.actorType, a.data])).toEqual([
			["system", { tool_name: "book_appointment", by: "dtmf" }],
		]);
		expect(await auditRows(deps.db, "action_refused")).toEqual([]);
		expect(await latestHeard(deps, callId)).toBeUndefined();
		expect(await pendingActionOf(deps, callId)).toBeUndefined();
	});
});

describe("read-back must be spoken before confirmation (R-05 extended, T-04)", () => {
	test("never reported spoken: voice and keypad confirmation are both refused", async () => {
		const voice = await proposeBooking(undefined, false);
		await callerSays();
		expect(
			await confirmOk({
				call_id: callId,
				action_id: voice.action_id,
				source: "reply_check",
			}),
		).toMatchObject({ ok: false, error: { code: "read_back_not_spoken" } });
		const keypad = await proposeBooking({ starts_at: "x" }, false);
		await callerSays("1");
		expect(
			await confirmOk({
				call_id: callId,
				action_id: keypad.action_id,
				source: "dtmf",
				dtmf_digits: "1",
			}),
		).toMatchObject({ ok: false, error: { code: "read_back_not_spoken" } });
	});

	test("interrupted before the read-back finished: still not confirmable; a later full playback is", async () => {
		const action = await proposeBooking(undefined, false);
		expect(
			await noteReadBackSpoken(deps, {
				call_id: callId,
				turn_row_id: null,
				spoken_text: "Tuesday at",
			}),
		).toEqual([]);
		await callerSays();
		const refused = await confirmOk({
			call_id: callId,
			action_id: action.action_id,
			source: "reply_check",
		});
		expect(refused).toMatchObject({ error: { code: "read_back_not_spoken" } });
		expect(
			await noteReadBackSpoken(deps, {
				call_id: callId,
				turn_row_id: null,
				spoken_text: READ_BACK,
			}),
		).toEqual([action.action_id]);
		// The caller turn before the playback does not count: a new answer is needed.
		expect(
			await confirmOk({
				call_id: callId,
				action_id: action.action_id,
				source: "reply_check",
			}),
		).toMatchObject({ error: { code: "no_caller_turn_since_read_back" } });
		await callerSays();
		expect(
			(
				await confirmOk({
					call_id: callId,
					action_id: action.action_id,
					source: "reply_check",
				})
			).ok,
		).toBe(true);
		const [row] = await deps.db.select().from(pendingActions);
		expect(expectPresent(row).readBackSpokenAt).not.toBeNull();
		expect(await auditRows(deps.db, "read_back_spoken")).toHaveLength(1);
	});

	test("readBackWasSpoken: whole read-back, words in order; case, punctuation and spacing ignored", () => {
		expect(readBackWasSpoken(READ_BACK, "tuesday AT ten - is that right")).toBe(
			true,
		);
		expect(readBackWasSpoken(READ_BACK, "Press 1 for our hours.")).toBe(false);
		expect(readBackWasSpoken(READ_BACK, "Tuesday at ten.")).toBe(false);
		expect(
			readBackWasSpoken(READ_BACK, "Tuesday at tenfold. Is that right?"),
		).toBe(false);
		expect(readBackWasSpoken("", "anything")).toBe(false);
	});
});
