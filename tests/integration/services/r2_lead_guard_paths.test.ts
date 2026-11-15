// r2-money-leads $6 (CORE-7), table-driven: every multi-step path advanceLead can take is the
// composition of permitted single edges with each edge's guard evaluated. The edges are read
// from the code's own lead machine. The only data guard is entering `qualified`, which needs the
// stored location and timing (the rule qualifyConstructionLead applies). Cases are partitioned
// before any test runs, so no assertion below is conditional.
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { auditEvents, leads } from "../../../src/db/schema.js";
import {
	type Actor,
	allowedNextLeadStatuses,
	canTransitionLead,
} from "../../../src/domain/lead/index.js";
import {
	LEAD_STATUSES,
	type LeadStatus,
} from "../../../src/domain/shared/enums.js";
import { startCall } from "../../../src/services/calls.js";
import { advanceLead } from "../../../src/services/intake.js";
import { createTestDeps, type TestDeps } from "./support.js";

const ACTORS: readonly Actor[] = ["receptionist", "owner", "system"];
type Details = "complete" | "none";

/** Statuses reachable from `from` over permitted edges; entering qualified needs details. */
function reachable(
	from: LeadStatus,
	actor: Actor,
	details: Details | "ignored",
) {
	const seen = new Set<LeadStatus>([from]);
	const queue: LeadStatus[] = [from];
	while (queue.length > 0) {
		const at = queue.shift() as LeadStatus;
		for (const next of allowedNextLeadStatuses(at, actor)) {
			if (next === "qualified" && details === "none") continue;
			if (seen.has(next)) continue;
			seen.add(next);
			queue.push(next);
		}
	}
	return seen;
}

type Case = {
	name: string;
	from: LeadStatus;
	to: LeadStatus;
	actor: Actor;
	details: Details;
	/** Statuses the lead may hold after a guard refusal: reachable without passing a failing guard. */
	allowedAfter: LeadStatus[];
};

const moved: Case[] = [];
const guardRefused: Case[] = [];
const noPath: Case[] = [];
for (const details of ["complete", "none"] as const)
	for (const actor of ACTORS)
		for (const from of LEAD_STATUSES)
			for (const to of LEAD_STATUSES) {
				if (from === to) continue;
				const guarded = reachable(from, actor, details);
				const c: Case = {
					name: `${from} -> ${to} by ${actor}, details ${details}`,
					from,
					to,
					actor,
					details,
					allowedAfter: [...guarded],
				};
				if (guarded.has(to)) moved.push(c);
				else if (reachable(from, actor, "ignored").has(to))
					guardRefused.push(c);
				else noPath.push(c);
			}

let deps: TestDeps;
let callId: string;
beforeAll(async () => {
	deps = await createTestDeps();
	const { call } = await startCall(deps, {
		provider: "sim",
		provider_call_id: "paths-1",
		from_e164: "+14165550101",
		to_e164: null,
		is_simulated: true,
	});
	callId = call.id;
});
afterAll(async () => {
	await deps.close();
});

async function leadAt(from: LeadStatus, details: Details): Promise<string> {
	const id = deps.ids.uuid();
	await deps.db.insert(leads).values({
		id,
		callId,
		kind: "construction",
		status: from,
		jobType: "deck",
		locationText: details === "complete" ? "Etobicoke" : null,
		timingText: details === "complete" ? "spring" : null,
		createdAt: deps.clock.now(),
		updatedAt: deps.clock.now(),
	});
	return id;
}

async function storedStatus(id: string): Promise<LeadStatus | undefined> {
	const [row] = await deps.db.select().from(leads).where(eq(leads.id, id));
	return row?.status;
}

/** The single edges of a returned path that the machine does not permit for this actor. */
function unpermittedEdges(path: readonly LeadStatus[], actor: Actor): string[] {
	const bad: string[] = [];
	for (let i = 1; i < path.length; i++) {
		const a = path[i - 1] as LeadStatus;
		const b = path[i] as LeadStatus;
		if (!canTransitionLead(a, b, actor).ok) bad.push(`${a}->${b}`);
	}
	return bad;
}

test("the partition is not empty in any class (the table reaches every kind of case)", () => {
	expect(moved.length).toBeGreaterThan(0);
	expect(guardRefused.length).toBeGreaterThan(0);
	expect(noPath.length).toBeGreaterThan(0);
	// An unqualified lead can never be moved into qualified or anything only qualified reaches.
	expect(guardRefused.map((c) => c.name)).toContain(
		"new -> estimate_scheduled by receptionist, details none",
	);
});

describe("a permitted path: every step is a permitted edge with its guard passed", () => {
	test.each(moved)("$name", async (c) => {
		const id = await leadAt(c.from, c.details);
		const result = await advanceLead(deps, id, c.to, c.actor);
		expect(result).toMatchObject({
			ok: true,
			value: { from: c.from, to: c.to },
		});
		const path = result.ok ? result.value.path : [];
		expect(path[0]).toBe(c.from);
		expect(path.at(-1)).toBe(c.to);
		expect(unpermittedEdges(path, c.actor)).toEqual([]);
		expect(await storedStatus(id)).toBe(c.to);
	});

	test.each(moved.filter((c) => c.details === "none"))(
		"$name never passes through qualified",
		async (c) => {
			const id = await leadAt(c.from, c.details);
			const result = await advanceLead(deps, id, c.to, c.actor);
			const path = result.ok ? result.value.path : ["(refused)"];
			expect(path.slice(1)).not.toContain("qualified");
		},
	);
});

describe("a path that needs a failing guard: refused, recorded, never written past it", () => {
	test.each(guardRefused)("$name", async (c) => {
		const id = await leadAt(c.from, c.details);
		const result = await advanceLead(deps, id, c.to, c.actor);
		expect(result.ok).toBe(false);
		const status = await storedStatus(id);
		expect(status).not.toBe(c.to);
		expect(c.allowedAfter).toContain(status);
		const refusals = await deps.db
			.select()
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.action, "lead_transition_refused"),
					eq(auditEvents.entityId, id),
				),
			);
		expect(refusals.map((row) => row.data)).toEqual([
			expect.objectContaining({ missing: ["location", "timing"] }),
		]);
	});
});

describe("guard: no permitted path at all is refused and leaves the status alone", () => {
	test.each(noPath)("$name", async (c) => {
		const id = await leadAt(c.from, c.details);
		const result = await advanceLead(deps, id, c.to, c.actor);
		expect(result.ok).toBe(false);
		expect(await storedStatus(id)).toBe(c.from);
	});
});
