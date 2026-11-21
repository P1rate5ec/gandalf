// Wave 3 tasks 3a/3b security review, the surviving mutant O27: nothing pinned that a
// `config_value_coerced` row WITH a call id is ignored when a start decides whether a coercion is
// already on record. The start's own rows are the system's (no call); a row of a call, whoever
// wrote it, is not the start's record and must not stop the start from writing its own.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	type CoercionNote,
	parseBusinessConfig,
} from "../../../src/config/business.js";
import { recordAudit } from "../../../src/services/audit.js";
import { startCall } from "../../../src/services/calls.js";
import { auditConfigCoercions } from "../../../src/services/config_audit.js";
import { auditRows, createTestDeps, type TestDeps } from "./support.js";

const ACTION = "config_value_coerced";
const NOTE: CoercionNote = {
	path: "scheduling.self_service_changes",
	from: "caller_id_match",
	to: "owner_task_only",
};
const OLD_FILE = { scheduling: { self_service_changes: "caller_id_match" } };

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(async () => {
	await deps.close();
});

describe("O27: a coercion row of a call is not the start's record", () => {
	// Kills: `isNull(auditEvents.callId)` removed from `newestRecorded`.
	test("a matching config_value_coerced row with a call id does not count: the start writes its own row", async () => {
		const { call } = await startCall(deps, {
			provider: "sim",
			provider_call_id: "o27",
			from_e164: null,
			to_e164: null,
			is_simulated: true,
		});
		await recordAudit(deps.db, {
			actor_type: "system",
			action: ACTION,
			call_id: call.id,
			data: { ...NOTE },
			at: deps.clock.now(),
		});
		const config = parseBusinessConfig(OLD_FILE);
		expect(await auditConfigCoercions({ ...deps, config })).toBe(1);
		const rows = await auditRows(deps.db, ACTION);
		expect(rows.map((row) => [row.callId, row.data])).toEqual([
			[call.id, NOTE],
			[null, NOTE],
		]);
		// The control: the start's own row now counts, so a second start writes nothing.
		expect(await auditConfigCoercions({ ...deps, config })).toBe(0);
	});
});
