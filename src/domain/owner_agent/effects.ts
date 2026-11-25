/**
 * What an owner tool call does in the world, and whether it may run without the owner's
 * approval. The gate is code: it never reads model text, a transcript, a web page or a
 * file. Reading and working inside the workspace sandbox runs; anything that leaves the
 * machine, sends, spends, publishes, deletes outside the workspace, changes permissions,
 * touches credentials, types into a computer or changes a customer's booking waits.
 */
export const FREE_EFFECTS = Object.freeze([
	/** Reads the business records or the workspace. */
	"read",
	/** Writes a file inside the workspace. */
	"workspace",
	/** Runs a command confined to the workspace with no network. */
	"sandbox_exec",
	/** Adds or closes an internal task; reversible, audited, seen only by the owner. */
	"crm_note",
	/** Puts a draft in the approval queue; nothing is sent. */
	"draft",
	/** Plans: dispatches, creates a specialist from owner tools, asks the owner. */
	"orchestrate",
] as const);

export const GATED_EFFECTS = Object.freeze([
	/** Data leaves this machine: a web request, or a command with network. */
	"network",
	"send",
	"spend",
	"publish",
	"delete_outside",
	"permission",
	"credential",
	/** Clicks, types, presses a key or opens something. */
	"computer_input",
	/** Changes a customer's record: an appointment, an urgent task. */
	"crm_record",
	/** Changes what the business says, sends, charges or may do: a switch, a wording, a policy. */
	"owner_rule",
] as const);

export const OWNER_EFFECTS = Object.freeze([
	...FREE_EFFECTS,
	...GATED_EFFECTS,
] as const);
export type OwnerEffect = (typeof OWNER_EFFECTS)[number];
export type Gate = "run" | "approve";

const FREE: ReadonlySet<unknown> = new Set(FREE_EFFECTS);

/** "run" only for a non-empty array in which every effect is a free one. */
export function decideGate(effects: readonly OwnerEffect[]): Gate {
	if (!Array.isArray(effects) || effects.length === 0) return "approve";
	return effects.every((effect) => FREE.has(effect)) ? "run" : "approve";
}
