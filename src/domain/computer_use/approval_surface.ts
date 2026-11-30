import type { ActScene } from "./act_judge.js";
import { isOwnPage } from "./mac_policy.js";
import type { ComputerAction } from "./policy.js";

/**
 * D-146 rule 3: the owner agent's own computer control never operates gandalf's approval
 * surfaces, at any tier and whatever is approved: the assistant page and the inspection UI
 * (their Approve and Refuse controls; any act there), the pairing commands in a terminal, and the
 * tables that hold the phone and the approvals. Pure. A second layer: the Mac driver already
 * refuses its own pages by the configured ports (mac_policy.ts refuseFront); this one also holds
 * for every driver and every path an act can take (under the task's grant or after an exact yes).
 */

/** The assistant's (OWNER_PORT) and the inspection UI's (ADMIN_PORT) default ports. */
export const DEFAULT_OWN_PORTS: readonly number[] = [4320, 4301];

/** Invisible and format characters a typed command could hide its words behind. */
const HIDDEN = /\p{Cf}|\p{Mn}|\p{Me}|[\u115f\u1160\u3164\uffa0]/gu;

/** Typed text that runs or reaches what approves: pairing, removing a phone, the tables. */
const SURFACE_WORDS =
	/owner\s*[:_-]\s*(un)?pair|phone_devices|phone_pair_codes|owner_agent_approvals|db\s*:\s*grant-runtime/;

const typed = (action: ComputerAction): string =>
	[action.text, action.key, action.app, action.path, action.element]
		.filter((part): part is string => typeof part === "string")
		.join("\n");

/** Whether this act, on this scene (or opening this address), touches an approval surface. */
export function touchesApprovalSurface(
	action: ComputerAction,
	scene: ActScene,
	url?: string,
	ports: readonly number[] = DEFAULT_OWN_PORTS,
): boolean {
	if (url !== undefined && isOwnPage({ url, title: "" }, ports)) return true;
	if (isOwnPage(scene.front, ports)) return true;
	const text = typed(action)
		.normalize("NFKC")
		.replace(HIDDEN, "")
		.toLowerCase();
	return SURFACE_WORDS.test(text);
}
