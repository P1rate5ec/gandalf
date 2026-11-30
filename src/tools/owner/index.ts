import { OWNER_ALLOWED_HOSTS } from "../../config/owner_hosts.js";
import { BROWSER_TOOLS } from "./browser_tools.js";
import { CRM_TOOLS } from "./crm_tools.js";
import { DAY_TOOLS } from "./day_tools.js";
import { DESK_TOOLS } from "./desk_tools.js";
import { FACT_FILE_TOOLS, FACT_TOOLS } from "./fact_tools.js";
import { FOLLOW_UP_TOOLS } from "./follow_up_tools.js";
import { JOB_TOOLS } from "./job_tools.js";
import { MONEY_TOOLS } from "./money_tools.js";
import { OFFICE_TOOLS } from "./office_tools.js";
import { ORCHESTRATOR_TOOLS } from "./orchestration_tools.js";
import { OUTBOX_TOOLS } from "./outbox_tools.js";
import { PRACTICE_TOOLS } from "./practice_tools.js";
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

export interface OwnerRegistryOptions {
	/** Hosts a page opens on without a per-act yes (D-134); default: the fixed list in config. */
	readonly allowed_hosts?: readonly string[];
}

export function createOwnerRegistry(
	options: OwnerRegistryOptions = {},
): OwnerToolRegistry {
	const allowed_hosts = options.allowed_hosts ?? OWNER_ALLOWED_HOSTS;
	return new OwnerToolRegistry(
		[
			...ORCHESTRATOR_TOOLS,
			...SKILL_TOOLS,
			...CRM_TOOLS,
			...FOLLOW_UP_TOOLS,
			...JOB_TOOLS,
			...MONEY_TOOLS,
			...DESK_TOOLS,
			...FACT_TOOLS,
			...DAY_TOOLS,
			...PRACTICE_TOOLS,
			...OFFICE_TOOLS,
			...OUTBOX_TOOLS,
			...WORKSPACE_TOOLS,
			...SHELL_TOOLS,
			...BROWSER_TOOLS,
			...RESALE_TOOLS,
			...RESALE_PHOTO_TOOLS,
		],
		{ allowed_hosts },
	);
}

/** Tools with nothing behind them in this process: not offered, and refused if called. */
export function withheldTools(
	devices: Pick<
		OwnerToolContext,
		| "workspace"
		| "shell"
		| "computer"
		| "skills"
		| "resale"
		| "business_file"
		| "practice"
	>,
): string[] {
	return [
		...(devices.workspace === undefined ? names(WORKSPACE_TOOLS) : []),
		...(devices.shell === undefined ? names(SHELL_TOOLS) : []),
		...(devices.computer === undefined ? names(BROWSER_TOOLS) : []),
		...(devices.skills === undefined ? names(SKILL_TOOLS) : []),
		...(devices.resale === undefined ? names(RESALE_PHOTO_TOOLS) : []),
		...(devices.business_file === undefined ? names(FACT_FILE_TOOLS) : []),
		...(devices.practice === undefined ? names(PRACTICE_TOOLS) : []),
	];
}
