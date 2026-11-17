// Task 15 rebuild (D-027), EC-3: `propose` refuses an ended call, whatever calls it. At the
// service (`propose`) and through the registry (a model tool call), a call whose row has `ended_at`
// set gets a typed refusal with the code `call_ended`, and nothing is written as pending (no
// pending action, no `action_proposed` audit, nothing read back). An open call still proposes
// (regression pin). Today `propose` never looks at `ended_at`.
//
// The refusal's shape is the implementer's: a rejection whose error carries `code: "call_ended"`,
// or a resolved value that carries that code (`{ code }` or `{ ok: false, error: { code } }`)
// and no `action_id`. The registry maps it to `{ status: "refused", code: "call_ended" }`.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { auditEvents, pendingActions } from "../../../src/db/schema.js";
import { FactLedger } from "../../../src/domain/safety/index.js";
import { endCall, startCall } from "../../../src/services/calls.js";
import { propose } from "../../../src/services/pending_actions.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import { createTestDeps, type TestDeps } from "./support.js";

const CA = { locale: { default_country: "CA" } };
const CALLER = "+14165550123";

let deps: TestDeps;
let callId: string;
beforeEach(async () => {
	deps = await createTestDeps(CA);
	const { call } = await startCall(deps, {
		provider: "testvoice",
		provider_call_id: "ec3-1",
		from_e164: CALLER,
		to_e164: null,
		is_simulated: false,
	});
	callId = call.id;
});
afterEach(async () => {
	await deps.close();
});

/** The refusal code of a settled `propose`, or undefined when it proposed. */
function refusalCode(
	outcome: { resolved: unknown } | { rejected: unknown },
): unknown {
	if ("rejected" in outcome) {
		const error = outcome.rejected as { code?: unknown } | null;
		return error?.code;
	}
	const value = outcome.resolved as Record<string, unknown> | null;
	if (value === null || typeof value !== "object") return undefined;
	if (typeof value.action_id === "string") return undefined;
	const nested = value.error as { code?: unknown } | undefined;
	return value.code ?? nested?.code;
}

function settle(promise: Promise<unknown>) {
	return promise.then(
		(resolved) => ({ resolved }),
		(rejected: unknown) => ({ rejected }),
	);
}

const proposeBooking = () =>
	propose(deps, {
		call_id: callId,
		tool_name: "book_appointment",
		payload: {
			starts_at: "2030-01-07T16:00:00.000Z",
			purpose: "deck estimate",
		},
		read_back: "I can book an appointment.",
	});

async function pendingRows() {
	return deps.db
		.select()
		.from(pendingActions)
		.where(eq(pendingActions.callId, callId));
}

async function auditNames() {
	return (
		await deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.callId, callId))
	).map((a) => a.action);
}

function toolContext() {
	return {
		deps,
		call: { call_id: callId, from_e164: CALLER, latest_caller_seq: 0 },
		ledger: new FactLedger(),
	};
}

describe("EC-3: propose refuses an ended call", () => {
	test("EC-3a: at the service: a typed call_ended refusal, nothing written as pending", async () => {
		await endCall(deps, callId, "caller_hangup");
		const outcome = await settle(proposeBooking());
		expect(refusalCode(outcome)).toBe("call_ended");
		expect(await pendingRows()).toEqual([]);
		expect(await auditNames()).not.toContain("action_proposed");
	});

	test("EC-3b: through the registry (a model tool call): refused call_ended, nothing pending, nothing read back", async () => {
		await endCall(deps, callId, "caller_hangup");
		const result = await createPublicToolRegistry().execute(
			toolContext(),
			"save_caller_details",
			{ full_name: "Ana Testfake", phone: "416 555 0123" },
			"t-ec3",
		);
		expect(result).toMatchObject({ status: "refused", code: "call_ended" });
		expect(result.speak).toBeUndefined();
		expect(await pendingRows()).toEqual([]);
		expect(await auditNames()).not.toContain("action_proposed");
	});

	test("EC-3 control (regression pin): an open call still proposes, at the service and through the registry", async () => {
		const outcome = await settle(proposeBooking());
		expect(refusalCode(outcome)).toBeUndefined();
		const result = await createPublicToolRegistry().execute(
			toolContext(),
			"save_caller_details",
			{ full_name: "Ana Testfake", phone: "416 555 0123" },
			"t-ec3-open",
		);
		expect(result.status).toBe("needs_confirmation");
		expect(
			(await pendingRows()).filter((r) => r.status === "proposed"),
		).toHaveLength(1);
	});
});
