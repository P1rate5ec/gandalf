import { describe, expect, it } from "vitest";
import {
	allowedNextJobStatuses,
	canTransitionJob,
	JOB_STATUSES,
	type JobActor,
	type JobStatus,
} from "../../../src/domain/jobs/machine.js";

/**
 * The job state machine (owner tool server specification, sections 3 and 11.2; the
 * follow-up engine specification, section 1). Statuses scheduled, in_progress,
 * completed, cancelled; the engine's three edges plus cancelling, and the owner-only
 * scheduled -> completed edge. Every edge is owner-only (the stricter reading: only the
 * owner marks a job complete, and starting and cancelling are not given to anyone else
 * in this slice). completed and cancelled are final.
 */

const ACTORS: readonly JobActor[] = ["receptionist", "owner", "system"];

/** The complete permitted set, written out independently of the implementation. */
const EDGES: readonly (readonly [JobStatus, JobStatus])[] = [
	["scheduled", "in_progress"],
	["scheduled", "completed"],
	["scheduled", "cancelled"],
	["in_progress", "completed"],
	["in_progress", "cancelled"],
];

const isEdge = (from: JobStatus, to: JobStatus): boolean =>
	EDGES.some(([f, t]) => f === from && t === to);

describe("job statuses", () => {
	it("are exactly the four statuses of the job record", () => {
		expect([...JOB_STATUSES].sort()).toEqual(
			["cancelled", "completed", "in_progress", "scheduled"].sort(),
		);
		expect(new Set(JOB_STATUSES).size).toBe(JOB_STATUSES.length);
	});
});

describe("canTransitionJob: the full cross product", () => {
	it("permits exactly the declared edges, to the owner only", () => {
		let checked = 0;
		for (const from of JOB_STATUSES) {
			for (const to of JOB_STATUSES) {
				for (const actor of ACTORS) {
					const label = `${from} -> ${to} as ${actor}`;
					const result = canTransitionJob(from, to, actor);
					if (isEdge(from, to) && actor === "owner") {
						expect(result, label).toEqual({ ok: true, value: { from, to } });
					} else {
						expect(result.ok, label).toBe(false);
						if (!result.ok) {
							expect(result.error.code, label).toBe(
								isEdge(from, to) ? "requires_owner" : "invalid_transition",
							);
							expect(result.error.message.length, label).toBeGreaterThan(0);
						}
					}
					checked++;
				}
			}
		}
		expect(checked).toBe(4 * 4 * 3);
	});
});

describe("named edges", () => {
	it("lets the owner complete a scheduled job directly (the owner-only edge)", () => {
		expect(canTransitionJob("scheduled", "completed", "owner").ok).toBe(true);
	});

	it("never lets the receptionist or the system complete a job", () => {
		for (const from of ["scheduled", "in_progress"] as const) {
			for (const actor of ["receptionist", "system"] as const) {
				const result = canTransitionJob(from, "completed", actor);
				expect(result.ok, `${from} as ${actor}`).toBe(false);
				if (!result.ok) expect(result.error.code).toBe("requires_owner");
			}
		}
	});

	it("treats completed as final: no exit for anyone, the owner included", () => {
		for (const to of JOB_STATUSES) {
			for (const actor of ACTORS) {
				const result = canTransitionJob("completed", to, actor);
				expect(result.ok, `completed -> ${to} as ${actor}`).toBe(false);
				if (!result.ok) expect(result.error.code).toBe("invalid_transition");
			}
		}
	});

	it("treats cancelled as final", () => {
		for (const to of JOB_STATUSES) {
			expect(canTransitionJob("cancelled", to, "owner").ok).toBe(false);
		}
	});

	it("refuses a self-transition and every backwards move", () => {
		for (const status of JOB_STATUSES) {
			expect(canTransitionJob(status, status, "owner").ok).toBe(false);
		}
		expect(canTransitionJob("in_progress", "scheduled", "owner").ok).toBe(
			false,
		);
		expect(canTransitionJob("completed", "in_progress", "owner").ok).toBe(
			false,
		);
		expect(canTransitionJob("cancelled", "scheduled", "owner").ok).toBe(false);
	});
});

describe("allowedNextJobStatuses", () => {
	it("lists exactly the owner's edges from each status", () => {
		for (const from of JOB_STATUSES) {
			const expected = EDGES.filter(([f]) => f === from)
				.map(([, t]) => t)
				.sort();
			expect([...allowedNextJobStatuses(from, "owner")].sort(), from).toEqual(
				expected,
			);
		}
	});

	it("lists nothing for the receptionist or the system from any status", () => {
		for (const from of JOB_STATUSES) {
			expect(allowedNextJobStatuses(from, "receptionist")).toEqual([]);
			expect(allowedNextJobStatuses(from, "system")).toEqual([]);
		}
	});

	it("lists nothing from a final status", () => {
		for (const actor of ACTORS) {
			expect(allowedNextJobStatuses("completed", actor)).toEqual([]);
			expect(allowedNextJobStatuses("cancelled", actor)).toEqual([]);
		}
	});
});

describe("runtime strings that are not statuses or actors (fail closed)", () => {
	const as = <T>(value: string) => value as unknown as T;

	it("refuses an unknown or prototype-named status", () => {
		for (const bogus of ["constructor", "__proto__", "toString", "done", ""]) {
			expect(
				canTransitionJob(as<JobStatus>(bogus), "completed", "owner").ok,
				bogus,
			).toBe(false);
			expect(
				canTransitionJob("scheduled", as<JobStatus>(bogus), "owner").ok,
				bogus,
			).toBe(false);
			expect(allowedNextJobStatuses(as<JobStatus>(bogus), "owner")).toEqual([]);
		}
	});

	it("refuses an unknown actor on a real edge", () => {
		for (const bogus of ["Owner", "agent", "owner_console", "admin", ""]) {
			expect(
				canTransitionJob("scheduled", "completed", as<JobActor>(bogus)).ok,
				bogus,
			).toBe(false);
			expect(
				allowedNextJobStatuses("scheduled", as<JobActor>(bogus)),
				bogus,
			).toEqual([]);
		}
	});
});
