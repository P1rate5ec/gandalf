// r2-money-leads $5 (CORE-6): qualification is decided from the whole STORED lead, not from the
// current submission. Location and timing given in separate submissions (either order, over
// several turns) qualify the lead once the row has both; `missing` names only what the stored
// row lacks; a later submission that omits a field never un-sets it or reports it missing.
// Across calls: the code keeps one lead per (call, kind) and merges nothing across calls, so
// there is no cross-call merge to prove (reported to the coordinator).
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { leads } from "../../../src/db/schema.js";
import { startCall } from "../../../src/services/calls.js";
import {
	type LeadInput,
	upsertLeadForCall,
} from "../../../src/services/intake.js";
import { CallHarness } from "../tools/harness.js";
import { createTestDeps, type TestDeps } from "./support.js";

let deps: TestDeps;
let callId: string;
beforeEach(async () => {
	deps = await createTestDeps();
	const { call } = await startCall(deps, {
		provider: "sim",
		provider_call_id: "lead-1",
		from_e164: "+14165550101",
		to_e164: null,
		is_simulated: true,
	});
	callId = call.id;
});
afterEach(async () => {
	await deps.close();
});

const DECK = { kind: "construction", job_type: "deck" } as const;
const LOCATION = { ...DECK, location_text: "Etobicoke" };
const TIMING = { ...DECK, timing_text: "spring" };

async function submit(input: LeadInput) {
	const result = await upsertLeadForCall(deps, callId, input);
	if (!result.ok) throw new Error(`submission refused: ${result.error.code}`);
	return result.value;
}

async function storedLead() {
	const rows = await deps.db
		.select()
		.from(leads)
		.where(eq(leads.callId, callId));
	expect(rows).toHaveLength(1);
	return rows[0];
}

describe("$5 location and timing in separate submissions qualify the stored lead", () => {
	test.each([
		["location first, then timing", LOCATION, TIMING],
		["timing first, then location", TIMING, LOCATION],
	] as const)(
		"%s: the second submission reports nothing missing",
		async (_n, first, second) => {
			await submit(first);
			expect((await submit(second)).missing).toEqual([]);
		},
	);

	test.each([
		["location first, then timing", LOCATION, TIMING],
		["timing first, then location", TIMING, LOCATION],
	] as const)(
		"%s: the stored lead becomes qualified",
		async (_n, first, second) => {
			await submit(first);
			expect((await submit(second)).status).toBe("qualified");
			expect(await storedLead()).toMatchObject({
				locationText: "Etobicoke",
				timingText: "spring",
				status: "qualified",
			});
		},
	);

	test("over three turns, each result names only what the stored lead still lacks", async () => {
		expect((await submit(DECK)).missing).toEqual(["location", "timing"]);
		expect((await submit(LOCATION)).missing).toEqual(["timing"]);
		const third = await submit(TIMING);
		expect(third.missing).toEqual([]);
		expect(third.status).toBe("qualified");
	});
});

describe("$5 a later submission that omits a field never un-sets it or reports it missing", () => {
	test("details-only follow-up on a qualified lead: nothing missing, fields and status kept", async () => {
		await submit({ ...LOCATION, timing_text: "spring" });
		const later = await submit({ ...DECK, details: "a gate as well" });
		expect(later.missing).toEqual([]);
		expect(later.status).toBe("qualified");
		expect(await storedLead()).toMatchObject({
			locationText: "Etobicoke",
			timingText: "spring",
			details: "a gate as well",
		});
	});

	test("a blank location in a later submission is treated as omitted, not as missing", async () => {
		await submit(LOCATION);
		const later = await submit({ ...TIMING, location_text: "   " });
		expect(later.missing).toEqual([]);
		expect((await storedLead())?.locationText).toBe("Etobicoke");
	});

	test("a later submission without job_type is accepted when the stored lead has one", async () => {
		await submit(LOCATION);
		const later = await upsertLeadForCall(deps, callId, {
			kind: "construction",
			timing_text: "spring",
		});
		expect(later).toMatchObject({
			ok: true,
			value: { missing: [], status: "qualified" },
		});
		expect((await storedLead())?.jobType).toBe("deck");
	});
});

describe("$5 the create_lead tool reports what the stored lead lacks", () => {
	test("location then timing through the tool: the second result's missing is empty", async () => {
		const h = await CallHarness.open();
		try {
			await h.tool("create_lead", {
				kind: "construction",
				job_type: "deck",
				location_text: "Etobicoke",
			});
			const second = await h.tool("create_lead", {
				kind: "construction",
				job_type: "deck",
				timing_text: "spring",
			});
			expect(second).toMatchObject({
				status: "ok",
				data: { updated: true, missing: [] },
			});
			const rows = await h.deps.db
				.select()
				.from(leads)
				.where(eq(leads.callId, h.callId));
			expect(rows.map((row) => row.status)).toEqual(["qualified"]);
		} finally {
			await h.deps.close();
		}
	});
});
