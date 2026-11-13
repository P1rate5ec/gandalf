import { describe, expect, it } from "vitest";
import {
	type Actor,
	allowedNextAppointmentStatuses,
	allowedNextLeadStatuses,
	allowedNextPendingActionStatuses,
	allowedNextProductRequestStatuses,
	allowedNextStatuses,
	allowedNextTaskStatuses,
	appointmentMachine,
	canTransition,
	canTransitionAppointment,
	canTransitionLead,
	canTransitionPendingAction,
	canTransitionProductRequest,
	canTransitionTask,
	leadMachine,
	pendingActionMachine,
	productRequestMachine,
	taskMachine,
	transitionRequiresOwner,
} from "../../../src/domain/lead/index.js";
import {
	APPOINTMENT_STATUSES,
	LEAD_STATUSES,
	PENDING_ACTION_STATUSES,
	PRODUCT_REQUEST_STATUSES,
	TASK_STATUSES,
} from "../../../src/domain/shared/enums.js";

const ACTORS: readonly Actor[] = ["receptionist", "owner", "system"];
const ALL: readonly Actor[] = ["receptionist", "owner", "system"];
const OWNER: readonly Actor[] = ["owner"];
const OWNER_SYSTEM: readonly Actor[] = ["owner", "system"];
const SYSTEM: readonly Actor[] = ["system"];

/** The complete permitted set, written out independently of the implementation. */
type Edge<S extends string> = readonly [
	from: S,
	to: S,
	actors: readonly Actor[],
];

const LEAD_EDGES: Edge<(typeof LEAD_STATUSES)[number]>[] = [
	["new", "contacted", ALL],
	["new", "qualified", ALL],
	["new", "lost", OWNER],
	["contacted", "qualified", ALL],
	["contacted", "lost", OWNER],
	["qualified", "estimate_scheduled", ALL],
	["qualified", "quoted", OWNER],
	["qualified", "lost", OWNER],
	["estimate_scheduled", "quoted", OWNER],
	["estimate_scheduled", "qualified", ALL],
	["estimate_scheduled", "lost", OWNER],
	["quoted", "won", OWNER],
	["quoted", "lost", OWNER],
	["quoted", "qualified", ALL],
	["lost", "new", OWNER],
];
const TASK_EDGES: Edge<(typeof TASK_STATUSES)[number]>[] = [
	["open", "in_progress", ALL],
	["open", "done", ALL],
	["open", "cancelled", ALL],
	["in_progress", "done", ALL],
	["in_progress", "cancelled", ALL],
	["in_progress", "open", ALL],
];
const APPOINTMENT_EDGES: Edge<(typeof APPOINTMENT_STATUSES)[number]>[] = [
	["booked", "cancelled", ALL],
	["booked", "completed", OWNER_SYSTEM],
	["booked", "no_show", OWNER_SYSTEM],
];
const PRODUCT_EDGES: Edge<(typeof PRODUCT_REQUEST_STATUSES)[number]>[] = [
	["pending_owner_approval", "approved", OWNER],
	["pending_owner_approval", "rejected", OWNER],
	["pending_owner_approval", "cancelled", ALL],
	["approved", "fulfilled", OWNER],
	["approved", "cancelled", ALL],
];
const PENDING_EDGES: Edge<(typeof PENDING_ACTION_STATUSES)[number]>[] = [
	["proposed", "confirmed", ALL],
	["proposed", "superseded", ALL],
	["proposed", "expired", OWNER_SYSTEM],
	["proposed", "declined", ALL],
	["confirmed", "failed", SYSTEM],
];

function permitted<S extends string>(
	edges: Edge<S>[],
	from: S,
	to: S,
	actor: Actor,
): boolean {
	return edges.some(
		([f, t, actors]) => f === from && t === to && actors.includes(actor),
	);
}
function edgeExists<S extends string>(
	edges: Edge<S>[],
	from: S,
	to: S,
): boolean {
	return edges.some(([f, t]) => f === from && t === to);
}

function exhaustive<S extends string>(
	title: string,
	statuses: readonly S[],
	edges: Edge<S>[],
	check: (from: S, to: S, actor: Actor) => ReturnType<typeof canTransition>,
	next: (from: S, actor: Actor) => S[],
): void {
	describe(`${title}: full cross product`, () => {
		it("permits exactly the declared transitions for every actor", () => {
			let checked = 0;
			for (const from of statuses) {
				for (const to of statuses) {
					for (const actor of ACTORS) {
						const result = check(from, to, actor);
						const label = `${from} -> ${to} as ${actor}`;
						if (permitted(edges, from, to, actor)) {
							expect(result, label).toEqual({ ok: true, value: { from, to } });
						} else {
							expect(result.ok, label).toBe(false);
							if (!result.ok) {
								const expected = edgeExists(edges, from, to)
									? "requires_owner"
									: "invalid_transition";
								expect(result.error.code, label).toBe(expected);
								expect(result.error.message.length, label).toBeGreaterThan(0);
							}
						}
						checked++;
					}
				}
			}
			expect(checked).toBe(statuses.length * statuses.length * ACTORS.length);
		});

		it("allowedNextStatuses lists exactly the permitted targets", () => {
			for (const from of statuses) {
				for (const actor of ACTORS) {
					const expected = statuses.filter((to) =>
						permitted(edges, from, to, actor),
					);
					expect([...next(from, actor)].sort(), `${from} as ${actor}`).toEqual(
						[...expected].sort(),
					);
				}
			}
		});
	});
}

exhaustive(
	"lead",
	LEAD_STATUSES,
	LEAD_EDGES,
	canTransitionLead,
	allowedNextLeadStatuses,
);
exhaustive(
	"task",
	TASK_STATUSES,
	TASK_EDGES,
	canTransitionTask,
	allowedNextTaskStatuses,
);
exhaustive(
	"appointment",
	APPOINTMENT_STATUSES,
	APPOINTMENT_EDGES,
	canTransitionAppointment,
	allowedNextAppointmentStatuses,
);
exhaustive(
	"product request",
	PRODUCT_REQUEST_STATUSES,
	PRODUCT_EDGES,
	canTransitionProductRequest,
	allowedNextProductRequestStatuses,
);
exhaustive(
	"pending action",
	PENDING_ACTION_STATUSES,
	PENDING_EDGES,
	canTransitionPendingAction,
	allowedNextPendingActionStatuses,
);

describe("pending action life cycle (wave 2)", () => {
	it("lists the six statuses in database order", () => {
		const expected = [
			"proposed",
			"confirmed",
			"superseded",
			"expired",
			"declined",
			"failed",
		];
		expect(PENDING_ACTION_STATUSES).toEqual(expected);
		expect(pendingActionMachine.statuses).toEqual(expected);
	});
	it("only the system fails a confirmed action; declined and failed are terminal", () => {
		expect(canTransitionPendingAction("confirmed", "failed", "system").ok).toBe(
			true,
		);
		expect(
			canTransitionPendingAction("confirmed", "failed", "receptionist").ok,
		).toBe(false);
		expect(
			canTransitionPendingAction("declined", "confirmed", "system").ok,
		).toBe(false);
		expect(canTransitionPendingAction("failed", "confirmed", "system").ok).toBe(
			false,
		);
	});
});

describe("receptionist restrictions called out in the spec", () => {
	it.each(["won", "lost", "quoted"] as const)(
		"cannot move a lead to %s",
		(to) => {
			for (const from of LEAD_STATUSES) {
				expect(canTransitionLead(from, to, "receptionist").ok).toBe(false);
			}
		},
	);
	it.each(["approved", "rejected", "fulfilled"] as const)(
		"cannot move a product request to %s",
		(to) => {
			for (const from of PRODUCT_REQUEST_STATUSES) {
				expect(canTransitionProductRequest(from, to, "receptionist").ok).toBe(
					false,
				);
			}
		},
	);
	it.each(["completed", "no_show"] as const)(
		"cannot mark an appointment %s",
		(to) => {
			expect(canTransitionAppointment("booked", to, "receptionist").ok).toBe(
				false,
			);
		},
	);
});

describe("terminal states", () => {
	it.each([
		["lead won", () => allowedNextLeadStatuses("won", "owner")],
		["task done", () => allowedNextTaskStatuses("done", "owner")],
		["task cancelled", () => allowedNextTaskStatuses("cancelled", "owner")],
		[
			"appointment cancelled",
			() => allowedNextAppointmentStatuses("cancelled", "owner"),
		],
		[
			"appointment completed",
			() => allowedNextAppointmentStatuses("completed", "owner"),
		],
		[
			"appointment no_show",
			() => allowedNextAppointmentStatuses("no_show", "owner"),
		],
		[
			"product fulfilled",
			() => allowedNextProductRequestStatuses("fulfilled", "owner"),
		],
		[
			"product rejected",
			() => allowedNextProductRequestStatuses("rejected", "owner"),
		],
		[
			"pending expired",
			() => allowedNextPendingActionStatuses("expired", "owner"),
		],
	])("%s has no exits", (_name, next) => {
		expect(next()).toEqual([]);
	});
	it("pending confirmed exits only to failed, and only for system", () => {
		expect(allowedNextPendingActionStatuses("confirmed", "owner")).toEqual([]);
		for (const actor of ACTORS) {
			expect(
				allowedNextPendingActionStatuses("confirmed", actor),
				actor,
			).toEqual(actor === "system" ? ["failed"] : []);
			for (const to of PENDING_ACTION_STATUSES) {
				const result = canTransitionPendingAction("confirmed", to, actor);
				const allowed = to === "failed" && actor === "system";
				expect(result.ok, `confirmed -> ${to} as ${actor}`).toBe(allowed);
			}
		}
		expect(
			canTransitionPendingAction("confirmed", "failed", "receptionist").ok,
		).toBe(false);
		expect(canTransitionPendingAction("confirmed", "failed", "owner").ok).toBe(
			false,
		);
	});
});

describe("generic API", () => {
	it("works with any machine and runtime-unknown statuses fail closed", () => {
		expect(
			canTransition(leadMachine, "new", "contacted", "receptionist").ok,
		).toBe(true);
		const unknown = canTransition(leadMachine, "nope" as never, "new", "owner");
		expect(unknown).toMatchObject({
			ok: false,
			error: { code: "invalid_transition" },
		});
		const proto = canTransition(
			leadMachine,
			"constructor" as never,
			"new",
			"owner",
		);
		expect(proto).toMatchObject({
			ok: false,
			error: { code: "invalid_transition" },
		});
		expect(
			allowedNextStatuses(leadMachine, "toString" as never, "owner"),
		).toEqual([]);
	});
	it("exposes machines with their name and statuses", () => {
		expect(leadMachine.statuses).toEqual(LEAD_STATUSES);
		for (const machine of [
			taskMachine,
			appointmentMachine,
			productRequestMachine,
			pendingActionMachine,
		]) {
			expect(machine.name.length).toBeGreaterThan(0);
		}
	});
	it("flags lost -> new as owner-only reopen", () => {
		expect(transitionRequiresOwner(leadMachine, "lost", "new")).toBe(true);
		expect(transitionRequiresOwner(leadMachine, "new", "contacted")).toBe(
			false,
		);
		expect(canTransitionLead("lost", "new", "receptionist")).toMatchObject({
			ok: false,
			error: { code: "requires_owner" },
		});
	});
});
