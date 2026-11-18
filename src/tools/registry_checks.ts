import type { InvocationStatus } from "../services/tool_invocations.js";
import { fallbackOutcome } from "./outcome_lines.js";
import type { AnyToolDefinition } from "./registry.js";
import type { ToolResult, ToolStatus } from "./types.js";

// Moved unchanged out of registry.ts (sweep A), which re-exports ToolTier, COMMITTABLE_TIERS and
// ToolRegistryError; `nonStringType` is new (SA-1).

/** A commit that did not go through: spoken by code and followed up (K-02, H1, J2). */
export const notCompleted = (code: string): ToolResult => ({
	status: "error",
	code,
	speak: fallbackOutcome("error"),
});

/** A tool's harm tier (K-01). The registry alone decides what each tier may do. */
export type ToolTier = 0 | 1 | 2 | 3 | 4;

/** The only tiers whose tools may define `commit` and `payload` (frozen, H2). */
export const COMMITTABLE_TIERS: readonly ToolTier[] = Object.freeze<ToolTier[]>(
	[2, 3],
);

export class ToolRegistryError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ToolRegistryError";
	}
}

export function invocationStatus(status: ToolStatus): InvocationStatus {
	if (status === "error") return "error";
	if (status === "refused" || status === "needs_correction") return "refused";
	return "ok";
}

export function errorClass(error: unknown): string {
	return error instanceof Error ? error.constructor.name : typeof error;
}

/**
 * K-01: a missing or unknown tier, or a commit the tier does not allow, throws.
 * Presence is `!== undefined`; whatever is present must be usable (H2).
 */
export function checkTier(definition: AnyToolDefinition): void {
	const { name, tier } = definition;
	if (!Number.isInteger(tier) || tier < 0 || tier > 4)
		throw new ToolRegistryError(`tool ${name} has no valid tier`);
	const present =
		definition.commit !== undefined || definition.payload !== undefined;
	const usable =
		typeof definition.commit === "function" &&
		typeof definition.payload?.safeParse === "function";
	if (!COMMITTABLE_TIERS.includes(tier)) {
		if (present)
			throw new ToolRegistryError(`tier ${tier} tool ${name} cannot commit`);
	} else if (tier === 2 && !usable) {
		throw new ToolRegistryError(`tier 2 tool ${name} needs commit and payload`);
	} else if (tier === 3 && present && !usable) {
		throw new ToolRegistryError(
			`tier 3 tool ${name} needs both commit and payload or neither`,
		);
	}
}

/** The JavaScript type word of a tool name that is not a string (`null` gives "object"). */
export type NonStringType =
	| "undefined"
	| "object"
	| "boolean"
	| "number"
	| "bigint"
	| "symbol"
	| "function";

/**
 * SA-1: the type word of a model-supplied tool name, or undefined when it is a string. Only
 * `typeof` reads the value: no getter, conversion or Proxy trap of it can run.
 */
export function nonStringType(value: unknown): NonStringType | undefined {
	const type = typeof value;
	return type === "string" ? undefined : type;
}
