import type { ToolResult } from "../tools/registry.js";
import { type NonStringType, nonStringType } from "../tools/registry_checks.js";
import type { SessionCore } from "./session_core.js";

/**
 * SA-5: what the history holds as the name of a tool call whose name was not a string. Fixed
 * text: nothing of the value. Never a registered tool's name, so it is refused as unknown.
 */
export const INVALID_TOOL_NAME = "invalid_tool_name";

/**
 * A model tool call as the loop holds it from the moment it arrives (SA-5): the name and the id
 * are strings. A name that was not one is the placeholder, with `name_type` its type word; an id
 * that was not one is "" (the registry refuses it as `invalid_call`, as an empty id today).
 */
export interface ToolCall {
	id: string;
	name: string;
	arguments: unknown;
	name_type?: NonStringType;
}

/**
 * SA-5: the one place the loop reads a tool call from the model. Only `typeof` reads the name
 * and the id, so no getter, conversion or Proxy trap of either ever runs, here or later.
 */
export function toolCallOf(event: {
	id: unknown;
	name: unknown;
	arguments: unknown;
}): ToolCall {
	const id = typeof event.id === "string" ? event.id : "";
	const name_type = nonStringType(event.name);
	// No type word means the name is a string (nonStringType's contract).
	return name_type === undefined
		? { id, name: event.name as string, arguments: event.arguments }
		: {
				id,
				name: INVALID_TOOL_NAME,
				arguments: event.arguments,
				name_type,
			};
}

/** The call as the history records it in the assistant message: no `name_type`. */
export function recordedCall(call: ToolCall): {
	id: string;
	name: string;
	arguments: unknown;
} {
	return { id: call.id, name: call.name, arguments: call.arguments };
}

/**
 * JSON text the model sees for a tool result: status, code, data, and what the server
 * already spoke to the caller (K-02). No `say` or `speak` key; never internal errors.
 */
export function toolMessage(result: ToolResult): string {
	return JSON.stringify({
		status: result.status,
		...(result.code !== undefined ? { code: result.code } : {}),
		...(result.data !== undefined ? { data: result.data } : {}),
		...(result.speak !== undefined
			? { spoken_to_caller_by_system: result.speak }
			: {}),
	});
}

/** Runs one tool call through the registry; a name that was not a string is refused there (SA-1). */
export function executeToolCall(
	core: SessionCore,
	call: ToolCall,
): Promise<ToolResult> {
	const { registry } = core.deps;
	return call.name_type === undefined
		? registry.execute(core.toolContext(), call.name, call.arguments, call.id)
		: registry.refuseNonStringName(core.toolContext(), call.name_type);
}

/**
 * Task 9: a tool call that is not executed (after a proposal) or whose stale proposal is not
 * read out. The model gets the code; the audit names the tool only when it is registered, so
 * a name the model made up never reaches the audit table (fix round 1, I). SA-5: a name that
 * was not a string is audited by its type word only, as the registry does (SA-1).
 */
export async function refuseCall(
	core: SessionCore,
	call: ToolCall,
	code: "one_proposal_per_turn" | "proposal_not_open",
): Promise<void> {
	core.history.addTool(
		call.id,
		call.name,
		toolMessage({ status: "refused", code }),
		false,
	);
	const { name, name_type } = call;
	await core.audit("tool_call_refused", {
		...(name_type !== undefined
			? { attempted_name_length: 0, name_type }
			: core.deps.registry.names().includes(name)
				? { tool_name: name }
				: { attempted_name_length: name.length }),
		code,
	});
}
