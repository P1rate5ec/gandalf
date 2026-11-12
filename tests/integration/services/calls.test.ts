import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { calls, callTurns, consentRecords } from "../../../src/db/schema.js";
import {
	appendTurn,
	endCall,
	getCallDetail,
	latestCallerSeq,
	listCalls,
	markTurnSpoken,
	recordDisclosure,
	setRecordingConsent,
	startCall,
} from "../../../src/services/calls.js";
import {
	auditActions,
	auditRows,
	createTestDeps,
	TEST_CARD,
	type TestDeps,
} from "./support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(async () => {
	await deps.close();
});

const START_INPUT = {
	provider: "sim",
	provider_call_id: "pc-1",
	from_e164: "+14165550101",
	to_e164: "+14165550000",
	is_simulated: true,
};

describe("startCall", () => {
	test("is idempotent on (provider, provider_call_id) (R-17)", async () => {
		const first = await startCall(deps, START_INPUT);
		const second = await startCall(deps, START_INPUT);
		expect(first.created).toBe(true);
		expect(second.created).toBe(false);
		expect(second.call.id).toBe(first.call.id);
		expect(await deps.db.select().from(calls)).toHaveLength(1);
		expect(
			(await auditActions(deps.db)).filter((a) => a === "call_started"),
		).toHaveLength(1);
	});

	test("concurrent starts with the same provider id create one call", async () => {
		const results = await Promise.all([
			startCall(deps, START_INPUT),
			startCall(deps, START_INPUT),
		]);
		expect(new Set(results.map((r) => r.call.id)).size).toBe(1);
		expect(await deps.db.select().from(calls)).toHaveLength(1);
	});

	test("an unparseable caller ID is stored as no caller ID", async () => {
		const { call } = await startCall(deps, {
			...START_INPUT,
			from_e164: "anonymous",
		});
		expect(call.fromE164).toBeNull();
	});
});

describe("turns (R-03, R-15)", () => {
	test("seq increases per call and latestCallerSeq tracks caller turns only", async () => {
		const { call } = await startCall(deps, START_INPUT);
		expect(await latestCallerSeq(deps, call.id)).toBe(0);
		const a = await appendTurn(deps, call.id, {
			role: "assistant",
			kind: "speech",
			text: "Hello",
		});
		const b = await appendTurn(deps, call.id, {
			role: "caller",
			kind: "speech",
			text: "Hi",
			stt_confidence: 0.9,
		});
		const c = await appendTurn(deps, call.id, {
			role: "assistant",
			kind: "speech",
			text: "How can I help?",
		});
		expect([a.seq, b.seq, c.seq]).toEqual([1, 2, 3]);
		expect(await latestCallerSeq(deps, call.id)).toBe(2);
	});

	test("concurrent appends get distinct sequence numbers", async () => {
		const { call } = await startCall(deps, START_INPUT);
		const turns = await Promise.all(
			Array.from({ length: 5 }, (_, i) =>
				appendTurn(deps, call.id, {
					role: "caller",
					kind: "speech",
					text: `t${i}`,
				}),
			),
		);
		expect(turns.map((t) => t.seq).sort()).toEqual([1, 2, 3, 4, 5]);
	});

	test("a Luhn-valid card number is never stored and the redaction is audited", async () => {
		const { call } = await startCall(deps, START_INPUT);
		await appendTurn(deps, call.id, {
			role: "caller",
			kind: "speech",
			text: `my card is ${TEST_CARD} thanks`,
		});
		const rows = await deps.db
			.select()
			.from(callTurns)
			.where(eq(callTurns.callId, call.id));
		expect(rows[0]?.text).not.toContain("1111");
		expect(rows[0]?.text).toContain("[card number removed]");
		const audit = await auditRows(deps.db, "card_redacted");
		expect(audit).toHaveLength(1);
		expect(JSON.stringify(audit[0]?.data)).not.toContain("1111");
	});

	test("markTurnSpoken stores only the spoken part, marked interrupted (R-14)", async () => {
		const { call } = await startCall(deps, START_INPUT);
		const turn = await appendTurn(deps, call.id, {
			role: "assistant",
			kind: "speech",
			text: "We are open nine to five. Would you like a callback?",
		});
		await markTurnSpoken(deps, turn.id, {
			text: "We are open nine to five.",
			was_interrupted: true,
		});
		const [row] = await deps.db
			.select()
			.from(callTurns)
			.where(eq(callTurns.id, turn.id));
		expect(row?.text).toBe("We are open nine to five.");
		expect(row?.wasInterrupted).toBe(true);
	});
});

describe("consent and end", () => {
	test("recordDisclosure writes the ai_disclosure consent record once", async () => {
		const { call } = await startCall(deps, START_INPUT);
		await recordDisclosure(deps, call.id, "v1");
		await recordDisclosure(deps, call.id, "v1");
		const consents = await deps.db.select().from(consentRecords);
		expect(consents).toHaveLength(1);
		expect(consents[0]).toMatchObject({
			kind: "ai_disclosure",
			status: "disclosed",
			wordingVersion: "v1",
		});
		const [row] = await deps.db.select().from(calls);
		expect(row?.aiDisclosedAt?.toISOString()).toBe(
			deps.clock.now().toISOString(),
		);
	});

	test("setRecordingConsent stores the state and a consent record", async () => {
		const { call } = await startCall(deps, START_INPUT);
		await setRecordingConsent(deps, call.id, "declined", "v1");
		const [row] = await deps.db.select().from(calls);
		expect(row?.recordingConsent).toBe("declined");
		const consents = await deps.db.select().from(consentRecords);
		expect(consents[0]).toMatchObject({
			kind: "recording",
			status: "declined",
		});
	});

	test("endCall is idempotent and keeps the first reason", async () => {
		const { call } = await startCall(deps, START_INPUT);
		deps.clock.advance(60_000);
		await endCall(deps, call.id, "caller_hangup", "asked about decks");
		deps.clock.advance(60_000);
		await endCall(deps, call.id, "internal_failure");
		const [row] = await deps.db.select().from(calls);
		expect(row?.endReason).toBe("caller_hangup");
		expect(row?.summary).toBe("asked about decks");
		expect(
			(await auditActions(deps.db)).filter((a) => a === "call_ended"),
		).toHaveLength(1);
	});
});

describe("inspection reads", () => {
	test("getCallDetail returns turns, consents and audit events; unknown id is not_found", async () => {
		const { call } = await startCall(deps, START_INPUT);
		await recordDisclosure(deps, call.id, "v1");
		await appendTurn(deps, call.id, {
			role: "caller",
			kind: "speech",
			text: "Hello",
		});
		const detail = await getCallDetail(deps, call.id);
		expect(detail.ok).toBe(true);
		if (!detail.ok) return;
		expect(detail.value.turns).toHaveLength(1);
		expect(detail.value.consents).toHaveLength(1);
		expect(detail.value.audit_events.length).toBeGreaterThan(0);
		const missing = await getCallDetail(
			deps,
			"00000000-0000-4000-8000-0000000fffff",
		);
		expect(missing).toEqual({ ok: false, error: { code: "not_found" } });
		expect(await getCallDetail(deps, "not-a-uuid")).toEqual({
			ok: false,
			error: { code: "not_found" },
		});
	});

	test("listCalls pages newest first", async () => {
		for (let i = 0; i < 3; i++) {
			await startCall(deps, { ...START_INPUT, provider_call_id: `pc-${i}` });
			deps.clock.advance(1000);
		}
		const page = await listCalls(deps, { limit: 2 });
		expect(page.map((c) => c.providerCallId)).toEqual(["pc-2", "pc-1"]);
		const last = page[1];
		if (!last) throw new Error("missing");
		const next = await listCalls(deps, { limit: 2, before: last.startedAt });
		expect(next.map((c) => c.providerCallId)).toEqual(["pc-0"]);
	});
});
