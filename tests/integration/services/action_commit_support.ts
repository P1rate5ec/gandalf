import { z } from "zod";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import { recordAudit } from "../../../src/services/audit.js";
import { proposeAction } from "../../../src/tools/public/common.js";
import { confirmActionTool } from "../../../src/tools/public/confirm_action.js";
import {
	type AnyToolDefinition,
	defineTool,
	type ToolDefinition,
	ToolRegistry,
	type ToolResult,
} from "../../../src/tools/registry.js";
import {
	createHookedTestDatabase,
	type HookedDatabase,
	type Statement,
} from "../../support/hooked_db.js";
import { CallHarness } from "../tools/harness.js";
import { START, type TestDeps } from "./support.js";

/** Task 6 (K-06) test support: a probe tier-2 tool and a harness on a hooked database. */

export const PROBE = "probe_commit";
/** A payload value that must never appear in a task body or an audit. */
export const PROBE_VALUE = "probe-payload-7731";
export const PROBE_READ_BACK = "I will run the probe.";
export const FOLLOW_UP_TITLE = "A request did not go through on the call";

export type ProbeMode = "ok" | "throw" | "non_ok";

/**
 * A tier-2 tool whose commit first writes audit `probe_write` through `ctx.deps`
 * (the transaction it was given), then succeeds, returns a non-ok value with no
 * words of its own, or throws, as `state.mode` says at commit time.
 */
export function probeDefinition(state: {
	mode: ProbeMode;
}): ToolDefinition<Record<string, never>, { value: string }> {
	return {
		name: PROBE,
		scope: "public",
		description: "test",
		args: z.strictObject({}),
		tier: 2,
		payload: z.strictObject({ value: z.string() }),
		execute: (ctx) =>
			proposeAction(ctx, PROBE, { value: PROBE_VALUE }, PROBE_READ_BACK),
		async commit(ctx): Promise<ToolResult> {
			await recordAudit(ctx.deps.db, {
				actor_type: "receptionist",
				action: "probe_write",
				call_id: ctx.call.call_id,
				data: {},
				at: ctx.deps.clock.now(),
			});
			if (state.mode === "throw") throw new RangeError("probe commit failed");
			if (state.mode === "non_ok")
				return { status: "error", code: "probe_failed" };
			return { status: "ok", speak: "Probe done." };
		},
	};
}

export function probeRegistry(
	state: { mode: ProbeMode },
	extra: readonly AnyToolDefinition[] = [],
): ToolRegistry {
	return new ToolRegistry("public", [
		defineTool(probeDefinition(state)),
		confirmActionTool,
		...extra,
	]);
}

/** A call harness on a database whose statements a test can intercept. */
export async function openHooked(
	options: { config?: unknown; registry?: ToolRegistry } = {},
): Promise<{ h: CallHarness; hooked: HookedDatabase }> {
	const hooked = await createHookedTestDatabase();
	const deps: TestDeps = {
		db: hooked.db,
		clock: new ManualClock(START),
		ids: new SequentialIdGenerator(),
		config: parseBusinessConfig(options.config ?? {}),
		close: () => hooked.close(),
	};
	const h = await CallHarness.open({
		deps,
		...(options.registry !== undefined ? { registry: options.registry } : {}),
	});
	return { h, hooked };
}

/** Proposes through the registry (the read-back is reported heard) and lets the caller press 1. */
export async function proposeHeard(
	h: CallHarness,
	name: string,
	args: unknown,
): Promise<string> {
	const proposed = await h.tool(name, args);
	if (proposed.status !== "needs_confirmation")
		throw new Error(`not proposed: ${JSON.stringify(proposed)}`);
	await h.callerPresses("1");
	return proposed.data?.confirmation_id as string;
}

/** An UPDATE of pending_actions whose parameters include `value`. */
export function updatesActionWith(s: Statement, value: string): boolean {
	return (
		s.inTransaction &&
		s.sql.startsWith('update "pending_actions"') &&
		s.params.includes(value)
	);
}

/** An UPDATE of pending_actions that writes the `result` column. */
export function writesActionResult(s: Statement): boolean {
	return (
		s.inTransaction &&
		s.sql.startsWith('update "pending_actions"') &&
		s.sql.includes('"result"')
	);
}

/** An INSERT into audit_events of the given action. */
export function auditsAction(s: Statement, action: string): boolean {
	return (
		s.sql.startsWith('insert into "audit_events"') && s.params.includes(action)
	);
}

/** An INSERT into tasks. */
export function insertsTask(s: Statement): boolean {
	return s.sql.startsWith('insert into "tasks"');
}
