import { err, ok, type Result } from "../shared/result.js";

export type Actor = "receptionist" | "owner" | "system";

export interface Transition<S extends string> {
	to: S;
	/** Actors allowed to take this edge. The owner is on every edge. */
	actors: readonly Actor[];
	/** True when only the owner may take this edge (for example reopening a lost lead). */
	requires_owner: boolean;
}

export interface Machine<S extends string> {
	name: string;
	statuses: readonly S[];
	/** Total over `S`: a status without exits maps to an empty list (terminal). */
	transitions: Readonly<Record<S, readonly Transition<S>[]>>;
}

export interface TransitionError {
	code: "invalid_transition" | "requires_owner";
	message: string;
}

export interface TransitionOk<S extends string> {
	from: S;
	to: S;
}

/** Builds an edge; `requires_owner` is derived so it cannot disagree with `actors`. */
export function edge<S extends string>(
	to: S,
	actors: readonly Actor[],
): Transition<S> {
	return {
		to,
		actors,
		requires_owner: actors.length === 1 && actors[0] === "owner",
	};
}

export const EVERYONE: readonly Actor[] = ["receptionist", "owner", "system"];
export const OWNER_ONLY: readonly Actor[] = ["owner"];
export const OWNER_OR_SYSTEM: readonly Actor[] = ["owner", "system"];

function exitsFrom<S extends string>(
	machine: Machine<S>,
	from: S,
): readonly Transition<S>[] {
	// Own-property check: runtime strings such as "constructor" must not reach Object.prototype.
	return Object.hasOwn(machine.transitions, from)
		? machine.transitions[from]
		: [];
}

export function canTransition<S extends string>(
	machine: Machine<S>,
	from: S,
	to: S,
	actor: Actor,
): Result<TransitionOk<S>, TransitionError> {
	const edgeFound = exitsFrom(machine, from).find(
		(candidate) => candidate.to === to,
	);
	if (edgeFound === undefined) {
		return err({
			code: "invalid_transition",
			message: `A ${machine.name} cannot move from ${from} to ${to}.`,
		});
	}
	if (!edgeFound.actors.includes(actor)) {
		return err({
			code: "requires_owner",
			message: `Only the owner can move a ${machine.name} from ${from} to ${to}.`,
		});
	}
	return ok({ from, to });
}

export function allowedNextStatuses<S extends string>(
	machine: Machine<S>,
	from: S,
	actor: Actor,
): S[] {
	return exitsFrom(machine, from)
		.filter((candidate) => candidate.actors.includes(actor))
		.map((candidate) => candidate.to);
}

/** True when the edge exists and only the owner may take it. */
export function transitionRequiresOwner<S extends string>(
	machine: Machine<S>,
	from: S,
	to: S,
): boolean {
	return exitsFrom(machine, from).some(
		(candidate) => candidate.to === to && candidate.requires_owner,
	);
}
