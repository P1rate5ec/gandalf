import { randomInt } from "node:crypto";
import { and, count, eq, gt } from "drizzle-orm";
import { appointments, auditEvents } from "../db/schema.js";
import { recordAudit } from "./audit.js";
import type { ServiceDeps } from "./deps.js";

/*
 * The visit number: eight random digits given when a visit is booked, and what a caller on a
 * later call proves the visit with. It is not derived from any id. Guessing is bounded per call
 * and over all calls; at either limit every request goes to the team, right number or not, so
 * the answer tells a guesser nothing.
 */

export const MAX_WRONG_PER_CALL = 3;
export const MAX_WRONG_PER_DAY = 30;
const DAY_MS = 86_400_000;
const REFUSED = "visit_number_refused";

/** The eight digits of a number said or typed with spaces, dashes or a comma, or undefined. */
export function normalizeVisitNumber(raw: string): string | undefined {
	const digits = raw.replace(/[\s,.#-]/g, "");
	return /^[1-9]\d{7}$/.test(digits) ? digits : undefined;
}

/** "4 8 2 1, 7 0 3 5". */
export function spokenVisitNumber(visit_number: string): string {
	return [visit_number.slice(0, 4), visit_number.slice(4)]
		.map((part) => [...part].join(" "))
		.join(", ");
}

/** A number no live visit has, or undefined when the owner handles every change. */
export async function newVisitNumber(
	deps: ServiceDeps,
): Promise<string | undefined> {
	if (deps.config.scheduling.self_service_changes !== "visit_number")
		return undefined;
	for (let attempt = 0; attempt < 5; attempt++) {
		const candidate = String(randomInt(10_000_000, 100_000_000));
		const [taken] = await deps.db
			.select({ id: appointments.id })
			.from(appointments)
			.where(eq(appointments.visitNumber, candidate));
		if (taken === undefined) return candidate;
	}
	// The visit still stands; a change to it goes to the team.
	return undefined;
}

export interface FoundVisit {
	id: string;
	starts_at: Date;
	ends_at: Date;
}

export type VisitLookup =
	| { status: "found"; visit: FoundVisit }
	| { status: "not_matched" }
	| { status: "locked" };

const FIELDS = {
	id: appointments.id,
	starts_at: appointments.startsAt,
	ends_at: appointments.endsAt,
};

/** The upcoming visits this call itself booked or moved. */
export async function visitsOfCall(
	deps: ServiceDeps,
	call_id: string,
): Promise<FoundVisit[]> {
	return deps.db
		.select(FIELDS)
		.from(appointments)
		.where(
			and(
				eq(appointments.createdByCallId, call_id),
				eq(appointments.status, "booked"),
				gt(appointments.startsAt, deps.clock.now()),
			),
		)
		.orderBy(appointments.startsAt)
		.limit(5);
}

async function wrongSoFar(
	deps: ServiceDeps,
	call_id?: string,
): Promise<number> {
	const [row] = await deps.db
		.select({ n: count() })
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.action, REFUSED),
				call_id === undefined
					? gt(auditEvents.at, new Date(deps.clock.now().getTime() - DAY_MS))
					: eq(auditEvents.callId, call_id),
			),
		);
	return row?.n ?? 0;
}

async function isLocked(deps: ServiceDeps, call_id: string): Promise<boolean> {
	return (
		(await wrongSoFar(deps, call_id)) >= MAX_WRONG_PER_CALL ||
		(await wrongSoFar(deps)) >= MAX_WRONG_PER_DAY
	);
}

/** The limits are read before the number is, so a locked answer is the same for any number. */
export async function findVisitByNumber(
	deps: ServiceDeps,
	input: { call_id: string; visit_number: string },
): Promise<VisitLookup> {
	if (await isLocked(deps, input.call_id)) return { status: "locked" };
	const number = normalizeVisitNumber(input.visit_number);
	if (number !== undefined) {
		const [visit] = await deps.db
			.select(FIELDS)
			.from(appointments)
			.where(
				and(
					eq(appointments.visitNumber, number),
					eq(appointments.status, "booked"),
					gt(appointments.startsAt, deps.clock.now()),
				),
			);
		if (visit !== undefined) return { status: "found", visit };
	}
	await recordAudit(deps.db, {
		actor_type: "receptionist",
		action: REFUSED,
		call_id: input.call_id,
		data: {},
		at: deps.clock.now(),
	});
	return (await isLocked(deps, input.call_id))
		? { status: "locked" }
		: { status: "not_matched" };
}
