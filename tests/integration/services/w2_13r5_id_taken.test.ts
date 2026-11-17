// OP-33h (regression pin, a test gap of the last check of round 4): the merge's retry with a fresh
// id. A record turn's id is not in the database when the merge looks it up, but another call's
// turn takes that id before the turn is stored (a race; here the wrapped appendTurn stores the
// other call's row first, inside the same transaction). The turn is then stored with a fresh id:
// the caller's words are kept, the record is applied, and the other call's row is untouched.
// Mutation caught: the retry removed (the TurnIdTaken rethrown).
import { afterEach, describe, expect, test, vi } from "vitest";
import type * as CallsModule from "../../../src/services/calls.js";
import { startCall } from "../../../src/services/calls.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import { callByProviderId, ListingSpool } from "./w2_13r_support.js";
import { rowsOf, uuid } from "./w2_13r4_support.js";

const race = vi.hoisted(() => ({
	/** The call whose turn takes the id, armed for one store; undefined when disarmed. */
	other: undefined as string | undefined,
	id: "00000000-0000-4000-8000-000000005f01",
}));

vi.mock("../../../src/services/calls.js", async (importActual) => {
	const actual = await importActual<typeof CallsModule>();
	return {
		...actual,
		appendTurn: vi.fn(async (...args: Parameters<typeof actual.appendTurn>) => {
			const [deps, , input] = args;
			const other = race.other;
			if (other !== undefined && input.id === race.id) {
				race.other = undefined;
				await actual.appendTurn(deps, other, {
					id: race.id,
					role: "caller",
					kind: "speech",
					text: "the other call's words",
				});
			}
			return actual.appendTurn(...args);
		}),
	};
});

let deps: TestDeps | undefined;
afterEach(async () => {
	race.other = undefined;
	await deps?.close();
	deps = undefined;
});

describe("OP-33h: an id taken after the lookup", () => {
	test("OP-33h regression pin: another call's turn takes the id between the lookup and the store: the turn is stored with a fresh id, nothing lost, the other call untouched", async () => {
		const d = await createTestDeps();
		deps = d;
		const { call: other } = await startCall(d, {
			provider: "testvoice",
			provider_call_id: "pc-r5-taken-other",
			from_e164: null,
			to_e164: null,
			is_simulated: false,
		});
		expect(uuid(0x5f01), "the raced id").toBe(race.id);
		race.other = other.id;
		const report = await replaySpool(
			new ListingSpool([
				{
					spool_id: uuid(0x5f02),
					recorded_at: START.toISOString(),
					call: {
						provider: "testvoice",
						provider_call_id: "pc-r5-taken",
						from_e164: null,
						to_e164: null,
					},
					captured: {},
					turns: [{ role: "caller", text: "my words", row_id: race.id }],
					reason: "database_unavailable",
				},
			]),
			d,
		);
		expect(race.other, "the race ran (precondition)").toBeUndefined();
		expect(report.failed).toEqual([]);
		const mine = await callByProviderId(d.db, "pc-r5-taken");
		const rows = await rowsOf(d.db, mine.id);
		expect(rows.map((r) => `${r.role}: ${r.text}`)).toEqual([
			"caller: my words",
		]);
		expect(rows[0]?.id).not.toBe(race.id);
		expect(
			(await rowsOf(d.db, other.id)).map((r) => ({ id: r.id, text: r.text })),
		).toEqual([{ id: race.id, text: "the other call's words" }]);
	});
});
