import { BROWSER_TOOLS } from "./browser_tools.js";
import { CRM_TOOLS } from "./crm_tools.js";
import { ORCHESTRATOR_TOOLS } from "./orchestration_tools.js";
import { OwnerToolRegistry } from "./registry.js";
import { RESALE_PHOTO_TOOLS, RESALE_TOOLS } from "./resale_tools.js";
import { SKILL_TOOLS } from "./skill_tools.js";
import type { OwnerToolContext } from "./types.js";
import { SHELL_TOOLS, WORKSPACE_TOOLS } from "./workspace_tools.js";

export const ASK_OWNER = "ask_owner";

const names = (tools: readonly { name: string }[]): string[] =>
	tools.map((tool) => tool.name);

/** The orchestrator's own tools: it plans and dispatches, and holds none that acts. */
export const ORCHESTRATOR_TOOL_NAMES: readonly string[] = [
	...names(ORCHESTRATOR_TOOLS),
	...names(SKILL_TOOLS),
];

export function createOwnerRegistry(): OwnerToolRegistry {
	return new OwnerToolRegistry([
		...ORCHESTRATOR_TOOLS,
		...SKILL_TOOLS,
		...CRM_TOOLS,
		...WORKSPACE_TOOLS,
		...SHELL_TOOLS,
		...BROWSER_TOOLS,
		...RESALE_TOOLS,
		...RESALE_PHOTO_TOOLS,
	]);
}

/** Tools with nothing behind them in this process: not offered, and refused if called. */
export function withheldTools(
	devices: Pick<
		OwnerToolContext,
		"workspace" | "shell" | "computer" | "skills" | "resale"
	>,
): string[] {
	return [
		...(devices.workspace === undefined ? names(WORKSPACE_TOOLS) : []),
		...(devices.shell === undefined ? names(SHELL_TOOLS) : []),
		...(devices.computer === undefined ? names(BROWSER_TOOLS) : []),
		...(devices.skills === undefined ? names(SKILL_TOOLS) : []),
		...(devices.resale === undefined ? names(RESALE_PHOTO_TOOLS) : []),
	];
}
