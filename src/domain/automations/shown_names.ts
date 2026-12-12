import type { AutomationFunction } from "./schema.js";

/**
 * The name a page shows for one of the 30 functions. The registry keeps the plan's names word
 * for word (they came from a list written for clinics, gyms and law offices, and the registry
 * test pins them), so a page would tell a contractor about "patients", "members" and "classes".
 * These are the same functions in his words; the number beside each stays the plan's, so the
 * two can always be matched. A function not listed keeps its plan name.
 */
export const SHOWN_NAMES: Readonly<Record<number, string>> = {
	4: "New lead follow-up",
	5: "Reactivation for customers not heard from in 6+ months",
	11: "Cold leads and lapsed buyers (30, 60, 90 days)",
	12: "Follow-up on a product hold that did not go ahead",
	13: "Reminders for pickups, deliveries and calls",
	14: "Offer to move a visit instead of cancelling",
	17: "Booking an estimate visit or a call with you",
	18: "Job status updates",
	19: "New customer intake questions",
	20: "Post-job review request",
	22: "Check-ins after a finished job",
	23: "Job anniversary and loyalty offers",
	25: "New service announcement to past customers",
};

export const shownName = (
	fn: Pick<AutomationFunction, "number" | "owner_name">,
): string => SHOWN_NAMES[fn.number] ?? fn.owner_name;
