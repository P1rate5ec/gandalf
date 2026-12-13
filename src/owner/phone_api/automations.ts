import {
	AUTOMATION_FUNCTIONS,
	BUILDS,
} from "../../domain/automations/index.js";
import type { BoardRow } from "../../services/follow_ups/board.js";
import { isoOrNull } from "./shapes.js";

/*
 * The automations as the phone names them. `owner_name` in the registry still holds the generic
 * template names (docs/mobile/feature-inventory.md, "Important mismatch"), so the name comes from
 * the plan's plain construction wording, as the inventory lists it, and `plain` from BUILDS.
 */

export const PLAIN_NAMES: Readonly<Record<number, string>> = {
	1: "Missed-call text-back",
	2: "Appointment reminders",
	3: "Review request after a finished job",
	4: "New lead follow-up",
	5: "Win back past customers",
	6: "Answering after hours",
	7: "Seasonal outreach",
	8: "Estimate follow-up",
	9: "Review automation",
	10: "Emergency routing",
	11: "Cold lead re-engagement",
	12: "Product hold follow-up",
	13: "Reminders for other visits",
	14: "Cancellation save",
	15: "Referral request",
	16: "First reply to every inquiry",
	17: "Estimate visit booking",
	18: "Job status updates",
	19: "Intake on the call",
	20: "Review request",
	21: "After-hours booking",
	22: "Post-job check-in",
	23: "Job anniversary",
	24: "No-show rebooking",
	25: "New service announcement",
	26: "Missed-call text with booking link",
	27: "Product quote follow-up",
	28: "Job completion review request",
	29: "Pre-season outreach",
	30: "Receptionist for on-site workers",
};

export interface PhoneAutomation {
	readonly number: number;
	readonly name: string;
	readonly plain: string;
	readonly group: string;
	readonly on: boolean;
	readonly runnable: boolean;
	readonly last_run_at: string | null;
}

export function automationOf(row: BoardRow): PhoneAutomation {
	const fn = AUTOMATION_FUNCTIONS.find((f) => f.number === row.number);
	const build = fn?.build;
	return {
		number: row.number,
		name: PLAIN_NAMES[row.number] ?? `Automation ${row.number}`,
		plain:
			build === undefined
				? ""
				: ((BUILDS as Readonly<Record<string, string>>)[build] ?? ""),
		group: build ?? "other",
		on: row.switch_on,
		runnable: row.can_simulate,
		last_run_at: isoOrNull(row.last?.at ?? null),
	};
}
