/**
 * Class names for stored vocabulary (turn role and kind, audit actor type). A class name
 * is never built from a database value: each known value maps to a constant class, and
 * anything else gets the neutral default, as `toneOf` does for tones.
 */
const ROLE: Readonly<Record<string, string>> = {
	caller: "turn-caller",
	assistant: "turn-assistant",
	system: "turn-system",
};
const KIND: Readonly<Record<string, string>> = {
	speech: "kind-speech",
	dtmf: "kind-dtmf",
	silence: "kind-silence",
	event: "kind-event",
};
const ACTOR: Readonly<Record<string, string>> = {
	receptionist: "tl-receptionist",
	owner: "tl-owner",
	admin: "tl-admin",
	system: "tl-system",
};

const lookup = (
	table: Readonly<Record<string, string>>,
	value: string,
	fallback: string,
): string =>
	Object.hasOwn(table, value) ? (table[value] ?? fallback) : fallback;

export const roleClass = (role: string): string =>
	lookup(ROLE, role, "turn-other");
export const kindClass = (kind: string): string =>
	lookup(KIND, kind, "kind-other");
export const actorClass = (actor: string): string =>
	lookup(ACTOR, actor, "tl-other");
