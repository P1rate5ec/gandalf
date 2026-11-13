// Task 6 (K-06): the nine steps inside confirmAndRun's one transaction, at the service
// level. Statements are intercepted on a hooked database to fail or race a chosen step.
import { afterEach, describe, expect, test } from "vitest";
import {
	type ConfirmedAction,
	confirmAndRun,
} from "../../../src/services/action_commit.js";
import { recordAudit } from "../../../src/services/audit.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import type { HookedDatabase } from "../../support/hooked_db.js";
import type { CallHarness } from "../tools/harness.js";
import {
	auditsAction,
	openHooked,
	PROBE,
	PROBE_VALUE,
	probeRegistry,
	proposeHeard,
	updatesActionWith,
	writesActionResult,
} from "./action_commit_support.js";
import { auditActions, auditRows } from "./support.js";

type Out = { status: string; code?: string };

let h: CallHarness;
let hooked: HookedDatabase;
let action_id: string;
afterEach(async () => {
	await hooked.close();
});

async function setUp(): Promise<void> {
	({ h, hooked } = await openHooked({
		registry: probeRegistry({ mode: "ok" }),
	}));
	action_id = await proposeHeard(h, PROBE, {});
}

const internal = (): Out => ({ status: "error", code: "internal" });

function confirmWith(
	run: (action: ConfirmedAction, txDeps: ServiceDeps) => Promise<Out>,
	input: { call_id?: string; action_id?: string } = {},
) {
	return confirmAndRun(
		h.deps,
		{
			call_id: input.call_id ?? h.callId,
			action_id: input.action_id ?? action_id,
			source: "dtmf",
			dtmf_digits: "1",
		},
		run,
		internal,
	);
}

/** A run that writes audit "probe_write" through the transaction it was given, then acts. */
function probeRun(
	outcome: "ok" | "non_ok" | "throw",
	seen: { db?: unknown; action?: ConfirmedAction } = {},
) {
	return async (action: ConfirmedAction, txDeps: ServiceDeps): Promise<Out> => {
		seen.db = txDeps.db;
		seen.action = action;
		await recordAudit(txDeps.db, {
			actor_type: "receptionist",
			action: "probe_write",
			call_id: h.callId,
			data: {},
			at: txDeps.clock.now(),
		});
		if (outcome === "throw") throw new RangeError("probe run failed");
		return outcome === "ok"
			? { status: "ok" }
			: { status: "unavailable", code: "probe_no" };
	};
}

describe("confirmAndRun: one transaction, nine steps (K-06)", () => {
	test.each([
		{
			outcome: "ok" as const,
			status: "confirmed",
			result: { status: "ok" },
			audits: ["action_confirmed", "probe_write", "action_committed"],
		},
		{
			outcome: "non_ok" as const,
			status: "failed",
			result: { status: "unavailable", code: "probe_no" },
			audits: ["action_confirmed", "probe_write", "action_committed"],
		},
		{
			outcome: "throw" as const,
			status: "failed",
			result: { status: "error", code: "internal" },
			audits: ["action_confirmed", "action_failed", "action_committed"],
		},
	])(
		"a run that ends $outcome: the action is $status with {status, code}, the exact audit sequence, and only a throw drops the run's own writes",
		async ({ outcome, status, result, audits }) => {
			await setUp();
			const before = (await h.auditActions()).length;
			const seen: { db?: unknown; action?: ConfirmedAction } = {};
			const out = await confirmWith(probeRun(outcome, seen));
			expect(out).toMatchObject({
				ok: true,
				value: {
					action: {
						action_id,
						tool_name: PROBE,
						payload: { value: PROBE_VALUE },
						confirmed_by: "dtmf",
					},
					value: result,
				},
			});
			// The run is handed a transaction handle, never the outer database.
			expect(seen.db).toBeDefined();
			expect(seen.db).not.toBe(h.deps.db);
			expect(await h.actionRow(action_id)).toMatchObject({ status, result });
			expect((await h.auditActions()).slice(before)).toEqual(audits);
			const [committed] = await auditRows(h.deps.db, "action_committed");
			expect(committed?.data).toMatchObject({
				tool_name: PROBE,
				status: result.status,
				confirmed_by: "dtmf",
				...("code" in result ? { code: result.code } : {}),
			});
			if (outcome === "throw") {
				const [failed] = await auditRows(h.deps.db, "action_failed");
				expect(failed?.data).toEqual({
					tool_name: PROBE,
					error_class: "RangeError",
				});
			}
		},
	);

	test("an expired action is refused, set expired and audited, and those writes are committed", async () => {
		await setUp();
		h.deps.clock.advance(
			h.deps.config.limits.pending_action_ttl_seconds * 1000,
		);
		let ran = false;
		const out = await confirmWith(async () => {
			ran = true;
			return { status: "ok" };
		});
		expect(out).toMatchObject({ ok: false, error: { code: "expired" } });
		expect(ran).toBe(false);
		// Read after the transaction ended: the expiry and its audit survived.
		expect((await h.actionRow(action_id)).status).toBe("expired");
		const refused = await auditRows(h.deps.db, "action_refused");
		expect(refused.map((row) => [row.entityId, row.data])).toEqual([
			[action_id, expect.objectContaining({ code: "expired" })],
		]);
		expect(await h.auditActions()).not.toContain("action_confirmed");
	});

	test("already_resolved when the guarded update finds the row no longer proposed", async () => {
		await setUp();
		let raced = false;
		hooked.beforeStatement = async (s, run) => {
			if (raced || !updatesActionWith(s, "confirmed")) return;
			raced = true;
			// Resolved between the load and the guarded update, on the same transaction.
			await run(
				"update pending_actions set status = 'declined', resolved_at = now() where id = $1",
				[action_id],
			);
		};
		let ran = false;
		const out = await confirmWith(async () => {
			ran = true;
			return { status: "ok" };
		});
		expect(raced).toBe(true);
		expect(out).toMatchObject({
			ok: false,
			error: { code: "already_resolved" },
		});
		expect(ran).toBe(false);
		const row = await h.actionRow(action_id);
		expect(row.status).not.toBe("confirmed");
		expect(row.result).toBeNull();
		expect(await h.auditActions()).not.toContain("action_confirmed");
	});

	test("a wrong call id, a malformed id and an unknown id are refused not_found before any write", async () => {
		await setUp();
		const other = await h.otherCall("call-2", "+14165550202");
		const untouched = await h.actionRow(action_id);
		const cases = [
			{ call_id: other.callId },
			{ action_id: "x'; drop table pending_actions; --" },
			{ action_id: "00000000-0000-4000-8000-000000000000" },
		];
		let ran = 0;
		for (const input of cases) {
			const out = await confirmWith(async () => {
				ran++;
				return { status: "ok" };
			}, input);
			expect(out).toMatchObject({ ok: false, error: { code: "not_found" } });
		}
		expect(ran).toBe(0);
		expect(await h.actionRow(action_id)).toEqual(untouched);
		expect(await h.auditActions()).not.toContain("action_confirmed");
	});

	test("a call id with no call row is refused not_found, writes nothing and does not throw", async () => {
		await setUp();
		const untouched = await h.actionRow(action_id);
		const auditsBefore = await auditActions(h.deps.db);
		let ran = false;
		const out = await confirmWith(
			async () => {
				ran = true;
				return { status: "ok" };
			},
			{ call_id: "00000000-0000-4000-8000-0000000000ff" },
		);
		expect(out).toMatchObject({ ok: false, error: { code: "not_found" } });
		expect(ran).toBe(false);
		expect(await h.actionRow(action_id)).toEqual(untouched);
		expect(await auditActions(h.deps.db)).toEqual(auditsBefore);
	});

	test.each([
		{
			step: "the result write",
			outcome: "ok" as const,
			fails: writesActionResult,
		},
		{
			step: "the action_confirmed audit",
			outcome: "ok" as const,
			fails: (s: Parameters<typeof writesActionResult>[0]) =>
				auditsAction(s, "action_confirmed"),
		},
		{
			step: "the action_failed audit",
			outcome: "throw" as const,
			fails: (s: Parameters<typeof writesActionResult>[0]) =>
				auditsAction(s, "action_failed"),
		},
		{
			step: "the action_committed audit",
			outcome: "ok" as const,
			fails: (s: Parameters<typeof writesActionResult>[0]) =>
				auditsAction(s, "action_committed"),
		},
	])(
		"a throw from $step rolls back the whole transaction",
		async ({ outcome, fails }) => {
			await setUp();
			hooked.beforeStatement = (s) => {
				if (fails(s)) throw new Error("injected");
			};
			await expect(confirmWith(probeRun(outcome))).rejects.toThrow();
			hooked.beforeStatement = null;
			expect(await h.actionRow(action_id)).toMatchObject({
				status: "proposed",
				result: null,
			});
			const audits = await h.auditActions();
			expect(audits).not.toContain("action_confirmed");
			expect(audits).not.toContain("probe_write");
			expect(audits).not.toContain("action_committed");
		},
	);

	test("H3: the failed write is guarded; a row no longer confirmed rolls the transaction back", async () => {
		await setUp();
		let raced = false;
		hooked.beforeStatement = async (s, run) => {
			if (raced || !updatesActionWith(s, "failed")) return;
			raced = true;
			await run(
				"update pending_actions set status = 'superseded' where id = $1",
				[action_id],
			);
		};
		await expect(confirmWith(probeRun("non_ok"))).rejects.toThrow();
		hooked.beforeStatement = null;
		expect(raced).toBe(true);
		expect(await h.actionRow(action_id)).toMatchObject({
			status: "proposed",
			result: null,
		});
		expect(await h.auditActions()).not.toContain("action_confirmed");
	});
});
