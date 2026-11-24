import { CRM_TOOLS } from "./crm_tools.js";
import { ORCHESTRATOR_TOOLS } from "./orchestration_tools.js";
import { OwnerToolRegistry } from "./registry.js";

export const ASK_OWNER = "ask_owner";

/** The orchestrator's own tools: it plans and dispatches, and holds none that acts. */
export const ORCHESTRATOR_TOOL_NAMES: readonly string[] =
	ORCHESTRATOR_TOOLS.map((tool) => tool.name);

/** The tools a specialist may be given, each only when its driver is there. */
export const SPECIALIST_TOOLS = [...CRM_TOOLS];

export function createOwnerRegistry(): OwnerToolRegistry {
	return new OwnerToolRegistry([...ORCHESTRATOR_TOOLS, ...SPECIALIST_TOOLS]);
}
