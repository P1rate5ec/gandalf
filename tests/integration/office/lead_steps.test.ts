import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { leads, tasks } from "../../../src/db/schema.js";
import {
	LEAD_STATUSES,
	type LeadStatus,
} from "../../../src/domain/shared/enums.js";
import { upsertLeadForCall } from "../../../src/services/intake.js";
import {
	draftEstimate,
	sendEstimate,
	stepEstimate,
} from "../../../src/services/office/estimates.js";
import { stepLead } from "../../../src/services/office/lead_steps.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { must } from "../follow_ups/support.js";
import { checksumAllTables, checksumDatabase } from "../http/support.js";
import {
	auditActions,
	auditRows,
	createTestDeps,
	type TestDeps,
} from "../services/support.js";
import {
	bookLine,
	CONFIG,
	customer,
	ownerLine,
	releaseAll,
	stockPriceBook,
} from "./support.js";
import { addCallOf } from "./tasks_world.js";

/*
 * F-03a, Task 5: one step of one lead, from the page. Only the single steps the machine allows
 * the owner, never "quoted" (a sent estimate makes a lead quoted, Q5). A refusal names the
 * missing detail, raises no task and writes no audit row (advanceLead's refusal does both). The
 * status is asked before the moment, so a second click says where the lead already is.
 */

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
});
afterEach(async () => {
	await deps.close();
});

const OFFERED: Record<LeadStatus, readonly LeadStatus[]> = {
	new: ["contacted", "qualified", "lost"],
	contacted: ["qualified", "lost"],
	qualified: ["estimate_scheduled", "lost"],
	estimate_scheduled: ["qualified", "lost"],
	quoted: ["qualified", "won", "lost"],
	won: [],
	lost: ["new"],
};

async function leadAt(
	status: LeadStatus,
	over: Partial<typeof leads.$inferInsert> = {},
) {
	const [row] = await deps.db
		.insert(leads)
		.values({
			kind: "construction",
			status,
			jobType: "Deck",
			locationText: "12 Sample Street",
			timingText: "spring",
			createdAt: deps.clock.now(),
			updatedAt: deps.clock.now(),
			...over,
		})
		.returning();
	if (row === undefined) throw new Error("no lead");
	return row;
}
const leadRow = async (id: string) => {
	const [row] = await deps.db.select().from(leads).where(eq(leads.id, id));
	if (row === undefined) throw new Error("no lead");
	return row;
};
const seen = (lead: { id: string; updatedAt: Date }) => ({
	lead_id: lead.id,
	seen_ms: lead.updatedAt.getTime(),
});

test("every pair of statuses: exactly the offered ones move, every other writes nothing", async () => {
	for (const from of LEAD_STATUSES)
		for (const to of LEAD_STATUSES) {
			const lead = await leadAt(from);
			const name = `${from} -> ${to}`;
			deps.clock.advance(1000);
			if (OFFERED[from].includes(to)) {
				expect(
					await stepLead(deps, { ...seen(lead), to: to as never }),
					name,
				).toEqual({ ok: true, value: { from, to } });
				const after = await leadRow(lead.id);
				expect(after.status, name).toBe(to);
				expect(after.updatedAt, name).toEqual(deps.clock.now());
				const moved = (await auditRows(deps.db, "lead_status_changed")).filter(
					(a) => a.entityId === lead.id,
				);
				expect(moved, name).toHaveLength(1);
				expect(moved[0], name).toMatchObject({
					actorType: "owner",
					data: { from, to, path: [from, to] },
				});
				continue;
			}
			// leads, tasks and audit_events among them; the whole database is slow 35 times over.
			const before = await checksumAllTables(deps);
			const refused = await stepLead(deps, {
				...seen(lead),
				to: to as never,
			});
			expect(refused.ok, name).toBe(false);
			if (from === to && to !== "quoted")
				expect(refused, name).toEqual({
					ok: false,
					error: { code: "already", state: from },
				});
			else if (from !== to)
				expect(refused, name).toEqual({
					ok: false,
					error: {
						code: "not_allowed",
						message: "This lead cannot be moved there now.",
					},
				});
			expect(await checksumAllTables(deps), name).toEqual(before);
		}
	expect(await deps.db.select().from(tasks)).toEqual([]);
	expect(await auditActions(deps.db)).not.toContain("lead_transition_refused");
});

describe("refusals name what is missing", () => {
	test.each([
		[
			{ locationText: null, timingText: null },
			"Add where the work is and when they want it first.",
		],
		[{ locationText: null }, "Add where the work is first."],
		[{ timingText: "  " }, "Add when they want it first."],
	])(
		"missing place, missing time, both: named, no task, no audit row, not moved (%j)",
		async (missing, words) => {
			const { call_id } = await addCallOf(deps);
			const lead = await leadAt("new", { ...missing, callId: call_id });
			const before = await checksumDatabase(deps);
			expect(await stepLead(deps, { ...seen(lead), to: "qualified" })).toEqual({
				ok: false,
				error: { code: "not_allowed", message: words },
			});
			expect(await checksumDatabase(deps)).toEqual(before);
			expect(await deps.db.select().from(tasks)).toEqual([]);
			expect(await auditActions(deps.db)).not.toContain(
				"lead_transition_refused",
			);
			expect((await leadRow(lead.id)).status).toBe("new");
		},
	);

	test("a product lead needs no place or time", async () => {
		const lead = await leadAt("new", {
			kind: "product",
			locationText: null,
			timingText: null,
		});
		expect(await stepLead(deps, { ...seen(lead), to: "qualified" })).toEqual({
			ok: true,
			value: { from: "new", to: "qualified" },
		});
	});

	test("a lead that is not there, or an id that is none: not_found", async () => {
		for (const lead_id of ["", "x", "00000000-0000-4000-8000-0000000000ff"])
			expect(
				await stepLead(deps, {
					lead_id,
					to: "contacted",
					seen_ms: deps.clock.now().getTime(),
				}),
			).toEqual({ ok: false, error: { code: "not_found" } });
	});
});

describe("twice, and changed meanwhile", () => {
	test("two clicks: one move, one audit row, the second says already", async () => {
		const lead = await leadAt("new");
		const form = { ...seen(lead), to: "contacted" as const };
		expect((await stepLead(deps, form)).ok).toBe(true);
		const before = await checksumDatabase(deps);
		expect(await stepLead(deps, form)).toEqual({
			ok: false,
			error: { code: "already", state: "contacted" },
		});
		expect(await checksumDatabase(deps)).toEqual(before);
		expect(await auditRows(deps.db, "lead_status_changed")).toHaveLength(1);
	});

	test("a sent estimate moved it to quoted meanwhile: stale, it stays quoted", async () => {
		const who = await customer(deps);
		await stockPriceBook(deps);
		await deps.db
			.update(leads)
			.set({ status: "qualified", updatedAt: deps.clock.now() })
			.where(eq(leads.id, who.lead_id));
		const shown = await leadRow(who.lead_id);
		deps.clock.advance(1000);
		const made = await must(
			draftEstimate(
				deps,
				{
					contact_id: who.contact_id,
					lead_id: who.lead_id,
					product_request_id: "",
					title: "Cedar deck",
					notes: "",
					valid_until: "2030-01-31",
					lines: [bookLine(), ownerLine()],
				},
				OWNER_PAGE,
			),
		);
		const version = {
			estimate_id: made.estimate_id,
			version: made.version,
			total_minor: made.total_minor,
		};
		await must(stepEstimate(deps, { ...version, to: "approved" }));
		await must(sendEstimate(deps, { ...version, channel: "email" }));
		await releaseAll(deps);
		expect((await leadRow(who.lead_id)).status).toBe("quoted");
		const before = await checksumDatabase(deps);
		expect(await stepLead(deps, { ...seen(shown), to: "lost" })).toEqual({
			ok: false,
			error: { code: "stale" },
		});
		expect(await checksumDatabase(deps)).toEqual(before);
		expect((await leadRow(who.lead_id)).status).toBe("quoted");
	});

	test("a call filled in its place meanwhile: stale", async () => {
		const { call_id } = await addCallOf(deps);
		const lead = await leadAt("new", { callId: call_id, locationText: null });
		deps.clock.advance(1000);
		expect(
			(
				await upsertLeadForCall(deps, call_id, {
					kind: "construction",
					location_text: "14 Sample Street",
				})
			).ok,
		).toBe(true);
		const changed = await leadRow(lead.id);
		expect(changed.locationText).toBe("14 Sample Street");
		expect(changed.updatedAt).not.toEqual(lead.updatedAt);
		const before = await checksumDatabase(deps);
		expect(await stepLead(deps, { ...seen(lead), to: "contacted" })).toEqual({
			ok: false,
			error: { code: "stale" },
		});
		expect(await checksumDatabase(deps)).toEqual(before);
		expect((await leadRow(lead.id)).status).toBe(changed.status);
	});

	test("lost, reopened: the details stay", async () => {
		const lead = await leadAt("lost", { details: "Two-level deck" });
		expect(await stepLead(deps, { ...seen(lead), to: "new" })).toEqual({
			ok: true,
			value: { from: "lost", to: "new" },
		});
		const after = await leadRow(lead.id);
		expect([
			after.status,
			after.locationText,
			after.timingText,
			after.details,
		]).toEqual(["new", "12 Sample Street", "spring", "Two-level deck"]);
	});
});
