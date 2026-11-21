import { and, count, eq, sql } from "drizzle-orm";
import { toolInvocations } from "../db/schema.js";
import { redactCardNumbers } from "../domain/safety/index.js";
import { isUuid, type ServiceDeps, ServiceError } from "./deps.js";

export type InvocationStatus = "ok" | "refused" | "error";

/** Placeholder result while a claimed invocation is running. */
export const IN_PROGRESS = { status: "in_progress" } as const;

/**
 * A whole string that is exactly a UUID is an identifier (a confirmation_id, an
 * appointment_id), never a card number, even though its digit groups can pass Luhn.
 */
const WHOLE_UUID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function redactString(value: string): { text: string; redactions: number } {
	if (WHOLE_UUID.test(value)) return { text: value, redactions: 0 };
	return redactCardNumbers(value);
}

/** Every string anywhere in the value passed through card redaction. */
export function redactDeep(value: unknown, depth = 0): unknown {
	if (depth > 32) return null;
	if (typeof value === "string") return redactString(value).text;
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

/**
 * R-15 extended (H-2): like redactDeep, and reports how many card numbers or
 * security codes were removed in total. Object keys are kept as given (tool
 * argument keys are fixed by strict schemas, so an unknown key is refused anyway).
 */
export function redactDeepCounting(
	value: unknown,
	depth = 0,
): { value: unknown; redactions: number } {
	if (depth > 32) return { value: null, redactions: 0 };
	if (typeof value === "string") {
		const redacted = redactString(value);
		return { value: redacted.text, redactions: redacted.redactions };
	}
	if (Array.isArray(value)) {
		let redactions = 0;
		const items = value.map((item) => {
			const out = redactDeepCounting(item, depth + 1);
			redactions += out.redactions;
			return out.value;
		});
		return { value: items, redactions };
	}
	if (value !== null && typeof value === "object") {
		let redactions = 0;
		const entries = Object.entries(value).map(([key, item]) => {
			const out = redactDeepCounting(item, depth + 1);
			redactions += out.redactions;
			return [key, out.value] as const;
		});
		return { value: Object.fromEntries(entries), redactions };
	}
	return { value, redactions: 0 };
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

/**
 * Wave 3 (plan, "Spoken lines", Variants): how many invocations of `tool_name` on this call
 * already hold a result, whatever its status. An invocation in flight still holds the
 * `IN_PROGRESS` placeholder and is not counted, so the one the registry has just claimed is not.
 * Reads this call's own rows only: no other call, and no stored record of a customer.
 */
export async function countCompletedInvocations(
	deps: ServiceDeps,
	call_id: string,
	tool_name: string,
): Promise<number> {
	if (!isUuid(call_id)) return 0;
	const [row] = await deps.db
		.select({ n: count() })
		.from(toolInvocations)
		.where(
			and(
				eq(toolInvocations.callId, call_id),
				eq(toolInvocations.toolName, tool_name),
				sql`${toolInvocations.result}->>'status' is distinct from ${IN_PROGRESS.status}`,
			),
		);
	return Number(row?.n ?? 0);
}
