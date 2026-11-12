import { and, eq } from "drizzle-orm";
import { toolInvocations } from "../db/schema.js";
import { redactCardNumbers } from "../domain/safety/index.js";
import { type ServiceDeps, ServiceError } from "./deps.js";

export type InvocationStatus = "ok" | "refused" | "error";

/** Placeholder result while a claimed invocation is running. */
export const IN_PROGRESS = { status: "in_progress" } as const;

/** Every string anywhere in the value passed through card redaction. */
export function redactDeep(value: unknown, depth = 0): unknown {
	if (depth > 32) return null;
	if (typeof value === "string") return redactCardNumbers(value).text;
	if (Array.isArray(value))
		return value.map((item) => redactDeep(item, depth + 1));
	if (value !== null && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				redactDeep(item, depth + 1),
			]),
		);
	}
	return value;
}

export type ClaimResult =
	| { claimed: true; id: string }
	| { claimed: false; tool_name: string; result: unknown; status: string };

/**
 * Claims (call_id, tool_call_id) before any effect runs, so a duplicate — even a
 * concurrent one — can never execute twice (R-17). Args are stored redacted.
 */
export async function claimInvocation(
	deps: ServiceDeps,
	input: {
		call_id: string;
		tool_call_id: string;
		tool_name: string;
		args: unknown;
	},
): Promise<ClaimResult> {
	const id = deps.ids.uuid();
	const inserted = await deps.db
		.insert(toolInvocations)
		.values({
			id,
			callId: input.call_id,
			toolCallId: input.tool_call_id,
			toolName: input.tool_name,
			args: redactDeep(input.args ?? null) ?? {},
			result: IN_PROGRESS,
			// A crash mid-execution leaves an "error" row rather than a false "ok".
			status: "error",
			createdAt: deps.clock.now(),
		})
		.onConflictDoNothing({
			target: [toolInvocations.callId, toolInvocations.toolCallId],
		})
		.returning({ id: toolInvocations.id });
	if (inserted.length > 0) return { claimed: true, id };
	const [existing] = await deps.db
		.select()
		.from(toolInvocations)
		.where(
			and(
				eq(toolInvocations.callId, input.call_id),
				eq(toolInvocations.toolCallId, input.tool_call_id),
			),
		);
	if (existing === undefined)
		throw new ServiceError(
			"claimInvocation",
			"conflicting invocation disappeared",
		);
	return {
		claimed: false,
		tool_name: existing.toolName,
		result: existing.result,
		status: existing.status,
	};
}

export async function completeInvocation(
	deps: ServiceDeps,
	id: string,
	outcome: { status: InvocationStatus; result: Record<string, unknown> },
): Promise<void> {
	await deps.db
		.update(toolInvocations)
		.set({
			status: outcome.status,
			result: redactDeep(outcome.result) as Record<string, unknown>,
		})
		.where(eq(toolInvocations.id, id));
}
