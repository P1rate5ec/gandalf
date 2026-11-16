import {
	type Actor,
	allowedNextStatuses,
	canTransition,
	edge,
	type Machine,
	OWNER_ONLY,
	type TransitionError,
	type TransitionOk,
} from "../lead/machine.js";
import type { Result } from "../shared/result.js";

/**
 * The job state machine (owner tool server specification, sections 3 and 11.2; the
 * follow-up engine specification, section 1): scheduled, in_progress, completed,
 * cancelled. Every edge is the owner's, including the owner-only scheduled -> completed
 * edge; completed and cancelled are final (reversal is a later slice). Built on the
 * lead machine's generic edges, so unknown statuses and actors fail closed the same way.
 */

export const JOB_STATUSES = Object.freeze([
	"scheduled",
	"in_progress",
	"completed",
	"cancelled",
] as const);
export type JobStatus = (typeof JOB_STATUSES)[number];
export type JobActor = Actor;

/** An owner-only edge, frozen with its actor list so no importer can add an actor. */
const ownerEdge = (to: JobStatus) =>
	Object.freeze(edge(to, Object.freeze([...OWNER_ONLY])));

export const jobMachine: Machine<JobStatus> = Object.freeze({
	name: "job",
	statuses: JOB_STATUSES,
	transitions: Object.freeze({
		scheduled: Object.freeze([
			ownerEdge("in_progress"),
			ownerEdge("completed"),
			ownerEdge("cancelled"),
		]),
		in_progress: Object.freeze([
			ownerEdge("completed"),
			ownerEdge("cancelled"),
		]),
		completed: Object.freeze([]),
		cancelled: Object.freeze([]),
	}),
});

export function canTransitionJob(
	from: JobStatus,
	to: JobStatus,
	actor: JobActor,
): Result<TransitionOk<JobStatus>, TransitionError> {
	return canTransition(jobMachine, from, to, actor);
}

export function allowedNextJobStatuses(
	from: JobStatus,
	actor: JobActor,
): JobStatus[] {
	return allowedNextStatuses(jobMachine, from, actor);
}
